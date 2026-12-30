// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  closeTab,
  goTo,
  inView,
  leaveChat,
  leftChatOut,
  loadPages,
  moveTab,
  openTab,
  pageOn,
  reopenTab,
  savePages,
  SHUT,
  turnTo,
  withoutChats,
  withPanel,
  type Pages,
} from './PageTabs'
import { keepDraft } from './features/drafts/kept'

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
    pages = openTab(pages, 'profile', true)
    pages = { ...pages, on: pages.tabs[0]!.id }
    pages = openTab(pages, 'pull-requests')
    expect(pagesOf(pages)).toEqual(['new-chat', 'pull-requests', 'chat:a', 'profile'])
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

describe('a closed tab', () => {
  const none = () => false
  const deleted = (id: string) => id === 'gone'

  it('comes back in its place and in front, with its panel and what its page kept', () => {
    let pages = openTab(openTab(loadPages(), 'chat:a', true), 'chat:b', true)
    const middle = pages.tabs[1]!.id
    pages = withPanel(pages, middle, { open: true, tabs: ['files'], pane: 'files' })
    pages = openTab(pages, 'browser', true, { url: 'https://example.com' })
    pages = closeTab(closeTab(pages, pages.on), middle)
    expect(pagesOf(pages)).toEqual(['new-chat', 'chat:b'])

    pages = reopenTab(pages, none)
    expect(pagesOf(pages)).toEqual(['new-chat', 'chat:a', 'chat:b'])
    expect(pageOn(pages)).toBe('chat:a')
    expect(pages.tabs[1]!.panel?.tabs).toEqual(['files'])
    // A tab opened or moved in between forgets none of them.
    pages = moveTab(openTab(pages, 'profile'), pages.tabs[0]!.id, 1)
    pages = reopenTab(pages, none)
    expect(pageOn(pages)).toBe('browser')
    expect(pages.tabs.find((tab) => tab.id === pages.on)!.state).toEqual({
      url: 'https://example.com',
    })
    expect(new Set(pages.tabs.map((tab) => tab.id)).size).toBe(pages.tabs.length)
    expect(reopenTab(pages, none)).toBe(pages)
  })

  it('is passed over where there is nothing to bring back', () => {
    let pages = openTab(loadPages(), 'chat:gone', true)
    pages = closeTab(pages, pages.on)
    pages = openTab(pages, 'new-chat')
    pages = closeTab(pages, pages.on)
    pages = openTab(pages, 'chat:a')
    pages = openTab(closeTab(pages, pages.on), 'chat:a')
    // Open again, nothing typed in it, and deleted meanwhile.
    expect(reopenTab(pages, deleted)).toBe(pages)
    expect(pageOn(reopenTab(pages, none))).toBe('chat:gone')
  })

  it('of New chat brings back what was typed in it, once', () => {
    let pages = openTab(loadPages(), 'new-chat')
    const { draft } = pages.tabs.find((tab) => tab.id === pages.on)!
    keepDraft(draft!, 'fix the login')
    pages = closeTab(pages, pages.on)
    const back = reopenTab(pages, none)
    expect(back.tabs.find((tab) => tab.id === back.on)?.draft).toBe(draft)
    expect(back.left).not.toContain(draft)
    // The next New chat tab took it already.
    const next = openTab(pages, 'new-chat')
    expect(next.tabs.find((tab) => tab.id === next.on)?.draft).toBe(draft)
    expect(reopenTab(next, none)).toBe(next)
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
    expect(leftChatOut()).toBe('a')
  })

  it('come back as they were when another page was up, or after a single crash', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ tabs: [{ page: 'chat:a' }, { page: 'profile' }], on: 1 }),
    )
    shell.harness = { crashedRepeatedly: true }
    expect(pageOn(loadPages())).toBe('profile')
    expect(leftChatOut()).toBeNull()

    localStorage.setItem(KEY, JSON.stringify({ tabs: [{ page: 'chat:a' }], on: 0 }))
    delete shell.harness
    expect(pageOn(loadPages())).toBe('chat:a')
    expect(leftChatOut()).toBeNull()
  })

  it('do the same with the window up, and only when a chat is in front', () => {
    const pages = openTab(openTab(loadPages(), 'profile', true), 'chat:a', true)
    const left = leaveChat(pages)
    expect(pageOn(left)).toBe('new-chat')
    expect(pagesOf(left)).toEqual(pagesOf(pages))
    // Left once, it changes nothing more; nor with any other page up.
    expect(leaveChat(left)).toBe(left)
    const other = goTo(pages, 'profile')
    expect(leaveChat(other)).toBe(other)
  })
})

