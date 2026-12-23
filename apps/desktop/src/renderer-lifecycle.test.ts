import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  askToReload,
  configureRendererLifecycle,
  HEALTHY_PAGE_MS,
  reviveCrashedPage,
} from './renderer-lifecycle.js'

function fixture() {
  const contents = Object.assign(new EventEmitter(), {
    reload: vi.fn(),
    isDestroyed: vi.fn(() => false),
  })
  const options = {
    cancelCaptures: vi.fn(),
    onPageReplaced: vi.fn(),
    isQuitting: vi.fn(() => false),
    onRepeatedCrash: vi.fn(),
    now: vi.fn(() => 0),
  }
  configureRendererLifecycle(contents as unknown as WebContents, options)
  return { contents, ...options }
}

describe('renderer lifecycle', () => {
  it('recovers by itself again when the page ran well since its last crash', () => {
    const test = fixture()
    test.contents.emit('render-process-gone')
    test.now.mockReturnValue(HEALTHY_PAGE_MS)
    test.contents.emit('render-process-gone')
    expect(test.contents.reload).toHaveBeenCalledTimes(2)
    expect(test.onRepeatedCrash).not.toHaveBeenCalled()
    // Straight after that one it asks again.
    test.now.mockReturnValue(HEALTHY_PAGE_MS + 1_000)
    test.contents.emit('render-process-gone')
    expect(test.contents.reload).toHaveBeenCalledTimes(2)
    expect(test.onRepeatedCrash).toHaveBeenCalledOnce()
  })

  it('loads a crashed page again when its window is shown, and leaves a running one alone', () => {
    const contents = { isCrashed: vi.fn(() => true), reload: vi.fn() }
    reviveCrashedPage(contents)
    expect(contents.reload).toHaveBeenCalledOnce()
    contents.isCrashed.mockReturnValue(false)
    reviveCrashedPage(contents)
    expect(contents.reload).toHaveBeenCalledOnce()
  })

  it('recovers a crashed renderer once without restarting the server or looping', () => {
    const test = fixture()
    test.contents.emit('render-process-gone')
    expect(test.contents.reload).toHaveBeenCalledOnce()
    test.contents.emit('render-process-gone')
    expect(test.contents.reload).toHaveBeenCalledOnce()
    expect(test.onRepeatedCrash).toHaveBeenCalledOnce()
    expect(test.cancelCaptures).toHaveBeenCalledTimes(2)
  })

  it('cancels captures on a committed page load and destruction but not hash or iframe navigation', () => {
    const test = fixture()
    test.contents.emit('did-navigate-in-page', {}, 'file:///app/index.html#settings', true)
    test.contents.emit('did-frame-navigate', {}, 'https://example.com/', 200, 'OK', false)
    expect(test.cancelCaptures).not.toHaveBeenCalled()
    test.contents.emit('did-navigate', {}, 'file:///app/index.html', 200, 'OK')
    expect(test.cancelCaptures).toHaveBeenCalledOnce()
    expect(test.onPageReplaced).toHaveBeenCalledOnce()
    test.contents.emit('destroyed')
    expect(test.cancelCaptures).toHaveBeenCalledTimes(2)
  })

  it('keeps the page state when a started navigation is blocked before it commits', () => {
    const test = fixture()
    // Electron emits did-start-navigation before will-navigate can cancel a
    // same-window link, so the old page is still loaded and listening.
    test.contents.emit('did-start-navigation', {
      url: 'file:///C:/api/users',
      isMainFrame: true,
      isSameDocument: false,
    })
    expect(test.cancelCaptures).not.toHaveBeenCalled()
    expect(test.onPageReplaced).not.toHaveBeenCalled()
  })

  it('never revives a renderer during quit', () => {
    const test = fixture()
    test.isQuitting.mockReturnValue(true)
    test.contents.emit('render-process-gone')
    expect(test.contents.reload).not.toHaveBeenCalled()
    expect(test.cancelCaptures).toHaveBeenCalledOnce()
  })
})

describe('the dialog of a window whose page stopped again', () => {
  function asking(...answers: Array<'reload' | 'log' | 'later'>) {
    const said: string[] = []
    return {
      said,
      ask: vi.fn(async () => {
        const answer = answers.shift() ?? 'later'
        said.push(answer)
        return answer
      }),
      reload: vi.fn(),
      openLog: vi.fn(async () => {}),
      isBlank: vi.fn(() => true),
    }
  }

  it('comes back after the log was opened, so that Reload is still offered', async () => {
    const window = asking('log', 'log', 'reload')
    await askToReload(window)
    expect(window.said).toEqual(['log', 'log', 'reload'])
    expect(window.openLog).toHaveBeenCalledTimes(2)
    expect(window.reload).toHaveBeenCalledOnce()
  })

  it('also when the log could not be opened', async () => {
    const window = asking('log', 'reload')
    window.openLog.mockRejectedValue(new Error('EACCES'))
    await askToReload(window)
    expect(window.reload).toHaveBeenCalledOnce()
  })

  it('not when the page was loaded meanwhile, or the answer was Not now', async () => {
    const window = asking('log', 'reload')
    window.isBlank.mockReturnValue(false)
    await askToReload(window)
    expect(window.ask).toHaveBeenCalledOnce()
    expect(window.reload).not.toHaveBeenCalled()

    const later = asking('later', 'reload')
    await askToReload(later)
    expect(later.ask).toHaveBeenCalledOnce()
    expect(later.reload).not.toHaveBeenCalled()
  })
})
