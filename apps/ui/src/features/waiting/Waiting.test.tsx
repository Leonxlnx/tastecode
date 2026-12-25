// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { FleetState } from '@harness/contracts'
import type { ChatItem, ChatSummary, ChatWaiting } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => {
  let chats: unknown[] = []
  const listeners = new Set<() => void>()
  return {
    data: { items: [] as unknown[], info: null, loaded: true },
    /** The conversations of helpers, by their ids in the window. */
    talks: {} as Record<string, { items: unknown[]; info: null; loaded: boolean }>,
    openChat: vi.fn(),
    answerAsk: vi.fn(),
    question: { pick: vi.fn(), send: vi.fn(), skip: vi.fn() },
    setChats(next: unknown[]) {
      chats = next
      for (const listener of listeners) listener()
    },
    chats: () => chats,
    listeners,
  }
})
const fleet = vi.hoisted(() => {
  let state: unknown = null
  const listeners = new Set<() => void>()
  return {
    act: vi.fn(async () => ({})),
    state: () => state,
    set(next: unknown) {
      state = next
      for (const listener of listeners) listener()
    },
    listeners,
  }
})
vi.mock('../../chat/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    openChat: store.openChat,
    useChats: () =>
      useSyncExternalStore((listener) => {
        store.listeners.add(listener)
        return () => store.listeners.delete(listener)
      }, store.chats),
    useChat: (id: string | null) => store.talks[id ?? ''] ?? store.data,
    answerAsk: store.answerAsk,
  }
})
// The chat's own cards, as stand-ins that say which one is drawn and answer the way they do.
vi.mock('../../chat/items', () => ({
  Steps: ({ chat, items }: { chat: string; items: { id: string }[] }) => (
    <button data-card="ask" onClick={() => store.answerAsk(chat, items[0]!.id, true)}>
      Allow
    </button>
  ),
  Question: ({ item, keys }: { item: { id: string }; keys?: { current: unknown } }) => {
    if (keys) keys.current = store.question
    return <div data-card="question">{item.id}</div>
  },
}))
vi.mock('../../chat/PlanCard', () => ({
  PlanCard: ({ item }: { item: { id: string } }) => <div data-card="plan">{item.id}</div>,
}))
vi.mock('../subagents/store', async () => {
  const { talkId } = await import('../subagents/talk')
  return {
    useHelpers: (chat: string) => [
      { item: 'subagent-1', at: 1, transcript: 'live', chat },
      { item: 'subagent-2', at: 1, transcript: 'live', chat, asking: 'child-9' },
    ],
    useHelperTalk: (chat: string, item: string, _open: boolean, _kept: string, asking?: string) =>
      talkId(chat, item, asking),
  }
})
vi.mock('../fleet/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useFleet: () =>
      useSyncExternalStore((listener) => {
        fleet.listeners.add(listener)
        return () => fleet.listeners.delete(listener)
      }, fleet.state),
    fleetAction: fleet.act,
  }
})
vi.mock('../../styles/chat.css', () => ({}))

const { Waiting } = await import('./Waiting')
const { WAITING_WORDS, fleetAsks, rowOf, waitingCount, waitingOf } = await import('./items')
const { isWaitingKey } = await import('./keys')

const waits = (...items: [ChatWaiting['kind'], string, number][]): ChatWaiting[] =>
  items.map(([kind, id, since]) => ({ kind, id, text: `${kind} ${id}`, since }))

const chat = (id: string, cwd: string, waiting?: ChatWaiting[]): ChatSummary =>
  ({
    id,
    title: `Chat ${id}`,
    cwd,
    agent: 'codex',
    created: 1,
    updated: 1,
    state: waiting ? 'waiting' : 'idle',
    unread: false,
    ...(waiting ? { waiting } : {}),
  }) as ChatSummary

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {} })

let root: Root
let page: HTMLElement
const onOpen = vi.fn()
const onClose = vi.fn()

async function draw() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  await act(async () => root.render(<Waiting active onOpen={onOpen} onClose={onClose} />))
}
const rows = () => [...page.querySelectorAll<HTMLElement>('[data-row]')]
const picked = () => page.querySelector<HTMLElement>('section[data-on]')?.dataset['key']
const press = (
  key: string,
  target: Element = page.querySelector('[data-on] > [data-row]') ?? page,
  more: KeyboardEventInit = {},
) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }),
    )
  })

