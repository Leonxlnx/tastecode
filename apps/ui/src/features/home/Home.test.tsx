// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSummary } from '@yolren/contracts'

const state = vi.hoisted(() => ({
  chats: [] as unknown[],
  known: true,
  project: '',
  tell: new Set<() => void>(),
  renamed: [] as [string, string][],
  started: [] as string[],
}))

vi.mock('../../chat/store', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (listener: () => void) => {
    state.tell.add(listener)
    return () => void state.tell.delete(listener)
  }
  return {
    useChats: () => useSyncExternalStore(subscribe, () => state.chats),
    useChatsKnown: () => useSyncExternalStore(subscribe, () => state.known),
    renameChat: (id: string, title: string) => state.renamed.push([id, title]),
  }
})
vi.mock('../sidebar/store', () => ({
  usePlaces: () => [{ path: '/work/web', name: 'website' }],
  useWishes: () => new Map(),
  placed: (places: unknown) => places,
  shelved: (chat: unknown) => chat,
}))
vi.mock('../../workspace', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (listener: () => void) => {
    state.tell.add(listener)
    return () => void state.tell.delete(listener)
  }
  return {
    useWorkspace: () => ({ project: useSyncExternalStore(subscribe, () => state.project) }),
    openFolder: async () => void state.started.push('folder'),
  }
})
vi.mock('../../projectDialog', () => ({
  openNewProject: (kind: string) => void state.started.push(kind),
}))
vi.mock('../../settingsAsk', () => ({
  askSettings: (section: string) => void state.started.push(section),
}))
vi.mock('../../host', () => ({ host: { engine: true } }))
vi.mock('../backdrop/home', () => ({ HomeBackdrop: () => <div data-wallpaper /> }))

import { setBackdrop } from '../backdrop/config'
import { boxCameFrom, enterHome } from './bar'
import { setHomeLook } from './config'
import { Home } from './Home'
import { onChatMenuAsk, type ChatMenuAsk } from '../sidebar/menuAsk'

const NOW = Date.now()
const MINUTE = 60_000

const chat = (id: string, more: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    id,
    title: `Chat ${id}`,
    cwd: '/work/web',
    agent: 'codex',
    created: NOW - 90 * MINUTE,
    updated: NOW - 90 * MINUTE,
    state: 'idle',
    unread: false,
    ...more,
  }) as ChatSummary

let page: HTMLDivElement
let root: Root
let opened: [string, boolean][]
let tabs: string[]
let size: { width: number; height: number; field: number }

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const get = (name: string, read: (el: HTMLElement) => number) =>
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return read(this)
      },
    })
  get('clientWidth', () => size.width)
  get('clientHeight', () => size.height)
  get('offsetHeight', (el) =>
    el.matches('.yl-chat__field') ? size.field : el.matches('.yl-chat') ? 87 + size.field : 0,
  )
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList
  Element.prototype.animate = () =>
    ({ finished: Promise.resolve(), playState: 'finished' }) as unknown as Animation
})

/** The page as NewDesign.tsx draws it: the chat box, then the chats. */
function Page({ on = true }: { on?: boolean }) {
  return (
    <div className="nd">
      <div className="nd-body" data-on="">
        <form className="yl-chat">
          <div className="yl-chat__field" tabIndex={0} />
        </form>
        <Home
          on={on}
          hasTab={(id) => tabs.includes(id)}
          onOpen={(id, another) => void opened.push([id, another])}
        />
      </div>
    </div>
  )
}

beforeEach(() => {
  localStorage.clear()
  Object.assign(state, { chats: [], known: true, project: '', renamed: [], started: [] })
  size = { width: 1672, height: 1082, field: 66 }
  opened = []
  tabs = []
  setHomeLook('bands')
  setBackdrop({ source: 'bands' })
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const show = async (words = true) => {
  await act(async () => root.render(<Page />))
  // The first page of a window lets the window paint before it draws, and waits for its letters.
  const waits = () =>
    page.querySelector('.f-home')!.childElementCount < 2 ||
    (words && !page.querySelector('[data-home-item]'))
  for (let i = 0; i < 100 && waits(); i += 1)
    await act(async () => new Promise((done) => setTimeout(done, 10)))
}
const change = (next: Partial<typeof state>) =>
  act(async () => {
    Object.assign(state, next)
    for (const listener of state.tell) listener()
  })
const items = () => [...page.querySelectorAll<HTMLButtonElement>('[data-home-item]')]
const names = () => items().map((one) => one.getAttribute('aria-label'))
const order = () => items().map((one) => one.dataset['chat'])
const box = () => page.querySelector<HTMLElement>('.yl-chat__field')!
const press = (key: string, more: KeyboardEventInit = {}) =>
  act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }),
    )
  })

