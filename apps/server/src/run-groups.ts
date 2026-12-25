import crypto from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PRODUCT_NAME,
  RUN_GROUP_CHANGED_FILES_MAX,
  RUN_GROUP_MAX_RUNS,
  RunGroupRunSetupSchema,
} from '@harness/contracts'
import type {
  ApprovalMode,
  DomainEvent,
  RunGroup,
  RunGroupFolder,
  RunGroupRun,
  RunGroupRunResult,
  RunGroupRunSetup,
  RunGroupRunState,
  ThreadInboxStatus,
} from '@harness/contracts'
import { inEveryProductName } from './earlier-product-names.js'
import {
  applyPatch,
  changedSubmodules,
  dirtySubmodules,
  gitSentence,
  hasBackup,
  holdsLeftCopies,
  KEEP_GIT_TIMEOUT_MS,
  keepGit,
  KeepRestoreError,
  restoreBackup,
  restoreTrouble,
  type SavedWork,
  unfinishedOperation,
  saveWork,
  writePatch,
} from './run-keep.js'
import type { DatabaseSync, StatementSync } from './sqlite.js'
import { runGitCommand, type GitCommand } from './workspace-git.js'
import { WorktreeDirty } from './worktree.js'

/**
 * Groups of runs: one prompt given to several chats at once, each in a private
 * checkout on its own branch. A run is an ordinary chat, so approvals, the
 * queue, stop, commit and review work as they do anywhere else; the group only
 * remembers which chats belong together and reads where each one stands.
 */

/** The server's environment switch; `0` turns the feature off. */
export const RUN_GROUPS_FLAG = 'TASTECODE_PARALLEL_RUNS'

/** On unless the server was started with the switch set to `0`. */
export function runGroupsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[RUN_GROUPS_FLAG] !== '0'
}

/** Why a run has no chat or no prompt after a restart: the app closed while it started. */
export const RUN_INTERRUPTED = `${PRODUCT_NAME} closed before this run started.`

/** What a restart says about a Keep the app closed during. */
export const KEEP_INTERRUPTED_RESTORED = `${PRODUCT_NAME} closed during Keep. The folder was put back as it was; nothing was kept.`
export const KEEP_INTERRUPTED_UNTOUCHED = `${PRODUCT_NAME} closed during Keep, before the folder was changed; nothing was kept.`

/** Most runs of all groups that may work at once: every run is an agent process and a checkout. */
export const RUN_GROUP_MAX_ACTIVE_RUNS = RUN_GROUP_MAX_RUNS

/** How long Keep waits for the runs it stopped to stop. */
const STOP_WAIT_MS = 60_000

/** Columns added after the first draft's tables; a database that has those tables gains them. */
const ADDED_COLUMNS = [
  'ALTER TABLE run_groups ADD COLUMN source_thread_id TEXT',
  'ALTER TABLE run_groups ADD COLUMN kept_thread_id TEXT',
  'ALTER TABLE run_groups ADD COLUMN kept_at INTEGER',
  'ALTER TABLE run_group_runs ADD COLUMN stopped_at INTEGER',
  'ALTER TABLE run_groups ADD COLUMN target_folder TEXT',
  'ALTER TABLE run_groups ADD COLUMN target_branch TEXT',
  'ALTER TABLE run_groups ADD COLUMN kept_folder TEXT',
  'ALTER TABLE run_groups ADD COLUMN kept_branch TEXT',
  'ALTER TABLE run_groups ADD COLUMN keeping_at INTEGER',
  'ALTER TABLE run_groups ADD COLUMN keep_backup TEXT',
  'ALTER TABLE run_groups ADD COLUMN keep_note TEXT',
  'ALTER TABLE run_group_runs ADD COLUMN saved_branch TEXT',
  'ALTER TABLE run_group_runs ADD COLUMN saved_commit TEXT',
  'ALTER TABLE run_group_runs ADD COLUMN cleanup_error TEXT',
  'ALTER TABLE run_group_runs ADD COLUMN unconfirmed INTEGER',
]

