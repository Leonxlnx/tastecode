// What was sent stays where it belongs: the agent and the speed picked for it, its chat, its turn.
import type { ChatSetup } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Kept } from '../core/types'
import {
  createChatHarness,
  deferred,
  itemCompleted,
  makeModel,
  makeProject,
  makeRoster,
  makeSession,
  makeSource,
  memoryKept,
  runningHistory,
  turnCompleted,
  type Answers,
} from './chat.test-support'
import { OUTBOX_KEY } from './outbox'
import { FLUSH_MS } from './service'

const EFFORTS = ['low', 'medium', 'high']
const FAST = { id: 'priority', name: 'Fast' }
const roster = makeRoster(
  [
    makeSource('claude-code', 'Claude Code', {}, [makeModel('opus', 'Opus', true, EFFORTS)]),
    makeSource('codex', 'Codex', { steer: true }, [
      { ...makeModel('gpt-5.5', 'GPT-5.5', true, EFFORTS), serviceTiers: [FAST] },
    ]),
  ],
  { source: 'codex', model: 'gpt-5.5' },
)
const PROJECTS = [
  makeProject([makeSession({ id: 'th-1', provider: 'codex', model: 'gpt-5.5', running: true })]),
]
const CODEX: ChatSetup = { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'ask' }
const CLAUDE: ChatSetup = { agent: 'claude-code', model: 'opus', effort: 'medium', mode: 'ask' }
const wait = (ms = FLUSH_MS) => vi.advanceTimersByTimeAsync(ms)
const outboxOf = (kept: Kept) => JSON.parse(kept.getItem(OUTBOX_KEY) ?? '[]') as unknown[]

const engine = (answers: Answers = {}, kept = memoryKept(), restores?: boolean) =>
  createChatHarness({
    roster,
    projects: PROJECTS,
    kept,
    defaultSetup: CODEX,
    ...(restores === undefined ? {} : { restores }),
    defaults: {
      'thread.settings': () => ({ model: 'gpt-5.5', effort: 'high', approval: 'ask' }),
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
      'thread.steerQueuedTurn': () => ({}),
    },
    answers,
  })

const openChat = async (answers: Answers = {}, kept = memoryKept()) => {
  const h = engine(answers, kept)
  await wait()
  h.watch()
  h.open()
  await wait()
  return h
}

const running = { 'thread.history': () => runningHistory() }
const oneWaits = {
  ...running,
  'thread.queue': () => ({
    items: [{ id: 'q1', text: 'look here', attachments: [], createdAt: 10 }],
    canSteer: true,
    held: false,
  }),
}
const nothingWaits = { threadId: 'th-1', items: [], canSteer: true, held: false }

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('a message that moves the chat goes once the turn has ended', () => {
  it('after a waiting one was handed to that turn', async () => {
    const h = await openChat(oneWaits)
    h.service.handle({ type: 'chat.steer', chat: 'th-1', item: 'q1' })
    h.transport.emit('thread.queue', nothingWaits)
    h.pushEvent(itemCompleted({ id: 'q1', type: 'message', role: 'user', text: 'look here' }), 3)
    await wait(2000)
    h.pushEvent(turnCompleted(), 4)
    await wait(2000)

    h.send('now you', { setup: CLAUDE })
    await wait()
    expect(h.asked('thread.changeProvider')).toHaveLength(1)
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
  })

  it('after a waiting one was taken back in another window, sent before or after that', async () => {
    const h = await openChat(oneWaits)
    h.send('now you', { setup: CLAUDE })
    h.transport.emit('thread.queue', nothingWaits)
    await wait(2000)
    expect(h.asked('thread.sendTurn')).toEqual([])
    h.pushEvent(turnCompleted(), 4)
    await wait(2000)
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
  })
})