describe('New chat with chats', () => {
  it('shows what waits for you first, each as a button with a full name', async () => {
    state.chats = [
      chat('latest', { updated: NOW - 5 * MINUTE }),
      chat('news', { unread: true, said: 'All tests pass.' }),
      chat('asks', {
        state: 'waiting',
        cwd: '',
        waiting: [{ id: 'a', kind: 'approval', text: 'pnpm test', since: NOW }],
        said: 'I would like to run the tests.',
      }),
    ]
    await show()
    expect(names()).toEqual([
      'Chat asks, Needs you, 2h',
      'Chat news, New, website, 2h',
      'Chat latest, website, 5m',
    ])
    // What it asks goes before what it said, in a sentence with the command as code.
    expect(items().map((one) => one.getAttribute('aria-description'))).toEqual([
      'Asks for pnpm test',
      'All tests pass.',
      null,
    ])
    expect(items()[0]!.querySelector('code')?.textContent).toBe('pnpm test')
    expect(items()[0]!.querySelector('.f-home__say')?.textContent).toBe(
      'Needs youAsks for pnpm test',
    )
    expect(page.querySelector('h1')?.textContent).toBe('New chat')
  })

  it('says what is asked before the facts, also where a window has little room', async () => {
    size = { width: 1032, height: 748, field: 66 }
    const asks = (id: string, text: string) =>
      chat(id, {
        state: 'waiting',
        waiting: [{ id, kind: 'approval', text, since: NOW }],
      })
    state.chats = [asks('a', 'pnpm test'), asks('b', 'pnpm lint'), chat('c'), chat('d'), chat('e')]
    await show()
    const said = (at: number, part: string) => items()[at]!.querySelector(part)?.textContent
    expect(said(0, '.f-home__say')).toBe('Needs youAsks for pnpm test')
    expect(said(1, '.f-home__meta')).toBe('Needs youAsks for pnpm lintwebsite2h')
    expect(said(2, '.f-home__say')).toBeUndefined()
    await act(async () => setHomeLook('quiet'))
    expect(said(0, '.f-home__facts')).toBe('Needs youAsks for pnpm testwebsite2h')
  })

  it('opens one on click, and in another tab with Ctrl', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    act(() => items()[1]!.click())
    act(() => items()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
    expect(opened).toEqual([
      ['b', false],
      ['a', true],
    ])
  })

  it('has the chosen folder’s chats first among the latest, and the others stand back', async () => {
    state.chats = [
      chat('web', { updated: NOW }),
      chat('app', { cwd: '/work/app', updated: NOW - 70 * MINUTE }),
      chat('news', { unread: true, updated: NOW - 80 * MINUTE }),
    ]
    await show()
    expect(order()).toEqual(['news', 'web', 'app'])
    await change({ project: '/work/app' })
    expect(order()).toEqual(['news', 'app', 'web'])
    expect(items().map((one) => one.hasAttribute('data-away'))).toEqual([false, false, true])
  })

  it('says with its colour what a chat is up to', async () => {
    state.chats = [
      chat('asks', { state: 'waiting' }),
      chat('failed', { state: 'failed', updated: NOW }),
      chat('runs', { state: 'running' }),
      chat('rests'),
    ]
    await show()
    const tones = [...page.querySelectorAll<HTMLElement>('.f-home__shape')].map(
      (one) => one.dataset['tone'],
    )
    expect(tones).toEqual(['waiting', 'news', 'running', 'rest'])
    expect(page.querySelector('.f-home__busy')?.closest('[data-chat]')).toBe(items()[2])
  })

  it('does not move a chat from under the pointer', async () => {
    state.chats = [chat('a', { updated: NOW }), chat('b'), chat('c')]
    await show()
    act(() => items()[0]!.focus())
    const news = chat('b', { unread: true })
    await change({ chats: [state.chats[0], news, state.chats[2]] })
    expect(items().map((one) => one.dataset['chat'])).toEqual(['a', 'b', 'c'])
    expect(names()[1]).toContain('New')
    act(() => box().focus())
    await act(async () => {})
    expect(order()).toEqual(['b', 'a', 'c'])
  })

  it('holds them for the focus too, when the pointer has long come to rest', async () => {
    state.chats = [chat('a', { updated: NOW }), chat('b'), chat('c')]
    await show()
    act(() => items()[0]!.focus())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    act(() =>
      page
        .querySelector('.f-home')!
        .dispatchEvent(new PointerEvent('pointermove', { bubbles: true })),
    )
    act(() => void vi.advanceTimersByTime(10_000))
    vi.useRealTimers()
    await change({ chats: [state.chats[0], chat('b', { unread: true }), state.chats[2]] })
    expect(order()).toEqual(['a', 'b', 'c'])
  })

  it('takes nothing along when the chat is open in a tab: the page stays as it is', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    tabs = ['a']
    await show()
    boxCameFrom()
    act(() => items()[0]!.click())
    expect(opened).toEqual([['a', false]])
    expect(page.querySelector('.f-home-flight')).toBeNull()
    expect(boxCameFrom()).toBeNull()
    act(() => items()[1]!.click())
    expect(page.querySelector('.f-home-flight')?.textContent).toBe('Chat b')
    expect(boxCameFrom()).not.toBeNull()
  })

  it('draws nothing again while another page is up', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    const shape = () => page.querySelector<HTMLElement>('.f-home__shape')!.style.clipPath
    const before = shape()
    await act(async () => root.render(<Page on={false} />))
    size = { ...size, width: 1200 }
    await act(async () => void window.dispatchEvent(new Event('resize')))
    expect(shape()).toBe(before)
    await act(async () => root.render(<Page />))
    expect(shape()).not.toBe(before)
  })

  it('asks for the sidebar’s menu on a right click, and renames in place', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    const asked: ChatMenuAsk[] = []
    const stop = onChatMenuAsk((ask) => asked.push(ask) > 0)
    act(() =>
      items()[0]!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: 40, clientY: 50 }),
      ),
    )
    stop()
    expect(asked[0]).toMatchObject({ chat: 'a', fromKeys: false, point: { x: 40, y: 50 } })
    // The page stands back for the menu, all but the chat it is about.
    expect(page.querySelector('.f-home')!.hasAttribute('data-busy')).toBe(true)
    expect(items()[0]!.hasAttribute('data-menu')).toBe(true)
    await act(async () => {
      asked[0]!.onRename()
      asked[0]!.onClose()
    })
    expect(items()[0]!.hasAttribute('data-menu')).toBe(false)
    const field = page.querySelector<HTMLInputElement>('input')!
    expect(field.value).toBe('Chat a')
    field.value = '  Better name '
    await press('Enter')
    expect(state.renamed).toEqual([['a', 'Better name']])
    expect(page.querySelector('input')).toBeNull()
    expect(document.activeElement).toBe(items()[0])
    expect(page.querySelector('.f-home')!.hasAttribute('data-busy')).toBe(false)
  })

  it('leaves the focus where a click put it when that ends a rename, and keeps the name', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    let ask: ChatMenuAsk | undefined
    const stop = onChatMenuAsk((one) => ((ask = one), true))
    act(() =>
      items()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })),
    )
    stop()
    await act(async () => {
      ask!.onRename()
      ask!.onClose()
    })
    page.querySelector('input')!.value = 'Typed'
    // News on another chat does not take the field away from under the hand.
    await change({ chats: [state.chats[0], state.chats[1], chat('c', { unread: true })] })
    expect(page.querySelector('input')?.value).toBe('Typed')
    await act(async () => box().focus())
    expect(state.renamed).toEqual([['b', 'Typed']])
    expect(document.activeElement).toBe(box())
  })
})