describe('a page that is asked for', () => {
  it('takes its place back from a right panel that covered it, and changes nothing else', () => {
    const tabs = [
      { id: 'a', page: 'new-chat', panel: { ...SHUT, open: true, wide: true } },
      { id: 'b', page: 'chat:1', panel: { ...SHUT, open: true, wide: true } },
    ]
    const shown = inView({ tabs, on: 'b' })
    expect(shown.tabs[1]!.panel).toEqual({ ...SHUT, open: true, wide: false })
    expect(shown.tabs[0]).toBe(tabs[0])
    expect(inView(shown)).toBe(shown)
  })

  it('puts an open panel away where there is no room for both', () => {
    const tabs = [
      { id: 'a', page: 'new-chat', panel: { ...SHUT, open: true } },
      { id: 'b', page: 'chat:1', panel: { ...SHUT, open: true } },
    ]
    const shown = inView({ tabs, on: 'b' }, true)
    expect(shown.tabs[1]!.panel).toEqual(SHUT)
    expect(shown.tabs[0]).toBe(tabs[0])
    expect(inView(shown, true)).toBe(shown)
  })
})

// Every New chat box kept its words in one place: a new tab opened with a copy of them, and of
// two tabs' words only the last typed were there after a restart.
describe('what a New chat tab keeps its unsent words under', () => {
  const drafts = (pages: Pages) => pages.tabs.map((tab) => tab.draft)

  it('is its own, and the same after a restart', () => {
    const pages = openTab(loadPages(), 'new-chat')
    const [first, second] = drafts(pages)
    keepDraft(first!, 'one')
    keepDraft(second!, 'two')
    expect(first).not.toBe(second)
    const back = restart(pages)
    expect(drafts(back)).toEqual([first, second])
    const third = drafts(openTab(back, 'new-chat')).find((key) => key !== first && key !== second)
    expect(third).toEqual(expect.any(String))
  })

  it('goes to the next New chat tab when it closes with something in it, once', () => {
    let pages = openTab(loadPages(), 'new-chat')
    const key = pages.tabs.at(-1)!.draft!
    keepDraft(key, 'half a thought')
    pages = restart(closeTab(pages, pages.on))
    pages = openTab(pages, 'new-chat', true)
    expect(pages.tabs.at(-1)!.draft).toBe(key)
    pages = openTab(pages, 'new-chat', true)
    expect(new Set(drafts(pages)).size).toBe(3)
  })

  it('stays with the last tab closed, whose place a New chat tab takes', () => {
    const pages = loadPages()
    expect(drafts(closeTab(pages, pages.on))).toEqual(drafts(pages))
  })

  it('is left behind when the tab turns to a chat, and none of two is lost', () => {
    let pages = openTab(loadPages(), 'new-chat', true)
    const [one, two] = pages.tabs.map((tab) => tab.id)
    const [first, second] = drafts(pages)
    keepDraft(first!, 'one')
    keepDraft(second!, 'two')
    pages = turnTo(turnTo(pages, one!, 'chat:a'), two!, 'chat:b')
    expect(drafts(pages)).toEqual([undefined, undefined])
    pages = turnTo(turnTo(pages, one!, 'new-chat'), two!, 'new-chat')
    expect(drafts(pages)).toEqual([second, first])
  })

  it('is, for the first tab saved without one, what they all shared before', () => {
    keepDraft('', 'typed before the update')
    localStorage.setItem(
      KEY,
      JSON.stringify({ tabs: [{ page: 'new-chat' }, { page: 'new-chat' }], on: 0 }),
    )
    const [first, second] = drafts(loadPages())
    expect(first).toBe('')
    expect(second).toMatch(/^new:/)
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

  it('are saved as pages, panels and drafts only, never their ids', () => {
    savePages(openTab(loadPages(), 'profile'))
    expect(saved()).toEqual({
      tabs: [{ page: 'new-chat', draft: expect.any(String) }, { page: 'profile' }],
      on: 1,
    })
  })

  it('drop what they cannot read, and keep the rest', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        // Settings was a tab once; it is a pop-up now.
        tabs: [
          'chat:a',
          { page: 'nowhere' },
          42,
          null,
          { page: 'chat:b c' },
          { page: 'settings' },
          { page: 'profile' },
        ],
        on: 6,
      }),
    )
    const pages = loadPages()
    expect(pagesOf(pages)).toEqual(['chat:a', 'profile'])
    expect(pageOn(pages)).toBe('profile')
  })

  it('start fresh from nothing readable', () => {
    localStorage.setItem(KEY, '{not json')
    expect(pagesOf(loadPages())).toEqual(['new-chat'])
    localStorage.setItem(KEY, JSON.stringify({ tabs: [{ page: 'nowhere' }], on: 0 }))
    expect(pagesOf(loadPages())).toEqual(['new-chat'])
  })
})
