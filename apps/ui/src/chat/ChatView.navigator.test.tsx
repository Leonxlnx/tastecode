// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, HostMessage } from '@yolren/contracts'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Each case scrolls a long chat many times over.
vi.setConfig({ testTimeout: 20_000 })

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The host the chat store listens to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as unknown[])

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: unknown) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../Composer', () => ({ Composer: () => null }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
// Find itself searches the page; here only that it's open counts.
vi.mock('./FindBar', () => ({
  FindBar: ({ onClose, ask }: { onClose: () => void; ask?: { item: string } | null }) => (
    <button data-close-find data-ask={ask?.item} onClick={onClose} />
  ),
}))
vi.mock('./Markdown', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }))
vi.mock('./items', async (original) => {
  const items = await original<typeof import('./items')>()
  const { useContext } = await import('react')
  return {
    ...items,
    // A run of steps, opened and closed as the real one is: in the chat's Folds.
    Steps: ({ items: steps }: { items: ChatItem[] }) => {
      const folds = useContext(items.Folds)
      const key = `steps:${steps[0]!.id}`
      return (
        <div
          data-row={steps[0]!.id}
          data-open={folds?.opened.has(key) || undefined}
          onClick={() => folds?.set(key, !folds.opened.has(key))}
        />
      )
    },
    UserMessage: ({ item }: { item: ChatItem }) => <div data-row={item.id} data-item={item.id} />,
    Turn: ({ item }: { item: ChatItem }) => <div data-row={item.id} />,
  }
})

/** ResizeObservers made by the column (and the follower): called by the test. */
const resized = vi.hoisted(() => new Set<() => void>())
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(private readonly then: () => void) {
      resized.add(then)
    }
    observe() {}
    unobserve() {}
    disconnect() {
      resized.delete(this.then)
    }
  },
)

const { ChatView } = await import('./ChatView')
const { MessageIndexHost } = await import('./MessageIndex')
const { askJump, closeIndex } = await import('./navigator')
const { PUT } = await import('./follow')

/* ---------- A browser's layout, as far as the column needs one ---------- */
// The column stacks its boxes (a turn's box lays out as its rows); a reply is as tall as its
// words make it, the other rows 40 px, a space as tall as it says. The scroller shows 900 px.
const VIEW = 900
const placed = new WeakMap<Element, { top: number; height: number }>()
const scrolled = new WeakMap<Element, number>()
let total = 0
const isBox = (el: Element) => el.classList.contains('yl-thread__scroll')
const isCol = (el: Element) => el.classList.contains('yl-thread__col')
const box = () => document.querySelector<HTMLElement>('.yl-thread__scroll')!

function heightOf(el: HTMLElement) {
  if (el.dataset.space !== undefined) return parseFloat(el.style.height) || 0
  // A picture in it loaded after it came back.
  if (el.dataset.grown) return 40 + Number(el.dataset.grown)
  const words = el.tagName === 'P' ? el : el.querySelector('p')
  if (words) return 80 + ((words.textContent ?? '').length % 5) * 37
  return 40
}

function layout() {
  const col = document.querySelector('.yl-thread__col')
  total = 0
  if (!col) return
  const place = (el: Element) => {
    const height = heightOf(el as HTMLElement)
    placed.set(el, { top: total, height })
    total += height
  }
  for (const child of col.children)
    if ((child as HTMLElement).style.display === 'contents')
      for (const el of child.children) place(el)
    else place(child)
}

const rect = (top: number, height: number) =>
  ({ top, bottom: top + height, height, left: 0, right: 720, width: 720, x: 0, y: top }) as DOMRect
const scrollTopNow = () => {
  const el = document.querySelector('.yl-thread__scroll')
  return el ? (scrolled.get(el) ?? 0) : 0
}

beforeAll(() => {
  const proto = HTMLElement.prototype
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      layout()
      if (isBox(this)) return rect(0, VIEW)
      if (isCol(this)) return rect(-scrollTopNow(), total)
      const at = placed.get(this)
      return at && this.isConnected ? rect(at.top - scrollTopNow(), at.height) : rect(0, 0)
    },
  })
  Object.defineProperty(proto, 'getClientRects', {
    configurable: true,
    value(this: HTMLElement) {
      layout()
      return placed.has(this) && this.isConnected ? [this.getBoundingClientRect()] : []
    },
  })
  Object.defineProperty(proto, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      layout()
      return isBox(this) ? Math.max(total, VIEW) : 0
    },
  })
  Object.defineProperty(proto, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return isBox(this) ? VIEW : 0
    },
  })
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      return scrolled.get(this) ?? 0
    },
    set(this: HTMLElement, value: number) {
      layout()
      scrolled.set(this, Math.max(0, Math.min(value, Math.max(0, total - VIEW))))
    },
  })
})

