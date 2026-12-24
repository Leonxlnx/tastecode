import { describe, expect, it, vi } from 'vitest'
import { isBrowserPageNoticeMessage, tellBrowserPage } from './browser-page-notice.js'

describe('tellBrowserPage', () => {
  const host = (destroyed = false) => ({ isDestroyed: () => destroyed, send: vi.fn() })

  it('tells the window that shows the page, and only while it is there', () => {
    const shown = host()
    tellBrowserPage({ id: 4, hostWebContents: shown }, 'refused', 'http://old.example/')
    expect(shown.send).toHaveBeenCalledExactlyOnceWith('harness:browserPageNotice', {
      guestId: 4,
      notice: 'refused',
      url: 'http://old.example/',
    })
    const gone = host(true)
    tellBrowserPage({ id: 4, hostWebContents: gone }, 'refused', 'http://old.example/')
    expect(gone.send).not.toHaveBeenCalled()
    // A pop-up window's page has no window that shows it as a tab.
    expect(() => tellBrowserPage({ id: 4 }, 'refused', 'http://old.example/')).not.toThrow()
  })

  it('leaves out an address the window would not take', () => {
    const shown = host()
    tellBrowserPage(
      { id: 4, hostWebContents: shown },
      'refused',
      `http://x.test/${'a'.repeat(9_000)}`,
    )
    const [, message] = shown.send.mock.calls[0]!
    expect(message).toEqual({ guestId: 4, notice: 'refused', url: '' })
    expect(isBrowserPageNoticeMessage(message)).toBe(true)
  })
})

describe('isBrowserPageNoticeMessage', () => {
  it('takes only what main sends', () => {
    const message = { guestId: 3, notice: 'refused', url: 'http://x.test/' }
    expect(isBrowserPageNoticeMessage(message)).toBe(true)
    expect(isBrowserPageNoticeMessage({ ...message, notice: 'other' })).toBe(false)
    expect(isBrowserPageNoticeMessage({ ...message, guestId: 0 })).toBe(false)
    expect(isBrowserPageNoticeMessage({ ...message, url: 1 })).toBe(false)
    expect(isBrowserPageNoticeMessage({ ...message, url: 'x'.repeat(9_000) })).toBe(false)
    expect(isBrowserPageNoticeMessage({ ...message, more: 1 })).toBe(false)
    expect(isBrowserPageNoticeMessage(null)).toBe(false)
  })
})
