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
vi.mock('../backdrop/home', () => ({ HomeBackdrop: () => <div data-wallpaper /> }))

import { enterHome } from './bar'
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
function Page() {
  return (
    <div className="nd">
      <div className="nd-body" data-on="">
        <form className="yl-chat">
          <div className="yl-chat__field" tabIndex={0} />
        </form>
        <Home on onOpen={(id, another) => opened.push([id, another])} />
      </div>
    </div>
  )
}

beforeEach(() => {
  localStorage.clear()
  Object.assign(state, { chats: [], known: true, project: '', renamed: [], started: [] })
  size = { width: 1672, height: 1082, field: 66 }
  opened = []
  setHomeLook('bands')
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const show = async () => {
  await act(async () => root.render(<Page />))
  // The first page of a window lets the window paint before it draws.
  const waits = () => page.querySelector('.f-home')!.childElementCount < 2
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
    // What it asks goes before what it said.
    expect(items().map((one) => one.getAttribute('aria-description'))).toEqual([
      'pnpm test',
      'All tests pass.',
      null,
    ])
    expect(page.querySelector('h1')?.textContent).toBe('New chat')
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

  it('has the chosen folder’s chats first', async () => {
    state.chats = [
      chat('web', { updated: NOW }),
      chat('app', { cwd: '/work/app', updated: NOW - 70 * MINUTE }),
      chat('more', { updated: NOW - 80 * MINUTE }),
    ]
    await show()
    expect(items()[0]!.dataset['chat']).toBe('web')
    await change({ project: '/work/app' })
    expect(items().map((one) => one.dataset['chat'])).toEqual(['app', 'web', 'more'])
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
    expect(items().map((one) => one.dataset['chat'])).toEqual(['b', 'a', 'c'])
  })

  it('asks for the sidebar’s menu on a right click, and renames in place', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    const asked: ChatMenuAsk[] = []
    const stop = onChatMenuAsk((ask) => asked.push(ask))
    act(() =>
      items()[0]!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: 40, clientY: 50 }),
      ),
    )
    stop()
    expect(asked[0]).toMatchObject({ chat: 'a', fromKeys: false, point: { x: 40, y: 50 } })
    await act(async () => asked[0]!.onRename())
    const field = page.querySelector<HTMLInputElement>('input')!
    expect(field.value).toBe('Chat a')
    field.value = '  Better name '
    await press('Enter')
    expect(state.renamed).toEqual([['a', 'Better name']])
    expect(page.querySelector('input')).toBeNull()
    expect(document.activeElement).toBe(items()[0])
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

  it('walk Quiet’s list the way it looks', async () => {
    await act(async () => setHomeLook('quiet'))
    enterHome(box())
    expect(at()).toBe('c')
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
    expect(names()).toEqual(['Open a folder', 'Clone a repository', 'New project'])
    expect(page.querySelectorAll('.f-home__shape')).toHaveLength(3)
    for (const one of items()) await act(async () => one.click())
    expect(state.started).toEqual(['folder', 'clone', 'empty'])
    expect(opened).toEqual([])
  })

  it('fills up to three bands with ways to start', async () => {
    state.chats = [chat('a')]
    await show()
    expect(names()).toEqual(['Chat a, website, 2h', 'Open a folder', 'Clone a repository'])
    await change({ chats: [chat('a'), chat('b'), chat('c')] })
    expect(items()).toHaveLength(3)
    expect(names()).not.toContain('Open a folder')
  })

  it('draws as many bands as last time until the server has answered, without words', async () => {
    localStorage.setItem('yolren.home.count', '5')
    state.known = false
    await show()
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
    await show()
    expect(items()).toHaveLength(0)
    expect(enterHome(box())).toBe(false)
  })

  it('says where the box stands, and rises when it grows', async () => {
    size.field = 166
    state.chats = ['a', 'b', 'c', 'd', 'e'].map((id) => chat(id))
    await show()
    const body = page.querySelector<HTMLElement>('.nd-body')!
    expect(body.style.getPropertyValue('--home-gap')).toBe('56px')
    expect(parseFloat(body.style.getPropertyValue('--home-box'))).toBeGreaterThan(600)
    // The furthest one has left the page: it cannot be reached any more.
    expect(items().at(-1)!.hasAttribute('data-cut')).toBe(true)
    expect(items()[0]!.hasAttribute('data-cut')).toBe(false)
  })

  it('has the wallpaper only when it is Quiet', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    expect(page.querySelector('[data-wallpaper]')).toBeNull()
    await act(async () => setHomeLook('quiet'))
    expect(page.querySelector('.nd-body > [data-wallpaper]')).toBeTruthy()
    expect(page.querySelector('.f-home__shape')).toBeNull()
    expect(items()).toHaveLength(3)
    expect(localStorage.getItem('yolren.home')).toBe('quiet')
  })
})
