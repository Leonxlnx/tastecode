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
// Find itself searches the page; here only that it's open and has words counts.
vi.mock('./FindBar', async () => {
  const { useEffect } = await import('react')
  type Props = {
    onClose: () => void
    onSearch: (on: boolean) => void
    ask?: { item: string } | null
  }
  return {
    FindBar: ({ onClose, onSearch, ask }: Props) => {
      useEffect(() => {
        if (ask) onSearch(true)
      }, [ask])
      return (
        <>
          <button data-close-find data-ask={ask?.item} onClick={onClose} />
          <button data-type-find onClick={() => onSearch(true)} />
        </>
      )
    },
  }
})
vi.mock('./Markdown', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }))
vi.mock('./items', async (original) => {
  const items = await original<typeof import('./items')>()
  const { useContext } = await import('react')
  return {
    ...items,
    // A finished turn's work drawn open, so its steps are rows to find and click.
    Work: ({ children }: { children?: unknown }) => <>{children as never}</>,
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
    UserMessage: ({ item }: { item: ChatItem }) => <div data-row={item.id} />,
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

/* ---------- A browser's layout, as far as the column needs one ---------- */
// The column stacks its boxes (a turn's box lays out as its rows); a reply is as tall as its
// words make it, the other rows 40 px, a space as tall as it says. The scroller shows 900 px.
const VIEW = 900
const placed = new WeakMap<Element, { top: number; height: number }>()
const scrolled = new WeakMap<Element, number>()
let total = 0
/** How wide the column is, and how much taller a reply is there than at its full width. */
let across = { width: 720, taller: 1 }
const isBox = (el: Element) => el.classList.contains('yl-thread__scroll')
const isCol = (el: Element) => el.classList.contains('yl-thread__col')
const box = () => document.querySelector<HTMLElement>('.yl-thread__scroll')!

function heightOf(el: HTMLElement) {
  if (el.dataset.space !== undefined) return parseFloat(el.style.height) || 0
  // A picture in it loaded after it came back.
  if (el.dataset.grown) return 40 + Number(el.dataset.grown)
  const words = el.tagName === 'P' ? el : el.querySelector('p')
  if (words) return (80 + ((words.textContent ?? '').length % 5) * 37) * across.taller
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
  Object.defineProperty(proto, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return isCol(this) ? across.width : 0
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
    'clientWidth',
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
/** How tall turns from..to are in this layout, all drawn. */
const heightOf2 = (from: number, to: number) => {
  let height = 0
  for (let n = from; n <= to; n++)
    height += 120 + (`${n} said ${'so '.repeat(n % 4)}`.length % 5) * 37 + 80
  return height
}
const turns = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => turn(from + i)).flat()
const history = (items: ChatItem[], info: Record<string, unknown> = {}) =>
  tell({ type: 'chat.history', chat: 'c1', items, info: { setup: {}, tasks: [], ...info } })

let root: Root | null = null

async function open(items: ChatItem[], info: Record<string, unknown> = {}) {
  await history(items, info)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(() =>
    root!.render(
      <ChatView
        id="c1"
        onInfo={() => {}}
        onChanges={() => {}}
        onNew={() => {}}
        onFork={() => {}}
      />,
    ),
  )
  await wait()
}

const drawn = () =>
  [...document.querySelectorAll('[data-turn]')].map((el) => el.getAttribute('data-turn'))
const spaces = () =>
  [...document.querySelectorAll<HTMLElement>('[data-space]')].map((el) =>
    parseFloat(el.style.height),
  )

async function scrollTo(top: number) {
  box().scrollTop = top
  await act(() => {
    box().dispatchEvent(new Event('scroll'))
  })
  await wait()
}

/** What the column holds besides its turns. */
const extra = () => {
  layout()
  let height = 0
  for (const child of document.querySelectorAll(
    '.yl-thread__col > :not([data-turn]):not([data-space])',
  ))
    height += placed.get(child)?.height ?? 0
  return height
}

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
  across = { width: 720, taller: 1 }
  await act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
})

describe('a long chat in the column', () => {
  it('draws a short chat whole', async () => {
    await open(turns(1, 12))
    expect(drawn()).toHaveLength(12)
    expect(spaces()).toEqual([])
  })

  it('draws a short chat of very tall turns near the screen, as a long chat', async () => {
    await open(turns(1, 12))
    expect(drawn()).toHaveLength(12)
    // Long replies (code, logs): every row 2,000 px, the column far taller than TALL_PX.
    for (const row of document.querySelectorAll<HTMLElement>('.yl-thread__col [data-turn] > *'))
      row.dataset.grown = '2000'
    await scrollTo(box().scrollHeight)
    const whole = total
    await settle()
    await scrollTo(box().scrollHeight)
    expect(drawn().length).toBeLessThan(12)
    expect(drawn().at(-1)).toBe('u12')
    expect(drawn()).not.toContain('u1')
    // The turns that left are a space as tall as they were: the end is where it was.
    expect(total).toBe(whole)
    // Scrolled back up, they come back.
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    expect(drawn()[0]).toBe('u1')
  })

  it('opens a long chat at its end with only its newest turns in the page', async () => {
    await open(turns(1, 100))
    // It opens with only as many of its newest turns as fill the screen and a margin above it
    // (all 40 laid out at once made one long frame), then keeps those near the screen.
    expect(drawn().length).toBeLessThan(20)
    expect(drawn().length).toBeGreaterThan(5)
    const first = Number(drawn()[0]!.slice(1))
    expect(first).toBeGreaterThanOrEqual(81)
    expect(drawn().at(-1)).toBe('u100')
    expect(box().scrollTop).toBe(total - VIEW)
    expect(heightOf2(first, 100)).toBeGreaterThanOrEqual(VIEW * 2.5)
    // Turns never drawn take no space.
    expect(total).toBe(heightOf2(first, 100) + extra())
  })

  it('opens a chat whose earlier turns are still on the server with only its newest drawn', async () => {
    // A chat of 2,000 messages comes with its newest 30 turns: not all laid out at once.
    await open(turns(71, 100), { older: true })
    expect(drawn().length).toBeLessThan(20)
    expect(drawn().length).toBeGreaterThan(5)
    expect(drawn().at(-1)).toBe('u100')
    expect(box().scrollTop).toBe(total - VIEW)
  })

  it('draws turns it never drew a few at a time near the top, keeping what you see in place', async () => {
    await open(turns(1, 100))
    await scrollTo(0)
    let steps = 0
    for (; steps < 30 && drawn()[0] !== 'u1'; steps++) {
      box().scrollTop = 0
      const seen = atTop()
      const first = drawn()[0]
      await act(() => {
        box().dispatchEvent(new Event('scroll'))
      })
      await wait()
      // Turns came in above, and nothing moved on the screen.
      expect(drawn()[0]).not.toBe(first)
      expect(atTop()).toEqual(seen)
    }
    expect(drawn()[0]).toBe('u1')
    expect(steps).toBeLessThanOrEqual(10)
    expect(total).toBe(heightOf2(1, 100) + extra())
  })

  it('leaves a space as tall as the turns that left, so every place is where it was', async () => {
    await open(turns(1, 100))
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    expect(drawn()[0]).toBe('u1')
    // Everything was drawn once: where each place is with the whole chat in the page.
    const whole = total
    const places = [0.25, 0.5, 0.75].map((share) => Math.round((whole - VIEW) * share))
    const expected = []
    for (const place of places) {
      await scrollTo(place)
      expected.push(atTop())
    }
    await scrollTo(whole)
    await settle()
    expect(drawn().length).toBeLessThan(100)
    expect(spaces().length).toBe(1)
    expect(total).toBe(whole)
    // Back to each place through spaces: the same row at the same height on the screen.
    for (const [i, place] of places.entries()) {
      await scrollTo(place)
      expect(box().scrollTop).toBe(place)
      expect(atTop()).toEqual(expected[i])
      expect(total).toBe(whole)
    }
    // In the middle, turns are drawn on both sides only near the screen.
    await settle()
    expect(drawn().length).toBeLessThan(60)
    expect(drawn().at(-1)).toBe('u100')
  })

  it('draws every turn once find has words, and keeps the place when it closes', async () => {
    await open(turns(1, 100))
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    await scrollTo(Math.round(total / 2))
    const seen = atTop()
    const height = total
    await act(() => document.querySelector<HTMLElement>('[aria-label="Find in chat"]')!.click())
    await wait()
    // Only open: a chat of 2,000 messages drawn for it froze the page.
    expect(drawn().length).toBeLessThan(60)
    await act(() => document.querySelector<HTMLElement>('[data-type-find]')!.click())
    await wait()
    expect(drawn()).toHaveLength(100)
    expect(atTop()).toEqual(seen)
    await act(() => document.querySelector<HTMLElement>('[data-close-find]')!.click())
    await settle()
    expect(drawn().length).toBeLessThan(60)
    expect(atTop()).toEqual(seen)
    expect(total).toBe(height)
  })

  it('draws every turn for a hit from search (Ctrl K), so find can go to it', async () => {
    const { askFind } = await import('./store')
    await open(turns(1, 100))
    expect(drawn()).not.toContain('u5')
    await act(() => askFind('c1', 'said', 'x5'))
    await wait()
    expect(drawn()).toHaveLength(100)
    // The message find starts at is in the page.
    expect(document.querySelector('[data-item="x5"]')).toBeTruthy()
  })

  it('draws a page of earlier turns a few at a time when the column starts at the first turn', async () => {
    await open(turns(71, 100))
    expect(drawn()).toHaveLength(30)
    const seen = atTop()
    await history(turns(41, 100))
    await wait()
    // Only the newest ten of the page are drawn at once (thirty laid out together made one
    // long frame): nothing moved, and the chat is as tall as what is drawn.
    expect(atTop()).toEqual(seen)
    expect(total).toBe(heightOf2(61, 100) + extra())
    // The rest come in as you near the top, keeping what you see in place.
    for (let step = 0; step < 10 && drawn()[0] !== 'u41'; step++) {
      box().scrollTop = 0
      const here = atTop()
      await act(() => {
        box().dispatchEvent(new Event('scroll'))
      })
      await wait()
      expect(atTop()).toEqual(here)
    }
    expect(drawn()[0]).toBe('u41')
  })

  it('draws earlier turns a few at a time in a short chat too', async () => {
    await open(turns(86, 100))
    await history(turns(66, 100))
    await wait()
    expect(drawn()[0]).toBe('u76')
    for (let step = 0; step < 10 && drawn()[0] !== 'u66'; step++) await scrollTo(0)
    expect(drawn()[0]).toBe('u66')
  })

  it("doesn't draw earlier turns that come in all at once while you're at the end", async () => {
    await open(turns(301, 400))
    const height = total
    const before = drawn()
    const seen = atTop()
    await history(turns(1, 400))
    await wait()
    expect(drawn()).toEqual(before)
    expect(total).toBe(height)
    expect(atTop()).toEqual(seen)
  })

  it('keeps the newest turns drawn while you read far above, so new ones stream in', async () => {
    await open(turns(1, 100))
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    await scrollTo(0)
    await settle()
    expect(drawn()).toContain('u100')
    expect(drawn()).not.toContain('u80')
    await history(turns(1, 101))
    await wait()
    expect(drawn()).toContain('u100')
    expect(drawn()).toContain('u101')
  })
})

describe('turns that leave the page and come back', () => {
  it('keep a run of steps opened as it was', async () => {
    await open(turns(1, 100))
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    await scrollTo(0)
    await act(() => document.querySelector<HTMLElement>('[data-row="t3"]')!.click())
    expect(document.querySelector('[data-row="t3"]')!.hasAttribute('data-open')).toBe(true)
    await scrollTo(total)
    await settle()
    expect(drawn()).not.toContain('u3')
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    expect(document.querySelector('[data-row="t3"]')!.hasAttribute('data-open')).toBe(true)
    expect(document.querySelector('[data-row="t4"]')!.hasAttribute('data-open')).toBe(false)
  })

  it('are drawn from the end again after turns were taken back (Restore, Edit)', async () => {
    await open(turns(1, 100))
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    await scrollTo(Math.round(total / 2))
    await settle()
    // Everything after turn 60 was taken back, as Restore or an edited message does.
    await history(turns(1, 60))
    await wait()
    expect(drawn()).toContain('u60')
    expect(drawn()).not.toContain('u61')
    expect(drawn().length).toBeLessThanOrEqual(40)
    expect(total).toBe(heightOf2(1, 60) + extra())
  })
})

describe('what came back into the page', () => {
  it('may still grow: the turn at the top of the screen stays where it was', async () => {
    await open(turns(1, 100))
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    await scrollTo(total)
    await scrollTo(Math.round(total / 2))
    const seen = atTop()
    // A row above the screen that came back grows (a picture in it loaded).
    const rows = [
      ...document.querySelectorAll<HTMLElement>('.yl-thread__col [data-turn] > [data-row]'),
    ]
    const above = rows.find((row) => placed.get(row)!.top + 40 < scrollTopNow())!
    expect(above).toBeTruthy()
    above.dataset.grown = '300'
    expect(atTop()).not.toEqual(seen)
    await act(() => resized.forEach((then) => then()))
    expect(atTop()).toEqual(seen)
  })
})

describe('a chat laid out for another width', () => {
  /** The column gets another width: the browser lays it out, holds the view inside what there is
      now, says so to who watches its size, and tells of the scroll a frame later. */
  const turnTo = async (width: number, taller: number) => {
    across = { width, taller }
    const top = scrollTopNow()
    box().scrollTop = top
    await act(() => resized.forEach((then) => then()))
    await act(() => {
      box().dispatchEvent(new Event('scroll'))
    })
  }
  /** Whether a message is on the screen, and not only the space around the drawn ones. */
  const shows = () => {
    layout()
    const top = scrollTopNow()
    return [...document.querySelectorAll('.yl-thread__col [data-turn] > *')].some((el) => {
      const at = placed.get(el)
      return at !== undefined && at.top + at.height > top && at.top < top + VIEW
    })
  }

  it('is never empty, and has the message at the top that was there', async () => {
    await open(turns(1, 120))
    await settle()
    for (let i = 0; i < 4; i++) {
      await scrollTo(scrollTopNow() - 1500)
      await settle()
    }
    const before = atTop()!
    // Squeezed to a sliver and back, and as a window dragged smaller and larger does it.
    for (const [width, taller] of [
      [46, 14],
      [720, 1],
      [480, 1.5],
      [300, 2.4],
      [560, 1.2],
      [720, 1],
    ] as const) {
      await turnTo(width, taller)
      expect(shows(), `${width} px`).toBe(true)
      expect(atTop()?.row, `${width} px`).toBe(before.row)
      await wait()
      expect(shows(), `${width} px, a moment later`).toBe(true)
    }
    expect(atTop()!.offset).toBeCloseTo(before.offset, 0)
  })

  it('stays at its end', async () => {
    await open(turns(1, 120))
    await settle()
    for (const [width, taller] of [
      [46, 14],
      [720, 1],
      [480, 1.5],
      [720, 1],
    ] as const) {
      await turnTo(width, taller)
      expect(shows(), `${width} px`).toBe(true)
      expect(scrollTopNow(), `${width} px`).toBe(box().scrollHeight - VIEW)
      await wait()
    }
  })

  it('has its place when its tab comes back from a rest at another width', async () => {
    const draw = (resting: boolean) =>
      act(() =>
        root!.render(
          <ChatView
            id="c1"
            resting={resting}
            onInfo={() => {}}
            onChanges={() => {}}
            onNew={() => {}}
            onFork={() => {}}
          />,
        ),
      )
    await open(turns(1, 20))
    await settle()
    await scrollTo(scrollTopNow() - 1500)
    await settle()
    const before = atTop()!
    await draw(true)
    await wait(1100)
    expect(drawn()).toHaveLength(0)
    await turnTo(480, 1.5)
    await draw(false)
    await act(() => resized.forEach((then) => then()))
    expect(shows()).toBe(true)
    expect(atTop()?.row).toBe(before.row)
  })
})

describe('a box you type in', () => {
  it('keeps its turn in the page while you scroll far from it', async () => {
    await open(turns(1, 100))
    for (let step = 0; step < 30 && drawn()[0] !== 'u1'; step++) await scrollTo(0)
    await scrollTo(0)
    // As if the first message were being edited.
    const field = document.createElement('textarea')
    document.querySelector('[data-row="u1"]')!.append(field)
    field.focus()
    await scrollTo(total)
    await settle()
    expect(drawn()).toContain('u1')
    expect(document.activeElement).toBe(field)
    field.blur()
    await scrollTo(total - VIEW - 10)
    await settle()
    expect(drawn()).not.toContain('u1')
  })
})

describe('the rows after a message', () => {
  it('go on past the box its turn sits in', async () => {
    const { rowsAfter } = await import('./window')
    const col = document.createElement('div')
    col.innerHTML =
      '<div data-turn="a" style="display: contents"><div id="m1"></div><div id="s1"></div></div>' +
      '<div data-space="" style="height: 10px"></div>' +
      '<div data-turn="b" style="display: contents"><div id="m2"></div></div><div id="end"></div>'
    document.body.append(col)
    const ids = (els: Element[]) => els.map((el) => el.id || 'space')
    expect(ids(rowsAfter(col.querySelector('#m1')!))).toEqual(['s1', 'space', 'm2', 'end'])
    expect(ids(rowsAfter(col.querySelector('#m2')!))).toEqual(['end'])
  })
})

describe('a chat tab that rests (pages/rest.ts)', () => {
  const draw = (resting: boolean) =>
    act(() =>
      root!.render(
        <ChatView
          id="c1"
          resting={resting}
          onInfo={() => {}}
          onChanges={() => {}}
          onNew={() => {}}
          onFork={() => {}}
        />,
      ),
    )

  it('comes back with only the turns on the screen drawn, at the same place, the rest drawn as you scroll up', async () => {
    await open(turns(1, 20))
    await settle()
    await scrollTo(scrollTopNow() - 1500)
    await settle()
    expect(drawn()).toHaveLength(20)
    const before = atTop()
    const top = scrollTopNow()
    const height = box().scrollHeight
    await draw(true)
    await wait(1100)
    // Resting: one block as tall as the rows, the scroll place untouched.
    expect(drawn()).toHaveLength(0)
    expect(document.querySelector('[data-space="rest"]')).not.toBeNull()
    expect(box().scrollHeight).toBe(height)
    expect(scrollTopNow()).toBe(top)
    await draw(false)
    // Back: the turns on the screen and the newest, the same row at the same place.
    expect(drawn().length).toBeLessThan(20)
    expect(drawn()).toContain('u20')
    expect(atTop()).toEqual(before)
    expect(scrollTopNow()).toBe(top)
    expect(box().scrollHeight).toBe(height)
    for (let i = 0; i < 6 && !drawn().includes('u1'); i++) {
      await scrollTo(0)
      await settle()
    }
    expect(drawn()[0]).toBe('u1')
  })

  it('stands at its end again when its last row is as tall as it was only a moment later', async () => {
    const card = () => [...document.querySelectorAll<HTMLElement>('[data-row="turn12"]')].at(-1)!
    await open(turns(1, 12))
    // The last turn's files: read for its row after that is drawn.
    card().dataset.grown = '145'
    const laidOut = () => act(() => resized.forEach((then) => then()))
    await laidOut()
    await wait(600)
    const end = box().scrollHeight - VIEW
    expect(scrollTopNow()).toBe(end)
    await draw(true)
    await wait(1100)
    expect(document.querySelector('[data-space="rest"]')).not.toBeNull()
    await draw(false)
    // The column is shorter: the browser pulls the view up with it, and says so in the next
    // frame, when the files are there.
    box().scrollTop = scrollTopNow()
    expect(scrollTopNow()).toBe(end - 145)
    card().dataset.grown = '145'
    await act(() => {
      box().dispatchEvent(new Event('scroll'))
    })
    await laidOut()
    expect(scrollTopNow()).toBe(end)
  })
})
