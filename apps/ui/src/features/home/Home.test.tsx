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
  answered: [] as [string, string, boolean][],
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
    answerWaiting: (chat: string, ask: string, allow: boolean) =>
      state.answered.push([chat, ask, allow]),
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
vi.mock('../../host', () => ({
  host: { engine: true, demo: false, on: () => () => {}, send: () => {} },
}))
vi.mock('../backdrop/home', () => ({ HomeBackdrop: () => <div data-wallpaper /> }))

import { setBackdrop } from '../backdrop/config'
import { READ_MS } from './Answer'
import { answering } from './Bands'
import { boxCameFrom, enterHome } from './bar'
import { setHomeLook } from './config'
import { entriesOf, homeChat, type HomeEntry } from './data'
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
/** The chat box's controls take two lines in a box narrower than this. */
let wraps: number
const boxWidth = () =>
  parseFloat(page.querySelector<HTMLElement>('.nd-body')!.style.getPropertyValue('--home-box'))
const controls = () => (boxWidth() < wraps ? 72 : 40)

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
    el.matches('.yl-chat__field')
      ? size.field
      : el.matches('.yl-chat__row')
        ? controls()
        : el.matches('.yl-chat__btn')
          ? 28
          : el.matches('.yl-chat')
            ? 47 + controls() + size.field
            : 0,
  )
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList
  HTMLElement.prototype.showPopover ??= () => {}
  Element.prototype.animate = () =>
    ({ finished: Promise.resolve(), playState: 'finished' }) as unknown as Animation
})

