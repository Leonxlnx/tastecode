import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DomainEvent, Item, Subagent } from '@harness/contracts'
import { AgentToolError } from './agent-tools-mcp.js'
import {
  SubagentBroker,
  isSubagentWakePrompt,
  mentions,
  shorten,
  withoutUnreadSubagentResults,
  type AgentModelChoice,
  type SubagentAccountFailure,
  type SubagentChildSpec,
  type SubagentHost,
  type SubagentOutcome,
  type SubagentParent,
  type SubagentPlacement,
  type SubagentPlacementRequest,
} from './subagent-broker.js'
import type { AgentAccountRoom } from './subagent-account.js'
import { SUBAGENT_LIMITS } from './subagent-limits.js'
import type { StoredSubagentRun } from './subagent-runs.js'
import { Store } from './store.js'
import { PRODUCT_NAME } from '@harness/contracts/product'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

type FixtureState = {
  parent: SubagentParent
  outcome: SubagentOutcome
  createError?: Error
  otherProviders: boolean
  /** Holds createChild until it resolves, like a chat that takes a while to start. */
  createGate?: Promise<void>
  /** Where a host that places sub-agents puts the next one. */
  place?: (request: SubagentPlacementRequest) => SubagentPlacement
  /** What the account check answers after a failure. */
  accountFailure?: Promise<SubagentAccountFailure | undefined> | SubagentAccountFailure
  rooms?: AgentAccountRoom[]
  /** The providers that declare a plan mode; absent, all. */
  planners?: string[]
  /** The lists the host holds, when not the two below. */
  choices?: AgentModelChoice[]
  /** Providers that could not run one now. */
  unfit?: Partial<Record<string, 'signed_out' | 'missing'>>
}

/** `accounts`: the host places sub-agents on accounts, as the orchestrator does. */
function fixture({ accounts = false, slots }: { accounts?: boolean; slots?: number } = {}) {
  const store = new Store(':memory:')
  const recorded: Array<{ parentThreadId: string; event: DomainEvent }> = []
  const created: SubagentChildSpec[] = []
  const sent: Array<{ threadId: string; task: string; plan?: true }> = []
  const stopped: string[] = []
  const released: string[] = []
  const interrupted: string[] = []
  const state: FixtureState = {
    parent: {
      provider: 'claude-code',
      providerName: 'Claude Code',
      turnId: 'turn-1',
      approval: 'auto',
    },
    outcome: { answer: 'All done.', changedPaths: ['src/a.ts'] },
    otherProviders: true,
  }
  let clock = 1_000
  const host: SubagentHost = {
    parent: () => state.parent,
    choices: () =>
      state.choices ?? [
        {
          provider: 'codex',
          name: 'Codex',
          models: [{ id: 'gpt-5.5', name: 'GPT-5.5', default: true }],
        },
        {
          provider: 'claude-code',
          name: 'Claude Code',
          models: [{ id: 'opus', name: 'Opus 5.5', default: true }],
        },
      ],
    otherProvidersAllowed: () => state.otherProviders,
    unfit: async (choice) => state.unfit?.[choice.provider],
    canPlan: async (provider) => state.planners?.includes(provider) ?? true,
    createChild: async (spec) => {
      created.push(spec)
      const id = `child-${created.length}`
      await state.createGate
      if (state.createError) throw state.createError
      return id
    },
    sendToChild: async (threadId, task, options) => {
      sent.push({ threadId, task, ...(options.plan ? { plan: true as const } : {}) })
    },
    stopChild: async (threadId) => {
      stopped.push(threadId)
    },
    releaseChild: async (threadId) => {
      released.push(threadId)
    },
    outcome: () => state.outcome,
    recordOnParent: (parentThreadId, event) => recorded.push({ parentThreadId, event }),
    interruptParent: async (threadId) => {
      interrupted.push(threadId)
    },
  }
  const placements: SubagentPlacementRequest[] = []
  const accountChecks: string[] = []
  if (accounts) {
    host.placeChild = (request) => {
      placements.push({
        ...request,
        running: new Map(request.running),
        tried: new Set(request.tried),
      })
      return state.place?.(request) ?? { accountId: 'default', movable: false }
    }
    host.accountFailure = async (provider, accountId) => {
      accountChecks.push(`${provider}:${accountId}`)
      return state.accountFailure
    }
    host.accountRooms = (provider) => (provider === 'codex' ? state.rooms : undefined)
  }
  const broker = new SubagentBroker(store.subagents, host, {
    now: () => clock,
    ...(slots === undefined ? {} : { slots }),
  })
  const rows = () =>
    recorded.flatMap(({ event }) => (event.type === 'item.completed' ? [event.item] : []))
  const approvals = () =>
    recorded.flatMap(({ event }) =>
      event.type === 'approval.requested' || event.type === 'approval.resolved' ? [event] : [],
    )
  const lastRow = (): Item & { subagent: Subagent } =>
    rows().at(-1) as Item & { subagent: Subagent }
  return {
    store,
    host,
    broker,
    recorded,
    created,
    sent,
    stopped,
    released,
    interrupted,
    state,
    rows,
    approvals,
    lastRow,
    placements,
    accountChecks,
    tick: (ms: number) => (clock += ms),
  }
}

const caller = { threadId: 'parent' }
/** The answer of a wait reaches the agent at once. */
const received = (then: () => void) => then()
const start = (broker: SubagentBroker, task = 'Check the tests.') =>
  broker.start(caller, { provider: 'codex', model: 'gpt-5.5', task }) as Promise<{
    agent_id: string
    status: string
  }>
const toolCompleted = (id: string): DomainEvent => ({
  type: 'item.completed',
  item: { id, turnId: 'child-turn', type: 'command', status: 'completed', text: 'pnpm test' },
})

