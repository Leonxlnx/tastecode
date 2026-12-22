// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  closeTab,
  goTo,
  leaveChat,
  leftChatOut,
  loadPages,
  moveTab,
  openTab,
  pageOn,
  savePages,
  turnTo,
  withoutChats,
  withPanel,
  type Pages,
} from './PageTabs'

const KEY = 'yolren.tabs'

const saved = () => JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown
const pagesOf = (pages: Pages) => pages.tabs.map((tab) => tab.page)
const restart = (pages: Pages) => {
  savePages(pages)
  return loadPages()
}

beforeEach(() => localStorage.clear())

describe('the top tabs', () => {
  it('start with one New chat tab', () => {
    const pages = loadPages()
    expect(pagesOf(pages)).toEqual(['new-chat'])
    expect(pageOn(pages)).toBe('new-chat')
  })

  it('open a tab after the one that is up, or last, and bring it up', () => {
    let pages = loadPages()
    pages = openTab(pages, 'chat:a')
    pages = openTab(pages, 'settings', true)
    pages = { ...pages, on: pages.tabs[0]!.id }
    pages = openTab(pages, 'pull-requests')
    expect(pagesOf(pages)).toEqual(['new-chat', 'pull-requests', 'chat:a', 'settings'])
    expect(pageOn(pages)).toBe('pull-requests')
  })

  it('go to the tab that has a page, or turn the one up to it', () => {
    let pages = openTab(loadPages(), 'chat:a')
    pages = goTo(pages, 'new-chat')
    expect(pageOn(pages)).toBe('new-chat')
    expect(pages.tabs).toHaveLength(2)
    pages = goTo(pages, 'chat:b')
    expect(pagesOf(pages)).toEqual(['chat:b', 'chat:a'])
    expect(goTo(pages, 'chat:b')).toBe(pages)
  })

  it('turn one tab to another page and keep its id', () => {
    const pages = openTab(loadPages(), 'new-chat')
    const id = pages.on
    const turned = turnTo(pages, id, 'chat:x')
    expect(turned.tabs.find((tab) => tab.id === id)?.page).toBe('chat:x')
    expect(turnTo(turned, id, 'chat:x')).toBe(turned)
  })

  it('close a tab: the next one comes up, or the one before at the end', () => {
    let pages = loadPages()
    pages = openTab(pages, 'chat:a', true)
    pages = openTab(pages, 'chat:b', true)
    const [first, second, third] = pages.tabs.map((tab) => tab.id)
    pages = { ...pages, on: second! }
    pages = closeTab(pages, second!)
    expect(pages.on).toBe(third)
    pages = closeTab(pages, third!)
    expect(pages.on).toBe(first)
    expect(closeTab(pages, 'nope')).toBe(pages)
  })

  it('closing the last tab leaves a fresh New chat tab', () => {
    const pages = openTab(loadPages(), 'chat:a')
    const one = closeTab(pages, pages.tabs[0]!.id)
    const none = closeTab(one, one.tabs[0]!.id)
    expect(pagesOf(none)).toEqual(['new-chat'])
    expect(none.on).toBe(none.tabs[0]!.id)
  })

  it('move a tab to another place', () => {
    let pages = openTab(openTab(loadPages(), 'chat:a', true), 'chat:b', true)
    pages = moveTab(pages, pages.tabs[2]!.id, 0)
    expect(pagesOf(pages)).toEqual(['chat:b', 'new-chat', 'chat:a'])
  })

  it('let a chat that is gone take its tab, or turn the tab up to New chat', () => {
    let pages = openTab(openTab(loadPages(), 'chat:a', true), 'chat:b', true)
    pages = { ...pages, on: pages.tabs[2]!.id }
    const left = withoutChats(pages, (id) => id === 'a' || id === 'b')
    expect(pagesOf(left)).toEqual(['new-chat', 'new-chat'])
    expect(pageOn(left)).toBe('new-chat')
  })

  it('keep each tab’s right panel', () => {
    const pages = openTab(loadPages(), 'chat:a')
    const next = withPanel(pages, pages.on, { open: true, tabs: ['browser'], pane: 'browser' })
    expect(next.tabs.find((tab) => tab.id === pages.on)?.panel).toEqual({
      open: true,
      tabs: ['browser'],
      pane: 'browser',
      wide: false,
    })
  })
})

