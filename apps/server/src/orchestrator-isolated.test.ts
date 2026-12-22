import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Orchestrator, REVIEW_UNDO_LIMITS } from './orchestrator.js'
import { Store } from './store.js'
import { RunGroups } from './run-groups.js'
import { harness, text, fileEdit } from './orchestrator.test-support.js'

function startedInOf(store: Store, threadId: string): string | undefined {
  return store.thread(threadId)?.worktreePath
}

/** A folder's files (not .git) with their contents, and git's view of it: what changes when
    anything is written there, a commit, a branch switch or a reset included. */
function folderHash(folder: string): string {
  const files: string[] = []
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name === '.git') continue
      const full = path.join(at, entry.name)
      if (entry.isDirectory()) walk(full)
      else files.push(`${path.relative(folder, full)}\n${readFileSync(full, 'utf8')}`)
    }
  }
  walk(folder)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: folder, windowsHide: true, encoding: 'utf8' })
  return JSON.stringify([
    files.sort(),
    git('rev-parse', 'HEAD'),
    git('symbolic-ref', '-q', 'HEAD'),
    git('status', '--porcelain', '--untracked-files=all'),
  ])
}

// Real Git worktrees, checkpoints and restores can exceed 20 s on loaded Windows runners.
describe('isolated sessions', { timeout: 60_000 }, () => {
  let fixtureRepo: string
  let repo: string
  let trees: string

  // Copy a pristine repository per test instead of repeating five Git setup commands.
  beforeAll(() => {
    fixtureRepo = mkdtempSync(path.join(os.tmpdir(), 'harness-orch-fixture-'))
    execFileSync('git', ['init', '-b', 'main', fixtureRepo], { windowsHide: true })
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: fixtureRepo, windowsHide: true })
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    // As in gitRepositoryTemplate: no gc or maintenance left running in the
    // background after the commit, writing in .git/objects while a test copies
    // the repository (ENOENT on .git/objects in cpSync, twice on macOS).
    git('config', 'gc.auto', '0')
    git('config', 'gc.autoDetach', 'false')
    git('config', 'maintenance.auto', 'false')
    writeFileSync(path.join(fixtureRepo, 'file.txt'), 'original\n')
    git('add', '.')
    git('commit', '-m', 'first')
  }, 60_000)

  afterAll(() => {
    rmSync(fixtureRepo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  beforeEach(() => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'harness-orch-'))
    repo = path.join(base, 'repo')
    trees = path.join(base, 'trees')
    cpSync(fixtureRepo, repo, { recursive: true })
  })

  afterEach(() => {
    rmSync(path.dirname(repo), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  it('places new private checkouts in the configured durable data directory', async () => {
    vi.stubEnv('HARNESS_DATA_DIR', path.join(path.dirname(repo), 'data'))
    vi.stubEnv('HARNESS_WORKTREE_DIR', '')
    const { orchestrator, store } = harness()
    try {
      const thread = await orchestrator.startThread('codex', repo, { isolate: true })
      expect(path.dirname(store.thread(thread.id)!.worktreePath!)).toBe(
        path.join(path.dirname(repo), 'data', 'trees'),
      )
    } finally {
      vi.unstubAllEnvs()
      await orchestrator.disposeAll()
    }
  })

  it('starts an isolated nested project in its folder and discards the whole checkout', async () => {
    const nested = path.join(repo, 'apps', 'web')
    mkdirSync(nested, { recursive: true })
    writeFileSync(path.join(nested, 'index.ts'), 'export {}\n')
    execFileSync('git', ['add', '.'], { cwd: repo, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'nested'], { cwd: repo, windowsHide: true })
    const { orchestrator, store, startedIn } = harness(trees)
    try {
      const thread = await orchestrator.startThread('codex', nested, { isolate: true })
      const workPath = store.thread(thread.id)!.worktreePath!
      const checkout = path.dirname(path.dirname(workPath))

      expect(path.relative(checkout, workPath)).toBe(path.join('apps', 'web'))
      expect(startedIn.at(-1)).toBe(workPath)
      expect(existsSync(path.join(workPath, 'index.ts'))).toBe(true)

      await orchestrator.discardWorktree(thread.id)
      expect(existsSync(checkout)).toBe(false)
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it("puts back only the chat's own files in the private checkout of a nested project", async () => {
    const nested = path.join(repo, 'apps', 'web')
    mkdirSync(nested, { recursive: true })
    writeFileSync(path.join(nested, 'index.ts'), 'export {}\n')
    writeFileSync(path.join(nested, 'other.ts'), 'export {}\n')
    // Files checked out as written, whatever the machine's autocrlf.
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: repo, windowsHide: true })
    execFileSync('git', ['add', '.'], { cwd: repo, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'nested'], { cwd: repo, windowsHide: true })
    const { orchestrator, sessions, store } = harness(trees)
    try {
      const thread = await orchestrator.startThread('codex', nested, { isolate: true })
      const workPath = store.thread(thread.id)!.worktreePath!
      const read = (file: string) => readFileSync(path.join(workPath, file), 'utf8')
      await orchestrator.sendTurn(thread.id, 'change index')
      writeFileSync(path.join(workPath, 'index.ts'), 'export const a = 1\n')
      sessions[0]!.emit(fileEdit(path.join(workPath, 'index.ts'), 's1-turn'))
      sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
      writeFileSync(path.join(workPath, 'other.ts'), 'export const b = 2\n')

      const point = orchestrator.checkpoints(thread.id)[0]!
      expect(await orchestrator.changedSinceCheckpoint(thread.id, point.id)).toEqual([
        'apps/web/index.ts',
      ])
      const { undo } = await orchestrator.restoreCheckpoint(thread.id, point.id)
      expect(read('index.ts')).toBe('export {}\n')
      expect(read('other.ts')).toBe('export const b = 2\n')

      await orchestrator.undoRestore(thread.id, undo)
      expect(read('index.ts')).toBe('export const a = 1\n')
      expect(read('other.ts')).toBe('export const b = 2\n')
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it('gives one prompt to several private checkouts as a group a restart keeps', async () => {
    const database = path.join(path.dirname(repo), 'groups.db')
    const { orchestrator, store, sessions, startedIn } = harness(trees, new Store(database))
    const readsOf = (from: Store) => ({
      checkout: (threadId: string) => {
        const thread = from.thread(threadId)
        return thread?.worktreePath && thread.worktreeBranch
          ? { path: thread.worktreePath, branch: thread.worktreeBranch }
          : undefined
      },
      status: (threadId: string) => orchestrator.inboxStatus(threadId),
      removeCheckout: (threadId: string, force: boolean) =>
        orchestrator.discardWorktree(threadId, force),
      interrupt: (threadId: string) => orchestrator.interrupt(threadId),
      failure: () => undefined,
      folder: (threadId: string) => from.thread(threadId)?.worktreePath ?? undefined,
    })
    const groups = new RunGroups(store.runGroups, readsOf(store))
    let reopened: Store | undefined
    let closed = false
    try {
      const group = await groups.start(
        {
          projectPath: repo,
          prompt: 'Keep the cart.',
          baseRef: 'main',
          runs: [{ provider: 'codex' }, { provider: 'codex' }, { provider: 'codex' }],
        },
        {
          startChat: async ({ projectPath, baseRef, setup }) =>
            (
              await orchestrator.startThread(setup.provider, projectPath, {
                isolate: true,
                ...(baseRef ? { baseRef } : {}),
              })
            ).id,
          sendPrompt: async (threadId, prompt) => {
            await orchestrator.submitTurn(threadId, prompt)
          },
        },
      )
      const checkouts = group.runs.map((run) => run.checkout!)
      expect(sessions.map((session) => session.sent)).toEqual([
        ['Keep the cart.'],
        ['Keep the cart.'],
        ['Keep the cart.'],
      ])
      expect(startedIn).toEqual(checkouts)
      expect(new Set(checkouts).size).toBe(3)
      expect(new Set(group.runs.map((run) => run.branch)).size).toBe(3)
      expect(group.runs.map((run) => run.state)).toEqual(['working', 'working', 'working'])

      // A working run keeps its checkout: the person stops it, or it ends, first.
      await expect(
        groups.removeCheckout(group.id, group.runs[0]!.threadId!, false),
      ).rejects.toThrow('still working')
      sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
      expect((await groups.get(group.id))?.runs.map((run) => run.state)).toEqual([
        'done',
        'working',
        'working',
      ])

      const removed = await groups.removeCheckout(group.id, group.runs[0]!.threadId!, false)
      expect(existsSync(checkouts[0]!)).toBe(false)
      expect(existsSync(checkouts[1]!) && existsSync(checkouts[2]!)).toBe(true)
      expect(removed.runs.map((run) => run.checkoutRemoved)).toEqual([true, false, false])
      // The same discard as any chat's checkout: run 1's chat is closed, the others stay open.
      expect(group.runs.map((run) => store.thread(run.threadId!)?.closedAt !== undefined)).toEqual([
        true,
        false,
        false,
      ])
      expect(
        execFileSync('git', ['branch', '--list', group.runs[0]!.branch!], {
          cwd: repo,
          encoding: 'utf8',
          windowsHide: true,
        }),
      ).toContain(group.runs[0]!.branch!)

      await orchestrator.disposeAll()
      store.close()
      closed = true
      reopened = new Store(database)
      // The closed orchestrator has no turn state; a new one would start without any.
      const [after] = await new RunGroups(reopened.runGroups, {
        ...readsOf(reopened),
        status: () => 'idle',
      }).list(repo)
      expect(after?.id).toBe(group.id)
      expect(after?.runs.map((run) => run.threadId)).toEqual(group.runs.map((run) => run.threadId))
      expect(after?.runs.map((run) => run.checkoutRemoved)).toEqual([true, false, false])
      expect(after?.runs.map((run) => run.checkout)).toEqual([
        undefined,
        checkouts[1],
        checkouts[2],
      ])
    } finally {
      if (!closed) {
        await orchestrator.disposeAll()
        store.close()
      }
      reopened?.close()
    }
  })

  it('keeps uncommitted work when a nested project folder was deleted from its checkout', async () => {
    const nested = path.join(repo, 'apps', 'web')
    mkdirSync(nested, { recursive: true })
    writeFileSync(path.join(nested, 'index.ts'), 'export {}\n')
    execFileSync('git', ['add', '.'], { cwd: repo, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'nested'], { cwd: repo, windowsHide: true })
    const { orchestrator, store } = harness(trees)
    try {
      const thread = await orchestrator.startThread('codex', nested, { isolate: true })
      const workPath = store.thread(thread.id)!.worktreePath!
      const checkout = path.dirname(path.dirname(workPath))
      writeFileSync(path.join(checkout, 'file.txt'), 'agent work\n')
      rmSync(workPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })

      expect(await orchestrator.hasUnsavedWork(thread.id)).toBe(true)
      await expect(orchestrator.discardWorktree(thread.id)).rejects.toThrow(/uncommitted/i)
      expect(readFileSync(path.join(checkout, 'file.txt'), 'utf8')).toBe('agent work\n')
      expect(store.thread(thread.id)?.worktreePath).toBe(workPath)

      await orchestrator.discardWorktree(thread.id, true)
      expect(existsSync(checkout)).toBe(false)
      expect(store.thread(thread.id)?.worktreePath).toBeUndefined()
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it('forgets a fully deleted nested checkout without inspecting a repository above it', async () => {
    const host = path.join(path.dirname(repo), 'host')
    execFileSync('git', ['init', '-b', 'main', host], { windowsHide: true })
    writeFileSync(path.join(host, 'notes.txt'), 'unrelated work\n')
    const nested = path.join(repo, 'apps', 'web')
    mkdirSync(nested, { recursive: true })
    writeFileSync(path.join(nested, 'index.ts'), 'export {}\n')
    execFileSync('git', ['add', '.'], { cwd: repo, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'nested'], { cwd: repo, windowsHide: true })
    const { orchestrator, store } = harness(path.join(host, 'trees'))
    try {
      const thread = await orchestrator.startThread('codex', nested, { isolate: true })
      const workPath = store.thread(thread.id)!.worktreePath!
      rmSync(path.dirname(path.dirname(workPath)), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      })

      expect(await orchestrator.hasUnsavedWork(thread.id)).toBe(false)
      await orchestrator.discardWorktree(thread.id)
      expect(store.thread(thread.id)?.worktreePath).toBeUndefined()
      expect(readFileSync(path.join(host, 'notes.txt'), 'utf8')).toBe('unrelated work\n')
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it('cleans a private checkout when MCP credential resolution fails before provider startup', async () => {
    const { orchestrator, store, credentialFailure } = harness(trees)
    orchestrator.addMcpServer('codex', repo, {
      id: 'docs',
      enabled: true,
      transport: {
        type: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: { source: 'credential', credentialRef: 'mcp/docs/auth' } },
      },
    })
    credentialFailure.current = new Error('Credential unavailable')
    await expect(orchestrator.startThread('codex', repo, { isolate: true })).rejects.toThrow(
      'Credential unavailable',
    )
    expect(store.threads()).toEqual([])
    expect(existsSync(trees) ? readdirSync(trees) : []).toEqual([])
    const branches = execFileSync('git', ['branch', '--list'], { cwd: repo, encoding: 'utf8' })
    expect(branches.trim()).toBe('* main')
    await orchestrator.disposeAll()
  })

  it('keeps Side chat checkpoints and restore guards in the parent private checkout', async () => {
    const { orchestrator, sessions, store } = harness(trees)
    const parent = await orchestrator.startThread('codex', repo, { isolate: true })
    await orchestrator.submitTurn(parent.id, 'Main question', [], {}, 'main-question')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const side = await orchestrator.startSideThread(parent.id)
    const checkout = store.thread(parent.id)!.worktreePath!
    expect(store.thread(side.id)?.worktreePath).toBe(checkout)
    writeFileSync(path.join(checkout, 'file.txt'), 'private state\n')
    await orchestrator.sendTurn(side.id, 'temporary task')
    expect(orchestrator.checkpoints(side.id)).toHaveLength(1)
    await expect(orchestrator.switchBranch(checkout, 'main')).rejects.toThrow(/still working/)
    sessions[1]!.emit({ type: 'turn.completed', turnId: 's2-turn', status: 'completed' })
    await orchestrator.closeSideThread(side.id)
    expect(existsSync(checkout)).toBe(true)
    expect(readFileSync(path.join(checkout, 'file.txt'), 'utf8')).toBe('private state\n')
    await orchestrator.disposeAll()
  })

  it('does not discard a checkout that another chat opened as its project', async () => {
    const { orchestrator, store } = harness(trees)
    const owner = await orchestrator.startThread('codex', repo, { isolate: true })
    const checkout = store.thread(owner.id)!.worktreePath!
    await orchestrator.startThread('codex', checkout)
    await expect(orchestrator.discardWorktree(owner.id, true)).rejects.toThrow(
      /another project or chat/,
    )
    expect(existsSync(path.join(checkout, 'file.txt'))).toBe(true)
    await orchestrator.disposeAll()
  })

  it('rejects late starts after project removal without re-adding the project', async () => {
    const { orchestrator, store, startBarriers, startedIn, sessions } = harness(trees)
    store.addProject(repo)
    let release!: () => void
    startBarriers.push(new Promise<void>((resolve) => (release = resolve)))
    const starting = orchestrator.startThread('codex', repo)
    const rejected = expect(starting).rejects.toThrow(/cancelled/)
    await vi.waitFor(() => expect(startedIn).toHaveLength(1))
    orchestrator.forgetProject(repo)
    store.removeProject(repo)
    release()
    await rejected
    expect(store.project(repo)).toBeUndefined()
    expect(sessions[0]?.disposed).toBe(true)
    await orchestrator.disposeAll()
  })

  it('retains checkout guards until an agent that refused Stop has ended', async () => {
    const { orchestrator, sessions } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.submitTurn(thread.id, 'running')
    const session = sessions[0]!
    session.interruptError = new Error('Stop failed')
    let ended!: () => void
    session.disposeBarrier = new Promise<void>((resolve) => (ended = resolve))
    // The chat shows the turn stopped at once, so the agent that refused is ended.
    const stopping = orchestrator.interrupt(thread.id)
    await vi.waitFor(() => expect(session.disposed).toBe(true))
    expect(orchestrator.isTurnRunning(thread.id)).toBe(false)
    await expect(orchestrator.switchBranch(repo, 'main')).rejects.toThrow(/still working/)
    ended()
    await expect(stopping).resolves.toBeUndefined()
    await orchestrator.disposeAll()
  })

  it('sends restore context once without adding it to the visible prompt', async () => {
    const { orchestrator, sessions, store } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.submitTurn(thread.id, 'initial')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const point = orchestrator.checkpoints(thread.id)[0]!
    await orchestrator.restoreCheckpoint(thread.id, point.id)
    await orchestrator.submitTurn(thread.id, 'after restore')
    expect(sessions[0]!.sent.at(-1)).toContain('Your provider memory may still include turns')
    expect(text(store.history(thread.id))).toEqual(['after restore'])
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    await orchestrator.submitTurn(thread.id, 'next')
    expect(sessions[0]!.sent.at(-1)).toBe('next')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const { undo } = await orchestrator.restoreCheckpoint(thread.id, point.id)
    await orchestrator.undoRestore(thread.id, undo)
    await orchestrator.submitTurn(thread.id, 'after undo')
    expect(sessions[0]!.sent.at(-1)).toContain('Your provider memory may still include turns')
    await orchestrator.disposeAll()
  })

  it('keeps pending restore context across a server restart', async () => {
    const store = new Store(':memory:')
    const first = harness(trees, store)
    const thread = await first.orchestrator.startThread('codex', repo)
    await first.orchestrator.submitTurn(thread.id, 'initial')
    first.sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const point = first.orchestrator.checkpoints(thread.id)[0]!
    await first.orchestrator.restoreCheckpoint(thread.id, point.id)
    await first.orchestrator.disposeAll()
    expect(store.threadNeedsRestoreContext(thread.id)).toBe(true)

    const second = harness(trees, store)
    await second.orchestrator.submitTurn(thread.id, 'after restart')
    expect(second.sessions[0]!.sent.at(-1)).toContain(
      'Your provider memory may still include turns',
    )
    expect(store.threadNeedsRestoreContext(thread.id)).toBe(false)
    second.sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    await second.orchestrator.submitTurn(thread.id, 'next')
    expect(second.sessions[0]!.sent.at(-1)).toBe('next')
    await second.orchestrator.disposeAll()
  })

  it('rejects deleting a queued prompt that already started or was removed', async () => {
    const { orchestrator, store } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo)
    expect(() => orchestrator.deleteQueuedTurn(thread.id, 'missing')).toThrow(
      'That queued prompt already started or was removed.',
    )
    await orchestrator.submitTurn(thread.id, 'running')
    const queued = await orchestrator.submitTurn(thread.id, 'queued')
    if (!queued.queued) throw new Error('expected the second prompt to queue')
    vi.spyOn(store, 'deleteQueuedTurn').mockReturnValueOnce(false)
    expect(() => orchestrator.deleteQueuedTurn(thread.id, queued.queuedTurn.id)).toThrow(
      'That queued prompt already started or was removed.',
    )
    expect(orchestrator.queue(thread.id).items.map(({ id }) => id)).toEqual([queued.queuedTurn.id])
    await orchestrator.disposeAll()
  })

  it('refuses diff rejection while another chat is working in the same checkout', async () => {
    const { orchestrator, store } = harness(trees)
    const owner = await orchestrator.startThread('codex', repo, { isolate: true })
    const checkout = store.thread(owner.id)!.worktreePath!
    writeFileSync(path.join(checkout, 'file.txt'), 'agent work\n')
    const diff = await orchestrator.diff(owner.id)
    const file = diff.files[0]!
    const borrower = await orchestrator.startThread('codex', checkout)
    await orchestrator.submitTurn(borrower.id, 'keep editing')

    await expect(
      orchestrator.reviewHunk(owner.id, diff.version, file.path, file.hunks[0]!.id, 'reject'),
    ).rejects.toThrow(/still working in this folder/)
    expect(readFileSync(path.join(checkout, 'file.txt'), 'utf8')).toBe('agent work\n')
    await orchestrator.disposeAll()
  })

  it('undoes a hunk and a file in its own checkout, never in the project folder', async () => {
    const { orchestrator, store } = harness(trees)
    const owner = await orchestrator.startThread('codex', repo, { isolate: true })
    const checkout = store.thread(owner.id)!.worktreePath!
    // The project folder has work of its own in the same file, and a file the checkout lacks.
    writeFileSync(path.join(repo, 'file.txt'), 'the project folder’s own work\n')
    writeFileSync(path.join(repo, 'mine.txt'), 'untracked here\n')
    const before = folderHash(repo)
    writeFileSync(path.join(checkout, 'file.txt'), 'agent work\n')
    writeFileSync(path.join(checkout, 'new.txt'), 'agent file\n')

    const diff = await orchestrator.diff(owner.id)
    const file = diff.files.find((one) => one.path === 'file.txt')!
    await orchestrator.reviewHunk(owner.id, diff.version, file.path, file.hunks[0]!.id, 'reject')
    expect(readFileSync(path.join(checkout, 'file.txt'), 'utf8')).toBe('original\n')
    const again = await orchestrator.diff(owner.id)
    await orchestrator.reviewFile(owner.id, again.version, 'new.txt', 'reject')
    expect(existsSync(path.join(checkout, 'new.txt'))).toBe(false)

    expect(folderHash(repo)).toBe(before)
    await orchestrator.disposeAll()
  })

  it('puts back two undone hunks of one file oldest first, only in its own checkout', async () => {
    const lines = (edits: Record<number, string>) =>
      Array.from({ length: 40 }, (_, i) => edits[i + 1] ?? `line ${i + 1}`).join('\n') + '\n'
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, windowsHide: true, encoding: 'utf8' })
    writeFileSync(path.join(repo, 'long.txt'), lines({}))
    git('add', 'long.txt')
    git('commit', '-qm', 'long file')
    const { orchestrator, store } = harness(trees)
    const owner = await orchestrator.startThread('codex', repo, { isolate: true })
    const checkout = store.thread(owner.id)!.worktreePath!
    writeFileSync(path.join(repo, 'long.txt'), lines({ 20: 'the project folder’s own work' }))
    const before = folderHash(repo)
    const edited = lines({ 5: 'first', 30: 'second' })
    writeFileSync(path.join(checkout, 'long.txt'), edited)

    const undo = async (index: number) => {
      const diff = await orchestrator.diff(owner.id)
      const file = diff.files.find((one) => one.path === 'long.txt')!
      return orchestrator.reviewHunk(
        owner.id,
        diff.version,
        file.path,
        file.hunks[index]!.id,
        'reject',
      )
    }
    const older = await undo(0)
    const newer = await undo(0)
    expect(readFileSync(path.join(checkout, 'long.txt'), 'utf8')).toBe(lines({}))

    await orchestrator.undoReview(owner.id, older.undo!)
    expect(readFileSync(path.join(checkout, 'long.txt'), 'utf8')).toBe(lines({ 5: 'first' }))
    await orchestrator.undoReview(owner.id, newer.undo!)
    expect(readFileSync(path.join(checkout, 'long.txt'), 'utf8')).toBe(edited)

    expect(folderHash(repo)).toBe(before)
    await orchestrator.disposeAll()
  })

  it('runs the agent in its own checkout, not in the project folder', async () => {
    const { startedIn, orchestrator } = harness(trees)

    await orchestrator.startThread('codex', repo, { isolate: true })

    expect(startedIn[0]).not.toBe(repo)
    expect(existsSync(path.join(startedIn[0]!, 'file.txt'))).toBe(true)
  })

  it('still records the project as the repository the user chose', async () => {
    const { store, orchestrator } = harness(trees)

    const thread = await orchestrator.startThread('codex', repo, { isolate: true })

    // The private checkout is where the work happens; it is not what the
    // session belongs to.
    expect(store.thread(thread.id)?.projectPath).toBe(repo)
    expect(store.thread(thread.id)?.worktreePath).toBe(startedInOf(store, thread.id))
  })

  it('runs in the project folder itself when isolation was not asked for', async () => {
    const { startedIn, store, orchestrator } = harness(trees)

    const thread = await orchestrator.startThread('codex', repo)

    expect(startedIn[0]).toBe(repo)
    expect(store.thread(thread.id)?.worktreePath).toBeUndefined()
  })

  it('reviews hunks in a shared project checkout, and puts an undo back until the next turn', async () => {
    const { orchestrator } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo)
    const original = readFileSync(path.join(repo, 'file.txt'), 'utf8')
    writeFileSync(path.join(repo, 'file.txt'), 'agent work\n')

    // Changes shows the project folder against its last commit; so does the review.
    const diff = await orchestrator.diff(thread.id)
    const file = diff.files.find((entry) => entry.path === 'file.txt')!
    const rejected = await orchestrator.reviewHunk(
      thread.id,
      diff.version,
      file.path,
      file.hunks[0]!.id,
      'reject',
    )
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe(original)
    expect(rejected.undo).toEqual(expect.any(String))
    expect(rejected.diff.files.find((entry) => entry.path === 'file.txt')).toBeUndefined()

    const back = await orchestrator.undoReview(thread.id, rejected.undo!)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('agent work\n')
    // Put back, the hunk is undecided again, not shown as rejected.
    expect(back.files.find((entry) => entry.path === 'file.txt')?.hunks[0]?.decision).toBe(
      undefined,
    )
    await expect(orchestrator.undoReview(thread.id, rejected.undo!)).rejects.toThrow(
      'can’t be put back any more',
    )

    const again = await orchestrator.diff(thread.id)
    const second = await orchestrator.reviewFile(thread.id, again.version, 'file.txt', 'reject')
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe(original)
    // The next turn ends what can be put back.
    await orchestrator.submitTurn(thread.id, 'next')
    await expect(orchestrator.undoReview(thread.id, second.undo!)).rejects.toThrow(
      'can’t be put back any more',
    )
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe(original)
    await orchestrator.disposeAll()
  })

  it('keeps a chat’s undos within its limit, oldest out first, and forgets them with the chat', async () => {
    const { orchestrator } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo)
    const original = readFileSync(path.join(repo, 'file.txt'), 'utf8')
    const undoOnce = async (text: string) => {
      writeFileSync(path.join(repo, 'file.txt'), text)
      const diff = await orchestrator.diff(thread.id)
      return (await orchestrator.reviewFile(thread.id, diff.version, 'file.txt', 'reject')).undo!
    }
    const limit = REVIEW_UNDO_LIMITS.bytesPerChat
    // Room for one undo of this small file, not two.
    REVIEW_UNDO_LIMITS.bytesPerChat = 2 * Buffer.byteLength(original) + 20
    try {
      const older = await undoOnce('agent work 1\n')
      const newer = await undoOnce('agent work 2\n')
      await expect(orchestrator.undoReview(thread.id, older)).rejects.toThrow(
        'can’t be put back any more',
      )
      expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe(original)
      await orchestrator.undoReview(thread.id, newer)
      expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('agent work 2\n')

      // Deleting the chat forgets what it kept.
      const kept = await undoOnce('agent work 3\n')
      orchestrator.forgetDeletedThread(thread.id)
      await expect(orchestrator.undoReview(thread.id, kept)).rejects.toThrow(
        'can’t be put back any more',
      )
    } finally {
      REVIEW_UNDO_LIMITS.bytesPerChat = limit
    }
    await orchestrator.disposeAll()
  })

  it('forgets a chat’s undos when the chat is archived', async () => {
    const { orchestrator } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo)
    writeFileSync(path.join(repo, 'file.txt'), 'agent work\n')
    const diff = await orchestrator.diff(thread.id)
    const { undo } = await orchestrator.reviewFile(thread.id, diff.version, 'file.txt', 'reject')
    expect(undo).toEqual(expect.any(String))
    await orchestrator.close(thread.id)
    await expect(orchestrator.undoReview(thread.id, undo!)).rejects.toThrow(
      'can’t be put back any more',
    )
    await orchestrator.disposeAll()
  })

  it('keeps a hunk without writing and answers no undo for it', async () => {
    const { orchestrator } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo)
    writeFileSync(path.join(repo, 'file.txt'), 'agent work\n')
    const diff = await orchestrator.diff(thread.id)
    const file = diff.files.find((entry) => entry.path === 'file.txt')!

    const kept = await orchestrator.reviewHunk(
      thread.id,
      diff.version,
      file.path,
      file.hunks[0]!.id,
      'accept',
    )

    expect(kept.undo).toBeUndefined()
    expect(kept.diff.files.find((entry) => entry.path === 'file.txt')?.hunks[0]?.decision).toBe(
      'accept',
    )
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('agent work\n')
    await orchestrator.disposeAll()
  })

  it('does not reject work while the agent turn is running', async () => {
    const { store, orchestrator } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo, { isolate: true })
    const worktree = store.thread(thread.id)!.worktreePath!
    writeFileSync(path.join(worktree, 'file.txt'), 'agent work\n')
    const diff = await orchestrator.diff(thread.id)
    const file = diff.files[0]!

    await orchestrator.submitTurn(thread.id, 'keep working')

    await expect(
      orchestrator.reviewHunk(thread.id, diff.version, file.path, file.hunks[0]!.id, 'reject'),
    ).rejects.toThrow(/turn is running/)
    expect(readFileSync(path.join(worktree, 'file.txt'), 'utf8')).toBe('agent work\n')
  })

  it('refuses to discard a checkout holding work nobody has committed', async () => {
    const { store, orchestrator } = harness(trees)

    const thread = await orchestrator.startThread('codex', repo, { isolate: true })
    writeFileSync(path.join(store.thread(thread.id)!.worktreePath!, 'file.txt'), 'agent work\n')

    await expect(orchestrator.discardWorktree(thread.id)).rejects.toThrow(/uncommitted/i)
    // Refusing has to actually leave it there.
    expect(existsSync(store.thread(thread.id)!.worktreePath!)).toBe(true)
  })

  it('stops a live agent before discarding its checkout', async () => {
    const { store, orchestrator, sessions } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo, { isolate: true })
    const worktreePath = store.thread(thread.id)!.worktreePath!

    await orchestrator.discardWorktree(thread.id)

    expect(sessions[0]!.disposed).toBe(true)
    expect(store.thread(thread.id)?.closedAt).toBeTypeOf('number')
    expect(existsSync(worktreePath)).toBe(false)
  })

  it('keeps the checkout when its agent fails to stop', async () => {
    const { store, orchestrator, sessions } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo, { isolate: true })
    const worktreePath = store.thread(thread.id)!.worktreePath!
    sessions[0]!.disposeBarrier = Promise.reject(new Error('agent did not exit'))
    sessions[0]!.disposeBarrier.catch(() => undefined)

    await expect(orchestrator.discardWorktree(thread.id, true)).rejects.toThrow(
      'agent did not exit',
    )

    expect(existsSync(worktreePath)).toBe(true)
    expect(store.thread(thread.id)?.worktreePath).toBe(worktreePath)
  })

  it('refuses to discard a checkout while its agent is working', async () => {
    const { store, orchestrator, sessions } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo, { isolate: true })
    const worktreePath = store.thread(thread.id)!.worktreePath!
    await orchestrator.submitTurn(thread.id, 'keep working')

    await expect(orchestrator.discardWorktree(thread.id, true)).rejects.toThrow(/still working/)

    expect(sessions[0]!.disposed).toBe(false)
    expect(existsSync(worktreePath)).toBe(true)
  })

  it('waits for the checkout terminal to exit before discarding its worktree', async () => {
    const { store, orchestrator } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo, { isolate: true })
    const worktreePath = store.thread(thread.id)!.worktreePath!

    orchestrator.openTerminal(thread.id, 80, 24)
    await orchestrator.discardWorktree(thread.id)

    expect(existsSync(worktreePath)).toBe(false)
  })

  it('closing a session leaves its checkout alone', async () => {
    const { store, orchestrator } = harness(trees)

    const thread = await orchestrator.startThread('codex', repo, { isolate: true })
    const worktreePath = store.thread(thread.id)!.worktreePath!

    orchestrator.close(thread.id)

    // Closing ends the process. It says nothing about the work in there.
    expect(existsSync(worktreePath)).toBe(true)
  })

  it('prunes missing checkouts without resuming their chats in the main project', async () => {
    const { store, orchestrator, resumedIn } = harness(trees)
    try {
      const gone = await orchestrator.startThread('codex', repo, { isolate: true })
      const alive = await orchestrator.startThread('codex', repo, { isolate: true })
      const missingPath = store.thread(gone.id)!.worktreePath!
      rmSync(missingPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      await orchestrator.disposeAll()

      await orchestrator.recoverWorktrees()

      expect(store.thread(gone.id)?.worktreePath).toBe(missingPath)
      expect(store.thread(alive.id)?.worktreePath).toBeDefined()
      const registered = execFileSync('git', ['worktree', 'list', '--porcelain'], {
        cwd: repo,
        encoding: 'utf8',
        windowsHide: true,
      })
      expect(registered).not.toContain(path.basename(missingPath))
      await expect(orchestrator.submitTurn(gone.id, 'continue')).rejects.toThrow(
        'The private checkout for this chat is missing',
      )
      expect(resumedIn).toEqual([])
    } finally {
      await orchestrator.disposeAll()
      store.close()
    }
  })

  it('leaves nothing behind when the agent fails to start', async () => {
    const store = new Store(':memory:')
    const orchestrator = new Orchestrator(store, {
      onEvent: () => {},
      onLog: () => {},
      onLogin: () => {},
      worktreeRoot: trees,
      runtimeFor: () => ({
        async start() {
          throw new Error('binary not found')
        },
        async listModels() {
          return []
        },
      }),
    })

    await expect(orchestrator.startThread('codex', repo, { isolate: true })).rejects.toThrow(
      /binary not found/,
    )

    // A checkout for a session that never started is litter, and the next
    // attempt would trip over it.
    expect(existsSync(trees) ? readdirSync(trees) : []).toEqual([])
  })
})