describe('each message goes to the agent it was written for', () => {
  it('also when the one before it is still moving the chat away', async () => {
    const h = await openChat(running)
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    h.setSetup(CODEX)
    h.send('for Codex', { setup: CODEX })
    await wait()
    h.pushEvent(turnCompleted(), 4)
    await wait()

    const moves = h.transport.requests
      .filter(({ method }) => method === 'thread.changeProvider' || method === 'thread.sendTurn')
      .map(({ params }) => {
        const { provider, text } = params as { provider?: string; text?: string }
        return provider ?? text
      })
    expect(moves).toEqual(['claude-code', 'for Claude', 'codex', 'for Codex'])
  })
})

describe('a message goes on the tier it was sent with', () => {
  it('and on none once Fast is off, though the chat ran on it before', async () => {
    const h = await openChat({
      'thread.settings': () => ({
        model: 'gpt-5.5',
        effort: 'high',
        approval: 'ask',
        serviceTier: 'priority',
      }),
    })
    h.send('fast', { setup: { ...CODEX, tier: 'priority' } })
    await wait()
    h.send('not so fast', { setup: CODEX })
    await wait()
    const [fast, normal] = h.asked('thread.sendTurn')
    expect(fast).toMatchObject({ serviceTier: 'priority' })
    expect(normal).not.toHaveProperty('serviceTier')
  })
})

describe('what was not sent yet', () => {
  it('stays with the window that sends it when a side window opens', async () => {
    const h = await openChat(running)
    h.send('after this turn', { setup: CLAUDE })
    await wait()
    expect(outboxOf(h.kept)).toHaveLength(1)

    const side = engine(running, h.kept, false)
    await wait()
    side.watch()
    await wait()
    expect(side.of('chat.draft')).toEqual([])
    expect(outboxOf(h.kept)).toHaveLength(1)
  })

  it('is not handed back after a reload while the server still starts its turn', async () => {
    const first = await openChat({ 'thread.sendTurn': () => new Promise(() => {}) })
    first.send('on its way')
    await wait()
    const [{ id }] = outboxOf(first.kept) as [{ id: string }]

    let events: unknown[] = []
    const second = engine(
      {
        'thread.history': () => ({
          events,
          running: true,
          page: { olderCursor: null, snapshotSeq: 0 },
        }),
      },
      first.kept,
    )
    await wait()
    second.watch()
    await wait()
    expect(second.of('chat.draft')).toEqual([])
    expect(outboxOf(first.kept)).toHaveLength(1)

    const event = itemCompleted({ id, type: 'message', role: 'user', text: 'on its way' })
    events = [{ seq: 1, event }]
    await wait(15_000)
    expect(second.of('chat.draft')).toEqual([])
    expect(outboxOf(first.kept)).toEqual([])
  })

  it('comes back to the box of a chat that could not be deleted', async () => {
    const h = await openChat({
      ...running,
      'thread.unsavedWork': () => ({ isolated: true, uncommitted: true, unchecked: false }),
    })
    h.send('still mine', { setup: CLAUDE })
    await wait()
    h.service.handle({ type: 'chat.delete', chat: 'th-1' })
    await wait()
    expect(h.of('chat.deleted')).toEqual([expect.objectContaining({ gone: false })])
    expect(h.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'th-1', parts: [{ text: 'still mine' }] }),
    ])
    expect(h.asked('thread.sendTurn')).toEqual([])
  })

  it('leaves no chat that seems to work when it is taken back and the chat never starts', async () => {
    const start = deferred()
    const h = await openChat({ 'thread.start': () => start.promise })
    h.send('first words', { chat: 'new-1', cwd: 'E:/work/app' })
    await wait()
    const [{ id: item }] = outboxOf(h.kept) as [{ id: string }]
    h.service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'new-1', item })
    start.reject(new Error('agent missing'))
    await wait()
    const last = h
      .of('chat.list')
      .at(-1)!
      .chats.find((chat) => chat.id === 'new-1')
    expect(last?.state).not.toBe('running')
  })
})
