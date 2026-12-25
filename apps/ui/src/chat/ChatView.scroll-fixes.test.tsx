// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, HostMessage } from '@yolren/contracts'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 20_000 })
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
// Find with words to look for from the start.
vi.mock('./FindBar', async () => {
  const { useEffect } = await import('react')
  type Props = { onClose: () => void; onSearch: (on: boolean) => void }
  return {
    FindBar: ({ onClose, onSearch }: Props) => {
      useEffect(() => onSearch(true), [])
      return <button data-close-find onClick={onClose} />
    },
  }
})
vi.mock('./Markdown', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }))
vi.mock('./items', async (original) => {
  const items = await original<typeof import('./items')>()
  return {
    ...items,
    // Render Work open so its LongRows children are directly exercised on turn end.
    Work: ({ children }: { children?: unknown }) => (
      <div className="yl-work__body">{children as never}</div>
    ),
    Steps: ({ items: steps }: { items: ChatItem[] }) => (
      <div className="yl-steps">
        {steps.map((step) => (
          <div key={step.id} data-step={step.id} />
        ))}
      </div>
    ),
    UserMessage: ({ item }: { item: ChatItem }) => <div data-row={item.id} data-item={item.id} />,
    Turn: ({ item }: { item: ChatItem }) => <div data-row={item.id} />,
  }
})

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

class MockIntersectionObserver {
  static all = new Set<MockIntersectionObserver>()
  seen = new Set<Element>()
  constructor(readonly tell: (entries: object[]) => void) {
    MockIntersectionObserver.all.add(this)
  }
  observe(el: Element) {
    this.seen.add(el)
  }
  unobserve(el: Element) {
    this.seen.delete(el)
  }
  disconnect() {
    MockIntersectionObserver.all.delete(this)
  }
}

const realIO = globalThis.IntersectionObserver
const { ChatView } = await import('./ChatView')
const { askJump } = await import('./navigator')

/* ---------- Simulated vertical layout ---------- */
const VIEW = 900
const placed = new WeakMap<Element, { top: number; height: number }>()
const scrolled = new WeakMap<Element, number>()
let total = 0
let rowHeight = 57
const isBox = (el: Element) => el.classList.contains('yl-thread__scroll')
const isCol = (el: Element) => el.classList.contains('yl-thread__col')
const box = () => document.querySelector<HTMLElement>('.yl-thread__scroll')!

function layout() {
  const col = document.querySelector('.yl-thread__col')
  total = 0
  if (!col) return
  const place = (el: HTMLElement) => {
    if (el.dataset.space !== undefined) {
      const h = parseFloat(el.style.height) || 0
      placed.set(el, { top: total, height: h })
      total += h
      return
    }
    if (el.style.display === 'contents' || el.classList.contains('yl-long')) {
      const start = total
      for (const child of el.children) place(child as HTMLElement)
      placed.set(el, { top: start, height: total - start })
      return
    }
    if (el.dataset.chunk !== undefined) {
      const start = total
      if (el.childElementCount === 0) {
        const h = parseFloat(el.style.height) || 0
        placed.set(el, { top: start, height: h })
        total += h
      } else {
        for (const child of el.children) place(child as HTMLElement)
        placed.set(el, { top: start, height: total - start })
      }
      return
    }
    if (el.classList.contains('yl-acc') && !el.hasAttribute('data-open')) {
      placed.set(el, { top: total, height: 0 })
      return
    }
    if (
      el.classList.contains('yl-work') ||
      el.classList.contains('yl-acc') ||
      el.classList.contains('yl-acc__inner') ||
      el.classList.contains('yl-work__body') ||
      el.classList.contains('yl-work__stood') ||
      el.classList.contains('yl-work__said') ||
      el.classList.contains('yl-steps')
    ) {
      const start = total
      for (const child of el.children) place(child as HTMLElement)
      placed.set(el, { top: start, height: total - start })
      return
    }
    const h = el.dataset.grown ? Number(el.dataset.grown) : rowHeight
    placed.set(el, { top: total, height: h })
    total += h
  }
  for (const child of col.children) place(child as HTMLElement)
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

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
const wait = (ms = 40) => act(() => new Promise<void>((done) => setTimeout(done, ms)))
const history = (items: ChatItem[], info: Record<string, unknown> = {}) =>
  tell({ type: 'chat.history', chat: 'c1', items, info: { setup: {}, tasks: [], ...info } })

const turn = (n: number): ChatItem[] => [
  { id: `u${n}`, kind: 'user', at: 0, parts: [{ text: `ask ${n}` }] },
  { id: `t${n}`, kind: 'tool', tool: 'read', state: 'done', title: 'Read' } as unknown as ChatItem,
  { id: `x${n}`, kind: 'text', text: `reply ${n}` },
  { id: `turn:${n}`, kind: 'turn', state: 'done', ms: 1000, files: [] } as unknown as ChatItem,
]
const turns = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => turn(from + i)).flat()