/** The page as NewDesign.tsx draws it: the chat box, then the chats. */
function Page({ on = true, covered = false }: { on?: boolean; covered?: boolean }) {
  return (
    <div className="nd">
      <div className="nd-body" data-on="">
        <form className="yl-chat">
          <div className="yl-chat__field" tabIndex={0} />
          <div className="yl-chat__row" style={{ padding: '4px 8px 8px' }}>
            <button type="button" className="yl-chat__btn" />
          </div>
        </form>
        <Home
          on={on}
          covered={covered}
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
  state.answered = []
  wraps = 0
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
/** Answers whether the page used the key, so that the browser does nothing more with it. */
const press = async (key: string, more: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
  await act(async () => void document.activeElement!.dispatchEvent(event))
  return event.defaultPrevented
}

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
    expect(items()[0]!.querySelector('.f-home__ask')?.textContent).toBe('Asks for pnpm test')
    expect(page.querySelector('h1')?.textContent).toBe('New chat')
  })

  it('has one order for its small print: state and words, then project and time apart', async () => {
    size = { width: 1032, height: 748, field: 66 }
    const asks = (id: string, text: string) =>
      chat(id, {
        state: 'waiting',
        waiting: [{ id, kind: 'approval', text, since: NOW }],
      })
    const said = 'I read the store and the save path.'
    state.chats = [asks('a', 'pnpm test'), chat('c', { said }), chat('d'), chat('e'), chat('f')]
    await show()
    // A window of little height shows four of them. Beside the button of one that asks there is room
    // for what it asks alone.
    expect(items().map((one) => one.querySelector('.f-home__words')!.textContent)).toEqual([
      'Chat aNeeds youAsks for pnpm test',
      `Chat c${said}website2h`,
      'Chat dwebsite2h',
      'Chat ewebsite2h',
    ])
    const where = [...page.querySelectorAll('.f-home__where')].map((one) => one.textContent)
    expect(where).toEqual(Array(3).fill('website2h'))
    // Quiet has project and time in two columns, and the words under them.
    await act(async () => setHomeLook('quiet'))
    expect(items()[0]!.textContent).toBe('Chat awebsite2hNeeds youAsks for pnpm testOpen')
    expect(items()[1]!.textContent).toBe('Chat cwebsite2h')
  })

  it('says with its first name whether there is something new, and shares it with an ask', async () => {
    const words = (what: string) => items()[0]!.querySelector<HTMLElement>(`.f-home__${what}`)
    const large = (what: string) => parseFloat(words(what)!.style.fontSize)
    const others = [chat('b'), chat('c'), chat('d'), chat('e')]
    const first = (more: Partial<ChatSummary>) => change({ chats: [chat('a', more), ...others] })
    await first({ unread: true })
    await show()
    const news = large('title')
    await first({ updated: NOW })
    expect(large('title')).toBeLessThan(news)
    expect(words('ask')).toBeNull()
    await first({
      state: 'waiting',
      waiting: [{ id: 'q', kind: 'question', text: 'Which of the two?', since: NOW }],
    })
    // Both are read from across the room, and the name still first.
    expect(large('ask')).toBeGreaterThanOrEqual(24)
    expect(large('title')).toBeGreaterThan(large('ask') * 1.6)
    expect(large('title')).toBeLessThan(news)
  })

  it('ends a long name after a whole word, and has all of it in its hint', async () => {
    const long = 'Soften the prompt bar focus ring and look at it once more in every theme we have'
    const word = 'Donaudampfschifffahrtsgesellschaft'.repeat(4)
    state.chats = [
      chat('a', { updated: NOW, title: long }),
      chat('b', { title: long }),
      chat('c', { title: word }),
      chat('d', { title: 'Short' }),
    ]
    await show()
    const title = (i: number) => items()[i]!.querySelector<HTMLElement>('.f-home__title')!
    for (const i of [0, 1]) {
      const shown = title(i).textContent
      expect(title(i).dataset['cut']).toBe('words')
      expect(shown.endsWith('…')).toBe(true)
      expect(long.startsWith(`${shown.slice(0, -1)} `)).toBe(true)
      expect(items()[i]!.textContent).toContain(long)
      expect(names()[i]).toContain(long)
    }
    // One word that is longer than the line is the browser's to cut.
    expect(title(2).dataset['cut']).toBe('letters')
    expect(title(2).textContent).toBe(word)
    expect(title(3).dataset['cut']).toBeUndefined()
    // Quiet's first name has two lines before it is cut, the others one.
    await act(async () => setHomeLook('quiet'))
    const name = (i: number) => items()[i]!.querySelector<HTMLElement>('.f-home__name')!
    expect(name(0).dataset['lines']).toBe('2')
    expect(name(1).dataset['lines']).toBe('1')
    expect(name(0).textContent.length).toBeGreaterThan(name(1).textContent.length)
    expect(name(1).textContent.endsWith('…')).toBe(true)
    expect(name(3).textContent).toBe('Short')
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

  it('has the chosen folder’s chats first, and those of others that are only there stand back', async () => {
    state.chats = [
      chat('web', { updated: NOW }),
      chat('app', { cwd: '/work/app', updated: NOW - 70 * MINUTE }),
      chat('news', { unread: true, updated: NOW - 80 * MINUTE }),
    ]
    await show()
    expect(order()).toEqual(['news', 'web', 'app'])
    await change({ project: '/work/app' })
    expect(order()).toEqual(['app', 'news', 'web'])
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
    // The key is used up: the button that has the focus next would take it for a click.
    expect(await press('Enter')).toBe(true)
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

describe('a chat’s menu that has closed', () => {
  /** The menu of a chat, up and with the focus in it as the sidebar's list has it. */
  const openMenu = async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    let ask: ChatMenuAsk | undefined
    const stop = onChatMenuAsk((one) => ((ask = one), true))
    act(() =>
      items()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })),
    )
    stop()
    const sheet = document.createElement('div')
    sheet.className = 'nd-menu'
    sheet.tabIndex = -1
    page.append(sheet)
    sheet.focus()
    return { ask: ask!, sheet }
  }

  it('hands the focus to the chat box, not to nothing', async () => {
    const { ask, sheet } = await openMenu()
    // Archive, picked with the mouse: the menu fades out, and the chat goes.
    await act(async () => ask.onClose())
    sheet.remove()
    await change({
      chats: [state.chats[0], chat('b', { archived: true } as Partial<ChatSummary>)],
    })
    expect(document.activeElement).toBe(box())
  })

  it('leaves it where it went meanwhile', async () => {
    const { ask } = await openMenu()
    const elsewhere = document.createElement('input')
    page.append(elsewhere)
    elsewhere.focus()
    await act(async () => ask.onClose())
    expect(document.activeElement).toBe(elsewhere)
  })

  it('leaves it to the chat that opened in a tab', async () => {
    const { ask, sheet } = await openMenu()
    await act(async () => {
      ask.onOpened()
      ask.onClose()
    })
    expect(document.activeElement).toBe(sheet)
  })
})

