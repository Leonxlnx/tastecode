// Stop ends the turn in the window from the press, however long the server takes to hear it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  approvalRequested,
  approvalResolved,
  createChatHarness,
  deferred,
  itemCompleted,
  itemStarted,
  makeModel,
  makeProject,
  makeRoster,
  makeSession,
  makeSource,
  runningHistory,
  turnCompleted,
  turnStarted,
  type Answers,
} from './chat.test-support'
import { FLUSH_MS, STOP_CHECK_MS } from './service'

const roster = makeRoster(
  [makeSource('codex', 'Codex', {}, [makeModel('gpt-5.5', 'GPT-5.5', true)])],
  { source: 'codex', model: 'gpt-5.5' },
)
const PROJECTS = [
  makeProject([
    makeSession({ id: 'th-1', running: true, status: 'working' }),
    makeSession({ id: 'th-2', running: true, status: 'working' }),
  ]),
]
const wait = (ms = FLUSH_MS) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** A chat in the middle of a turn, on a server that answers a Stop when told. */
async function working(answers: Answers = {}) {
  const heard = deferred()
  const h = createChatHarness({
    roster,
    projects: PROJECTS,
    connect: true,
    defaultSetup: { agent: 'codex', model: 'gpt-5.5', effort: '', mode: 'ask' },
    defaults: {
      'thread.history': () => runningHistory(),
      'thread.interrupt': () => heard.promise,
      'thread.sendTurn': () => new Promise(() => {}),
      ...answers,
    },
  })
  await wait()
  h.watch()
  h.open()
  h.service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
  await wait()
  let seq = 1
  const push = (event: Parameters<typeof h.pushEvent>[0]) => h.pushEvent(event, ++seq)
  push(itemStarted({ id: 'm1', type: 'message', role: 'assistant' }))
  push({ type: 'item.delta', turnId: 't1', itemId: 'm1', textDelta: 'It ' })
  push(itemStarted({ id: 'c1', type: 'command', command: 'npm test' }))
  await wait()
  const stop = (chat = 'th-1') => h.service.handle({ type: 'chat.stop', chat })
  const state = (chat = 'th-1') =>
    h
      .of('chat.list')
      .at(-1)
      ?.chats.find((one) => one.id === chat)?.state
  /** What the window heard of the chat since: its rows, and pieces of text. */
  const since = (from: number) =>
    h.out.slice(from).flatMap((m) => (m.type === 'chat.events' ? m.events : []))
  return { ...h, heard, push, stop, state, since }
}