beforeEach(() => {
  store.setChats([
    chat('c1', 'E:/work/app', waits(['approval', 'a1', 30])),
    chat('c2', 'E:/work/site', waits(['question', 'q1', 10], ['plan', 'plan:t1', 40])),
    chat('c3', 'E:/work/app'),
  ])
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.clearAllMocks()
  fleet.set(null)
})

describe('a step between devices', () => {
  const step = (id: string, state: string, createdAt: number) => ({
    id,
    runId: 'r1',
    name: `Step ${id}`,
    peerId: 'p1',
    peerName: 'Mac mini',
    projectPath: '/w/app',
    targetId: 't1',
    kind: 'check',
    detail: 'pnpm test',
    direction: 'incoming',
    state,
    base: 'a1b2c3d4',
    snapshotId: 's1',
    files: [],
    bytes: 0,
    createdAt,
    updatedAt: createdAt,
    output: '',
    step: 0,
  })
  const state = (...jobs: unknown[]) =>
    ({ name: 'This Mac', peers: [], shares: [], jobs }) as unknown as FleetState
  const cards = () =>
    [...page.querySelectorAll<HTMLElement>('[data-job]')].map((one) => one.dataset['job'])

  it('waits here only while it is yours to answer, oldest first', async () => {
    await draw()
    const now = state(step('b', 'approval', 2), step('a', 'approval', 1), step('c', 'waiting', 0))
    expect(fleetAsks(now).map((one) => one.id)).toEqual(['a', 'b'])
    expect(fleetAsks(null)).toEqual([])
    expect(waitingCount([])).toBe(0)
    expect(waitingCount([], now)).toBe(2)
  })

  it('stands under the chats, and none of the page’s keys answer anything from in it', async () => {
    await draw()
    await act(async () => fleet.set(state(step('a', 'approval', 1))))
    expect(cards()).toEqual(['a'])
    const allow = page.querySelector<HTMLElement>('[data-job] [data-ink]')!
    allow.focus()
    await new Promise((done) => setTimeout(done, 450))
    await press('a', allow)
    await press('d', allow)
    expect(store.answerAsk).not.toHaveBeenCalled()
    expect(store.question.send).not.toHaveBeenCalled()
    expect(fleet.act).not.toHaveBeenCalled()
    await act(async () => allow.click())
    expect(fleet.act).toHaveBeenCalledWith({ op: 'decide', id: 'a', allow: true })
    await press('Escape', allow)
    expect(onClose).toHaveBeenCalled()
  })

  it('is what waits when no chat does, and leaves the page its keys once answered', async () => {
    store.setChats([])
    fleet.set(state(step('a', 'approval', 1)))
    await draw()
    expect(page.textContent).not.toContain(WAITING_WORDS.empty)
    page.querySelector<HTMLElement>('[data-job] [data-ink]')!.focus()
    await act(async () => fleet.set(state(step('a', 'running', 1))))
    expect(page.textContent).toContain(WAITING_WORDS.empty)
    expect(page.contains(document.activeElement)).toBe(true)
  })

  it('takes no focus from a chat’s card as it comes in', async () => {
    store.setChats([chat('c1', '', waits(['approval', 'a1', 1]))])
    store.data.items = [{ id: 'ask:a1', kind: 'tool', tool: 'run', state: 'asking', title: 'Run' }]
    await draw()
    const allow = page.querySelector<HTMLElement>('[data-card="ask"]')!
    allow.focus()
    await act(async () => fleet.set(state(step('a', 'approval', 1))))
    expect(document.activeElement).toBe(allow)
    store.data.items = []
  })
})