const completed: DomainEvent = {
  type: 'turn.completed',
  turnId: 'child-turn',
  status: 'completed',
}
const turnStarted = (id: string): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'child-1', status: 'running', createdAt: 1 },
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SubagentBroker', () => {
  it('releases completed run objects while their parent can still read reports', async () => {
    const f = fixture()
    const retained: WeakRef<object>[] = []
    const add = f.store.subagents.add.bind(f.store.subagents)
    f.store.subagents.add = (run) => {
      retained.push(new WeakRef(run))
      add(run)
    }
    for (let i = 1; i <= 100; i++) {
      f.state.parent = { ...f.state.parent, turnId: `turn-${i}` }
      await start(f.broker)
      await settle()
      f.broker.childEvent(`child-${i}`, {
        type: 'turn.completed',
        turnId: 'child-turn',
        status: 'completed',
      })
    }
    setFlagsFromString('--expose_gc')
    const collect = runInNewContext('gc') as () => void
    setFlagsFromString('--noexpose_gc')
    await settle()
    collect()
    expect(retained.filter((ref) => ref.deref())).toHaveLength(0)
    expect(f.broker.list('parent')).toHaveLength(100)
    const result = await f.broker.wait(
      caller,
      { agent_ids: ['a1'], return_when: 'all', timeout_seconds: 1 },
      new AbortController().signal,
      received,
    )
    expect(result.agents).toMatchObject([{ result: 'All done.', changed_paths: ['src/a.ts'] }])
  })

  it('counts the tokens a sub-agent used, not what is in its context', async () => {
    const usage = (
      totalTokens: number,
      more: { inputTokens?: number; contextWindow?: number; cumulative?: true },
    ): DomainEvent => ({
      type: 'usage.updated',
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens,
        ...more,
      },
    })
    const f = fixture()
    await start(f.broker)
    await settle()
    let asked = 0
    const tokens = () => {
      // A request sends the row at once.
      f.broker.childEvent('child-1', {
        type: 'approval.requested',
        request: { id: `ask-${++asked}`, turnId: 'child-turn', kind: 'command', title: 'Run' },
      } as DomainEvent)
      return f.lastRow().subagent.tokens
    }
    // Codex: the session's total, then what is in context now.
    f.broker.childEvent('child-1', usage(1_000, { inputTokens: 1_000, cumulative: true }))
    f.broker.childEvent('child-1', usage(900, { contextWindow: 200_000 }))
    expect(tokens()).toBe(1_000)
    // An ACP agent marks its context reading cumulative too.
    f.broker.childEvent('child-1', usage(700, { contextWindow: 200_000, cumulative: true }))
    expect(tokens()).toBe(1_000)
    // Claude Code: each result's own tokens add up.
    f.broker.childEvent('child-1', usage(50, { inputTokens: 50 }))
    f.broker.childEvent('child-1', usage(950, { contextWindow: 200_000 }))
    expect(tokens()).toBe(1_050)
  })

  it('reports what a sub-agent wrote before an error ended it, with the error', async () => {
    const f = fixture()
    f.state.outcome = { answer: 'The first half.', changedPaths: [] }
    const started = await start(f.broker)
    await settle()
    f.broker.childEvent('child-1', {
      type: 'turn.started',
      turn: { id: 'child-turn', threadId: 'child-1', status: 'running', createdAt: 1 },
    })
    // An ACP agent at its output limit: the error, then a turn that counts as completed.
    f.broker.childEvent('child-1', {
      type: 'thread.error',
      threadId: 'child-1',
      message: 'The turn stopped early (max tokens).',
    })
    f.broker.childEvent('child-1', {
      type: 'turn.completed',
      turnId: 'child-turn',
      status: 'completed',
    })

    // The row still says why it failed.
    expect(f.lastRow().subagent).toMatchObject({
      state: 'failed',
      summary: 'The turn stopped early (max tokens).',
    })
    const unread = f.broker.unreadResults('parent')?.text
    expect(unread).toContain('The turn stopped early (max tokens).')
    expect(unread).toContain('The first half.')
    const read = await f.broker.wait(
      caller,
      { agent_ids: [started.agent_id], return_when: 'all', timeout_seconds: 1 },
      new AbortController().signal,
      received,
    )
    expect(read.agents).toMatchObject([
      {
        status: 'failed',
        result: 'The first half.',
        error: 'The turn stopped early (max tokens).',
      },
    ])
  })

  it('starts a child at once and hands its final answer back to a wait', async () => {
    const f = fixture()
    const started = await start(f.broker)
    expect(started).toEqual({
      agent_id: 'a1',
      status: 'running',
      provider: 'codex',
      model: 'gpt-5.5',
    })
    // The parent's row exists before the child chat does.
    expect(f.lastRow()).toMatchObject({
      type: 'tool_call',
      turnId: 'turn-1',
      subagent: { id: 'a1', state: 'running', provider: 'codex', model: 'gpt-5.5' },
    })
    await settle()
    expect(f.created).toEqual([
      {
        parentThreadId: 'parent',
        provider: 'codex',
        model: 'gpt-5.5',
        effort: undefined,
        name: undefined,
        task: 'Check the tests.',
      },
    ])
    expect(f.sent).toEqual([{ threadId: 'child-1', task: 'Check the tests.' }])
    expect(f.broker.isChild('child-1')).toBe(true)
    expect(f.lastRow().subagent.threadId).toBe('child-1')

    const waiting = f.broker.wait(
      caller,
      { return_when: 'all', timeout_seconds: 30 },
      new AbortController().signal,
      received,
    )
    f.tick(5_000)
    f.broker.childEvent('child-1', toolCompleted('c1'))
    f.broker.childEvent('child-1', {
      type: 'turn.completed',
      turnId: 'child-turn',
      status: 'completed',
    })
    await expect(waiting).resolves.toEqual({
      agents: [
        {
          agent_id: 'a1',
          status: 'completed',
          provider: 'codex',
          model: 'gpt-5.5',
          result: 'All done.',
          changed_paths: ['src/a.ts'],
          duration_seconds: 5,
        },
      ],
    })
    expect(f.lastRow().subagent).toMatchObject({
      state: 'completed',
      toolUses: 1,
      summary: 'All done.',
      durationMs: 5_000,
      threadId: 'child-1',
    })
    expect(f.store.subagents.ofParent('parent')[0]).toMatchObject({
      state: 'completed',
      result: 'All done.',
      threadId: 'child-1',
    })
    // A read result is not offered again by a wait without ids.
    await expect(
      f.broker.wait(
        caller,
        { return_when: 'all', timeout_seconds: 1 },
        new AbortController().signal,
        received,
      ),
    ).resolves.toEqual({
      agents: [],
      note: expect.stringContaining('Pass agent_ids to read one again: a1.'),
    })
  })

  it('starts sub-agents that only plan while the chat plans', async () => {
    const f = fixture()
    f.state.parent = { ...f.state.parent, planning: true }
    await start(f.broker)
    await settle()
    expect(f.created[0]).toMatchObject({ plan: true })
    expect(f.sent).toEqual([{ threadId: 'child-1', task: 'Check the tests.', plan: true }])

    // The question before a start says so, too.
    f.state.parent = { ...f.state.parent, approval: 'ask' }
    await start(f.broker, 'Check the docs.')
    expect(f.approvals().at(-1)).toMatchObject({
      request: { reason: 'Start a subagent on Codex (GPT-5.5), only to plan: Check the docs.' },
    })
  })

  it('refuses a sub-agent that cannot only plan while the chat plans', async () => {
    const f = fixture()
    f.state.planners = ['claude-code']
    f.state.parent = { ...f.state.parent, planning: true }
    await expect(start(f.broker)).rejects.toThrow(
      'This turn only plans, and Codex has no plan mode. Start it on claude-code, or do this part yourself.',
    )
    expect(f.rows()).toEqual([])
    f.state.parent = { ...f.state.parent, planning: false }
    await expect(start(f.broker)).resolves.toMatchObject({ status: 'running' })
    expect(f.sent[0]).toEqual({ threadId: 'child-1', task: 'Check the tests.' })
  })

  it('stops a sub-agent for a reason its row and its parent read', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    await f.broker.stopWith('child-1', 'Stopped: no access.')
    expect(f.stopped).toEqual(['child-1'])
    expect(f.lastRow().subagent).toMatchObject({
      state: 'interrupted',
      summary: 'Stopped: no access.',
    })
    expect(f.broker.unreadResults('parent')?.text).toContain('Stopped: no access.')
  })

  it('keeps a result unread until the answer that carried it reached the agent', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    f.broker.childEvent('child-1', { type: 'turn.completed', turnId: 't', status: 'completed' })
    const sent: Array<() => void> = []
    const wait = () =>
      f.broker.wait(
        caller,
        { return_when: 'all', timeout_seconds: 1 },
        new AbortController().signal,
        (then) => sent.push(then),
      )
    // The agent hung up, or the app quit: the answer was made and never sent.
    await expect(wait()).resolves.toMatchObject({ agents: [{ result: 'All done.' }] })
    expect(f.broker.unreadResults('parent')?.itemIds).toHaveLength(1)
    await expect(wait()).resolves.toMatchObject({ agents: [{ result: 'All done.' }] })
    sent[1]!()
    expect(f.broker.unreadResults('parent')).toBeUndefined()
  })

  it.each<[string, (broker: SubagentBroker) => void | Promise<void> | undefined]>([
    ['a Stop of the chat', (broker) => broker.stopFor('parent')],
    ['closing the chat', (broker) => broker.release('parent')],
    ['Stop all', (broker) => broker.release()],
  ])('keeps the results of a wait that %s cut short', async (_, end) => {
    const f = fixture()
    await start(f.broker)
    await start(f.broker, 'Check the docs.')
    await settle()
    const waiting = f.broker.wait(
      caller,
      { return_when: 'all', timeout_seconds: 30 },
      new AbortController().signal,
      received,
    )
    f.broker.childEvent('child-1', { type: 'turn.completed', turnId: 't', status: 'completed' })
    await end(f.broker)
    await expect(waiting).resolves.toMatchObject({
      agents: [{ status: 'stopped' }, { status: 'completed' }],
    })
    expect(f.broker.unreadResults('parent')?.text).toContain('All done.')
    // A wait of the next turn delivers them as any other.
    await f.broker.wait(
      caller,
      { agent_ids: ['a1', 'a2'], return_when: 'all', timeout_seconds: 1 },
      new AbortController().signal,
      received,
    )
    expect(f.broker.unreadResults('parent')).toBeUndefined()
  })

  it('keeps the results of a wait that quitting the app cut short', async () => {
    const f = fixture()
    await start(f.broker)
    await start(f.broker, 'Check the docs.')
    await settle()
    const waiting = f.broker.wait(
      caller,
      { return_when: 'all', timeout_seconds: 30 },
      new AbortController().signal,
      received,
    )
    f.broker.childEvent('child-1', { type: 'turn.completed', turnId: 't', status: 'completed' })
    f.broker.dispose()
    await expect(waiting).resolves.toMatchObject({
      agents: [{ status: 'running' }, { status: 'completed' }],
    })
    expect(f.broker.unreadResults('parent')?.text).toContain('All done.')
  })

  it('keeps the full failure available until the report is removed', async () => {
    const f = fixture()
    const message = 'start failed '.repeat(250)
    await start(f.broker)
    await settle()
    f.broker.childEvent('child-1', { type: 'thread.error', message })
    const { agents } = await f.broker.wait(
      caller,
      { agent_ids: ['a1'], return_when: 'all', timeout_seconds: 1 },
      new AbortController().signal,
      received,
    )
    expect(agents[0]?.error).toBe(message)
    const itemId = f.lastRow().id
    f.store.subagents.deleteFor('child-1')
    expect(f.store.subagents.reportDetails(itemId)).toBeUndefined()
    f.store.close()
  })

  it('refuses unknown providers and models', async () => {
    const f = fixture()
    await expect(f.broker.start(caller, { provider: 'cursor', task: 'x' })).rejects.toBeInstanceOf(
      AgentToolError,
    )
    await expect(
      f.broker.start(caller, { provider: 'codex', model: 'nope', task: 'x' }),
    ).rejects.toThrow('"nope" is not a model of codex')
    expect(f.recorded).toEqual([])
    expect(f.store.subagents.ofParent('parent')).toEqual([])
  })

  it('asks once per start in a chat that asks before acting', async () => {
    const f = fixture()
    f.state.parent = { ...f.state.parent, approval: 'ask' }
    await expect(start(f.broker)).resolves.toMatchObject({
      agent_id: 'a1',
      status: 'waiting_for_approval',
    })
    await settle()
    expect(f.created).toEqual([])
    expect(f.lastRow().subagent).toMatchObject({ state: 'running', attention: 'approval' })
    const asked = f.approvals()[0] as Extract<DomainEvent, { type: 'approval.requested' }>
    expect(asked.request).toMatchObject({
      kind: 'permissions',
      reason: 'Start a subagent on Codex (GPT-5.5): Check the tests.',
    })
    // A wait does not return at once for a start the user has not answered.
    const waiting = f.broker.wait(
      caller,
      { return_when: 'any', timeout_seconds: 30 },
      new AbortController().signal,
      received,
    )
    expect(f.broker.answer('other-chat', asked.request.id, 'approve')).toBe(false)
    expect(f.broker.answer('parent', 'provider-approval', 'approve')).toBe(false)
    expect(f.broker.answer('parent', asked.request.id, 'approve')).toBe(true)
    expect(f.approvals()[1]).toEqual({ type: 'approval.resolved', id: asked.request.id })
    await settle()
    expect(f.sent).toEqual([{ threadId: 'child-1', task: 'Check the tests.' }])
    expect(f.lastRow().subagent.attention).toBeUndefined()
    f.broker.childEvent('child-1', { type: 'turn.completed', turnId: 't', status: 'completed' })
    await expect(waiting).resolves.toMatchObject({ agents: [{ status: 'completed' }] })

    // Each start asks again; a no ends it without a chat.
    await expect(start(f.broker)).resolves.toMatchObject({ status: 'waiting_for_approval' })
    const second = f.approvals().at(-1) as Extract<DomainEvent, { type: 'approval.requested' }>
    expect(f.broker.answer('parent', second.request.id, 'deny')).toBe(true)
    expect(f.lastRow().subagent).toMatchObject({
      state: 'interrupted',
      summary: 'The user declined to start it.',
    })
    // A late second answer is not passed on to the chat's agent.
    expect(f.broker.answer('parent', second.request.id, 'approve')).toBe(true)

    // "Stop the turn" declines and stops the parent's turn.
    await start(f.broker)
    const third = f.approvals().at(-1) as Extract<DomainEvent, { type: 'approval.requested' }>
    f.broker.answer('parent', third.request.id, 'abort')
    expect(f.interrupted).toEqual(['parent'])

    // "Always this session" covers the chat's later starts.
    await start(f.broker)
    const fourth = f.approvals().at(-1) as Extract<DomainEvent, { type: 'approval.requested' }>
    f.broker.answer('parent', fourth.request.id, 'approve-session')
    await expect(start(f.broker)).resolves.toMatchObject({ agent_id: 'a5', status: 'running' })
    await settle()
    expect(f.created).toHaveLength(3)
  })

  it('lets a waiting start go ahead once the chat moves to a mode that would not have asked', async () => {
    const f = fixture()
    f.state.parent = { ...f.state.parent, approval: 'ask' }
    await expect(start(f.broker)).resolves.toMatchObject({ status: 'waiting_for_approval' })
    const asked = f.approvals()[0] as Extract<DomainEvent, { type: 'approval.requested' }>

    // Ask first still asks; another chat's change is not this chat's.
    f.broker.allowWaitingStarts('parent', 'ask')
    f.broker.allowWaitingStarts('other-chat', 'full')
    await settle()
    expect(f.approvals()).toHaveLength(1)
    expect(f.created).toEqual([])

    f.state.parent = { ...f.state.parent, approval: 'auto' }
    f.broker.allowWaitingStarts('parent', 'auto')
    expect(f.approvals()[1]).toEqual({
      type: 'approval.resolved',
      id: asked.request.id,
      by: 'mode',
      mode: 'auto',
    })
    await settle()
    expect(f.sent).toEqual([{ threadId: 'child-1', task: 'Check the tests.' }])
    // A late answer by the person changes nothing any more.
    expect(f.broker.answer('parent', asked.request.id, 'deny')).toBe(true)
    expect(f.created).toHaveLength(1)
  })

  // S03-05: the question named raw ids ("Start a subagent on kimi (kimi-k3)").
  it("names the agent and model in the start question as the app's lists do", async () => {
    const f = fixture()
    f.state.parent = { ...f.state.parent, approval: 'ask' }
    f.state.choices = [
      {
        provider: 'acp',
        agent: 'kimi',
        name: 'Kimi',
        models: [{ id: 'kimi-k3', name: 'Kimi K3', default: true }],
      },
      { provider: 'claude-code', name: 'Claude Code', models: [{ id: 'opus', name: 'Opus 5.5' }] },
    ]
    await f.broker.start(caller, {
      provider: 'acp',
      agent: 'kimi',
      model: 'kimi-k3',
      name: 'Scout',
      task: 'Read the tests.',
    })
    // Without a model named, only the agent.
    await f.broker.start(caller, { task: 'Check the tests.' })
    const reasons = f
      .approvals()
      .filter((event) => event.type === 'approval.requested')
      .map((event) => event.request.reason)
    expect(reasons).toEqual([
      'Start a subagent on Kimi (Kimi K3), "Scout": Read the tests.',
      'Start a subagent on Claude Code: Check the tests.',
    ])
  })

  it('ends an unanswered start with the turn that asked', async () => {
    const f = fixture()
    f.state.parent = { ...f.state.parent, approval: 'ask' }
    await start(f.broker)
    const asked = f.approvals()[0] as Extract<DomainEvent, { type: 'approval.requested' }>
    f.broker.parentTurnEnded('parent')
    expect(f.approvals()[1]).toEqual({ type: 'approval.resolved', id: asked.request.id })
    expect(f.store.subagents.ofParent('parent')[0]).toMatchObject({ state: 'declined' })
    expect(f.lastRow().subagent).toMatchObject({
      state: 'interrupted',
      summary: 'The turn ended before the user answered.',
    })
    expect(f.created).toEqual([])
  })

  it('refuses no start for want of room: it waits its turn', async () => {
    const f = fixture({ slots: 2 })
    await start(f.broker, 'one')
    await start(f.broker, 'two')
    await expect(start(f.broker, 'three')).resolves.toMatchObject({
      agent_id: 'a3',
      status: 'queued',
      note: expect.stringContaining('starts by itself'),
    })
    // Another chat's own waits too, and goes before the third of the chat that has two at work.
    await f.broker.start({ threadId: 'other' }, { provider: 'codex', task: 'theirs' })
    await settle()
    expect(f.created.map((spec) => spec.task)).toEqual(['one', 'two'])
    expect(f.store.subagents.ofParent('parent')[0]!.snapshot).toMatchObject({
      state: 'running',
      queued: true,
    })
    f.broker.childEvent('child-1', completed)
    f.broker.childEvent('child-2', completed)
    await settle()
    expect(f.created.map((spec) => spec.task)).toEqual(['one', 'two', 'theirs', 'three'])
    expect(f.store.subagents.ofParent('parent')[0]!.snapshot).not.toHaveProperty('queued')
  })

  it('stops an agent that starts sub-agents in a loop', async () => {
    const f = fixture({ slots: 1 })
    for (let index = 0; index < SUBAGENT_LIMITS.openPerChat; index += 1) await start(f.broker)
    await expect(start(f.broker)).rejects.toThrow(
      `This chat has ${SUBAGENT_LIMITS.openPerChat} unfinished sub-agents already`,
    )
    await expect(
      f.broker.start({ threadId: 'other' }, { provider: 'codex', task: 'x' }),
    ).resolves.toMatchObject({ status: 'queued' })
  })

  it('gives the room of one that waits for the user to the next', async () => {
    const f = fixture({ slots: 1 })
    await start(f.broker, 'one')
    await start(f.broker, 'two')
    await settle()
    expect(f.created).toHaveLength(1)
    f.broker.childEvent('child-1', {
      type: 'approval.requested',
      request: { id: 'ask', kind: 'command', command: 'rm', createdAt: 1 },
    })
    await settle()
    expect(f.created).toHaveLength(2)
  })

  it('updates the parent row at most once a second, and at once on a state change', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const before = f.rows().length
    f.broker.childEvent('child-1', {
      type: 'item.delta',
      itemId: 'm1',
      turnId: 'child-turn',
      delta: 'ignored',
    } as DomainEvent)
    f.broker.childEvent('child-1', toolCompleted('c1'))
    f.broker.childEvent('child-1', toolCompleted('c2'))
    f.broker.childEvent('child-1', toolCompleted('c3'))
    expect(f.rows().length).toBe(before)
    f.tick(1_000)
    vi.advanceTimersByTime(1_000)
    expect(f.rows().length).toBe(before + 1)
    expect(f.lastRow().subagent).toMatchObject({ toolUses: 3, lastTool: 'Shell' })
    f.broker.childEvent('child-1', {
      type: 'approval.requested',
      request: { id: 'ap1', turnId: 'child-turn', kind: 'command', title: 'Run' },
    } as DomainEvent)
    expect(f.rows().length).toBe(before + 2)
    expect(f.lastRow().subagent.attention).toBe('approval')
  })

  it('marks what still runs as background when the parent turn ends', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    f.broker.parentTurnEnded('parent')
    expect(f.lastRow().subagent.background).toBe(true)
  })

  it('stops a running child and reports why a start failed', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    await expect(f.broker.stop(caller, { agent_id: 'a1' })).resolves.toMatchObject({
      agent_id: 'a1',
      status: 'stopped',
    })
    expect(f.stopped).toEqual(['child-1'])
    expect(f.lastRow().subagent.state).toBe('interrupted')

    f.state.createError = new Error('Codex is not signed in.')
    await start(f.broker)
    await settle()
    const report = (await f.broker.wait(
      caller,
      { agent_ids: ['a2'], return_when: 'all', timeout_seconds: 1 },
      new AbortController().signal,
      received,
    )) as { agents: Array<Record<string, unknown>> }
    expect(report.agents[0]).toMatchObject({ status: 'failed', error: 'Codex is not signed in.' })
  })

  it('ends the agent of a child stopped while its chat was starting', async () => {
    const f = fixture()
    let open = () => {}
    f.state.createGate = new Promise<void>((resolve) => (open = resolve))
    await start(f.broker)
    await f.broker.stop(caller, { agent_id: 'a1' })
    expect(f.released).toEqual([])

    open()
    await settle()
    // The chat exists but gets no task, and its process does not idle on.
    expect(f.sent).toEqual([])
    expect(f.released).toEqual(['child-1'])
    expect(f.lastRow().subagent.state).toBe('interrupted')
    expect(f.broker.list('parent')[0]?.subagent.threadId).toBe('child-1')
  })

  it('ends a wait on timeout or when the caller hangs up', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    const controller = new AbortController()
    const waiting = f.broker.wait(
      caller,
      { return_when: 'all', timeout_seconds: 50 },
      controller.signal,
      received,
    )
    controller.abort()
    await expect(waiting).resolves.toMatchObject({
      agents: [{ agent_id: 'a1', status: 'running' }],
      note: expect.stringContaining('Call wait_for_agents again, or end your turn'),
    })
    await expect(
      f.broker.wait(
        caller,
        { agent_ids: ['a9'], return_when: 'all', timeout_seconds: 1 },
        controller.signal,
        received,
      ),
    ).rejects.toThrow('Unknown agent_id: a9.')
  })

  it('keeps the start and the end of a long result', () => {
    const text = `${'a'.repeat(30_000)}${'z'.repeat(30_000)}`
    const short = shorten(text, SUBAGENT_LIMITS.resultCharacters)
    expect(short.length).toBe(SUBAGENT_LIMITS.resultCharacters)
    expect(short.startsWith('aaaa')).toBe(true)
    expect(short.endsWith('zzzz')).toBe(true)
    expect(short).toContain(`[… shortened by ${PRODUCT_NAME} …]`)
  })

  it('cuts a report and a task without halving an emoji', async () => {
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/
    // Every other code unit is a cut that would split one: both parities of both cuts.
    for (const limit of [100, 101, 102, 103]) {
      const short = shorten('😀'.repeat(200), limit)
      expect(short.length).toBeLessThanOrEqual(limit)
      expect(loneSurrogate.test(short)).toBe(false)
    }

    const f = fixture()
    await start(f.broker, `${'x'.repeat(198)}🎉 and more`)
    expect(f.lastRow().subagent.description).toBe(`${'x'.repeat(198)}…`)
  })
})