describe('the top tabs after repeated crashes', () => {
  const shell = window as unknown as { harness?: { crashedRepeatedly: boolean } }
  afterEach(() => {
    delete shell.harness
  })

  it('put New chat in front instead of the chat that was up, and keep its tab', () => {
    localStorage.setItem(KEY, JSON.stringify({ tabs: [{ page: 'chat:a' }], on: 0 }))
    shell.harness = { crashedRepeatedly: true }
    const pages = loadPages()
    expect(pageOn(pages)).toBe('new-chat')
    expect(pagesOf(pages)).toEqual(['chat:a', 'new-chat'])
    expect(leftChatOut()).toBe(true)
  })

  it('come back as they were when another page was up, or after a single crash', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ tabs: [{ page: 'chat:a' }, { page: 'settings' }], on: 1 }),
    )
    shell.harness = { crashedRepeatedly: true }
    expect(pageOn(loadPages())).toBe('settings')
    expect(leftChatOut()).toBe(false)

    localStorage.setItem(KEY, JSON.stringify({ tabs: [{ page: 'chat:a' }], on: 0 }))
    delete shell.harness
    expect(pageOn(loadPages())).toBe('chat:a')
    expect(leftChatOut()).toBe(false)
  })

  it('do the same with the window up, and only when a chat is in front', () => {
    const pages = openTab(openTab(loadPages(), 'settings', true), 'chat:a', true)
    const left = leaveChat(pages)
    expect(pageOn(left)).toBe('new-chat')
    expect(pagesOf(left)).toEqual(pagesOf(pages))
    // Left once, it changes nothing more; nor with any other page up.
    expect(leaveChat(left)).toBe(left)
    const other = goTo(pages, 'settings')
    expect(leaveChat(other)).toBe(other)
  })
})

describe('the top tabs over a restart', () => {
  it('come back in their order, with the one up and its panel', () => {
    let pages = openTab(loadPages(), 'chat:a', true)
    pages = openTab(pages, 'pull-requests', true)
    pages = withPanel(pages, pages.tabs[1]!.id, {
      open: true,
      tabs: ['terminal'],
      pane: 'terminal',
    })
    pages = { ...pages, on: pages.tabs[1]!.id }
    const back = restart(pages)
    expect(pagesOf(back)).toEqual(['new-chat', 'chat:a', 'pull-requests'])
    expect(pageOn(back)).toBe('chat:a')
    expect(back.tabs[1]!.panel).toEqual({
      open: true,
      tabs: ['terminal'],
      pane: 'terminal',
      wide: false,
    })
  })

  it('are saved as pages and panels only, never their ids', () => {
    savePages(openTab(loadPages(), 'settings'))
    expect(saved()).toEqual({
      tabs: [{ page: 'new-chat' }, { page: 'settings' }],
      on: 1,
    })
  })

  it('drop what they cannot read, and keep the rest', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        tabs: ['chat:a', { page: 'nowhere' }, 42, null, { page: 'chat:b c' }, { page: 'settings' }],
        on: 5,
      }),
    )
    const pages = loadPages()
    expect(pagesOf(pages)).toEqual(['chat:a', 'settings'])
    expect(pageOn(pages)).toBe('settings')
  })

  it('start fresh from nothing readable', () => {
    localStorage.setItem(KEY, '{not json')
    expect(pagesOf(loadPages())).toEqual(['new-chat'])
    localStorage.setItem(KEY, JSON.stringify({ tabs: [{ page: 'nowhere' }], on: 0 }))
    expect(pagesOf(loadPages())).toEqual(['new-chat'])
  })
})