describe('Waiting', () => {
  it('lists everything that waits across the chats, oldest first, with its chat and project', async () => {
    await draw()
    expect(rows().map((row) => row.querySelector('.yl-pr__title')?.textContent)).toEqual([
      'question q1',
      'approval a1',
      'plan plan:t1',
    ])
    expect(rows()[1]!.querySelector('.yl-pr__repo')?.textContent).toBe('Chat c1 · app')
    expect(rows()[1]!.querySelector('.yl-pr__word')?.textContent).toBe(WAITING_WORDS.approval)
    // The first is picked, with its chat's own card, its chat read to answer through it.
    expect(picked()).toBe('c2:q1')
    expect(store.openChat).toHaveBeenCalledWith('c2')
  })

  it('moves with the arrows and j k, opens the chat with Enter, closes with Escape', async () => {
    await draw()
    await press('ArrowDown')
    expect(picked()).toBe('c1:a1')
    await press('j')
    expect(picked()).toBe('c2:plan:t1')
    await press('k')
    expect(picked()).toBe('c1:a1')
    await press('ArrowUp')
    expect(picked()).toBe('c2:q1')
    await press('Enter')
    expect(onOpen).toHaveBeenCalledWith('c2')
    await press('Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('answers with the chat’s own card, for the right chat and row', async () => {
    store.data = {
      items: [{ id: 'ask:a1', kind: 'tool', tool: 'run', title: 'Run', state: 'asking' }],
      info: null,
      loaded: true,
    }
    await draw()
    await press('ArrowDown')
    const allow = page.querySelector<HTMLElement>('[data-card="ask"]')!
    await act(async () => allow.click())
    expect(store.answerAsk).toHaveBeenCalledWith('c1', 'ask:a1', true)
    store.data = { items: [], info: null, loaded: true }
  })

  it('answers a helper in its own conversation, not in the chat it works for', async () => {
    const helper = {
      id: 'helper:subagent-1',
      kind: 'approval' as const,
      text: 'Beans: Count the beans',
      helper: 'subagent-1',
      since: 5,
    }
    store.setChats([{ ...chat('c1', 'E:/work/app', [helper]), state: 'running' }])
    const asks = (id: string) => ({ id, kind: 'tool', tool: 'run', title: 'Run', state: 'asking' })
    // A step of the chat asks nothing here: the ask is the helper's.
    store.talks = {
      'helper:c1:subagent-1': { items: [asks('ask:x')], info: null, loaded: true },
    }
    await draw()
    expect(rows().map((row) => row.querySelector('.yl-pr__title')?.textContent)).toEqual([
      'Beans: Count the beans',
    ])
    expect(rows()[0]!.querySelector('.yl-pr__repo')?.textContent).toBe('Chat c1 · app')
    const allow = page.querySelector<HTMLElement>('[data-card="ask"]')!
    await act(async () => allow.click())
    expect(store.answerAsk).toHaveBeenCalledWith('helper:c1:subagent-1', 'ask:x', true)
    store.talks = {}
  })

  it('answers a helper of a helper in the conversation that asks', async () => {
    const helper = {
      id: 'helper:subagent-2',
      kind: 'approval' as const,
      text: 'Outer: Tidy up',
      helper: 'subagent-2',
      since: 5,
    }
    store.setChats([{ ...chat('c1', 'E:/work/app', [helper]), state: 'running' }])
    const row = { id: 'ask:x', kind: 'tool', tool: 'run', title: 'Run', state: 'asking' }
    store.talks = {
      'helper:c1:subagent-2': { items: [], info: null, loaded: true },
      'helper:c1:subagent-2:child-9': { items: [row], info: null, loaded: true },
    }
    await draw()
    await act(async () => page.querySelector<HTMLElement>('[data-card="ask"]')!.click())
    expect(store.answerAsk).toHaveBeenCalledWith('helper:c1:subagent-2:child-9', 'ask:x', true)
    store.talks = {}
  })

  it('takes an item answered elsewhere off at once, and picks the one in its place', async () => {
    await draw()
    await press('ArrowDown')
    expect(picked()).toBe('c1:a1')
    await act(async () =>
      store.setChats([
        chat('c1', 'E:/work/app'),
        chat('c2', 'E:/work/site', waits(['question', 'q1', 10], ['plan', 'plan:t1', 40])),
      ]),
    )
    expect(rows()).toHaveLength(2)
    expect(picked()).toBe('c2:plan:t1')
  })

  it('says so when nothing waits', async () => {
    store.setChats([chat('c3', 'E:/work/app')])
    await draw()
    expect(rows()).toHaveLength(0)
    expect(page.textContent).toContain(WAITING_WORDS.empty)
  })
})

describe('answering from the keyboard', () => {
  const ask = (id: string, over = {}) => ({
    id: `ask:${id}`,
    kind: 'tool',
    tool: 'run',
    title: 'Run',
    state: 'asking',
    ...over,
  })
  const hold = (...items: unknown[]) => {
    store.data = { items, info: null, loaded: true }
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] })
    store.setChats([
      chat('c1', 'E:/work/app', waits(['approval', 'a1', 10])),
      chat('c2', 'E:/work/site', waits(['approval', 'a2', 20])),
      chat('c3', 'E:/work/docs', waits(['question', 'q1', 30])),
    ])
  })
  afterEach(() => {
    vi.useRealTimers()
    hold()
  })
  /** The card has been up long enough to have been seen. */
  const look = () => vi.advanceTimersByTime(1000)

  it('allows, always allows and denies the ask shown', async () => {
    hold(ask('a1', { always: 'Always allow' }))
    await draw()
    look()
    await press('a')
    expect(store.answerAsk).toHaveBeenLastCalledWith('c1', 'ask:a1', true)
    await press('A', undefined, { shiftKey: true })
    expect(store.answerAsk).toHaveBeenLastCalledWith('c1', 'ask:a1', true, { always: true })
    await press('d')
    expect(store.answerAsk).toHaveBeenLastCalledWith('c1', 'ask:a1', false)
    expect(store.answerAsk).toHaveBeenCalledTimes(3)
  })

  it('offers Always only where the ask does, and answers nothing before the ask is shown', async () => {
    hold(ask('a1'))
    await draw()
    look()
    await press('A', undefined, { shiftKey: true })
    expect(store.answerAsk).not.toHaveBeenCalled()
    hold()
    await press('ArrowDown')
    look()
    await press('a')
    expect(store.answerAsk).not.toHaveBeenCalled()
  })

  it('never answers the next ask with a held key or the second half of a double press', async () => {
    hold(ask('a1'), ask('a2'))
    await draw()
    look()
    await press('a', undefined, { repeat: true })
    expect(store.answerAsk).not.toHaveBeenCalled()
    await press('a')
    expect(store.answerAsk).toHaveBeenCalledTimes(1)
    // The one answered goes; the next takes its place under the same finger.
    await act(async () =>
      store.setChats([chat('c2', 'E:/work/site', waits(['approval', 'a2', 20]))]),
    )
    expect(picked()).toBe('c2:a2')
    await press('a')
    expect(store.answerAsk).toHaveBeenCalledTimes(1)
    look()
    await press('a')
    expect(store.answerAsk).toHaveBeenLastCalledWith('c2', 'ask:a2', true)
  })

  /** As a real press: the key goes to what has the focus. */
  const type = (key: string, more?: KeyboardEventInit) => press(key, document.activeElement!, more)

  it('answers one after the other, and still hears the keys once nothing waits', async () => {
    hold(ask('a1'), ask('a2'))
    await draw()
    look()
    await type('a')
    expect(store.answerAsk).toHaveBeenLastCalledWith('c1', 'ask:a1', true)
    await act(async () =>
      store.setChats([chat('c2', 'E:/work/site', waits(['approval', 'a2', 20]))]),
    )
    look()
    await type('d')
    expect(store.answerAsk).toHaveBeenLastCalledWith('c2', 'ask:a2', false)
    await act(async () => store.setChats([chat('c2', 'E:/work/site')]))
    await type('Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  /** A question first, whose one choice a digit sends; then the next chat's command. */
  const asked = async () => {
    store.setChats([
      chat('c1', 'E:/work/docs', waits(['question', 'q1', 10])),
      chat('c2', 'E:/work/site', waits(['approval', 'a2', 20])),
    ])
    hold(
      { id: 'q:q1', kind: 'question', questions: [], state: 'open' },
      ask('a2', { always: 'Always allow' }),
    )
    await draw()
    look()
  }
  const answered = () =>
    act(async () => store.setChats([chat('c2', 'E:/work/site', waits(['approval', 'a2', 20]))]))

  it('does not allow the next chat’s command with the A that follows a digit', async () => {
    await asked()
    await type('1')
    expect(store.question.pick).toHaveBeenCalledExactlyOnceWith(0)
    // Its answer was sent with the digit: the A meant to send it finds the next card.
    await answered()
    expect(picked()).toBe('c2:a2')
    vi.advanceTimersByTime(1400)
    await type('A', { shiftKey: true })
    expect(store.answerAsk).not.toHaveBeenCalled()
    // It was the one press: the next is meant for the card that is up.
    await type('a')
    expect(store.answerAsk).toHaveBeenCalledExactlyOnceWith('c2', 'ask:a2', true)
  })

  it('takes an A for the next card once that was up for a while, or was gone to', async () => {
    await asked()
    await type('1')
    await answered()
    vi.advanceTimersByTime(4000)
    await type('a')
    expect(store.answerAsk).toHaveBeenCalledTimes(1)
    act(() => root.unmount())
    await asked()
    await type('1')
    await type('ArrowDown')
    look()
    await type('a')
    expect(store.answerAsk).toHaveBeenCalledTimes(2)
  })

  it('takes an A for the next card after one that sent the answer', async () => {
    await asked()
    await type('1')
    await type('a')
    expect(store.question.send).toHaveBeenCalledTimes(1)
    await answered()
    look()
    await type('a')
    expect(store.answerAsk).toHaveBeenCalledTimes(1)
  })

  it('leaves the focus where someone types, or in another pane, as a row goes', async () => {
    const other = document.createElement('button')
    document.body.append(other)
    await draw()
    other.focus()
    await act(async () =>
      store.setChats([
        chat('c2', 'E:/work/site', waits(['approval', 'a2', 20])),
        chat('c3', 'E:/work/docs', waits(['question', 'q1', 30])),
      ]),
    )
    expect(picked()).toBe('c2:a2')
    expect(document.activeElement).toBe(other)
  })

  it('takes a digit typed with Shift, as a French keyboard does', async () => {
    hold({ id: 'q:q1', kind: 'question', questions: [], state: 'open' })
    await draw()
    await type('ArrowUp')
    look()
    await type('3', { shiftKey: true })
    expect(store.question.pick).toHaveBeenCalledExactlyOnceWith(2)
    await type('A', { shiftKey: true })
    await type('S', { shiftKey: true })
    expect(store.question.send).not.toHaveBeenCalled()
    expect(store.question.skip).not.toHaveBeenCalled()
  })

  it('picks, sends and skips a question, and leaves typing alone', async () => {
    hold({ id: 'q:q1', kind: 'question', questions: [], state: 'open' })
    await draw()
    await press('ArrowUp')
    expect(picked()).toBe('c3:q1')
    look()
    await press('2')
    expect(store.question.pick).toHaveBeenCalledExactlyOnceWith(1)
    await press('a')
    expect(store.question.send).toHaveBeenCalledTimes(1)
    await press('s')
    expect(store.question.skip).toHaveBeenCalledTimes(1)
    const box = document.createElement('textarea')
    page.querySelector('.yl-waiting__card')!.append(box)
    await press('1', box)
    await press('s', box)
    expect(store.question.pick).toHaveBeenCalledTimes(1)
    expect(store.question.skip).toHaveBeenCalledTimes(1)
    expect(store.answerAsk).not.toHaveBeenCalled()
  })
})

describe('the list (items.ts)', () => {
  it('never lists an item twice, and leaves out side chats', () => {
    const twice = waits(['approval', 'a1', 1], ['approval', 'a1', 1])
    const side = {
      ...chat('s1', ''),
      kind: 'side',
      waiting: waits(['approval', 'b1', 2]),
    } as ChatSummary
    expect(waitingOf([chat('c1', '', twice), side]).map((one) => one.key)).toEqual(['c1:a1'])
  })

  it('finds the chat’s own row for each kind', () => {
    const items = [
      { id: 'u1', kind: 'user', parts: [], at: 1 },
      { id: 'step-1', kind: 'tool', tool: 'run', title: 'Run', state: 'asking' },
      { id: 'q:q1', kind: 'question', questions: [], state: 'open' },
      { id: 'm1', kind: 'text', text: 'The plan', plan: 'native' },
    ] as unknown as ChatItem[]
    const of = (kind: ChatWaiting['kind'], id: string) =>
      rowOf(items, { item: { kind, id, text: '', since: 0 }, nth: 0 })?.id
    expect(of('approval', 'a1')).toBe('step-1')
    expect(of('question', 'q1')).toBe('q:q1')
    expect(of('plan', 'plan:t1')).toBe('m1')
    // Something said after the plan: it waits no more.
    expect(
      rowOf([...items, { id: 'u2', kind: 'user', parts: [], at: 2 } as unknown as ChatItem], {
        item: { kind: 'plan', id: 'plan:t1', text: '', since: 0 },
        nth: 0,
      }),
    ).toBeUndefined()
  })

  it('the key is Ctrl+Shift+A (not Ctrl+I, which is Chat info)', () => {
    const key = (over: Partial<KeyboardEvent>) =>
      isWaitingKey({
        key: 'a',
        code: 'KeyA',
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        ...over,
      })
    const mac = navigator.userAgent.includes('Mac')
    expect(
      key(mac ? { metaKey: true, shiftKey: true } : { ctrlKey: true, shiftKey: true, key: 'A' }),
    ).toBe(true)
    expect(key(mac ? { metaKey: true } : { ctrlKey: true })).toBe(false)
    expect(key({ key: 'i', code: 'KeyI', ctrlKey: true, metaKey: true })).toBe(false)
  })
})
