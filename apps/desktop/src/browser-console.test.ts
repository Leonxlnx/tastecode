import { describe, expect, it, vi } from 'vitest'
import {
  boundConsoleMessages,
  CONSOLE_END_AFTER_MS,
  CONSOLE_PER_SECOND,
  CONSOLE_SLOW_AT,
  CONSOLE_SLOW_RATE,
  droppedConsoleNote,
  endFloodingPage,
  releaseSlowedPages,
  slowDownPage,
} from './browser-console.js'
import { configureEmbeddedBrowser } from './embedded-browser.js'

/** A page as main sees it: an emitter whose listeners stand in for Electron's forwarding. */
function fakePage() {
  const heard: { level: unknown; message: unknown; line: unknown }[] = []
  let destroyed: (() => void) | undefined
  const page = {
    emit(name: string | symbol, ...args: unknown[]): boolean {
      if (name !== 'console-message') return false
      const event = args[0] as { level: unknown; message: unknown; lineNumber: unknown }
      heard.push({ level: event.level, message: event.message, line: event.lineNumber })
      return true
    },
    once: vi.fn((_name: 'destroyed', listener: () => void) => {
      destroyed = listener
    }),
  }
  return { page, heard, destroy: () => destroyed?.() }
}

function clock() {
  let now = 0
  const pending: { at: number; fn: () => void }[] = []
  return {
    timers: {
      now: () => now,
      later: (fn: () => void, ms: number) => {
        const entry = { at: now + ms, fn }
        pending.push(entry)
        return () => {
          const i = pending.indexOf(entry)
          if (i >= 0) pending.splice(i, 1)
        }
      },
    },
    advance(ms: number) {
      now += ms
      for (const entry of pending.filter((p) => p.at <= now)) {
        pending.splice(pending.indexOf(entry), 1)
        entry.fn()
      }
    },
    pending,
  }
}

/** A page with a debugger, as slowDownPage sees it; `on` holds its once-listeners by event. */
function slowable() {
  const on = new Map<string, () => void>()
  const tool = {
    attached: false,
    isAttached: () => tool.attached,
    attach: vi.fn(() => {
      tool.attached = true
    }),
    detach: vi.fn(() => {
      tool.attached = false
    }),
    sendCommand: vi.fn(async () => ({})),
  }
  const page = {
    debugger: tool,
    once: vi.fn((name: string, listener: () => void) => void on.set(name, listener)),
  }
  return { page, tool, on }
}

const log = (page: { emit: (...a: any[]) => boolean }, n: number) => {
  for (let i = 0; i < n; i++)
    page.emit(
      'console-message',
      { level: 'info', message: `line ${i}`, lineNumber: 7 },
      1,
      `line ${i}`,
      7,
      'src',
    )
}