describe('a chat that waits', () => {
  const asks = (id: string, ask: string, more: { whole?: true; text?: string } = {}) =>
    chat(id, {
      state: 'waiting',
      waiting: [{ id: ask, kind: 'approval', text: 'pnpm test', since: NOW, ...more }],
    })
  const buttons = () => [...page.querySelectorAll<HTMLButtonElement>('button.f-home__act')]
  const [ALLOW, DENY] = [0, 1]
  const later = (ms: number) => {
    const now = performance.now() + ms
    vi.spyOn(performance, 'now').mockReturnValue(now)
  }
  afterEach(() => void vi.restoreAllMocks())

  it('is answered on its band when all it asks for stands there', async () => {
    state.chats = [asks('a', 'ask-1', { whole: true }), chat('b'), chat('c')]
    await show()
    expect(buttons().map((one) => one.textContent)).toEqual(['Allow', 'Deny', 'Open chat'])
    // Not in the button that opens the chat, and not among the arrow keys' stops.
    expect(items()[0]!.querySelector('button')).toBeNull()
    expect(items()).toHaveLength(3)
    // Nobody has read it yet: the pointer was on its way to something else.
    await act(async () => buttons()[ALLOW]!.click())
    expect(state.answered).toEqual([])
    later(READ_MS + 1)
    await act(async () => buttons()[ALLOW]!.click())
    expect(state.answered).toEqual([['a', 'ask-1', true]])
    // Once.
    await act(async () => buttons()[DENY]!.click())
    expect(state.answered).toHaveLength(1)
    expect(opened).toEqual([])
  })

  it('has to be read again when it asks for something else', async () => {
    state.chats = [asks('a', 'ask-1', { whole: true }), chat('b'), chat('c')]
    await show()
    later(READ_MS + 1)
    await change({ chats: [asks('a', 'ask-2', { whole: true }), state.chats[1], state.chats[2]] })
    await act(async () => buttons()[ALLOW]!.click())
    expect(state.answered).toEqual([])
    later(READ_MS + 1)
    await act(async () => buttons()[ALLOW]!.click())
    expect(state.answered).toEqual([['a', 'ask-2', true]])
  })

  it('leaves out the words before a command first, and never the command', () => {
    const at = (width: number, whole: { whole?: true } = { whole: true }) => {
      const text = 'pnpm test --filter sidebar'
      const [entry] = entriesOf([homeChat(asks('a', 'ask-1', { ...whole, text }), new Map())], NOW)
      const chats = entry as Extract<HomeEntry, { kind: 'chat' }>
      return answering(chats, { family: 'sans-serif', size: 15 }, width)
    }
    expect(at(600)).toEqual({ acts: 2, brief: false })
    expect(at(450)).toEqual({ acts: 2, brief: true })
    // Something of it is not seen: it is read in the chat, and still the command has the room.
    expect(at(360)).toEqual({ acts: 1, brief: true })
    expect(at(600, {})).toEqual({ acts: 1, brief: false })
  })

  it('is only opened when something of it is not seen', async () => {
    const long = 'pnpm --filter @scope/a-package-with-a-long-name test --reporter verbose'
    state.chats = [asks('a', 'ask-1'), asks('b', 'ask-2', { whole: true, text: long }), chat('c')]
    size = { width: 652, height: 648, field: 66 }
    await show()
    expect(buttons()).toHaveLength(0)
    expect(items().map((one) => one.querySelector('.f-home__act')?.textContent)).toEqual([
      'Open chat',
      'Open',
      undefined,
    ])
    act(() => items()[0]!.click())
    expect(opened).toEqual([['a', false]])
  })

  it('hands the focus on when its answer takes the buttons away', async () => {
    state.chats = [asks('a', 'ask-1', { whole: true }), chat('b'), chat('c')]
    await show()
    later(READ_MS + 1)
    await act(async () => {
      buttons()[ALLOW]!.focus()
      buttons()[ALLOW]!.click()
    })
    await change({ chats: [chat('a', { state: 'running' }), state.chats[1], state.chats[2]] })
    expect(buttons()).toHaveLength(0)
    expect(document.activeElement).toBe(items()[0])
  })
})

