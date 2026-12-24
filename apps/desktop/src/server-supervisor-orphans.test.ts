import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_CONSECUTIVE_FAILURES,
  SERVER_SHUTDOWN_TIMEOUT_MS,
  SERVER_TREE_STOP_BUDGET_MS,
  ServerSupervisor,
  type SupervisedServerProcess,
} from './server-supervisor.js'

class FakeChild extends ChildProcess {
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  wasKilled = false
  readonly fakePid: number

  constructor(pid: number) {
    super()
    this.fakePid = pid
  }

  override kill(): boolean {
    this.wasKilled = true
    return true
  }
}

function supervised(
  child: FakeChild,
  extra: Partial<SupervisedServerProcess> = {},
): SupervisedServerProcess {
  return {
    pid: child.fakePid,
    stdout: child.stdout,
    stderr: child.stderr,
    kill: () => child.kill(),
    onError: (listener) => child.on('error', (error) => listener(error)),
    onExit: (listener) => child.on('exit', listener),
    ...extra,
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('ServerSupervisor orphan cleanup (S019)', () => {
  it('invokes onReapOrphans immediately on crash and waits for it before starting the replacement', async () => {
    const children: FakeChild[] = []
    let releaseReap!: () => void
    const reapedPids: Array<number | undefined> = []
    const onReapOrphans = vi.fn(
      (ownerPid?: number) =>
        new Promise<void>((resolve) => {
          reapedPids.push(ownerPid)
          releaseReap = resolve
        }),
    )

    const sup = new ServerSupervisor({
      launch: () => {
        const child = new FakeChild(10_000 + children.length)
        children.push(child)
        return supervised(child)
      },
      onLog: vi.fn(),
      isReadyLine: (line) => line.startsWith('[server] listening on '),
      onReapOrphans,
    })

    sup.start()
    children[0]!.stdout.write('[server] listening on ws://127.0.0.1:4311\n')
    await vi.advanceTimersByTimeAsync(0)

    // Hard crash (SIGKILL) triggers orphan cleanup immediately, before backoff completes.
    children[0]!.emit('exit', null, 'SIGKILL')
    expect(onReapOrphans).toHaveBeenCalledTimes(1)
    expect(reapedPids).toEqual([10_000])

    // Even after the 500ms backoff elapses, the replacement waits for orphan reaping to finish.
    await vi.advanceTimersByTimeAsync(500)
    expect(children).toHaveLength(1)

    releaseReap()
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(2)

    void sup.stop()
    children[1]!.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(0)
  })

  it('bounds a stuck orphan reaper by SERVER_TREE_STOP_BUDGET_MS so recovery never stalls', async () => {
    const children: FakeChild[] = []
    const onReapOrphans = vi.fn(() => new Promise<void>(() => undefined))

    const sup = new ServerSupervisor({
      launch: () => {
        const child = new FakeChild(20_000 + children.length)
        children.push(child)
        return supervised(child)
      },
      onLog: vi.fn(),
      onReapOrphans,
    })

    sup.start()
    children[0]!.emit('exit', null, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(500)
    expect(children).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(SERVER_TREE_STOP_BUDGET_MS)
    expect(children).toHaveLength(2)

    void sup.stop()
    children[1]!.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(0)
  })

  it('still reaps orphans when the supervisor gives up on restarts', async () => {
    const children: FakeChild[] = []
    const onReapOrphans = vi.fn(async () => undefined)
    const onGaveUp = vi.fn()

    const sup = new ServerSupervisor({
      launch: () => {
        const child = new FakeChild(30_000 + children.length)
        children.push(child)
        return supervised(child)
      },
      onLog: vi.fn(),
      onGaveUp,
      onReapOrphans,
    })

    sup.start()
    for (let attempt = 0; attempt <= MAX_CONSECUTIVE_FAILURES; attempt++) {
      children.at(-1)!.emit('exit', 1, null)
      await vi.advanceTimersByTimeAsync(20_000)
    }
    expect(onGaveUp).toHaveBeenCalledTimes(1)
    expect(onReapOrphans).toHaveBeenCalledTimes(MAX_CONSECUTIVE_FAILURES + 1)
    expect(onReapOrphans).toHaveBeenLastCalledWith(30_000 + MAX_CONSECUTIVE_FAILURES)
  })

  it('waits for in-flight orphan cleanup when retryNow() is pressed early', async () => {
    const children: FakeChild[] = []
    let releaseReap!: () => void
    const onReapOrphans = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseReap = resolve
        }),
    )

    const sup = new ServerSupervisor({
      launch: () => {
        const child = new FakeChild(40_000 + children.length)
        children.push(child)
        return supervised(child)
      },
      onLog: vi.fn(),
      onReapOrphans,
    })

    sup.start()
    children[0]!.emit('exit', null, 'SIGKILL')
    expect(sup.retryNow()).toBe(true)
    expect(children).toHaveLength(1)

    releaseReap()
    await vi.advanceTimersByTimeAsync(0)
    expect(children).toHaveLength(2)

    void sup.stop()
    children[1]!.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(0)
  })

  it('runs orphan cleanup after a forced stop and logs reaper failures without breaking restarts', async () => {
    const children: FakeChild[] = []
    const logs: string[] = []
    const onReapOrphans = vi.fn(async () => {
      throw new Error('ps unavailable')
    })
    const killTree = vi.fn(async () => undefined)

    const sup = new ServerSupervisor({
      launch: () => {
        const child = new FakeChild(50_000 + children.length)
        children.push(child)
        return supervised(child, {
          killTree,
          requestShutdown: () => undefined,
        })
      },
      onLog: (line) => logs.push(line),
      onReapOrphans,
    })

    sup.start()
    // Crash with failing reaper still recovers cleanly.
    children[0]!.emit('exit', null, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(500)
    expect(children).toHaveLength(2)
    expect(logs.some((line) => line.includes('orphan cleanup failed: Error: ps unavailable'))).toBe(
      true,
    )

    // Forced stop runs killTree and then onReapOrphans for detached groups.
    const stopping = sup.stop()
    await vi.advanceTimersByTimeAsync(SERVER_SHUTDOWN_TIMEOUT_MS)
    await stopping
    expect(killTree).toHaveBeenCalledTimes(1)
    expect(onReapOrphans).toHaveBeenCalledWith(50_001)
  })
})
