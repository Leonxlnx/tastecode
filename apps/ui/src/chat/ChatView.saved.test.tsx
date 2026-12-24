// @vitest-environment happy-dom
// A chat read from another app, in the chat's own column with its real rows.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem } from '@yolren/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const hold = vi.hoisted(() => vi.fn())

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
vi.mock('../Composer', () => ({ Composer: () => <div className="yl-chat" /> }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
vi.mock('./smooth', () => ({
  SayRow: ({ item }: { item: { text: string } }) => <p className="said">{item.text}</p>,
}))
vi.mock('./follow', async (original) => ({
  ...(await original<typeof import('./follow')>()),
  followEnd: () => ({ toEnd: () => {}, hold, stop: () => {} }),
}))

const { ChatView } = await import('./ChatView')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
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
const history = (items: ChatItem[], over: object = {}) =>
  tell({ type: 'chat.history', chat: 'c1', items, info: { setup: {}, tasks: [] }, ...over })

const edits = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    id: `s${n}`,
    kind: 'tool',
    tool: 'edit',
    name: 'edit',
    title: 'Edit',
    detail: `file-${n}.ts`,
    state: 'done',
  })) as ChatItem[]
const saved = (state: string, over: object = {}) =>
  ({
    id: 'turn1',
    kind: 'turn',
    state,
    ms: 60_000,
    files: [],
    elsewhere: true,
    ...over,
  }) as ChatItem
const asked = { id: 'u1', kind: 'user', at: 0, parts: [{ text: 'Rename it' }] } as ChatItem
const said = (text: string) => ({ id: `x-${text}`, kind: 'text', text }) as ChatItem

let host: HTMLElement
let root: Root
const column = () => host.querySelector<HTMLElement>('.yl-thread__col')!
/** What the column says under the chat's title, which stands over all that is shown of it. */
const under = () => {
  const text = column().textContent!
  expect(text.startsWith('A chat')).toBe(true)
  return text.slice('A chat'.length)
}
beforeEach(async () => {
  hold.mockClear()
  await list('idle')
  await history([])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const nothing = () => {}
  await act(async () =>
    root.render(
      <ChatView id="c1" onInfo={nothing} onChanges={nothing} onNew={nothing} onFork={nothing} />,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

it('reads as your message, one line for the work and the answer, however its turn ended', async () => {
  await history([asked, said('On it.'), ...edits(3000), saved('stopped')])
  expect(column().querySelectorAll('.yl-tl')).toHaveLength(0)
  expect(column().querySelector('.yl-work')!.textContent).toBe(
    'Stopped early after 1m 0s · Edited 3000 files',
  )
  // What it said to your message first stays right under it.
  expect(under()).toBe('Rename itOn it.Stopped early after 1m 0s · Edited 3000 files')
  await history([asked, ...edits(3), said('Half.'), saved('failed', { error: 'No more credit.' })])
  expect(column().querySelector('.yl-work')!.textContent).toBe(
    'Failed after 1m 0s · Edited 3 files',
  )
  // Why it failed keeps its own row.
  const failed = column().querySelector<HTMLElement>('.yl-turn')!
  expect(failed.textContent).toContain('No more credit.')
  expect(failed.dataset.folded).toBeUndefined()
})

it('shows all of a turn with no times and no steps', async () => {
  const thought = (id: string, more: object) => ({ id, kind: 'thinking', ...more }) as ChatItem
  await history([
    asked,
    said('On it.'),
    thought('th1', { text: 'Hm' }),
    said('First, the important warning.'),
    thought('th2', {}),
    said('Done.'),
    saved('done', { ms: 0 }),
  ])
  // What it thought opens from its own row; a thought without words draws none.
  expect(under()).toBe('Rename itOn it.ThoughtFirst, the important warning.Done.')
  expect(column().querySelector('.yl-work')).toBeNull()
  // What it thought before its first words stays over them.
  await history([
    asked,
    thought('th3', { text: 'Hm' }),
    said('On it.'),
    thought('th4', { text: 'So' }),
    said('Done.'),
    saved('done', { ms: 0 }),
  ])
  expect(under()).toBe('Rename itThoughtOn it.ThoughtDone.')
})

it('opens the work at its line, not at its end thousands of steps down', async () => {
  await history([asked, ...edits(3000), said('Done.'), saved('done')])
  await act(async () => column().querySelector<HTMLElement>('.yl-work__head')!.click())
  expect(hold).toHaveBeenCalledTimes(1)
  expect(column().querySelectorAll('.yl-tl').length).toBeGreaterThan(0)
  expect(column().querySelectorAll('.yl-tl').length).toBeLessThan(100)
  await act(async () => column().querySelector<HTMLElement>('.yl-work__head')!.click())
  expect(hold).toHaveBeenCalledTimes(1)
  // While the agent works in the chat the end is what you follow.
  await list('running')
  await act(async () => column().querySelector<HTMLElement>('.yl-work__head')!.click())
  expect(hold).toHaveBeenCalledTimes(1)
})

it('says what it waits for while there is nothing to show', async () => {
  expect(column().textContent).toBe('No messages in this chat')
  const note = { id: 'note:load', kind: 'notice', text: 'Not read' } as ChatItem
  await history([note, said('New.')], { failed: 'The saved session file is damaged.' })
  // What came in since stands under a line that the rest couldn't be read.
  expect(under()).toBe('Not readNew.')
  await history([note], { failed: 'The saved session file is damaged.' })
  expect(column().textContent).toBe(
    'This chat couldn’t be readThe saved session file is damaged.Retry',
  )
  await act(async () => column().querySelector<HTMLElement>('.yl-button')!.click())
  expect(column().textContent).toBe('Reading this chat…')
  // An agent at work says so itself.
  await list('running')
  expect(column().textContent).not.toContain('Reading')
  expect(column().querySelector('.yl-now')).not.toBeNull()
})
