// @vitest-environment happy-dom
import { act, useContext, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The host the chat store listens to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
/** How many times the chat box was made (a chat box made again has lost what was typed). */
const boxes = vi.hoisted(() => ({ made: 0 }))
const sent = vi.hoisted(() => [] as { type: string }[])

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string }) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
// The chat box: words typed and pictures pasted are its own state and DOM, as in the real one.
vi.mock('../Composer', () => ({
  Composer: () => {
    const made = useRef(false)
    if (!made.current) {
      made.current = true
      boxes.made++
    }
    const [pictures, setPictures] = useState(0)
    return (
      <div className="yl-chat">
        <div className="yl-chat__field" role="textbox" tabIndex={0} />
        <button className="paste" onClick={() => setPictures((n) => n + 1)}>
          {pictures} pictures
        </button>
      </div>
    )
  },
}))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
vi.mock('./smooth', () => ({
  SayRow: ({ item }: { item: { id: string; text: string } }) => (
    <p data-row={item.id}>{item.text}</p>
  ),
}))
vi.mock('./PlanCard', () => ({
  PlanCard: ({ item }: { item: { id: string; text: string } }) => (
    <section data-row={item.id} className="plan">
      {item.text}
    </section>
  ),
}))
vi.mock('./items', async (original) => {
  const items = await original<typeof import('./items')>()
  return {
    ...items,
    // A finished turn's work drawn open, so its steps are rows to find and click.
    Work: ({ children }: { children?: unknown }) => <>{children as never}</>,
    // A run of steps with a fold of its own, opened and closed through the chat's Folds.
    Steps: ({ items: steps }: { items: ChatItem[] }) => {
      const folds = useContext(items.Folds)
      const id = steps[0]!.id
      const open = folds?.opened.has(id) ?? false
      return (
        <button
          data-row={id}
          data-open={open ? '' : undefined}
          onClick={() => folds?.set(id, !open)}
        >
          steps
        </button>
      )
    },
    UserMessage: ({ item }: { item: ChatItem }) => <div data-row={item.id} />,
    Turn: ({ item }: { item: ChatItem }) => <div data-row={item.id} />,
  }
})

const { ChatView, REST_MS } = await import('./ChatView')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
const list = (state: 'idle' | 'running' | 'waiting') =>
  tell({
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

const turn = (n: number): ChatItem[] => [
  { id: `u${n}`, kind: 'user', at: 0, parts: [{ text: `ask ${n}` }] },
  { id: `t${n}`, kind: 'tool', tool: 'read', state: 'done', title: 'Read' } as unknown as ChatItem,
  { id: `x${n}`, kind: 'text', text: `${n}0 said` },
  { id: `turn${n}`, kind: 'turn', state: 'done', ms: 1000, files: [] } as unknown as ChatItem,
]

const COLUMN_HEIGHT = 4321.5
let root: Root | null = null
let host: HTMLDivElement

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
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const $ = (selector: string) => host.querySelector<HTMLElement>(selector)
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-row]')].map((el) => el.dataset.row)
const restBlock = () => $('[data-space="rest"]')

beforeEach(async () => {
  // happy-dom has no Web Animations (the find bar's field slides open).
  Element.prototype.animate ??= (() => ({
    finished: Promise.resolve(),
    cancel() {},
    finish() {},
    onfinish: null,
  })) as unknown as Element['animate']
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  boxes.made = 0
  // happy-dom lays nothing out: the column says how tall its rows are.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const height = this.classList.contains('yl-thread__col') ? COLUMN_HEIGHT : 0
    return { top: 0, left: 0, right: 0, bottom: height, width: 0, height, x: 0, y: 0 } as DOMRect
  })
  await list('idle')
  await tell({
    type: 'chat.history',
    chat: 'c1',
    items: [
      ...turn(1),
      ...turn(2),
      { id: 'p3', kind: 'text', text: 'The plan', plan: true } as unknown as ChatItem,
    ],
    info: { setup: {}, tasks: [] },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await draw(false)
})

afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a chat tab further back rests', () => {
  it('gives its rows back after REST_MS, keeping one block as tall as they were', async () => {
    const all = rows()
    expect(all.length).toBeGreaterThan(4)
    await draw(true)
    // Not at once: the switch itself pays nothing.
    expect(rows()).toEqual(all)
    await wait(REST_MS - 1)
    expect(restBlock()).toBeNull()
    await wait(1)
    expect(rows()).toEqual([])
    expect(restBlock()?.style.height).toBe(`${COLUMN_HEIGHT}px`)
  })

  it('draws its rows again in the same render that brings it to the front', async () => {
    const all = rows()
    await draw(true)
    await wait(REST_MS)
    expect(rows()).toEqual([])
    await draw(false)
    expect(restBlock()).toBeNull()
    expect(rows()).toEqual(all)
  })

  it('keeps the scroll place', async () => {
    const scroller = $('.yl-thread__scroll')!
    // Scrolled up from the end of a column that has one.
    Object.defineProperty(scroller, 'scrollHeight', { value: COLUMN_HEIGHT })
    scroller.scrollTop = 1234
    scroller.dispatchEvent(new Event('scroll'))
    await draw(true)
    await wait(REST_MS)
    expect(restBlock()).not.toBeNull()
    expect(scroller.scrollTop).toBe(1234)
    await draw(false)
    expect($('.yl-thread__scroll')).toBe(scroller)
    expect(scroller.scrollTop).toBe(1234)
  })

  it('keeps the chat box as it was: the same box, what was typed, the pictures, the caret', async () => {
    const field = $('.yl-chat__field')!
    field.textContent = 'half a message'
    $('.paste')!.click()
    await act(async () => {})
    const range = document.createRange()
    range.setStart(field.firstChild!, 4)
    range.setEnd(field.firstChild!, 6)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    await draw(true)
    await wait(REST_MS)
    expect(restBlock()).not.toBeNull()
    await draw(false)
    expect(boxes.made).toBe(1)
    expect($('.yl-chat__field')).toBe(field)
    expect(field.textContent).toBe('half a message')
    expect($('.paste')!.textContent).toBe('1 pictures')
    const kept = document.getSelection()!.getRangeAt(0)
    expect([kept.startContainer, kept.startOffset, kept.endOffset]).toEqual([
      field.firstChild,
      4,
      6,
    ])
  })

  it('keeps the title, the head and the plan card', async () => {
    await draw(true)
    await wait(REST_MS)
    expect($('.yl-thread__title')!.textContent).toBe('A chat')
    expect($('.plan')).toBeNull()
    await draw(false)
    expect($('.plan')!.textContent).toBe('The plan')
  })

  it('keeps which steps were unfolded', async () => {
    const fold = () => $('[data-row="t1"]')!
    await act(async () => fold().click())
    expect(fold().dataset.open).toBe('')
    await draw(true)
    await wait(REST_MS)
    expect($('[data-row="t1"]')).toBeNull()
    await draw(false)
    expect(fold().dataset.open).toBe('')
    expect($('[data-row="t2"]')!.dataset.open).toBeUndefined()
  })
})

