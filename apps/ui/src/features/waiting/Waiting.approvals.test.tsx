// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatSummary, ChatWaiting } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMirror } from '../../engine/chat/mirror'
import { createWaiting } from '../../engine/chat/waiting'
import type { DomainEvent } from '../../engine/core/dev'

const store = vi.hoisted(() => {
  let chats: unknown[] = []
  const listeners = new Set<() => void>()
  return {
    byChat: {} as Record<string, { items: unknown[]; info: null; loaded: boolean }>,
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

vi.mock('../../chat/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    openChat: store.openChat,
    useChats: () =>
      useSyncExternalStore((listener) => {
        store.listeners.add(listener)
        return () => store.listeners.delete(listener)
      }, store.chats),
    useChat: (id: string | null) =>
      store.byChat[id ?? ''] ?? { items: [], info: null, loaded: true },
    answerAsk: store.answerAsk,
  }
})

vi.mock('../../chat/items', () => ({
  Steps: ({ chat, items }: { chat: string; items: { id: string; detail?: string }[] }) => (
    <button
      data-card="ask"
      data-item={items[0]!.id}
      onClick={() => store.answerAsk(chat, items[0]!.id, true)}
    >
      Allow {items[0]!.detail ?? items[0]!.id}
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
vi.mock('../subagents/store', () => ({
  useHelpers: () => [],
  useHelperTalk: (chat: string, item: string) => `helper:${chat}:${item}`,
}))
vi.mock('../../styles/chat.css', () => ({}))

const { Waiting } = await import('./Waiting')
const { rowOf, waitingOf } = await import('./items')

const SETUP = { agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'ask' } as const

const waits = (...items: [ChatWaiting['kind'], string, number][]): ChatWaiting[] =>
  items.map(([kind, id, since]) => ({ kind, id, text: `${kind} ${id}`, since }))

const chatSummary = (id: string, cwd: string, waiting?: ChatWaiting[]): ChatSummary =>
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

const picked = () => page.querySelector<HTMLElement>('section[data-on]')?.dataset['key']

const clickWith = (target: Element, detail: number, withPointerDown = false) =>
  act(async () => {
    if (withPointerDown) {
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    }
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }))
  })

describe('S013: Waiting guards pointer clicks after automatic replacement', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] })
    store.byChat = {
      c1: {
        items: [
          {
            id: 'ask:a1',
            kind: 'tool',
            tool: 'run',
            title: 'Run',
            detail: 'echo 1',
            state: 'asking',
          },
        ],
        info: null,
        loaded: true,
      },
      c2: {
        items: [
          {
            id: 'ask:a2',
            kind: 'tool',
            tool: 'run',
            title: 'Run',
            detail: 'rm -rf /tmp/x',
            state: 'asking',
          },
        ],
        info: null,
        loaded: true,
      },
    }
    store.setChats([
      chatSummary('c1', '/w/app', waits(['approval', 'a1', 10])),
      chatSummary('c2', '/w/site', waits(['approval', 'a2', 20])),
    ])
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
    vi.useRealTimers()
    vi.clearAllMocks()
    store.byChat = {}
  })

  it('ignores the second click of a double click after c1 is replaced by c2', async () => {
    await draw()
    expect(picked()).toBe('c1:a1')

    // First click answers c1:a1.
    const firstAllow = page.querySelector<HTMLElement>('[data-card="ask"]')!
    await clickWith(firstAllow, 1, true)
    expect(store.answerAsk).toHaveBeenCalledExactlyOnceWith('c1', 'ask:a1', true)

    // c1:a1 leaves and c2:a2 automatically takes its place.
    await act(async () => {
      store.setChats([chatSummary('c2', '/w/site', waits(['approval', 'a2', 20]))])
    })
    expect(picked()).toBe('c2:a2')

    // 45 ms later, the second click (detail=2) lands on c2's Allow button.
    vi.advanceTimersByTime(45)
    const secondAllow = page.querySelector<HTMLElement>('[data-card="ask"]')!
    await clickWith(secondAllow, 2, true)
    expect(store.answerAsk).toHaveBeenCalledTimes(1)

    // Even if the browser resets detail to 1 on the new element, it is still blocked within 500 ms.
    vi.advanceTimersByTime(100)
    await clickWith(secondAllow, 1, true)
    expect(store.answerAsk).toHaveBeenCalledTimes(1)

    // Once the guard interval elapses, clicking Allow approves c2:a2.
    vi.advanceTimersByTime(400)
    await clickWith(secondAllow, 1, true)
    expect(store.answerAsk).toHaveBeenCalledTimes(2)
    expect(store.answerAsk).toHaveBeenLastCalledWith('c2', 'ask:a2', true)
  })

  it('guards pointer click when the first request ends elsewhere, while keeping keyboard activation available', async () => {
    await draw()
    expect(picked()).toBe('c1:a1')

    // c1:a1 ends on the phone without clicking in Waiting.
    await act(async () => {
      store.setChats([chatSummary('c2', '/w/site', waits(['approval', 'a2', 20]))])
    })
    expect(picked()).toBe('c2:a2')

    // A pointer click 40 ms later is blocked (even with detail=0 + mousedown).
    vi.advanceTimersByTime(40)
    const allow = page.querySelector<HTMLElement>('[data-card="ask"]')!
    await clickWith(allow, 0, true)
    expect(store.answerAsk).not.toHaveBeenCalled()

    // Open chat remains clickable right away.
    const openBtn = page.querySelector<HTMLElement>('.yl-waiting__open button')!
    await clickWith(openBtn, 1, true)
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('c2')

    // Keyboard activation (keydown + click detail=0) stays available immediately.
    await act(async () => {
      allow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      allow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }))
    })
    expect(store.answerAsk).toHaveBeenCalledExactlyOnceWith('c2', 'ask:a2', true)
  })

  it('allows immediate pointer click after the user manually navigates to another row', async () => {
    await draw()
    expect(picked()).toBe('c1:a1')

    const rows = [...page.querySelectorAll<HTMLElement>('[data-row]')]
    await clickWith(rows[1]!, 1, true)
    expect(picked()).toBe('c2:a2')

    const allow = page.querySelector<HTMLElement>('[data-card="ask"]')!
    await clickWith(allow, 1, true)
    expect(store.answerAsk).toHaveBeenCalledExactlyOnceWith('c2', 'ask:a2', true)
  })
})

