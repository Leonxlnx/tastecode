import type { ClientMessage, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createChatService } from '../chat/service'
import { createConnection } from '../core/connection'
import type { DomainEvent, Item, MethodName, ResultOf, Subagent } from '../core/dev'
import { createEmitter } from '../core/emitter'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore, Source } from '../core/types'
import { createHelpersService, SAVED_POLL_MS, STOP_WAIT_MS } from './service'

type Projects = ResultOf<'projects.list'>['projects']

const PROJECTS: Projects = [
  {
    path: 'E:/work/app',
    name: 'app',
    pinned: false,
    createdAt: 1,
    sessions: [
      { id: 'th-1', title: 'Codex chat', provider: 'codex', createdAt: 100, running: true },
      { id: 'th-2', title: 'Claude chat', provider: 'claude-code', createdAt: 100, running: false },
    ],
  },
]

const source = (provider: 'codex' | 'claude-code', saved: boolean): Source => ({
  id: provider,
  ref: { provider },
  name: provider === 'codex' ? 'Codex' : 'Claude Code',
  installed: true,
  auth: 'authenticated',
  capabilities: {
    steer: false,
    fork: false,
    interrupt: true,
    reasoningItems: true,
    approvals: true,
    images: true,
    subagents: 'progress',
    ...(saved ? { subagentTranscript: true, subagentStop: true } : {}),
  },
  models: [],
  modelsState: 'ready',
})
const SOURCES = [
  source('codex', false),
  {
    ...source('claude-code', true),
    models: [
      {
        id: 'sonnet',
        displayName: 'Sonnet 5.6',
        isDefault: true,
        reasoningEfforts: [],
        serviceTiers: [],
      },
    ],
  },
]

/** Claude Code's and Codex's accounts as the server lists them: each the default one and a
    further one. */
const ACCOUNTS: Array<{
  id: string
  provider: 'claude-code' | 'codex'
  label: string
  managed: boolean
  home?: string
  email?: string
}> = [
  { id: 'default', provider: 'claude-code', label: 'Default', managed: false },
  {
    id: 'work',
    provider: 'claude-code',
    label: 'Work',
    home: 'E:/data/accounts/work',
    managed: true,
    email: 'work@example.com',
  },
  { id: 'default', provider: 'codex', label: 'Default', managed: false, email: 'me@example.com' },
  { id: 'spare', provider: 'codex', label: 'Spare', home: 'E:/data/accounts/spare', managed: true },
]

const roster: RosterStore & { accounts(provider: string): typeof ACCOUNTS } = {
  accounts: (provider) => ACCOUNTS.filter((one) => one.provider === provider),
  known: true,
  sources: () => SOURCES,
  source: (id) => SOURCES.find((one) => one.id === id),
  defaults: () => ({ source: 'codex', model: '' }),
  activeAccount: () => undefined,
  subscribe: () => () => {},
}