describe('Stop', () => {
  it('shows the turn stopped before the server has answered, and nothing of it after', async () => {
    const h = await working()
    const pressed = h.out.length
    h.stop()
    await Promise.resolve()
    expect(h.since(pressed)).toContainEqual({
      item: expect.objectContaining({ id: 'turn:t1', kind: 'turn', state: 'stopped' }),
    })
    expect(h.latestInfo().since).toBe(0)
    expect(h.state()).toBe('idle')

    const after = h.out.length
    h.push({ type: 'item.delta', turnId: 't1', itemId: 'm1', textDelta: 'went on' })
    h.push(itemStarted({ id: 'c2', type: 'command', command: 'npm run build' }))
    h.push(itemCompleted({ id: 'c1', type: 'command', command: 'npm test', text: 'ok' }))
    h.push(itemCompleted({ id: 'm1', type: 'message', role: 'assistant', text: 'It went on' }))
    h.push({ ...turnCompleted('t1', 'interrupted'), stoppedByUser: true } as never)
    h.heard.resolve({})
    await wait()
    expect(h.since(after).filter((event) => 'item' in event || 'add' in event)).toEqual([])
    expect(h.state()).toBe('idle')
    expect(h.asked('thread.history')).toHaveLength(1)

    // What was left out is there once the chat is looked at again.
    h.service.handle({ type: 'chat.shown', chat: 'th-1', shown: false })
    h.service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
    await wait()
    expect(h.asked('thread.history')).toHaveLength(2)
  })

  it('takes a message at once, which is not one that waits', async () => {
    const h = await working()
    h.stop()
    const pressed = h.out.length
    h.send('do this instead')
    await wait()
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
    const said = h
      .since(pressed)
      .flatMap((event) => ('item' in event && event.item.kind === 'user' ? [event.item] : []))
    expect(said).toHaveLength(1)
    expect(said[0]).not.toHaveProperty('queued')
    expect(h.state()).toBe('running')

    // The stopped turn's own end says nothing about the message sent since.
    h.push(turnCompleted('t1', 'interrupted'))
    await wait()
    expect(h.state()).toBe('running')
    h.push(turnStarted('t2'))
    h.push(itemStarted({ id: 'm2', turnId: 't2', type: 'message', role: 'assistant' }))
    h.push({ type: 'item.delta', turnId: 't2', itemId: 'm2', textDelta: 'Sure' })
    await wait()
    expect(h.since(pressed)).toContainEqual({ add: 'm2', text: 'Sure' })
  })

  it('does not say that the chat waits for you over what the stopped turn still asked', async () => {
    const h = await working()
    h.stop()
    h.push(approvalRequested({ id: 'a1', kind: 'command', command: 'rm -r build' }))
    await wait()
    expect(h.state()).toBe('idle')
    h.push(approvalResolved('a1'))
    h.push(turnCompleted('t1', 'interrupted'))
    await wait()
    expect(h.state()).toBe('idle')
    expect(JSON.stringify(h.since(0))).not.toContain('rm -r build')
  })

  it('shows what is still asked once the turn has ended: a helper that goes on', async () => {
    const h = await working()
    h.stop()
    h.push(approvalRequested({ id: 'a1', kind: 'command', command: 'npm publish' }))
    h.push(turnCompleted('t1', 'interrupted'))
    await wait()
    expect(JSON.stringify(h.since(0))).toContain('npm publish')
  })

  it('shows the turn running again when the server refuses it', async () => {
    const h = await working()
    h.stop()
    await wait()
    expect(h.state()).toBe('idle')
    h.heard.reject(new Error('the agent refused'))
    await wait()
    expect(h.state()).toBe('running')
    const shown = h.of('chat.history').at(-1)!
    expect(shown.items.some((item) => item.kind === 'turn')).toBe(false)
    expect(shown.info.since).toBeGreaterThan(0)
    expect(JSON.stringify(h.since(0))).toContain('the agent refused')
  })

  it('asks once more when the connection went before the server heard it', async () => {
    const h = await working()
    h.stop()
    await wait()
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    h.transport.emitState('reconnecting')
    const lost = new Error('Connection to the server was closed.')
    lost.name = 'IndeterminateRequestError'
    h.heard.reject(lost)
    await wait()
    h.transport.emitState('open')
    await wait(500)
    expect(h.asked('thread.interrupt')).toHaveLength(2)
    expect(h.state()).toBe('idle')
    // The turn it is for goes on meanwhile, unseen.
    const later = h.out.length
    h.push({ type: 'item.delta', turnId: 't1', itemId: 'm1', textDelta: 'went on' })
    await wait()
    expect(h.since(later)).toEqual([])
  })

  it('leaves it at one Stop while the server has yet to answer, whatever is read meanwhile', async () => {
    const h = await working()
    h.stop()
    h.send('do this instead')
    await wait()
    // The chat is read again and still running there: a second Stop would take the message back.
    h.transport.emitState('reconnecting')
    h.transport.emitState('open')
    await wait(500)
    expect(h.asked('thread.history')).toHaveLength(2)
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    expect(h.state()).toBe('running')
  })

  it('keeps a message that waits for the stopped turn when the connection goes meanwhile', async () => {
    const taken = deferred()
    let waiting: string[] = []
    let ended = false
    const h = await working({
      'thread.history': () => runningHistory('t1', { running: !ended, events: [] }),
      'thread.sendTurn': ({ clientSubmissionId }: { clientSubmissionId: string }) => {
        waiting = [clientSubmissionId]
        return taken.promise
      },
      // The server has taken it; its agent still ends what it was told to stop.
      'thread.queue': () => ({ items: [], canSteer: false, starting: waiting }),
    })
    h.stop()
    h.send('do this instead')
    await wait()
    const [id] = waiting
    h.transport.emitState('reconnecting')
    const lost = new Error('Connection to the server was closed.')
    lost.name = 'IndeterminateRequestError'
    taken.reject(lost)
    h.heard.resolve({})
    ended = true
    await wait()
    h.transport.emitState('open')
    await wait(500)
    expect(h.of('chat.draft')).toEqual([])

    // It starts, and is there once.
    waiting = []
    h.push(turnStarted('t2'))
    h.push(
      itemCompleted({
        id: id!,
        turnId: 't2',
        type: 'message',
        role: 'user',
        text: 'do this instead',
      }),
    )
    await wait(5000)
    expect(h.of('chat.draft')).toEqual([])
    expect(h.state()).toBe('running')
    const said = new Set(
      h
        .since(0)
        .flatMap((event) => ('item' in event && event.item.kind === 'user' ? [event.item.id] : [])),
    )
    expect([...said]).toEqual([id])
  })

  it('reads the chat anew once it is looked at, also when the end came with a reconnect', async () => {
    let ended = false
    const h = await working({
      'thread.history': () =>
        ended
          ? {
              ...runningHistory(),
              running: false,
              events: [{ seq: 9, event: turnCompleted('t1', 'interrupted') }],
            }
          : runningHistory(),
    })
    h.stop()
    h.push(itemStarted({ id: 'c2', type: 'command', command: 'npm run build' }))
    await wait()
    ended = true
    h.transport.emitState('reconnecting')
    h.transport.emitState('open')
    await wait(500)
    const read = h.asked('thread.history').length
    // Nothing is added under the eye.
    await wait(5000)
    expect(h.asked('thread.history')).toHaveLength(read)
    h.service.handle({ type: 'chat.shown', chat: 'th-1', shown: false })
    h.service.handle({ type: 'chat.shown', chat: 'th-1', shown: true })
    await wait()
    expect(h.asked('thread.history')).toHaveLength(read + 1)
  })

  it('stops the helpers that go on after the turn, and says so when they cannot be', async () => {
    const h = await working()
    h.push(turnCompleted('t1'))
    await wait()
    expect(h.state()).toBe('idle')
    h.stop()
    expect(h.asked('thread.interrupt')).toEqual([{ threadId: 'th-1' }])
    const from = h.out.length
    h.heard.reject(new Error('not now'))
    await wait()
    expect(JSON.stringify(h.since(from))).toContain('not now')
    expect(h.state()).toBe('idle')
    // The next message is not held back by it.
    h.send('go on')
    await wait()
    expect(h.asked('thread.sendTurn')).toMatchObject([{ text: 'go on' }])
  })

  it('puts a chat at rest at once that is not open here', async () => {
    const h = await working()
    expect(h.state('th-2')).toBe('running')
    h.stop('th-2')
    await Promise.resolve()
    expect(h.state('th-2')).toBe('idle')
    expect(h.asked('thread.interrupt')).toEqual([{ threadId: 'th-2' }])
  })

  it('ends the turn as it starts when it was pressed for the message on its way', async () => {
    const h = await working()
    h.push(turnCompleted('t1'))
    await wait()
    h.send('go on')
    await wait()
    h.stop()
    const pressed = h.out.length
    h.push(turnStarted('t2'))
    h.push(itemStarted({ id: 'm2', turnId: 't2', type: 'message', role: 'assistant' }))
    h.push({ type: 'item.delta', turnId: 't2', itemId: 'm2', textDelta: 'Sure' })
    await wait()
    expect(h.state()).toBe('idle')
    expect(h.since(pressed).some((event) => 'add' in event)).toBe(false)
    expect(h.latestInfo().since).toBe(0)
  })

  it('stops a turn again that the server runs on with, and never lists it as working', async () => {
    let running = true
    let stops = 0
    const taken = deferred()
    const h = await working({
      'thread.history': () => runningHistory('t1', { running }),
      // The first one found nothing to stop, as it was read before its message counted.
      'thread.interrupt': () => {
        if (++stops > 1) {
          running = false
          h.push(turnCompleted('t2', 'interrupted'))
        }
        return {}
      },
      'thread.sendTurn': () => taken.promise,
    })
    h.push(turnCompleted('t1'))
    await wait()
    h.send('go on')
    await wait()
    h.stop()
    await wait()
    expect(stops).toBe(1)
    h.push(turnStarted('t2'))
    taken.resolve({ queued: false, turnId: 't2' })
    await wait()
    expect(h.state()).toBe('idle')
    await wait(STOP_CHECK_MS)
    expect(stops).toBe(2)
    expect(h.state()).toBe('idle')
    // What you send then runs as ever, and nothing asks for a further Stop.
    await wait(STOP_CHECK_MS * 5)
    expect(stops).toBe(2)
  })

  it('sends no further Stop for a message that you sent since', async () => {
    const h = await working({ 'thread.interrupt': () => ({}) })
    h.push(turnCompleted('t1'))
    await wait()
    h.send('go on')
    await wait()
    h.stop()
    await wait()
    // Its turn starts though the Stop was answered, and you write again.
    h.push(turnStarted('t2'))
    h.send('no, this')
    await wait(STOP_CHECK_MS * 3)
    expect(h.asked('thread.interrupt')).toHaveLength(1)
  })

  it('shows the turn that runs on, and does not stop it, once you have written again', async () => {
    const h = await working({
      'thread.interrupt': () => ({}),
      // The server still has the turn: a Stop now would hold this message too.
      'thread.sendTurn': ({ clientSubmissionId }: { clientSubmissionId: string }) => ({
        queued: true,
        queuedTurn: { id: clientSubmissionId, text: 'now this', attachments: [], createdAt: 5 },
      }),
    })
    h.stop()
    await wait()
    h.send('now this')
    await wait(STOP_CHECK_MS * 3)
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    expect(h.state()).toBe('running')
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
  })

  it('shows a turn running that no Stop ends', async () => {
    const h = await working({ 'thread.interrupt': () => ({}) })
    h.stop()
    await wait()
    expect(h.state()).toBe('idle')
    await wait(STOP_CHECK_MS * 6)
    expect(h.state()).toBe('running')
    expect(h.asked('thread.interrupt')).toHaveLength(4)
    const from = h.out.length
    h.push(itemStarted({ id: 'm3', type: 'message', role: 'assistant' }))
    h.push({ type: 'item.delta', turnId: 't1', itemId: 'm3', textDelta: 'Still here' })
    await wait()
    expect(h.since(from).some((event) => 'add' in event)).toBe(true)
  })

  it('tells an account picked while the agent starts for a message at once', async () => {
    const taken = deferred()
    const h = await working({
      'thread.changeProvider': () => ({ waiting: true }),
      'thread.sendTurn': () => taken.promise,
    })
    h.push(turnCompleted('t1'))
    await wait()
    h.send('go on')
    await wait()
    h.service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work' } })
    await wait()
    expect(h.asked('thread.changeProvider')).toMatchObject([
      { accountId: 'work', when: 'afterTurn' },
    ])
    h.service.handle({
      type: 'chat.setup',
      chat: 'th-1',
      setup: { account: 'work', accountWhen: 'now' },
    })
    await wait()
    expect(h.asked('thread.changeProvider').at(-1)).toMatchObject({
      accountId: 'work',
      when: 'stop',
    })
    // The message is with the server, which sends it on there: nothing comes back or goes twice.
    taken.resolve({ queued: false, turnId: 't2' })
    await wait()
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
    expect(h.of('chat.draft')).toEqual([])
  })

  it('ends the start of the next account’s agent that a message waits for', async () => {
    const moved = deferred()
    const h = await working({
      'thread.changeProvider': () => moved.promise,
      'thread.interrupt': () => ({}),
    })
    h.push(turnCompleted('t1'))
    await wait()
    h.service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work' } })
    h.send('go on')
    await wait()
    expect(h.asked('thread.changeProvider')).toHaveLength(1)
    h.stop()
    await Promise.resolve()
    expect(h.state()).toBe('idle')
    expect(h.asked('thread.interrupt')).toEqual([{ threadId: 'th-1' }])
    moved.reject(new Error('The move was stopped.'))
    await wait()
    expect(h.asked('thread.sendTurn')).toEqual([])
    expect(h.of('chat.draft')).toMatchObject([{ chat: 'th-1', parts: [{ text: 'go on' }] }])
  })
})