describe('Waiting pairing: each approval entry matches its own tool row', () => {
  const feed = (
    mirror: ChatMirror,
    waiting: ReturnType<typeof createWaiting>,
    events: DomainEvent[],
  ) => {
    let seq = 1
    for (const event of events) {
      mirror.apply(event, seq++)
      waiting.heard('t1', event)
    }
  }

  it('pairs reversed concurrent command approvals with their exact rows', () => {
    const mirror = new ChatMirror({ cwd: '/w/app', setup: SETUP, now: () => 1000 })
    const waiting = createWaiting({ cwdOf: () => '/w/app' })

    feed(mirror, waiting, [
      {
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: 't1', status: 'running', createdAt: 1000 },
      },
      {
        type: 'item.started',
        item: {
          id: 'tool1',
          turnId: 'turn-1',
          type: 'command',
          status: 'started',
          command: 'npm test',
          createdAt: 1001,
        },
      },
      {
        type: 'item.started',
        item: {
          id: 'tool2',
          turnId: 'turn-1',
          type: 'command',
          status: 'started',
          command: 'npm run build',
          createdAt: 1002,
        },
      },
      // Requests arrive in reverse order of the transcript rows.
      {
        type: 'approval.requested',
        request: { id: 'a2', kind: 'command', command: 'npm run build', createdAt: 1010 },
      },
      {
        type: 'approval.requested',
        request: { id: 'a1', kind: 'command', command: 'npm test', createdAt: 1020 },
      },
    ])

    const list = waitingOf([chatSummary('c1', '/w/app', waiting.of('t1'))])
    expect(list.map((e) => [e.item.id, e.item.text])).toEqual([
      ['a2', 'npm run build'],
      ['a1', 'npm test'],
    ])

    const items = mirror.history().items
    const rowForA2 = rowOf(items, list[0]!)
    const rowForA1 = rowOf(items, list[1]!)
    expect(rowForA2?.id).toBe('tool2')
    expect(rowForA2?.kind === 'tool' && rowForA2.detail).toBe('npm run build')
    expect(mirror.approvalOf(rowForA2!.id)).toBe('a2')

    expect(rowForA1?.id).toBe('tool1')
    expect(rowForA1?.kind === 'tool' && rowForA1.detail).toBe('npm test')
    expect(mirror.approvalOf(rowForA1!.id)).toBe('a1')
  })

  it('pairs step-backed approvals accurately when a standalone ask: row precedes them', () => {
    const mirror = new ChatMirror({ cwd: '/w/app', setup: SETUP, now: () => 2000 })
    const waiting = createWaiting({ cwdOf: () => '/w/app' })

    feed(mirror, waiting, [
      {
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: 't1', status: 'running', createdAt: 2000 },
      },
      // Standalone approval (e.g. an app-ask or standalone edit approval) -> ask:one
      {
        type: 'approval.requested',
        request: {
          id: 'app-ask-1',
          kind: 'permissions',
          reason: 'Save daily schedule',
          createdAt: 2001,
        },
      },
      {
        type: 'item.started',
        item: {
          id: 'step-two',
          turnId: 'turn-1',
          type: 'command',
          status: 'started',
          command: 'git status',
          createdAt: 2002,
        },
      },
      {
        type: 'item.started',
        item: {
          id: 'step-three',
          turnId: 'turn-1',
          type: 'command',
          status: 'started',
          command: 'git diff',
          createdAt: 2003,
        },
      },
      {
        type: 'approval.requested',
        request: { id: 'two', kind: 'command', command: 'git status', createdAt: 2004 },
      },
      {
        type: 'approval.requested',
        request: { id: 'three', kind: 'command', command: 'git diff', createdAt: 2005 },
      },
    ])

    const list = waitingOf([chatSummary('c1', '/w/app', waiting.of('t1'))])
    const items = mirror.history().items
    const [first, second, third] = list
    expect(rowOf(items, first!)?.id).toBe('ask:app-ask-1')
    expect(rowOf(items, second!)?.id).toBe('step-two')
    expect(mirror.approvalOf('step-two')).toBe('two')
    expect(rowOf(items, third!)?.id).toBe('step-three')
    expect(mirror.approvalOf('step-three')).toBe('three')

    // A request whose row has not arrived yet never falls back to another command's row.
    expect(
      rowOf(items, {
        item: { id: 'not-here-yet', kind: 'approval', text: 'npm run deploy', since: 2006 },
        nth: 3,
      }),
    ).toBeUndefined()
  })
})
