import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseRunningAgents } from './app-updater.js'
import {
  createKeepAwake,
  KEEP_AWAKE_MAX_UNCHANGED_MS,
  KEEP_AWAKE_RELEASE_GRACE_MS,
} from './keep-awake.js'

function fakeBlocker() {
  let next = 1
  const started = new Set<number>()
  return {
    started,
    start: vi.fn((_type: 'prevent-app-suspension' | 'prevent-display-sleep') => {
      const id = next++
      started.add(id)
      return id
    }),
    stop: vi.fn((id: number) => started.delete(id)),
    isStarted: vi.fn((id: number) => started.has(id)),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('keep awake', () => {
  it('takes one app-suspension block for any number of running chats', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(0)
    expect(blocker.start).not.toHaveBeenCalled()
    keepAwake.update(1)
    keepAwake.update(2)
    expect(blocker.start).toHaveBeenCalledOnce()
    expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension')
    expect(blocker.started.size).toBe(1)
  })

  it('releases the block only after the grace once no chat runs', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS - 1)
    expect(blocker.stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(1)
    expect(blocker.started.size).toBe(0)
  })

  it('keeps the same block when a chat starts again inside the grace', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS - 1_000)
    keepAwake.update(1)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS)
    expect(blocker.stop).not.toHaveBeenCalled()
    expect(blocker.start).toHaveBeenCalledOnce()

    // The grace starts over from the next time nothing runs.
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS - 1)
    expect(blocker.stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(blocker.stop).toHaveBeenCalledOnce()
  })

  it('does not extend the grace when an idle count repeats', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS / 2)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS / 2)
    expect(blocker.stop).toHaveBeenCalledOnce()
  })

  it('stops counting a page that is gone unless a new page reports running chats', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(2)
    keepAwake.pageGone()
    // A reloaded page reports the chats the server still runs.
    vi.advanceTimersByTime(5_000)
    keepAwake.update(2)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS)
    expect(blocker.stop).not.toHaveBeenCalled()

    keepAwake.pageGone()
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS)
    expect(blocker.stop).toHaveBeenCalledOnce()
    expect(blocker.start).toHaveBeenCalledOnce()
  })

  it('holds the block through one long turn while the page keeps repeating its count', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    // The page repeats an unchanged count every five minutes while an agent works.
    for (let minute = 5; minute <= 5 * 60; minute += 5) {
      vi.advanceTimersByTime(5 * 60_000)
      keepAwake.update(1)
    }
    expect(blocker.start).toHaveBeenCalledOnce()
    expect(blocker.stop).not.toHaveBeenCalled()
    expect(blocker.started.size).toBe(1)
  })

  it('releases the block of a page that stopped reporting for two hours and takes it again on its next report', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    vi.advanceTimersByTime(KEEP_AWAKE_MAX_UNCHANGED_MS - 60_000)
    // Any status change starts the two hours over.
    keepAwake.update(2)
    vi.advanceTimersByTime(KEEP_AWAKE_MAX_UNCHANGED_MS - 1)
    expect(blocker.stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(1)
    expect(blocker.started.size).toBe(0)

    keepAwake.update(1)
    expect(blocker.start).toHaveBeenCalledTimes(2)
    expect(blocker.started.size).toBe(1)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS)
    expect(blocker.started.size).toBe(0)
    // Nothing left that could stop or start a block later.
    vi.advanceTimersByTime(KEEP_AWAKE_MAX_UNCHANGED_MS * 2)
    expect(blocker.stop).toHaveBeenCalledTimes(2)
    expect(blocker.start).toHaveBeenCalledTimes(2)
  })

  it('releases at once on quit, also inside the grace, and ignores later reports', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    keepAwake.update(0)
    keepAwake.dispose()
    expect(blocker.stop).toHaveBeenCalledOnce()
    keepAwake.update(3)
    vi.advanceTimersByTime(KEEP_AWAKE_MAX_UNCHANGED_MS)
    expect(blocker.start).toHaveBeenCalledOnce()
    expect(blocker.stop).toHaveBeenCalledOnce()
  })

  it('does not stop a block the system no longer holds', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    blocker.started.clear()
    keepAwake.dispose()
    expect(blocker.stop).not.toHaveBeenCalled()
    createKeepAwake(blocker).dispose()
    expect(blocker.isStarted).toHaveBeenCalledOnce()
  })
})

// Exercise the registered handlers without importing main.ts and starting Electron.
const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')

function slice(from: string, to: string): string {
  const start = main.indexOf(from)
  const end = main.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`${from} was not found in main.ts.`)
  return main.slice(start, end)
}

describe('keep awake in the desktop shell', () => {
  it('follows the working count only from the main window page, apart from the update count', () => {
    type Handler = (event: { sender: unknown }, value: unknown) => void
    const handlers = new Map<string, Handler>()
    const page = {}
    const context = {
      ipcMain: { on: (channel: string, listener: Handler) => handlers.set(channel, listener) },
      isOwnRenderer: () => true,
      mainWindow: { webContents: page },
      parseRunningAgents,
      runningAgents: 0,
      keepAwake: { update: vi.fn() },
    }
    const handlerSource = slice(
      "ipcMain.on('harness:runningAgents'",
      "\nipcMain.handle('harness:setTheme'",
    )
    // Drop the handlers' type annotations so the slice runs as JavaScript.
    vm.runInNewContext(handlerSource.replaceAll('value: unknown', 'value'), context)
    const working = handlers.get('harness:workingAgents')!
    working({ sender: page }, 2)
    working({ sender: page }, 'many')
    working({ sender: {} }, 5)
    expect(context.keepAwake.update.mock.calls).toEqual([[2]])
    expect(context.runningAgents).toBe(0)

    // Chats waiting on the user count for the update, not for the sleep block.
    handlers.get('harness:runningAgents')!({ sender: page }, 3)
    expect(context.runningAgents).toBe(3)
    expect(context.keepAwake.update).toHaveBeenCalledOnce()
  })

  it('releases the block when the app quits', () => {
    const listeners = new Map<string, () => void>()
    const stop = () => {}
    const context = {
      app: { on: (name: string, listener: () => void) => listeners.set(name, listener) },
      chatNotifier: { dispose: stop },
      installingUpdate: false,
      appUpdater: undefined,
      updateProgressWindow: undefined,
      macOSHaptics: { stop },
      keepAwake: { dispose: vi.fn() },
      serverSupervisor: undefined,
      luneriHost: undefined,
      tray: undefined,
    }
    vm.runInNewContext(slice("  app.on('will-quit'", '\n  void app.whenReady()'), context)
    listeners.get('will-quit')!()
    expect(context.keepAwake.dispose).toHaveBeenCalledOnce()
  })
})
