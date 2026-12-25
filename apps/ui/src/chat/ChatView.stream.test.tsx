// @vitest-environment happy-dom
// What one more piece of a streaming answer costs in a long chat.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
/** Which rows were drawn again, by their item. */
const drawn = vi.hoisted(() => [] as string[])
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
vi.mock('./smooth', () => ({
  SayRow: ({ item }: { item: { id: string; text: string } }) => {
    drawn.push(item.id)
    return <p data-item={item.id}>{item.text}</p>
  },
}))
vi.mock('./items', async (original) => {
  const items = await original<typeof import('./items')>()
  const count =
    <P extends object>(name: string, Row: (props: P) => unknown) =>
    (props: P) => {
      drawn.push(name)
      return Row(props) as never
    }
  return {
    ...items,
    UserMessage: count('user', items.UserMessage),
    Turn: count('turn', items.Turn),
    Work: count('work', items.Work),
  }
})

const { ChatView } = await import('./ChatView')
const { stalls } = await import('./reveal-clock')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
const turn = (n: number): ChatItem[] => [
  { id: `u${n}`, kind: 'user', at: 0, parts: [{ text: `ask ${n}` }] },
  {
    id: `r${n}`,
    kind: 'tool',
    tool: 'run',
    name: 'command',
    title: 'Run',
    detail: 'ls',
    state: 'done',
  },
  { id: `x${n}`, kind: 'text', text: `answer ${n}` },
  { id: `turn:t${n}`, kind: 'turn', state: 'done', ms: 1000, files: [] },
]

let root: Root | null = null
let page: HTMLDivElement
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  page.remove()
})

const nothing = () => {}
const draw = (active: boolean, leaving = false) =>
  act(() =>
    root!.render(
      <ChatView
        id="c1"
        active={active}
        leaving={leaving}
        onInfo={nothing}
        onChanges={nothing}
        onNew={nothing}
        onFork={nothing}
      />,
    ),
  )
const list = (state: 'idle' | 'running') =>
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
  })
const piece = (text: string) =>
  tell({ type: 'chat.events', chat: 'c1', events: [{ add: 'x99', text }] })
const answer = () => page.querySelector('[data-item="x99"]')!.textContent

describe('an answer that streams in a tab out of sight', () => {
  beforeEach(async () => {
    stalls.at = Number.NEGATIVE_INFINITY
    await list('running')
    await tell({
      type: 'chat.history',
      chat: 'c1',
      items: [
        ...turn(1),
        { id: 'u99', kind: 'user', at: 0, parts: [{ text: 'And now?' }] },
        { id: 'x99', kind: 'text', text: 'So', live: true },
      ],
      info: { setup: {}, tasks: [] },
    })
    await draw(true)
    await piece(' it')
    sent.length = 0
    await draw(false)
    drawn.length = 0
  })

  it('draws nothing for its pieces, and all of them at once when the tab is back', async () => {
    for (let n = 0; n < 10; n++) await piece(` ${n}`)
    expect(drawn).toEqual([])
    expect(page.querySelector('.yl-now')).not.toBeNull()
    expect(page.querySelector('.yl-now .yl-run')).toBeNull()
    expect(answer()).toBe('So it')
    expect(stalls.at).toBe(Number.NEGATIVE_INFINITY)
    await draw(true)
    expect(answer()).toBe('So it 0 1 2 3 4 5 6 7 8 9')
    expect(page.querySelector('.yl-now .yl-run')).not.toBeNull()
    // Shown at once, not revealed as if it had just arrived.
    expect(stalls.at).toBeGreaterThan(0)
    drawn.length = 0
    await piece(' and on')
    expect(answer()).toBe('So it 0 1 2 3 4 5 6 7 8 9 and on')
    expect(drawn).toEqual(['x99'])
  })

  it('is told to the server as out of sight by the tab just left', () => {
    expect(sent).toContainEqual({ type: 'chat.shown', chat: 'c1', shown: false })
  })

  it('keeps its mark while the page that was left still fades', async () => {
    await draw(true)
    await draw(false, true)
    expect(page.querySelector('.yl-now .yl-run')).not.toBeNull()
    await draw(false)
    expect(page.querySelector('.yl-now .yl-run')).toBeNull()
  })

  it('draws the whole answer once its turn has ended, still out of sight', async () => {
    await piece(' is')
    expect(answer()).toBe('So it')
    await list('idle')
    expect(answer()).toBe('So it is')
  })
})

describe('a piece of a streaming answer', () => {
  it('draws its own row again and no other', async () => {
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
    })
    await tell({
      type: 'chat.history',
      chat: 'c1',
      items: [
        ...Array.from({ length: 30 }, (_, n) => turn(n)).flat(),
        { id: 'u99', kind: 'user', at: 0, parts: [{ text: 'And now?' }] },
        { id: 'x99', kind: 'text', text: 'So', live: true },
      ],
      info: { setup: {}, tasks: [] },
    })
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
    // The other rows are counted too, or the check below would prove nothing.
    expect(new Set(drawn)).toEqual(
      new Set(['user', 'turn', 'work', 'x99', ...Array.from({ length: 30 }, (_, n) => `x${n}`)]),
    )
    // The first piece may change what stands around it (the working line).
    await tell({ type: 'chat.events', chat: 'c1', events: [{ add: 'x99', text: ' it' }] })
    drawn.length = 0
    for (let n = 0; n < 10; n++)
      await tell({ type: 'chat.events', chat: 'c1', events: [{ add: 'x99', text: ` ${n}` }] })
    expect(page.querySelector('[data-item="x99"]')!.textContent).toBe('So it 0 1 2 3 4 5 6 7 8 9')
    expect(drawn).toEqual(Array.from({ length: 10 }, () => 'x99'))
  })
})