let root: Root | null = null

async function open(
  items: ChatItem[],
  info: Record<string, unknown> = {},
  state: 'idle' | 'running' = 'idle',
) {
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
        state,
        unread: false,
      },
    ],
  } satisfies Partial<HostMessage> as unknown as HostMessage)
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
  box().style.overflowY = 'auto'
  await wait()
}

const drawn = () =>
  [...document.querySelectorAll('[data-turn]')].map((el) => el.getAttribute('data-turn')!)

async function scrollTo(top: number) {
  box().scrollTop = top
  await act(() => {
    box().dispatchEvent(new Event('scroll'))
  })
  await wait()
}

function atTop() {
  layout()
  const top = scrollTopNow()
  for (const child of document.querySelectorAll<HTMLElement>('.yl-thread__col [data-turn] > *')) {
    const at = placed.get(child)
    if (at && at.top + at.height > top) {
      return {
        row: child.dataset.row ?? child.dataset.item ?? child.textContent,
        offset: at.top - top,
      }
    }
  }
  return null
}

beforeEach(() => {
  sent.length = 0
  rowHeight = 57 // 4 rows per turn -> 228 px/turn (matches S068 repro)
  globalThis.IntersectionObserver =
    MockIntersectionObserver as unknown as typeof IntersectionObserver
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }))
})

afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  MockIntersectionObserver.all.clear()
  globalThis.IntersectionObserver = realIO
  vi.unstubAllGlobals()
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
})

describe('S068: scrolling after a jump never skips turns or mounts huge unmeasured gaps at once', () => {
  it('visits every turn from 10 through 120 when scrolling down after jumping to turn 10', async () => {
    await open(turns(1, 120))
    await act(() => askJump('c1', 'u10'))
    await wait()
    expect(drawn()).toContain('u10')

    const seen = new Set<number>()
    const record = () => {
      for (const k of drawn()) seen.add(Number(k.slice(1)))
    }
    record()
    for (let step = 0; step < 80; step++) {
      const beforeTop = scrollTopNow()
      const maxTop = box().scrollHeight - VIEW
      if (beforeTop >= maxTop && seen.has(118)) break
      await scrollTo(Math.min(maxTop, beforeTop + 450))
      record()
    }
    for (let n = 10; n <= 120; n++) {
      expect(seen.has(n)).toBe(true)
    }
  })

  it('loads unmeasured turns below in bounded groups instead of mounting hundreds at once', async () => {
    rowHeight = 30 // 120 px/turn (matches S068 200-turn burst repro)
    await open(turns(1, 200))
    await act(() => askJump('c1', 'u10'))
    await wait()
    expect(drawn().length).toBeLessThanOrEqual(20)

    // Scroll down in steps and check that drawn turn count stays bounded on every single step.
    let maxDrawn = drawn().length
    const seen = new Set<string>(drawn())
    for (let step = 0; step < 15; step++) {
      const before = atTop()
      await scrollTo(scrollTopNow() + 300)
      const now = drawn()
      maxDrawn = Math.max(maxDrawn, now.length)
      for (const k of now) seen.add(k)
      expect(before).not.toBeNull()
    }
    expect(maxDrawn).toBeLessThan(80)
    expect(seen.has('u30')).toBe(true)
  })

  it('loads unmeasured turns above in bounded groups when scrolling up from a later jump', async () => {
    await open(turns(1, 120))
    // Measure 10..19, then jump to 100 leaving 20..99 unmeasured.
    await act(() => askJump('c1', 'u10'))
    await wait()
    await scrollTo(scrollTopNow() + 10)
    await act(() => askJump('c1', 'u100'))
    await wait()
    expect(drawn()).toContain('u100')

    const seen = new Set<number>()
    let maxDrawn = 0
    for (let step = 0; step < 30 && !seen.has(60); step++) {
      const nextTop = Math.max(0, scrollTopNow() - 400)
      await scrollTo(nextTop)
      maxDrawn = Math.max(maxDrawn, drawn().length)
      for (const k of drawn()) seen.add(Number(k.slice(1)))
    }
    expect(maxDrawn).toBeLessThan(70)
    expect(seen.has(95)).toBe(true)
    expect(seen.has(85)).toBe(true)
  })
})

