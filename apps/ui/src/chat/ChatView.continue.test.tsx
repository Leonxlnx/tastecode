// @vitest-environment happy-dom
// Continue, on the card of a turn that was cut off: pressed once, whatever happens meanwhile.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, ClientMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const line = vi.hoisted(() => ({
  heard: new Set<(message: unknown) => void>(),
  sent: [] as unknown[],
}))
vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  request: async (make: (id: string) => unknown) => {
    line.sent.push(make('ask'))
    return { ok: true }
  },
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: unknown) => void line.sent.push(message),
    on: (listener: (message: unknown) => void) => {
      line.heard.add(listener)
      return () => line.heard.delete(listener)
    },
  },
}))
vi.mock('../Composer', () => ({ Composer: () => null }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))

const { ChatView } = await import('./ChatView')
const { CONTINUE } = await import('./resume')
const { lastSaid } = await import('./store')

const tell = (message: unknown) => act(() => line.heard.forEach((listener) => listener(message)))
const state = (now: string) =>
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
        state: now,
        unread: false,
      },
    ],
  })
const asked = (id: string, text: string, queued?: true): ChatItem => ({
  id,
  kind: 'user',
  at: 0,
  parts: [{ text }],
  ...(queued ? { queued } : {}),
})
const queue = (items: string[], held: boolean) =>
  tell({ type: 'chat.queue', chat: 'c1', items, steer: true, held })