const SCHEMA = `
CREATE TABLE IF NOT EXISTS run_groups (
  id           TEXT PRIMARY KEY,
  project_path TEXT NOT NULL,
  base_ref     TEXT,
  prompt       TEXT NOT NULL,
  approval     TEXT,
  created_at   INTEGER NOT NULL,
  source_thread_id TEXT,
  kept_thread_id   TEXT,
  kept_at          INTEGER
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
  stopped_at          INTEGER,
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
  source_thread_id: string | null
  kept_thread_id: string | null
  kept_at: number | null
  target_folder?: string | null
  target_branch?: string | null
  kept_folder?: string | null
  kept_branch?: string | null
  keeping_at?: number | null
  keep_backup?: string | null
  keep_note?: string | null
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
  stopped_at: number | null
  saved_branch?: string | null
  saved_commit?: string | null
  cleanup_error?: string | null
  unconfirmed?: number | null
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
  stoppedAt?: number
  savedBranch?: string
  savedCommit?: string
  cleanupError?: string
  /** Its prompt was sent but never confirmed; the chat may have taken it. */
  unconfirmed?: boolean
}

export type StoredGroup = {
  id: string
  projectPath: string
  baseRef?: string
  prompt: string
  approval?: ApprovalMode
  createdAt: number
  sourceThreadId?: string
  keptThreadId?: string
  keptAt?: number
  /** Where a kept run's changes were to go when the runs started. */
  startTarget?: RunGroupFolder
  keptInto?: RunGroupFolder
  /** Set while a Keep runs, with the backup of the folder it may touch; a restart finds it. */
  keepingAt?: number
  keepBackup?: string
  keepNote?: string
  runs: StoredRun[]
}

const folderOf = (folder: string, branch: string | null | undefined): RunGroupFolder => ({
  folder,
  ...(branch ? { branch } : {}),
})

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
    for (const statement of ADDED_COLUMNS) {
      try {
        db.exec(statement)
      } catch {
        // The column is there already.
      }
    }
    this.#insertGroup = db.prepare(
      `INSERT INTO run_groups (id, project_path, base_ref, prompt, approval, created_at, source_thread_id, target_folder, target_branch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        group.sourceThreadId ?? null,
        group.startTarget?.folder ?? null,
        group.startTarget?.branch ?? null,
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
      stoppedAt: 'stopped_at',
      savedBranch: 'saved_branch',
      savedCommit: 'saved_commit',
      cleanupError: 'cleanup_error',
      unconfirmed: 'unconfirmed',
    } satisfies Record<keyof typeof fields, string>
    const entries = Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, typeof value === 'boolean' ? Number(value) : value]) as Array<
      [keyof typeof fields, string | number]
    >
    if (entries.length === 0) return
    const assignments = entries.map(([key]) => `${columns[key]} = ?`).join(', ')
    this.#db
      .prepare(`UPDATE run_group_runs SET ${assignments} WHERE group_id = ? AND position = ?`)
      .run(...entries.map(([, value]) => value), groupId, position)
  }

  /** Forget why a run's checkout stayed, before trying again. */
  clearCleanupError(groupId: string, position: number): void {
    this.#db
      .prepare(`UPDATE run_group_runs SET cleanup_error = NULL WHERE group_id = ? AND position = ?`)
      .run(groupId, position)
  }

  /** Remember the run the person kept and where its changes went; the Keep is over. */
  keep(groupId: string, threadId: string, at: number, into: RunGroupFolder): void {
    this.#db
      .prepare(
        `UPDATE run_groups SET kept_thread_id = ?, kept_at = ?, kept_folder = ?, kept_branch = ?,
           keeping_at = NULL, keep_backup = NULL, keep_note = NULL WHERE id = ?`,
      )
      .run(threadId, at, into.folder, into.branch ?? null, groupId)
  }

  /** A Keep starts: a restart that finds this knows the folder may hold part of it. */
  startKeeping(groupId: string, at: number, backup: string): void {
    this.#db
      .prepare(
        `UPDATE run_groups SET keeping_at = ?, keep_backup = ?, keep_note = NULL WHERE id = ?`,
      )
      .run(at, backup, groupId)
  }

  /** A Keep ended without keeping, with what a person should know about it. */
  stopKeeping(groupId: string, note?: string): void {
    this.#db
      .prepare(
        `UPDATE run_groups SET keeping_at = NULL, keep_backup = NULL, keep_note = ? WHERE id = ?`,
      )
      .run(note ?? null, groupId)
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
      ...(run.stopped_at !== null && run.stopped_at !== undefined
        ? { stoppedAt: run.stopped_at }
        : {}),
      ...(run.saved_branch ? { savedBranch: run.saved_branch } : {}),
      ...(run.saved_commit ? { savedCommit: run.saved_commit } : {}),
      ...(run.cleanup_error ? { cleanupError: run.cleanup_error } : {}),
      ...(run.unconfirmed ? { unconfirmed: true } : {}),
    }))
    return {
      id: row.id,
      projectPath: row.project_path,
      ...(row.base_ref ? { baseRef: row.base_ref } : {}),
      prompt: row.prompt,
      ...(row.approval ? { approval: row.approval as ApprovalMode } : {}),
      createdAt: row.created_at,
      ...(row.source_thread_id ? { sourceThreadId: row.source_thread_id } : {}),
      ...(row.kept_thread_id ? { keptThreadId: row.kept_thread_id } : {}),
      ...(row.kept_at !== null && row.kept_at !== undefined ? { keptAt: row.kept_at } : {}),
      ...(row.target_folder ? { startTarget: folderOf(row.target_folder, row.target_branch) } : {}),
      ...(row.kept_folder ? { keptInto: folderOf(row.kept_folder, row.kept_branch) } : {}),
      ...(row.keeping_at !== null && row.keeping_at !== undefined
        ? { keepingAt: row.keeping_at }
        : {}),
      ...(row.keep_backup ? { keepBackup: row.keep_backup } : {}),
      ...(row.keep_note ? { keepNote: row.keep_note } : {}),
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
  /** Whether a queued chat's queue is held (paused after Stop or restart, not actively draining). */
  queueHeld?(threadId: string): boolean
  /** Whether the chat's last turn was cut when the app closed and none has ended since. */
  isStopped?(threadId: string): boolean
  /** How the chat's latest turn ended, from its history. */
  lastTurn?(threadId: string): 'done' | 'stopped' | 'failed' | undefined
  /** The same removal as `thread.discardWorktree`: refuses uncommitted work unless `force`. */
  removeCheckout(threadId: string, force: boolean): Promise<void>
  /** Stop the chat's turn, the way Stop does. */
  interrupt(threadId: string): Promise<void>
  /** Why the chat's last turn failed, in words to show, when that is known. */
  failure(threadId: string): string | undefined
  /** A removal of the chat's checkout began and could not take its folder away. */
  leftBehind?(threadId: string): Promise<boolean>
  /** The chat's own checkout, when it has one; a kept run's changes go there, else to the project. */
  folder(threadId: string): string | undefined
  /** Do this while no chat works in the folder and none may start to; refuses when one does. */
  whileIdle<T>(folder: string, work: () => Promise<T>): Promise<T>
  /** Absent means the project folder itself, which is where a removed run's branch is read. */
  git?: GitCommand
}

export type RunGroupOptions = {
  /** Where Keep puts its byte copies of the files it is about to change. */
  backups?: string
  /** How long Keep waits for the runs it stopped. */
  stopWaitMs?: number
}

/** How a run's chat is made and given the prompt: the same paths as `thread.start` and `thread.sendTurn`. */
export type RunGroupStarts = {
  startChat(input: {
    projectPath: string
    baseRef?: string
    approval?: ApprovalMode
    setup: RunGroupRunSetup
    /** What the chat list calls it. */
    name: string
  }): Promise<string>
  /**
   * `submission`: with it the server keeps the prompt as the chat's first message, whatever
   * the agent reports. Its `local:` is what a restore point is found by.
   */
  sendPrompt(threadId: string, prompt: string, submission: string): Promise<void>
}

