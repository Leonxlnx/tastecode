import crypto from 'node:crypto'
import {
  PRODUCT_NAME,
  RUN_GROUP_CHANGED_FILES_MAX,
  RunGroupRunSetupSchema,
} from '@harness/contracts'
import type {
  ApprovalMode,
  RunGroup,
  RunGroupRun,
  RunGroupRunResult,
  RunGroupRunSetup,
  RunGroupRunState,
  ThreadInboxStatus,
} from '@harness/contracts'
import type { DatabaseSync, StatementSync } from './sqlite.js'
import { runGitCommand, type GitCommand } from './workspace-git.js'

/**
 * Groups of runs: one prompt given to several chats at once, each in a private
 * checkout on its own branch. A run is an ordinary chat, so approvals, the
 * queue, stop, commit and review work as they do anywhere else; the group only
 * remembers which chats belong together and reads where each one stands.
 */

/** The server's environment switch; anything but `1` leaves the feature off. */
export const RUN_GROUPS_FLAG = 'TASTECODE_PARALLEL_RUNS'

export function runGroupsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[RUN_GROUPS_FLAG] === '1'
}

/** Why a run has no chat or no prompt after a restart: the app closed while it started. */
export const RUN_INTERRUPTED = `${PRODUCT_NAME} closed before this run started.`

const SCHEMA = `
CREATE TABLE IF NOT EXISTS run_groups (
  id           TEXT PRIMARY KEY,
  project_path TEXT NOT NULL,
  base_ref     TEXT,
  prompt       TEXT NOT NULL,
  approval     TEXT,
  created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS run_group_runs (
  group_id            TEXT NOT NULL REFERENCES run_groups(id) ON DELETE CASCADE,
  position            INTEGER NOT NULL,
  setup_json          TEXT NOT NULL,
  thread_id           TEXT,
  error               TEXT,
  branch              TEXT,
  base_commit         TEXT,
  prompt_sent_at      INTEGER,
  PRIMARY KEY (group_id, position)
);
CREATE INDEX IF NOT EXISTS run_group_runs_by_thread ON run_group_runs (thread_id);
`

type GroupRow = {
  id: string
  project_path: string
  base_ref: string | null
  prompt: string
  approval: string | null
  created_at: number
}

type RunRow = {
  group_id: string
  position: number
  setup_json: string
  thread_id: string | null
  error: string | null
  branch: string | null
  base_commit: string | null
  prompt_sent_at: number | null
}

/** One run as stored: what it was asked to use and what happened when it started. */
export type StoredRun = {
  position: number
  setup: RunGroupRunSetup
  threadId?: string
  error?: string
  branch?: string
  baseCommit?: string
  promptSentAt?: number
}

export type StoredGroup = {
  id: string
  projectPath: string
  baseRef?: string
  prompt: string
  approval?: ApprovalMode
  createdAt: number
  runs: StoredRun[]
}

/** The groups in the server's database, beside the chats they point at. */
export class RunGroupTable {
  #db: DatabaseSync
  #insertGroup: StatementSync
  #insertRun: StatementSync
  #groups: StatementSync
  #group: StatementSync
  #runs: StatementSync

