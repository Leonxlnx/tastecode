import { ChildProcess } from 'node:child_process'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AFTER_CRASH_VARIABLE,
  MAX_CONSECUTIVE_FAILURES,
  SERVER_READY_WAIT_MS,
  SERVER_SHUTDOWN_TIMEOUT_MS,
  SERVER_TREE_STOP_BUDGET_MS,
  restartDelayMs,
  serverPulse,
  ServerSupervisor,
  takenPortIn,
  type ServerExit,
  type ServerStartFailure,
  type SupervisedServerProcess,
} from './server-supervisor.js'

class FakeChild extends ChildProcess {
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  wasKilled = false
  override kill(): boolean {
    this.wasKilled = true
    return true
  }
}

function supervised(child: FakeChild): SupervisedServerProcess {
  return {
    stdout: child.stdout,
    stderr: child.stderr,
    kill: () => child.kill(),
    onError: (listener) => child.on('error', (error) => listener(error)),
    onExit: (listener) => child.on('exit', listener),
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('restartDelayMs', () => {
  it('backs off exponentially and caps at 15s', () => {
    expect(restartDelayMs(1)).toBe(500)
    expect(restartDelayMs(2)).toBe(1_000)
    expect(restartDelayMs(4)).toBe(4_000)
    expect(restartDelayMs(6)).toBe(15_000)
    expect(restartDelayMs(50)).toBe(15_000)
  })
})

describe('ServerSupervisor readiness', () => {
  const READY = '[server] listening on ws://127.0.0.1:4311'

  function readySupervisor() {
    const children: FakeChild[] = []
    const sup = new ServerSupervisor({
      command: 'node',
      args: ['server.js'],
      env: {},
      onLog: vi.fn(),
      isReadyLine: (line) => line.startsWith('[server] listening on '),
      spawnFn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    return { sup, children }
  }

  /** Lets stream data and promise callbacks run under fake timers. */
  async function settle(promise: Promise<void>) {
    let settled = false
    void promise.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(0)
    return settled
  }

  it('answers at once while the running child listens, and when no launch runs or is due', async () => {
    const { sup, children } = readySupervisor()
    expect(await settle(sup.whenReady())).toBe(true)
    sup.start()
    const waiting = sup.whenReady()
    expect(await settle(waiting)).toBe(false)
    children[0]!.stdout.write(`${READY}\n`)
    expect(await settle(waiting)).toBe(true)
    expect(await settle(sup.whenReady())).toBe(true)
    void sup.stop()
    children[0]!.emit('exit', 0, null)
    expect(await settle(sup.whenReady())).toBe(true)
  })

  it('makes a caller during the second launch wait for that launch, not the first one', async () => {
    const { sup, children } = readySupervisor()
    sup.start()
    children[0]!.stdout.write(`${READY}\n`)
    await vi.advanceTimersByTimeAsync(0)
    children[0]!.emit('exit', 1, null)

    // A reload while the replacement is due, then while it starts.
    const beforeRelaunch = sup.whenReady()
    expect(await settle(beforeRelaunch)).toBe(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(children).toHaveLength(2)
    const duringRelaunch = sup.whenReady()
    expect(await settle(beforeRelaunch)).toBe(false)
    expect(await settle(duringRelaunch)).toBe(false)

    // The first child's late output does not count for its successor.
    children[0]!.stdout.write(`${READY}\n`)
    children[0]!.stdout.end()
    expect(await settle(duringRelaunch)).toBe(false)

    children[1]!.stdout.write(`${READY}\n`)
    expect(await settle(beforeRelaunch)).toBe(true)
    expect(await settle(duringRelaunch)).toBe(true)
  })

  it('releases the waiters of a launch that ends without listening right away', async () => {
    const { sup, children } = readySupervisor()
    sup.start()
    const waiting = sup.whenReady()
    children[0]!.stderr.write('[server] port 4311 is already in use\n')
    expect(await settle(waiting)).toBe(false)
    children[0]!.emit('exit', 1, null)
    expect(await settle(waiting)).toBe(true)
  })

  it('lets every waiter on a silent live child go after the deadline, holding nothing', async () => {
    const { sup } = readySupervisor()
    sup.start()
    const reloads: Array<Promise<void>> = []
    for (let reload = 0; reload < 4; reload++) {
      reloads.push(sup.whenReady())
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(vi.getTimerCount()).toBe(4)
    await vi.advanceTimersByTimeAsync(SERVER_READY_WAIT_MS)
    for (const reload of reloads) expect(await settle(reload)).toBe(true)
    // Each waiter owned one deadline; none is left, so main keeps no waiter either.
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('ServerSupervisor', () => {
  function supervisor() {
    const children: FakeChild[] = []
    const logs: string[] = []
    const gaveUp = vi.fn()
    const sup = new ServerSupervisor({
      command: 'node',
      args: ['server.js'],
      env: {},
      onLog: (line) => logs.push(line),
      onGaveUp: gaveUp,
      spawnFn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    return { sup, children, logs, gaveUp }
  }

  it('restarts a dying server with backoff', () => {
    const { sup, children } = supervisor()
    sup.start()
    expect(children).toHaveLength(1)

    children[0]!.emit('exit', 1, null)
    expect(children).toHaveLength(1)
    vi.advanceTimersByTime(500)
    expect(children).toHaveLength(2)

    children[1]!.emit('exit', 1, null)
    vi.advanceTimersByTime(999)
    expect(children).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(children).toHaveLength(3)
  })

  it('a long healthy run resets the backoff', () => {
    const { sup, children } = supervisor()
    sup.start()
    children[0]!.emit('exit', 1, null)
    vi.advanceTimersByTime(500)
    // Second run stays up well past the healthy threshold before dying.
    vi.advanceTimersByTime(60_000)
    children[1]!.emit('exit', 1, null)
    vi.advanceTimersByTime(500)
    expect(children).toHaveLength(3)
  })

  it('gives up after enough consecutive failures and says so once', () => {
    const { sup, children, gaveUp } = supervisor()
    sup.start()
    for (let round = 0; round <= MAX_CONSECUTIVE_FAILURES; round++) {
      children[children.length - 1]!.emit('exit', 1, null)
      vi.advanceTimersByTime(15_000)
    }
    expect(gaveUp).toHaveBeenCalledOnce()
    expect(children.length).toBe(MAX_CONSECUTIVE_FAILURES + 1)
    expect(sup.gaveUp).toBe(true)
  })

  it('restarts only on request after giving up, with a fresh backoff', () => {
    const { sup, children } = supervisor()
    expect(sup.restart()).toBe(false)
    sup.start()
    expect(sup.restart()).toBe(false)
    for (let round = 0; round <= MAX_CONSECUTIVE_FAILURES; round++) {
      children[children.length - 1]!.emit('exit', 1, null)
      vi.advanceTimersByTime(15_000)
    }
    const beforeRestart = children.length

    expect(sup.restart()).toBe(true)
    expect(sup.gaveUp).toBe(false)
    expect(children).toHaveLength(beforeRestart + 1)
    children.at(-1)!.emit('exit', 1, null)
    vi.advanceTimersByTime(500)
    expect(children).toHaveLength(beforeRestart + 2)
  })

  it('stop kills a child with no IPC channel and cancels any pending restart', async () => {
    const { sup, children } = supervisor()
    sup.start()
    children[0]!.emit('exit', 1, null)
    sup.stop()
    vi.advanceTimersByTime(60_000)
    expect(children).toHaveLength(1)

    const again = supervisor()
    again.sup.start()
    await again.sup.stop()
    expect(again.children[0]!.wasKilled).toBe(true)
    again.children[0]!.emit('exit', null, 'SIGTERM')
    vi.advanceTimersByTime(60_000)
    expect(again.children).toHaveLength(1)
  })

  it('treats error followed by exit as one failed run', () => {
    const { sup, children } = supervisor()
    sup.start()

    children[0]!.emit('error', new Error('spawn failed'))
    vi.advanceTimersByTime(500)
    expect(children).toHaveLength(2)

    // Node may emit exit after error. A late exit from the old child must not
    // make the supervisor forget the healthy replacement and spawn a third.
    children[0]!.emit('exit', 1, null)
    vi.advanceTimersByTime(1_000)

    expect(children).toHaveLength(2)
  })

  it('forwards child output line by line', () => {
    const { sup, children, logs } = supervisor()
    sup.start()
    children[0]!.stdout.write('listening on 4311\npartial')
    expect(logs).toContain('listening on 4311')
    expect(logs).not.toContain('partial')
  })

  it('keeps whole lines ahead of a runaway line that came after them', () => {
    const { sup, children, logs } = supervisor()
    sup.start()
    const runaway = 'x'.repeat(64 * 1024 + 1)
    children[0]!.stdout.write(`first\nsecond\n${runaway}`)
    expect(logs).toEqual(['first', 'second', runaway])
  })

  it('joins a line the pipe split across chunks and flushes the rest at end', () => {
    const { sup, children, logs } = supervisor()
    sup.start()
    children[0]!.stdout.write('[server] listen')
    children[0]!.stdout.write('ing on http://127.0.0.1:4311\r\ntail')
    expect(logs).toEqual(['[server] listening on http://127.0.0.1:4311'])
    children[0]!.stdout.end()
    return vi.waitFor(() => expect(logs).toContain('tail'))
  })

  it('supervises an Electron utility-process launcher', () => {
    const children: FakeChild[] = []
    const logs: string[] = []
    const launch = vi.fn(() => {
      const child = new FakeChild()
      children.push(child)
      return supervised(child)
    })
    const sup = new ServerSupervisor({ launch, onLog: (line) => logs.push(line) })

    sup.start()
    children[0]!.stdout.write('listening on 4311\n')
    expect(logs).toContain('listening on 4311')

    children[0]!.emit('exit', 1, null)
    vi.advanceTimersByTime(500)
    expect(launch).toHaveBeenCalledTimes(2)

    sup.stop()
    expect(children[1]!.wasKilled).toBe(true)
  })

  it('tells every server after one that served and ended by itself, and no other', async () => {
    const children: FakeChild[] = []
    const marks: NodeJS.ProcessEnv[] = []
    const sup = new ServerSupervisor({
      launch: (given) => {
        marks.push(given)
        const child = new FakeChild()
        children.push(child)
        return supervised(child)
      },
      onLog: vi.fn(),
      isReadyLine: (line) => line === 'ready',
    })
    const end = async () => {
      children.at(-1)!.emit('exit', 1, null)
      await vi.advanceTimersByTimeAsync(15_000)
    }
    const crashed = { [AFTER_CRASH_VARIABLE]: '1' }
    sup.start()
    // One that never served had no chat to cut off.
    await end()
    expect(marks).toEqual([{}, {}])
    children[1]!.stdout.write('ready\n')
    await end()
    expect(marks.at(-1)).toEqual(crashed)
    // Its replacement did not come up: the next one still has the chats to go on with.
    await end()
    expect(marks).toEqual([{}, {}, crashed, crashed])

    // A quit asks the server to end, and nothing is launched after it.
    children[3]!.stdout.write('ready\n')
    void sup.stop()
    await end()
    expect(marks).toHaveLength(4)
  })

  it('tells the first server too when the app’s last run had no proper end', () => {
    const marks: NodeJS.ProcessEnv[] = []
    const sup = new ServerSupervisor({
      afterCrash: true,
      launch: (given) => {
        marks.push(given)
        return supervised(new FakeChild())
      },
      onLog: vi.fn(),
    })
    sup.start()
    expect(marks).toEqual([{ [AFTER_CRASH_VARIABLE]: '1' }])
  })

  it('hands the same to a server it starts as a plain command', async () => {
    const envs: Array<NodeJS.ProcessEnv | undefined> = []
    const children: FakeChild[] = []
    const sup = new ServerSupervisor({
      command: 'node',
      args: ['server.js'],
      env: { OWN: 'kept' },
      onLog: vi.fn(),
      isReadyLine: (line) => line === 'ready',
      spawnFn: ((_command: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
        envs.push(options.env)
        const child = new FakeChild()
        children.push(child)
        return child
      }) as never,
    })
    sup.start()
    children[0]!.stdout.write('ready\n')
    children[0]!.emit('exit', 1, null)
    await vi.advanceTimersByTimeAsync(500)
    expect(envs).toEqual([{ OWN: 'kept' }, { OWN: 'kept', [AFTER_CRASH_VARIABLE]: '1' }])
  })

  it('asks the running server to stop computer use over its own channel, page or not', () => {
    const child = new FakeChild()
    const requestStopComputerUse = vi.fn()
    const sup = new ServerSupervisor({
      launch: () => ({ ...supervised(child), requestStopComputerUse }),
      onLog: vi.fn(),
    })
    expect(sup.stopComputerUse()).toBe(false)
    sup.start()
    expect(sup.stopComputerUse()).toBe(true)
    expect(requestStopComputerUse).toHaveBeenCalledOnce()
    sup.stop()
  })

  it("ends the terminals in a folder at the server's request, and answers once they are gone", async () => {
    const child = new FakeChild()
    const posted: unknown[] = []
    const listeners: Array<(value: unknown) => void> = []
    let ended!: () => void
    const onEndTerminals = vi.fn(() => new Promise<void>((resolve) => (ended = resolve)))
    const sup = new ServerSupervisor({
      launch: () => ({
        ...supervised(child),
        onMessage: (listener) => listeners.push(listener),
        post: (message) => posted.push(message),
      }),
      onLog: vi.fn(),
      onEndTerminals,
    })
    sup.start()
    const folder = path.resolve('trees', 'a')
    const fromServer = (value: unknown) => {
      for (const listener of listeners) listener(value)
    }
    fromServer({ type: 'harness:endTerminals', seq: 1, folder: 'trees' })
    fromServer({ type: 'harness:endTerminals', seq: 1, folder, extra: 1 })
    expect(onEndTerminals).not.toHaveBeenCalled()
    fromServer({ type: 'harness:endTerminals', seq: 3, folder })
    expect(onEndTerminals).toHaveBeenCalledExactlyOnceWith(folder)
    await Promise.resolve()
    expect(posted).toEqual([])
    ended()
    await vi.waitFor(() => expect(posted).toEqual([{ type: 'harness:terminalsEnded', seq: 3 }]))
    sup.stop()
  })

  describe("the server's computer-use notice (no page involved)", () => {
    function launch(onComputerUse: (using: boolean) => boolean) {
      const child = new FakeChild()
      const posted: unknown[] = []
      const listeners: Array<(value: unknown) => void> = []
      const sup = new ServerSupervisor({
        launch: () => ({
          ...supervised(child),
          onMessage: (listener) => listeners.push(listener),
          post: (message) => posted.push(message),
        }),
        onLog: vi.fn(),
        onComputerUse,
      })
      sup.start()
      const fromServer = (value: unknown) => {
        for (const listener of listeners) listener(value)
      }
      return { sup, child, posted, fromServer }
    }

    it('shows the pill and key from the server alone, and answers that it is up', () => {
      const onComputerUse = vi.fn(() => true)
      const { sup, posted, fromServer } = launch(onComputerUse)
      fromServer({ type: 'harness:computerUseIndicator', seq: 1, using: true })
      expect(onComputerUse).toHaveBeenCalledExactlyOnceWith(true)
      expect(posted).toEqual([{ type: 'harness:computerUseShown', seq: 1, shown: true }])
      fromServer({ type: 'harness:computerUseIndicator', seq: 2, using: false })
      expect(onComputerUse).toHaveBeenLastCalledWith(false)
      sup.stop()
    })

    it('answers no when the pill could not be shown or failed', () => {
      const { sup, posted, fromServer } = launch(() => {
        throw new Error('no display')
      })
      fromServer({ type: 'harness:computerUseIndicator', seq: 4, using: true })
      expect(posted).toEqual([{ type: 'harness:computerUseShown', seq: 4, shown: false }])
      sup.stop()
    })

    it('ignores anything that is not exactly the notice', () => {
      const onComputerUse = vi.fn(() => true)
      const { sup, posted, fromServer } = launch(onComputerUse)
      for (const wrong of [
        { type: 'harness:computerUseIndicator', seq: 1 },
        { type: 'harness:computerUseIndicator', seq: 1, using: 'yes' },
        { type: 'harness:computerUseIndicator', seq: 1, using: true, extra: 1 },
        { type: 'other', seq: 1, using: true },
        'harness:computerUseIndicator',
        null,
      ])
        fromServer(wrong)
      expect(onComputerUse).not.toHaveBeenCalled()
      expect(posted).toEqual([])
      sup.stop()
    })

    it('takes the pill down when the server ends while it is up', () => {
      const onComputerUse = vi.fn(() => true)
      const { sup, child, fromServer } = launch(onComputerUse)
      fromServer({ type: 'harness:computerUseIndicator', seq: 1, using: true })
      child.emit('exit', 1, null)
      expect(onComputerUse).toHaveBeenLastCalledWith(false)
      expect(onComputerUse).toHaveBeenCalledTimes(2)
      sup.stop()
    })
  })

  it('waits for a graceful utility-process exit without killing or restarting it', async () => {
    const child = new FakeChild()
    const requestShutdown = vi.fn()
    const launch = vi.fn(() => ({ ...supervised(child), requestShutdown }))
    const sup = new ServerSupervisor({ launch, onLog: vi.fn() })
    sup.start()
    const stopped = sup.stop()
    expect(sup.stop()).toBe(stopped)
    await vi.advanceTimersByTimeAsync(0)
    expect(requestShutdown).toHaveBeenCalledOnce()
    expect(child.wasKilled).toBe(false)
    child.emit('exit', 0, null)
    await stopped
    await vi.advanceTimersByTimeAsync(60_000)
    expect(child.wasKilled).toBe(false)
    expect(launch).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('force-kills a server that ignores the shutdown request after a short deadline', async () => {
    const child = new FakeChild()
    const requestShutdown = vi.fn(() => new Promise<void>(() => {}))
    const sup = new ServerSupervisor({
      launch: () => ({ ...supervised(child), requestShutdown }),
      onLog: vi.fn(),
    })
    sup.start()
    const stopped = sup.stop()
    await vi.advanceTimersByTimeAsync(SERVER_SHUTDOWN_TIMEOUT_MS - 1)
    expect(child.wasKilled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await stopped
    expect(child.wasKilled).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops the whole server tree when it must force the stop, and waits for it', async () => {
    const child = new FakeChild()
    const requestShutdown = vi.fn(() => new Promise<void>(() => {}))
    let treeStopped!: () => void
    const killTree = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          treeStopped = resolve
        }),
    )
    const sup = new ServerSupervisor({
      launch: () => ({ ...supervised(child), requestShutdown, killTree }),
      onLog: vi.fn(),
    })
    sup.start()
    let done = false
    const stopped = sup.stop().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(SERVER_SHUTDOWN_TIMEOUT_MS)
    expect(killTree).toHaveBeenCalledOnce()
    expect(child.wasKilled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(done).toBe(false)
    treeStopped()
    await stopped
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lets the app quit when stopping the server tree hangs', async () => {
    const child = new FakeChild()
    const killTree = vi.fn(() => new Promise<void>(() => {}))
    const logs: string[] = []
    const sup = new ServerSupervisor({
      launch: () => ({
        ...supervised(child),
        requestShutdown: () => Promise.reject(new Error('channel closed')),
        killTree,
      }),
      onLog: (line) => logs.push(line),
    })
    sup.start()
    const stopped = sup.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(killTree).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(SERVER_TREE_STOP_BUDGET_MS)
    await stopped
    // A later exit of the old server does not start a new one.
    child.emit('exit', null, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends shutdown over the legacy child IPC channel', async () => {
    const child = new FakeChild()
    child.connected = true
    child.send = vi.fn((_message, callback) => {
      callback?.(null)
      return true
    }) as typeof child.send
    const spawnFn = vi.fn(() => child)
    const sup = new ServerSupervisor({
      command: 'node',
      args: ['server.js'],
      env: {},
      spawnFn,
      onLog: vi.fn(),
    })
    sup.start()
    expect(spawnFn.mock.calls[0]![2]).toMatchObject({
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    const stopped = sup.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(child.send).toHaveBeenCalledWith({ type: 'harness:shutdown' }, expect.any(Function))
    child.emit('exit', 0, null)
    await stopped
    expect(child.wasKilled).toBe(false)
  })
})

describe('ServerSupervisor start failures', () => {
  const TAKEN =
    '[server] port 4311 is already in use — another Syntax server is probably still running. Stop it, or set HARNESS_PORT to a free port.'
  const READY = '[server] listening on ws://127.0.0.1:4311'

  function failingSupervisor() {
    const children: FakeChild[] = []
    const failures: ServerStartFailure[] = []
    const onGaveUp = vi.fn()
    const sup = new ServerSupervisor({
      command: 'node',
      args: ['server.js'],
      env: {},
      onLog: vi.fn(),
      onGaveUp,
      onStartFailed: (failure) => failures.push(failure),
      isReadyLine: (line) => line.startsWith('[server] listening on '),
      spawnFn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    return { sup, children, failures, onGaveUp }
  }

  /** The child writes a line on stderr and exits as the server does. */
  async function failWith(child: FakeChild, line: string) {
    child.stderr.write(`${line}\n`)
    await vi.advanceTimersByTimeAsync(0)
    child.emit('exit', 1, null)
  }

  it('reads the port from the server’s own line, and nothing else', () => {
    expect(takenPortIn(TAKEN)).toBe(4311)
    expect(takenPortIn(READY)).toBeUndefined()
    expect(
      takenPortIn('[server] Phone port 4312 is already in use, so phones cannot connect'),
    ).toBeUndefined()
  })

  it('stops after the first start that found its port taken, until Retry', async () => {
    const { sup, children, failures, onGaveUp } = failingSupervisor()
    sup.start()
    await failWith(children[0]!, TAKEN)
    expect(failures).toEqual([{ kind: 'port-taken', port: 4311 }])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(children).toHaveLength(1)
    expect(sup.gaveUp).toBe(true)
    // Not the "keeps crashing" dialog: the window says why.
    expect(onGaveUp).not.toHaveBeenCalled()

    expect(sup.retryNow()).toBe(true)
    expect(children).toHaveLength(2)
    children[1]!.stdout.write(`${READY}\n`)
    await vi.advanceTimersByTimeAsync(0)
    expect(sup.gaveUp).toBe(false)
    expect(failures).toHaveLength(1)
    void sup.stop()
    children[1]!.emit('exit', 0, null)
  })

  it('passes on the server’s last error line for any other failed start, and keeps restarting', async () => {
    const { sup, children, failures } = failingSupervisor()
    sup.start()
    await failWith(children[0]!, '[server] Error: Cannot open the database: EPERM')
    expect(failures).toEqual([{ kind: 'failed', reason: 'Error: Cannot open the database: EPERM' }])
    await vi.advanceTimersByTimeAsync(restartDelayMs(1))
    expect(children).toHaveLength(2)
    children[1]!.emit('exit', 3, null)
    expect(failures[1]).toEqual({ kind: 'failed', reason: 'it exited with code 3' })
    // Retry does not wait for the next restart.
    expect(sup.retryNow()).toBe(true)
    expect(children).toHaveLength(3)
    void sup.stop()
    children[2]!.emit('exit', 0, null)
  })

  it('takes the message of an uncaught error, not its stack', async () => {
    const { sup, children, failures } = failingSupervisor()
    sup.start()
    const child = children[0]!
    child.stderr.write(
      [
        'file:///E:/app/resources/app.asar/node_modules/@harness/server/dist/data-lease.js:27',
        '        throw new Error(',
        '        ^',
        '',
        'Error: Close Syntax and its core server before running history maintenance or opening this data folder again.',
        '    at acquireDataLease (file:///E:/app/data-lease.js:27:15)',
        '    at startServer (file:///E:/app/server.js:193:28)',
        '',
        'Node.js v22.20.0',
        '',
      ].join('\n'),
    )
    await vi.advanceTimersByTimeAsync(0)
    child.emit('exit', 1, null)
    expect(failures).toEqual([
      {
        kind: 'failed',
        reason:
          'Error: Close Syntax and its core server before running history maintenance or opening this data folder again.',
      },
    ])
    void sup.stop()
    await vi.advanceTimersByTimeAsync(restartDelayMs(1))
  })

  it('reports nothing for a server that listened and stopped later', async () => {
    const { sup, children, failures } = failingSupervisor()
    sup.start()
    children[0]!.stdout.write(`${READY}\n`)
    await vi.advanceTimersByTimeAsync(0)
    await failWith(children[0]!, '[server] something went wrong later')
    expect(failures).toEqual([])
    await vi.advanceTimersByTimeAsync(restartDelayMs(1))
    expect(children).toHaveLength(2)
    void sup.stop()
    children[1]!.emit('exit', 0, null)
  })

  it('says why once a server that starts keeps stopping, and starts it again on Retry', async () => {
    const { sup, children, failures, onGaveUp } = failingSupervisor()
    sup.start()
    for (let run = 0; run <= MAX_CONSECUTIVE_FAILURES; run++) {
      const child = children[run]!
      child.stdout.write(`${READY}\n`)
      child.stderr.write('RangeError: Invalid array length\n    at loadChat (store.js:1:2)\n')
      await vi.advanceTimersByTimeAsync(0)
      child.emit('exit', 1, null)
      if (run < MAX_CONSECUTIVE_FAILURES) await vi.advanceTimersByTimeAsync(15_000)
    }
    expect(onGaveUp).toHaveBeenCalledOnce()
    // One report, at the end: the restarts before it were still worth waiting for.
    expect(failures).toEqual([{ kind: 'stopping', reason: 'RangeError: Invalid array length' }])
    const started = children.length
    expect(sup.retryNow()).toBe(true)
    expect(children).toHaveLength(started + 1)
    void sup.stop()
    children.at(-1)!.emit('exit', 0, null)
  })

  it('puts a full memory in plain words', async () => {
    const { sup, children, failures } = failingSupervisor()
    sup.start()
    await failWith(
      children[0]!,
      'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
    )
    expect(failures).toEqual([{ kind: 'failed', reason: 'it ran out of memory' }])
    void sup.stop()
  })
})

describe('ServerSupervisor crashes', () => {
  function crashing() {
    const children: FakeChild[] = []
    const onCrashed = vi.fn()
    const onExited = vi.fn<(exit: ServerExit) => void>()
    const sup = new ServerSupervisor({
      command: 'node',
      args: ['server.js'],
      env: {},
      onLog: vi.fn(),
      onCrashed,
      onExited,
      isReadyLine: (line) => line === 'ready',
      spawnFn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    return { sup, children, onCrashed, onExited }
  }

  it('hands on how a running server ended, with what it still wrote after its end', async () => {
    const { sup, children, onCrashed, onExited } = crashing()
    sup.start()
    const child = children[0]!
    child.stdout.write('ready\n')
    child.stderr.write('[server] first\n')
    await vi.advanceTimersByTimeAsync(2_000)
    child.emit('exit', 134, null)
    expect(onCrashed).toHaveBeenCalledExactlyOnceWith(true)
    expect(onExited).not.toHaveBeenCalled()
    // The pipe is read a moment later than the process ends.
    child.stderr.write('FATAL ERROR: heap out of memory\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onExited).toHaveBeenCalledExactlyOnceWith({
      code: 134,
      signal: null,
      ready: true,
      ranForMs: 2_000,
      stderr: ['[server] first', 'FATAL ERROR: heap out of memory'],
    })
    void sup.stop()
  })

  it('counts a failed launch once, and a deliberate stop not at all', async () => {
    const { sup, children, onCrashed, onExited } = crashing()
    sup.start()
    children[0]!.emit('error', new Error('spawn failed'))
    children[0]!.emit('exit', 1, null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onCrashed).toHaveBeenCalledExactlyOnceWith(false)
    expect(onExited).toHaveBeenCalledOnce()
    expect(onExited.mock.calls[0]![0]).toMatchObject({ stderr: ['Error: spawn failed'] })

    expect(children).toHaveLength(2)
    void sup.stop()
    children[1]!.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onCrashed).toHaveBeenCalledOnce()
    expect(onExited).toHaveBeenCalledOnce()
  })

  describe('what the server says of itself on the way', () => {
    function talking() {
      const child = new FakeChild()
      const listeners: Array<(value: unknown) => void> = []
      const onExited = vi.fn<(exit: ServerExit) => void>()
      const onForced = vi.fn<(pulse: ServerExit['pulse']) => void>()
      const onSurvivedError = vi.fn<(text: string) => void>()
      const sup = new ServerSupervisor({
        launch: () => ({
          ...supervised(child),
          onMessage: (listener) => listeners.push(listener),
          requestShutdown: () => undefined,
        }),
        onLog: vi.fn(),
        onExited,
        onForced,
        onSurvivedError,
      })
      sup.start()
      const say = (value: unknown) => listeners.forEach((listener) => listener(value))
      return { sup, child, say, onExited, onForced, onSurvivedError }
    }
    const pulse = {
      type: 'harness:pulse',
      heapMb: 300,
      heapLimitMb: 4_192,
      pauseMs: 20,
      chats: 2,
      work: 'reading saved chats, indexing older chats',
      asked: 'thread.open',
    }

    it('hands on its last pulse with how it ended', async () => {
      const { sup, child, say, onExited } = talking()
      say(pulse)
      await vi.advanceTimersByTimeAsync(10_000)
      say({ ...pulse, heapMb: 900, asked: 'usage.report' })
      await vi.advanceTimersByTimeAsync(4_000)
      child.emit('exit', 1, null)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(onExited.mock.calls[0]![0].pulse).toMatchObject({
        heapMb: 900,
        asked: 'usage.report',
        work: 'reading saved chats, indexing older chats',
      })
      expect(onExited.mock.calls[0]![0].pulse!.at).toBe(Date.now() - 5_000)
      void sup.stop()
    })

    it('says when a stop had to end it by force, and not when it closed in time', async () => {
      const slow = talking()
      slow.say(pulse)
      const stopped = slow.sup.stop()
      await vi.advanceTimersByTimeAsync(SERVER_SHUTDOWN_TIMEOUT_MS)
      await stopped
      expect(slow.onForced).toHaveBeenCalledOnce()
      expect(slow.onForced.mock.calls[0]![0]).toMatchObject({ chats: 2 })
      const quick = talking()
      const closed = quick.sup.stop()
      await vi.advanceTimersByTimeAsync(0)
      quick.child.emit('exit', 0, null)
      await closed
      expect(quick.onForced).not.toHaveBeenCalled()
    })

    it('passes on an error the server went on after', () => {
      const { say, onSurvivedError } = talking()
      say({ type: 'harness:survivedError', text: 'Error: write EPIPE' })
      expect(onSurvivedError).toHaveBeenCalledExactlyOnceWith('Error: write EPIPE')
      say({ type: 'harness:survivedError', text: 'x'.repeat(4_001) })
      say({ type: 'harness:survivedError', text: 'Error', more: 1 })
      expect(onSurvivedError).toHaveBeenCalledOnce()
    })

    it('takes nothing that is not exactly a pulse', () => {
      expect(serverPulse(pulse)).toMatchObject({ heapMb: 300 })
      for (const other of [
        null,
        [pulse],
        { ...pulse, more: 1 },
        { ...pulse, heapMb: '300' },
        { ...pulse, asked: 'C:\\work\\secret plan.docx' },
        { ...pulse, work: 'x'.repeat(201) },
      ])
        expect(serverPulse(other)).toBeUndefined()
    })
  })
})