export type RunGroupStart = {
  projectPath: string
  prompt: string
  baseRef?: string | undefined
  approval?: ApprovalMode | undefined
  sourceThreadId?: string | undefined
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

/** A request that ended without an answer: the turn may have started anyway. */
const NO_ANSWER = /timed? ?out|time-out|did not (?:answer|finish)|no answer|not finish in time/i

/** Restart notices written by restart recovery; they end a turn as stopped, not failed. */
const RESTART_NOTICES = new Set(
  inEveryProductName(
    (name) => `Turn interrupted: ${name} restarted. Send a new message to continue.`,
  ),
)

/**
 * Why a chat's last turn failed, in words to show: the server's error for it, or the error
 * row an agent sent (a usage limit, an API error), first line only. Nothing when the last
 * turn left neither.
 */
export function lastTurnFailure(history: readonly DomainEvent[]): string | undefined {
  for (let at = history.length - 1; at >= 0; at -= 1) {
    const event = history[at]!
    if (event.type === 'thread.error') return event.message.trim() || undefined
    if (event.type === 'item.completed' && event.item.type === 'error')
      return event.item.text?.trim().split(/\r?\n/)[0] || undefined
    if (event.type === 'turn.started') return undefined
  }
  return undefined
}

/** How a chat's latest turn ended, from its history: done, stopped, failed, or none yet. */
export function lastTurnState(
  history: readonly DomainEvent[],
): 'done' | 'stopped' | 'failed' | undefined {
  for (let at = history.length - 1; at >= 0; at -= 1) {
    const event = history[at]!
    if (event.type === 'turn.completed') {
      if (event.status === 'failed') return 'failed'
      if (event.status === 'interrupted') return 'stopped'
      return 'done'
    }
    if (event.type === 'thread.error') {
      return RESTART_NOTICES.has(event.message) ? 'stopped' : 'failed'
    }
    if (event.type === 'turn.started') return undefined
  }
  return undefined
}

/** Runs start from a branch, and the chat's own checkout has none out. */
export const CHAT_NOT_ON_A_BRANCH =
  "This chat's checkout is not on a branch, so parallel runs cannot start from it. Create or switch to a branch in it first."

/** Why a run has no chat: the person stopped the group before its turn came. */
export const RUN_STOPPED_BEFORE_START = 'Stopped before this run started.'

const BUSY: ReadonlySet<RunGroupRunState> = new Set(['starting', 'working', 'needs_you'])

const RUN_NAME_MAX = 64

/** A run's chat in the chat list: its number and how the prompt starts. */
export function runName(position: number, prompt: string): string {
  const name = `Run ${position + 1}: ${prompt.trim().replace(/\s+/g, ' ')}`
  const letters = [...name]
  if (letters.length <= RUN_NAME_MAX) return name
  return `${letters
    .slice(0, RUN_NAME_MAX - 1)
    .join('')
    .trimEnd()}…`
}

const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0] ?? ''
const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error'

const describeFolder = (target: RunGroupFolder): string =>
  target.branch
    ? `${target.folder} on branch ${target.branch}`
    : `${target.folder} (not on a branch)`

/**
 * Tries again to put back what a Keep left behind. Copies of files somebody changed since stay
 * where they are, as the message then said; a file that still cannot be written stops this Keep.
 */
function putBackEarlier(copies: string): void {
  const result = restoreBackup(copies)
  if (result.left.length > 0)
    throw new Error(
      `An earlier Keep is not undone yet. ${restoreTrouble(result, copies)} Close the programs that use these files, then keep again.`,
    )
  if (!holdsLeftCopies(copies)) rmSync(copies, { recursive: true, force: true })
}

export class RunGroups {
  readonly #table: RunGroupTable
  readonly #reads: RunGroupReads
  readonly #git: GitCommand
  readonly #backups: string
  readonly #stopWaitMs: number
  /** Groups whose runs are being started now; their unstarted runs are `starting`, not lost. */
  readonly #starting = new Map<string, Promise<void>>()
  /** Groups the person stopped while their runs were still being started. */
  readonly #cancelled = new Set<string>()
  /** One change at a time per group: keep, stop and removing a checkout wait for each other. */
  readonly #locks = new Map<string, Promise<unknown>>()
  /** Groups with a Keep under way in this process. */
  readonly #keeping = new Set<string>()
  /** What a run without a checkout changed, by its chat: it stays so while its branch does. */
  readonly #atRest = new Map<string, { tip: string; result: RunGroupRunResult }>()

  constructor(table: RunGroupTable, reads: RunGroupReads, options: RunGroupOptions = {}) {
    this.#table = table
    this.#reads = reads
    this.#git = reads.git ?? runGitCommand
    this.#backups = options.backups ?? path.join(os.tmpdir(), 'tastecode-run-keep')
    this.#stopWaitMs = options.stopWaitMs ?? STOP_WAIT_MS
    this.#recover()
  }

