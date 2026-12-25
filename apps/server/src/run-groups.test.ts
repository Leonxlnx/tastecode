import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ThreadInboxStatus } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CHAT_NOT_ON_A_BRANCH,
  lastTurnFailure,
  lastTurnState,
  RUN_INTERRUPTED,
  RUN_STOPPED_BEFORE_START,
  RunGroups,
  runGroupsEnabled,
  runName,
  type RunCheckout,
  type RunGroupStarts,
} from './run-groups.js'
import { Store } from './store.js'
import { runGitCommand } from './workspace-git.js'
import { createWorktree, removeWorktree, WorktreeDirty } from './worktree.js'

const roots: string[] = []
const stores: Store[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).trim()
}

/** A repository with one commit on `main`, a trees folder and a database file beside it. */
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-run-groups-'))
  roots.push(root)
  const repo = path.join(root, 'repo')
  execFileSync('git', ['init', '-b', 'main', repo], { windowsHide: true })
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'gc.auto', '0')
  // Files keep the line ends they were written with, whatever the machine's git says.
  git(repo, 'config', 'core.autocrlf', 'false')
  writeFileSync(path.join(repo, 'file.txt'), 'original\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'first')
  return { root, repo, trees: path.join(root, 'trees'), database: path.join(root, 'tc.db') }
}

/**
 * Stands in for the server's chats: a started chat gets a real private
 * checkout (the same createWorktree thread.start uses) and its prompt is
 * recorded instead of reaching an agent.
 */
function chats(repo: string, trees: string) {
  const checkouts = new Map<string, RunCheckout & { repoPath: string }>()
  const statuses = new Map<string, ThreadInboxStatus>()
  const prompts: Array<{ threadId: string; prompt: string }> = []
  const failing = new Set<number>()
  const names: string[] = []
  const submissions: string[] = []
  let started = 0
  const starts: RunGroupStarts = {
    async startChat({ baseRef, name }) {
      const position = started++
      names.push(name)
      if (failing.has(position)) throw new Error('Grok is not installed.')
      const threadId = `thread-${position}`
      const tree = await createWorktree(repo, threadId, trees, baseRef)
      checkouts.set(threadId, { path: tree.workPath, branch: tree.branch, repoPath: repo })
      return threadId
    },
    async sendPrompt(threadId, prompt, submission) {
      submissions.push(submission)
      prompts.push({ threadId, prompt })
      statuses.set(threadId, 'working')
    },
  }
  const interrupted: string[] = []
  const failures = new Map<string, string>()
  const folders = new Map<string, string>()
  const reads = {
    async interrupt(threadId: string) {
      interrupted.push(threadId)
      statuses.set(threadId, 'idle')
    },
    failure: (threadId: string) => failures.get(threadId),
    folder: (threadId: string) => folders.get(threadId),
    whileIdle: <T>(_folder: string, work: () => Promise<T>) => work(),
    checkout: (threadId: string) => {
      const checkout = checkouts.get(threadId)
      return checkout ? { path: checkout.path, branch: checkout.branch } : undefined
    },
    status: (threadId: string) => statuses.get(threadId) ?? 'idle',
    async removeCheckout(threadId: string, force: boolean) {
      const checkout = checkouts.get(threadId)
      if (!checkout) return
      await removeWorktree({ ...checkout, path: checkout.path }, force)
      checkouts.delete(threadId)
    },
  }
  return {
    starts,
    reads,
    prompts,
    statuses,
    failing,
    names,
    submissions,
    checkouts,
    interrupted,
    failures,
    folders,
  }
}

function open(database: string): Store {
  const store = new Store(database)
  stores.push(store)
  return store
}

const PROMPT = 'Keep the cart when a signed-out person checks out.'

/** Starts a group and waits until each of its runs was started; `start` answers before that. */
async function startAll(groups: RunGroups, ...request: Parameters<RunGroups['start']>) {
  const { id } = await groups.start(...request)
  await groups.whenStarted(id)
  return (await groups.get(id))!
}

/** Every file under a folder (its .git left out) with a hash of its bytes. */
function hashFolder(folder: string): string {
  const hash = createHash('sha256')
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else hash.update(`${path.relative(folder, full)}\0`).update(readFileSync(full))
    }
  }
  walk(folder)
  return hash.digest('hex')
}

