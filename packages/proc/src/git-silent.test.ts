import { EventEmitter } from 'node:events'
import os from 'node:os'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** A git the test speaks for: it starts at once, and ends when it is told to or stopped. */
class FakeGit extends EventEmitter {
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  constructor(readonly args: readonly string[]) {
    super()
  }
  /** git's command, without what the app puts before it. */
  get command(): string {
    return this.args.find((arg, at) => !arg.startsWith('-') && this.args[at - 1] !== '-c') ?? ''
  }
  unref = vi.fn()
  kill = vi.fn(() => {
    this.signalCode = 'SIGTERM'
    this.emit('close', null, 'SIGTERM')
    return true
  })
  end(stdout = '', code = 0): void {
    this.stdout.write(stdout)
    setImmediate(() => {
      this.exitCode = code
      this.emit('close', code, null)
    })
  }
}

const started: FakeGit[] = []
vi.mock('./kill.js', async (actual) => ({
  ...(await actual<typeof import('./kill.js')>()),
  spawnOwned: (_file: string, args: readonly string[]) => {
    const git = new FakeGit(args)
    started.push(git)
    return git
  },
}))
/** What the guard reads before every command: settings, asked for with git itself. */
const guard = vi.hoisted(() => ({ reads: false }))
vi.mock('./git-config.js', async (actual) => ({
  ...(await actual<typeof import('./git-config.js')>()),
  refuseRepositoryElsewhere: async () => undefined,
  repositoryOverrides: async ({
    git,
    cwd,
  }: {
    cwd: string
    git: (args: string[], folder: string) => Promise<unknown>
  }) => {
    if (guard.reads) await git(['config', '--list'], cwd)
    return []
  },
}))
vi.mock('./cli.js', async (actual) => ({
  ...(await actual<typeof import('./cli.js')>()),
  locateCommand: async () => process.execPath,
}))

const { onlyReads, runGit } = await import('./git.js')
const cwd = os.tmpdir()

beforeEach(() => {
  started.length = 0
  guard.reads = false
  // The real streams and the look for git's folder need theirs.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => vi.useRealTimers())

/** The git started as number `count`, once it is there. */
async function git(count: number): Promise<FakeGit> {
  while (started.length < count) await new Promise((done) => setImmediate(done))
  await new Promise((done) => setImmediate(done))
  return started[count - 1]!
}
const heard = () => new Promise((done) => setImmediate(() => setImmediate(done)))

describe('a git that hangs at its start', () => {
  it('is started once more beside the first, for a command that only reads', async () => {
    const answer = runGit(['status', '--porcelain'], { cwd, timeoutMs: 60_000 })
    const first = await git(1)
    await vi.advanceTimersByTimeAsync(5_000)
    const second = await git(2)
    expect(second.args).toEqual(first.args)
    // It may only be slow, and still answer first.
    expect(first.kill).not.toHaveBeenCalled()
    second.end(' M a.txt\n')
    await expect(answer).resolves.toMatchObject({ stdout: ' M a.txt\n' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(first.kill).toHaveBeenCalled()
    expect(started).toHaveLength(2)
  })

  it('gives the second one the whole limit, and then says so', async () => {
    const answer = runGit(['rev-parse', 'HEAD'], { cwd, timeoutMs: 5_000 })
    const failed = expect(answer).rejects.toMatchObject({
      message: 'git rev-parse did not finish within 5 seconds',
      timedOut: true,
    })
    await git(1)
    await vi.advanceTimersByTimeAsync(2_500)
    const second = await git(2)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(second.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)
    await failed
    expect(second.kill).toHaveBeenCalled()
    expect(started).toHaveLength(2)
  })

  it('is one that never said a word: a slow one goes on to its limit', async () => {
    const answer = runGit(['log'], { cwd, timeoutMs: 60_000 })
    const first = await git(1)
    first.stdout.write('commit 1\n')
    await heard()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(started).toHaveLength(1)
    first.end('commit 2\n')
    await expect(answer).resolves.toMatchObject({ stdout: 'commit 1\ncommit 2\n' })
  })

  it('is not started again when it may have changed something', async () => {
    const answer = runGit(['update-ref', 'refs/a', 'b'], { cwd, timeoutMs: 5_000 })
    const failed = expect(answer).rejects.toMatchObject({ timedOut: true })
    await git(1)
    await vi.advanceTimersByTimeAsync(5_000)
    await failed
    // Nor when the user asked for it: the repository's hooks run with it.
    const asked = runGit(['status'], { cwd, timeoutMs: 5_000, userAction: true })
    const alsoFailed = expect(asked).rejects.toMatchObject({ timedOut: true })
    await git(2)
    await vi.advanceTimersByTimeAsync(5_000)
    await alsoFailed
    expect(started).toHaveLength(2)
  })

  it('is started once more too where the app reads the settings before the command', async () => {
    guard.reads = true
    const answer = runGit(['add', '.'], { cwd, timeoutMs: 60_000 })
    expect((await git(1)).command).toBe('config')
    await vi.advanceTimersByTimeAsync(5_000)
    const second = await git(2)
    expect(second.command).toBe('config')
    second.end()
    const third = await git(3)
    expect(third.command).toBe('add')
    third.end()
    await answer
  })

  it('is not started again once the command was called off', async () => {
    const stop = new AbortController()
    const answer = runGit(['status'], { cwd, signal: stop.signal })
    const failed = expect(answer).rejects.toThrow('was called off')
    await git(1)
    stop.abort()
    await failed
    await vi.advanceTimersByTimeAsync(60_000)
    expect(started).toHaveLength(1)
  })
})

describe('a git that may take as long as it says how far it is', () => {
  it('is not stopped while it goes on, and is once it has been quiet for the limit', async () => {
    const answer = runGit(['clone', '--progress', 'a', 'b'], { cwd, quietMs: 60_000 })
    const failed = expect(answer).rejects.toMatchObject({
      message: 'git clone printed nothing for 60 seconds',
      timedOut: true,
    })
    const clone = await git(1)
    for (let step = 1; step <= 10; step++) {
      await vi.advanceTimersByTimeAsync(50_000)
      clone.stderr.write(`Receiving objects: ${step}%\r`)
      await heard()
    }
    expect(clone.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(clone.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    await failed
    expect(clone.kill).toHaveBeenCalled()
    expect(started).toHaveLength(1)
  })
})

describe('commands that only read', () => {
  it.each([
    [['status', '--porcelain']],
    [['-c', 'core.quotePath=false', 'diff', '--numstat']],
    [['--git-dir', 'x', 'config', '--includes', '--show-scope', '-z', '--get-regexp', 'a']],
    [['config', '--type=bool', '--get', 'core.sparseCheckout']],
    [['symbolic-ref', '-q', 'HEAD']],
    [['worktree', 'list', '--porcelain']],
    [['hash-object', '-t', 'tree', '--stdin']],
    [['remote']],
  ])('%j', (args) => expect(onlyReads(args)).toBe(true))

  it.each([
    [['commit', '-m', 'status']],
    [['config', 'user.name', 'x']],
    [['symbolic-ref', 'HEAD', 'refs/heads/main']],
    [['worktree', 'remove', 'list-of-things']],
    [['hash-object', '-w', '--stdin']],
    [['branch', '-D', 'old']],
    [['remote', 'add', 'origin', 'x']],
    [['add', '.']],
    [[]],
  ])('not %j', (args) => expect(onlyReads(args)).toBe(false))
})