describe('sub-agents on other providers', () => {
  const blocked = () => {
    const f = fixture()
    f.state.otherProviders = false
    return f
  }

  it('refuses another provider the user neither allowed nor asked for', async () => {
    const f = blocked()
    f.state.parent = { ...f.state.parent, prompt: 'Check the tests and fix what fails.' }
    await expect(start(f.broker)).rejects.toThrow(
      'Sub-agents in this chat run on Claude Code. Codex is only allowed',
    )
    expect(f.created).toEqual([])
    expect(f.rows()).toEqual([])
  })

  it('refuses another provider before any prompt was recorded', async () => {
    const f = blocked()
    await expect(start(f.broker)).rejects.toBeInstanceOf(AgentToolError)
  })

  it.each([
    ['the provider', 'Let a codex sub-agent review the tests.'],
    ['the provider id', 'Use claude-code and codex for this.'],
    ['the model', 'Have gpt-5.5 check the tests.'],
    ['the model, in other case', 'Run GPT-5.5 on the review.'],
  ])('starts another provider when the prompt names %s', async (_case, prompt) => {
    const f = blocked()
    f.state.parent = { ...f.state.parent, prompt }
    await expect(start(f.broker)).resolves.toMatchObject({ status: 'running', provider: 'codex' })
    await settle()
    expect(f.created).toHaveLength(1)
  })

  it('does not take a model of another provider as asking for it', async () => {
    const f = blocked()
    f.state.parent = { ...f.state.parent, prompt: 'Use Opus 5.5 for a second opinion.' }
    await expect(start(f.broker)).rejects.toBeInstanceOf(AgentToolError)
  })

  it("always starts on the chat's own provider", async () => {
    const f = blocked()
    await expect(
      f.broker.start(caller, { provider: 'claude-code', task: 'Check the tests.' }),
    ).resolves.toMatchObject({ status: 'running', provider: 'claude-code' })
  })

  it("starts on the chat's own provider when the agent names none", async () => {
    const f = blocked()
    await expect(f.broker.start(caller, { task: 'Check the tests.' })).resolves.toMatchObject({
      status: 'running',
      provider: 'claude-code',
    })
    await settle()
    expect(f.created).toMatchObject([{ provider: 'claude-code', task: 'Check the tests.' }])
    expect(f.lastRow().subagent).toMatchObject({ provider: 'claude-code' })
  })

  it('names the providers it knows when the chat runs on one without a model list', async () => {
    const f = fixture()
    f.state.parent = { ...f.state.parent, provider: 'grok', providerName: 'Grok' }
    await expect(f.broker.start(caller, { task: 'x' })).rejects.toThrow(
      '"grok" is not available for sub-agents. Available: codex, claude-code.',
    )
    expect(f.created).toEqual([])
  })

  it('starts another provider without asking when the user allows it', async () => {
    const f = fixture()
    await expect(start(f.broker)).resolves.toMatchObject({ status: 'running', provider: 'codex' })
  })

  it.each([
    ['signed_out', 'Codex is not signed in. Start it on claude-code'],
    ['missing', 'Codex is not installed on this computer. Start it on claude-code'],
  ] as const)('neither lists nor starts one that is %s', async (unfit, said) => {
    const f = fixture()
    f.state.unfit = { codex: unfit }
    const listed = (await f.broker.listModels(caller)) as { providers: { provider: string }[] }
    expect(listed.providers.map((one) => one.provider)).toEqual(['claude-code'])
    await expect(start(f.broker)).rejects.toThrow(said)
    // Nor when the user's own words name it.
    f.state.parent = { ...f.state.parent, prompt: 'Ask Codex to review.' }
    await expect(start(f.broker)).rejects.toThrow(said)
    expect(f.created).toEqual([])
    expect(f.rows()).toEqual([])
  })

  it("holds nothing against the chat's own provider, which runs this turn", async () => {
    const f = fixture()
    f.state.unfit = { 'claude-code': 'signed_out' }
    await expect(f.broker.start(caller, { task: 'Check the tests.' })).resolves.toMatchObject({
      status: 'running',
      provider: 'claude-code',
    })
  })

  it('still asks first in an ask chat when the prompt names the provider', async () => {
    const f = blocked()
    f.state.parent = { ...f.state.parent, approval: 'ask', prompt: 'Ask Codex to review.' }
    await expect(start(f.broker)).resolves.toMatchObject({ status: 'waiting_for_approval' })
    expect(f.created).toEqual([])
  })

  it('tells the agent its own provider and the rule', async () => {
    const f = blocked()
    await expect(f.broker.listModels(caller)).resolves.toMatchObject({
      own_provider: 'claude-code',
      other_providers: "only when the user's own message asks for that provider or model",
    })
    f.state.otherProviders = true
    await expect(f.broker.listModels(caller)).resolves.toMatchObject({
      other_providers: 'allowed when another provider or model fits the task better',
    })
  })
})

