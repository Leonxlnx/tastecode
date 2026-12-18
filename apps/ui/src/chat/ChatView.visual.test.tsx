// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Which rows were drawn (by item id), counted as the chat's parts are called. */
const drawn = vi.hoisted(() => new Map<string, number>())
const count = (id: string) => drawn.set(id, (drawn.get(id) ?? 0) + 1)
/** The host the chat store listens to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: () => {},
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
// The chat box, the error row, hints and the running mark aren't what's measured (and need
// a browser's popovers and workers).
vi.mock('../Composer', () => ({ Composer: () => null }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => {
    count(`md:${text.slice(0, 2)}`)
    return <p>{text}</p>
  },
}))
// The answer's row as it arrives, every batch (smooth.tsx reveals it over frames; not measured here).
vi.mock('./smooth', async () => {
  const { useContext } = await import('react')
  const { VisualAnswer } = await import('./visualKit')
  return {
    SayRow: function Said({ item }: { item: { id: string } }) {
      const answer = useContext(VisualAnswer)
      return <p data-said={item.id}>{answer === undefined ? 'open' : `answered: ${answer}`}</p>
    },
  }
})
vi.mock('./items', async (original) => {
  const items = await original<typeof import('./items')>()
  return {
    ...items,
    Steps: ({ items: steps }: { items: ChatItem[] }) => {
      count(steps[0]!.id)
      return <div />
    },
    UserMessage: ({ item }: { item: ChatItem }) => {
      count(item.id)
      return <div />
    },
    Turn: ({ item }: { item: ChatItem }) => {
      count(item.id)
      return <div />
    },
  }
})

const { ChatView } = await import('./ChatView')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))

const CHOICES = '```visual\n{"type":"choices","items":["Fix it","Leave it"]}\n```'

let root: Root | null = null

beforeEach(async () => {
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
  await tell({
    type: 'chat.history',
    chat: 'c1',
    items: [
      { id: 'u1', kind: 'user', at: 0, parts: [{ text: 'What next?' }] },
      { id: 'x1', kind: 'text', text: `Two ways.\n\n${CHOICES}` },
      { id: 'turn1', kind: 'turn', state: 'done', ms: 1000, files: [] } as unknown as ChatItem,
      { id: 'u2', kind: 'user', at: 0, parts: [{ text: 'Leave it' }] },
      { id: 'x2', kind: 'text', text: `Again.\n\n${CHOICES}` },
      { id: 'turn2', kind: 'turn', state: 'done', ms: 1000, files: [] } as unknown as ChatItem,
    ],
    info: { setup: {}, tasks: [] },
  })
  const box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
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
})

afterEach(async () => {
  await act(() => root?.unmount())
  root = null
})

describe("a reply's visual and what you said after it", () => {
  it('tells an answered reply your next words and leaves the newest open', () => {
    expect(document.querySelector('[data-said="x1"]')?.textContent).toBe('answered: Leave it')
    expect(document.querySelector('[data-said="x2"]')?.textContent).toBe('open')
  })
})