describe('S070: opening Find keeps your place when unmeasured turns expand above', () => {
  it('anchors the visible row when Find expands unmeasured turns in a 120-turn chat', async () => {
    await open(turns(1, 120))
    // Scroll slightly up from the end while turns 1..~100 have never been drawn.
    expect(drawn()).not.toContain('u1')
    await scrollTo(Math.max(0, scrollTopNow() - 900))
    const before = atTop()
    expect(before).not.toBeNull()

    await act(() => document.querySelector<HTMLElement>('[aria-label="Find in chat"]')!.click())
    await wait()
    expect(drawn()).toHaveLength(120)
    expect(atTop()).toEqual(before)

    await act(() => document.querySelector<HTMLElement>('[data-close-find]')!.click())
    await wait(1150)
    expect(atTop()).toEqual(before)
  })

  it('keeps place when Find expands local unmeasured turns before older server history arrives', async () => {
    await open(turns(171, 200), { older: true })
    expect(drawn()).not.toContain('u171')
    await scrollTo(Math.max(0, scrollTopNow() - 500))
    const before = atTop()
    expect(before).not.toBeNull()

    await act(() => document.querySelector<HTMLElement>('[aria-label="Find in chat"]')!.click())
    await wait()
    expect(drawn()).toHaveLength(30)
    expect(atTop()).toEqual(before)

    // Remaining 170 turns arrive from the server.
    await history(turns(1, 200), { older: false })
    await wait()
    expect(drawn()).toHaveLength(200)
    expect(atTop()).toEqual(before)

    await act(() => document.querySelector<HTMLElement>('[data-close-find]')!.click())
    await wait(1150)
    expect(atTop()).toEqual(before)
  })
})

