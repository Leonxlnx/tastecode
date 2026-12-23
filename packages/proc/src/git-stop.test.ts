import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runGit } from './git.js'
import { killTree } from './kill.js'

// Gives up while git goes on, as the real one does when taskkill needs more than its 15 s.
vi.mock('./kill.js', async (original) => ({
  ...(await original<typeof import('./kill.js')>()),
  killTree: vi.fn(async () => undefined),
}))
const { killTree: reallyStop } = await vi.importActual<typeof import('./kill.js')>('./kill.js')

vi.setConfig({ testTimeout: 60_000 })

describe('a git that is still running when killTree gives up', () => {
  let root: string
  let slow: string[]
  const beats = () => {
    const file = path.join(root, 'beat')
    return existsSync(file) ? readFileSync(file).length : 0
  }
  const goesOn = (from: number) =>
    vi.waitFor(() => expect(beats()).toBeGreaterThan(from), { timeout: 30_000, interval: 50 })
  const stopped = () => vi.mocked(killTree).mock.calls.map(([child]) => child)

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'harness-git-stop-')))
    const file = path.join(root, 'beat').replaceAll('\\', '/')
    slow = ['-c', `alias.slow=!while true; do echo x >> '${file}'; sleep 0.2; done`, 'slow']
  })
  afterEach(async () => {
    for (const child of stopped()) await reallyStop(child)
    vi.mocked(killTree).mockClear()
    await rm(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 })
  }, 60_000)

  it('answers a call-off only once git has ended, so its folder can go then', async () => {
    const stop = new AbortController()
    const answered = vi.fn()
    const running = runGit(slow, { cwd: root, signal: stop.signal })
    running.then(answered, answered)
    await goesOn(0)
    stop.abort()
    expect(killTree).toHaveBeenCalledOnce()
    await goesOn(beats())
    expect(answered).not.toHaveBeenCalled()

    const [child] = stopped()
    await reallyStop(child!)
    await expect(running).rejects.toMatchObject({ message: 'git slow was called off', code: null })
    const then = beats()
    await new Promise((done) => setTimeout(done, 1_000))
    expect(beats()).toBe(then)
  })

  // A clone: the folder it made is removed next, and its half stayed when git still held it.
  it('answers one stopped for its silence only once git has ended too', async () => {
    const answered = vi.fn()
    const running = runGit(slow, { cwd: root, quietMs: 3_000 })
    running.then(answered, answered)
    await vi.waitFor(() => expect(killTree).toHaveBeenCalledOnce(), { timeout: 30_000 })
    await goesOn(beats())
    expect(answered).not.toHaveBeenCalled()

    const [child] = stopped()
    await reallyStop(child!)
    await expect(running).rejects.toMatchObject({ timedOut: true })
  })

  it('does not hold up a command that ran into its time limit', async () => {
    const { signal } = new AbortController()
    await expect(runGit(slow, { cwd: root, signal, timeoutMs: 500 })).rejects.toMatchObject({
      timedOut: true,
    })
    const [child] = stopped()
    expect(child).toMatchObject({ exitCode: null, signalCode: null })
  })
})
