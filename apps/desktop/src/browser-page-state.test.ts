import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  forwardBrowserPageState,
  isBrowserPageStateMessage,
  restartBrowserPage,
  RESTART_WAIT_MS,
  tellBrowserPageFlooded,
} from './browser-page-state.js'

describe('forwardBrowserPageState', () => {
  const setup = (destroyed = false) => {
    const guest = Object.assign(new EventEmitter(), { id: 12 })
    const embedder = { isDestroyed: () => destroyed, send: vi.fn() }
    forwardBrowserPageState(guest, embedder)
    return { guest, embedder }
  }

  it('tells the window when its page stops answering and when it answers again', () => {
    const { guest, embedder } = setup()
    guest.emit('unresponsive')
    guest.emit('responsive')
    expect(embedder.send.mock.calls).toEqual([
      ['harness:browserPageState', { guestId: 12, state: 'unresponsive' }],
      ['harness:browserPageState', { guestId: 12, state: 'responsive' }],
    ])
  })

  it('sends nothing to a window that is gone', () => {
    const { guest, embedder } = setup(true)
    guest.emit('unresponsive')
    expect(embedder.send).not.toHaveBeenCalled()
  })

  it('passes on only what Chromium says: a page event named flooded is not main’s word', () => {
    const { guest, embedder } = setup()
    guest.emit('flooded')
    expect(embedder.send).not.toHaveBeenCalled()
  })
})

describe('tellBrowserPageFlooded', () => {
  it('tells the window that its page flooded its console, unless the window is gone', () => {
    const embedder = { isDestroyed: () => false, send: vi.fn() }
    tellBrowserPageFlooded({ id: 4 }, embedder)
    expect(embedder.send.mock.calls).toEqual([
      ['harness:browserPageState', { guestId: 4, state: 'flooded' }],
    ])
    const gone = { isDestroyed: () => true, send: vi.fn() }
    tellBrowserPageFlooded({ id: 4 }, gone)
    expect(gone.send).not.toHaveBeenCalled()
  })
})

describe('isBrowserPageStateMessage', () => {
  it('accepts exactly a guest id and a known state', () => {
    expect(isBrowserPageStateMessage({ guestId: 3, state: 'unresponsive' })).toBe(true)
    expect(isBrowserPageStateMessage({ guestId: 3, state: 'responsive' })).toBe(true)
    expect(isBrowserPageStateMessage({ guestId: 3, state: 'flooded' })).toBe(true)
    expect(isBrowserPageStateMessage({ guestId: 3, state: 'crashed' })).toBe(false)
    expect(isBrowserPageStateMessage({ guestId: 0, state: 'responsive' })).toBe(false)
    expect(isBrowserPageStateMessage({ guestId: 1.5, state: 'responsive' })).toBe(false)
    expect(isBrowserPageStateMessage({ guestId: 3, state: 'responsive', url: 'x' })).toBe(false)
    expect(isBrowserPageStateMessage(null)).toBe(false)
    expect(isBrowserPageStateMessage(['responsive'])).toBe(false)
  })
})

describe('restartBrowserPage', () => {
  const window = { name: 'app window' }
  const page = (over: Partial<Record<string, unknown>> = {}) => {
    const events = new EventEmitter()
    return Object.assign(events, {
      getType: () => 'webview',
      hostWebContents: window,
      isDestroyed: () => false,
      isCrashed: () => false,
      forcefullyCrashRenderer: vi.fn(),
      reload: vi.fn(),
      ...over,
    })
  }
  const never = () => undefined

  it('ends a page that does not answer, then loads it again once its process is gone', () => {
    const busy = page()
    expect(restartBrowserPage(busy, window, never)).toBe(true)
    expect(busy.forcefullyCrashRenderer).toHaveBeenCalledTimes(1)
    // A reload asked before the process has gone would start in it and go with it.
    expect(busy.reload).not.toHaveBeenCalled()
    busy.emit('render-process-gone')
    expect(busy.reload).toHaveBeenCalledTimes(1)
    busy.emit('render-process-gone')
    expect(busy.reload).toHaveBeenCalledTimes(1)
  })

  it('loads it again after a few seconds when the end of its process is never said', () => {
    const busy = page()
    let later: (() => void) | undefined
    restartBrowserPage(busy, window, (fn, ms) => {
      expect(ms).toBe(RESTART_WAIT_MS)
      later = fn
    })
    expect(busy.reload).not.toHaveBeenCalled()
    later!()
    expect(busy.reload).toHaveBeenCalledTimes(1)
    busy.emit('render-process-gone')
    expect(busy.reload).toHaveBeenCalledTimes(1)
  })

  it('loads nothing into a page that was destroyed meanwhile', () => {
    let gone = false
    const busy = page({ isDestroyed: () => gone })
    restartBrowserPage(busy, window, never)
    gone = true
    busy.emit('render-process-gone')
    expect(busy.reload).not.toHaveBeenCalled()
  })

  it('only loads a crashed page again', () => {
    const crashed = page({ isCrashed: () => true })
    expect(restartBrowserPage(crashed, window, never)).toBe(true)
    expect(crashed.forcefullyCrashRenderer).not.toHaveBeenCalled()
    expect(crashed.reload).toHaveBeenCalledTimes(1)
  })

  it('leaves alone a page another window shows, a window that is no page, and a page that is gone', () => {
    for (const other of [
      page({ hostWebContents: { name: 'another window' } }),
      page({ getType: () => 'window' }),
      page({ isDestroyed: () => true }),
    ]) {
      expect(restartBrowserPage(other, window)).toBe(false)
      expect(other.forcefullyCrashRenderer).not.toHaveBeenCalled()
      expect(other.reload).not.toHaveBeenCalled()
    }
    expect(restartBrowserPage(undefined, window)).toBe(false)
  })
})