function memory(): Kept {
  const all = new Map<string, string>()
  return {
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

const agent = (over: Partial<Subagent> = {}): Subagent => ({
  id: 'a1',
  name: 'Explore',
  description: 'Find the token refresh',
  state: 'running',
  ...over,
})

const call = (
  id: string,
  subagent: Subagent,
  status: Item['status'] = 'started',
  thread = 't1',
): Item => ({
  id,
  turnId: thread,
  type: 'tool_call',
  status,
  text: 'Agent',
  createdAt: 1000,
  subagent,
})

const turn = (threadId = 'th-1'): DomainEvent => ({
  type: 'turn.started',
  turn: { id: 't1', threadId, status: 'running', createdAt: 900 },
})

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

/** The engine's chat and helpers halves, wired as engine/index.ts wires them. */
function engine(answers: Answers = {}) {
  const base: Answers = {
    'projects.list': () => ({ projects: PROJECTS }),
    'thread.history': () => ({
      events: [],
      running: false,
      page: { olderCursor: null, snapshotSeq: 0 },
    }),
    'thread.settings': () => ({}),
    'thread.queue': () => ({ items: [], canSteer: false }),
    'thread.subagents': () => ({ subagents: [] }),
  }
  const all = { ...base, ...answers }
  const resolver: TestRequestResolver = (method, params) => {
    const answer = all[method]
    if (!answer) throw new Error(`Unhandled test request: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const projects = createProjectsStore(connection)
  const { emit, on } = createEmitter()
  const kept = memory()
  const chat = createChatService({ connection, projects, roster, emit, kept })
  const helpers = createHelpersService({ connection, projects, roster, emit, kept })
  on(helpers.heard)
  const out: HostMessage[] = []
  on((message) => void out.push(message))
  connection.connect()
  const send = (message: ClientMessage) => {
    if (helpers.handles(message)) helpers.handle(message)
    else if (message.type.startsWith('chat.')) chat.handle(message as never)
  }
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((message): message is Extract<HostMessage, { type: T }> => message.type === type)
  const lists = (id: string) => of('chat.helpers').filter((message) => message.chat === id)
  const asked = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  return { transport, send, out, of, lists, asked }
}

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('chat.helpers', () => {
  it('lists the helpers the chat’s rows show, and keeps the list current', async () => {
    const history = [
      { seq: 1, event: turn() },
      {
        seq: 2,
        event: {
          type: 'item.started',
          item: call('c1', agent({ toolUses: 2, model: 'gpt-6-luna' })),
        },
      },
    ] satisfies { seq: number; event: DomainEvent }[]
    const { send, lists, transport, of } = engine({
      'thread.history': () => ({
        events: history,
        running: true,
        page: { olderCursor: null, snapshotSeq: 2 },
      }),
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.open', chat: 'th-1' })
    await wait()
    // The chat's own row carries it.
    const opened = of('chat.history').at(-1)
    expect(opened?.items[0]).toMatchObject({ helper: { item: 'c1', name: 'Explore', tools: 2 } })

    send({ type: 'chat.helpers', chat: 'th-1', watch: true })
    await wait(30)
    expect(lists('th-1').at(-1)?.helpers).toEqual([
      {
        item: 'c1',
        name: 'Explore',
        task: 'Find the token refresh',
        state: 'running',
        tools: 2,
        agent: 'codex',
        model: 'gpt-6-luna',
        modelName: 'gpt-6-luna',
        on: 'Codex · gpt-6-luna',
        at: 1000,
      },
    ])

    // It finishes: the list says so, with what it reported.
    transport.emit('thread.event', {
      threadId: 'th-1',
      seq: 3,
      event: {
        type: 'item.completed',
        item: call(
          'c1',
          agent({
            state: 'completed',
            model: 'gpt-6-luna',
            toolUses: 5,
            durationMs: 41_000,
            summary: 'It is in auth.ts',
          }),
          'completed',
        ),
      },
    })
    await wait(60)
    expect(lists('th-1').at(-1)?.helpers).toEqual([
      {
        item: 'c1',
        name: 'Explore',
        task: 'Find the token refresh',
        state: 'done',
        tools: 5,
        agent: 'codex',
        model: 'gpt-6-luna',
        modelName: 'gpt-6-luna',
        on: 'Codex · gpt-6-luna',
        at: 1000,
        ms: 41_000,
        report: 'It is in auth.ts',
      },
    ])
  })

  it('says there are none only once it knows, also when watched before the projects came', async () => {
    let come = (_: unknown) => {}
    const { send, lists } = engine({
      'projects.list': () => new Promise((resolve) => (come = resolve)),
      'thread.subagents': () => ({
        subagents: [{ itemId: 'c1', createdAt: 1000, subagent: agent() }],
      }),
    })
    send({ type: 'chat.helpers', chat: 'th-1', watch: true })
    send({ type: 'chat.helpers', chat: 'draft-1', watch: true })
    await wait(60)
    expect(lists('th-1')).toEqual([])
    expect(lists('draft-1')).toEqual([])
    come({ projects: PROJECTS })
    await wait(60)
    expect(lists('th-1').map((one) => one.helpers.map((helper) => helper.item))).toEqual([['c1']])
    expect(lists('draft-1').map((one) => one.helpers)).toEqual([[]])
  })

  it('tells nothing for streamed text, and only a change', async () => {
    const { send, lists, transport } = engine({
      'thread.history': () => ({
        events: [
          { seq: 1, event: turn() },
          { seq: 2, event: { type: 'item.started', item: call('c1', agent()) } },
        ],
        running: true,
        page: { olderCursor: null, snapshotSeq: 2 },
      }),
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.open', chat: 'th-1' })
    send({ type: 'chat.helpers', chat: 'th-1', watch: true })
    await wait(60)
    const told = lists('th-1').length
    for (let i = 0; i < 50; i++)
      transport.emit('thread.event', {
        threadId: 'th-1',
        seq: 3 + i,
        event: { type: 'item.delta', turnId: 't1', itemId: 'say', textDelta: 'more ' },
      })
    await wait(60)
    expect(lists('th-1').length).toBe(told)
  })

  it('adds the helpers TasteCode started that aren’t on a page read yet, with where they run', async () => {
    const { send, lists } = engine({
      'thread.subagents': () => ({
        subagents: [
          {
            itemId: 'old',
            createdAt: 50,
            subagent: agent({
              id: 'a9',
              name: 'Reviewer',
              state: 'completed',
              provider: 'claude-code',
              model: 'claude-sonnet-5-6',
              threadId: 'child-9',
              summary: 'Looks fine',
            }),
          },
        ],
      }),
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.helpers', chat: 'th-1', watch: true })
    await wait(60)
    expect(lists('th-1').at(-1)?.helpers).toEqual([
      {
        item: 'old',
        account: 'default',
        name: 'Reviewer',
        task: 'Find the token refresh',
        state: 'done',
        at: 50,
        report: 'Looks fine',
        // On another agent with several accounts, the one it runs as.
        source: 'claude-code',
        agent: 'claude-code',
        model: 'claude-sonnet-5-6',
        modelName: 'Sonnet 5.6',
        on: 'Claude Code · Sonnet 5.6',
        transcript: 'live',
      },
    ])
  })

  it('names the account a helper runs on when it isn’t its chat’s own, or on another agent with several', async () => {
    const helper = (id: string, over: Partial<Subagent>) => ({
      itemId: id,
      createdAt: 50,
      subagent: agent({
        id,
        state: 'completed',
        model: 'sonnet',
        threadId: `child-${id}`,
        ...over,
      }),
    })
    const { send, lists } = engine({
      'thread.subagents': () => ({
        subagents: [
          helper('elsewhere', { provider: 'claude-code', accountId: 'work' }),
          helper('home', { provider: 'claude-code' }),
          helper('home-named', { provider: 'claude-code', accountId: 'default' }),
          helper('other-agent', { provider: 'codex', accountId: 'spare' }),
          helper('other-agent-default', { provider: 'codex' }),
          helper('acp-agent', { provider: 'acp', agent: 'kimi', accountId: 'default' }),
        ],
      }),
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.helpers', chat: 'th-2', watch: true })
    await wait(60)
    const on = Object.fromEntries(
      (lists('th-2').at(-1)?.helpers ?? []).map((one) => [one.item, [one.on, one.account]]),
    )
    expect(on).toEqual({
      // By its id: the window calls it as it does everywhere.
      elsewhere: ['Claude Code · Sonnet 5.6', 'work'],
      home: ['Claude Code · Sonnet 5.6', undefined],
      'home-named': ['Claude Code · Sonnet 5.6', undefined],
      // Another agent with several accounts: which one, whichever it is.
      'other-agent': ['Codex · sonnet', 'spare'],
      'other-agent-default': ['Codex · sonnet', 'default'],
      // An ACP agent signs in by itself.
      'acp-agent': ['kimi · sonnet', undefined],
    })
    // The logo to show: none for an agent that isn't listed (any more).
    const logos = Object.fromEntries(
      (lists('th-2').at(-1)?.helpers ?? []).map((one) => [one.item, one.agent]),
    )
    expect(logos).toMatchObject({ elsewhere: 'claude-code', 'other-agent': 'codex' })
    expect(logos['acp-agent']).toBeUndefined()
  })

  it('offers an agent’s own helper’s saved conversation where the agent keeps one', async () => {
    const { send, lists } = engine({
      'thread.history': ({ threadId }: { threadId: string }) => ({
        events:
          threadId === 'th-2'
            ? [
                { seq: 1, event: turn('th-2') },
                { seq: 2, event: { type: 'item.started', item: call('c1', agent()) } },
              ]
            : [],
        running: threadId === 'th-2',
        page: { olderCursor: null, snapshotSeq: 2 },
      }),
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.open', chat: 'th-2' })
    send({ type: 'chat.helpers', chat: 'th-2', watch: true })
    await wait(60)
    expect(lists('th-2').at(-1)?.helpers[0]).toMatchObject({
      transcript: 'saved',
      // The chat's own agent: its logo, though nothing was launched elsewhere.
      agent: 'claude-code',
      on: 'Claude Code · Model not reported',
    })
  })
})

describe('the agents of a workflow', () => {
  it('go by their models’ names, and each has a conversation of its own to read', async () => {
    let state: 'running' | 'completed' = 'running'
    const flow = (): Subagent => ({
      ...agent({ name: 'Workflow' }),
      workflow: {
        name: 'review-all',
        agents: [
          { id: '1', state, model: 'claude-sonnet-5-6', transcriptId: 'run/agent-1' },
          { id: '2', state: 'queued' },
        ],
      },
    })
    const { send, lists, of, asked, transport } = engine({
      'thread.history': ({ threadId }: { threadId: string }) => ({
        events:
          threadId === 'th-2'
            ? [
                { seq: 1, event: turn('th-2') },
                { seq: 2, event: { type: 'item.started', item: call('c1', flow()) } },
              ]
            : [],
        running: threadId === 'th-2',
        page: { olderCursor: null, snapshotSeq: 2 },
      }),
      'thread.subagentTranscript': () => ({
        items: [
          {
            id: 's',
            turnId: 'x',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            text: 'Looked.',
            createdAt: 1,
          },
        ],
      }),
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.open', chat: 'th-2' })
    send({ type: 'chat.helpers', chat: 'th-2', watch: true })
    await wait(60)
    const row = lists('th-2').at(-1)!.helpers[0]!
    expect(row.workflow?.agents).toEqual([
      {
        id: '1',
        state: 'running',
        model: 'claude-sonnet-5-6',
        modelName: 'Sonnet 5.6',
        transcript: 'run/agent-1',
      },
      { id: '2', state: 'queued' },
    ])
    // The workflow itself has none: its agents do.
    expect(row).not.toHaveProperty('transcript')

    const open = { type: 'chat.helper', chat: 'th-2', item: 'c1', as: 'h:1', open: true } as const
    send({ ...open, agent: 'run/agent-1' })
    await wait()
    const reads = () => asked('thread.subagentTranscript')
    expect(reads()).toEqual([{ threadId: 'th-2', itemId: 'c1', agentId: 'run/agent-1' }])
    const talk = () => of('chat.history').filter((message) => message.chat === 'h:1')
    expect(talk().at(-1)?.items).toEqual([{ id: 's', kind: 'text', text: 'Looked.' }])

    // Over before its workflow is: read once more, and no longer after that.
    state = 'completed'
    transport.emit('thread.event', {
      threadId: 'th-2',
      seq: 3,
      event: { type: 'item.completed', item: call('c1', flow(), 'completed') },
    })
    await wait(SAVED_POLL_MS)
    const after = reads().length
    await wait(SAVED_POLL_MS * 3)
    expect(reads()).toHaveLength(after)

    // One nobody told of is not asked for.
    send({ ...open, as: 'h:2', agent: 'run/agent-9' })
    await wait()
    expect(reads()).toHaveLength(after)
  })
})

describe('chat.helperStop', () => {
  const running = (thread: string, subagent: Subagent) => ({
    'thread.history': () => ({
      events: [
        { seq: 1, event: turn(thread) },
        { seq: 2, event: { type: 'item.started', item: call('c1', subagent) } },
      ],
      running: true,
      page: { olderCursor: null, snapshotSeq: 2 },
    }),
  })
  const watched = async (thread: string, answers: Answers) => {
    const all = engine(answers)
    all.send({ type: 'chat.watch' })
    await wait()
    all.send({ type: 'chat.open', chat: thread })
    await wait()
    all.send({ type: 'chat.helpers', chat: thread, watch: true })
    await wait(30)
    return { ...all, now: () => all.lists(thread).at(-1)!.helpers[0]! }
  }

  it('ends one of an agent’s own while the chat goes on, and says so until it has', async () => {
    const { send, now, asked, transport } = await watched('th-2', {
      ...running('th-2', agent()),
      'thread.stopSubagent': () => ({}),
    })
    expect(now()).toMatchObject({ stops: true })
    send({ type: 'chat.helperStop', chat: 'th-2', items: ['c1'] })
    // Pressed twice, it is asked for once.
    send({ type: 'chat.helperStop', chat: 'th-2', items: ['c1'] })
    await wait(30)
    expect(now()).toMatchObject({ state: 'running', stopping: true })
    expect(asked('thread.stopSubagent')).toEqual([{ threadId: 'th-2', itemId: 'c1' }])
    expect(asked('thread.interrupt')).toEqual([])
    transport.emit('thread.event', {
      threadId: 'th-2',
      seq: 3,
      event: {
        type: 'item.completed',
        item: call('c1', agent({ state: 'interrupted' }), 'completed'),
      },
    })
    await wait(60)
    expect(now().state).toBe('stopped')
    expect(now()).not.toHaveProperty('stopping')
    expect(now()).not.toHaveProperty('stops')
  })

  it('says why one was not stopped, and lets it be tried again', async () => {
    const { send, now } = await watched('th-2', {
      ...running('th-2', agent()),
      'thread.stopSubagent': () => {
        throw new Error('no such task')
      },
    })
    send({ type: 'chat.helperStop', chat: 'th-2', items: ['c1'] })
    await wait(60)
    expect(now()).toMatchObject({ stops: true, problem: 'Not stopped: no such task' })
    expect(now()).not.toHaveProperty('stopping')
  })

  it('lets one be stopped again that still runs long after its Stop was taken', async () => {
    const { send, now, asked } = await watched('th-2', {
      ...running('th-2', agent()),
      'thread.stopSubagent': () => ({}),
    })
    send({ type: 'chat.helperStop', chat: 'th-2', items: ['c1'] })
    await wait(STOP_WAIT_MS - 100)
    expect(now()).toMatchObject({ stopping: true })
    await wait(200)
    expect(now()).toMatchObject({ stops: true, problem: 'Not stopped: it still runs.' })
    expect(now()).not.toHaveProperty('stopping')
    send({ type: 'chat.helperStop', chat: 'th-2', items: ['c1'] })
    await wait(30)
    expect(asked('thread.stopSubagent')).toHaveLength(2)
  })

  it('offers none where the agent cannot end one alone', async () => {
    const { send, now, asked } = await watched('th-1', running('th-1', agent()))
    expect(now()).not.toHaveProperty('stops')
    send({ type: 'chat.helperStop', chat: 'th-1', items: ['c1'] })
    await wait(30)
    expect(asked('thread.stopSubagent')).toEqual([])
  })

  it('stops one TasteCode started in its own chat', async () => {
    const own = agent({ threadId: 'kid-1', provider: 'codex' })
    const { send, now, asked } = await watched('th-1', {
      ...running('th-1', own),
      'thread.subagents': () => ({
        subagents: [{ itemId: 'c1', createdAt: 1000, subagent: own }],
      }),
      'thread.interrupt': () => ({}),
    })
    expect(now()).toMatchObject({ stops: true })
    send({ type: 'chat.helperStop', chat: 'th-1', items: ['c1'] })
    await wait(30)
    expect(asked('thread.interrupt')).toEqual([{ threadId: 'kid-1' }])
  })
})

describe('chat.helper', () => {
  async function live(interrupt = () => ({})) {
    const child: { seq: number; event: DomainEvent }[] = [
      {
        seq: 1,
        event: {
          type: 'turn.started',
          turn: { id: 'k1', threadId: 'child-1', status: 'running', createdAt: 1 },
        },
      },
      {
        seq: 2,
        event: {
          type: 'item.completed',
          item: {
            id: 'p',
            turnId: 'k1',
            type: 'message',
            role: 'user',
            status: 'completed',
            text: 'Review auth.ts',
            createdAt: 1,
          },
        },
      },
    ]
    const setup = engine({
      'thread.subagents': () => ({
        subagents: [
          {
            itemId: 'c1',
            createdAt: 10,
            subagent: agent({ name: 'Reviewer', provider: 'claude-code', threadId: 'child-1' }),
          },
        ],
      }),
      'thread.history': ({ threadId }: { threadId: string }) =>
        threadId === 'child-1'
          ? { events: child, running: true }
          : { events: [], running: false, page: { olderCursor: null, snapshotSeq: 0 } },
      'thread.respondToApproval': () => ({}),
      'thread.interrupt': interrupt,
    })
    setup.send({ type: 'chat.watch' })
    await wait()
    setup.send({ type: 'chat.helpers', chat: 'th-1', watch: true })
    await wait(60)
    setup.send({ type: 'chat.helper', chat: 'th-1', item: 'c1', as: 'h:c1', open: true })
    await wait()
    return setup
  }

  it('shows a helper TasteCode started as a chat of its own, and follows it', async () => {
    const { of, transport } = await live()
    const first = of('chat.history')
      .filter((message) => message.chat === 'h:c1')
      .at(-1)
    expect(first?.items.map((item) => item.kind)).toEqual(['user'])

    transport.emit('subagent.event', {
      threadId: 'child-1',
      parentThreadId: 'th-1',
      seq: 3,
      event: { type: 'item.delta', turnId: 'k1', itemId: 'say', textDelta: 'Looks ' },
    })
    transport.emit('subagent.event', {
      threadId: 'child-1',
      parentThreadId: 'th-1',
      seq: 4,
      event: { type: 'item.delta', turnId: 'k1', itemId: 'say', textDelta: 'fine.' },
    })
    // Another chat's helper isn't this one.
    transport.emit('subagent.event', {
      threadId: 'child-2',
      parentThreadId: 'th-1',
      seq: 1,
      event: { type: 'item.delta', turnId: 'x', itemId: 'y', textDelta: 'no' },
    })
    await wait(30)
    const events = of('chat.events').filter((message) => message.chat === 'h:c1')
    expect(events.flatMap((message) => message.events)).toEqual([
      { item: { id: 'say', kind: 'text', text: '', live: true } },
      { add: 'say', text: 'Looks fine.' },
    ])
  })

  it('tells the end of a thought also when the helper then falls silent', async () => {
    const { of, transport } = await live()
    let seq = 2
    const think = (event: DomainEvent) =>
      transport.emit('subagent.event', {
        threadId: 'child-1',
        parentThreadId: 'th-1',
        seq: ++seq,
        event,
      })
    const item = { id: 'r1', turnId: 'k1', type: 'reasoning', status: 'started', createdAt: 5 }
    think({ type: 'item.started', item: item as Item })
    think({ type: 'item.delta', turnId: 'k1', itemId: 'r1', textDelta: 'First the ' })
    await wait(30)
    // Within the time a thought isn't told again, and the last that is heard.
    think({ type: 'item.delta', turnId: 'k1', itemId: 'r1', textDelta: 'store.' })
    await wait(400)
    const told = of('chat.events')
      .filter((message) => message.chat === 'h:c1')
      .flatMap((message) => message.events)
    expect(told.at(-1)).toMatchObject({ item: { id: 'r1', text: 'First the store.' } })
  })

  it('answers its asks and stops it in its own chat', async () => {
    const { send, transport, asked } = await live()
    transport.emit('subagent.event', {
      threadId: 'child-1',
      parentThreadId: 'th-1',
      seq: 3,
      event: {
        type: 'approval.requested',
        request: { id: 'ap-1', kind: 'command', command: 'pnpm test', createdAt: 5 },
      },
    })
    await wait(30)
    send({ type: 'chat.answer', chat: 'h:c1', item: 'ask:ap-1', allow: true })
    send({ type: 'chat.stop', chat: 'h:c1' })
    await wait()
    expect(asked('thread.respondToApproval')).toEqual([
      { threadId: 'child-1', approvalId: 'ap-1', decision: 'approve' },
    ])
    expect(asked('thread.interrupt')).toEqual([{ threadId: 'child-1' }])
  })

  it('ends its turn at the press on Stop, and shows nothing it still says after that', async () => {
    const { send, transport, of } = await live()
    const says = (id: string, seq: number) =>
      transport.emit('subagent.event', {
        threadId: 'child-1',
        parentThreadId: 'th-1',
        seq,
        event: {
          type: 'item.completed',
          item: {
            id,
            turnId: 'k1',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            text: `Words of ${id}`,
            createdAt: 5,
          },
        },
      })
    says('before', 3)
    await wait(30)
    send({ type: 'chat.stop', chat: 'h:c1' })
    const told = () => JSON.stringify(of('chat.events').filter(({ chat }) => chat === 'h:c1'))
    // At once, not with the next look at what came in.
    await wait()
    expect(told()).toContain('"state":"stopped"')
    says('after', 4)
    await wait(60)
    expect(told()).toContain('Words of before')
    expect(told()).not.toContain('Words of after')
  })

  it('shows it going on again when it could not be stopped', async () => {
    const { send, of } = await live(() => {
      throw new Error('no such chat')
    })
    send({ type: 'chat.stop', chat: 'h:c1' })
    await wait(60)
    const last = of('chat.history').filter(({ chat }) => chat === 'h:c1')
    expect(last).toHaveLength(2)
    expect(JSON.stringify(last.at(-1)?.items)).not.toContain('"state":"stopped"')
    expect(JSON.stringify(of('chat.events').at(-1))).toContain('no such chat')
  })

  it('answers what a helper of the helper asks, in the chat that asks', async () => {
    const { send, transport, asked, lists, of } = await live()
    const waits = (over: Partial<Subagent>) => {
      const says = agent({
        name: 'Reviewer',
        provider: 'claude-code',
        threadId: 'child-1',
        ...over,
      })
      const item = call('c1', says, 'completed')
      transport.emit('thread.event', {
        threadId: 'th-1',
        seq: 5,
        event: { type: 'item.completed', item },
      })
    }
    waits({ attention: 'approval', askingThreadId: 'child-7' })
    await wait(60)
    expect(lists('th-1').at(-1)?.helpers[0]).toMatchObject({ needs: 'approval', asking: 'child-7' })
    const below = { chat: 'th-1', item: 'c1', as: 'h:c1:7', asks: true } as const
    send({ type: 'chat.helper', ...below, open: true })
    await wait()
    expect(asked('thread.history')).toContainEqual({ threadId: 'child-7' })
    transport.emit('subagent.event', {
      threadId: 'child-7',
      parentThreadId: 'child-1',
      seq: 3,
      event: {
        type: 'approval.requested',
        request: { id: 'ap-7', kind: 'command', command: 'git rm plan.txt', createdAt: 5 },
      },
    })
    await wait(30)
    // In its own conversation, not in that of the helper it works for.
    const told = of('chat.events').filter((message) => message.chat.startsWith('h:c1'))
    expect(told.map((message) => message.chat)).toEqual(['h:c1:7'])
    send({ type: 'chat.answer', chat: 'h:c1:7', item: 'ask:ap-7', allow: true })
    await wait()
    expect(asked('thread.respondToApproval')).toEqual([
      { threadId: 'child-7', approvalId: 'ap-7', decision: 'approve' },
    ])
    waits({})
    await wait(60)
    expect(lists('th-1').at(-1)?.helpers[0]).not.toHaveProperty('asking')
  })

  it('takes the list read after a reconnect for the newer word on each helper', async () => {
    let state: Subagent['state'] = 'running'
    const { send, lists, transport } = engine({
      'thread.subagents': () => ({
        subagents: [
          { itemId: 'c1', createdAt: 10, subagent: agent({ state, threadId: 'child-1' }) },
        ],
      }),
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.helpers', chat: 'th-1', watch: true })
    await wait(60)
    const item = call('c1', agent({ threadId: 'child-1', attention: 'approval' }), 'completed')
    transport.emit('thread.event', {
      threadId: 'th-1',
      seq: 5,
      event: { type: 'item.completed', item },
    })
    await wait(60)
    expect(lists('th-1').at(-1)?.helpers[0]).toMatchObject({ state: 'running', needs: 'approval' })
    // It was answered and ended while the line was gone.
    state = 'completed'
    transport.emitState('reconnecting')
    transport.emitState('open')
    await wait(60)
    expect(lists('th-1').at(-1)?.helpers[0]).toMatchObject({ state: 'done' })
  })

  it('stops following a helper once it’s closed', async () => {
    const { send, transport, of } = await live()
    send({ type: 'chat.helper', chat: 'th-1', item: 'c1', as: 'h:c1', open: false })
    transport.emit('subagent.event', {
      threadId: 'child-1',
      parentThreadId: 'th-1',
      seq: 3,
      event: { type: 'item.delta', turnId: 'k1', itemId: 'say', textDelta: 'late' },
    })
    await wait(30)
    expect(of('chat.events').filter((message) => message.chat === 'h:c1')).toEqual([])
    // Its chat.stop is the chat half's again (which has no such chat): nothing is stopped.
    send({ type: 'chat.stop', chat: 'h:c1' })
    await wait()
  })

  it('reads an agent’s own helper’s saved conversation, again while it runs', async () => {
    let reads = 0
    const { send, of } = engine({
      'thread.history': ({ threadId }: { threadId: string }) => ({
        events:
          threadId === 'th-2'
            ? [
                { seq: 1, event: turn('th-2') },
                { seq: 2, event: { type: 'item.started', item: call('c1', agent()) } },
              ]
            : [],
        running: threadId === 'th-2',
        page: { olderCursor: null, snapshotSeq: 2 },
      }),
      'thread.subagentTranscript': () => {
        reads++
        return {
          items: [
            {
              id: 's',
              turnId: 'x',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              text: `Step ${reads}`,
              createdAt: 1,
            },
          ],
          omitted: 4,
        }
      },
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.open', chat: 'th-2' })
    send({ type: 'chat.helpers', chat: 'th-2', watch: true })
    await wait(60)
    send({ type: 'chat.helper', chat: 'th-2', item: 'c1', as: 'h:c1', open: true })
    await wait()
    const history = () => of('chat.history').filter((message) => message.chat === 'h:c1')
    expect(history().at(-1)?.items).toEqual([
      { id: 'note:omitted', kind: 'notice', text: '4 earlier steps aren’t shown.' },
      { id: 's', kind: 'text', text: 'Step 1' },
    ])
    await wait(SAVED_POLL_MS)
    expect(reads).toBe(2)
    expect(history().at(-1)?.items.at(-1)).toEqual({ id: 's', kind: 'text', text: 'Step 2' })
    send({ type: 'chat.helper', chat: 'th-2', item: 'c1', as: 'h:c1', open: false })
    await wait(SAVED_POLL_MS * 2)
    expect(reads).toBe(2)
  })

  it('says there’s nothing to read when the saved conversation is empty', async () => {
    const { send, of } = engine({
      'thread.history': ({ threadId }: { threadId: string }) => ({
        events:
          threadId === 'th-2'
            ? [
                { seq: 1, event: turn('th-2') },
                {
                  seq: 2,
                  event: {
                    type: 'item.completed',
                    item: call('c1', agent({ state: 'completed' }), 'completed'),
                  },
                },
              ]
            : [],
        running: false,
        page: { olderCursor: null, snapshotSeq: 2 },
      }),
      'thread.subagentTranscript': () => ({ items: [] }),
    })
    send({ type: 'chat.watch' })
    await wait()
    send({ type: 'chat.open', chat: 'th-2' })
    send({ type: 'chat.helpers', chat: 'th-2', watch: true })
    await wait(60)
    send({ type: 'chat.helper', chat: 'th-2', item: 'c1', as: 'h:c1', open: true })
    await wait()
    expect(
      of('chat.history')
        .filter((message) => message.chat === 'h:c1')
        .at(-1),
    ).toMatchObject({
      items: [],
      missing: true,
    })
  })
})
