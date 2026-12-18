// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, ChatSummary, ChatWaiting } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => {
  let chats: unknown[] = []
  const listeners = new Set<() => void>()
  return {
    data: { items: [] as unknown[], info: null, loaded: true },
    openChat: vi.fn(),
    answerAsk: vi.fn(),
    setChats(next: unknown[]) {
      chats = next
      for (const listener of listeners) listener()
    },
    chats: () => chats,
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
    useChat: () => store.data,
  }
})
// The chat's own cards, as stand-ins that say which one is drawn and answer the way they do.
vi.mock('../../chat/items', () => ({
  Steps: ({ chat, items }: { chat: string; items: { id: string }[] }) => (
    <button data-card="ask" onClick={() => store.answerAsk(chat, items[0]!.id, true)}>
      Allow
    </button>
  ),
  Question: ({ item }: { item: { id: string } }) => <div data-card="question">{item.id}</div>,
}))
vi.mock('../../chat/PlanCard', () => ({
  PlanCard: ({ item }: { item: { id: string } }) => <div data-card="plan">{item.id}</div>,
}))
vi.mock('../../styles/chat.css', () => ({}))

const { Waiting } = await import('./Waiting')
const { WAITING_WORDS, rowOf, waitingOf } = await import('./items')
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
) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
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