describe('mentions', () => {
  it('matches whole names, ignoring case', () => {
    expect(mentions('Use pi for this.', 'Pi')).toBe(true)
    expect(mentions('Fix the pipeline.', 'Pi')).toBe(false)
    expect(mentions('try OPENCODE', 'OpenCode')).toBe(true)
    expect(mentions('Run GPT-5.5 here', 'GPT-5.5')).toBe(true)
    expect(mentions('Run GPT-5x5 here', 'GPT-5.5')).toBe(false)
    expect(mentions('Run GPT-5.55 here', 'GPT-5.5')).toBe(false)
    expect(mentions('anything', '  ')).toBe(false)
  })
})

describe('a sub-agent the user prompts from its own chat', () => {
  const completeChild = (f: ReturnType<typeof fixture>, turnId = 'child-turn') =>
    f.broker.childEvent('child-1', { type: 'turn.completed', turnId, status: 'completed' })
  const startChildTurn = (f: ReturnType<typeof fixture>, id = 'child-turn-2') =>
    f.broker.childEvent('child-1', {
      type: 'turn.started',
      turn: { id, threadId: 'child-1', status: 'running', createdAt: 0 },
    })
  const waitOnce = (f: ReturnType<typeof fixture>) =>
    f.broker.wait(
      caller,
      { return_when: 'all', timeout_seconds: 1 },
      new AbortController().signal,
      received,
    )

  it('runs again and reports its new result to the parent once', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    completeChild(f)
    await expect(waitOnce(f)).resolves.toMatchObject({
      agents: [{ status: 'completed', result: 'All done.' }],
    })

    f.broker.userPrompted('child-1', 'Also fix b.ts.')
    startChildTurn(f)
    expect(f.lastRow().subagent).toMatchObject({ state: 'running', background: true })
    expect(f.lastRow().subagent.summary).toBeUndefined()
    expect(f.store.subagents.ofParent('parent')[0]).toMatchObject({ state: 'running' })
    expect(f.store.subagents.ofParent('parent')[0]!.result).toBeUndefined()

    f.state.outcome = { answer: 'Fixed the second test too.', changedPaths: ['src/b.ts'] }
    completeChild(f, 'child-turn-2')
    expect(f.lastRow().subagent).toMatchObject({
      state: 'completed',
      summary: 'Fixed the second test too.',
    })
    // The new result is news to the parent once, and only once.
    await expect(waitOnce(f)).resolves.toMatchObject({
      agents: [{ status: 'completed', result: 'Fixed the second test too.' }],
    })
    await expect(waitOnce(f)).resolves.toEqual({
      agents: [],
      note: expect.stringContaining('You have read the result of every sub-agent'),
    })
    expect(f.broker.unreadResults('parent')).toBeUndefined()
  })

  it('does not take its new result for read when the first one was still on its way', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    completeChild(f)
    // In front of a prompt whose turn the agent has not taken yet.
    const first = f.broker.unreadResults('parent')!
    f.broker.userPrompted('child-1', 'Also fix b.ts.')
    startChildTurn(f)
    f.broker.markRead(first.itemIds)
    f.state.outcome = { answer: 'Fixed b.ts.', changedPaths: [] }
    completeChild(f, 'child-turn-2')
    expect(f.broker.unreadResults('parent')?.text).toContain('Fixed b.ts.')
  })

  it('counts its time from its start, not from the question whether it may start', async () => {
    const f = fixture()
    f.state.parent = { ...f.state.parent, approval: 'ask' }
    await start(f.broker)
    await settle()
    const asked = f.approvals()[0] as Extract<DomainEvent, { type: 'approval.requested' }>
    expect(f.lastRow().createdAt).toBe(1_000)

    // The user is away for more than three minutes; then it works for twelve seconds.
    f.tick(200_000)
    f.broker.answer('parent', asked.request.id, 'approve')
    await settle()
    expect(f.lastRow().createdAt).toBe(201_000)
    f.tick(12_000)
    completeChild(f)
    expect(f.lastRow().subagent.durationMs).toBe(12_000)
    expect(f.broker.list('parent')).toMatchObject([
      { createdAt: 201_000, subagent: { durationMs: 12_000 } },
    ])
    await expect(waitOnce(f)).resolves.toMatchObject({ agents: [{ duration_seconds: 12 }] })
  })

  it('counts its time from its start, not from the wait for a free place', async () => {
    const f = fixture({ slots: 1 })
    await start(f.broker)
    await start(f.broker, 'Check the docs.')
    await settle()
    const second = () => f.rows().findLast((row) => row.subagent?.id === 'a2')
    expect(second()).toMatchObject({ createdAt: 1_000, subagent: { queued: true } })
    f.tick(60_000)
    completeChild(f)
    await settle()
    f.tick(5_000)
    f.broker.childEvent('child-2', {
      type: 'turn.completed',
      turnId: 'child-turn-2',
      status: 'completed',
    })
    expect(second()).toMatchObject({
      createdAt: 61_000,
      subagent: { state: 'completed', durationMs: 5_000 },
    })
  })

  it('says that one which never began worked no time, however long it waited', async () => {
    const f = fixture({ slots: 1 })
    f.state.parent = { ...f.state.parent, approval: 'ask' }
    const never = { state: 'interrupted', durationMs: 0 }
    // Declined after more than three minutes.
    await start(f.broker)
    const asked = f.approvals()[0] as Extract<DomainEvent, { type: 'approval.requested' }>
    f.tick(218_000)
    f.broker.answer('parent', asked.request.id, 'deny')
    // It ended just now, which is counted from its start and the time it worked.
    expect(f.lastRow()).toMatchObject({ createdAt: 219_000, subagent: never })
    await expect(waitOnce(f)).resolves.toMatchObject({ agents: [{ duration_seconds: 0 }] })

    // Stopped with the question still open, and while it waited for a place.
    await start(f.broker)
    f.tick(10_000)
    await f.broker.stop(caller, { agent_id: 'a2' })
    expect(f.lastRow()).toMatchObject({ createdAt: 229_000, subagent: never })
    f.state.parent = { ...f.state.parent, approval: 'auto' }
    await start(f.broker)
    await start(f.broker)
    await settle()
    f.tick(10_000)
    await f.broker.stop(caller, { agent_id: 'a4' })
    expect(f.lastRow()).toMatchObject({ createdAt: 239_000, subagent: { id: 'a4', ...never } })
    expect(f.broker.list('parent')[0]).toMatchObject({ createdAt: 239_000, subagent: never })
  })

  it('counts no time in which its next turn waited for a free place', async () => {
    const f = fixture({ slots: 1 })
    const first = () => f.rows().findLast((row) => row.subagent?.id === 'a1')
    await start(f.broker)
    await settle()
    f.tick(4_000)
    completeChild(f)
    await start(f.broker, 'Check the docs.')
    await settle()
    await expect(
      f.broker.message(caller, { agent_id: 'a1', message: 'Now fix it.' }),
    ).resolves.toMatchObject({ status: 'queued' })
    // Five minutes in the queue, then two seconds of work.
    f.tick(300_000)
    f.broker.childEvent('child-2', completed)
    await settle()
    startChildTurn(f)
    f.tick(2_000)
    completeChild(f, 'child-turn-2')
    expect(first()).toMatchObject({ createdAt: 1_000, subagent: { durationMs: 6_000 } })

    // Stopped before it got a place, it worked no longer than before.
    await start(f.broker, 'Check the links.')
    await settle()
    await f.broker.message(caller, { agent_id: 'a1', message: 'Once more.' })
    f.tick(300_000)
    await f.broker.stop(caller, { agent_id: 'a1' })
    expect(first()).toMatchObject({ subagent: { state: 'interrupted', durationMs: 6_000 } })
  })

  it('counts the time it worked, not the wait for the user’s follow-up, also after a restart', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    f.tick(4_000)
    completeChild(f)
    expect(f.lastRow().subagent.durationMs).toBe(4_000)

    // The user follows up a minute later; that turn works for three seconds.
    f.tick(60_000)
    f.broker.userPrompted('child-1', 'Times ten.')
    startChildTurn(f)
    f.tick(3_000)
    completeChild(f, 'child-turn-2')
    expect(f.lastRow().subagent.durationMs).toBe(7_000)
    // It ended now, a minute later than the time it worked says.
    expect(f.lastRow().subagent.endedAt).toBe(f.lastRow().createdAt + 67_000)
    await expect(waitOnce(f)).resolves.toMatchObject({ agents: [{ duration_seconds: 7 }] })

    // A follow-up after a restart starts from the time the row kept.
    let clock = 200_000
    const restarted = new SubagentBroker(f.store.subagents, f.host, { now: () => clock })
    restarted.userPrompted('child-1', 'Minus eight.')
    startChildTurn({ ...f, broker: restarted })
    clock += 2_000
    restarted.childEvent('child-1', {
      type: 'turn.completed',
      turnId: 'child-turn-3',
      status: 'completed',
    })
    expect(f.lastRow().subagent.durationMs).toBe(9_000)
  })

  it('tells the parent the new result answers the user’s own follow-up, also after a restart', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    completeChild(f)
    await waitOnce(f)
    f.broker.userPrompted('child-1', 'Also fix b.ts.')
    startChildTurn(f)
    f.state.outcome = { answer: 'Fixed b.ts too.', changedPaths: [] }
    completeChild(f, 'child-turn-2')

    const restarted = new SubagentBroker(f.store.subagents, f.host, { now: () => 9_000 })
    const unread = restarted.unreadResults('parent')!.text
    expect(unread).toContain(
      'The user sent this sub-agent a follow-up of their own: "Also fix b.ts.". Its answer to that follow-up:\nFixed b.ts too.',
    )
    await expect(waitOnce(f)).resolves.toMatchObject({
      agents: [{ result: 'Fixed b.ts too.', user_follow_up: 'Also fix b.ts.' }],
    })
  })

  it('does not reopen for a turn the user did not send, such as one that starts late after a Stop', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    await f.broker.stop(caller, { agent_id: 'a1' })
    expect(f.lastRow().subagent.state).toBe('interrupted')
    startChildTurn(f)
    expect(f.lastRow().subagent.state).toBe('interrupted')
    expect(f.store.subagents.ofParent('parent')[0]).toMatchObject({ state: 'stopped' })
  })

  it('reopens a stopped run when the user prompts it', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    await f.broker.stop(caller, { agent_id: 'a1' })
    f.broker.userPrompted('child-1', 'Also fix b.ts.')
    startChildTurn(f)
    expect(f.lastRow().subagent.state).toBe('running')
  })

  it('reopens for a prompt that waited behind the turn still running', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    // Sent while the task ran: it queues, and its turn starts after the task's ends.
    f.broker.userPrompted('child-1', 'Also fix b.ts.')
    completeChild(f)
    expect(f.lastRow().subagent.state).toBe('completed')
    startChildTurn(f)
    expect(f.lastRow().subagent.state).toBe('running')
  })

  it('reopens a run from before a restart with its stored counts', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    f.broker.childEvent('child-1', toolCompleted('c1'))
    completeChild(f)
    const restarted = new SubagentBroker(f.store.subagents, f.host, { now: () => 9_000 })
    restarted.userPrompted('child-1', 'Also fix b.ts.')
    restarted.childEvent('child-1', {
      type: 'turn.started',
      turn: { id: 'child-turn-2', threadId: 'child-1', status: 'running', createdAt: 0 },
    })
    expect(f.lastRow().subagent).toMatchObject({ state: 'running', toolUses: 1 })
  })

  it('ignores a prompt to a chat that is not a sub-agent', () => {
    const f = fixture()
    f.broker.userPrompted('some-chat', 'Hello')
    f.broker.childEvent('some-chat', {
      type: 'turn.started',
      turn: { id: 't', threadId: 'some-chat', status: 'running', createdAt: 0 },
    })
    expect(f.recorded).toEqual([])
  })
})

