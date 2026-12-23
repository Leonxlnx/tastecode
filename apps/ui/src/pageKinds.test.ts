// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { browserStateOf, drawableIcon, kindOf, PAGE_KINDS, shownOf } from './pageKinds'
import {
  closeTab,
  goTo,
  loadPages,
  openTab,
  pageOn,
  savePages,
  turnTo,
  withState,
} from './PageTabs'

beforeEach(() => localStorage.clear())

describe('the kinds of top tab', () => {
  it('know every page a tab can hold, and nothing else', () => {
    expect(kindOf('new-chat')?.id).toBe('new-chat')
    expect(kindOf('chat:abc-1')?.id).toBe('chat')
    expect(kindOf('settings')?.id).toBe('settings')
    expect(kindOf('pull-requests')?.id).toBe('pull-requests')
    expect(kindOf('chat:')).toBeUndefined()
    expect(kindOf(`chat:${'x'.repeat(513)}`)).toBeUndefined()
    expect(kindOf('nowhere')).toBeUndefined()
  })

  it('own each page once', () => {
    for (const page of ['new-chat', 'chat:a', 'settings', 'pull-requests', 'browser', 'terminal'])
      expect(PAGE_KINDS.filter((kind) => kind.owns(page))).toHaveLength(1)
  })

  it('keep a Browser tab’s flood over a restart only for the address the tab is on', () => {
    const A = 'http://127.0.0.1:4941/flood'
    expect(browserStateOf({ url: A, flooded: A }).flooded).toBe(A)
    expect(browserStateOf({ url: A, flooded: 'http://127.0.0.1:4941/other' })).toEqual({
      url: A,
      session: 'user',
    })
    expect(browserStateOf({ url: A, flooded: true }).flooded).toBeUndefined()
    expect(browserStateOf({ flooded: A })).toEqual({})
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({ tabs: [{ page: 'browser', state: { url: A, flooded: A } }], on: 0 }),
    )
    expect(loadPages().tabs[0]!.state).toEqual({ url: A, session: 'user', flooded: A })
  })

  it('say which pages stay mounted once visited: all but Settings and Profile', () => {
    expect(PAGE_KINDS.filter((kind) => !kind.stays).map((kind) => kind.id)).toEqual([
      'settings',
      'profile',
    ])
  })

  it('name their tabs, a chat by its title', () => {
    expect(shownOf('new-chat', undefined, []).label).toBe('New chat')
    expect(shownOf('settings', undefined, []).label).toBe('Settings')
    expect(shownOf('pull-requests', undefined, []).label).toBe('Pull requests')
    expect(shownOf('profile', undefined, []).label).toBe('Profile')
    expect(shownOf('chat:a', undefined, []).label).toBe('Chat')
    expect(shownOf('nowhere', undefined, []).label).toBe('New chat')
  })

  it('know an imported chat, whose id is made of the other agent’s own', () => {
    const id = 'external:claude-code:0a1b2c3d-1111-4222-8333-444455556666'
    const long = `imported:t3-code:${'part.'.repeat(20)}end`
    const chats = [
      { id, title: 'Fix the login page', cwd: '', updated: 1, state: 'idle' },
      { id: long, title: 'A chat from elsewhere', cwd: '', updated: 1, state: 'idle' },
    ] as unknown as Parameters<typeof shownOf>[2]
    expect(kindOf(`chat:${id}`)?.id).toBe('chat')
    expect(shownOf(`chat:${id}`, undefined, chats).label).toBe('Fix the login page')
    expect(shownOf(`chat:${long}`, undefined, chats).label).toBe('A chat from elsewhere')
    // And its tab is still there after a restart.
    savePages(goTo(loadPages(), `chat:${id}`))
    expect(pageOn(loadPages())).toBe(`chat:${id}`)
  })

  it('drop a saved state that no kind reads back', () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({ tabs: [{ page: 'chat:a', state: { url: 'https://example.com' } }], on: 0 }),
    )
    const pages = loadPages()
    expect(pages.tabs[0]!.state).toBeUndefined()
    savePages(pages)
    expect(localStorage.getItem('yolren.tabs')).toBe('{"tabs":[{"page":"chat:a"}],"on":0}')
  })
})