afterAll(() => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  for (const name of [
    'getBoundingClientRect',
    'getClientRects',
    'scrollHeight',
    'clientHeight',
    'scrollTop',
  ])
    delete proto[name]
})

/* ---------- The chat ---------- */
const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
const wait = (ms = 40) => act(() => new Promise<void>((done) => setTimeout(done, ms)))
/** Turns just drawn leave the page a second later (window.ts QUIET_MS). */
const settle = () => wait(1100)

const turn = (n: number): ChatItem[] => [
  { id: `u${n}`, kind: 'user', at: 0, parts: [{ text: `ask ${n}` }] },
  { id: `t${n}`, kind: 'tool', tool: 'read', state: 'done', title: 'Read' } as unknown as ChatItem,
  { id: `x${n}`, kind: 'text', text: `${n} said ${'so '.repeat(n % 4)}` },
  { id: `turn${n}`, kind: 'turn', state: 'done', ms: 1000, files: [] } as unknown as ChatItem,
]
const turns = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => turn(from + i)).flat()

let root: Root | null = null

const drawn = () =>
  [...document.querySelectorAll('[data-turn]')].map((el) => el.getAttribute('data-turn'))

/** What's at the top of the screen: the row there and how far it is from the top. */
function atTop() {
  layout()
  const top = scrollTopNow()
  for (const child of document.querySelectorAll('.yl-thread__col [data-turn] > *')) {
    const at = placed.get(child)
    if (at && at.top + at.height > top)
      return {
        row: (child as HTMLElement).dataset.row ?? child.textContent,
        offset: at.top - top,
      }
  }
  return null
}

beforeEach(async () => {
  sent.length = 0
  await tell({
    type: 'chat.list',
    chats: [
      {
        id: 'c1',
        title: 'A chat',
        cwd: '',
        agent: 'codex',
        created: 0,
        updated: 0,
        state: 'idle',
        unread: false,
      },
    ],
  } satisfies Partial<HostMessage> as unknown as HostMessage)
})

afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
})

/* ---------- Getting around: steps and the index (navigator.ts) ---------- */
let page: HTMLElement | null = null
// The index's highlight glides (menu.ts); happy-dom has no animations.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value: () => ({ cancel() {}, finish() {}, onfinish: null, finished: Promise.resolve() }),
  })
})
afterAll(() => {
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).animate
})

async function openNav(items: ChatItem[], older = false) {
  await tell({
    type: 'chat.history',
    chat: 'c1',
    items,
    info: { setup: {}, tasks: [], ...(older ? { older: true } : {}) },
  })
  // The keys act on the chat of the page in front (NewDesign's .yl-page[data-on]).
  page = document.createElement('div')
  page.className = 'yl-page'
  page.dataset.on = ''
  const main = document.createElement('div')
  main.className = 'nd-main'
  page.append(main)
  document.body.append(page)
  root = createRoot(main)
  await act(() =>
    root!.render(
      <>
        <ChatView
          id="c1"
          onInfo={() => {}}
          onChanges={() => {}}
          onNew={() => {}}
          onFork={() => {}}
        />
        <MessageIndexHost />
      </>,
    ),
  )
  await wait()
}

const press = async (key: string, mods: KeyboardEventInit = {}, at: EventTarget = document) => {
  await act(() => {
    at.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
        bubbles: true,
        cancelable: true,
        ...mods,
      }),
    )
  })
  await wait()
}
const up = () => press('ArrowUp', { altKey: true })
const down = () => press('ArrowDown', { altKey: true })
/** The message of yours at the top of the screen, if one is exactly there. */
const landed = () => {
  const top = atTop()
  return top && top.offset === 0 ? top.row : null
}
const olderAsked = () => sent.filter((one) => (one as { type: string }).type === 'chat.older')

