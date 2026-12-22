import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { settledPage } from './agent-browser-access.js'

/**
 * A guest page in the order Chromium reports a link's click: the click's script returns, the
 * main-frame navigation starts a little later, the new page commits later still. Until it
 * commits, getURL() still names the page being left.
 */
class Page extends EventEmitter {
  url = 'https://example.com/a'
  loading = false
  getURL = () => this.url
  getTitle = () => this.url
  isLoading = () => this.loading
  /** A navigation that starts after `startMs` and commits after `commitMs`. */
  navigate(to: string, startMs: number, commitMs: number, inPlace = false, mainFrame = true) {
    setTimeout(() => {
      this.loading = true
      this.emit('did-start-navigation', {}, to, inPlace, mainFrame)
    }, startMs)
    setTimeout(() => {
      if (!inPlace && mainFrame) this.url = to
      this.emit('did-navigate', {}, to)
      this.loading = false
      this.emit('did-stop-loading')
    }, commitMs)
  }
}

// SAFETY: the fake page has the five members the wait uses, with Electron's event names.
const settled = (page: Page, startMs: number, maxMs: number) =>
  settledPage(page as unknown as Parameters<typeof settledPage>[0], startMs, maxMs)

describe("a click's page", () => {
  it('waits for a navigation the click started and reads the new address', async () => {
    const page = new Page()
    page.navigate('https://other.example/landing', 30, 120)
    expect(page.getURL()).toBe('https://example.com/a')
    expect(await settled(page, 400, 2_000)).toMatchObject({
      url: 'https://other.example/landing',
    })
  })

  it('waits when the navigation had already started by the time it is read', async () => {
    const page = new Page()
    page.loading = true
    setTimeout(() => {
      page.url = 'https://other.example/'
      page.emit('did-navigate', {}, page.url)
    }, 60)
    expect(await settled(page, 400, 2_000)).toMatchObject({ url: 'https://other.example/' })
  })

  it('reads the same page when the click starts no navigation', async () => {
    const page = new Page()
    const before = Date.now()
    expect(await settled(page, 50, 2_000)).toMatchObject({ url: 'https://example.com/a' })
    expect(Date.now() - before).toBeGreaterThanOrEqual(45)
  })

  it('does not wait for a frame inside the page or a jump within it', async () => {
    const page = new Page()
    page.navigate('https://ads.example/frame', 10, 5_000, false, false)
    page.navigate('https://example.com/a#part', 10, 5_000, true, true)
    expect(await settled(page, 50, 2_000)).toMatchObject({ url: 'https://example.com/a' })
  })

  it('gives no address when the new page has not committed in time', async () => {
    const page = new Page()
    page.navigate('https://slow.example/', 10, 5_000)
    expect(await settled(page, 400, 100)).toMatchObject({ url: '' })
  })
})
