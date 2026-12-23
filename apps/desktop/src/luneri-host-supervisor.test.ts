import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HOST_PORT_CHANNEL,
  LuneriHost,
  type HostChild,
  type LuneriHostOptions,
  type PortTarget,
} from './luneri-host-supervisor.js'

class FakeHost implements HostChild {
  static next = 100
  readonly pid = FakeHost.next++
  readonly messages: { message: unknown; transfer: unknown[] | undefined }[] = []
  killed = false
  private readonly exits: ((code: number) => void)[] = []
  /** What the host does when asked to shut down: exit at once, or hang. */
  constructor(private readonly onShutdown: 'exit' | 'hang' = 'exit') {}
  postMessage(message: unknown, transfer?: unknown[]): void {
    this.messages.push({ message, transfer })
    if ((message as { type?: string }).type === 'shutdown' && this.onShutdown === 'exit')
      this.exit(0)
  }
  kill(): boolean {
    this.killed = true
    this.exit(1)
    return true
  }
  onExit(listener: (code: number) => void): void {
    this.exits.push(listener)
  }
  answer: (message: unknown) => void = () => {}
  onMessage(listener: (message: unknown) => void): void {
    this.answer = listener
  }
  exit(code: number): void {
    for (const listener of this.exits.splice(0)) listener(code)
  }
}

class FakePage implements PortTarget {
  destroyed = false
  readonly received: unknown[][] = []
  private readonly onDestroyed: (() => void)[] = []
  constructor(readonly id: number) {}
  isDestroyed(): boolean {
    return this.destroyed
  }
  postMessage(channel: string, _message: unknown, transfer: unknown[]): void {
    expect(channel).toBe(HOST_PORT_CHANNEL)
    this.received.push(transfer)
  }
  once(_event: 'destroyed', listener: () => void): void {
    this.onDestroyed.push(listener)
  }
  destroy(): void {
    this.destroyed = true
    for (const listener of this.onDestroyed.splice(0)) listener()
  }
}