describe('Browser console bound', () => {
  it('hands on every message of a page that logs normally', () => {
    const { page, heard } = fakePage()
    const c = clock()
    boundConsoleMessages(page, { timers: c.timers })
    log(page, 20)
    c.advance(1500)
    expect(heard).toHaveLength(20)
    expect(c.pending).toHaveLength(0)
  })

  it('hands on at most the bound in a second, then one warning with the count', () => {
    const { page, heard } = fakePage()
    const c = clock()
    boundConsoleMessages(page, { timers: c.timers })
    log(page, 20_000)
    expect(heard).toHaveLength(CONSOLE_PER_SECOND)
    c.advance(1000)
    expect(heard).toHaveLength(CONSOLE_PER_SECOND + 1)
    const note = heard.at(-1)!
    expect(note).toEqual({
      level: 'warning',
      message: droppedConsoleNote(20_000 - CONSOLE_PER_SECOND),
      line: 7,
    })
    // the next second passes messages again
    log(page, 3)
    expect(heard).toHaveLength(CONSOLE_PER_SECOND + 4)
    expect(heard.at(-1)!.message).toBe('line 2')
  })

  it('keeps other events untouched and stops its timer when the page is gone', () => {
    const { page, destroy } = fakePage()
    const emitted: string[] = []
    const inner = page.emit
    page.emit = (name: string | symbol, ...args: unknown[]) => {
      emitted.push(String(name))
      return inner(name, ...args)
    }
    const c = clock()
    boundConsoleMessages(page, { timers: c.timers })
    log(page, CONSOLE_PER_SECOND + 5)
    page.emit('did-finish-load')
    expect(emitted.filter((n) => n === 'did-finish-load')).toHaveLength(1)
    expect(c.pending).toHaveLength(1)
    destroy()
    expect(c.pending).toHaveLength(0)
  })

  it('slows a page down once it drops ten thousand lines in a second, not before', () => {
    const { page } = fakePage()
    const c = clock()
    const slowDown = vi.fn()
    boundConsoleMessages(page, { timers: c.timers, slowDown })
    log(page, CONSOLE_PER_SECOND + CONSOLE_SLOW_AT - 1)
    expect(slowDown).not.toHaveBeenCalled()
    log(page, 5)
    expect(slowDown).toHaveBeenCalledOnce()
    // a page logging a few hundred lines a second is never slowed
    const quiet = fakePage()
    const slowQuiet = vi.fn()
    boundConsoleMessages(quiet.page, { timers: c.timers, slowDown: slowQuiet })
    for (let s = 0; s < 5; s++) {
      log(quiet.page, 400)
      c.advance(1000)
    }
    expect(slowQuiet).not.toHaveBeenCalled()
  })

  it('slows through the DevTools protocol and lets the next page run at full speed', async () => {
    const { page, tool, on } = slowable()
    slowDownPage(page)
    slowDownPage(page)
    expect(tool.attach).toHaveBeenCalledOnce()
    expect(tool.sendCommand).toHaveBeenCalledExactlyOnceWith('Emulation.setCPUThrottlingRate', {
      rate: CONSOLE_SLOW_RATE,
    })
    on.get('did-navigate')!()
    await vi.waitFor(() => expect(tool.detach).toHaveBeenCalledOnce())
    expect(tool.sendCommand).toHaveBeenLastCalledWith('Emulation.setCPUThrottlingRate', { rate: 1 })
    // Gone later, it has nothing more to let go of.
    on.get('render-process-gone')!()
    expect(tool.detach).toHaveBeenCalledOnce()
  })

  it('lets go of the debugger at once when the page’s process is gone, and slows it again once loaded', () => {
    const { page, tool, on } = slowable()
    slowDownPage(page)
    on.get('render-process-gone')!()
    expect(tool.detach).toHaveBeenCalledOnce()
    expect(tool.attached).toBe(false)
    // Nothing is asked of a page that is gone.
    expect(tool.sendCommand).toHaveBeenCalledOnce()
    on.get('did-navigate')!()
    expect(tool.detach).toHaveBeenCalledOnce()
    // The page loaded again and flooding again is slowed again.
    slowDownPage(page)
    expect(tool.attach).toHaveBeenCalledTimes(2)
  })

  it('lets go of every debugger it still holds before the app quits, and of no one else’s', () => {
    const mine = slowable()
    const other = slowable()
    other.tool.attached = true
    slowDownPage(mine.page)
    slowDownPage(other.page)
    expect(other.tool.attach).not.toHaveBeenCalled()
    releaseSlowedPages()
    expect(mine.tool.detach).toHaveBeenCalledOnce()
    expect(other.tool.detach).not.toHaveBeenCalled()
    releaseSlowedPages()
    expect(mine.tool.detach).toHaveBeenCalledOnce()
  })

  it('leaves a page alone that cannot be slowed', () => {
    const page = {
      debugger: {
        isAttached: () => false,
        attach: () => {
          throw new Error('Another debugger is already attached')
        },
        detach: vi.fn(),
        sendCommand: vi.fn(async () => ({})),
      },
      once: vi.fn(),
    }
    expect(() => slowDownPage(page)).not.toThrow()
    expect(page.debugger.sendCommand).not.toHaveBeenCalled()
  })

  it('ends a page that still floods after the slow-down, once', () => {
    const { page } = fakePage()
    const c = clock()
    const slowDown = vi.fn()
    const endPage = vi.fn()
    boundConsoleMessages(page, { timers: c.timers, slowDown, endPage })
    // a loop that never yields: the slow-down cannot take effect, ~50,000 a second keep coming
    for (let s = 0; s < 5; s++) {
      log(page, 50_000)
      c.advance(1000)
    }
    expect(slowDown).toHaveBeenCalled()
    expect(endPage).toHaveBeenCalledOnce()
    // what the ended renderer had already sent is dropped without another end
    log(page, 50_000)
    c.advance(1000)
    expect(endPage).toHaveBeenCalledOnce()
  })

  it('waits the named time after the slow-down before it ends a page', () => {
    const { page } = fakePage()
    const c = clock()
    const endPage = vi.fn()
    boundConsoleMessages(page, { timers: c.timers, slowDown: vi.fn(), endPage })
    log(page, 50_000)
    for (let ms = 250; ms < CONSOLE_END_AFTER_MS; ms += 250) {
      c.advance(250)
      log(page, 12_000)
    }
    expect(endPage).not.toHaveBeenCalled()
    c.advance(1000)
    log(page, CONSOLE_PER_SECOND + CONSOLE_SLOW_AT)
    expect(endPage).toHaveBeenCalledOnce()
  })

  it('never ends a page that only logs a lot or that the slow-down calms', () => {
    const c = clock()
    const run = (script: (page: ReturnType<typeof fakePage>['page']) => void) => {
      const { page } = fakePage()
      const endPage = vi.fn()
      boundConsoleMessages(page, { timers: c.timers, slowDown: vi.fn(), endPage })
      script(page)
      return endPage
    }
    // 400 lines a second for 30 s
    const steady = run((page) => {
      for (let s = 0; s < 30; s++) {
        log(page, 400)
        c.advance(1000)
      }
    })
    // one burst of 5,000
    const burst = run((page) => {
      log(page, 5000)
      c.advance(5000)
    })
    // the timer flood: ~25,000 before the slow-down takes effect, then at most ~2,600 a second
    const timer = run((page) => {
      log(page, 25_000)
      c.advance(1000)
      for (let s = 0; s < 30; s++) {
        log(page, 2600)
        c.advance(1000)
      }
    })
    expect(steady).not.toHaveBeenCalled()
    expect(burst).not.toHaveBeenCalled()
    expect(timer).not.toHaveBeenCalled()
  })

  it('gives a new document, also a reload of an ended page, a clean slate', () => {
    const { page } = fakePage()
    const c = clock()
    const endPage = vi.fn()
    boundConsoleMessages(page, { timers: c.timers, slowDown: vi.fn(), endPage })
    for (let s = 0; s < 4; s++) {
      log(page, 50_000)
      c.advance(1000)
    }
    expect(endPage).toHaveBeenCalledOnce()
    page.emit('did-navigate')
    // the reloaded page floods again: it is slowed first and ended only after the named time
    log(page, 50_000)
    c.advance(1000)
    expect(endPage).toHaveBeenCalledOnce()
    for (let s = 0; s < 3; s++) {
      log(page, 50_000)
      c.advance(1000)
    }
    expect(endPage).toHaveBeenCalledTimes(2)
  })

  it('drops everything once the page is gone and never ends it', () => {
    const { page, heard, destroy } = fakePage()
    const c = clock()
    const endPage = vi.fn()
    boundConsoleMessages(page, { timers: c.timers, slowDown: vi.fn(), endPage })
    log(page, 50_000)
    destroy()
    for (let s = 0; s < 4; s++) {
      c.advance(1000)
      log(page, 50_000)
    }
    expect(endPage).not.toHaveBeenCalled()
    expect(heard).toHaveLength(CONSOLE_PER_SECOND)
  })

  it('ends the renderer of a live page once and leaves a gone or crashed page alone', () => {
    const page = (state: { destroyed?: boolean; crashed?: boolean }) => ({
      isDestroyed: () => state.destroyed ?? false,
      isCrashed: () => state.crashed ?? false,
      forcefullyCrashRenderer: vi.fn(() => {
        state.crashed = true
      }),
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const live = page({})
    endFloodingPage(live)
    endFloodingPage(live)
    expect(live.forcefullyCrashRenderer).toHaveBeenCalledOnce()
    const gone = page({ destroyed: true })
    endFloodingPage(gone)
    expect(gone.forcefullyCrashRenderer).not.toHaveBeenCalled()
    const crashed = page({ crashed: true })
    endFloodingPage(crashed)
    expect(crashed.forcefullyCrashRenderer).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('is put on every tab that attaches', () => {
    const listeners = new Map<string, (...args: any[]) => void>()
    configureEmbeddedBrowser({
      on: vi.fn((name: string, listener: (...args: any[]) => void) =>
        listeners.set(name, listener),
      ),
    } as never)
    const { page, heard } = fakePage()
    const guest = Object.assign(page, {
      getUserAgent: () => '',
      setUserAgent: vi.fn(),
      on: vi.fn(),
      loadURL: vi.fn(async () => undefined),
      setWindowOpenHandler: vi.fn(),
      session: {
        webRequest: { onBeforeRequest: vi.fn() },
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        on: vi.fn(),
      },
    })
    listeners.get('did-attach-webview')!({}, guest)
    log(guest, CONSOLE_PER_SECOND * 4)
    expect(heard).toHaveLength(CONSOLE_PER_SECOND)
  })
})