describe("sub-agents on a provider's agents", () => {
  const KIMI = {
    provider: 'acp' as const,
    agent: 'kimi',
    name: 'Kimi',
    models: [{ id: 'kimi-k3', name: 'Kimi K3', default: true as const }],
  }
  const GEMINI = {
    provider: 'acp' as const,
    agent: 'gemini',
    name: 'Gemini',
    models: [{ id: 'gemini-3', name: 'Gemini 3', default: true as const }],
  }
  const withAgents = (options: { accounts?: boolean } = {}) => {
    const f = fixture(options)
    const base = f.host.choices()
    f.host.choices = () => [...base, KIMI, GEMINI]
    return f
  }
  const onKimi = (f: ReturnType<typeof fixture>) => {
    f.state.parent = { ...f.state.parent, provider: 'acp', agent: 'kimi', providerName: 'Kimi' }
  }

  it('starts one on an agent the agent names, and says so in its row and report', async () => {
    const f = withAgents()
    await expect(
      f.broker.start(caller, { provider: 'acp', agent: 'kimi', task: 'Check the tests.' }),
    ).resolves.toEqual({ agent_id: 'a1', status: 'running', provider: 'acp', agent: 'kimi' })
    await settle()
    expect(f.created).toMatchObject([{ provider: 'acp', agent: 'kimi', task: 'Check the tests.' }])
    expect(f.lastRow().subagent).toMatchObject({ provider: 'acp', agent: 'kimi' })
    expect(f.store.subagents.ofParent('parent')[0]).toMatchObject({ agent: 'kimi' })
    f.broker.childEvent('child-1', { type: 'turn.completed', turnId: 't', status: 'completed' })
    const { agents } = await f.broker.wait(
      caller,
      { return_when: 'all', timeout_seconds: 1 },
      new AbortController().signal,
      received,
    )
    expect(agents[0]).toMatchObject({ provider: 'acp', agent: 'kimi', status: 'completed' })
  })

  it("starts on the chat's own agent without a provider, or with only its provider", async () => {
    const f = withAgents()
    f.state.otherProviders = false
    onKimi(f)
    await expect(f.broker.start(caller, { task: 'One.' })).resolves.toMatchObject({
      provider: 'acp',
      agent: 'kimi',
    })
    await expect(f.broker.start(caller, { provider: 'acp', task: 'Two.' })).resolves.toMatchObject({
      provider: 'acp',
      agent: 'kimi',
    })
    await settle()
    expect(f.created.map((spec) => spec.agent)).toEqual(['kimi', 'kimi'])
    await expect(f.broker.listModels(caller)).resolves.toMatchObject({
      own_provider: 'acp',
      own_agent: 'kimi',
    })
  })

  it("takes another agent of the chat's provider as another provider", async () => {
    const f = withAgents()
    f.state.otherProviders = false
    onKimi(f)
    await expect(
      f.broker.start(caller, { provider: 'acp', agent: 'gemini', task: 'x' }),
    ).rejects.toThrow('Sub-agents in this chat run on Kimi. Gemini is only allowed')
    f.state.parent = { ...f.state.parent, prompt: 'Have Gemini review this.' }
    await expect(
      f.broker.start(caller, { provider: 'acp', agent: 'gemini', task: 'x' }),
    ).resolves.toMatchObject({ agent: 'gemini' })
  })

  it.each([
    { provider: 'acp/kimi' },
    { provider: 'kimi' },
    { agent: 'acp/kimi' },
    { agent: 'kimi' },
    { provider: 'acp', agent: 'acp/kimi' },
    { provider: 'acp/kimi', agent: 'acp/kimi' },
  ])('takes an agent by the one name the list gives it: %j', async (asked) => {
    const f = withAgents()
    await expect(f.broker.start(caller, { ...asked, task: 'x' })).resolves.toMatchObject({
      provider: 'acp',
      agent: 'kimi',
    })
    await settle()
    expect(f.created).toMatchObject([{ provider: 'acp', agent: 'kimi' }])
  })

  it('takes no agent of another provider than the one named with it', async () => {
    const f = withAgents()
    await expect(
      f.broker.start(caller, { provider: 'codex', agent: 'kimi', task: 'x' }),
    ).rejects.toThrow('"codex/kimi" is not available for sub-agents.')
  })

  it('names the agents it knows when asked for one it does not', async () => {
    const f = withAgents()
    await expect(
      f.broker.start(caller, { provider: 'acp', agent: 'qwen', task: 'x' }),
    ).rejects.toThrow(
      '"acp/qwen" is not available for sub-agents. Available: codex, claude-code, acp/kimi, acp/gemini.',
    )
    await expect(f.broker.start(caller, { provider: 'acp', task: 'x' })).rejects.toThrow(
      '"acp" is not available',
    )
    await expect(
      f.broker.start(caller, { provider: 'acp', agent: 'kimi', model: 'gpt-5.5', task: 'x' }),
    ).rejects.toThrow('"gpt-5.5" is not a model of acp/kimi')
  })

  it("does not count an agent's runs against its provider's accounts", async () => {
    const f = fixture({ accounts: true })
    const base = f.host.choices()
    const harness = {
      provider: 'codex' as const,
      agent: 'my-mod',
      name: 'My mod',
      models: [{ id: 'gpt-5.5', name: 'GPT-5.5' }],
    }
    f.host.choices = () => [...base, harness]
    await f.broker.start(caller, { provider: 'codex', agent: 'my-mod', task: 'x' })
    await start(f.broker)
    expect(f.placements[1]).toMatchObject({ provider: 'codex' })
    expect(f.placements[1]).not.toHaveProperty('agent')
    expect(f.placements[1]!.running.size).toBe(0)
  })

  it("asks the host to place it as that agent, and lists no provider's accounts for it", async () => {
    const f = withAgents({ accounts: true })
    f.host.accountRooms = () => []
    await f.broker.start(caller, { provider: 'acp', agent: 'kimi', task: 'x' })
    expect(f.placements[0]).toMatchObject({ provider: 'acp', agent: 'kimi' })
    const listed = (await f.broker.listModels(caller)) as {
      providers: Array<{ provider: string; agent?: string; accounts?: unknown }>
    }
    expect(listed.providers.find((one) => one.agent === 'kimi')).toEqual(KIMI)
    expect(listed.providers.find((one) => one.provider === 'codex')).toHaveProperty('accounts')
  })
})

describe('sub-agents on other accounts', () => {
  const work: SubagentPlacement = { accountId: 'work', label: 'Work', movable: true }
  const spare: SubagentPlacement = { accountId: 'spare', label: 'Spare', movable: true }
  /** Places the first start on Work and any later one (a move) on Spare. */
  const workThenSpare = (request: SubagentPlacementRequest) =>
    request.tried.size === 0 ? work : spare
  const failChild = (f: ReturnType<typeof fixture>, threadId = 'child-1') =>
    f.broker.childEvent(threadId, {
      type: 'turn.completed',
      turnId: 'child-turn',
      status: 'failed',
    })
  const report = async (f: ReturnType<typeof fixture>) =>
    (
      (await f.broker.wait(
        caller,
        { agent_ids: ['a1'], return_when: 'all', timeout_seconds: 1 },
        new AbortController().signal,
        received,
      )) as { agents: Array<Record<string, unknown>> }
    ).agents[0]!

  it('starts a sub-agent on the account the host places it on, and names it', async () => {
    const f = fixture({ accounts: true })
    f.state.place = () => work
    await expect(start(f.broker)).resolves.toMatchObject({ agent_id: 'a1', account: 'Work' })
    await settle()
    expect(f.created[0]).toMatchObject({ provider: 'codex', accountId: 'work' })
    expect(f.lastRow().subagent).toMatchObject({ provider: 'codex', accountId: 'work' })
    expect(f.placements[0]).toMatchObject({ parentThreadId: 'parent', provider: 'codex' })
    expect(f.placements[0]!.running.size).toBe(0)

    // The next start hears that one already runs on Work.
    await start(f.broker, 'Check the docs.')
    expect([...f.placements[1]!.running]).toEqual([['work', 1]])

    f.broker.childEvent('child-1', {
      type: 'turn.completed',
      turnId: 'child-turn',
      status: 'completed',
    })
    expect(await report(f)).toMatchObject({ agent_id: 'a1', status: 'completed', account: 'Work' })
  })

  it('keeps the default account out of the row, as a chat does', async () => {
    const f = fixture({ accounts: true })
    await start(f.broker)
    await settle()
    expect(f.created[0]).toMatchObject({ accountId: 'default' })
    expect(f.lastRow().subagent).not.toHaveProperty('accountId')
  })

  it('refuses a start at once when no account of the provider has room', async () => {
    const f = fixture({ accounts: true })
    f.state.place = () => ({ refused: 'No Codex account can take a sub-agent now.' })
    await expect(start(f.broker)).rejects.toThrow(
      new AgentToolError('No Codex account can take a sub-agent now.'),
    )
    expect(f.created).toEqual([])
    expect(f.recorded).toEqual([])
    expect(f.broker.list('parent')).toEqual([])
  })

  it('starts again on another account when its own reached its limit before it changed a file', async () => {
    const f = fixture({ accounts: true })
    f.state.place = workThenSpare
    f.state.outcome = { answer: 'You have hit your limit.', changedPaths: [] }
    f.state.accountFailure = 'limit'
    await start(f.broker)
    await settle()
    failChild(f)
    await settle()

    expect(f.accountChecks).toEqual(['codex:work'])
    expect([...f.placements[1]!.tried]).toEqual(['work'])
    expect(f.created.map((spec) => spec.accountId)).toEqual(['work', 'spare'])
    expect(f.released).toEqual(['child-1'])
    expect(f.sent).toEqual([
      { threadId: 'child-1', task: 'Check the tests.' },
      { threadId: 'child-2', task: 'Check the tests.' },
    ])
    // The same row goes on, now on Spare and in the new chat.
    expect(f.rows().every((row) => row.id === f.rows()[0]!.id)).toBe(true)
    expect(f.lastRow().subagent).toMatchObject({
      state: 'running',
      accountId: 'spare',
      threadId: 'child-2',
    })
    // The failed chat has no more to say.
    f.broker.childEvent('child-1', toolCompleted('late'))
    expect(f.lastRow().subagent).not.toHaveProperty('toolUses')

    f.state.outcome = { answer: 'All done.', changedPaths: ['src/a.ts'] }
    f.broker.childEvent('child-2', {
      type: 'turn.completed',
      turnId: 'child-turn',
      status: 'completed',
    })
    expect(await report(f)).toMatchObject({
      status: 'completed',
      account: 'Spare',
      moved: 'Started again on Spare: The account Work reached its plan limit.',
      result: 'All done.',
    })
  })

  it('fails without moving when it changed files or its account was not the reason', async () => {
    const changed = fixture({ accounts: true })
    changed.state.place = workThenSpare
    changed.state.outcome = { changedPaths: ['src/a.ts'] }
    changed.state.accountFailure = 'limit'
    await start(changed.broker)
    await settle()
    failChild(changed)
    await settle()
    expect(changed.accountChecks).toEqual([])
    expect(changed.created).toHaveLength(1)
    expect(await report(changed)).toMatchObject({ status: 'failed', changed_paths: ['src/a.ts'] })

    const other = fixture({ accounts: true })
    other.state.place = workThenSpare
    other.state.outcome = { changedPaths: [] }
    await start(other.broker)
    await settle()
    other.broker.childEvent('child-1', {
      type: 'thread.error',
      threadId: 'child-1',
      message: 'Crashed.',
    })
    await settle()
    expect(other.accountChecks).toEqual(['codex:work'])
    expect(other.created).toHaveLength(1)
    expect(await report(other)).toMatchObject({ status: 'failed', error: 'Crashed.' })
  })

  it('never moves a sub-agent the host left on its home account', async () => {
    const f = fixture({ accounts: true })
    f.state.place = () => ({ accountId: 'work', label: 'Work', movable: false })
    f.state.outcome = { changedPaths: [] }
    f.state.accountFailure = 'limit'
    await start(f.broker)
    await settle()
    failChild(f)
    await settle()
    expect(f.accountChecks).toEqual([])
    expect(f.created).toHaveLength(1)
    expect(await report(f)).toMatchObject({ status: 'failed', account: 'Work' })
  })

  it('moves once, and says why when no other account has room', async () => {
    const twice = fixture({ accounts: true })
    twice.state.place = workThenSpare
    twice.state.outcome = { changedPaths: [] }
    twice.state.accountFailure = 'limit'
    await start(twice.broker)
    await settle()
    failChild(twice)
    await settle()
    failChild(twice, 'child-2')
    await settle()
    expect(twice.created).toHaveLength(2)
    expect(twice.accountChecks).toEqual(['codex:work'])
    expect(await report(twice)).toMatchObject({ status: 'failed', account: 'Spare' })

    const full = fixture({ accounts: true })
    full.state.place = (request) =>
      request.tried.size === 0 ? work : { refused: 'No Codex account can take a sub-agent now.' }
    full.state.outcome = { changedPaths: [] }
    full.state.accountFailure = 'signed_out'
    await start(full.broker)
    await settle()
    full.broker.childEvent('child-1', {
      type: 'thread.error',
      threadId: 'child-1',
      message: 'Not logged in.',
    })
    await settle()
    expect(full.created).toHaveLength(1)
    expect(await report(full)).toMatchObject({
      status: 'failed',
      error:
        'Not logged in. The account Work is signed out; sign in to it in Settings > Accounts. No Codex account can take a sub-agent now.',
    })
  })

  it('moves a sub-agent whose account could not start its chat', async () => {
    const f = fixture({ accounts: true })
    f.state.createError = new Error("This account's folder is missing (/gone).")
    f.state.place = (request) => {
      if (request.tried.size === 0) return work
      delete f.state.createError
      return spare
    }
    f.state.accountFailure = 'missing'
    await start(f.broker)
    await settle()
    await settle()
    expect(f.created.map((spec) => spec.accountId)).toEqual(['work', 'spare'])
    expect(f.lastRow().subagent).toMatchObject({ state: 'running', accountId: 'spare' })
    f.broker.childEvent('child-2', {
      type: 'turn.completed',
      turnId: 'child-turn',
      status: 'completed',
    })
    expect(await report(f)).toMatchObject({
      status: 'completed',
      moved: 'Started again on Spare: The folder of the account Work is missing.',
    })
  })

  it('stays stopped when it was stopped while its account was checked', async () => {
    const f = fixture({ accounts: true })
    f.state.place = workThenSpare
    f.state.outcome = { changedPaths: [] }
    let answer!: (failure: SubagentAccountFailure) => void
    f.state.accountFailure = new Promise((resolve) => (answer = resolve))
    await start(f.broker)
    await settle()
    failChild(f)
    await settle()
    expect(f.lastRow().subagent.state).toBe('running')
    await f.broker.stop(caller, { agent_id: 'a1' })
    answer('limit')
    await settle()
    expect(f.created).toHaveLength(1)
    expect(await report(f)).toMatchObject({ status: 'stopped' })
  })

  it('tells the agent how much room each account of a provider has', async () => {
    const f = fixture({ accounts: true })
    const plain = (await f.broker.listModels(caller)) as Record<string, unknown>
    expect(plain).not.toHaveProperty('accounts')
    f.state.rooms = [
      { name: 'Default', room: 'nearly full', resets_in: '2 h' },
      { name: 'Work', room: 'has room' },
    ]
    const listed = (await f.broker.listModels(caller)) as {
      providers: Array<{ provider: string; accounts?: unknown }>
      accounts?: string
    }
    expect(listed.providers.find((entry) => entry.provider === 'codex')?.accounts).toEqual(
      f.state.rooms,
    )
    expect(listed.providers.find((entry) => entry.provider === 'claude-code')).not.toHaveProperty(
      'accounts',
    )
    expect(listed.accounts).toContain(`${PRODUCT_NAME} chooses the account`)
  })
})

