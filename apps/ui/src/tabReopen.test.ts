// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  CLOSED_KEPT,
  closeTab,
  loadPages,
  openTab,
  pageOn,
  rememberClosed,
  reopenTab,
  withPanel,
  type ClosedTab,
  type Pages,
} from './PageTabs'

beforeEach(() => localStorage.clear())

const close = (pages: Pages, closed: ClosedTab[], at: number) => {
  const id = pages.tabs[at]!.id
  return { pages: closeTab(pages, id), closed: rememberClosed(closed, pages, id) }
}

describe('reopening a closed tab', () => {
  it('brings back a Browser tab at its place, on its address, with its panel, and up', () => {
    let pages = openTab(loadPages(), 'chat:a', true)
    pages = openTab(pages, 'browser', true, { url: 'http://127.0.0.1:4941/a', session: 'user' })
    pages = withPanel(pages, pages.on, { open: true, tabs: ['files'], pane: 'files' })
    pages = openTab(pages, 'terminal', true)
    let closed: ClosedTab[] = []
    ;({ pages, closed } = close(pages, closed, 2))
    expect(pages.tabs.map((tab) => tab.page)).toEqual(['new-chat', 'chat:a', 'terminal'])
    const back = reopenTab(pages, closed)!
    expect(back.pages.tabs.map((tab) => tab.page)).toEqual([
      'new-chat',
      'chat:a',
      'browser',
      'terminal',
    ])
    expect(pageOn(back.pages)).toBe('browser')
    const tab = back.pages.tabs[2]!
    expect(tab.state).toEqual({ url: 'http://127.0.0.1:4941/a', session: 'user' })
    expect(tab.panel?.tabs).toEqual(['files'])
    expect(back.pages.tabs.filter((one) => one.id === tab.id)).toHaveLength(1)
    expect(back.closed).toEqual([])
  })

  it('reopens the last closed first, and at the end when its place is gone', () => {
    let pages = openTab(
      openTab(openTab(loadPages(), 'chat:a', true), 'chat:b', true),
      'chat:c',
      true,
    )
    let closed: ClosedTab[] = []
    ;({ pages, closed } = close(pages, closed, 3))
    ;({ pages, closed } = close(pages, closed, 2))
    ;({ pages, closed } = close(pages, closed, 1))
    let back = reopenTab(pages, closed)!
    expect(pageOn(back.pages)).toBe('chat:a')
    back = reopenTab(back.pages, back.closed)!
    expect(pageOn(back.pages)).toBe('chat:b')
    back = reopenTab(back.pages, back.closed)!
    expect(back.pages.tabs.map((tab) => tab.page)).toEqual([
      'new-chat',
      'chat:a',
      'chat:b',
      'chat:c',
    ])
    expect(reopenTab(back.pages, back.closed)).toBeNull()
  })

  it('keeps nothing for New chat or Settings, and only the last few', () => {
    let pages = openTab(openTab(loadPages(), 'settings', true), 'new-chat', true)
    expect(rememberClosed([], pages, pages.tabs[1]!.id)).toEqual([])
    expect(rememberClosed([], pages, pages.tabs[2]!.id)).toEqual([])
    let closed: ClosedTab[] = []
    for (let i = 0; i < CLOSED_KEPT + 5; i++) {
      pages = openTab(pages, `chat:c${i}`, true)
      closed = rememberClosed(closed, pages, pages.on)
    }
    expect(closed).toHaveLength(CLOSED_KEPT)
    expect(closed.at(-1)!.page).toBe(`chat:c${CLOSED_KEPT + 4}`)
  })
})