describe('S072: long turn ending keeps your place and Latest reaches the live end', () => {
  function longTurnItems(stepCount: number): ChatItem[] {
    const items: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 0, parts: [{ text: 'run long task' }] },
      { id: 'intro', kind: 'text', text: 'Starting now.' },
    ]
    for (let i = 1; i <= stepCount; i++) {
      items.push({
        id: `tool-${i}`,
        kind: 'tool',
        tool: 'read',
        state: 'done',
        title: `Read ${i}`,
      } as unknown as ChatItem)
      if (i % 3 === 0) {
        items.push({ id: `say-${i}`, kind: 'text', text: `Note at step ${i}` })
      }
    }
    return items
  }

  it.each([
    [120, 'say-45'],
    [300, 'say-120'],
  ])(
    'keeps %s-step turn anchored on %s when the turn ends into LongRows',
    async (stepCount, targetId) => {
      rowHeight = 50
      const running = longTurnItems(stepCount)
      await open(running, {}, 'running')

      // Open Earlier work if it folded so we can scroll directly to the target note.
      const earlierHead = document.querySelector<HTMLElement>('.yl-work__head')
      if (earlierHead) await act(() => earlierHead.click())
      await wait()

      const targetBefore = document.querySelector<HTMLElement>(
        `[data-item="${CSS.escape(targetId)}"]`,
      )
      expect(targetBefore).not.toBeNull()
      layout()
      const targetDocTop = placed.get(targetBefore!)!.top
      await scrollTo(Math.max(0, targetDocTop - 120))
      const topBefore = targetBefore!.getBoundingClientRect().top
      expect(topBefore).toBeGreaterThanOrEqual(0)
      expect(topBefore).toBeLessThan(VIEW)

      // Turn ends with a fresh distinct turn ID and final answer.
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
      })
      await history([
        ...running,
        { id: 'final', kind: 'text', text: 'All finished.' },
        {
          id: `turn:end-${stepCount}`,
          kind: 'turn',
          state: 'done',
          ms: 5000,
          files: [],
        } as unknown as ChatItem,
      ])
      await wait()

      const targetAfter = document.querySelector<HTMLElement>(
        `[data-item="${CSS.escape(targetId)}"]`,
      )
      expect(targetAfter).not.toBeNull()
      expect(Math.abs(targetAfter!.getBoundingClientRect().top - topBefore)).toBeLessThan(2)

      // Simulate IntersectionObserver settling observed chunks in the real scroll container;
      // item must stay anchored after chunks above mount or unmount.
      box().style.overflowY = 'auto'
      await act(() => {
        for (const io of MockIntersectionObserver.all) {
          const entries = [...io.seen].map((target) => {
            const r = target.getBoundingClientRect()
            return {
              target,
              isIntersecting: r.bottom >= -600 && r.top <= VIEW + 600,
              boundingClientRect: r,
            }
          })
          if (entries.length) io.tell(entries)
        }
      })
      expect(Math.abs(targetAfter!.getBoundingClientRect().top - topBefore)).toBeLessThan(2)
    },
  )

  it('Latest follows a growing reply all the way to the live end instead of stopping short', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }))
    const items = [
      ...turns(1, 10),
      { id: 'u11', kind: 'user', at: 0, parts: [{ text: 'stream' }] } as ChatItem,
      { id: 'x11', kind: 'text', text: 'growing' } as ChatItem,
    ]
    await open(items, {}, 'running')

    // Scroll far away from the end so Latest/Running button appears.
    await scrollTo(0)
    await act(() => resized.forEach((fn) => fn()))
    const jumpBtn = document.querySelector<HTMLElement>('.yl-thread__jump')!
    expect(jumpBtn.dataset.shown).toBeDefined()

    // Click Latest, then grow the streaming reply while the glide is in flight.
    await act(() => jumpBtn.click())
    const reply = document.querySelector<HTMLElement>('[data-item="x11"]')!
    reply.dataset.grown = '1200'
    await act(() => resized.forEach((fn) => fn()))

    // Let animation frames complete the glide to the live end.
    for (let i = 0; i < 60; i++) {
      await wait(20)
      if (box().scrollHeight - VIEW - box().scrollTop < 1) break
    }
    expect(box().scrollHeight - VIEW - box().scrollTop).toBeLessThan(1)

    // Further growth continues to be followed because follower is stuck at the end again.
    reply.dataset.grown = '1800'
    await act(() => resized.forEach((fn) => fn()))
    for (let i = 0; i < 60; i++) {
      await wait(20)
      if (box().scrollHeight - VIEW - box().scrollTop < 1) break
    }
    expect(box().scrollHeight - VIEW - box().scrollTop).toBeLessThan(1)
  })
})