describe('a check of a finished turn', () => {
  const check = {
    turnId: 'turn-0',
    provider: 'codex' as const,
    model: 'gpt-5.5',
    task: 'The diff.',
  }
  const end = (f: ReturnType<typeof fixture>, child = 'child-1') =>
    f.broker.childEvent(child, {
      type: 'turn.completed',
      turnId: 'child-turn',
      status: 'completed',
    })

  it('runs under its turn, reading only, without a question or the setting for other providers', async () => {
    const f = fixture()
    f.state.parent.approval = 'ask'
    f.state.otherProviders = false
    f.state.outcome = { answer: `- \`src/a.ts:1\` Wrong. ${'x'.repeat(9_000)}`, changedPaths: [] }
    const itemId = f.broker.startCheck('parent', check)
    await settle()
    expect(f.approvals()).toEqual([])
    expect(f.created).toMatchObject([{ provider: 'codex', check: true, parentThreadId: 'parent' }])
    expect(f.sent).toEqual([{ threadId: 'child-1', task: 'The diff.' }])
    expect(f.lastRow()).toMatchObject({
      id: itemId,
      turnId: 'turn-0',
      subagent: { check: true, state: 'running', name: 'Check' },
    })
    // The row never carries the diff it was given.
    expect(JSON.stringify(f.lastRow())).not.toContain('The diff.')
    end(f)
    // Its result is read on the row, so it is whole there.
    expect(f.lastRow().subagent.summary).toHaveLength(9_000 + '- `src/a.ts:1` Wrong. '.length)
    expect(f.store.subagents.get(itemId)).toMatchObject({ check: true, state: 'completed' })
    expect(f.lastRow().subagent).not.toHaveProperty('changedFiles')
  })

  it('names the files it changed on its row, however it ends', async () => {
    const f = fixture()
    f.state.outcome = { answer: 'No problems found.', changedPaths: ['src/a.ts', 'src/b.ts'] }
    f.broker.startCheck('parent', check)
    await settle()
    end(f)
    expect(f.lastRow().subagent.changedFiles).toEqual(['src/a.ts', 'src/b.ts'])

    f.state.outcome = { changedPaths: ['src/a.ts'] }
    const itemId = f.broker.startCheck('parent', check)
    await settle()
    f.broker.childEvent('child-2', {
      type: 'turn.started',
      turn: { id: 'child-turn', threadId: 'child-2', status: 'running', createdAt: 1 },
    })
    expect(f.lastRow().subagent).not.toHaveProperty('changedFiles')
    await f.broker.stopCheck('parent', itemId)
    expect(f.lastRow().subagent).toMatchObject({
      state: 'interrupted',
      changedFiles: ['src/a.ts'],
    })
  })

  it('answers every approval and question of the checking agent with no', async () => {
    const f = fixture()
    const declined: unknown[] = []
    f.host.declineChild = (threadId, request) => declined.push([threadId, request])
    f.broker.startCheck('parent', check)
    await settle()
    f.broker.childEvent('child-1', {
      type: 'approval.requested',
      request: { id: 'ap1', kind: 'command', createdAt: 1 },
    })
    f.broker.childEvent('child-1', {
      type: 'user_input.requested',
      request: { id: 'q1', turnId: 'child-turn', questions: [], createdAt: 1 },
    })
    await settle()
    expect(declined).toEqual([
      ['child-1', { approval: 'ap1' }],
      ['child-1', { question: 'q1' }],
    ])
    expect(f.lastRow().subagent.attention).toBeUndefined()
  })

  it('is not the agent’s: it hears nothing of it, and its Stop leaves it running', async () => {
    const f = fixture()
    f.broker.startCheck('parent', check)
    await settle()
    expect(f.broker.stopFor('parent')).toBeUndefined()
    f.broker.parentTurnEnded('parent')
    expect(f.lastRow().subagent.state).toBe('running')
    await expect(
      f.broker.wait(
        caller,
        { return_when: 'all', timeout_seconds: 1 },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ agents: [] })
    end(f)
    expect(f.lastRow().subagent.state).toBe('completed')
    expect(f.broker.unreadResults('parent')).toBeUndefined()
  })

  it('takes none of the places the agent has for its own sub-agents', async () => {
    const f = fixture()
    f.broker.startCheck('parent', check)
    for (let i = 0; i < SUBAGENT_LIMITS.openPerChat; i += 1) await start(f.broker)
    await expect(start(f.broker)).rejects.toThrow(
      `This chat has ${SUBAGENT_LIMITS.openPerChat} unfinished sub-agents already`,
    )
  })

  it('waits its turn when no more agents may work at once, and still only reads then', async () => {
    const f = fixture({ slots: 1 })
    await start(f.broker)
    await settle()
    const itemId = f.broker.startCheck('parent', check)
    await settle()
    expect(f.lastRow()).toMatchObject({ id: itemId, subagent: { check: true, queued: true } })
    expect(f.created).toHaveLength(1)
    f.broker.childEvent('child-1', completed)
    await settle()
    expect(f.created[1]).toMatchObject({ check: true, task: 'The diff.' })
    expect(f.lastRow().subagent).not.toHaveProperty('queued')
    end(f, 'child-2')
    expect(f.lastRow()).toMatchObject({ id: itemId, subagent: { state: 'completed' } })
  })

  it('starts no turn of the chat, and holds back none', async () => {
    const f = fixture()
    const woken: string[] = []
    f.host.wakeParent = async (threadId) => {
      woken.push(threadId)
      return true
    }
    f.broker.startCheck('parent', check)
    await settle()
    expect(f.broker.settled('parent')).toBeUndefined()
    end(f)
    f.broker.parentTurnEnded('parent', 'completed')
    await settle()
    expect(woken).toEqual([])
    // Nor does it hand over what a Stop of the user left unread.
    await start(f.broker)
    await settle()
    f.broker.childEvent('child-2', completed)
    f.broker.parentTurnEnded('parent', 'stopped')
    await settle()
    woken.length = 0
    f.broker.startCheck('parent', { ...check, turnId: 'turn-other' })
    await settle()
    end(f, 'child-3')
    await settle()
    expect(woken).toEqual([])
  })

  it('stops on its own Stop, also before its chat exists, and checks a turn once at a time', async () => {
    const f = fixture()
    let open!: () => void
    f.state.createGate = new Promise((resolve) => (open = resolve))
    const itemId = f.broker.startCheck('parent', check)
    expect(() => f.broker.startCheck('parent', check)).toThrow('being checked already')
    f.broker.startCheck('parent', { ...check, turnId: 'turn-other' })
    await f.broker.stopCheck('someone-else', itemId)
    expect(f.store.subagents.get(itemId)?.state).toBe('running')
    await f.broker.stopCheck('parent', itemId)
    expect(f.store.subagents.get(itemId)).toMatchObject({ state: 'stopped' })
    open()
    await settle()
    expect(f.released).toEqual(['child-1'])
    expect(f.sent).toEqual([{ threadId: 'child-2', task: 'The diff.' }])
    // Stopped, the turn may be checked again.
    f.broker.startCheck('parent', check)
    await f.broker.stopChecks('parent')
    expect(f.broker.list('parent').map(({ subagent }) => subagent.state)).toEqual([
      'interrupted',
      'interrupted',
      'interrupted',
    ])
  })

  it('leaves the agent’s own sub-agents to it', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    await f.broker.stopCheck('parent', f.lastRow().id)
    await f.broker.stopChecks('parent')
    expect(f.lastRow().subagent.state).toBe('running')
  })
})