// The server announces no list for a turn that begins or ends, so its rows say neither.
describe('how many chats work, for what must wait for them', () => {
  it('counts a chat from its turn’s start to its end, and one until its Stop is through', async () => {
    const h = await working()
    const heard = vi.fn()
    h.service.onWork(heard)
    // As the list said when it was read.
    expect(h.service.working('codex')).toBe(2)
    expect(h.service.working('claude-code')).toBe(0)

    h.pushEvent(turnCompleted('t9'), 9, 'th-2')
    await Promise.resolve()
    expect(h.service.working('codex')).toBe(1)
    expect(heard).toHaveBeenCalledOnce()

    h.pushEvent(turnStarted('t10'), 10, 'th-2')
    await Promise.resolve()
    expect(h.service.working('codex')).toBe(2)

    // At rest to you at once, but its agent still has to hear it.
    h.stop()
    await Promise.resolve()
    expect(h.state()).toBe('idle')
    expect(h.service.working('codex')).toBe(2)
    h.push({ ...turnCompleted('t1', 'interrupted'), stoppedByUser: true } as never)
    await Promise.resolve()
    expect(h.service.working('codex')).toBe(1)
  })
})

describe('Stop in a new chat, before the server has it', () => {
  /** A chat whose agent is being started. */
  async function starting(answers: Answers = {}) {
    const start = deferred()
    const starts = [start.promise]
    const h = await working({
      'thread.start': () => starts.shift() ?? { threadId: 'th-new' },
      'thread.interrupt': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't9' }),
      ...answers,
    })
    h.send('go', { chat: 'new-1', cwd: 'E:/work/app' })
    await wait()
    expect(h.state('new-1')).toBe('running')
    return { ...h, start }
  }
  const drafts = (h: Awaited<ReturnType<typeof starting>>) =>
    h.of('chat.draft').map(({ chat, parts }) => ({ chat, parts }))

  it('has it at rest from the press, with the words in its box, and calls its start off', async () => {
    const h = await starting()
    h.stop('new-1')
    await Promise.resolve()
    expect(h.state('new-1')).toBe('idle')
    expect(drafts(h)).toEqual([{ chat: 'new-1', parts: [{ text: 'go' }] }])
    expect(h.asked('thread.interrupt')).toEqual([{ threadId: 'new-1' }])
    h.start.reject(new Error('turn cancelled while resuming'))
    await wait()
    expect(h.state('new-1')).toBe('idle')
    expect(drafts(h)).toHaveLength(1)
    expect(h.asked('thread.sendTurn')).toEqual([])

    h.send('go on', { chat: 'new-1', cwd: 'E:/work/app' })
    await wait()
    expect(h.asked('thread.start')).toHaveLength(2)
    expect(h.asked('thread.sendTurn')).toMatchObject([{ threadId: 'th-new', text: 'go on' }])
    expect(h.state('new-1')).toBe('running')
  })

  it('sends nothing of it when its agent was up before the Stop got there', async () => {
    const h = await starting()
    h.stop('new-1')
    h.send('better this', { chat: 'new-1', cwd: 'E:/work/app' })
    h.start.resolve({ threadId: 'th-made' })
    await wait()
    expect(h.asked('thread.start')).toHaveLength(1)
    expect(h.asked('thread.sendTurn')).toMatchObject([{ threadId: 'th-made', text: 'better this' }])
  })

  it('makes the chat all the same for a Stop that another message follows, and sends both', async () => {
    const h = await starting()
    h.service.handle({ type: 'chat.stop', chat: 'new-1', keep: true })
    h.send('and in blue', { chat: 'new-1' })
    await wait()
    expect(h.state('new-1')).toBe('running')
    const before = h.transport.requests.length
    h.start.resolve({ threadId: 'th-made' })
    await wait()
    expect(h.asked('thread.start')).toHaveLength(1)
    const went = h.transport.requests
      .slice(before)
      .filter(({ method }) => method === 'thread.sendTurn' || method === 'thread.interrupt')
    expect(went.map(({ method, params }) => ({ method, params }))).toMatchObject([
      { method: 'thread.sendTurn', params: { text: 'go' } },
      { method: 'thread.interrupt', params: { threadId: 'th-made' } },
      { method: 'thread.sendTurn', params: { text: 'and in blue' } },
    ])
    expect(drafts(h)).toEqual([])
  })

  it('hands all the words of a side chat back as a side chat’s', async () => {
    const h = await starting({ 'thread.start': () => new Promise(() => {}) })
    h.send('look here', { chat: 'side-1', cwd: 'E:/work/app', kind: 'side' })
    h.send('and there', { chat: 'side-1' })
    await wait()
    h.stop('side-1')
    await wait()
    expect(h.of('chat.draft').map(({ parts, gone, kind }) => ({ parts, gone, kind }))).toEqual([
      { parts: [{ text: 'look here' }], gone: true, kind: 'side' },
      { parts: [{ text: 'and there' }], gone: true, kind: 'side' },
    ])
  })

  it('says no longer that a message was not sent once the next one is', async () => {
    const h = await starting()
    const says = () => {
      h.open('new-1')
      const shown = h.of('chat.history').filter(({ chat }) => chat === 'new-1')
      return JSON.stringify(shown.at(-1)?.items).includes('was stopped while its agent')
    }
    h.stop('new-1')
    // The server had made the chat before it heard the Stop.
    h.start.resolve({ threadId: 'th-made' })
    await wait()
    expect(says()).toBe(true)
    h.send('go on', { chat: 'new-1' })
    await wait()
    expect(h.asked('thread.sendTurn')).toMatchObject([{ threadId: 'th-made', text: 'go on' }])
    expect(says()).toBe(false)
  })

  it('does not start it at all when its folder was still being made', async () => {
    const made = deferred()
    const h = await working({
      'projects.createChatFolder': () => made.promise,
      'projects.remove': () => ({}),
      'thread.start': () => ({ threadId: 'th-new' }),
    })
    h.send('go', { chat: 'new-1', cwd: '' })
    await wait()
    h.stop('new-1')
    made.resolve({ path: 'E:/chats/1', name: '1', pinned: false, createdAt: 1, chat: true })
    await wait()
    expect(h.state('new-1')).toBe('idle')
    expect(h.asked('thread.start')).toEqual([])
    expect(h.asked('thread.interrupt')).toEqual([])
    expect(h.asked('projects.remove')).toEqual([{ path: 'E:/chats/1' }])
  })
})