describe('steps to your messages', () => {
  const jump = async (item: string) => {
    await act(() => askJump('c1', item))
    await wait()
  }

  it('steps up and down through a short chat, and past the last one to the end', async () => {
    await openNav(turns(1, 12))
    // At the end, a step up goes to the newest message above the view's top.
    await up()
    const first = Number(landed()?.slice(1))
    expect(first).toBeGreaterThan(1)
    expect(first).toBeLessThan(12)
    await jump('u6')
    expect(landed()).toBe('u6')
    await up()
    expect(landed()).toBe('u5')
    await down()
    await down()
    expect(landed()).toBe('u7')
    await jump('u12')
    await down()
    expect(box().scrollTop).toBe(total - VIEW)
  })

  it('stays at the first message at the top of a chat with nothing earlier', async () => {
    await openNav(turns(1, 12))
    await jump('u2')
    await up()
    expect(landed()).toBe('u1')
    await up()
    await up()
    expect(box().scrollTop).toBe(0)
    expect(olderAsked()).toEqual([])
    await down()
    expect(landed()).toBe('u2')
  })

  it('does nothing in an empty chat', async () => {
    await openNav([])
    await up()
    await down()
    expect(box().scrollTop).toBe(0)
    expect(olderAsked()).toEqual([])
  })

  it('steps through a long chat whose turns are not drawn, one message at a time', async () => {
    await openNav(turns(1, 100))
    await jump('u90')
    for (let n = 89; n >= 60; n--) {
      await up()
      expect(landed()).toBe(`u${n}`)
    }
    await settle()
    await down()
    expect(landed()).toBe('u61')
  })

  it('jumps far into turns that were never drawn and steps on from there', async () => {
    await openNav(turns(1, 100))
    expect(drawn()).not.toContain('u5')
    await jump('u5')
    expect(drawn()).toContain('u5')
    expect(landed()).toBe('u5')
    await down()
    expect(landed()).toBe('u6')
    await up()
    await up()
    expect(landed()).toBe('u4')
  })

  it('asks for earlier turns past the earliest message here, and lands when they come', async () => {
    await openNav(turns(91, 100), true)
    await jump('u91')
    expect(landed()).toBe('u91')
    sent.length = 0
    await up()
    const asked = olderAsked().length
    expect(asked).toBeGreaterThan(0)
    // A second press while the page loads is kept, and asks for nothing more.
    await up()
    expect(olderAsked()).toHaveLength(asked)
    await tell({
      type: 'chat.history',
      chat: 'c1',
      items: turns(61, 100),
      info: { setup: {}, tasks: [] },
    })
    await wait()
    expect(landed()).toBe('u89')
  })

  it('stops following a streaming answer once it steps away, and follows again past the last', async () => {
    await tell({
      type: 'chat.list',
      chats: [
        {
          id: 'c1',
          title: 'A chat',
          cwd: '',
          agent: 'codex',
          created: 0,
          updated: 0,
          state: 'running',
          unread: false,
        },
      ],
    } as unknown as HostMessage)
    await openNav([...turns(1, 30), { id: 'u31', kind: 'user', at: 0, parts: [{ text: 'go' }] }])
    expect(box().scrollTop).toBe(total - VIEW)
    await up()
    const kept = box().scrollTop
    expect(kept).toBeLessThan(total - VIEW)
    // The answer grows: the column's observers are told, as a browser would.
    await act(() => resized.forEach((then) => then()))
    await wait(100)
    expect(box().scrollTop).toBe(kept)
    await jump('u30')
    await down()
    await down()
    await wait(300)
    expect(box().scrollTop).toBe(total - VIEW)
  })

  it('leaves the keys to a box you type in, but takes them in the chat box', async () => {
    await openNav(turns(1, 12))
    const end = box().scrollTop
    const other = document.createElement('input')
    page!.querySelector('.nd-main')!.append(other)
    other.focus()
    await press('ArrowUp', { altKey: true }, other)
    expect(box().scrollTop).toBe(end)
    const field = document.createElement('textarea')
    field.className = 'yl-chat__field'
    page!.querySelector('.nd-main')!.append(field)
    field.focus()
    await press('ArrowUp', { altKey: true }, field)
    expect(box().scrollTop).toBeLessThan(end)
    expect(landed()).not.toBeNull()
  })
})
describe('going elsewhere while Find glides to a match', () => {
  // The glide is called off by what the view that scrolls is told (FindBar.test.tsx).
  it.each([
    ['Latest', () => document.querySelector<HTMLElement>('.yl-thread__jump')!.click()],
    ['a mark of the rail', () => document.querySelector<HTMLElement>('.yl-navrail__mark')!.click()],
    ['the message index', () => askJump('c1', 'u7')],
  ])('with %s tells it so', async (_which, go) => {
    await openNav(turns(1, 12))
    const put = vi.fn()
    box().addEventListener(PUT, put)
    await act(async () => go())
    await wait()
    expect(put).toHaveBeenCalled()
  })

  it('with a step past your last message tells it so', async () => {
    await openNav(turns(1, 12))
    const put = vi.fn()
    box().addEventListener(PUT, put)
    await down()
    expect(put).toHaveBeenCalled()
  })
})
describe('the message index', () => {
  afterEach(async () => {
    await act(() => closeIndex())
    await wait(200)
  })
  const rows = () =>
    [...document.querySelectorAll('#yl-index-list [data-row] .yl-pal__label')].map(
      (el) => el.textContent,
    )
  const field = () => document.querySelector<HTMLInputElement>('.yl-pal .yl-mp__input')!
  const type = async (text: string) => {
    await act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field(), text)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await wait()
  }

  it('opens with its key, lists your messages newest first with their answers, and closes on Escape', async () => {
    await openNav([
      ...turns(1, 2),
      { id: 'u3', kind: 'user', at: 0, parts: [{ text: 'stopped one' }] },
      { id: 'turn3', kind: 'turn', state: 'stopped', ms: 1, files: [] } as unknown as ChatItem,
      { id: 'u4', kind: 'user', at: 0, parts: [{ text: 'queued' }], queued: true },
    ])
    await press('g', { ctrlKey: true })
    expect(rows()).toEqual(['stopped one', 'ask 2', 'ask 1'])
    const details = [...document.querySelectorAll('#yl-index-list .yl-pal__detail')].map(
      (el) => el.textContent,
    )
    expect(details[0]).toMatch(/^Stopped · /)
    expect(details[1]).toMatch(/^Done · /)
    await press('Escape', {}, field())
    await wait(200)
    expect(document.querySelector('.yl-pal')).toBeNull()
  })

  it('filters, moves with the arrows and goes to the message on Enter', async () => {
    await openNav(turns(1, 100))
    await press('g', { ctrlKey: true })
    expect(rows()).toHaveLength(100)
    await type('ask 1')
    // Newest first: ask 100, ask 91, ask 81, …
    expect(rows().slice(0, 2)).toEqual(['ask 100', 'ask 91'])
    await press('ArrowDown', {}, field())
    await press('Enter', {}, field())
    await wait(200)
    expect(document.querySelector('.yl-pal')).toBeNull()
    expect(landed()).toBe('u91')
    await press('g', { ctrlKey: true })
    await type('ask 19')
    expect(rows()).toEqual(['ask 19'])
    await press('Enter', {}, field())
    await wait(200)
    expect(landed()).toBe('u19')
  })

  it('says when nothing matches and when there is nothing yet', async () => {
    await openNav([])
    await press('g', { ctrlKey: true })
    expect(document.querySelector('.yl-mp__empty')?.textContent).toBe('No messages yet')
  })
})

describe('the rail', () => {
  const marks = () => [...document.querySelectorAll<HTMLElement>('.yl-navrail__mark')]

  it('draws a mark per message you sent and goes to one on a click', async () => {
    await openNav(turns(1, 100))
    expect(marks()).toHaveLength(100)
    expect(marks()[0]!.style.top).toBe('0.5%')
    await act(() => marks()[4]!.click())
    await wait()
    expect(landed()).toBe('u5')
  })

  it('marks the message at the view top as the observer tells it, and none in a short chat', async () => {
    const told: ((entries: unknown[]) => void)[] = []
    const was = globalThis.IntersectionObserver
    globalThis.IntersectionObserver = class {
      constructor(then: (entries: unknown[]) => void) {
        told.push(then)
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver
    await openNav(turns(1, 12))
    const target = document.querySelector('[data-item="u7"]')!
    await act(() => told.at(-1)!([{ target, isIntersecting: true }]))
    expect(document.querySelector('.yl-navrail__mark[data-on]')).toBe(marks()[6])
    globalThis.IntersectionObserver = was
  })
})