  /**
   * A Keep the app closed during: its folder may hold part of the patch. Put the
   * touched files back from the byte copies made before the first write, before
   * anyone can read the group, and say what happened.
   */
  #recover(): void {
    // A stand-in store without the table (server tests) has nothing to recover.
    if (typeof this.#table?.list !== 'function') return
    for (const group of this.#table.list()) {
      if (group.keepingAt === undefined) continue
      const backup = group.keepBackup
      if (backup && hasBackup(backup)) {
        const result = (() => {
          try {
            return restoreBackup(backup)
          } catch {
            return { left: ['(the list of files)'], changed: [] }
          }
        })()
        const trouble = restoreTrouble(result, backup)
        if (!trouble) {
          rmSync(backup, { recursive: true, force: true })
          this.#table.stopKeeping(group.id, KEEP_INTERRUPTED_RESTORED)
        } else {
          this.#table.stopKeeping(
            group.id,
            `${PRODUCT_NAME} closed during Keep and put the folder back where nobody changed it since. ${trouble}`,
          )
        }
      } else {
        if (backup) rmSync(backup, { recursive: true, force: true })
        this.#table.stopKeeping(group.id, KEEP_INTERRUPTED_UNTOUCHED)
      }
    }
  }

  /** The copies earlier Keeps of the group left to put back, newest first, and a free folder. */
  #copiesOf(groupId: string) {
    const folder = (count: number) =>
      path.join(this.#backups, count === 1 ? groupId : `${groupId}-${count}`)
    const names = existsSync(this.#backups) ? readdirSync(this.#backups) : []
    const counts = names
      .flatMap((name) => {
        if (name === groupId) return [1]
        const count = name.startsWith(`${groupId}-`) ? name.slice(groupId.length + 1) : ''
        return /^[1-9]\d*$/.test(count) ? [Number(count)] : []
      })
      .filter((count) => {
        if (hasBackup(folder(count)) || holdsLeftCopies(folder(count))) return true
        rmSync(folder(count), { recursive: true, force: true })
        return false
      })
      .sort((left, right) => right - left)
    return {
      earlier: counts.map(folder).filter(hasBackup),
      next: folder((counts[0] ?? 0) + 1),
    }
  }

  async #exclusive<T>(groupId: string, work: () => Promise<T>): Promise<T> {
    const before = this.#locks.get(groupId) ?? Promise.resolve()
    const next = before.then(work, work)
    const settled = next.catch(() => undefined)
    this.#locks.set(groupId, settled)
    try {
      return await next
    } finally {
      if (this.#locks.get(groupId) === settled) this.#locks.delete(groupId)
    }
  }

  /**
   * Store the group and answer with it; its runs start behind that answer, which may
   * take minutes in a large repository, and `list` says how far they are.
   */
  async start(request: RunGroupStart, starts: RunGroupStarts): Promise<RunGroup> {
    const active = this.#activeRuns()
    if (active + request.runs.length > RUN_GROUP_MAX_ACTIVE_RUNS) {
      throw new Error(
        `Up to ${RUN_GROUP_MAX_ACTIVE_RUNS} runs can work at once, and ${active} ${active === 1 ? 'is' : 'are'} working now. Wait for them or stop a group, then start again.`,
      )
    }
    const startTarget = await this.#targetOf(request.projectPath, request.sourceThreadId)
    // A chat with a checkout of its own: the runs start from its branch, which has the code
    // the prompt speaks of and is where Keep puts the changes.
    if (
      !request.baseRef &&
      request.sourceThreadId &&
      this.#reads.folder(request.sourceThreadId) !== undefined
    ) {
      if (!startTarget.branch) throw new Error(CHAT_NOT_ON_A_BRANCH)
      request = { ...request, baseRef: startTarget.branch }
    }
    const id = crypto.randomUUID()
    this.#table.add({
      id,
      projectPath: request.projectPath,
      ...(request.baseRef ? { baseRef: request.baseRef } : {}),
      prompt: request.prompt,
      ...(request.approval ? { approval: request.approval } : {}),
      createdAt: Date.now(),
      ...(request.sourceThreadId ? { sourceThreadId: request.sourceThreadId } : {}),
      startTarget,
      runs: request.runs,
    })
    this.#starting.set(
      id,
      Promise.resolve()
        .then(() => this.#startRuns(id, request, starts))
        .catch((error: unknown) =>
          console.error(`[parallel] starting the runs failed: ${messageOf(error)}`),
        )
        .finally(() => {
          this.#starting.delete(id)
          this.#cancelled.delete(id)
        }),
    )
    return this.#view(this.#table.get(id)!)
  }

  /** Settles once each run of the group was started, or could not be. */
  async whenStarted(groupId: string): Promise<void> {
    await this.#starting.get(groupId)
  }

  /**
   * One run after another: each makes a git worktree in the same repository, and
   * one chat's failure must not stop the rest. Every run gets the prompt as soon
   * as its chat exists.
   */
  async #startRuns(id: string, request: RunGroupStart, starts: RunGroupStarts): Promise<void> {
    for (const [position, setup] of request.runs.entries()) {
      if (this.#cancelled.has(id)) {
        this.#table.update(id, position, { error: RUN_STOPPED_BEFORE_START })
        continue
      }
      let threadId: string | undefined
      try {
        threadId = await starts.startChat({
          projectPath: request.projectPath,
          ...(request.baseRef ? { baseRef: request.baseRef } : {}),
          ...(request.approval ? { approval: request.approval } : {}),
          setup,
          name: runName(position, request.prompt),
        })
        const checkout = this.#reads.checkout(threadId)
        const baseCommit = checkout ? await this.#head(checkout.path) : undefined
        this.#table.update(id, position, {
          threadId,
          ...(checkout ? { branch: checkout.branch } : {}),
          ...(baseCommit ? { baseCommit } : {}),
        })
      } catch (error) {
        this.#table.update(id, position, { error: messageOf(error) })
        continue
      }
      // Stopped while its checkout and its agent started: the chat stays, without the prompt.
      if (this.#cancelled.has(id)) {
        this.#table.update(id, position, { stoppedAt: Date.now() })
        continue
      }
      try {
        await starts.sendPrompt(threadId, request.prompt, `local:${crypto.randomUUID()}`)
        this.#table.update(id, position, { promptSentAt: Date.now() })
      } catch (error) {
        // A request that timed out may still have started the turn, and a chat
        // that works now plainly took it: neither is a failure.
        const busy = this.#isBusy(threadId)
        this.#table.update(id, position, {
          error: messageOf(error),
          ...(busy || NO_ANSWER.test(messageOf(error)) ? { unconfirmed: true } : {}),
        })
      }
      // Stopped while the prompt was on its way, before the chat counted as working.
      if (this.#cancelled.has(id)) await this.#interruptAll(this.#table.get(id)!)
    }
  }

  /** Current run state derived from the chat, treating held queues as idle rather than busy. */
  #chatState(threadId: string): RunGroupRunState {
    const raw = this.#reads.status(threadId)
    if (raw === 'queued' && this.#reads.queueHeld?.(threadId)) {
      if (this.#reads.isStopped?.(threadId)) return 'stopped'
      return this.#reads.lastTurn?.(threadId) ?? 'done'
    }
    const state = STATES[raw]
    if (BUSY.has(state)) return state
    if (this.#reads.isStopped?.(threadId)) return 'stopped'
    if (state === 'done') return this.#reads.lastTurn?.(threadId) ?? 'done'
    return state
  }

  #isBusy(threadId: string): boolean {
    return BUSY.has(this.#chatState(threadId))
  }

  /** Runs of every group that work now, or are about to start. */
  #activeRuns(): number {
    let count = 0
    for (const group of this.#table.list()) count += this.#activeIn(group)
    return count
  }

  #activeIn(group: StoredGroup): number {
    return group.runs.filter((run) =>
      run.threadId ? this.#isBusy(run.threadId) : !run.error && this.#starting.has(group.id),
    ).length
  }

  /**
   * Newest first; with `groupIds`, those and the groups a run of which works now. One group
   * after another: each run asks git several things, and a folder may have many groups.
   */
  async list(projectPath?: string, groupIds?: readonly string[]): Promise<RunGroup[]> {
    const views: RunGroup[] = []
    for (const group of this.#table.list(projectPath)) {
      if (groupIds && !groupIds.includes(group.id) && this.#activeIn(group) === 0) continue
      views.push(await this.#view(group))
    }
    return views
  }

  async get(groupId: string): Promise<RunGroup | undefined> {
    const group = this.#table.get(groupId)
    return group ? this.#view(group) : undefined
  }

  /**
   * Remove one run's checkout on the person's request, the way a chat's checkout
   * is discarded anywhere else: its chat is closed (it leaves the chat list, its
   * transcript is kept) and its branch stays, and so do the other runs. Its
   * uncommitted and untracked work is saved on its branch first; if that cannot
   * be done, the checkout stays and this fails. `force` no longer throws that work
   * away: it only deletes the files an earlier removal could not.
   */
  async removeCheckout(groupId: string, threadId: string, force: boolean): Promise<RunGroup> {
    return this.#exclusive(groupId, async () => {
      const group = this.#table.get(groupId)
      if (!group) throw new Error('This group of runs no longer exists.')
      const run = group.runs.find((entry) => entry.threadId === threadId)
      if (!run) throw new Error('That chat is not a run of this group.')
      if (this.#isBusy(threadId)) throw new Error('This run is still working. Stop it first.')
      const checkout = this.#reads.checkout(threadId)
      // A removal that began saved the work first. Git no longer knows the folder that is left,
      // so nothing can be saved from it, and the removal itself asks about files that came since.
      const left = checkout !== undefined && (await this.#reads.leftBehind?.(threadId)) === true
      if (checkout && !left) {
        const saved = await saveWork(
          this.#git,
          checkout.path,
          saveMessage(run.position, 'its checkout was removed'),
          run.branch,
        ).catch((error: unknown) => {
          throw new Error(
            `This run's work could not be saved, so its checkout stays: ${errorText(error)}`,
          )
        })
        await this.#recordBranchTip(groupId, run, checkout.path, saved)
      }
      await this.#reads.removeCheckout(threadId, left && force).catch((error: unknown) => {
        if (!left || force || !(error instanceof WorktreeDirty)) throw error
        throw new Error(
          `Run ${run.position + 1}'s work is saved on its branch, but files are left in ${checkout!.path}. Remove it with force to delete them.`,
        )
      })
      return this.#view(this.#table.get(groupId)!)
    })
  }

  /**
   * Stop every run that is still starting, working or waiting for the person.
   * Runs not started yet are not started; finished runs stay as they are.
   */
  async stop(groupId: string): Promise<RunGroup> {
    const group = this.#table.get(groupId)
    if (!group) throw new Error('This group of runs no longer exists.')
    if (this.#starting.has(groupId)) this.#cancelled.add(groupId)
    await this.#interruptAll(group)
    return this.#view(this.#table.get(groupId)!)
  }

  /** Interrupt every run whose chat works now, whatever its stored error says. */
  async #interruptAll(group: StoredGroup): Promise<StoredRun[]> {
    const busy = group.runs.filter((run) => run.threadId && this.#isBusy(run.threadId))
    await Promise.all(
      busy.map(async (run) => {
        this.#table.update(group.id, run.position, { stoppedAt: Date.now() })
        await this.#reads.interrupt(run.threadId!).catch(() => undefined)
      }),
    )
    return busy
  }

  /**
   * Keep one run. In order, one Keep per group at a time:
   * 1. refuse while the chosen run, the source chat, or any other chat in the
   *    target folder works, or when the target folder or its branch changed
   *    since the start and the person has not agreed to the new one;
   * 2. save the kept run's working tree on its branch, make its patch as bytes
   *    in a file with diff settings neutralised, refuse submodule changes, and
   *    check with `git apply --check` before stopping any other run;
   * 3. stop every other working run and wait until none works;
   * 4. re-check the target folder/branch and apply the patch under the target
   *    lock all or nothing (see applyPatch: a re-check, byte copies, put back on
   *    failure);
   * 5. save every other run's work on its own branch and remove its checkout
   *    without force; a checkout that cannot be saved or removed stays, with why.
   */
  async keep(groupId: string, threadId: string, into?: RunGroupFolder): Promise<RunGroup> {
    return this.#exclusive(groupId, () => this.#keep(groupId, threadId, into))
  }

  async #keep(groupId: string, threadId: string, into?: RunGroupFolder): Promise<RunGroup> {
    const stored = this.#table.get(groupId)
    if (!stored) throw new Error('This group of runs no longer exists.')
    if (stored.keptThreadId) throw new Error('A run of this group was kept already.')
    const run = stored.runs.find((entry) => entry.threadId === threadId)
    if (!run) throw new Error('That chat is not a run of this group.')
    if (!run.baseCommit || !run.branch) throw new Error('This run has no changes to keep.')
    if (this.#starting.has(groupId))
      throw new Error('These runs are still starting. Keep one when all of them have started.')
    if (this.#isBusy(threadId))
      throw new Error('This run is still working. Wait for it or stop it, then keep it.')
    if (stored.sourceThreadId && this.#isBusy(stored.sourceThreadId)) {
      throw new Error(
        'The chat you started these runs from is still working. Wait for it or stop it, then keep a run.',
      )
    }
    const target = await this.#targetOf(stored.projectPath, stored.sourceThreadId)
    if (into) {
      if (into.folder !== target.folder || into.branch !== target.branch)
        throw new Error(
          `The folder changed meanwhile: it is now ${describeFolder(target)}. Nothing was changed.`,
        )
    } else if (
      stored.startTarget &&
      (stored.startTarget.folder !== target.folder || stored.startTarget.branch !== target.branch)
    ) {
      throw new Error(
        `The changes would now go to ${describeFolder(target)}, not ${describeFolder(stored.startTarget)} as when these runs started. Keep again to confirm.`,
      )
    }

    // What an earlier Keep could not put back exists only in its copies. They are put back before
    // this one starts, and it never writes over a folder that still holds some.
    const { earlier, next: backup } = this.#copiesOf(groupId)
    let keepingStarted = false
    let restoreFailed = false
    try {
      // Checked while target is idle and before any other run is stopped, so a busy
      // folder, conflict, submodule change or unfinished merge leaves other runs working.
      const prepared = await this.#reads.whileIdle(target.folder, async () => {
        for (const copies of earlier) putBackEarlier(copies)
        const tip = await this.#keptTip(stored, run)
        const submodules = await changedSubmodules(this.#git, tip.repo, run.baseCommit!, tip.commit)
        if (submodules.length > 0) throw submoduleRefusal(submodules)
        const patchFile = path.join(backup, 'changes.patch')
        mkdirSync(backup, { recursive: true })
        const size = await writePatch(
          this.#git,
          tip.repo,
          run.baseCommit!,
          tip.commit,
          patchFile,
        ).catch((error: unknown) => {
          throw new Error(
            `This run's changes could not be read: ${errorText(error)} Nothing was changed.`,
          )
        })
        let root = target.folder
        if (size > 0) {
          const top = await this.#git(target.folder, ['rev-parse', '--show-toplevel'])
          root =
            top.code === 0 && top.stdout.trim() ? path.resolve(top.stdout.trim()) : target.folder
          await this.#checkPatchFits(root, patchFile)
        }
        return { patchFile, size, root }
      })

      this.#table.startKeeping(groupId, Date.now(), backup)
      this.#keeping.add(groupId)
      keepingStarted = true

      await this.#stopAndWait(stored)
      const nowTarget = await this.#targetOf(stored.projectPath, stored.sourceThreadId)
      if (nowTarget.folder !== target.folder || nowTarget.branch !== target.branch) {
        throw new Error(
          `The folder changed meanwhile: it is now ${describeFolder(nowTarget)}. Nothing was changed.`,
        )
      }
      if (prepared.size > 0) {
        await this.#reads.whileIdle(target.folder, () =>
          applyPatch(this.#git, prepared.root, prepared.patchFile, backup),
        )
      }
      this.#table.keep(groupId, threadId, Date.now(), target)
    } catch (error) {
      restoreFailed = error instanceof KeepRestoreError
      if (keepingStarted) this.#table.stopKeeping(groupId)
      throw error
    } finally {
      if (keepingStarted) this.#keeping.delete(groupId)
      // A backup that could not be put back stays where the error says it is.
      if (!restoreFailed) rmSync(backup, { recursive: true, force: true })
    }

    const keptPosition = run.position
    for (const entry of this.#table.get(groupId)!.runs) {
      if (!entry.threadId) continue
      await this.#saveAndRemove(groupId, entry, keptPosition)
    }
    return this.#view(this.#table.get(groupId)!)
  }

  /** Dry-run `git apply --check` before stopping other runs; `applyPatch` re-checks under the target lock. */
  async #checkPatchFits(root: string, patchFile: string): Promise<void> {
    const check = await keepGit(this.#git)(
      root,
      [
        '-c',
        'apply.whitespace=nowarn',
        '-c',
        'apply.ignoreWhitespace=no',
        'apply',
        '-p1',
        '--whitespace=nowarn',
        '--binary',
        '--check',
        patchFile,
      ],
      { timeoutMs: KEEP_GIT_TIMEOUT_MS, userAction: true },
    )
    if (check.code !== 0) {
      throw new Error(
        `These changes do not fit the folder as it is now: ${gitSentence(check.stderr)} Nothing was changed.`,
      )
    }
  }

  /** Interrupt every working run and wait until none works; refuse if one will not stop. */
  async #stopAndWait(group: StoredGroup): Promise<void> {
    const stopped = await this.#interruptAll(group)
    if (stopped.length === 0) return
    const until = Date.now() + this.#stopWaitMs
    for (;;) {
      const still = stopped.filter((run) => this.#isBusy(run.threadId!))
      if (still.length === 0) return
      if (Date.now() > until)
        throw new Error(
          `Run ${still.map((entry) => entry.position + 1).join(', ')} did not stop. Nothing was changed.`,
        )
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  /** The commit holding everything the kept run left, its working tree saved on its branch first. */
  async #keptTip(group: StoredGroup, run: StoredRun): Promise<{ repo: string; commit: string }> {
    const checkout = this.#reads.checkout(run.threadId!)
    // What is left of a removal that began was saved before it (see removeCheckout).
    if (!checkout || (await this.#reads.leftBehind?.(run.threadId!))) {
      const tipBranch = run.savedBranch ?? run.branch
      const tip = tipBranch
        ? await this.#git(group.projectPath, [
            'rev-parse',
            '--verify',
            `refs/heads/${tipBranch}^{commit}`,
          ])
        : undefined
      if (tip?.code === 0) return { repo: group.projectPath, commit: tip.stdout.trim() }
      if (run.savedCommit) {
        const savedTip = await this.#git(group.projectPath, [
          'rev-parse',
          '--verify',
          `${run.savedCommit}^{commit}`,
        ])
        if (savedTip.code === 0) return { repo: group.projectPath, commit: savedTip.stdout.trim() }
      }
      throw new Error(`This run's branch ${tipBranch} is gone, so there is nothing to keep.`)
    }
    const unfinished = await unfinishedOperation(this.#git, checkout.path)
    if (unfinished)
      throw new Error(
        `Run ${run.position + 1} stopped in the middle of ${unfinished}, so its files may hold conflict markers. Finish or undo it in that run first. Nothing was changed.`,
      )
    const dirty = await dirtySubmodules(this.#git, checkout.path)
    if (dirty.length > 0) throw submoduleRefusal(dirty)
    const saved = await saveWork(
      this.#git,
      checkout.path,
      saveMessage(run.position, `run ${run.position + 1} was kept`),
      run.branch,
    ).catch((error: unknown) => {
      throw new Error(`This run's work could not be read: ${errorText(error)} Nothing was changed.`)
    })
    await this.#recordBranchTip(group.id, run, checkout.path, saved)
    const head = saved?.commit ?? (await this.#head(checkout.path))
    if (!head) throw new Error(`This run's work could not be read. Nothing was changed.`)
    return { repo: checkout.path, commit: head }
  }

  /** Record either the saved commit or a clean branch switch so the tip stays visible after checkout removal. */
  async #recordBranchTip(
    groupId: string,
    run: StoredRun,
    checkoutPath: string,
    saved: SavedWork | undefined,
  ): Promise<void> {
    if (saved) {
      this.#table.update(groupId, run.position, toSaved(saved))
      return
    }
    const current = await this.#currentBranch(checkoutPath)
    if (!current || current === run.branch) return
    const head = await this.#head(checkoutPath)
    if (head) this.#table.update(groupId, run.position, { savedBranch: current, savedCommit: head })
  }

  /** After a Keep: save one run's work on its branch, then remove its checkout without force. */
  async #saveAndRemove(groupId: string, run: StoredRun, keptPosition: number): Promise<void> {
    const checkout = this.#reads.checkout(run.threadId!)
    if (!checkout) return
    this.#table.clearCleanupError(groupId, run.position)
    try {
      // What is left of a removal that began was saved before it (see removeCheckout).
      if (!(await this.#reads.leftBehind?.(run.threadId!))) {
        const saved = await saveWork(
          this.#git,
          checkout.path,
          saveMessage(run.position, `run ${keptPosition + 1} was kept`),
          run.branch,
        )
        await this.#recordBranchTip(groupId, run, checkout.path, saved)
      }
    } catch (error) {
      this.#table.update(groupId, run.position, {
        cleanupError: `Its work could not be saved, so its checkout stays: ${errorText(error)}`,
      })
      return
    }
    try {
      await this.#reads.removeCheckout(run.threadId!, false)
    } catch (error) {
      this.#table.update(groupId, run.position, {
        cleanupError: `Its checkout stays: ${firstLine(errorText(error))}`,
      })
    }
  }

  /** The folder a kept run's changes go to, and the branch it has checked out now. */
  async #targetOf(
    projectPath: string,
    sourceThreadId: string | undefined,
  ): Promise<RunGroupFolder> {
    const folder = (sourceThreadId ? this.#reads.folder(sourceThreadId) : undefined) ?? projectPath
    const head = await this.#git(folder, ['symbolic-ref', '-q', '--short', 'HEAD'])
    const branch = head.code === 0 ? head.stdout.trim() : ''
    return folderOf(folder, branch || undefined)
  }

  async #view(group: StoredGroup): Promise<RunGroup> {
    const starting = this.#starting.has(group.id)
    const [runs, target] = await Promise.all([
      Promise.all(group.runs.map((run) => this.#runView(group, run, starting))),
      group.keptThreadId
        ? Promise.resolve(undefined)
        : this.#targetOf(group.projectPath, group.sourceThreadId),
    ])
    return {
      id: group.id,
      projectPath: group.projectPath,
      ...(group.baseRef ? { baseRef: group.baseRef } : {}),
      prompt: group.prompt,
      ...(group.approval ? { approval: group.approval } : {}),
      createdAt: group.createdAt,
      ...(group.sourceThreadId ? { sourceThreadId: group.sourceThreadId } : {}),
      ...(group.keptThreadId ? { keptThreadId: group.keptThreadId } : {}),
      ...(group.keptAt !== undefined ? { keptAt: group.keptAt } : {}),
      ...(target ? { target } : {}),
      ...(group.startTarget ? { startTarget: group.startTarget } : {}),
      ...(group.keptInto ? { keptInto: group.keptInto } : {}),
      ...(this.#keeping.has(group.id) ? { keeping: true } : {}),
      ...(group.keepNote ? { keepNote: group.keepNote } : {}),
      runs,
    }
  }

  async #runView(group: StoredGroup, run: StoredRun, starting: boolean): Promise<RunGroupRun> {
    const checkout = run.threadId ? this.#reads.checkout(run.threadId) : undefined
    let state: RunGroupRunState
    let error: string | undefined
    if (!run.threadId) {
      // No chat: nothing can be working, so a missing start is plainly a failure.
      error = run.error ?? (!starting ? RUN_INTERRUPTED : undefined)
      state = error ? 'failed' : 'starting'
    } else {
      const chat = this.#chatState(run.threadId)
      const ended = this.#reads.lastTurn?.(run.threadId)
      if (BUSY.has(chat)) {
        // The chat says it works: that wins over any stored error.
        state = chat
      } else if (run.promptSentAt !== undefined) {
        state = chat
        if (chat === 'failed') error = this.#reads.failure(run.threadId)
      } else if (starting && run.stoppedAt === undefined) {
        state = 'starting'
      } else if (run.error && !run.unconfirmed) {
        // The prompt was refused with a reason.
        state = 'failed'
        error = run.error
      } else if (chat === 'failed') {
        state = 'failed'
        error = this.#reads.failure(run.threadId) ?? run.error
      } else if (chat === 'stopped') {
        state = 'stopped'
      } else {
        // Sent but never confirmed (a timeout, or the app closed meanwhile).
        state = 'unconfirmed'
      }
      // A stopped run that has not been given a new completed turn since stays stopped.
      if (
        run.stoppedAt !== undefined &&
        (state === 'done' || state === 'unconfirmed') &&
        !error &&
        ended !== 'done'
      )
        state = 'stopped'
    }
    const branch =
      (checkout ? ((await this.#currentBranch(checkout.path)) ?? checkout.branch) : undefined) ??
      run.savedBranch ??
      run.branch
    const result =
      run.threadId && run.baseCommit && branch
        ? checkout
          ? await this.#result(group.projectPath, run.baseCommit, branch, checkout)
          : await this.#resultAtRest(
              group.projectPath,
              run.threadId,
              run.baseCommit,
              branch,
              run.savedCommit,
            )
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
      ...(run.savedBranch && run.savedCommit
        ? { saved: { branch: run.savedBranch, commit: run.savedCommit } }
        : {}),
      ...(run.cleanupError ? { cleanupError: run.cleanupError } : {}),
    }
  }

  async #currentBranch(checkoutPath: string): Promise<string | undefined> {
    const head = await this.#git(checkoutPath, ['symbolic-ref', '-q', '--short', 'HEAD'])
    const name = head.stdout.trim()
    return head.code === 0 && name ? name : undefined
  }

  async #head(checkoutPath: string): Promise<string | undefined> {
    const head = await this.#git(checkoutPath, ['rev-parse', 'HEAD'])
    const commit = head.stdout.trim()
    return head.code === 0 && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit) ? commit : undefined
  }

  /** A run whose checkout is gone: read again only when its branch moved. */
  async #resultAtRest(
    projectPath: string,
    threadId: string,
    base: string,
    branch: string,
    savedCommit?: string,
  ): Promise<RunGroupRunResult | undefined> {
    const found = await this.#git(projectPath, ['rev-parse', '--verify', `refs/heads/${branch}`])
    let refSpec: string
    let tip: string
    if (found.code === 0) {
      refSpec = `refs/heads/${branch}`
      tip = `${branch} ${found.stdout.trim()}`
    } else if (savedCommit) {
      const commitFound = await this.#git(projectPath, [
        'rev-parse',
        '--verify',
        `${savedCommit}^{commit}`,
      ])
      if (commitFound.code !== 0) return undefined
      refSpec = commitFound.stdout.trim()
      tip = `commit ${refSpec}`
    } else {
      return undefined
    }
    const known = this.#atRest.get(threadId)
    if (known?.tip === tip) return known.result
    const result = await this.#result(projectPath, base, refSpec, undefined)
    if (result) this.#atRest.set(threadId, { tip, result })
    return result
  }

  /**
   * Read from git what the run left: its commits since the start commit and
   * every file changed since then. A live checkout counts its uncommitted and
   * untracked files too; a removed one is read from its branch in the project.
   */
  async #result(
    projectPath: string,
    base: string,
    branchOrRef: string,
    checkout: RunCheckout | undefined,
  ): Promise<RunGroupRunResult | undefined> {
    const where = checkout?.path ?? projectPath
    const tip = checkout
      ? 'HEAD'
      : branchOrRef.startsWith('refs/') || /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(branchOrRef)
        ? branchOrRef
        : `refs/heads/${branchOrRef}`
    const [count, diff, untracked, status] = await Promise.all([
      this.#git(where, ['rev-list', '--count', `${base}..${tip}`]),
      this.#git(
        where,
        checkout
          ? [
              'diff',
              '--no-renames',
              '--no-relative',
              '--ignore-submodules=none',
              '--name-only',
              '-z',
              base,
            ]
          : ['diff', '--no-renames', '--no-relative', '--name-only', '-z', base, tip],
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
      checkout
        ? this.#git(where, [
            'status',
            '--porcelain',
            '--ignore-submodules=none',
            '--untracked-files=all',
          ])
        : Promise.resolve(undefined),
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

const toSaved = (saved: { branch: string; commit: string }) => ({
  savedBranch: saved.branch,
  savedCommit: saved.commit,
})

/** The commit message of a saved run: what it is and why it exists. */
function saveMessage(position: number, why: string): string {
  return [
    `Saved by ${PRODUCT_NAME}: run ${position + 1}'s uncommitted work`,
    '',
    `${PRODUCT_NAME} saved the uncommitted and untracked files of run ${position + 1} of a group of`,
    `parallel runs here when ${why}, before removing the run's checkout.`,
    'Files ignored by .gitignore were not saved.',
    '',
  ].join('\n')
}

function submoduleRefusal(paths: string[]): Error {
  const named = paths.slice(0, 3).join(', ')
  return new Error(
    paths.length === 1
      ? `This run changed the submodule ${named}, and Keep cannot carry submodule changes. Nothing was changed.`
      : `This run changed the submodules ${named}, and Keep cannot carry submodule changes. Nothing was changed.`,
  )
}