describe('groups of runs', { timeout: 60_000 }, () => {
  it('is on unless the server environment turns it off', () => {
    expect(runGroupsEnabled({})).toBe(true)
    expect(runGroupsEnabled({ TASTECODE_PARALLEL_RUNS: '0' })).toBe(false)
    expect(runGroupsEnabled({ TASTECODE_PARALLEL_RUNS: '1' })).toBe(true)
  })

  it('starts every run in its own checkout on its own branch from one base, with one prompt', async () => {
    const { repo, trees, database } = fixture()
    const base = git(repo, 'rev-parse', 'HEAD')
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)

    const group = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        baseRef: 'main',
        approval: 'ask',
        runs: [
          { provider: 'codex', model: 'gpt-5.5' },
          { provider: 'codex', model: 'gpt-5.5' },
          { provider: 'claude-code', accountId: 'work' },
        ],
      },
      fake.starts,
    )

    expect(group).toMatchObject({ projectPath: repo, baseRef: 'main', prompt: PROMPT })
    expect(group.runs.map((run) => run.state)).toEqual(['working', 'working', 'working'])
    expect(group.runs.map((run) => run.provider)).toEqual(['codex', 'codex', 'claude-code'])
    expect(group.runs[2]).toMatchObject({ accountId: 'work' })
    const checkouts = group.runs.map((run) => run.checkout!)
    const branches = group.runs.map((run) => run.branch!)
    expect(new Set(checkouts).size).toBe(3)
    expect(new Set(branches).size).toBe(3)
    for (const [at, run] of group.runs.entries()) {
      expect(existsSync(checkouts[at]!)).toBe(true)
      expect(git(checkouts[at]!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(run.branch)
      expect(run.baseCommit).toBe(base)
      expect(run.checkoutRemoved).toBe(false)
      expect(run.result).toEqual({
        commits: 0,
        changedFiles: [],
        changedFileCount: 0,
        uncommitted: false,
      })
    }
    expect(fake.prompts).toEqual(
      group.runs.map((run) => ({ threadId: run.threadId, prompt: PROMPT })),
    )
    // Each prompt is kept as its chat's first message, under an id of its own.
    expect(new Set(fake.submissions).size).toBe(3)
    expect(fake.submissions.every((id) => /^local:.+/.test(id))).toBe(true)
    // The chat list tells the runs apart and says what they are about.
    expect(fake.names).toEqual([`Run 1: ${PROMPT}`, `Run 2: ${PROMPT}`, `Run 3: ${PROMPT}`])
  })

  it('names a run after its number and the start of the prompt, on one line', () => {
    expect(runName(1, '  Fix the cart.\n\nIt loses items. ')).toBe(
      'Run 2: Fix the cart. It loses items.',
    )
    const long = runName(0, 'word '.repeat(50))
    expect([...long].length).toBeLessThanOrEqual(64)
    expect(long).toMatch(/^Run 1: word word .*…$/)
  })

  it('answers with the group before its runs have started', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const group = await groups.start(
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
      {
        ...fake.starts,
        async startChat(input) {
          // A checkout that takes minutes.
          await gate
          return fake.starts.startChat(input)
        },
      },
    )
    expect(group.runs.map((run) => run.state)).toEqual(['starting', 'starting'])
    expect(fake.prompts).toEqual([])
    release()
    await groups.whenStarted(group.id)
    const after = await groups.get(group.id)
    expect(after?.runs.map((run) => run.state)).toEqual(['working', 'working'])
    expect(fake.prompts).toHaveLength(2)
  })

  it('keeps a run that cannot start as failed and starts the others', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    fake.failing.add(1)
    const groups = new RunGroups(open(database).runGroups, fake.reads)

    const group = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        runs: [{ provider: 'codex' }, { provider: 'grok' }, { provider: 'codex' }],
      },
      fake.starts,
    )

    expect(group.runs.map((run) => run.state)).toEqual(['working', 'failed', 'working'])
    expect(group.runs[1]).toMatchObject({ error: 'Grok is not installed.', checkoutRemoved: false })
    expect(group.runs[1]?.threadId).toBeUndefined()
    expect(fake.prompts).toHaveLength(2)
  })

  it('reports each run state and what it changed since the base', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const started = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        runs: [{ provider: 'codex' }, { provider: 'codex' }, { provider: 'codex' }],
      },
      fake.starts,
    )
    const [first, second, third] = started.runs.map((run) => run.checkout!)
    // The first run committed one file, the second left an edit and a new file, the third asks.
    writeFileSync(path.join(first!, 'cart.ts'), 'export const keep = true\n')
    git(first!, 'add', '.')
    git(first!, 'commit', '-m', 'keep the cart')
    writeFileSync(path.join(second!, 'file.txt'), 'changed\n')
    writeFileSync(path.join(second!, 'notes.md'), 'new\n')
    fake.statuses.set(started.runs[0]!.threadId!, 'ready')
    fake.statuses.set(started.runs[1]!.threadId!, 'failed')
    fake.statuses.set(started.runs[2]!.threadId!, 'approval')
    expect(third).toBeDefined()

    const [group] = await groups.list(repo)
    expect(group?.runs.map((run) => run.state)).toEqual(['done', 'failed', 'needs_you'])
    expect(group?.runs[0]?.result).toEqual({
      commits: 1,
      changedFiles: ['cart.ts'],
      changedFileCount: 1,
      uncommitted: false,
    })
    expect(group?.runs[1]?.result).toEqual({
      commits: 0,
      changedFiles: ['file.txt', 'notes.md'],
      changedFileCount: 2,
      uncommitted: true,
    })
    expect(await groups.list(path.join(repo, 'elsewhere'))).toEqual([])
  })

  it('removes one run checkout on request and leaves its branch and the other runs', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const started = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        runs: [{ provider: 'codex' }, { provider: 'codex' }, { provider: 'codex' }],
      },
      fake.starts,
    )
    const [first, second] = started.runs
    writeFileSync(path.join(first!.checkout!, 'win.ts'), 'export const won = 1\n')
    git(first!.checkout!, 'add', '.')
    git(first!.checkout!, 'commit', '-m', 'the winner')
    writeFileSync(path.join(second!.checkout!, 'draft.ts'), 'unsaved\n')

    // Not while the run works; its work is never thrown away.
    await expect(groups.removeCheckout(started.id, second!.threadId!, false)).rejects.toThrow(
      'still working',
    )
    expect(existsSync(second!.checkout!)).toBe(true)
    for (const run of started.runs) fake.statuses.set(run.threadId!, 'ready')
    await expect(groups.removeCheckout(started.id, 'thread-elsewhere', false)).rejects.toThrow(
      'not a run of this group',
    )

    const afterFirst = await groups.removeCheckout(started.id, first!.threadId!, false)
    expect(existsSync(first!.checkout!)).toBe(false)
    expect(git(repo, 'branch', '--list', first!.branch!)).toContain(first!.branch!)
    expect(afterFirst.runs[0]).toMatchObject({ checkoutRemoved: true, branch: first!.branch })
    expect(afterFirst.runs[0]?.checkout).toBeUndefined()
    // Read from the branch now: the commit is still counted.
    expect(afterFirst.runs[0]?.result).toEqual({
      commits: 1,
      changedFiles: ['win.ts'],
      changedFileCount: 1,
      uncommitted: false,
    })
    expect(afterFirst.runs.slice(1).map((run) => run.checkoutRemoved)).toEqual([false, false])
    expect(existsSync(started.runs[2]!.checkout!)).toBe(true)

    const forced = await groups.removeCheckout(started.id, second!.threadId!, true)
    expect(existsSync(second!.checkout!)).toBe(false)
    expect(forced.runs.map((run) => run.checkoutRemoved)).toEqual([true, true, false])
    // Its uncommitted file was saved on its branch first.
    expect(git(repo, 'show', `${second!.branch}:draft.ts`)).toBe('unsaved')
  })

  it('removes what an earlier removal left of a checkout, though Git forgot it', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const removed: string[] = []
    const groups = new RunGroups(open(database).runGroups, {
      ...fake.reads,
      leftBehind: async (threadId: string) => threadId === 'thread-0',
      async removeCheckout(threadId: string) {
        removed.push(threadId)
        fake.checkouts.delete(threadId)
      },
    })
    const started = await startAll(
      groups,
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
      fake.starts,
    )
    for (const run of started.runs) fake.statuses.set(run.threadId!, 'ready')
    const [first] = started.runs
    git(repo, 'worktree', 'remove', '--force', first!.checkout!)
    mkdirSync(first!.checkout!, { recursive: true })

    const after = await groups.removeCheckout(started.id, first!.threadId!, false)
    expect(removed).toEqual(['thread-0'])
    expect(after.runs.map((run) => run.checkoutRemoved)).toEqual([true, false])
  })

  it('deletes files an earlier removal left only when told to, and keeps such a run', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const left = new Set<string>()
    const groups = new RunGroups(open(database).runGroups, {
      ...fake.reads,
      leftBehind: async (threadId: string) => left.has(threadId),
      async removeCheckout(threadId: string, force: boolean) {
        const { path: folder } = fake.checkouts.get(threadId)!
        if (left.has(threadId) && !force) throw new WorktreeDirty(folder, 'unknown')
        rmSync(folder, { recursive: true, force: true })
        fake.checkouts.delete(threadId)
      },
    })
    const started = await startAll(
      groups,
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
      fake.starts,
    )
    for (const run of started.runs) fake.statuses.set(run.threadId!, 'ready')
    // Both removals began: the work is on its branch, a file a program held is left.
    for (const { threadId, checkout } of started.runs) {
      writeFileSync(path.join(checkout!, `${threadId}.ts`), 'work\n')
      git(checkout!, 'add', '.')
      git(checkout!, 'commit', '-m', 'work')
      git(repo, 'worktree', 'remove', checkout!)
      mkdirSync(checkout!, { recursive: true })
      writeFileSync(path.join(checkout!, 'held.exe'), 'held')
      left.add(threadId!)
    }
    const [first, second] = started.runs

    await expect(groups.removeCheckout(started.id, first!.threadId!, false)).rejects.toThrow(
      /Run 1's work is saved .* Remove it with force/,
    )
    expect(existsSync(path.join(first!.checkout!, 'held.exe'))).toBe(true)
    await groups.removeCheckout(started.id, first!.threadId!, true)
    expect(existsSync(first!.checkout!)).toBe(false)

    await groups.keep(started.id, second!.threadId!)
    expect(readFileSync(path.join(repo, `${second!.threadId}.ts`), 'utf8').trim()).toBe('work')
  })

  it('still has the group, its runs and their results after a restart', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const first = open(database)
    const started = await startAll(
      new RunGroups(first.runGroups, fake.reads),
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
      fake.starts,
    )
    writeFileSync(path.join(started.runs[0]!.checkout!, 'kept.ts'), 'x\n')
    first.close()
    stores.splice(stores.indexOf(first), 1)

    const after = new RunGroups(open(database).runGroups, fake.reads)
    const [group] = await after.list()
    expect(group).toMatchObject({ id: started.id, prompt: PROMPT, projectPath: repo })
    expect(group?.runs.map((run) => run.threadId)).toEqual(started.runs.map((run) => run.threadId))
    expect(group?.runs.map((run) => run.branch)).toEqual(started.runs.map((run) => run.branch))
    expect(group?.runs[0]?.result?.changedFiles).toEqual(['kept.ts'])
    expect(await after.get(started.id)).toEqual(group)
  })

  it('marks a run whose start the app never finished as failed after a restart', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const first = open(database)
    const groups = new RunGroups(first.runGroups, fake.reads)
    let midway: Awaited<ReturnType<RunGroups['list']>> = []
    await startAll(
      groups,
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
      {
        ...fake.starts,
        async startChat(input) {
          // While the group starts, its runs without a chat yet are starting, not lost.
          if (midway.length === 0) midway = await groups.list()
          return fake.starts.startChat(input)
        },
      },
    )
    expect(midway[0]?.runs.map((run) => run.state)).toEqual(['starting', 'starting'])

    // A group stored by a server that closed before its second run started.
    first.runGroups.add({
      id: 'closed-midway',
      projectPath: repo,
      prompt: PROMPT,
      createdAt: Date.now() + 1000,
      runs: [{ provider: 'codex' }, { provider: 'codex' }],
    })
    first.runGroups.update('closed-midway', 0, { threadId: 'thread-0', promptSentAt: Date.now() })
    first.close()
    stores.splice(stores.indexOf(first), 1)

    const [latest] = await new RunGroups(open(database).runGroups, fake.reads).list()
    expect(latest?.id).toBe('closed-midway')
    expect(latest?.runs[1]).toMatchObject({ state: 'failed', error: RUN_INTERRUPTED })
  })

  it('stops the runs still working, marks them stopped and leaves finished runs alone', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const started = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        runs: [{ provider: 'codex' }, { provider: 'codex' }, { provider: 'codex' }],
      },
      fake.starts,
    )
    const [first, second, third] = started.runs.map((run) => run.threadId!)
    fake.statuses.set(first!, 'ready')
    fake.statuses.set(third!, 'failed')
    fake.failures.set(third!, 'Your Codex account reached its usage limit.')
    const stopped = await groups.stop(started.id)
    expect(fake.interrupted).toEqual([second])
    expect(stopped.runs.map((run) => run.state)).toEqual(['done', 'stopped', 'failed'])
    expect(stopped.runs[2]?.error).toBe('Your Codex account reached its usage limit.')
    // A restart keeps the stop.
    const again = new RunGroups(open(database).runGroups, fake.reads)
    expect((await again.get(started.id))?.runs[1]?.state).toBe('stopped')
  })

  it('does not start the runs left when the group is stopped while it starts', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    let groupId = ''
    const starts: RunGroupStarts = {
      startChat: fake.starts.startChat,
      async sendPrompt(threadId, prompt, submission) {
        await fake.starts.sendPrompt(threadId, prompt, submission)
        if (!groupId) {
          groupId = (await groups.list(repo))[0]!.id
          await groups.stop(groupId)
        }
      },
    }
    const started = await startAll(
      groups,
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
      starts,
    )
    expect(started.runs.map((run) => run.state)).toEqual(['stopped', 'failed'])
    expect(started.runs[1]?.error).toBe(RUN_STOPPED_BEFORE_START)
    expect(fake.prompts).toHaveLength(1)
  })

  it('never prompts a run whose chat was still being started when the group was stopped', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const starts: RunGroupStarts = {
      async startChat(input) {
        const threadId = await fake.starts.startChat(input)
        await groups.stop((await groups.list(repo))[0]!.id)
        return threadId
      },
      sendPrompt: fake.starts.sendPrompt,
    }
    const { id } = await groups.start(
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
      starts,
    )
    await groups.whenStarted(id)
    const stopped = (await groups.get(id))!
    expect(fake.prompts).toEqual([])
    expect(stopped.runs.map((run) => run.state)).toEqual(['stopped', 'failed'])
    expect(stopped.runs[0]?.threadId).toBe('thread-0')
  })

  it('stops a run whose chat starts to work only after the group was stopped', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const stopped = await startAll(
      groups,
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }] },
      {
        startChat: fake.starts.startChat,
        async sendPrompt(threadId, prompt, submission) {
          await groups.stop((await groups.list(repo))[0]!.id)
          await fake.starts.sendPrompt(threadId, prompt, submission)
        },
      },
    )
    expect(fake.interrupted).toEqual(['thread-0'])
    expect(stopped.runs[0]?.state).toBe('stopped')
  })

  it('writes nothing to the project until one run is kept, then only that run and every checkout goes', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const before = hashFolder(repo)
    const started = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        sourceThreadId: 'source',
        runs: [{ provider: 'codex' }, { provider: 'codex' }, { provider: 'codex' }],
      },
      fake.starts,
    )
    expect(started.sourceThreadId).toBe('source')
    const [first, second, third] = started.runs
    // Each run writes in its own checkout: a commit, an edit plus a new file, a new folder.
    writeFileSync(path.join(first!.checkout!, 'first.ts'), 'export const one = 1\n')
    git(first!.checkout!, 'add', '.')
    git(first!.checkout!, 'commit', '-m', 'first')
    writeFileSync(path.join(second!.checkout!, 'file.txt'), 'second\n')
    writeFileSync(path.join(second!.checkout!, 'second.md'), 'new\n')
    writeFileSync(path.join(third!.checkout!, 'third.ts'), 'export const three = 3\n')
    expect(hashFolder(repo)).toBe(before)

    // A run that still works is stopped first, and Keep waits for it.
    for (const run of started.runs) fake.statuses.set(run.threadId!, 'ready')
    fake.statuses.set(third!.threadId!, 'working')
    expect(hashFolder(repo)).toBe(before)

    const kept = await groups.keep(started.id, second!.threadId!)
    expect(kept.keptThreadId).toBe(second!.threadId)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('second\n')
    expect(readFileSync(path.join(repo, 'second.md'), 'utf8')).toBe('new\n')
    expect(existsSync(path.join(repo, 'first.ts'))).toBe(false)
    expect(existsSync(path.join(repo, 'third.ts'))).toBe(false)
    expect(kept.runs.map((run) => run.checkoutRemoved)).toEqual([true, true, true])
    for (const run of started.runs) expect(existsSync(run.checkout!)).toBe(false)
    expect(fake.interrupted).toEqual([third!.threadId])
    // The first run's commit stays on its branch, and the third run's untracked file is saved on its own.
    expect(git(repo, 'log', '--format=%s', '-1', first!.branch!)).toBe('first')
    expect(git(repo, 'show', `${third!.branch}:third.ts`)).toBe('export const three = 3')
    await expect(groups.keep(started.id, first!.threadId!)).rejects.toThrow('kept already')
  })

  it('keeps into the source chat checkout and changes nothing when the changes do not fit', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const source = await createWorktree(repo, 'source', trees)
    fake.folders.set('source', source.workPath)
    const started = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        sourceThreadId: 'source',
        runs: [{ provider: 'codex' }, { provider: 'codex' }],
      },
      fake.starts,
    )
    for (const run of started.runs) fake.statuses.set(run.threadId!, 'ready')
    writeFileSync(path.join(started.runs[0]!.checkout!, 'file.txt'), 'run\n')
    // The source chat changed the same line meanwhile: nothing is applied, nothing removed.
    writeFileSync(path.join(source.workPath, 'file.txt'), 'source\n')
    const sourceBefore = hashFolder(source.workPath)
    await expect(groups.keep(started.id, started.runs[0]!.threadId!)).rejects.toThrow(
      'Nothing was changed',
    )
    expect(hashFolder(source.workPath)).toBe(sourceBefore)
    expect(existsSync(started.runs[0]!.checkout!)).toBe(true)

    writeFileSync(path.join(source.workPath, 'file.txt'), 'original\n')
    const repoBefore = hashFolder(repo)
    await groups.keep(started.id, started.runs[0]!.threadId!)
    expect(readFileSync(path.join(source.workPath, 'file.txt'), 'utf8')).toBe('run\n')
    expect(hashFolder(repo)).toBe(repoBefore)
  })

  it('starts from the branch of a source chat that has its own checkout', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const source = await fake.starts.startChat({
      projectPath: repo,
      setup: { provider: 'codex' },
      name: 'The chat',
    })
    const checkout = fake.checkouts.get(source)!
    fake.folders.set(source, checkout.path)
    writeFileSync(path.join(checkout.path, 'new.test.txt'), 'the test we just added\n')
    git(checkout.path, 'add', '.')
    git(checkout.path, 'commit', '-m', 'add a test')
    const request = { projectPath: repo, prompt: PROMPT, sourceThreadId: source }

    const group = await startAll(groups, { ...request, runs: [{ provider: 'codex' }] }, fake.starts)
    expect(group.baseRef).toBe(checkout.branch)
    expect(group.runs[0]?.baseCommit).toBe(git(checkout.path, 'rev-parse', 'HEAD'))
    expect(existsSync(path.join(group.runs[0]!.checkout!, 'new.test.txt'))).toBe(true)

    // Not on a branch, there is nothing the runs and Keep could both mean.
    git(checkout.path, 'checkout', '--detach')
    await expect(
      groups.start({ ...request, runs: [{ provider: 'codex' }] }, fake.starts),
    ).rejects.toThrow(CHAT_NOT_ON_A_BRANCH)
  })

  it('asks git about a finished group once, and leaves it out while others are waited for', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const asked: string[] = []
    const groups = new RunGroups(open(database).runGroups, {
      ...fake.reads,
      git: (cwd, args, options) => {
        asked.push(args[0]!)
        return runGitCommand(cwd, args, options)
      },
    })
    const request = { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' as const }] }
    const old = await startAll(groups, request, fake.starts)
    writeFileSync(path.join(old.runs[0]!.checkout!, 'new.txt'), 'new\n')
    fake.statuses.set(old.runs[0]!.threadId!, 'ready')
    await groups.removeCheckout(old.id, old.runs[0]!.threadId!, false)
    const now = await startAll(groups, request, fake.starts)

    const first = (await groups.list(repo)).find((group) => group.id === old.id)
    expect(first?.runs[0]?.result).toMatchObject({ commits: 1, changedFiles: ['new.txt'] })
    asked.length = 0
    const again = (await groups.list(repo)).find((group) => group.id === old.id)
    expect(again).toEqual(first)
    expect(asked.filter((command) => command === 'rev-parse')).toHaveLength(1)
    // The working run's checkout is the only one compared again.
    expect(asked.filter((command) => command === 'diff')).toHaveLength(1)

    // A group that works is read although it was not named; one at rest only when named.
    expect((await groups.list(repo, [])).map((group) => group.id)).toEqual([now.id])
    expect((await groups.list(repo, [old.id])).map((group) => group.id)).toEqual([now.id, old.id])
  })

  it('says why the last turn failed: the server error or the agent error row, first line', () => {
    const started = {
      type: 'turn.started',
      turn: { id: 't', threadId: 'c', status: 'running', createdAt: 1 },
    }
    const row = (text: string) => ({
      type: 'item.completed',
      item: { id: 'i', turnId: 't', type: 'error', status: 'completed', role: 'assistant', text },
    })
    const failed = { type: 'turn.completed', turnId: 't', status: 'failed' }
    type Events = Parameters<typeof lastTurnFailure>[0]
    expect(
      lastTurnFailure([
        started,
        row('Claude reached its usage limit.\nBack at 22:10.'),
        failed,
      ] as Events),
    ).toBe('Claude reached its usage limit.')
    expect(
      lastTurnFailure([
        started,
        { type: 'thread.error', threadId: 'c', message: 'Not installed.' },
      ] as Events),
    ).toBe('Not installed.')
    // An error of an earlier turn is not this turn's reason.
    expect(lastTurnFailure([row('old'), started, failed] as Events)).toBeUndefined()
  })

  it('reads the latest turn end state including interrupted, failed, completed, and restart recovery (S063)', () => {
    type Events = Parameters<typeof lastTurnState>[0]
    const started = {
      type: 'turn.started',
      turn: { id: 't1', threadId: 'c', status: 'running', createdAt: 1 },
    }
    const completed = (status: 'completed' | 'interrupted' | 'failed') => ({
      type: 'turn.completed',
      turnId: 't1',
      status,
    })
    const restartError = {
      type: 'thread.error',
      threadId: 'c',
      message: 'Turn interrupted: TasteCode restarted. Send a new message to continue.',
    }
    expect(lastTurnState([started] as Events)).toBeUndefined()
    expect(lastTurnState([started, completed('completed')] as Events)).toBe('done')
    expect(lastTurnState([started, completed('interrupted')] as Events)).toBe('stopped')
    expect(lastTurnState([started, completed('failed')] as Events)).toBe('failed')
    expect(lastTurnState([started, completed('interrupted'), restartError] as Events)).toBe(
      'stopped',
    )
    expect(
      lastTurnState([
        started,
        completed('interrupted'),
        restartError,
        started,
        completed('completed'),
      ] as Events),
    ).toBe('done')
  })

  it('distinguishes held queues, restart stops, and follow-up completions from active turns (S063)', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const heldQueues = new Set<string>()
    const stoppedChats = new Set<string>()
    const turnEnds = new Map<string, 'done' | 'stopped' | 'failed'>()
    const groups = new RunGroups(open(database).runGroups, {
      ...fake.reads,
      queueHeld: (threadId) => heldQueues.has(threadId),
      isStopped: (threadId) => stoppedChats.has(threadId),
      lastTurn: (threadId) => turnEnds.get(threadId),
    })

    const started = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        runs: [{ provider: 'codex' }, { provider: 'codex' }, { provider: 'codex' }],
      },
      fake.starts,
    )
    const [r0, r1, r2] = started.runs.map((run) => run.threadId!)

    // r0 was cut off by restart (inboxStatus is 'ready' or 'idle', isStopped is true).
    fake.statuses.set(r0!, 'ready')
    stoppedChats.add(r0!)
    // r1 has a held queue after a Stop (inboxStatus is 'queued', queueHeld is true).
    fake.statuses.set(r1!, 'queued')
    heldQueues.add(r1!)
    turnEnds.set(r1!, 'stopped')
    // r2 has an actively draining queue (queueHeld is false) -> still working!
    fake.statuses.set(r2!, 'queued')

    const view = (await groups.get(started.id))!
    expect(view.runs.map((run) => run.state)).toEqual(['stopped', 'stopped', 'working'])

    // Held-queue run is NOT busy: its checkout can be removed without blocking.
    const afterRemove = await groups.removeCheckout(started.id, r1!, false)
    expect(afterRemove.runs[1]?.checkoutRemoved).toBe(true)

    // Non-held queued run IS busy: removing its checkout is still refused.
    await expect(groups.removeCheckout(started.id, r2!, false)).rejects.toThrow('still working')

    // After a stopped run receives a follow-up turn that completes, it reports 'done'.
    stoppedChats.delete(r0!)
    turnEnds.set(r0!, 'done')
    await groups.stop(started.id)
    turnEnds.set(r0!, 'done')
    expect((await groups.get(started.id))?.runs[0]?.state).toBe('done')
  })

  it('tracks commits and files after a clean or dirty branch switch and checkout removal (S063)', async () => {
    const { repo, trees, database } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads)
    const started = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        runs: [{ provider: 'codex' }, { provider: 'codex' }],
      },
      fake.starts,
    )
    for (const run of started.runs) fake.statuses.set(run.threadId!, 'ready')
    const [cleanSwitch, dirtySwitch] = started.runs

    // Run 1 switches branch cleanly and commits.
    git(cleanSwitch!.checkout!, 'checkout', '-q', '-b', 'clean-feature')
    writeFileSync(path.join(cleanSwitch!.checkout!, 'clean.ts'), 'export const c = 1\n')
    git(cleanSwitch!.checkout!, 'add', '.')
    git(cleanSwitch!.checkout!, 'commit', '-q', '-m', 'clean feature commit')

    // Run 2 switches branch, commits, and leaves an uncommitted file.
    git(dirtySwitch!.checkout!, 'checkout', '-q', '-b', 'dirty-feature')
    writeFileSync(path.join(dirtySwitch!.checkout!, 'committed.ts'), 'export const d = 1\n')
    git(dirtySwitch!.checkout!, 'add', '.')
    git(dirtySwitch!.checkout!, 'commit', '-q', '-m', 'dirty feature commit')
    writeFileSync(path.join(dirtySwitch!.checkout!, 'wip.ts'), 'export const w = 2\n')

    const afterClean = await groups.removeCheckout(started.id, cleanSwitch!.threadId!, false)
    expect(afterClean.runs[0]?.branch).toBe('clean-feature')
    expect(afterClean.runs[0]?.result).toEqual({
      commits: 1,
      changedFiles: ['clean.ts'],
      changedFileCount: 1,
      uncommitted: false,
    })

    const afterDirty = await groups.removeCheckout(started.id, dirtySwitch!.threadId!, false)
    expect(afterDirty.runs[1]?.branch).toBe(`${dirtySwitch!.branch}-saved`)
    expect(afterDirty.runs[1]?.result).toEqual({
      commits: 2,
      changedFiles: ['committed.ts', 'wip.ts'],
      changedFileCount: 2,
      uncommitted: false,
    })

    // Keeping the removed dirty-switched run copies BOTH its committed and saved work.
    await groups.keep(started.id, dirtySwitch!.threadId!)
    expect(readFileSync(path.join(repo, 'committed.ts'), 'utf8')).toBe('export const d = 1\n')
    expect(readFileSync(path.join(repo, 'wip.ts'), 'utf8')).toBe('export const w = 2\n')
  })
})