describe('a chat tab that does not rest', () => {
  it('not while the agent works, and an answer that streams meanwhile is there at once', async () => {
    await list('running')
    await draw(true)
    await wait(REST_MS * 3)
    expect(restBlock()).toBeNull()
    await tell({
      type: 'chat.events',
      chat: 'c1',
      events: [{ item: { id: 'x9', kind: 'text', text: 'new' } }],
    })
    for (const piece of [' and', ' more'])
      await tell({ type: 'chat.events', chat: 'c1', events: [{ add: 'x9', text: piece }] })
    // The turn ends while the tab is still back: now it rests.
    await list('idle')
    await wait(REST_MS)
    expect(restBlock()).not.toBeNull()
    await draw(false)
    expect($('[data-row="x9"]')!.textContent).toBe('new and more')
    expect(rows().filter((id) => id === 'x9')).toHaveLength(1)
  })

  it('wakes, still out of sight, when the agent starts working again', async () => {
    await draw(true)
    await wait(REST_MS)
    expect(restBlock()).not.toBeNull()
    await list('running')
    expect(restBlock()).toBeNull()
    expect(rows().length).toBeGreaterThan(4)
  })

  it('not while it waits for you (an approval, a question)', async () => {
    await list('waiting')
    await draw(true)
    await wait(REST_MS * 3)
    expect(restBlock()).toBeNull()
  })

  it('not while find is open', async () => {
    await act(async () =>
      $('[aria-label="Find in chat"], .yl-hov[aria-label="Find in chat"]')?.click(),
    )
    const finding = $('.yl-find__field') !== null
    await draw(true)
    await wait(REST_MS * 3)
    expect(finding).toBe(true)
    expect(restBlock()).toBeNull()
  })

  it('not while a row holds a box being typed in', async () => {
    const box = document.createElement('textarea')
    $('[data-row="u2"]')!.append(box)
    await draw(true)
    await wait(REST_MS * 3)
    expect(restBlock()).toBeNull()
  })
})

describe('Escape in the chat box while the agent works', () => {
  const escape = (more: KeyboardEventInit = {}) =>
    act(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
        ...more,
      })
      // happy-dom leaves it out of what the event says.
      Object.defineProperty(event, 'isComposing', { value: more.isComposing === true })
      $('.yl-chat__field')!.dispatchEvent(event)
    })
  const stops = () => sent.filter((one) => one.type === 'chat.stop').length

  it('stops the turn, but not when it takes back an input method’s conversion', async () => {
    await list('running')
    sent.length = 0
    await escape({ isComposing: true })
    expect(stops()).toBe(0)
    await escape()
    expect(stops()).toBe(1)
  })
})