describe('New chat’s focus', () => {
  it('goes to the chat that takes the place of one that is put away', async () => {
    state.chats = ['a', 'b', 'c', 'd'].map((id, i) => chat(id, { updated: NOW - i * MINUTE }))
    await show()
    act(() => items()[1]!.focus())
    const away = chat('b', { archived: true } as Partial<ChatSummary>)
    await change({ chats: [state.chats[0], away, state.chats[2], state.chats[3]] })
    expect(order()).toEqual(['a', 'c', 'd'])
    expect((document.activeElement as HTMLElement).dataset['chat']).toBe('c')
  })

  it('does not hold the chats where they are once it is gone', async () => {
    state.chats = ['a', 'b', 'c', 'd'].map((id, i) => chat(id, { updated: NOW - i * MINUTE }))
    await show()
    act(() => items()[0]!.focus())
    await change({ chats: [] })
    act(() => box().focus())
    await change({ chats: [chat('a', { updated: NOW }), chat('b'), chat('c')] })
    await change({ chats: [state.chats[0], chat('b', { unread: true }), state.chats[2]] })
    expect(order()).toEqual(['b', 'a', 'c'])
  })

  it('lights one chat at a time: the pointer’s, or with the keys the focused one', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    const keys = () => page.querySelector('.f-home')!.hasAttribute('data-keys')
    act(() => items()[0]!.focus())
    await press('ArrowUp')
    expect(keys()).toBe(true)
    act(
      () =>
        void page
          .querySelector('.f-home')!
          .dispatchEvent(new PointerEvent('pointermove', { bubbles: true })),
    )
    expect(keys()).toBe(false)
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
    // They stand back beside a chat.
    const tones = [...page.querySelectorAll<HTMLElement>('.f-home__shape')]
    expect(tones.map((one) => one.dataset['tone'])).toEqual(['rest', 'start', 'start'])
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

  it('cannot be reached while something covers it', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    await act(async () => root.render(<Page covered />))
    expect(page.querySelector('.f-home')!.hasAttribute('inert')).toBe(true)
    await act(async () => root.render(<Page />))
    expect(page.querySelector('.f-home')!.hasAttribute('inert')).toBe(false)
  })

  it('leaves the box alone where there is no room', async () => {
    size.height = 250
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show(false)
    expect(items()).toHaveLength(0)
    expect(enterHome(box())).toBe(false)
  })

  it('says where the box stands, and goes up as it is when the box grows a lot', async () => {
    state.chats = ['a', 'b', 'c', 'd', 'e'].map((id) => chat(id))
    size = { width: 1032, height: 748, field: 86 }
    await show()
    const body = page.querySelector<HTMLElement>('.nd-body')!
    expect(body.style.getPropertyValue('--home-gap')).toBe('36px')
    expect(parseFloat(body.style.getPropertyValue('--home-box'))).toBeGreaterThan(400)
    const stage = () => page.querySelector<HTMLElement>('.f-home__stage')!
    const shapes = () =>
      [...page.querySelectorAll<HTMLElement>('.f-home__words')].map(({ style }) => style.top)
    const before = shapes()
    expect(items()).toHaveLength(4)
    expect(stage().style.transform).toBe('')
    size = { ...size, field: 330 }
    await act(async () => void window.dispatchEvent(new Event('resize')))
    // The same bands, one piece: those that have gone out over the top are out of reach.
    expect(shapes()).toEqual(before)
    expect(stage().style.transform).toMatch(/^translateY\(-\d+px\)$/)
    const gone = items().map((one) => one.closest('li')!.hasAttribute('data-gone'))
    expect(gone[0]).toBe(false)
    expect(gone.at(-1)).toBe(true)
  })

  it('does not chase its own chat box when that has its controls on two lines', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    // Here the box is a little narrower than its controls need, and would not be if the page took
    // the second line for the box's own height.
    size = { width: 1620, height: 1082, field: 66 }
    wraps = 700
    await show()
    const width = boxWidth()
    expect(width).toBeLessThan(wraps)
    for (let i = 0; i < 4; i += 1) {
      await act(async () => void window.dispatchEvent(new Event('resize')))
      expect(boxWidth()).toBe(width)
    }
  })

  it('ends a rename whose band is no longer there, and keeps the name typed by then', async () => {
    state.chats = ['a', 'b', 'c', 'd', 'e'].map((id, i) => chat(id, { updated: NOW - i * MINUTE }))
    await show()
    let ask: ChatMenuAsk | undefined
    const stop = onChatMenuAsk((one) => ((ask = one), true))
    act(
      () =>
        void items()[4]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })),
    )
    stop()
    await act(async () => {
      ask!.onRename()
      ask!.onClose()
    })
    const field = page.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field,
        'Typed',
      )
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    size = { width: 1032, height: 700, field: 66 }
    await act(async () => void window.dispatchEvent(new Event('resize')))
    expect(items()).toHaveLength(4)
    expect(page.querySelector('input')).toBeNull()
    expect(state.renamed).toEqual([['e', 'Typed']])
    expect(page.querySelector('.f-home')!.hasAttribute('data-busy')).toBe(false)
  })

  it('is Quiet with an arc for each chat, or with a wallpaper beside the list', async () => {
    state.chats = [chat('a'), chat('b'), chat('c')]
    await show()
    const wallpaper = () => page.querySelector('.nd-body > div[data-wallpaper]')
    expect(wallpaper()).toBeNull()
    await act(async () => setHomeLook('quiet'))
    expect(wallpaper()).toBeNull()
    expect(page.querySelectorAll('.f-home__shape')).toHaveLength(3)
    const beside = () => page.querySelector('.f-home')!.hasAttribute('data-wallpaper')
    expect(beside()).toBe(false)
    expect(names()[0]).toBe('Chat a, website, 2h')
    await act(async () => setBackdrop({ source: 'gradient' }))
    expect(wallpaper()).toBeTruthy()
    expect(page.querySelector('.f-home__shape')).toBeNull()
    expect(beside()).toBe(true)
    expect(items()).toHaveLength(3)
    // A pattern of no strength draws nothing, so there is nothing to make room for.
    await act(async () => setBackdrop({ source: 'pattern', amount: 0 }))
    expect(wallpaper()).toBeNull()
    expect(beside()).toBe(false)
    expect(localStorage.getItem('yolren.home')).toBe('quiet')
  })
})