describe('results that start the chat again', () => {
  const wakes = () => {
    const f = fixture()
    const woken: Array<{ threadId: string; plan?: true }> = []
    let takes = true
    f.host.wakeParent = async (threadId, options) => {
      woken.push({ threadId, ...options })
      return takes
    }
    return { ...f, woken, refuse: () => (takes = false) }
  }

  it('do so once all of its sub-agents are done, not one by one', async () => {
    const f = wakes()
    await start(f.broker, 'one')
    await start(f.broker, 'two')
    await settle()
    f.broker.childEvent('child-1', completed)
    f.broker.parentTurnEnded('parent', 'completed')
    await settle()
    expect(f.woken).toEqual([])
    f.broker.childEvent('child-2', completed)
    await settle()
    expect(f.woken).toEqual([{ threadId: 'parent' }])
    const block = f.broker.unreadResults('parent', true)!
    expect(block.itemIds).toHaveLength(2)
    expect(isSubagentWakePrompt(block.text)).toBe(true)
    // The user's own next prompt with the same results in front of it is not one.
    const typed = `${f.broker.unreadResults('parent')!.text}Go on`
    expect(isSubagentWakePrompt(typed)).toBe(false)
    expect(withoutUnreadSubagentResults(typed)).toBe('Go on')
  })

  it('have begun once the chat counts as settled', async () => {
    const f = wakes()
    expect(f.broker.settled('parent')).toBeUndefined()
    await start(f.broker, 'one')
    await start(f.broker, 'two')
    await settle()
    f.broker.parentTurnEnded('parent', 'completed')
    let settledAt: number | undefined
    void f.broker.settled('parent')!.then(() => (settledAt = f.woken.length))
    f.broker.childEvent('child-1', completed)
    await settle()
    expect(settledAt).toBeUndefined()
    f.broker.childEvent('child-2', completed)
    await vi.waitFor(() => expect(settledAt).toBe(1))
    expect(f.broker.settled('parent')).toBeUndefined()
  })

  it('do so when the turn ends with results its agent never read', async () => {
    const f = wakes()
    await start(f.broker)
    await settle()
    f.broker.childEvent('child-1', completed)
    await settle()
    // While its turn runs the chat takes none; the end of the turn asks again.
    f.woken.length = 0
    f.broker.parentTurnEnded('parent', 'completed')
    await settle()
    expect(f.woken).toEqual([{ threadId: 'parent' }])
    f.broker.markRead(f.broker.unreadResults('parent')!.itemIds)
    f.woken.length = 0
    f.broker.parentTurnEnded('parent', 'completed')
    await settle()
    expect(f.woken).toEqual([])
  })

  it('stay for the next prompt after a Stop, a failed turn or a follow-up of the user', async () => {
    const f = wakes()
    await start(f.broker, 'one')
    await start(f.broker, 'two')
    await settle()
    f.broker.childEvent('child-1', completed)
    await settle()
    f.woken.length = 0
    await f.broker.stopFor('parent')
    f.broker.parentTurnEnded('parent', 'stopped')
    f.broker.parentTurnEnded('parent', 'failed')
    await settle()
    expect(f.woken).toEqual([])
    expect(f.broker.unreadResults('parent')?.itemIds).toHaveLength(2)

    f.broker.markRead(f.broker.unreadResults('parent')!.itemIds)
    f.broker.userPrompted('child-1', 'And why?')
    f.broker.childEvent('child-1', turnStarted('child-turn-2'))
    f.broker.childEvent('child-1', { ...completed, turnId: 'child-turn-2' })
    await settle()
    expect(f.woken).toEqual([])
    expect(f.broker.unreadResults('parent')?.itemIds).toHaveLength(1)
  })

  it('plan when the turn that asked for them only planned', async () => {
    const f = wakes()
    f.state.parent.planning = true
    await start(f.broker)
    await settle()
    f.broker.childEvent('child-1', completed)
    await settle()
    expect(f.woken).toEqual([{ threadId: 'parent', plan: true }])
  })

  it('end a sub-agent only after the turn its own sub-agents started', async () => {
    const f = wakes()
    await start(f.broker, 'outer')
    await settle()
    await f.broker.start({ threadId: 'child-1' }, { provider: 'codex', task: 'inner' })
    await settle()
    f.state.outcome = { answer: 'I wait for mine.', changedPaths: ['a.ts'] }
    f.broker.childEvent('child-1', completed)
    await settle()
    expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('running')
    f.broker.childEvent('child-2', completed)
    await settle()
    expect(f.woken).toEqual([{ threadId: 'child-1' }])
    f.broker.markRead(f.broker.unreadResults('child-1', true)!.itemIds)
    f.broker.childEvent('child-1', turnStarted('child-turn-2'))
    f.state.outcome = { answer: 'All of it is done.', changedPaths: ['b.ts'] }
    f.broker.childEvent('child-1', { ...completed, turnId: 'child-turn-2' })
    await settle()
    expect(f.store.subagents.ofParent('parent')[0]).toMatchObject({
      state: 'completed',
      result: 'All of it is done.',
    })
    const waited = (await f.broker.wait(
      caller,
      { return_when: 'all', timeout_seconds: 1 },
      new AbortController().signal,
      received,
    )) as { agents: unknown[] }
    expect(waited.agents[0]).toMatchObject({ changed_paths: ['a.ts', 'b.ts'] })
  })

  it('are waited for when a sub-agent’s own one needs the user', async () => {
    const f = wakes()
    await start(f.broker, 'outer')
    await settle()
    await f.broker.start({ threadId: 'child-1' }, { provider: 'codex', task: 'inner' })
    await settle()
    f.broker.childEvent('child-2', {
      type: 'approval.requested',
      request: { id: 'rm', kind: 'command', command: 'git rm plan.txt', createdAt: 1 },
    })
    // The one that started it has nothing left to do meanwhile, and ends its turn.
    f.state.outcome = { answer: 'It needs a yes.', changedPaths: [] }
    f.broker.childEvent('child-1', completed)
    await settle()
    expect(f.stopped).toEqual([])
    expect(f.store.subagents.ofParent('parent')[0]).toMatchObject({
      state: 'running',
      snapshot: { attention: 'approval', askingThreadId: 'child-2' },
    })
    f.broker.childEvent('child-2', { type: 'approval.resolved', id: 'rm' })
    f.broker.childEvent('child-2', completed)
    await settle()
    expect(f.woken).toEqual([{ threadId: 'child-1' }])
  })

  it('leave a sub-agent done as it was when its chat cannot be started again', async () => {
    const f = wakes()
    f.refuse()
    await start(f.broker, 'outer')
    await settle()
    await f.broker.start({ threadId: 'child-1' }, { provider: 'codex', task: 'inner' })
    await settle()
    f.broker.childEvent('child-1', completed)
    f.broker.childEvent('child-2', completed)
    await settle()
    expect(f.store.subagents.ofParent('parent')[0]).toMatchObject({
      state: 'completed',
      result: 'All done.',
    })
  })

  it('do not count a sub-agent against the room its own need', async () => {
    const f = fixture({ slots: 1 })
    await start(f.broker, 'outer')
    await settle()
    // It waits for this one, which could otherwise never start.
    await expect(
      f.broker.start({ threadId: 'child-1' }, { provider: 'codex', task: 'inner' }),
    ).resolves.toMatchObject({ status: 'running' })
    await expect(start(f.broker, 'next')).resolves.toMatchObject({ status: 'queued' })
  })
})

describe('a sub-agent of a sub-agent that waits for the user', () => {
  const asks = (id: string): DomainEvent => ({
    type: 'approval.requested',
    request: { id, kind: 'command', command: 'git rm plan.txt', createdAt: 1 },
  })
  const answered = (id: string): DomainEvent => ({ type: 'approval.resolved', id })
  /** Three levels: `child-1` works for the chat, `child-2` for it, `child-3` for that one. */
  async function levels() {
    const f = fixture()
    await start(f.broker, 'outer')
    await settle()
    for (const threadId of ['child-1', 'child-2']) {
      await f.broker.start({ threadId }, { provider: 'codex', task: `for ${threadId}` })
      await settle()
    }
    const rowIn = (thread: string) => {
      const { attention, askingThreadId } = (
        f.recorded.findLast(
          ({ parentThreadId, event }) =>
            parentThreadId === thread && event.type === 'item.completed',
        )!.event as Extract<DomainEvent, { type: 'item.completed' }>
      ).item.subagent!
      return { attention, askingThreadId }
    }
    return { ...f, rowIn }
  }
  const nothing = { attention: undefined, askingThreadId: undefined }

  it('is said on the row of each one above it, with the chat that asks, until it is answered', async () => {
    const f = await levels()
    f.broker.childEvent('child-3', asks('one'))
    const below = { attention: 'approval', askingThreadId: 'child-3' }
    expect(f.rowIn('child-2')).toEqual({ attention: 'approval', askingThreadId: undefined })
    expect(f.rowIn('child-1')).toEqual(below)
    expect(f.rowIn('parent')).toEqual(below)
    expect(f.broker.list('parent')[0]!.subagent).toMatchObject(below)
    // Its own question goes first; the one below it still waits after that.
    f.broker.childEvent('child-1', asks('own'))
    expect(f.rowIn('parent')).toEqual({ attention: 'approval', askingThreadId: undefined })
    f.broker.childEvent('child-1', answered('own'))
    expect(f.rowIn('parent')).toEqual(below)

    const told = f.recorded.length
    f.broker.childEvent('child-3', answered('one'))
    for (const thread of ['child-2', 'child-1', 'parent']) expect(f.rowIn(thread)).toEqual(nothing)
    // One row each: nothing is written again for one that has nothing new to say.
    expect(f.recorded.length - told).toBe(3)
  })

  it('is no more once the one that asked has ended', async () => {
    const f = await levels()
    f.broker.childEvent('child-2', {
      type: 'user_input.requested',
      request: { id: 'q', questions: [{ id: 'a', question: 'Which?' }], createdAt: 1 },
    } as unknown as DomainEvent)
    expect(f.rowIn('parent')).toEqual({ attention: 'input', askingThreadId: 'child-2' })
    await f.broker.stop({ threadId: 'child-1' }, { agent_id: 'a1' })
    expect(f.rowIn('parent')).toEqual(nothing)
    expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('running')
  })
})

describe('a message to a sub-agent', () => {
  it('joins the running turn where the engine takes it, else is the next turn', async () => {
    const f = fixture()
    const steered: string[] = []
    let steers = true
    f.host.steerChild = async (_threadId, text) => {
      if (steers) steered.push(text)
      return steers
    }
    await start(f.broker)
    await settle()
    await expect(
      f.broker.message(caller, { agent_id: 'a1', message: 'Skip the docs.' }),
    ).resolves.toMatchObject({ status: 'running', delivered: 'in its running turn' })
    expect(steered).toEqual(['Skip the docs.'])

    steers = false
    await f.broker.message(caller, { agent_id: 'a1', message: 'Then run the tests.' })
    expect(f.sent).toHaveLength(1)
    f.broker.childEvent('child-1', turnStarted('child-turn'))
    f.broker.childEvent('child-1', completed)
    await settle()
    expect(f.sent.at(-1)).toEqual({ threadId: 'child-1', task: 'Then run the tests.' })
    expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('running')
    f.broker.childEvent('child-1', turnStarted('child-turn-2'))
    f.broker.childEvent('child-1', { ...completed, turnId: 'child-turn-2' })
    expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('completed')
  })

  it('sends one that is done on in its own chat, with a new result', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    f.broker.childEvent('child-1', completed)
    f.broker.markRead(f.broker.unreadResults('parent')!.itemIds)
    await expect(
      f.broker.message(caller, { agent_id: 'a1', message: 'Now fix it.' }),
    ).resolves.toMatchObject({ status: 'running' })
    await settle()
    expect(f.created).toHaveLength(1)
    expect(f.sent.at(-1)).toEqual({ threadId: 'child-1', task: 'Now fix it.' })
    f.broker.childEvent('child-1', turnStarted('child-turn-2'))
    f.state.outcome = { answer: 'Fixed.', changedPaths: [] }
    f.broker.childEvent('child-1', { ...completed, turnId: 'child-turn-2' })
    // The agent asked for it, so it is no follow-up of the user.
    const block = f.broker.unreadResults('parent')!
    expect(block.text).toContain('Fixed.')
    expect(block.text).not.toContain('follow-up of their own')
  })

  it('needs one that started', async () => {
    const f = fixture({ slots: 1 })
    await start(f.broker)
    await start(f.broker)
    await settle()
    await expect(f.broker.message(caller, { agent_id: 'a2', message: 'Hi' })).rejects.toThrow(
      'It has not started yet',
    )
    await f.broker.stop(caller, { agent_id: 'a2' })
    await expect(f.broker.message(caller, { agent_id: 'a2', message: 'Hi' })).rejects.toThrow(
      'It never started',
    )
  })

  it('has one that builds do nothing in a turn that only plans', async () => {
    const f = fixture()
    await start(f.broker)
    await settle()
    f.broker.childEvent('child-1', completed)
    f.state.parent.planning = true
    await expect(f.broker.message(caller, { agent_id: 'a1', message: 'Go' })).rejects.toThrow(
      'only plans',
    )
  })
})

