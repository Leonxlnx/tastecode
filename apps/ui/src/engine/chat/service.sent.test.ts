// What was sent stays where it belongs: the agent and the speed picked for it, its chat, its turn.
import type { ChatSetup } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRODUCT_NAME } from '../../product'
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
  turnStarted,
  type Answers,
} from './chat.test-support'
import { OUTBOX_KEY } from './outbox'
import { FLUSH_MS } from './service'

const EFFORTS = ['low', 'medium', 'high']
const FAST = { id: 'priority', name: 'Fast', description: '' }
const roster = makeRoster(
  [
    makeSource('claude-code', 'Claude Code', {}, [
      makeModel('opus', 'Opus', true, EFFORTS),
      makeModel('sonnet', 'Sonnet', false, EFFORTS),
    ]),
    makeSource('codex', 'Codex', { steer: true }, [
      { ...makeModel('gpt-5.5', 'GPT-5.5', true, EFFORTS), serviceTiers: [FAST] },
    ]),
    makeSource('grok', 'Grok', {}, [makeModel('grok-5', 'Grok 5', true, EFFORTS)]),
  ],
  { source: 'codex', model: 'gpt-5.5' },
)
const PROJECTS = [
  makeProject([makeSession({ id: 'th-1', provider: 'codex', model: 'gpt-5.5', running: true })]),
]
const CODEX: ChatSetup = { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'ask' }
const CLAUDE: ChatSetup = { agent: 'claude-code', model: 'opus', effort: 'medium', mode: 'ask' }
const GROK: ChatSetup = { agent: 'grok', model: 'grok-5', effort: 'medium', mode: 'ask' }
const wait = (ms = FLUSH_MS) => vi.advanceTimersByTimeAsync(ms)
const outboxOf = (kept: Kept) => JSON.parse(kept.getItem(OUTBOX_KEY) ?? '[]') as unknown[]