  constructor(db: DatabaseSync) {
    this.#db = db
    db.exec(SCHEMA)
    this.#insertGroup = db.prepare(
      `INSERT INTO run_groups (id, project_path, base_ref, prompt, approval, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    this.#insertRun = db.prepare(
      `INSERT INTO run_group_runs (group_id, position, setup_json) VALUES (?, ?, ?)`,
    )
    this.#groups = db.prepare(`SELECT * FROM run_groups ORDER BY created_at DESC, rowid DESC`)
    this.#group = db.prepare(`SELECT * FROM run_groups WHERE id = ?`)
    this.#runs = db.prepare(`SELECT * FROM run_group_runs WHERE group_id = ? ORDER BY position`)
  }

  add(group: Omit<StoredGroup, 'runs'> & { runs: RunGroupRunSetup[] }): void {
    this.#db.exec('BEGIN')
    try {
      this.#insertGroup.run(
        group.id,
        group.projectPath,
        group.baseRef ?? null,
        group.prompt,
        group.approval ?? null,
        group.createdAt,
      )
      group.runs.forEach((setup, position) =>
        this.#insertRun.run(group.id, position, JSON.stringify(setup)),
      )
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /** Record what one run's start produced. Only the named fields change. */
  update(
    groupId: string,
    position: number,
    fields: Partial<Omit<StoredRun, 'position' | 'setup'>>,
  ): void {
    const columns = {
      threadId: 'thread_id',
      error: 'error',
      branch: 'branch',
      baseCommit: 'base_commit',
      promptSentAt: 'prompt_sent_at',
    } satisfies Record<keyof typeof fields, string>
    const entries = Object.entries(fields).filter(([, value]) => value !== undefined) as Array<
      [keyof typeof fields, string | number]
    >
    if (entries.length === 0) return
    const assignments = entries.map(([key]) => `${columns[key]} = ?`).join(', ')
    this.#db
      .prepare(`UPDATE run_group_runs SET ${assignments} WHERE group_id = ? AND position = ?`)
      .run(...entries.map(([, value]) => value), groupId, position)
  }

  get(groupId: string): StoredGroup | undefined {
    const row = this.#group.get(groupId) as GroupRow | undefined
    return row ? this.#withRuns(row) : undefined
  }

  /** Newest first. */
  list(projectPath?: string): StoredGroup[] {
    const rows = this.#groups.all() as GroupRow[]
    return rows
      .filter((row) => projectPath === undefined || row.project_path === projectPath)
      .map((row) => this.#withRuns(row))
  }

  #withRuns(row: GroupRow): StoredGroup {
    const runs = (this.#runs.all(row.id) as RunRow[]).map((run): StoredRun => ({
      position: run.position,
      setup: RunGroupRunSetupSchema.parse(JSON.parse(run.setup_json)),
      ...(run.thread_id ? { threadId: run.thread_id } : {}),
      ...(run.error ? { error: run.error } : {}),
      ...(run.branch ? { branch: run.branch } : {}),
      ...(run.base_commit ? { baseCommit: run.base_commit } : {}),
      ...(run.prompt_sent_at !== null ? { promptSentAt: run.prompt_sent_at } : {}),
    }))
    return {
      id: row.id,
      projectPath: row.project_path,
      ...(row.base_ref ? { baseRef: row.base_ref } : {}),
      prompt: row.prompt,
      ...(row.approval ? { approval: row.approval as ApprovalMode } : {}),
      createdAt: row.created_at,
      runs,
    }
  }
}

/** A chat's private checkout as the server has it now. */
export type RunCheckout = { path: string; branch: string }

/** What the group reads from the chats and their checkouts. */
export type RunGroupReads = {
  /** The chat's private checkout, while it has one. */
  checkout(threadId: string): RunCheckout | undefined
  status(threadId: string): ThreadInboxStatus
  /** The same removal as `thread.discardWorktree`: refuses uncommitted work unless `force`. */
  removeCheckout(threadId: string, force: boolean): Promise<void>
  /** Absent means the project folder itself, which is where a removed run's branch is read. */
  git?: GitCommand
}

/** How a run's chat is made and given the prompt: the same paths as `thread.start` and `thread.sendTurn`. */
export type RunGroupStarts = {
  startChat(input: {
    projectPath: string
    baseRef?: string
    approval?: ApprovalMode
    setup: RunGroupRunSetup
  }): Promise<string>
  sendPrompt(threadId: string, prompt: string): Promise<void>
}

export type RunGroupStart = {
  projectPath: string
  prompt: string
  baseRef?: string | undefined
  approval?: ApprovalMode | undefined
  runs: RunGroupRunSetup[]
}

const STATES = {
  starting: 'working',
  working: 'working',
  queued: 'working',
  approval: 'needs_you',
  input: 'needs_you',
  failed: 'failed',
  ready: 'done',
  idle: 'done',
} satisfies Record<ThreadInboxStatus, RunGroupRunState>

const messageOf = (error: unknown): string => {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return text.trim() || 'This run could not start.'
}

export class RunGroups {
  readonly #table: RunGroupTable
  readonly #reads: RunGroupReads
  readonly #git: GitCommand
  /** Groups whose runs are being started now; their unstarted runs are `starting`, not lost. */
  readonly #starting = new Set<string>()

  constructor(table: RunGroupTable, reads: RunGroupReads) {
    this.#table = table
    this.#reads = reads
    this.#git = reads.git ?? runGitCommand
  }

  /**
   * Store the group first, then start its runs one after another: each makes a
   * git worktree in the same repository, and one chat's failure must not stop
   * the rest. Every run gets the prompt as soon as its chat exists.
   */
  async start(request: RunGroupStart, starts: RunGroupStarts): Promise<RunGroup> {
    const id = crypto.randomUUID()
    this.#table.add({
      id,
      projectPath: request.projectPath,
      ...(request.baseRef ? { baseRef: request.baseRef } : {}),
      prompt: request.prompt,
      ...(request.approval ? { approval: request.approval } : {}),
      createdAt: Date.now(),
      runs: request.runs,
    })
    this.#starting.add(id)
    try {
      for (const [position, setup] of request.runs.entries()) {
        let threadId: string | undefined
        try {
          threadId = await starts.startChat({
            projectPath: request.projectPath,
            ...(request.baseRef ? { baseRef: request.baseRef } : {}),
            ...(request.approval ? { approval: request.approval } : {}),
            setup,
          })
          const checkout = this.#reads.checkout(threadId)
          const baseCommit = checkout ? await this.#head(checkout.path) : undefined
          this.#table.update(id, position, {
            threadId,
            ...(checkout ? { branch: checkout.branch } : {}),
            ...(baseCommit ? { baseCommit } : {}),
          })
          await starts.sendPrompt(threadId, request.prompt)
          this.#table.update(id, position, { promptSentAt: Date.now() })
        } catch (error) {
          this.#table.update(id, position, { error: messageOf(error) })
        }
      }
    } finally {
      this.#starting.delete(id)
    }
    return this.#view(this.#table.get(id)!)
  }

  async list(projectPath?: string): Promise<RunGroup[]> {
    return Promise.all(this.#table.list(projectPath).map((group) => this.#view(group)))
  }

  async get(groupId: string): Promise<RunGroup | undefined> {
    const group = this.#table.get(groupId)
    return group ? this.#view(group) : undefined
  }

  /**
   * Remove one run's checkout on the person's request, the way a chat's checkout
   * is discarded anywhere else: its chat is closed (it leaves the chat list, its
   * transcript is kept) and its branch stays, and so do the other runs. Only a run
   * of this group can be named.
   */
  async removeCheckout(groupId: string, threadId: string, force: boolean): Promise<RunGroup> {
    const group = this.#table.get(groupId)
    if (!group) throw new Error('This group of runs no longer exists.')
    const run = group.runs.find((entry) => entry.threadId === threadId)
    if (!run) throw new Error('That chat is not a run of this group.')
    await this.#reads.removeCheckout(threadId, force)
    return this.#view(this.#table.get(groupId)!)
  }

  async #view(group: StoredGroup): Promise<RunGroup> {
    const starting = this.#starting.has(group.id)
    const runs = await Promise.all(group.runs.map((run) => this.#runView(group, run, starting)))
    return {
      id: group.id,
      projectPath: group.projectPath,
      ...(group.baseRef ? { baseRef: group.baseRef } : {}),
      prompt: group.prompt,
      ...(group.approval ? { approval: group.approval } : {}),
      createdAt: group.createdAt,
      runs,
    }
  }

  async #runView(group: StoredGroup, run: StoredRun, starting: boolean): Promise<RunGroupRun> {
    const checkout = run.threadId ? this.#reads.checkout(run.threadId) : undefined
    const unfinishedStart = !run.error && run.promptSentAt === undefined
    const error = run.error ?? (unfinishedStart && !starting ? RUN_INTERRUPTED : undefined)
    const state: RunGroupRunState = error
      ? 'failed'
      : unfinishedStart || !run.threadId
        ? 'starting'
        : STATES[this.#reads.status(run.threadId)]
    const branch = checkout?.branch ?? run.branch
    const result =
      run.threadId && run.baseCommit && branch
        ? await this.#result(group.projectPath, run.baseCommit, branch, checkout)
        : undefined
    return {
      ...run.setup,
      position: run.position,
      ...(run.threadId ? { threadId: run.threadId } : {}),
      state,
      ...(error ? { error } : {}),
      ...(branch ? { branch } : {}),
      ...(run.baseCommit ? { baseCommit: run.baseCommit } : {}),
      ...(checkout ? { checkout: checkout.path } : {}),
      // Removed on request, through thread.discardWorktree, or with a deleted chat.
      checkoutRemoved: run.branch !== undefined && !checkout,
      ...(result ? { result } : {}),
    }
  }

  async #head(checkoutPath: string): Promise<string | undefined> {
    const head = await this.#git(checkoutPath, ['rev-parse', 'HEAD'])
    const commit = head.stdout.trim()
    return head.code === 0 && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit) ? commit : undefined
  }

  /**
   * Read from git what the run left: its commits since the start commit and
   * every file changed since then. A live checkout counts its uncommitted and
   * untracked files too; a removed one is read from its branch in the project.
   */
  async #result(
    projectPath: string,
    base: string,
    branch: string,
    checkout: RunCheckout | undefined,
  ): Promise<RunGroupRunResult | undefined> {
    const where = checkout?.path ?? projectPath
    const tip = checkout ? 'HEAD' : `refs/heads/${branch}`
    const [count, diff, untracked, status] = await Promise.all([
      this.#git(where, ['rev-list', '--count', `${base}..${tip}`]),
      this.#git(
        where,
        checkout ? ['diff', '--name-only', '-z', base] : ['diff', '--name-only', '-z', base, tip],
      ),
      checkout
        ? this.#git(where, [
            'ls-files',
            '--others',
            '--exclude-standard',
            '--full-name',
            '-z',
            ':/',
          ])
        : Promise.resolve(undefined),
      checkout ? this.#git(where, ['status', '--porcelain']) : Promise.resolve(undefined),
    ])
    if (count.code !== 0 || diff.code !== 0) return undefined
    if (untracked && untracked.code !== 0) return undefined
    if (status && status.code !== 0) return undefined
    const files = [
      ...new Set([
        ...diff.stdout.split('\0').filter(Boolean),
        ...(untracked?.stdout.split('\0').filter(Boolean) ?? []),
      ]),
    ].sort()
    return {
      commits: Number.parseInt(count.stdout.trim(), 10) || 0,
      changedFiles: files.slice(0, RUN_GROUP_CHANGED_FILES_MAX),
      changedFileCount: files.length,
      uncommitted: Boolean(status?.stdout.trim()),
    }
  }
}