describe('a provider that is asked too much', () => {
  const refused: DomainEvent = { type: 'turn.completed', turnId: 'child-turn', status: 'failed' }

  it('gets the run again after a moment, in the same chat', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = fixture()
    await start(f.broker, 'one')
    await start(f.broker, 'two')
    await settle()
    f.state.outcome = { error: 'API Error: 529 overloaded', changedPaths: ['a.ts'] }
    f.broker.childEvent('child-1', turnStarted('child-turn'))
    f.broker.childEvent('child-1', refused)
    // Some engines tell the same end twice.
    f.broker.childEvent('child-1', {
      type: 'thread.error',
      threadId: 'child-1',
      message: 'API Error: 529 overloaded',
    })
    await settle()
    expect(f.store.subagents.ofParent('parent')[1]).toMatchObject({
      state: 'running',
      snapshot: { queued: true },
    })
    expect(f.sent).toHaveLength(2)
    // A new start on that account waits as well; one elsewhere does not.
    await expect(start(f.broker, 'three')).resolves.toMatchObject({ status: 'queued' })
    await expect(
      f.broker.start(caller, { provider: 'claude-code', task: 'four' }),
    ).resolves.toMatchObject({ status: 'running' })
    f.tick(5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    // Half of the two that ran there may run now, and "two" still does.
    expect(f.sent.map((one) => one.threadId)).toEqual(['child-1', 'child-2', 'child-3'])
    f.state.outcome = { answer: 'Done.', changedPaths: [] }
    f.broker.childEvent('child-2', completed)
    await settle()
    // It ended well, so one more may run there: the refused one first, then the new one.
    expect(f.sent.slice(3)).toEqual([
      { threadId: 'child-1', task: expect.stringContaining('Go on with your task') },
      { threadId: 'child-4', task: 'three' },
    ])
  })

  it('gives up after some tries, and at a plan limit at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = fixture()
    f.state.outcome = { error: '429 Too Many Requests', changedPaths: [] }
    await start(f.broker)
    await settle()
    for (let index = 0; index < SUBAGENT_LIMITS.rateLimitRetries; index += 1) {
      f.broker.childEvent('child-1', turnStarted(`turn-${index}`))
      f.broker.childEvent('child-1', { ...refused, turnId: `turn-${index}` })
      expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('running')
      f.tick(120_000)
      await vi.advanceTimersByTimeAsync(120_000)
    }
    f.broker.childEvent('child-1', turnStarted('last'))
    f.broker.childEvent('child-1', { ...refused, turnId: 'last' })
    expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('failed')

    const full = fixture()
    full.host.accountFull = () => true
    full.state.outcome = { error: 'Rate limit reached', changedPaths: [] }
    await start(full.broker)
    await settle()
    full.broker.childEvent('child-1', refused)
    expect(full.store.subagents.ofParent('parent')[0]!.state).toBe('failed')
  })
})

describe('a sub-agent in a checkout of its own', () => {
  it('is done once its work is saved, and names the branch', async () => {
    const f = fixture()
    f.host.createChild = async (spec) => {
      f.created.push(spec)
      return { threadId: 'child-1', branch: 'harness/abc' }
    }
    let save: () => void = () => {}
    f.host.settleCheckout = () =>
      new Promise((resolve) => {
        save = () => resolve({ branch: 'harness/abc', text: 'On harness/abc (1 commit).' })
      })
    await f.broker.start(caller, { provider: 'codex', task: 'Try it', checkout: 'own' })
    await settle()
    expect(f.created[0]).toMatchObject({ isolated: true })
    expect(f.lastRow().subagent.branch).toBe('harness/abc')
    f.broker.childEvent('child-1', completed)
    await settle()
    expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('running')
    save()
    await settle()
    expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('completed')
    expect(f.broker.unreadResults('parent')!.text).toContain('On harness/abc (1 commit).')
  })

  it('stops at once and names the branch when git is done', async () => {
    const f = fixture()
    f.host.settleCheckout = async () => ({ branch: 'harness/abc', text: 'On harness/abc.' })
    await f.broker.start(caller, { provider: 'codex', task: 'Try it', checkout: 'own' })
    await settle()
    await expect(f.broker.stop(caller, { agent_id: 'a1' })).resolves.toMatchObject({
      status: 'stopped',
    })
    await settle()
    expect(f.lastRow().subagent).toMatchObject({ state: 'interrupted', branch: 'harness/abc' })
  })

  it('is saved in the end when one of its own never stops', async () => {
    const f = fixture()
    const saved = vi.fn()
    f.host.settleCheckout = async (threadId, after) => {
      await after
      saved(threadId)
      return { branch: 'harness/abc', text: 'On harness/abc.' }
    }
    const { stopChild } = f.host
    f.host.stopChild = (threadId) =>
      threadId === 'child-2' ? new Promise(() => {}) : stopChild(threadId)
    await f.broker.start(caller, { provider: 'codex', task: 'Try it', checkout: 'own' })
    await settle()
    await f.broker.start({ threadId: 'child-1' }, { provider: 'codex', task: 'inner' })
    await settle()
    const later: (() => void)[] = []
    const timer = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      run: () => void,
      ms?: number,
    ) => {
      if (ms !== undefined && ms >= 30_000) later.push(run)
      return { unref: () => undefined }
    }) as never)
    await f.broker.stop(caller, { agent_id: 'a1' }).finally(() => timer.mockRestore())
    await settle()
    expect(saved).not.toHaveBeenCalled()
    for (const run of later) run()
    await settle()
    expect(saved).toHaveBeenCalledExactlyOnceWith('child-1')
  })

  it('is saved only once the sub-agents of its own have stopped', async () => {
    const f = fixture()
    const saved = vi.fn()
    const settling = vi.fn(async (threadId: string, after?: Promise<void>) => {
      await after
      saved(threadId)
      return { branch: 'harness/abc', text: 'On harness/abc.' }
    })
    f.host.settleCheckout = settling
    const { stopChild } = f.host
    let ended = () => {}
    f.host.stopChild = (threadId) =>
      threadId === 'child-2' ? new Promise((resolve) => (ended = resolve)) : stopChild(threadId)
    await f.broker.start(caller, { provider: 'codex', task: 'Try it', checkout: 'own' })
    await settle()
    await f.broker.start({ threadId: 'child-1' }, { provider: 'codex', task: 'inner' })
    await settle()
    await f.broker.stop(caller, { agent_id: 'a1' })
    await settle()
    // The host knows of it at once, so a message to the sub-agent waits for it.
    expect(settling).toHaveBeenCalledOnce()
    expect(saved).not.toHaveBeenCalled()
    ended()
    await settle()
    expect(saved).toHaveBeenCalledExactlyOnceWith('child-1')
  })
})

describe('sub-agents the app closed under', () => {
  it('go on in their chats, start if they never did, and wait for their own', async () => {
    const f = fixture()
    const add = (over: Partial<StoredSubagentRun>) =>
      f.store.subagents.add({
        itemId: `item-${over.shortId}`,
        parentThreadId: 'parent',
        shortId: 'a1',
        turnId: 'turn-1',
        provider: 'codex',
        task: 'Work',
        state: 'running',
        snapshot: { id: over.shortId ?? 'a1', state: 'running' },
        createdAt: 1,
        ...over,
      })
    add({ shortId: 'a1', threadId: 'left-1', options: { effort: 'high' } })
    add({ shortId: 'a2', task: 'Never started' })
    add({ shortId: 'a3', threadId: 'left-3' })
    add({ shortId: 'a4', parentThreadId: 'left-3', threadId: 'left-4' })
    f.broker.continueAfterRestart()
    await settle()
    expect(f.created.map((spec) => spec.task)).toEqual(['Never started'])
    expect(f.sent.map((one) => one.threadId).sort()).toEqual(['child-1', 'left-1', 'left-4'])
    expect(f.sent.find((one) => one.threadId === 'left-1')!.task).toContain(
      'closed while you worked',
    )
    expect(f.store.subagents.get('item-a1')).toMatchObject({
      restarts: 1,
      snapshot: { background: true },
    })
    // Nothing starts them twice.
    f.broker.continueAfterRestart()
    await settle()
    expect(f.sent).toHaveLength(3)
  })

  it('start their chat only once the last has ended, also when a Stop of one was faster', async () => {
    const f = fixture()
    const woken: string[] = []
    f.host.wakeParent = async (threadId) => {
      woken.push(threadId)
      return true
    }
    for (const shortId of ['a1', 'a2', 'a3']) {
      const state = shortId === 'a1' ? 'completed' : 'running'
      f.store.subagents.add({
        itemId: `item-${shortId}`,
        parentThreadId: 'parent',
        shortId,
        threadId: `left-${shortId.slice(1)}`,
        turnId: 'turn-1',
        provider: 'codex',
        task: 'Work',
        state,
        snapshot: { id: shortId, state },
        createdAt: 1,
        ...(state === 'completed' ? { result: 'First result', finishedAt: 5 } : {}),
      })
    }
    void f.broker.stopFor('left-2')
    await settle()
    expect(woken).toEqual([])
    f.broker.continueAfterRestart()
    await settle()
    expect(woken).toEqual([])
    expect(f.sent.map((one) => one.threadId)).toEqual(['left-3'])
    f.broker.childEvent('left-3', { type: 'turn.completed', turnId: 't', status: 'completed' })
    await settle()
    expect(woken).toEqual(['parent'])
  })

  it.each([
    ['their chat', 'parent', ['a1', 'a2', 'a3']],
    ['one of them', 'left-2', ['a2', 'a3']],
  ])('stay stopped when the Stop of %s was faster', async (_what, stop, gone) => {
    const f = fixture()
    const chats = { a1: 'parent', a2: 'parent', a3: 'left-2', a4: 'other' }
    for (const [shortId, parentThreadId] of Object.entries(chats))
      f.store.subagents.add({
        itemId: `item-${shortId}`,
        parentThreadId,
        shortId,
        threadId: `left-${shortId.slice(1)}`,
        turnId: 'turn-1',
        provider: 'codex',
        task: 'Work',
        state: 'running',
        snapshot: { id: shortId, state: 'running' },
        createdAt: 1,
      })
    // Sent again as soon as the server is back, before its start work is done.
    void f.broker.stopFor(stop)
    const states = () =>
      Object.keys(chats).filter(
        (shortId) => f.store.subagents.get(`item-${shortId}`)!.state === 'stopped',
      )
    expect(states()).toEqual(gone)
    f.broker.continueAfterRestart()
    await settle()
    expect(states()).toEqual(gone)
    expect(f.sent.map((one) => one.threadId).sort()).toEqual(
      ['a1', 'a2', 'a3', 'a4']
        .filter((shortId) => !gone.includes(shortId))
        .map((shortId) => `left-${shortId.slice(1)}`),
    )
  })
})