describe('New chat’s keys', () => {
  beforeEach(async () => {
    state.chats = [
      chat('a', { updated: NOW }),
      chat('b', { updated: NOW - MINUTE }),
      chat('c', { updated: NOW - 2 * MINUTE }),
    ]
    await show()
    box().focus()
  })

  const at = () => (document.activeElement as HTMLElement).dataset['chat'] ?? 'box'

  it('go from the box up through the chats and back down', async () => {
    expect(enterHome(box())).toBe(true)
    expect(at()).toBe('a')
    await press('ArrowUp')
    await press('ArrowUp')
    expect(at()).toBe('c')
    await press('ArrowUp')
    expect(at()).toBe('c')
    await press('End')
    expect(at()).toBe('a')
    await press('Home')
    expect(at()).toBe('c')
    await press('Escape')
    expect(at()).toBe('box')
    enterHome(box())
    await press('ArrowDown')
    expect(at()).toBe('box')
  })

  it('give a letter to the box, and leave shortcuts alone', async () => {
    enterHome(box())
    await press('k', { ctrlKey: true })
    expect(at()).toBe('a')
    await press('f')
    expect(at()).toBe('box')
  })

  it('walk Quiet’s list the same way: the first chat is the one at the box', async () => {
    await act(async () => setHomeLook('quiet'))
    enterHome(box())
    expect(at()).toBe('a')
    await press('ArrowUp')
    expect(at()).toBe('b')
    await press('ArrowDown')
    await press('ArrowDown')
    expect(at()).toBe('box')
  })
})