describe('Stop while the connection is away', () => {
  const lost = () => Object.assign(new Error('gone'), { name: 'IndeterminateRequestError' })
  const LONG = STOP_CHECK_MS * 8
  /** What the server was asked to do in the chat, in this order. */
  const told = (h: Awaited<ReturnType<typeof working>>) =>
    h.transport.requests
      .filter(({ method }) =>
        ['thread.start', 'thread.interrupt', 'thread.changeProvider', 'thread.sendTurn'].includes(
          method,
        ),
      )
      .map(({ method }) => method.slice('thread.'.length))
  /** At rest, on a server that takes everything. */
  async function quiet(answers: Answers = {}) {
    let running = true
    const h = await working({
      'thread.history': () => runningHistory('t1', { running }),
      'projects.list': () => ({
        projects: [
          makeProject([
            makeSession({ id: 'th-1', running, status: running ? 'working' : 'ready' }),
          ]),
        ],
      }),
      'thread.interrupt': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
      'thread.start': () => ({ threadId: 'th-new' }),
      ...answers,
    })
    const runs = (on: boolean) => (running = on)
    h.push(turnCompleted('t1'))
    runs(false)
    await wait()
    return { ...h, runs }
  }

  it('holds the message of a new chat, however often it is pressed', async () => {
    const h = await quiet()
    h.transport.emitState('reconnecting')
    h.send('go', { chat: 'new-1', cwd: 'E:/work/app' })
    await wait()
    h.stop('new-1')
    h.stop('new-1')
    await Promise.resolve()
    expect(h.state('new-1')).toBe('idle')
    h.transport.emitState('open')
    h.stop('new-1')
    await wait(LONG)
    expect(h.state('new-1')).toBe('idle')
    expect(told(h)).toEqual([])
    // It stands in its chat still, and goes once with the next one.
    expect(h.of('chat.draft')).toEqual([])
    h.send('now go', { chat: 'new-1', cwd: 'E:/work/app' })
    await wait(LONG)
    expect(told(h)).toEqual(['start', 'sendTurn', 'sendTurn'])
    expect(h.asked('thread.sendTurn')).toMatchObject([{ text: 'go' }, { text: 'now go' }])
    expect(h.state('new-1')).toBe('running')
  })

  it('calls the start off that the server was asked for, also when that ran out before', async () => {
    const start = deferred()
    const off = deferred()
    const offs = [off.promise]
    const h = await quiet({
      'thread.start': () => start.promise,
      'thread.interrupt': () => offs.shift() ?? {},
    })
    h.send('go', { chat: 'new-1', cwd: 'E:/work/app' })
    await wait()
    h.transport.emitState('reconnecting')
    await wait()
    h.stop('new-1')
    await Promise.resolve()
    expect(h.state('new-1')).toBe('idle')
    expect(h.of('chat.draft')).toMatchObject([{ chat: 'new-1', parts: [{ text: 'go' }] }])
    off.reject(new Error('The request expired before it could be sent.'))
    await wait(60_000)
    expect(h.asked('thread.interrupt')).toHaveLength(1)
    // The start goes again now, and the Stop right behind it.
    h.transport.emitState('open')
    await wait()
    expect(h.asked('thread.interrupt')).toEqual([{ threadId: 'new-1' }, { threadId: 'new-1' }])
    start.reject(new Error('turn cancelled while resuming'))
    await wait(LONG)
    expect(told(h)).toEqual(['start', 'interrupt', 'interrupt'])
    expect(h.state('new-1')).toBe('idle')
    expect(h.of('chat.draft')).toHaveLength(1)
  })

  it('goes before what you wrote after it, once the chat is read again', async () => {
    const h = await quiet()
    h.push(turnStarted('t3'))
    h.runs(true)
    await wait()
    const answers = [deferred(), deferred()]
    const [first, second] = answers
    h.answers['thread.interrupt'] = () => answers.shift()!.promise
    h.stop()
    h.transport.emitState('reconnecting')
    h.send('do this instead')
    await wait()
    // Its time ran out: whether the server had it is not known.
    first!.reject(lost())
    await wait(60_000)
    expect(told(h)).toEqual(['interrupt'])

    const read = deferred()
    h.answers['thread.history'] = () => read.promise
    h.transport.emitState('open')
    await wait()
    expect(told(h)).toEqual(['interrupt'])
    read.resolve(runningHistory('t3', { running: true, events: [] }))
    await wait()
    expect(told(h)).toEqual(['interrupt', 'interrupt', 'sendTurn'])
    h.push(turnCompleted('t3', 'interrupted'))
    second!.resolve({})
    h.push(turnStarted('t4'))
    await wait(LONG)
    expect(told(h)).toHaveLength(3)
    expect(h.state()).toBe('running')
  })

  it('is over for a message that you sent once the connection was back', async () => {
    const h = await quiet()
    h.push(turnStarted('t3'))
    h.runs(true)
    await wait()
    const answer = deferred()
    h.answers['thread.interrupt'] = () => answer.promise
    h.stop()
    h.transport.emitState('reconnecting')
    await wait()
    answer.reject(lost())
    await wait(60_000)
    // The turn has ended meanwhile, and the list comes late.
    h.runs(false)
    const list = deferred()
    h.answers['projects.list'] = () => list.promise
    h.transport.emitState('open')
    await wait()
    h.send('now this')
    await wait()
    h.push(turnStarted('t4'))
    h.runs(true)
    await wait()
    list.resolve({
      projects: [makeProject([makeSession({ id: 'th-1', running: true, status: 'working' })])],
    })
    await wait(LONG)
    expect(told(h)).toEqual(['interrupt', 'sendTurn'])
    expect(h.state()).toBe('running')
  })

  it('ends nothing that was started elsewhere since', async () => {
    const h = await quiet()
    const sent = deferred()
    h.answers['thread.sendTurn'] = () => sent.promise
    h.send('go on')
    await wait()
    h.stop()
    await wait()
    sent.reject(new Error('turn cancelled while resuming'))
    await wait()
    h.transport.emitState('reconnecting')
    await wait(60_000)
    h.runs(true)
    h.transport.emitState('open')
    await wait(LONG)
    expect(told(h)).toEqual(['sendTurn', 'interrupt'])
    expect(h.state()).toBe('running')
  })

  it('ends the move that was asked for, and holds its message', async () => {
    const moved = deferred()
    const h = await quiet({ 'thread.changeProvider': () => moved.promise })
    h.service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work' } })
    h.send('go on')
    await wait()
    h.transport.emitState('reconnecting')
    await wait()
    h.stop()
    await wait()
    expect(told(h)).toEqual(['changeProvider', 'interrupt'])
    expect(h.state()).toBe('idle')
    h.transport.emitState('open')
    moved.reject(new Error('The move was stopped.'))
    await wait(LONG)
    expect(told(h)).toEqual(['changeProvider', 'interrupt'])
    expect(h.state()).toBe('idle')
  })

  it.each([
    ['', {}, 'afterTurn'],
    [' and at once', { accountWhen: 'now' as const }, 'stop'],
  ])('sends a waiting message once, with the account picked meanwhile%s', async (_, when, how) => {
    const h = await quiet({ 'thread.changeProvider': () => ({}) })
    h.transport.emitState('reconnecting')
    h.send('go on')
    await wait(5000)
    h.service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work', ...when } })
    await wait(5000)
    expect(told(h)).toEqual([])
    h.transport.emitState('open')
    await wait(LONG)
    expect(told(h)).toEqual(['changeProvider', 'sendTurn'])
    expect(h.asked('thread.changeProvider')).toMatchObject([{ accountId: 'work', when: how }])
    expect(h.of('chat.draft')).toEqual([])
  })

  it('starts a new chat that waits with the account picked meanwhile', async () => {
    const h = await quiet()
    h.transport.emitState('reconnecting')
    h.send('go', { chat: 'new-1', cwd: 'E:/work/app' })
    await wait()
    h.service.handle({ type: 'chat.setup', chat: 'new-1', setup: { account: 'work' } })
    await wait()
    h.transport.emitState('open')
    await wait(LONG)
    expect(told(h)).toEqual(['start', 'sendTurn'])
    expect(h.asked('thread.start')).toMatchObject([{ accountId: 'work' }])
  })
})