function setup(overrides: Partial<LuneriHostOptions> & { shutdown?: 'exit' | 'hang' } = {}) {
  const hosts: FakeHost[] = []
  let channel = 0
  const killTree = vi.fn(async (_pid: number) => {})
  const onGaveUp = vi.fn()
  let clock = 0
  const supervisor = new LuneriHost({
    launch: () => {
      const host = new FakeHost(overrides.shutdown ?? 'exit')
      hosts.push(host)
      return host
    },
    createChannel: () => {
      channel++
      return { port1: `host-end-${channel}`, port2: `page-end-${channel}` }
    },
    killTree,
    onGaveUp,
    now: () => clock,
    platform: 'win32',
    ...overrides,
  })
  return {
    supervisor,
    hosts,
    killTree,
    onGaveUp,
    advanceClock: (ms: number) => {
      clock += ms
    },
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('LuneriHost connect', () => {
  it('starts the host on the first page and hands each end of one channel to each side', () => {
    const { supervisor, hosts } = setup()
    const page = new FakePage(1)
    supervisor.connect(page)
    expect(hosts).toHaveLength(1)
    expect(hosts[0]!.messages).toEqual([{ message: { type: 'connect' }, transfer: ['host-end-1'] }])
    expect(page.received).toEqual([['page-end-1']])
  })

  it('keeps one host for every page and every reload', () => {
    const { supervisor, hosts } = setup()
    const page = new FakePage(1)
    supervisor.start()
    supervisor.connect(page)
    supervisor.connect(page)
    supervisor.connect(new FakePage(2))
    expect(hosts).toHaveLength(1)
    expect(hosts[0]!.messages).toHaveLength(3)
  })

  it('gives a destroyed page nothing', () => {
    const { supervisor, hosts } = setup()
    const page = new FakePage(1)
    page.destroyed = true
    supervisor.connect(page)
    expect(hosts).toHaveLength(0)
  })
})

describe('LuneriHost restart', () => {
  it('starts a crashed host again and gives every live page a fresh port', () => {
    const { supervisor, hosts } = setup()
    const first = new FakePage(1)
    const second = new FakePage(2)
    const gone = new FakePage(3)
    supervisor.connect(first)
    supervisor.connect(second)
    supervisor.connect(gone)
    gone.destroy()
    hosts[0]!.exit(1)
    expect(supervisor.running).toBe(false)
    vi.advanceTimersByTime(249)
    expect(hosts).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(hosts).toHaveLength(2)
    expect(first.received).toHaveLength(2)
    expect(second.received).toHaveLength(2)
    expect(gone.received).toHaveLength(1)
    expect(hosts[1]!.messages).toHaveLength(2)
  })

  it('backs off, then gives up until a page asks again', () => {
    const { supervisor, hosts, onGaveUp, advanceClock } = setup({ maxRestarts: 2 })
    const page = new FakePage(1)
    supervisor.connect(page)
    hosts[0]!.exit(1)
    vi.advanceTimersByTime(250)
    hosts[1]!.exit(1)
    vi.advanceTimersByTime(999)
    expect(hosts).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(hosts).toHaveLength(3)
    hosts[2]!.exit(1)
    vi.advanceTimersByTime(60_000)
    expect(hosts).toHaveLength(3)
    expect(onGaveUp).toHaveBeenCalledOnce()
    advanceClock(1)
    supervisor.connect(page)
    expect(hosts).toHaveLength(4)
  })

  it('forgets crashes older than the window', () => {
    const { supervisor, hosts, onGaveUp, advanceClock } = setup({ maxRestarts: 1 })
    supervisor.connect(new FakePage(1))
    hosts[0]!.exit(1)
    vi.advanceTimersByTime(250)
    advanceClock(61_000)
    hosts[1]!.exit(1)
    vi.advanceTimersByTime(250)
    expect(hosts).toHaveLength(3)
    expect(onGaveUp).not.toHaveBeenCalled()
  })
})

describe('LuneriHost that gave up', () => {
  async function gaveUp() {
    const made = setup()
    const page = new FakePage(1)
    made.supervisor.connect(page)
    for (let exits = 0; exits <= 5; exits += 1) {
      made.hosts.at(-1)!.exit(1)
      await vi.advanceTimersByTimeAsync(3_000)
    }
    expect(made.hosts).toHaveLength(6)
    return { ...made, page, ports: page.received.length }
  }

  it('starts again for every page once the person asks for it', async () => {
    const { supervisor, hosts, page, ports } = await gaveUp()
    supervisor.restart()
    supervisor.restart()
    expect(hosts).toHaveLength(7)
    expect(page.received).toHaveLength(ports + 1)
    expect(page.received.at(-1)).toHaveLength(1)
    // It has its restarts back.
    hosts.at(-1)!.exit(1)
    await vi.advanceTimersByTimeAsync(250)
    expect(hosts).toHaveLength(8)
  })

  it('tells every page when it stays stopped, and starts for one that asks again', async () => {
    const { supervisor, hosts, page, ports } = await gaveUp()
    supervisor.leaveStopped()
    expect(page.received).toHaveLength(ports + 1)
    expect(page.received.at(-1)).toEqual([])
    supervisor.connect(page)
    expect(hosts).toHaveLength(7)
    supervisor.leaveStopped()
    expect(page.received).toHaveLength(ports + 2)
  })
})

describe('LuneriHost terminals', () => {
  it('ends the terminals of a folder and waits until they are gone', async () => {
    const { supervisor, hosts } = setup()
    supervisor.start()
    const ended = vi.fn()
    const waiting = supervisor.endTerminals('/trees/a').then(ended)
    expect(hosts[0]!.messages.at(-1)!.message).toEqual({
      type: 'endTerminals',
      folder: '/trees/a',
      seq: 1,
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(ended).not.toHaveBeenCalled()
    hosts[0]!.answer({ type: 'answer', seq: 1, value: true })
    await waiting
  })

  it('says how many terminals run a program, and none when the host does not know', async () => {
    const { supervisor, hosts } = setup()
    expect(await supervisor.busyTerminals()).toBe(0)
    supervisor.start()
    const two = supervisor.busyTerminals()
    expect(hosts[0]!.messages.at(-1)!.message).toEqual({ type: 'busyTerminals', seq: 1 })
    hosts[0]!.answer({ type: 'answer', seq: 1, value: 2 })
    expect(await two).toBe(2)
    const silent = supervisor.busyTerminals()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await silent).toBe(0)
  })

  it('does not wait for a host that is gone or says nothing', async () => {
    const { supervisor, hosts } = setup()
    await supervisor.endTerminals('/trees/a')
    supervisor.start()
    const crashed = supervisor.endTerminals('/trees/a')
    hosts[0]!.exit(1)
    await crashed
    await vi.advanceTimersByTimeAsync(250)
    const silent = supervisor.endTerminals('/trees/a')
    await vi.advanceTimersByTimeAsync(7_000)
    await silent
  })
})

describe('LuneriHost stop', () => {
  it('asks the host to shut down and leaves a host that ended by itself alone', async () => {
    const { supervisor, hosts, killTree } = setup()
    supervisor.connect(new FakePage(1))
    await supervisor.stop()
    expect(hosts[0]!.messages.at(-1)).toEqual({
      message: { type: 'shutdown' },
      transfer: undefined,
    })
    expect(hosts[0]!.killed).toBe(false)
    expect(killTree).not.toHaveBeenCalled()
  })

  it('ends a host that does not exit in time with its whole tree on Windows', async () => {
    const { supervisor, hosts, killTree } = setup({ shutdown: 'hang' })
    supervisor.start()
    const stopped = supervisor.stop()
    await vi.advanceTimersByTimeAsync(2_000)
    await stopped
    expect(killTree).toHaveBeenCalledExactlyOnceWith(hosts[0]!.pid)
  })

  it('kills a hanging host directly elsewhere', async () => {
    const { supervisor, hosts, killTree } = setup({ shutdown: 'hang', platform: 'darwin' })
    supervisor.start()
    const stopped = supervisor.stop()
    await vi.advanceTimersByTimeAsync(2_000)
    await stopped
    expect(hosts[0]!.killed).toBe(true)
    expect(killTree).not.toHaveBeenCalled()
  })

  it('never restarts or reconnects once stopping', async () => {
    const { supervisor, hosts } = setup()
    const page = new FakePage(1)
    supervisor.connect(page)
    hosts[0]!.exit(1)
    await supervisor.stop()
    vi.advanceTimersByTime(10_000)
    supervisor.connect(page)
    supervisor.start()
    expect(hosts).toHaveLength(1)
    expect(supervisor.stop()).toBe(supervisor.stop())
  })
})