const engine = (
  answers: Answers = {},
  kept = memoryKept(),
  recovers?: boolean,
  projects = PROJECTS,
) =>
  createChatHarness({
    roster,
    projects,
    kept,
    defaultSetup: CODEX,
    ...(recovers === undefined ? {} : { recovers }),
    defaults: {
      'thread.settings': () => ({ model: 'gpt-5.5', effort: 'high', approval: 'ask' }),
      'thread.changeProvider': () => ({}),
      'thread.setSettings': ({ threadId: _chat, ...settings }: { threadId: string }) => settings,
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
      'thread.steerQueuedTurn': () => ({}),
      'thread.interrupt': () => ({}),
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

/** Where the chat was moved and what was sent there, in this order. */
const went = (h: Awaited<ReturnType<typeof openChat>>) =>
  h.transport.requests
    .filter(({ method }) => method === 'thread.changeProvider' || method === 'thread.sendTurn')
    .map(({ params }) => {
      const { provider, text } = params as { provider?: string; text?: string }
      return provider ?? text
    })

const running = { 'thread.history': () => runningHistory() }
const oneWaits = {
  ...running,
  'thread.queue': () => ({
    items: [{ id: 'q1', text: 'look here', attachments: [], createdAt: 10 }],
    canSteer: true,
    held: false,
  }),
}
const heldThere = { ...oneWaits['thread.queue'](), threadId: 'th-1', held: true }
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

describe('a message that moves the chat, sent right after the turn', () => {
  it('goes, though one that waited was taken back in another window', async () => {
    let turn = true
    const h = await openChat({
      ...oneWaits,
      'thread.history': () => ({ ...runningHistory(), running: turn }),
    })
    h.transport.emit('thread.queue', nothingWaits)
    turn = false
    h.pushEvent(turnCompleted(), 4)
    h.send('now you', { setup: CLAUDE })
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'now you'])
  })
})

describe('each message goes to the agent it was written for', () => {
  it('on the account the chat was on there', async () => {
    const h = await openChat(running)
    h.send('for Claude', { setup: CLAUDE })
    h.send('for Codex', { setup: { ...CODEX, account: 'work' } })
    await wait()
    h.pushEvent(turnCompleted(), 4)
    await wait()
    const [away, back] = h.asked('thread.changeProvider')
    expect(away).not.toHaveProperty('accountId')
    expect(back).toMatchObject({ provider: 'codex', accountId: 'work' })
  })

  it('also when the one before it is still moving the chat away', async () => {
    const h = await openChat(running)
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    h.setSetup(CODEX)
    h.send('for Codex', { setup: CODEX })
    await wait()
    h.pushEvent(turnCompleted(), 4)
    await wait()

    expect(went(h)).toEqual(['claude-code', 'for Claude', 'codex', 'for Codex'])
  })

  it('also when two wait for one agent and a third for another', async () => {
    const h = await openChat(running)
    h.send('one', { setup: CLAUDE })
    h.send('two', { setup: CLAUDE })
    h.send('three', { setup: GROK })
    await wait()
    h.pushEvent(turnCompleted(), 4)
    await wait()
    expect(went(h)).toEqual(['claude-code', 'one', 'two', 'grok', 'three'])
  })

  it('and an agent picked while they wait stays picked, for the next one', async () => {
    const h = await openChat(running)
    h.send('one', { setup: CLAUDE })
    h.send('two', { setup: CLAUDE })
    await wait()
    h.setSetup(GROK)
    const from = h.setupHistory().length
    h.pushEvent(turnCompleted(), 4)
    await wait()
    expect(went(h)).toEqual(['claude-code', 'one', 'two'])
    expect(
      h
        .setupHistory()
        .slice(from)
        .map(({ agent }) => agent),
    ).not.toContain('claude-code')
    expect(h.latestInfo().setup?.agent).toBe('grok')
  })

  it.each([
    { was: 'full' as const, now: 'ask' as const, refused: false, with: 'ask' },
    { was: 'ask' as const, now: 'full' as const, refused: false, with: 'full' },
    { was: 'ask' as const, now: 'full' as const, refused: true, with: 'ask' },
  ])('with the access picked last: $was, then $now (refused: $refused)', async (c) => {
    const h = await openChat({
      'thread.history': () => ({ ...runningHistory(), approval: c.was }),
      'thread.settings': () => ({ model: 'gpt-5.5', effort: 'high', approval: c.was }),
      'thread.setApproval': () => (c.refused ? Promise.reject(new Error('not now')) : {}),
    })
    h.send('one', { setup: { ...CLAUDE, mode: c.was } })
    h.send('two', { setup: { ...GROK, mode: c.was } })
    h.send('three', { setup: { ...CODEX, mode: c.was } })
    await wait()
    h.setSetup({ mode: c.now })
    await wait()
    h.pushEvent(turnCompleted(), 4)
    await wait()
    expect(went(h)).toEqual(['claude-code', 'one', 'grok', 'two', 'codex', 'three'])
    expect(
      h.asked('thread.changeProvider').map((asked) => (asked as { approval: string }).approval),
    ).toEqual([c.with, c.with, c.with])
  })

  it('with the access picked while Stop holds it', async () => {
    const h = await openChat({
      'thread.history': () => ({ ...runningHistory(), approval: 'full' }),
      'thread.settings': () => ({ model: 'gpt-5.5', effort: 'high', approval: 'full' }),
      'thread.setApproval': () => ({}),
      'thread.interrupt': () => ({}),
    })
    h.send('one', { setup: { ...CLAUDE, mode: 'full' } })
    await wait()
    h.service.handle({ type: 'chat.stop', chat: 'th-1' })
    h.pushEvent(turnCompleted(), 4)
    await wait()
    expect(went(h)).toEqual([])
    h.setSetup({ mode: 'ask' })
    await wait()
    h.send('two', { setup: CLAUDE })
    await wait()
    expect(went(h)).toEqual(['claude-code', 'one', 'two'])
    expect(h.asked('thread.changeProvider')).toMatchObject([{ approval: 'ask' }])
  })

  it('and the agent the chat is on, picked again while one waits, stays picked', async () => {
    const h = await openChat({ ...running, 'thread.setApproval': () => ({}) })
    h.send('one', { setup: CLAUDE })
    await wait()
    h.setSetup(CODEX)
    h.setSetup({ mode: 'full' })
    await wait()
    expect(h.latestInfo().setup).toMatchObject({ agent: 'codex', model: 'gpt-5.5', mode: 'full' })
    h.pushEvent(turnCompleted(), 4)
    await wait()
    expect(went(h)).toEqual(['claude-code', 'one'])
    expect(h.latestInfo().setup).toMatchObject({ agent: 'codex', model: 'gpt-5.5' })
    h.send('two', { setup: CODEX })
    await wait()
    expect(went(h)).toEqual(['claude-code', 'one', 'codex', 'two'])
  })

  it('and another model picked for the next one is not lost as the chat moves', async () => {
    const h = await openChat(running)
    h.send('one', { setup: CLAUDE })
    await wait()
    h.setSetup({ model: 'sonnet' })
    await wait()
    expect(h.asked('thread.setSettings')).toEqual([])
    h.pushEvent(turnCompleted(), 4)
    await wait()
    expect(h.asked('thread.changeProvider')).toMatchObject([{ model: 'opus' }])
    expect(h.asked('thread.setSettings')).toMatchObject([{ model: 'sonnet' }])
    expect(h.latestInfo().setup).toMatchObject({ agent: 'claude-code', model: 'sonnet' })
  })

  it('and one taken back leaves the agent picked for the next one', async () => {
    const h = await openChat({ ...running, 'thread.setApproval': () => ({}) })
    h.send('one', { setup: CLAUDE })
    await wait()
    const { id: item } = outboxOf(h.kept)[0] as { id: string }
    h.setSetup(GROK)
    h.service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'th-1', item })
    await wait()
    h.setSetup({ mode: 'full' })
    await wait()
    expect(h.latestInfo().setup).toMatchObject({ agent: 'grok', mode: 'full' })
  })

  it('and one that never leaves gives the chat the model picked meanwhile', async () => {
    const h = await openChat(running)
    h.send('one', { setup: CLAUDE })
    await wait()
    const { id: item } = outboxOf(h.kept)[0] as { id: string }
    h.setSetup({ ...CODEX, effort: 'low' })
    h.service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'th-1', item })
    await wait()
    expect(h.asked('thread.setSettings')).toMatchObject([{ model: 'gpt-5.5', effort: 'low' }])
    expect(h.latestInfo().setup).toMatchObject({ agent: 'codex', effort: 'low' })
  })

  it('also when it was written while the chat was still being made', async () => {
    const made = deferred()
    const h = await openChat({ 'thread.start': () => made.promise })
    h.send('one', { chat: 'ui-new', setup: CODEX, cwd: '' })
    await wait()
    h.setSetup(CLAUDE, 'ui-new')
    h.send('two', { chat: 'ui-new', setup: CLAUDE })
    h.setSetup(CODEX, 'ui-new')
    made.resolve({ threadId: 'th-new' })
    await wait()
    await wait()
    expect(went(h)).toEqual(['one', 'claude-code', 'two'])
  })

  it('and one sent before another agent was picked does not go to that one', async () => {
    const first = deferred()
    const answers = [first.promise]
    const h = await openChat({
      'thread.sendTurn': () => answers.shift() ?? { queued: false, turnId: 't2' },
    })
    h.send('one', { setup: CODEX })
    h.send('two', { setup: CODEX })
    await wait()
    h.setSetup(CLAUDE)
    first.resolve({ queued: false, turnId: 't1' })
    await wait()
    expect(went(h)).toEqual(['one', 'two'])
    expect(h.latestInfo().setup?.agent).toBe('claude-code')
  })
})

