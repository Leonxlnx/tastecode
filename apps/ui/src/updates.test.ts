import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from './shell'
import {
  ASK_SERVER_MS,
  chatCount,
  createUpdates,
  goOnLabel,
  INSTALL_SETTLE_MS,
  offered,
  plainUpdateError,
  runningLabel,
  waitingLabel,
  type UpdateGate,
} from './updates'

const READY: UpdateState = { status: 'ready', currentVersion: '0.1.1', version: '0.2.0' }

function setup(
  options: {
    state?: UpdateState
    server?: number | undefined | (() => Promise<number | undefined>)
    gate?: boolean
    /** Chats that an update ends go on after it. */
    goOn?: boolean
    installs?: boolean
  } = {},
) {
  const pushes = new Set<(state: UpdateState) => void>()
  const bridge = {
    getUpdateState: vi.fn(async () => options.state ?? READY),
    checkForUpdates: vi.fn(async (): Promise<UpdateState> => ({
      status: 'current',
      currentVersion: '0.1.1',
    })),
    installUpdate: vi.fn(async () => options.installs ?? true),
    onUpdateState: vi.fn((listener: (state: UpdateState) => void) => {
      pushes.add(listener)
      return () => void pushes.delete(listener)
    }),
  }
  const server = options.server
  const gate: UpdateGate = {
    runningChats: vi.fn(async () => {
      const count = typeof server === 'function' ? await server() : (server ?? 0)
      return {
        ...(count === undefined ? {} : { count }),
        ...(options.goOn ? { goOn: true } : {}),
      }
    }),
    stopRunningChats: vi.fn(async () => {}),
  }
  const updates = createUpdates({ bridge, gate: options.gate === false ? null : gate })
  const seen: string[] = []
  // Each step the install takes (the updater's own changes tell the same step again).
  updates.subscribe(() => {
    const phase = updates.install().phase
    if (seen.at(-1) !== phase) seen.push(phase)
  })
  return {
    bridge,
    gate,
    updates,
    seen,
    push: (state: UpdateState) => {
      for (const listener of pushes) listener(state)
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the updater’s state', () => {
  it('reads the shell’s state once it’s followed, then takes what the shell pushes', async () => {
    const { updates, push, bridge } = setup()
    expect(updates.update()).toBeUndefined()
    await vi.runAllTimersAsync()
    expect(updates.update()).toEqual(READY)
    push({ status: 'downloading', currentVersion: '0.1.1', version: '0.3.0', progress: 40 })
    expect(updates.update()?.progress).toBe(40)
    updates.subscribe(() => {})
    expect(bridge.getUpdateState).toHaveBeenCalledTimes(1)
  })

  it('lets a push that comes before the first read win', async () => {
    const { updates, push } = setup({ state: { status: 'idle', currentVersion: '0.1.1' } })
    push({ status: 'checking', currentVersion: '0.1.1' })
    await vi.runAllTimersAsync()
    expect(updates.update()?.status).toBe('checking')
  })

  it('is unsupported without a shell', () => {
    const updates = createUpdates({ bridge: null, gate: null })
    updates.subscribe(() => {})
    expect(updates.update()?.status).toBe('unsupported')
  })

  it('checks when asked, and shows a failure the person asked for', async () => {
    const { updates, bridge } = setup()
    expect((await updates.check())?.status).toBe('current')
    bridge.checkForUpdates.mockRejectedValueOnce(new Error('offline'))
    expect(await updates.check()).toMatchObject({ status: 'error', error: 'offline' })
  })

  it('offers an update only while there’s news', () => {
    expect(offered(undefined)).toBe(false)
    for (const status of ['downloading', 'preparing', 'ready', 'error'] as const)
      expect(offered({ status, currentVersion: '1' })).toBe(true)
    for (const status of ['unsupported', 'idle', 'checking', 'current'] as const)
      expect(offered({ status, currentVersion: '1' })).toBe(false)
  })

  it('says how many chats in plain words', () => {
    expect(chatCount(1)).toBe('1 chat')
    expect(runningLabel(2)).toBe('2 chats still running')
    expect(waitingLabel(1)).toBe('Installs when 1 chat finishes')
    expect(waitingLabel(3)).toBe('Installs when 3 chats finish')
    expect(goOnLabel(1, 1)).toBe('It goes on after the update')
    expect(goOnLabel(3, 3)).toBe('They go on after the update')
    expect(goOnLabel(3, 2)).toBe('2 go on after the update, 1 waits for you')
    expect(goOnLabel(3, 1)).toBe('1 goes on after the update, 2 wait for you')
    expect(goOnLabel(1, 0)).toBe('It waits for you after the update')
  })
})

describe('installing', () => {
  it('installs at once when no chat runs and the server agrees', async () => {
    const { updates, bridge, seen } = setup()
    await updates.requestInstall()
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['checking', 'installing'])
  })

  it('asks while the sidebar shows chats running', async () => {
    const { updates, bridge } = setup()
    updates.reportRunningChats(2)
    await updates.requestInstall()
    expect(updates.install()).toEqual({ phase: 'confirming', running: 2 })
    expect(bridge.installUpdate).not.toHaveBeenCalled()
  })

  it('asks when the server runs a chat the sidebar doesn’t show yet', async () => {
    const { updates, bridge } = setup({ server: 1 })
    await updates.requestInstall()
    expect(updates.install()).toEqual({ phase: 'confirming', running: 1 })
    expect(bridge.installUpdate).not.toHaveBeenCalled()
  })

  it('installs without asking the server when there is none to ask', async () => {
    const { updates, bridge } = setup({ gate: false })
    await updates.requestInstall()
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('follows the count while it asks, and goes back to idle when the chats end', async () => {
    const { updates, bridge } = setup()
    updates.reportRunningChats(2)
    await updates.requestInstall()
    updates.reportRunningChats(1)
    expect(updates.install()).toEqual({ phase: 'confirming', running: 1 })
    updates.reportRunningChats(0)
    expect(updates.install()).toEqual({ phase: 'idle' })
    // Nothing installs without a press.
    expect(bridge.installUpdate).not.toHaveBeenCalled()
  })

  it('waits for the chats, then installs once the server agrees none runs', async () => {
    let server = 0
    const { updates, bridge } = setup({ server: async () => server })
    updates.reportRunningChats(1)
    await updates.requestInstall()
    updates.installWhenChatsFinish()
    expect(updates.install()).toEqual({ phase: 'waiting', running: 1 })
    updates.reportRunningChats(2)
    expect(updates.install()).toEqual({ phase: 'waiting', running: 2 })
    // The last one ends, but a queued prompt starts the next turn on the server.
    server = 1
    updates.reportRunningChats(0)
    await vi.advanceTimersByTimeAsync(INSTALL_SETTLE_MS)
    expect(bridge.installUpdate).not.toHaveBeenCalled()
    expect(updates.install()).toEqual({ phase: 'waiting', running: 1 })
    server = 0
    await vi.advanceTimersByTimeAsync(INSTALL_SETTLE_MS * 2)
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('stops waiting when a chat starts again before the settle', async () => {
    const { updates, bridge } = setup()
    updates.reportRunningChats(1)
    await updates.requestInstall()
    updates.installWhenChatsFinish()
    updates.reportRunningChats(0)
    updates.reportRunningChats(1)
    await vi.advanceTimersByTimeAsync(INSTALL_SETTLE_MS * 4)
    expect(bridge.installUpdate).not.toHaveBeenCalled()
  })

  it('stops the running chats and installs on the second answer', async () => {
    const { updates, bridge, gate, seen } = setup()
    updates.reportRunningChats(2)
    await updates.requestInstall()
    await updates.updateNow()
    expect(gate.stopRunningChats).toHaveBeenCalledTimes(1)
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['checking', 'confirming', 'stopping', 'installing'])
  })

  it('stops no chat for an update when chats go on after it', async () => {
    const { updates, bridge, gate, seen } = setup({ goOn: true })
    updates.reportRunningChats(3, 1)
    await updates.requestInstall()
    expect(updates.install()).toEqual({ phase: 'confirming', running: 3, goOn: 2 })
    updates.reportRunningChats(3, 0)
    expect(updates.install()).toEqual({ phase: 'confirming', running: 3, goOn: 3 })
    await updates.updateNow()
    expect(gate.stopRunningChats).not.toHaveBeenCalled()
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['checking', 'confirming', 'checking', 'installing'])
  })

  it('stops none either on Install now while it waits for them', async () => {
    const { updates, bridge, gate } = setup({ goOn: true, server: 2 })
    await updates.requestInstall()
    updates.installWhenChatsFinish()
    expect(updates.install()).toEqual({ phase: 'waiting', running: 2, goOn: 2 })
    await updates.updateNow()
    expect(gate.stopRunningChats).not.toHaveBeenCalled()
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('asks again when the chats it said go on no longer do', async () => {
    const options = { goOn: true, server: 2 }
    const { updates, bridge, gate } = setup(options)
    updates.reportRunningChats(2)
    await updates.requestInstall()
    updates.installWhenChatsFinish()
    // "Continue after a restart" was switched off while it waited.
    options.goOn = false
    await updates.updateNow()
    expect(bridge.installUpdate).not.toHaveBeenCalled()
    expect(updates.install()).toEqual({ phase: 'waiting', running: 2 })
    await updates.updateNow()
    expect(gate.stopRunningChats).toHaveBeenCalledTimes(1)
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('goes on waiting for the chats when Install now would stop them', async () => {
    let running = 1
    const options = { goOn: true, server: async () => running }
    const { updates, bridge } = setup(options)
    updates.reportRunningChats(1)
    await updates.requestInstall()
    updates.installWhenChatsFinish()
    options.goOn = false
    await updates.updateNow()
    expect(bridge.installUpdate).not.toHaveBeenCalled()
    running = 0
    updates.reportRunningChats(0)
    await vi.advanceTimersByTimeAsync(INSTALL_SETTLE_MS)
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('asks as before when the server does not say in time what becomes of the chats', async () => {
    const { updates } = setup({ server: () => new Promise(() => {}) })
    updates.reportRunningChats(1)
    const asked = updates.requestInstall()
    await vi.advanceTimersByTimeAsync(ASK_SERVER_MS)
    await asked
    expect(updates.install()).toEqual({ phase: 'confirming', running: 1 })
  })

  it('can install now while waiting', async () => {
    const { updates, bridge } = setup()
    updates.reportRunningChats(1)
    await updates.requestInstall()
    updates.installWhenChatsFinish()
    await updates.updateNow()
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('installs even when stopping the chats fails', async () => {
    const { updates, bridge, gate } = setup()
    vi.mocked(gate.stopRunningChats).mockRejectedValueOnce(new Error('gone'))
    updates.reportRunningChats(1)
    await updates.requestInstall()
    await updates.updateNow()
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('says so when the install didn’t start, and forgets it on Install later', async () => {
    const { updates } = setup({ installs: false })
    await updates.requestInstall()
    expect(updates.install()).toEqual({ phase: 'idle', failed: true })
    updates.cancelInstall()
    expect(updates.install()).toEqual({ phase: 'idle' })
  })

  it('offers it again when an install that had started fails after all', async () => {
    const { updates, push, bridge } = setup()
    await vi.runAllTimersAsync()
    await updates.requestInstall()
    expect(updates.install()).toEqual({ phase: 'installing' })
    // macOS answers only after the install was accepted.
    push({ status: 'error', currentVersion: '0.1.1', error: 'The update could not be read.' })
    expect(updates.install()).toEqual({ phase: 'idle', failed: true })
    // Retry fetches it again: the failure is over, and Update works as before.
    push({ status: 'downloading', currentVersion: '0.1.1', version: '0.2.0' })
    expect(updates.install()).toEqual({ phase: 'idle' })
    push(READY)
    await updates.requestInstall()
    expect(bridge.installUpdate).toHaveBeenCalledTimes(2)
  })

  it('stops waiting for chats when the update is gone', async () => {
    const { updates, push, bridge } = setup()
    await vi.runAllTimersAsync()
    updates.reportRunningChats(1)
    await updates.requestInstall()
    updates.installWhenChatsFinish()
    push({ status: 'error', currentVersion: '0.1.1', error: 'The downloaded update is gone.' })
    updates.reportRunningChats(0)
    await vi.runAllTimersAsync()
    expect(updates.install()).toEqual({ phase: 'idle', failed: true })
    expect(bridge.installUpdate).not.toHaveBeenCalled()
  })

  it('puts the install off: no waiting, nothing installs', async () => {
    const { updates, bridge } = setup()
    updates.reportRunningChats(1)
    await updates.requestInstall()
    updates.installWhenChatsFinish()
    updates.cancelInstall()
    updates.reportRunningChats(0)
    await vi.advanceTimersByTimeAsync(INSTALL_SETTLE_MS * 4)
    expect(updates.install()).toEqual({ phase: 'idle' })
    expect(bridge.installUpdate).not.toHaveBeenCalled()
  })

  it('ignores a second press while one is under way', async () => {
    let answer: (count: number) => void = () => {}
    const { updates, bridge } = setup({
      server: () => new Promise<number>((resolve) => (answer = resolve)),
    })
    const first = updates.requestInstall()
    await updates.requestInstall()
    answer(0)
    await first
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('stays put when Install later came while the server answered', async () => {
    let answer: (count: number) => void = () => {}
    const { updates, bridge } = setup({
      server: () => new Promise<number>((resolve) => (answer = resolve)),
    })
    const pressed = updates.requestInstall()
    updates.cancelInstall()
    answer(0)
    await pressed
    expect(bridge.installUpdate).not.toHaveBeenCalled()
    expect(updates.install()).toEqual({ phase: 'idle' })
  })
})

describe('why an update failed', () => {
  it.each([
    ['ENOSPC: no space left on device, write', /disk space/],
    ["EBUSY: resource busy or locked, open 'C:\\\\x\\\\update.exe'", /virus scanner/],
    [
      'Cannot update while running on a read-only volume. The application is on a read-only volume.',
      /Applications folder/,
    ],
    ['The newest release is missing TasteCode-0.6.3-mac-arm64.dmg.', /no download for this/],
    ['The downloaded update does not match the GitHub file hash or size.', /arrived damaged/],
    ['GitHub answered the update check with HTTP 502.', /GitHub has trouble/],
    ['fetch failed', /Check your connection/],
    ['read ECONNRESET', /Check your connection/],
    ['Command failed: hdiutil attach -readonly x.dmg', /couldn’t be read/],
    ['[\n  { "code": "invalid_type" }\n]', /couldn’t be read/],
  ])('says %s in words to act on', (error, words) => {
    const said = plainUpdateError(error)
    expect(said).toMatch(words)
    expect(said).not.toMatch(/E[A-Z]{4,}|HTTP|\.dmg|\.exe/)
  })

  it('keeps a sentence that already says it', () => {
    const limited =
      'GitHub is limiting update checks from this network. Syntax will try again in about 9 minutes.'
    expect(plainUpdateError(limited)).toBe(limited)
  })
})
