import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Exercise how createWindow shows the main window without importing main.ts and starting Electron.
const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
const fallbackStart = main.indexOf('  // If the page never reports ready')
const readyStart = main.indexOf('  // Avoid the white flash before React paints.')
const start = fallbackStart >= 0 ? fallbackStart : readyStart
const end = main.indexOf('\n  // If the user closes the last real window', start)
if (readyStart < 0 || end < 0) throw new Error('The main window show region was not found.')
const delay = Number(
  /const MAIN_WINDOW_READY_FALLBACK_MS = ([\d_]+)/.exec(main)?.[1]?.replaceAll('_', '') ?? NaN,
)

function fixture(
  options: { offscreen?: boolean; env?: Record<string, string>; setup?: boolean } = {},
) {
  let visible = false
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible),
    showInactive: vi.fn(() => {
      visible = true
    }),
    hide: () => {
      visible = false
    },
  })
  const context = {
    window,
    appIsQuitting: false,
    offscreen: options.offscreen ?? false,
    startupWindowReady: false,
    startupSettledMetricsDelayMs: undefined,
    MAIN_WINDOW_READY_FALLBACK_MS: delay,
    process: { env: options.env ?? {}, platform: 'win32' },
    console: { warn: vi.fn() },
    setTimeout,
    clearTimeout,
    logStartupMilestone: vi.fn(),
    finishStartupBenchmarkIfReady: vi.fn(),
    showServerFailureNotice: vi.fn(),
    setupFlow: { holdsMain: () => options.setup ?? false },
    showMainWindow: vi.fn(() => {
      visible = true
    }),
  }
  vm.runInNewContext(main.slice(start, end), context)
  return { window, context }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('main window first show', () => {
  it('waits a fixed, generous time for the first paint', () => {
    expect(delay).toBeGreaterThanOrEqual(5_000)
    expect(delay).toBeLessThanOrEqual(15_000)
  })

  it('shows the window once, unfocused, when ready-to-show never fires', () => {
    const { window, context } = fixture()
    vi.advanceTimersByTime(4_999)
    expect(window.showInactive).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    expect(window.showInactive).toHaveBeenCalledOnce()
    expect(context.showMainWindow).not.toHaveBeenCalled()
    expect(context.console.warn).toHaveBeenCalledOnce()
  })

  it('does not show it again or take focus when ready-to-show comes late', () => {
    const { window, context } = fixture()
    vi.advanceTimersByTime(60_000)
    window.emit('ready-to-show')
    expect(window.showInactive).toHaveBeenCalledOnce()
    expect(context.showMainWindow).not.toHaveBeenCalled()
    expect(context.startupWindowReady).toBe(true)
    expect(context.showServerFailureNotice).toHaveBeenCalledOnce()
  })

  it('leaves a window the user hid after the fallback hidden', () => {
    const { window, context } = fixture()
    vi.advanceTimersByTime(60_000)
    window.hide()
    window.emit('ready-to-show')
    expect(window.isVisible()).toBe(false)
    expect(context.showMainWindow).not.toHaveBeenCalled()
  })

  it('keeps the normal start: ready-to-show shows it once, the timer does nothing', () => {
    const { window, context } = fixture()
    vi.advanceTimersByTime(800)
    window.emit('ready-to-show')
    expect(context.showMainWindow).toHaveBeenCalledOnce()
    expect(window.showInactive).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    expect(context.showMainWindow).toHaveBeenCalledOnce()
    expect(window.showInactive).not.toHaveBeenCalled()
    expect(context.console.warn).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the normal off-screen start: one unfocused show', () => {
    const { window, context } = fixture({ offscreen: true })
    window.emit('ready-to-show')
    vi.advanceTimersByTime(60_000)
    expect(window.showInactive).toHaveBeenCalledOnce()
    expect(context.showMainWindow).not.toHaveBeenCalled()
  })

  it('does not bring the window up while the app quits', () => {
    const { window, context } = fixture()
    context.appIsQuitting = true
    vi.advanceTimersByTime(60_000)
    expect(window.showInactive).not.toHaveBeenCalled()
    expect(context.showMainWindow).not.toHaveBeenCalled()
  })

  it('does nothing for a window that is already visible or gone', () => {
    const shown = fixture()
    shown.context.showMainWindow()
    vi.advanceTimersByTime(60_000)
    expect(shown.window.showInactive).not.toHaveBeenCalled()

    const closed = fixture()
    closed.window.emit('closed')
    vi.advanceTimersByTime(60_000)
    expect(closed.window.showInactive).not.toHaveBeenCalled()

    const destroyed = fixture()
    destroyed.window.isDestroyed.mockReturnValue(true)
    vi.advanceTimersByTime(60_000)
    expect(destroyed.window.showInactive).not.toHaveBeenCalled()
  })

  it('stays hidden behind the first start’s own window, however long that is up', () => {
    const { window } = fixture({ setup: true })
    vi.advanceTimersByTime(60_000)
    expect(window.showInactive).not.toHaveBeenCalled()
  })

  it('leaves the start-up benchmark alone', () => {
    const { window, context } = fixture({ env: { HARNESS_STARTUP_EXIT_AFTER_READY: '1' } })
    vi.advanceTimersByTime(60_000)
    expect(window.showInactive).not.toHaveBeenCalled()
    window.emit('ready-to-show')
    expect(context.finishStartupBenchmarkIfReady).toHaveBeenCalledOnce()
    expect(window.showInactive).not.toHaveBeenCalled()
  })
})