describe('a message that waits to move the chat stays when Stop is pressed', () => {
  const stop = (h: Awaited<ReturnType<typeof openChat>>) =>
    h.service.handle({ type: 'chat.stop', chat: 'th-1' })
  /** One waits for Claude, Stop is pressed and the turn ends on it. */
  const stopped = async (answers: Answers = running) => {
    const h = await openChat(answers)
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    stop(h)
    await wait()
    h.pushEvent(turnCompleted('t1', 'interrupted'), 4)
    await wait(4000)
    return h
  }

  it('until you send again, then goes before the new one', async () => {
    const h = await stopped()
    expect(went(h)).toEqual([])
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    expect(h.of('chat.queue').at(-1)).toMatchObject({ held: true })
    expect(h.of('chat.queue').at(-1)!.items).toHaveLength(1)
    expect(h.of('chat.list').at(-1)!.chats[0]!.state).toBe('idle')

    h.send('and you too', { setup: CLAUDE })
    await wait()
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
  })

  it('and goes with its own Send now', async () => {
    const h = await stopped()
    const [item] = h.of('chat.queue').at(-1)!.items
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: item! })
    await wait()
    expect(went(h)).toEqual(['claude-code', 'for Claude'])
  })

  it('and lets one the server holds go first when you send that', async () => {
    let answer = () => {}
    const h = await stopped({
      ...oneWaits,
      // The server ends its hold and tells the list without it before it answers.
      'thread.steerQueuedTurn': () => (answer(), {}),
    })
    answer = () => h.transport.emit('thread.queue', nothingWaits)
    h.transport.emit('thread.queue', {
      ...oneWaits['thread.queue'](),
      threadId: 'th-1',
      held: true,
    })
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: 'q1' })
    await wait()
    expect(h.asked('thread.steerQueuedTurn')).toHaveLength(1)
    expect(went(h)).toEqual([])
    h.pushEvent(turnStarted('t2'), 5)
    await wait(4000)
    expect(went(h)).toEqual([])
    h.pushEvent(turnCompleted('t2'), 6)
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'for Claude'])
  })

  it('also between two turns of what the server sends by itself', async () => {
    let runs = true
    const h = await openChat({
      ...oneWaits,
      'thread.history': () => ({ ...runningHistory(), running: runs }),
    })
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    h.pushEvent(turnCompleted(), 4)
    await wait()
    stop(h)
    runs = false
    await wait()
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    expect(h.of('chat.list').at(-1)!.chats[0]!.state).toBe('idle')
    h.transport.emit('thread.queue', nothingWaits)
    await wait(4000)
    expect(went(h)).toEqual([])
    expect(h.of('chat.list').at(-1)!.chats[0]!.state).toBe('idle')
  })

  it('and is gone for good once you take it back', async () => {
    const h = await stopped()
    const [item] = h.of('chat.queue').at(-1)!.items
    h.service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'th-1', item: item! })
    h.send('for Codex', { setup: CODEX })
    await wait()
    expect(went(h)).toEqual(['for Codex'])
  })

  it('and a Stop pressed while the one you sent starts still reaches the server', async () => {
    const start = deferred()
    const h = await stopped({ ...oneWaits, 'thread.steerQueuedTurn': () => start.promise })
    h.transport.emit('thread.queue', heldThere)
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: 'q1' })
    await wait()
    h.transport.emit('thread.queue', nothingWaits)
    stop(h)
    await wait()
    expect(h.asked('thread.interrupt')).toHaveLength(2)
    start.resolve({})
    h.pushEvent(turnStarted('t2'), 5)
    h.pushEvent(turnCompleted('t2', 'interrupted'), 6)
    await wait(4000)
    expect(went(h)).toEqual([])
  })

  it('and is shown waiting, also when it was written before the turn had started', async () => {
    const first = deferred()
    const h = await openChat({ 'thread.sendTurn': () => first.promise })
    h.send('one', { setup: CODEX })
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    h.pushEvent(turnStarted('t1'), 2)
    first.resolve({ queued: false, turnId: 't1' })
    await wait()
    stop(h)
    await wait()
    h.pushEvent(turnCompleted('t1', 'interrupted'), 3)
    await wait(4000)
    expect(h.of('chat.queue').at(-1)).toMatchObject({ held: true, items: [expect.any(String)] })
  })

  it('with the agent and the access the box shows since', async () => {
    const h = await openChat(running)
    h.setSetup({ ...CLAUDE, mode: 'full' })
    h.send('for Claude', { setup: { ...CLAUDE, mode: 'full' } })
    await wait()
    stop(h)
    h.pushEvent(turnCompleted('t1', 'interrupted'), 4)
    await wait()
    h.setSetup({ mode: 'ask' })
    await wait()
    expect(h.latestInfo().setup?.agent).toBe('claude-code')
    const [item] = h.of('chat.queue').at(-1)!.items
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: item! })
    await wait()
    expect(h.asked('thread.changeProvider')).toEqual([expect.objectContaining({ approval: 'ask' })])
  })

  it('and goes after those the server holds when you send again', async () => {
    let answer = () => {}
    const h = await stopped({
      ...oneWaits,
      'thread.steerQueuedTurn': () => (answer(), {}),
    })
    answer = () => h.transport.emit('thread.queue', nothingWaits)
    h.transport.emit('thread.queue', heldThere)
    h.send('and you too', { setup: CLAUDE })
    await wait()
    expect(h.asked('thread.steerQueuedTurn')).toEqual([{ threadId: 'th-1', queuedTurnId: 'q1' }])
    h.pushEvent(turnStarted('t2'), 5)
    await wait(4000)
    expect(went(h)).toEqual([])
    h.pushEvent(turnCompleted('t2'), 6)
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
    expect(h.of('chat.draft')).toEqual([])
  })

  const endedByStop = { ...turnCompleted('t1', 'interrupted'), stoppedByUser: true as const }

  it('also when Stop is pressed on the phone or in another window', async () => {
    const h = await openChat(running)
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    h.pushEvent(endedByStop, 4)
    await wait(4000)
    expect(went(h)).toEqual([])
    expect(h.of('chat.queue').at(-1)).toMatchObject({ held: true, items: [expect.any(String)] })
    h.send('and you too', { setup: CLAUDE })
    await wait()
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
  })

  it('also when a second Stop here came after the turn before', async () => {
    const h = await stopped()
    stop(h)
    h.send('and you too', { setup: CLAUDE })
    await wait()
    h.pushEvent(turnStarted('t2'), 5)
    h.send('for Grok', { setup: GROK })
    await wait()
    const elsewhere = { ...turnCompleted('t2', 'interrupted'), stoppedByUser: true as const }
    h.pushEvent(elsewhere, 6)
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
  })

  /** What waited on the server went and its turn ended: the others follow. */
  const listedWent = async (h: Awaited<ReturnType<typeof openChat>>) => {
    expect(h.asked('thread.steerQueuedTurn').at(-1)).toMatchObject({ queuedTurnId: 'q1' })
    expect(went(h)).toEqual([])
    h.pushEvent(turnStarted('t2'), 5)
    await wait(4000)
    h.pushEvent(turnCompleted('t2'), 6)
    await wait(4000)
    expect(h.of('chat.draft')).toEqual([])
  }

  it('and goes when you send again, also after the one before it could not start', async () => {
    let answer = () => {}
    const h = await stopped({ ...oneWaits, 'thread.steerQueuedTurn': () => (answer(), {}) })
    h.transport.emit('thread.queue', heldThere)
    // The agent still ends the stopped turn: the server answers, and only then fails to start it.
    answer = () => h.transport.emit('thread.queue', { ...heldThere, held: false })
    h.send('and you too', { setup: CLAUDE })
    await wait()
    h.transport.emit('thread.queue', heldThere)
    await wait()
    answer = () => h.transport.emit('thread.queue', nothingWaits)
    h.send('now then', { setup: CLAUDE })
    await wait()
    expect(h.asked('thread.steerQueuedTurn')).toHaveLength(2)
    await listedWent(h)
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too', 'now then'])
  })

  it('and goes after the turn of the one before it, whose start was missed', async () => {
    let missed = false
    let runs = true
    const said = { id: 'q1', type: 'message', role: 'user', text: 'look here' } as const
    const h = await stopped({
      ...oneWaits,
      'thread.history': () =>
        missed
          ? {
              ...runningHistory(),
              running: runs,
              events: [
                { seq: 5, event: turnStarted('t2') },
                { seq: 6, event: itemCompleted({ ...said, turnId: 't2' }) },
              ],
            }
          : runningHistory(),
      'thread.queue': () => (missed ? nothingWaits : oneWaits['thread.queue']()),
      'thread.steerQueuedTurn': () => (h.transport.emit('thread.queue', nothingWaits), {}),
    })
    h.transport.emit('thread.queue', heldThere)
    h.send('and you too', { setup: CLAUDE })
    await wait()
    missed = true
    h.transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait()
    runs = false
    h.pushEvent(turnCompleted('t2'), 7)
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
  })

  it('and goes in the end when the one before it takes long to start', async () => {
    let runs = true
    const start = deferred()
    const h = await stopped({
      ...oneWaits,
      'thread.history': () => ({ ...runningHistory(), running: runs }),
      'thread.steerQueuedTurn': () => start.promise,
    })
    runs = false
    h.transport.emit('thread.queue', heldThere)
    h.send('and you too', { setup: CLAUDE })
    await wait()
    h.transport.emit('thread.queue', nothingWaits)
    await wait(4000)
    start.resolve({})
    await listedWent(h)
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
  })

  it('and goes after those on the server, sent in the moment of the Stop', async () => {
    const h = await openChat({
      ...oneWaits,
      'thread.steerQueuedTurn': () => (h.transport.emit('thread.queue', nothingWaits), {}),
    })
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    stop(h)
    h.send('and you too', { setup: CLAUDE })
    await wait()
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    h.pushEvent(endedByStop, 4)
    await listedWent(h)
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
  })

  it('and lets one on the server go at once with its Send now', async () => {
    const h = await openChat({
      ...oneWaits,
      'thread.steerQueuedTurn': () => (h.transport.emit('thread.queue', nothingWaits), {}),
    })
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: 'q1' })
    await wait()
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    h.pushEvent(endedByStop, 4)
    await listedWent(h)
    expect(went(h)).toEqual(['claude-code', 'for Claude'])
  })

  it('and asks for the end of the turn again when that Send now could not end it', async () => {
    let refuses = true
    const h = await openChat({
      ...oneWaits,
      'thread.interrupt': () => {
        if (refuses) throw new Error('no')
        return {}
      },
      'thread.steerQueuedTurn': () => (h.transport.emit('thread.queue', nothingWaits), {}),
    })
    const sendNow = () => h.service.handle({ type: 'chat.queued', chat: 'th-1', item: 'q1' })
    sendNow()
    await wait()
    expect(h.asked('thread.steerQueuedTurn')).toEqual([])
    refuses = false
    sendNow()
    await wait()
    expect(h.asked('thread.interrupt')).toHaveLength(2)
    expect(h.asked('thread.steerQueuedTurn')).toHaveLength(1)
  })

  it('but goes after the turn when a Send now could not end it', async () => {
    const h = await openChat({
      ...oneWaits,
      'thread.interrupt': () => {
        throw new Error('no')
      },
    })
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: 'q1' })
    await wait()
    h.transport.emit('thread.queue', nothingWaits)
    h.pushEvent(turnStarted('t2'), 4)
    h.pushEvent(turnCompleted('t2'), 5)
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'for Claude'])
  })

  it('and asks for the end of a turn whose start was missed', async () => {
    let missed = false
    const h = await openChat({
      ...oneWaits,
      'thread.history': () =>
        missed
          ? {
              ...runningHistory(),
              events: [
                { seq: 4, event: endedByStop },
                { seq: 5, event: turnStarted('t2') },
              ],
            }
          : runningHistory(),
    })
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    stop(h)
    await wait()
    missed = true
    h.transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait(2000)
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: 'q1' })
    await wait()
    expect(h.asked('thread.interrupt')).toHaveLength(2)
  })

  it('and a Stop pressed right after that Send now holds that one too', async () => {
    const ended = deferred()
    const h = await openChat({ ...oneWaits, 'thread.interrupt': () => ended.promise })
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: 'q1' })
    await wait()
    stop(h)
    ended.resolve({})
    await wait()
    expect(h.asked('thread.steerQueuedTurn')).toEqual([])
  })

  it('but goes when it was written after the Stop of a turn that was only starting', async () => {
    const h = await openChat(oneWaits)
    h.pushEvent(turnCompleted(), 4)
    h.transport.emit('thread.queue', nothingWaits)
    await wait(2000)
    stop(h)
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    h.pushEvent(turnStarted('t2'), 5)
    const ended = { ...turnCompleted('t2', 'interrupted'), stoppedByUser: true as const }
    h.pushEvent(ended, 6)
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'for Claude'])
  })

  it('and goes when the agent takes long to end the stopped turn before the one sent first', async () => {
    let runs = true
    const h = await stopped({
      ...oneWaits,
      'thread.history': () => ({ ...runningHistory(), running: runs }),
    })
    runs = false
    h.transport.emit('thread.queue', heldThere)
    h.send('and you too', { setup: CLAUDE })
    h.transport.emit('thread.queue', { ...heldThere, held: false })
    await wait(25_000)
    h.transport.emit('thread.queue', nothingWaits)
    await listedWent(h)
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
  })

  it('also when that Stop was pressed elsewhere while the chat was read again', async () => {
    let missed = false
    const h = await openChat({
      'thread.history': () =>
        missed
          ? { ...runningHistory(), running: false, events: [{ seq: 5, event: endedByStop }] }
          : runningHistory(),
    })
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    missed = true
    h.transport.emit('providerHistory.changed', { threadIds: ['th-1'] })
    await wait(4000)
    expect(went(h)).toEqual([])
    expect(h.of('chat.queue').at(-1)).toMatchObject({ held: true })
  })

  it('and goes after those on the server with its own Send now, turn or no turn', async () => {
    for (const ended of [true, false]) {
      const answers: Answers = {
        ...oneWaits,
        'thread.steerQueuedTurn': () => (h.transport.emit('thread.queue', nothingWaits), {}),
      }
      const h = await (ended ? stopped(answers) : openChat(answers))
      if (ended) h.transport.emit('thread.queue', heldThere)
      else h.send('for Claude', { setup: CLAUDE })
      await wait()
      const item = h.of('chat.queue').at(-1)!.items.at(-1)!
      expect(item).not.toBe('q1')
      h.service.handle({ type: 'chat.queued', chat: 'th-1', item })
      await wait()
      if (!ended) h.pushEvent(endedByStop, 4)
      await listedWent(h)
      expect(went(h)).toEqual(['claude-code', 'for Claude'])
    }
  })

  it('but goes when you sent again before the stopped turn had ended', async () => {
    const h = await openChat(running)
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    stop(h)
    h.send('and you too', { setup: CLAUDE })
    await wait()
    h.pushEvent(endedByStop, 4)
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'for Claude', 'and you too'])
  })

  it('but goes when its own Send now ended the turn', async () => {
    const h = await openChat(running)
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    const [item] = h.of('chat.queue').at(-1)!.items
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: item! })
    await wait()
    h.pushEvent(endedByStop, 4)
    await wait(4000)
    expect(went(h)).toEqual(['claude-code', 'for Claude'])
  })

  it('but goes after the turn when the Stop was refused', async () => {
    const h = await openChat({
      ...running,
      'thread.interrupt': () => {
        throw new Error('no')
      },
    })
    h.send('for Claude', { setup: CLAUDE })
    await wait()
    stop(h)
    await wait()
    expect(went(h)).toEqual([])
    h.pushEvent(turnCompleted(), 4)
    await wait()
    expect(went(h)).toEqual(['claude-code', 'for Claude'])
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

describe('what the server left out while a chat was read', () => {
  it('is read once that read is done, though later events have come since', async () => {
    const older = deferred()
    const log = [
      { seq: 10, event: turnStarted('t1') },
      { seq: 11, event: itemCompleted({ id: 'c1', type: 'command', command: 'ls' }) },
    ]
    let running = true
    const read = (params: { page?: { before?: string }; afterSeq?: number }) => {
      // Its newest page holds only steps: the one before it is asked for as well.
      if (params.page?.before) return older.promise
      const events = log.filter(({ seq }) => seq > (params.afterSeq ?? 0))
      const page = { olderCursor: null, snapshotSeq: log.at(-1)!.seq }
      return {
        events,
        running,
        page:
          params.afterSeq === undefined && log.length === 2 ? { ...page, olderCursor: 'x' } : page,
      }
    }
    const h = await openChat({ 'thread.history': read })
    // Left out for a window that reads slowly, and told by a gap in the numbers.
    const answer = itemCompleted({ id: 'a1', type: 'message', role: 'assistant', text: 'Done.' })
    log.push({ seq: 12, event: answer })
    h.transport.emitSequenceGap(5, 9)
    await wait()
    const end = { seq: 13, event: turnCompleted('t1') }
    log.push(end)
    running = false
    h.pushEvent(end.event, end.seq)
    older.resolve({ events: [], running: true, page: { olderCursor: null, snapshotSeq: 11 } })
    await wait(1000)
    const shown = h.of('chat.history').at(-1)!
    expect(shown.items.map((item) => item.id)).toContain('a1')
    expect(h.latestInfo().since).toBe(0)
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

  it('is not handed back after a reload while its agent comes back first', async () => {
    const first = await openChat({ 'thread.sendTurn': () => new Promise(() => {}) })
    first.send('on its way')
    await wait()
    const session = makeSession({ id: 'th-1', model: 'gpt-5.5', status: 'starting' })
    const second = engine({}, first.kept, undefined, [makeProject([session])])
    await wait()
    second.watch()
    await wait(15_000)
    expect(second.of('chat.draft')).toEqual([])
    expect(outboxOf(first.kept)).toHaveLength(1)
  })

  it('is shown after a reload, however long the server starts its agent', async () => {
    const first = await openChat({ 'thread.sendTurn': () => new Promise(() => {}) })
    first.send('on its way')
    await wait()
    const [{ id }] = outboxOf(first.kept) as [{ id: string }]

    let queue: object = { items: [], canSteer: false, held: false, starting: [id] }
    const second = engine({ 'thread.queue': () => queue }, first.kept)
    await wait()
    second.watch()
    second.open()
    const shown = () =>
      second
        .of('chat.history')
        .at(-1)
        ?.items.map((item) => item.id)
    await wait()
    expect(shown()).toEqual([id])
    await wait(10 * 60_000)
    expect(second.of('chat.draft')).toEqual([])
    expect(outboxOf(first.kept)).toHaveLength(1)

    // The agent did not start: the server no longer has it, and the words come back.
    queue = { items: [], canSteer: false, held: false }
    await wait(15_000)
    expect(second.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'th-1', parts: [{ text: 'on its way' }] }),
    ])
    expect(shown()).toEqual([])
    expect(outboxOf(first.kept)).toEqual([])
  })

  it('says that it waits while the connection is down, and is shown all along', async () => {
    const answered = deferred()
    const h = await openChat({ 'thread.sendTurn': () => answered.promise })
    h.send('on its way')
    await wait()
    h.transport.emitState('reconnecting')
    // One that is back within this says nothing.
    await wait(3900)
    expect(h.latestInfo().doing ?? '').toBe('')
    h.transport.emitState('connecting')
    await wait(200)
    expect(h.latestInfo().doing).toBe('Waiting for the connection')

    h.transport.emitState('open')
    await wait()
    expect(h.latestInfo().doing).toBe('')
    await wait(4100)
    expect(h.latestInfo().doing).toBe('Starting Codex')
    answered.resolve({ queued: false, turnId: 't2' })
    await wait()
    expect(h.latestInfo().doing).toBe('')
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
    expect(h.of('chat.draft')).toEqual([])
  })

  it('can be taken back while the connection is down, and goes by itself otherwise', async () => {
    const h = await openChat()
    h.transport.emitState('reconnecting')
    h.send('not this')
    h.send('but this')
    await wait(4 * 60_000)
    const [first, second] = outboxOf(h.kept) as [{ id: string }, { id: string }]
    h.service.handle({ type: 'chat.unqueue', id: 'x', chat: 'th-1', item: first.id })
    await wait()
    expect(h.of('chat.unqueued')).toEqual([{ type: 'chat.unqueued', id: 'x', ok: true }])
    expect(h.latestInfo().doing).toBe('Waiting for the connection')
    expect(outboxOf(h.kept)).toEqual([second])
    expect(h.asked('thread.sendTurn')).toEqual([])

    h.transport.emitState('open')
    await wait()
    expect(h.asked('thread.sendTurn')).toEqual([expect.objectContaining({ text: 'but this' })])
    expect(outboxOf(h.kept)).toEqual([])
    expect(h.of('chat.draft')).toEqual([])
  })

  it('is held by a Stop while the connection is down, until you send again', async () => {
    const h = await openChat()
    h.transport.emitState('reconnecting')
    h.send('wait with this')
    await wait(5000)
    expect(h.latestInfo().doing).toBe('Waiting for the connection')
    h.service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    expect(h.latestInfo().doing).toBe('')
    expect(h.of('chat.list').at(-1)!.chats[0]!.state).not.toBe('running')
    h.transport.emitState('open')
    await wait(60_000)
    expect(h.asked('thread.sendTurn')).toEqual([])
    expect(h.asked('thread.interrupt')).toEqual([])
    expect(h.latestInfo().doing).toBe('')

    h.send('now go')
    await wait()
    expect(went(h)).toEqual(['wait with this', 'now go'])
    expect(h.of('chat.draft')).toEqual([])
  })

  it('is held by that Stop, and the one before it, which the server may have, is stopped', async () => {
    const sent = deferred()
    const h = await openChat({ 'thread.sendTurn': () => sent.promise })
    h.send('with the server')
    await wait()
    h.send('written behind it')
    h.transport.emitState('reconnecting')
    await wait()
    h.service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    h.transport.emitState('open')
    sent.resolve({ queued: false, turnId: 't2' })
    await wait(1000)
    expect(went(h)).toEqual(['with the server'])
    expect(h.asked('thread.interrupt')).toHaveLength(1)
  })

  it('is stopped once it went after all, when the Stop ran out before it', async () => {
    const sent = deferred()
    let stops = 0
    const h = await openChat({
      'thread.sendTurn': () => sent.promise,
      'thread.interrupt': () => {
        stops += 1
        if (stops === 1) throw new Error('The request expired before it could be sent.')
        return {}
      },
    })
    h.send('with the server')
    await wait()
    h.service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    expect(stops).toBe(1)
    sent.resolve({ queued: false, turnId: 't2' })
    await wait()
    expect(stops).toBe(2)
  })

  it('is held by a Stop also while its picture is on its way', async () => {
    const picture = deferred()
    const h = await openChat({ 'attachments.saveImage': () => picture.promise })
    const image = { name: 'shot.png', mime: 'image/png', data: 'AAAA' }
    h.send([{ text: 'look ' }, { image }])
    await wait()
    h.transport.emitState('reconnecting')
    await wait()
    h.service.handle({ type: 'chat.stop', chat: 'th-1' })
    await wait()
    h.transport.emitState('open')
    picture.resolve({ path: 'E:/data/att/1.png' })
    await wait(1000)
    expect(h.asked('thread.sendTurn')).toEqual([])
    h.send('now go')
    await wait()
    expect(h.asked('thread.sendTurn')).toHaveLength(2)
  })

  it('leaves a new chat at rest when it is taken back before the connection is there', async () => {
    const h = await openChat()
    h.transport.emitState('reconnecting')
    h.send('hello', { chat: 'new:1', cwd: 'E:/work/app' })
    await wait()
    const row = () =>
      h
        .of('chat.list')
        .at(-1)!
        .chats.find(({ id }) => id === 'new:1')?.state
    expect(row()).toBe('running')
    const [{ id: item }] = outboxOf(h.kept) as [{ id: string }]
    h.service.handle({ type: 'chat.unqueue', id: 'x', chat: 'new:1', item })
    await wait()
    expect(row()).toBe('idle')
    h.transport.emitState('open')
    await wait(1000)
    expect(h.asked('thread.start')).toEqual([])
  })

  const newRow = (h: Awaited<ReturnType<typeof openChat>>) =>
    h
      .of('chat.list')
      .at(-1)!
      .chats.find(({ id }) => id === 'new:1')?.state
  const LOOK = [
    { text: 'look ' },
    { image: { name: 'shot.png', mime: 'image/png', data: 'AAAA' } },
    { file: { name: 'notes.txt', path: 'E:/work/app/notes.txt' } },
  ]

  it('makes its new chat once when the connection is back, with its picture and file', async () => {
    const h = await openChat({
      'thread.start': () => ({ threadId: 'th-new' }),
      'attachments.saveImage': () => ({ path: 'E:/data/att/1.png' }),
    })
    h.transport.emitState('reconnecting')
    h.send(LOOK, { chat: 'new:1', cwd: 'E:/work/app' })
    h.service.handle({ type: 'chat.open', chat: 'new:1' })
    await wait(4100)
    expect(newRow(h)).toBe('running')
    const shown = h.of('chat.history').findLast(({ chat }) => chat === 'new:1')!
    expect(shown.items).toEqual([expect.objectContaining({ kind: 'user' })])
    expect(h.latestInfo('new:1').doing).toBe('Waiting for the connection')
    expect(h.asked('thread.start')).toEqual([])

    h.transport.emitState('open')
    await wait(1000)
    expect(h.asked('thread.start')).toHaveLength(1)
    expect(h.asked('thread.sendTurn')).toEqual([
      expect.objectContaining({
        threadId: 'th-new',
        attachments: [expect.anything(), expect.anything()],
      }),
    ])
    expect(h.of('chat.draft')).toEqual([])
  })

  it('is back in its box, whole and in order, when the connection stays away', async () => {
    const h = await openChat()
    h.transport.emitState('reconnecting')
    h.send(LOOK)
    await wait(60_000)
    h.send('and this')
    await wait(3 * 60_000)
    expect(h.of('chat.draft')).toEqual([])
    await wait(61_000)
    const why = `That message wasn’t sent: ${PRODUCT_NAME} isn’t connected to its server.`
    expect(h.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'th-1', parts: LOOK, why }),
      expect.objectContaining({ chat: 'th-1', parts: [{ text: 'and this' }], why }),
    ])
    expect(outboxOf(h.kept)).toEqual([])
    expect(h.latestInfo().doing).toBe('')
    expect(h.of('chat.list').at(-1)!.chats[0]!.state).not.toBe('running')

    // Long after it was written nothing goes by itself; sent again, it waits anew.
    h.send('once more')
    await wait(60_000)
    expect(h.of('chat.draft')).toHaveLength(2)
    h.transport.emitState('open')
    await wait(1000)
    expect(went(h)).toEqual(['once more'])
  })

  it('is back in the box of its new chat too, which starts once it is sent again', async () => {
    const h = await openChat({ 'thread.start': () => ({ threadId: 'th-new' }) })
    h.transport.emitState('reconnecting')
    h.send('hello', { chat: 'new:1', cwd: 'E:/work/app' })
    await wait(5 * 60_000 + 1000)
    expect(newRow(h)).toBe('failed')
    expect(h.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'new:1', parts: [{ text: 'hello' }] }),
    ])
    h.transport.emitState('open')
    await wait(1000)
    expect(h.asked('thread.start')).toEqual([])
    h.send('hello', { chat: 'new:1', cwd: 'E:/work/app' })
    await wait(1000)
    expect(h.asked('thread.start')).toHaveLength(1)
    expect(went(h)).toEqual(['hello'])
  })

  it('is held by a Stop in a new chat as well, until you send again or send it now', async () => {
    const h = await openChat({ 'thread.start': () => ({ threadId: 'th-new' }) })
    h.transport.emitState('reconnecting')
    h.send('hello', { chat: 'new:1', cwd: 'E:/work/app' })
    await wait(5000)
    h.service.handle({ type: 'chat.stop', chat: 'new:1' })
    await wait()
    expect(newRow(h)).toBe('idle')
    h.transport.emitState('open')
    await wait(10 * 60_000)
    expect(h.asked('thread.start')).toEqual([])
    expect(h.of('chat.draft')).toEqual([])

    const [{ id: item }] = outboxOf(h.kept) as [{ id: string }]
    h.service.handle({ type: 'chat.queued', chat: 'new:1', item })
    await wait()
    expect(h.asked('thread.start')).toHaveLength(1)
    expect(went(h)).toEqual(['hello'])
    expect(h.asked('thread.interrupt')).toEqual([])
  })

  it('is not handed back while the server says that its agent is starting', async () => {
    const sent = deferred()
    let starting: string[] = []
    const h = await openChat({
      'thread.sendTurn': () => sent.promise,
      'thread.queue': () => ({ items: [], canSteer: false, held: false, starting }),
    })
    h.send('long start')
    await wait()
    starting = [(outboxOf(h.kept)[0] as { id: string }).id]
    const noReply = new Error('The server did not reply.')
    sent.reject(Object.assign(noReply, { name: 'IndeterminateRequestError' }))
    await wait(5 * 60_000)
    expect(h.of('chat.draft')).toEqual([])
    expect(outboxOf(h.kept)).toHaveLength(1)
    // It did not start after all: then the words come back.
    starting = []
    await wait(15_000)
    expect(h.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'th-1', parts: [{ text: 'long start' }] }),
    ])
    expect(outboxOf(h.kept)).toEqual([])
  })

  it('is handed back in the end when it never arrived, though another turn runs on', async () => {
    const first = await openChat({ 'thread.sendTurn': () => new Promise(() => {}) })
    first.send('on its way')
    await wait()
    const second = engine(running, first.kept)
    await wait()
    second.watch()
    await wait(60_000)
    expect(second.of('chat.draft')).toEqual([])
    await wait(120_000)
    expect(second.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'th-1', parts: [{ text: 'on its way' }] }),
    ])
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