let root: Root
let page: HTMLDivElement
beforeEach(async () => {
  Element.prototype.animate ??= (() => ({
    cancel() {},
    finish() {},
    onfinish: null,
  })) as unknown as Element['animate']
  line.sent.length = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  // The app closed while an answer ran, with a message waiting behind it.
  await state('idle')
  await tell({
    type: 'chat.history',
    chat: 'c1',
    items: [
      asked('u1', 'Build it'),
      { id: 'turn:t1', kind: 'turn', state: 'stopped', cut: true, ms: 5000, files: [] },
      asked('q1', 'and the tests', true),
    ],
    info: { setup: {}, tasks: [] },
  })
  await queue(['q1'], true)
  await act(() =>
    root.render(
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
  await act(() => root.unmount())
  page.remove()
})

const carryOn = () =>
  [...page.querySelectorAll('button')].find((one) => one.textContent === 'Continue')
const press = () => act(() => carryOn()!.click())
const sent = (type: ClientMessage['type']) =>
  line.sent.filter((one) => (one as ClientMessage).type === type)
const waiting = () => [...page.querySelectorAll('.yl-queue__words')].map((row) => row.textContent)

describe('Continue after the app closed', () => {
  it('goes with its card until the turn starts, and stands first among what waits', async () => {
    await press()
    expect(sent('chat.send')).toMatchObject([{ parts: [{ text: CONTINUE }], ahead: true }])
    await state('running')
    expect(carryOn()).toBeUndefined()
    // The server has it, before the older message, and starts the agent: that can take long.
    await tell({ type: 'chat.events', chat: 'c1', events: [{ item: asked('go', CONTINUE, true) }] })
    await queue(['go', 'q1'], false)
    expect(waiting()).toEqual([CONTINUE, 'and the tests'])
    // It takes it out of its list before the agent has it.
    await queue(['q1'], false)
    expect(waiting()).toEqual([CONTINUE, 'and the tests'])
    expect(carryOn()).toBeUndefined()
  })

  it('comes back when the agent did not take it, and a press sends the one that waits', async () => {
    await press()
    await state('running')
    await tell({ type: 'chat.events', chat: 'c1', events: [{ item: asked('go', CONTINUE, true) }] })
    await queue(['go', 'q1'], false)
    await queue(['q1'], false)
    // The server put it back, and the engine says that it waits (engine/chat/queue.ts).
    await queue(['go', 'q1'], true)
    await state('idle')
    expect(waiting()).toEqual([CONTINUE, 'and the tests'])
    expect(page.querySelector('.yl-queue__note')?.textContent).toBe(
      '2 messages wait until you send again',
    )
    await press()
    expect(sent('chat.send')).toHaveLength(1)
    expect(sent('chat.queued')).toEqual([{ type: 'chat.queued', chat: 'c1', item: 'go' }])
  })

  it('is not sent twice when a Stop holds the first: that one goes now', async () => {
    await press()
    await tell({ type: 'chat.events', chat: 'c1', events: [{ item: asked('go', CONTINUE, true) }] })
    await queue(['go', 'q1'], true)
    await press()
    expect(sent('chat.send')).toHaveLength(1)
    expect(sent('chat.queued')).toEqual([{ type: 'chat.queued', chat: 'c1', item: 'go' }])
  })
})

describe('Continue in another agent', () => {
  it('takes the one that waits back first, so that one goes there and none to the agent it leaves', async () => {
    const account = (id: string, percent: number) => ({
      id,
      builtIn: true,
      signedIn: true,
      standing: percent === 100 ? 'held' : 'ready',
      limits: [{ id: 'five_hour', label: '5-hour', percent, kind: 'session' }],
    })
    const agent = (id: string, name: string, percent: number) => ({
      id,
      name,
      installed: true,
      active: 'default',
      chosen: 'default',
      accounts: [account('default', percent)],
      models: [{ id: `${id}-model`, name: 'Model', efforts: ['high'], default: true }],
      modes: ['ask', 'auto'],
      can: { accounts: true, images: false, questions: false, stop: true, plan: false },
    })
    await tell({
      type: 'agents.state',
      complete: true,
      agents: [agent('codex', 'Codex', 100), agent('claude-code', 'Claude Code', 10)],
    })
    const setup = { agent: 'codex', model: 'codex-model', effort: 'high', mode: 'ask' }
    await tell({
      type: 'chat.history',
      chat: 'c1',
      items: [
        asked('u1', 'Build it'),
        { id: 'turn:t1', kind: 'turn', state: 'failed', limit: true, ms: 5000, files: [] },
        asked('go', CONTINUE, true),
      ],
      info: { setup, tasks: [], account: 'default' },
    })
    await queue(['go'], true)
    const there = [...page.querySelectorAll('button')].find(
      (one) => one.textContent === 'Continue in Claude Code',
    )
    line.sent.length = 0
    await act(async () => there!.click())
    expect(sent('chat.unqueue')).toMatchObject([{ chat: 'c1', item: 'go' }])
    expect(sent('chat.queued')).toEqual([])
    expect(sent('chat.send')).toMatchObject([
      { parts: [{ text: CONTINUE }], setup: { agent: 'claude-code', account: 'default' } },
    ])
  })
})

describe('the messages that wait', () => {
  it('moves a waiting message from the card in the current server order', async () => {
    await tell({
      type: 'chat.events',
      chat: 'c1',
      events: [{ item: asked('q2', 'then ship', true) }],
    })
    await queue(['q1', 'q2'], true)
    const move = (label: string) =>
      page.querySelector<HTMLButtonElement>(`.yl-queue__row [aria-label="${label}"]`)!
    await act(() => move('Move up').click())
    await queue(['q2', 'q1'], true)
    await act(() => move('Move down').click())
    expect(sent('chat.moveQueued')).toEqual([
      { type: 'chat.moveQueued', chat: 'c1', item: 'q2', direction: 'up' },
      { type: 'chat.moveQueued', chat: 'c1', item: 'q2', direction: 'down' },
    ])
  })

  it('closes the place of one that went, and only then lets go of it', async () => {
    await state('running')
    await tell({
      type: 'chat.events',
      chat: 'c1',
      events: [{ item: asked('q2', 'then ship', true) }],
    })
    await queue(['q1', 'q2'], false)
    expect(waiting()).toEqual(['and the tests', 'then ship'])
    await tell({
      type: 'chat.events',
      chat: 'c1',
      events: [{ item: asked('q1', 'and the tests') }],
    })
    await queue(['q2'], false)
    const rows = [...page.querySelectorAll('.yl-queue__row')]
    expect(rows.map((row) => row.closest('.yl-room')!.hasAttribute('inert'))).toEqual([true, false])
    await act(() => new Promise((done) => setTimeout(done, 300)))
    expect(waiting()).toEqual(['then ship'])
  })
})

it('puts back the last message of words alone, past one with a file', async () => {
  await tell({
    type: 'chat.history',
    chat: 'c1',
    items: [
      asked('u1', 'Build it'),
      { ...asked('u2', ''), parts: [{ text: 'and this ' }, { file: 'a.csv' }] },
    ],
  })
  expect(lastSaid('c1')).toBe('Build it')
})