describe('a Browser tab', () => {
  it('is a kind of its own that stays mounted once visited', () => {
    expect(kindOf('browser')?.id).toBe('browser')
    expect(kindOf('browser')?.stays).toBe(true)
    expect(kindOf('browser')?.dataPage).toBe('browser')
  })

  it('is named by its page’s title, else its host, else Browser', () => {
    expect(shownOf('browser', undefined, []).label).toBe('Browser')
    expect(shownOf('browser', { url: 'https://example.com/a?b' }, []).label).toBe('example.com')
    expect(shownOf('browser', { url: 'https://example.com/', title: 'Example' }, []).label).toBe(
      'Example',
    )
  })

  it('reads only web addresses as its page, and the agent’s session only when it says so', () => {
    expect(browserStateOf({ url: 'file:///C:/x' })).toEqual({})
    expect(browserStateOf({ url: 'javascript:alert(1)' })).toEqual({})
    expect(browserStateOf({ url: 'https://a.b', session: 'nope' }).session).toBe('user')
    expect(browserStateOf({ url: 'https://a.b', session: 'agent' }).session).toBe('agent')
    expect(browserStateOf({ url: `https://a.b/${'x'.repeat(5000)}` })).toEqual({})
  })

  it('draws a page’s icon only where the window may load it', () => {
    expect(drawableIcon('http://127.0.0.1:4941/favicon.ico')).toBe(true)
    expect(drawableIcon('http://localhost:3000/icon.png')).toBe(true)
    expect(drawableIcon('data:image/png;base64,AAAA')).toBe(true)
    expect(drawableIcon('https://example.com/favicon.ico')).toBe(false)
    expect(drawableIcon('http://192.168.1.2/favicon.ico')).toBe(false)
    expect(drawableIcon(undefined)).toBe(false)
  })

  it('comes back after a restart with its address, session and title, not its icon', () => {
    let pages = openTab(loadPages(), 'browser', true, {
      url: 'http://127.0.0.1:4941/a',
      session: 'agent',
      title: 'A',
      icon: 'http://127.0.0.1:4941/favicon.ico',
    })
    pages = openTab(pages, 'browser', true)
    savePages(pages)
    const back = loadPages()
    expect(back.tabs.map((tab) => tab.page)).toEqual(['new-chat', 'browser', 'browser'])
    expect(back.tabs[1]!.state).toEqual({
      url: 'http://127.0.0.1:4941/a',
      session: 'agent',
      title: 'A',
    })
    expect(back.tabs[2]!.state).toBeUndefined()
    expect(back.on).toBe(back.tabs[2]!.id)
  })

  it('opens as many times as asked, each with its own state', () => {
    let pages = openTab(loadPages(), 'browser', false, { url: 'https://a.b/' })
    pages = openTab(pages, 'browser', false, { url: 'https://c.d/' })
    expect(pages.tabs.filter((tab) => tab.page === 'browser')).toHaveLength(2)
    const id = pages.on
    pages = withState(pages, id, { url: 'https://e.f/' })
    expect(pages.tabs.find((tab) => tab.id === id)!.state).toEqual({ url: 'https://e.f/' })
    pages = withState(pages, id, undefined)
    expect('state' in pages.tabs.find((tab) => tab.id === id)!).toBe(false)
    expect(withState(pages, 'nope', { url: 'https://x.y/' })).toBe(pages)
  })

  it('is not replaced by a page asked for while it is up: that page opens in a new tab', () => {
    let pages = openTab(loadPages(), 'browser', true, { url: 'https://a.b/' })
    pages = goTo(pages, 'chat:x')
    expect(pages.tabs.map((tab) => tab.page)).toEqual(['new-chat', 'browser', 'chat:x'])
    expect(pageOn(pages)).toBe('chat:x')
    expect(pages.tabs[1]!.state).toEqual({ url: 'https://a.b/' })
    // From a chat, the chat's tab still turns as before.
    expect(goTo(pages, 'chat:y').tabs.map((tab) => tab.page)).toEqual([
      'new-chat',
      'browser',
      'chat:y',
    ])
  })

  it('loses its state when its tab turns into another kind of page', () => {
    const pages = openTab(loadPages(), 'browser', true, { url: 'https://a.b/' })
    const turned = turnTo(pages, pages.on, 'chat:x')
    expect(turned.tabs[1]).toEqual({ id: pages.on, page: 'chat:x' })
  })

  it('closing the last one leaves New chat', () => {
    let pages = openTab(loadPages(), 'browser')
    pages = closeTab(pages, pages.tabs[0]!.id)
    pages = closeTab(pages, pages.tabs[0]!.id)
    expect(pages.tabs.map((tab) => tab.page)).toEqual(['new-chat'])
  })
})

describe('a Terminal tab', () => {
  it('is a kind of its own that stays mounted once visited, named Terminal', () => {
    expect(kindOf('terminal')?.id).toBe('terminal')
    expect(kindOf('terminal')?.stays).toBe(true)
    expect(shownOf('terminal', undefined, []).label).toBe('Terminal')
  })

  it('is not replaced by a chat picked while it is up', () => {
    const pages = goTo(openTab(loadPages(), 'terminal', true), 'chat:x')
    expect(pages.tabs.map((tab) => tab.page)).toEqual(['new-chat', 'terminal', 'chat:x'])
  })

  it('comes back after a restart, with no state', () => {
    savePages(openTab(loadPages(), 'terminal', true, { cwd: 'C:/somewhere' }))
    const back = loadPages()
    expect(back.tabs.map((tab) => tab.page)).toEqual(['new-chat', 'terminal'])
    expect(back.tabs[1]!.state).toBeUndefined()
  })
})