describe('New chat’s states', () => {
  it('begins with three ways to start, each doing what it says', async () => {
    await show()
    expect(names()).toEqual(['Open a folder', 'Clone a repository', 'Import your chats'])
    expect(page.querySelectorAll('.f-home__shape')).toHaveLength(3)
    for (const one of items()) await act(async () => one.click())
    expect(state.started).toEqual(['folder', 'clone', 'import'])
    expect(opened).toEqual([])
  })

  it('fills up to three bands with ways to start', async () => {
    state.chats = [chat('a')]
    await show()
    expect(names()).toEqual(['Chat a, website, 2h', 'Open a folder', 'Clone a repository'])
    // A way to begin has a sign before its name, a chat never has.
    expect(items().map((one) => !!one.querySelector('.f-home__sign'))).toEqual([false, true, true])
    await change({ chats: [chat('a'), chat('b'), chat('c')] })
    expect(items()).toHaveLength(3)
    expect(names()).not.toContain('Open a folder')
  })

  it('draws as many bands as last time until the server has answered, without words', async () => {
    localStorage.setItem('yolren.home.count', '5')
    state.known = false
    await show(false)
    expect(page.querySelectorAll('.f-home__shape')).toHaveLength(5)
    expect(items()).toHaveLength(0)
    const before = page.querySelector<HTMLElement>('.f-home__shape')!.style.clipPath
    await change({ known: true, chats: ['a', 'b', 'c', 'd', 'e'].map((id) => chat(id)) })
    expect(items()).toHaveLength(5)
    expect(page.querySelector<HTMLElement>('.f-home__shape')!.style.clipPath).toBe(before)
  })

  it('leaves the box alone where there is no room', async () => {
    size.height = 250
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show(false)
    expect(items()).toHaveLength(0)
    expect(enterHome(box())).toBe(false)
  })

  it('says where the box stands, and has fewer, whole bands when it grows a lot', async () => {
    state.chats = ['a', 'b', 'c', 'd', 'e'].map((id) => chat(id))
    size = { width: 1032, height: 748, field: 86 }
    await show()
    const body = page.querySelector<HTMLElement>('.nd-body')!
    expect(body.style.getPropertyValue('--home-gap')).toBe('36px')
    expect(parseFloat(body.style.getPropertyValue('--home-box'))).toBeGreaterThan(400)
    expect(items()).toHaveLength(5)
    size = { ...size, field: 330 }
    await act(async () => void window.dispatchEvent(new Event('resize')))
    expect(items().length).toBeLessThan(5)
    expect(page.querySelectorAll('.f-home__shape')).toHaveLength(items().length)
    expect(order()[0]).toBe('a')
  })

  it('is Quiet with two arcs of its own, or with a wallpaper and a card on it', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    const wallpaper = () => page.querySelector('.nd-body > div[data-wallpaper]')
    expect(wallpaper()).toBeNull()
    await act(async () => setHomeLook('quiet'))
    expect(wallpaper()).toBeNull()
    expect(page.querySelectorAll('.f-home__shape')).toHaveLength(2)
    expect(page.querySelector('.f-home__quiet')!.hasAttribute('data-card')).toBe(false)
    expect(names()[0]).toBe('Chat a, website, 2h')
    await act(async () => setBackdrop({ source: 'gradient' }))
    expect(wallpaper()).toBeTruthy()
    expect(page.querySelector('.f-home__shape')).toBeNull()
    expect(page.querySelector('.f-home__quiet')!.hasAttribute('data-card')).toBe(true)
    expect(items()).toHaveLength(3)
    expect(localStorage.getItem('yolren.home')).toBe('quiet')
  })
})
