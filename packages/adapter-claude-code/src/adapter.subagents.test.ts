import { readFileSync } from 'node:fs'
import type {
  CanUseTool,
  McpServerStatus,
  SDKControlInitializeResponse,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { DomainEvent, Item, Subagent } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reduce, emptyThread } from '../../../apps/ui/src/engine/lib/thread-store.js'
import { ClaudeCodeAdapter, CLAUDE_CAPABILITIES } from './adapter.js'
import type { ClaudeQueryFactory, ClaudeQueryRuntime } from './sdk-runtime.js'
import { ClaudeSubagents } from './subagents.js'

/**
 * Captured from claude 2.1.296 through the Agent SDK: one turn that starts a foreground
 * Explore agent and a run_in_background general-purpose agent, then the run Claude starts
 * by itself when the background agent reports. The init message is trimmed to what the
 * adapter reads and local paths are replaced.
 */
const captured = readFileSync(
  new URL('./fixtures/subagent-claude-2.1.296.jsonl', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter(Boolean)
  .flatMap((line) => {
    const entry = JSON.parse(line) as { message?: SDKMessage }
    return entry.message ? [entry.message] : []
  })

const FOREGROUND = 'toolu_01H2ohrcMYG9HG3ePSQ7yz9z'
const BACKGROUND = 'toolu_013q1DPbqKe2X5zc1rEpXizW'
/** Tool calls the two agents made in their own conversations. */
const SIDECHAIN_CALLS = ['toolu_016SoK5QTZgY9xupf25maqS3', 'toolu_01KHyNxiQJBDghdLnMMv6spf']

class FakeQuery implements ClaudeQueryRuntime {
  readonly #messages: SDKMessage[] = []
  readonly #waiters: Array<(value: IteratorResult<SDKMessage>) => void> = []
  #closed = false

  emitMessage(message: SDKMessage): void {
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: message, done: false })
    else this.#messages.push(message)
  }

  close(): void {
    this.#closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }

  async interrupt() {
    return undefined
  }

  async setModel(): Promise<void> {}

  async setPermissionMode(): Promise<void> {}

  async supportedModels() {
    return []
  }

  async mcpServerStatus(): Promise<McpServerStatus[]> {
    return []
  }

  async setMcpServers() {
    return { added: [], removed: [], errors: {} }
  }

  async initializationResult(): Promise<SDKControlInitializeResponse> {
    return {
      commands: [],
      agents: [],
      output_style: 'default',
      available_output_styles: [],
      models: [],
      account: {},
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        const message = this.#messages.shift()
        if (message) return Promise.resolve({ value: message, done: false })
        if (this.#closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
    }
  }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const adapters: ClaudeCodeAdapter[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
})

async function session() {
  let query: FakeQuery | undefined
  let canUseTool: CanUseTool | undefined
  let prompts: AsyncIterator<SDKUserMessage> | undefined
  const createQuery: ClaudeQueryFactory = (input) => {
    canUseTool = input.options.canUseTool
    prompts = input.prompt[Symbol.asyncIterator]()
    return (query = new FakeQuery())
  }
  const adapter = new ClaudeCodeAdapter({ createQuery })
  adapters.push(adapter)
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  const thread = await adapter.startThread('C:\\project')
  const turnId = await adapter.sendTurn(thread.id, 'Start two agents')
  const replay = async (messages: SDKMessage[]) => {
    for (const message of messages) query!.emitMessage(message)
    await tick()
  }
  /** One message a second, with fake timers, so every throttled update goes out. */
  const replaySlowly = async (messages: SDKMessage[]) => {
    for (const message of messages) {
      query!.emitMessage(message)
      await tick()
      vi.advanceTimersByTime(1_000)
    }
  }
  return {
    adapter,
    events,
    threadId: thread.id,
    turnId,
    replay,
    replaySlowly,
    query: () => query!,
    canUseTool: () => canUseTool!,
    nextPrompt: async () => (await prompts!.next()).value as SDKUserMessage,
  }
}

/** Every item event for one tool call, in order. */
function itemsFor(events: DomainEvent[], toolUseId: string): Item[] {
  return events.flatMap((event) =>
    (event.type === 'item.started' || event.type === 'item.completed') &&
    event.item.id === `${toolUseId}-call`
      ? [event.item]
      : [],
  )
}

const index = (predicate: (message: SDKMessage & Record<string, unknown>) => boolean) =>
  captured.findIndex((message) => predicate(message as SDKMessage & Record<string, unknown>))

describe('Claude subagents', () => {
  it('declares progress reporting', () => {
    expect(CLAUDE_CAPABILITIES.subagents).toBe('progress')
    expect(CLAUDE_CAPABILITIES.subagentTranscript).toBe(true)
  })

  it('ends one agent alone by its task, and leaves one that has ended as it is', async () => {
    const { adapter, replay, query } = await session()
    const stopped: string[] = []
    Object.assign(query(), { stopTask: async (id: string) => void stopped.push(id) })
    const started = index((m) => m.subtype === 'task_started' && m['tool_use_id'] === FOREGROUND)
    await replay(captured.slice(0, started + 1))
    await adapter.stopSubagent(FOREGROUND)
    expect(stopped).toEqual(['a07e72187d97f2b90'])
    await replay(captured.slice(started + 1))
    await adapter.stopSubagent(FOREGROUND)
    expect(stopped).toHaveLength(1)
  })

  // Not captured: the shapes follow the SDK's types (task_type 'local_workflow').
  describe('a workflow', () => {
    const WORKFLOW = 'toolu_workflow'
    const launched = [
      {
        type: 'assistant',
        message: {
          id: 'msg_w',
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: WORKFLOW,
              name: 'Workflow',
              input: {
                script:
                  "export const meta = {\n  name: 'check-pages',\n  description: 'Check every page',\n}\n",
              },
            },
          ],
        },
        parent_tool_use_id: null,
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: WORKFLOW, content: 'Launched.' }],
        },
        parent_tool_use_id: null,
      },
    ] as unknown as SDKMessage[]
    const task = (subtype: string, more: object) =>
      ({ type: 'system', subtype, task_id: 'w1', ...more }) as unknown as SDKMessage

    it('counts as work only once Claude says that it runs, and is none of its children', () => {
      const sent: DomainEvent[] = []
      const runs = new ClaudeSubagents((event) => sent.push(event))
      runs.spawn(WORKFLOW, 'Workflow', { name: 'check-pages' })
      // Nothing would ever end one that never ran: it must not hold back a change of effort.
      expect(runs.hasRunning()).toBe(false)
      runs.onTaskMessage(task('task_started', { tool_use_id: WORKFLOW }))
      expect(runs.hasRunning()).toBe(true)
      runs.onChildMessage({
        type: 'assistant',
        parent_tool_use_id: WORKFLOW,
        agent_id: 'child-7',
        message: { model: 'claude-haiku-4-5' },
      })
      const item = { id: `${WORKFLOW}-call`, type: 'tool_call', status: 'completed' } as Item
      const shown = runs.withSnapshot(item).subagent
      expect(shown).toMatchObject({ name: 'Workflow', state: 'running' })
      expect(shown?.transcriptId).not.toBe('child-7')
      expect(shown).not.toHaveProperty('model')
    })

    it('stays a plain call when the session ends before it ever ran', () => {
      const sent: DomainEvent[] = []
      const runs = new ClaudeSubagents((event) => sent.push(event))
      runs.spawn(WORKFLOW, 'Workflow', { name: 'check-pages' })
      const item = { id: `${WORKFLOW}-call`, type: 'tool_call', status: 'completed' } as Item
      expect(runs.withSnapshot(item)).not.toHaveProperty('subagent')
      runs.endSession()
      expect(sent).toEqual([])
    })

    it('stays a plain call until Claude says that it runs, then tells its progress and end', async () => {
      const { events, replay } = await session()
      await replay(launched)
      expect(itemsFor(events, WORKFLOW).at(-1)).not.toHaveProperty('subagent')
      await replay([
        task('task_started', { tool_use_id: WORKFLOW, task_type: 'local_workflow' }),
        task('task_notification', {
          status: 'completed',
          summary: 'All pages are fine',
          usage: { total_tokens: 9000, tool_uses: 31, duration_ms: 60_000 },
        }),
      ])
      const sent = itemsFor(events, WORKFLOW).flatMap((item) => item.subagent ?? [])
      expect(sent[0]).toMatchObject({
        name: 'Workflow',
        description: 'Check every page',
        state: 'running',
        background: true,
      })
      expect(sent.at(-1)).toMatchObject({
        state: 'completed',
        toolUses: 31,
        summary: 'All pages are fine',
      })
    })
  })

  it('reports both captured agents with identity, progress and result', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { events, replaySlowly } = await session()
    await replaySlowly(captured)

    const foreground = itemsFor(events, FOREGROUND)
    const background = itemsFor(events, BACKGROUND)
    // The store replaces an item whole, so every send of the call carries its agent.
    expect(foreground.every((item) => item.subagent?.id === FOREGROUND)).toBe(true)
    expect(background.every((item) => item.subagent?.id === BACKGROUND)).toBe(true)
    expect(foreground.at(-1)).toMatchObject({
      type: 'tool_call',
      status: 'completed',
      subagent: {
        id: FOREGROUND,
        transcriptId: 'a07e72187d97f2b90',
        name: 'Explore',
        model: 'claude-sonnet-5-5',
        description: 'Count files',
        state: 'completed',
        toolUses: 1,
        tokens: 22_432,
        durationMs: 3_618,
        lastTool: 'Glob',
        summary: '3',
      } satisfies Subagent,
    })
    expect(foreground.at(-1)!.subagent).not.toHaveProperty('background')
    expect(background.at(-1)).toMatchObject({
      status: 'completed',
      subagent: {
        id: BACKGROUND,
        transcriptId: 'ad5eb828797c51a09',
        name: 'general-purpose',
        model: 'claude-sonnet-5-5',
        description: 'Read notes',
        state: 'completed',
        background: true,
        toolUses: 1,
        tokens: 34_733,
        durationMs: 4_466,
        lastTool: 'Read',
        summary: 'Tiny scratch project for a subagent capture.',
      } satisfies Subagent,
    })
    // The background call returns at once; its agent keeps running after that.
    expect(background).toContainEqual(
      expect.objectContaining({
        status: 'completed',
        subagent: expect.objectContaining({ state: 'running', lastTool: 'Read' }),
      }),
    )
    // A progress step names what the agent is doing until its report arrives.
    expect(foreground).toContainEqual(
      expect.objectContaining({
        subagent: expect.objectContaining({ state: 'running', summary: 'Finding *' }),
      }),
    )

    const ids = events.flatMap((event) =>
      event.type === 'item.started' || event.type === 'item.completed' ? [event.item.id] : [],
    )
    for (const call of SIDECHAIN_CALLS) expect(ids.some((id) => id.startsWith(call))).toBe(false)
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(2)

    const state = events.reduce(reduce, emptyThread)
    expect(state.items.find((item) => item.id === `${FOREGROUND}-call`)?.subagent).toMatchObject({
      state: 'completed',
      summary: '3',
    })
    expect(state.items.find((item) => item.id === `${BACKGROUND}-call`)?.subagent).toMatchObject({
      state: 'completed',
      background: true,
    })
  })

  it('remembers the sidechain identity from child snapshots without task_started', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { events, replaySlowly } = await session()
    await replaySlowly(
      captured.filter(
        (message) => !(message.type === 'system' && message.subtype === 'task_started'),
      ),
    )
    expect(itemsFor(events, FOREGROUND).at(-1)?.subagent).toMatchObject({
      transcriptId: 'a07e72187d97f2b90',
    })
    expect(itemsFor(events, BACKGROUND).at(-1)?.subagent).toMatchObject({
      transcriptId: 'ad5eb828797c51a09',
    })
  })

  it('sends a task message only when it changes what the row shows', async () => {
    const { events, replay } = await session()
    await replay(captured)
    // Replayed at once, progress folds into the final report: the call's own sends plus that.
    expect(itemsFor(events, FOREGROUND).map((item) => [item.status, item.subagent?.state])).toEqual(
      [
        ['started', 'running'],
        ['started', 'running'],
        ['started', 'completed'],
        ['completed', 'completed'],
      ],
    )
    expect(itemsFor(events, BACKGROUND).map((item) => [item.status, item.subagent?.state])).toEqual(
      [
        ['started', 'running'],
        ['started', 'running'],
        ['completed', 'running'],
        ['completed', 'completed'],
      ],
    )
  })

  it('ends a foreground agent with the turn it was stopped in', async () => {
    const { adapter, events, replay, turnId } = await session()
    await replay(
      captured.slice(
        0,
        index((message) => message.subtype === 'task_updated'),
      ),
    )
    await adapter.interrupt()
    const result = captured[index((message) => message.type === 'result')]!
    await replay([
      {
        ...result,
        is_error: true,
        subtype: 'error_during_execution',
        errors: ['aborted'],
      } as SDKMessage,
    ])

    expect(events).toContainEqual({ type: 'turn.completed', turnId, status: 'interrupted' })
    expect(itemsFor(events, FOREGROUND).at(-1)).toMatchObject({
      status: 'failed',
      subagent: { state: 'interrupted', toolUses: 1, lastTool: 'Glob' },
    })
    // A background agent outlives the turn that started it.
    expect(itemsFor(events, BACKGROUND).at(-1)).toMatchObject({
      subagent: { state: 'running', background: true },
    })
  })

  it('leaves agents that already reported alone when the session closes', async () => {
    const { adapter, events, replay } = await session()
    await replay(captured.slice(0, index((message) => message.type === 'result') + 1))
    const before = events.length
    await adapter.dispose()
    expect(itemsFor(events.slice(before), FOREGROUND)).toEqual([])
    expect(itemsFor(events.slice(before), BACKGROUND)).toEqual([])
  })

  it('closes a background agent still running as interrupted', async () => {
    const { adapter, events, replay } = await session()
    const report = index(
      (message) => message.subtype === 'task_updated' && message.task_id === 'ad5eb828797c51a09',
    )
    await replay(captured.slice(0, report))
    expect(itemsFor(events, BACKGROUND).at(-1)).toMatchObject({
      status: 'completed',
      subagent: { state: 'running' },
    })
    await adapter.dispose()
    expect(itemsFor(events, BACKGROUND).at(-1)).toMatchObject({
      status: 'completed',
      subagent: { state: 'interrupted', background: true },
    })
  })

  it('interrupts an unreported background agent when its session ends after the turn', async () => {
    const { events, replay, query, turnId } = await session()
    const report = index(
      (message) => message.subtype === 'task_updated' && message.task_id === 'ad5eb828797c51a09',
    )
    await replay([
      ...captured.slice(0, report),
      captured[index((message) => message.type === 'result')]!,
    ])
    expect(events).toContainEqual({ type: 'turn.completed', turnId, status: 'completed' })
    expect(itemsFor(events, BACKGROUND).at(-1)).toMatchObject({
      status: 'completed',
      subagent: { state: 'running', background: true },
    })

    query().close()
    await tick()

    expect(itemsFor(events, BACKGROUND).at(-1)).toMatchObject({
      status: 'completed',
      subagent: { state: 'interrupted', background: true },
    })
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)
  })

  it('flushes a throttled terminal snapshot when the session ends before its report', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { events, replay, query } = await session()
    const report = index(
      (message) => message.subtype === 'task_updated' && message.task_id === 'ad5eb828797c51a09',
    )
    await replay([
      ...captured.slice(0, report),
      captured[index((message) => message.type === 'result')]!,
      captured[report]!,
    ])
    expect(itemsFor(events, BACKGROUND).at(-1)?.subagent?.state).toBe('running')

    query().close()
    await tick()

    expect(itemsFor(events, BACKGROUND).at(-1)).toMatchObject({
      status: 'completed',
      subagent: { state: 'completed', background: true },
    })
  })

  it('sends progress at most once a second, then the latest numbers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { events, replay } = await session()
    const started = index((message) => message.subtype === 'task_started')
    await replay(captured.slice(0, started + 1))
    const sent = () => itemsFor(events, FOREGROUND).length
    const afterStart = sent()
    const progress = captured[index((message) => message.subtype === 'task_progress')]!
    const step = (toolUses: number) =>
      ({
        ...progress,
        usage: { total_tokens: 20_000 + toolUses, tool_uses: toolUses, duration_ms: 100 },
      }) as SDKMessage
    await replay([step(1), step(2), step(3)])
    expect(sent()).toBe(afterStart)

    vi.advanceTimersByTime(999)
    expect(sent()).toBe(afterStart)
    vi.advanceTimersByTime(1)
    expect(sent()).toBe(afterStart + 1)
    expect(itemsFor(events, FOREGROUND).at(-1)?.subagent).toMatchObject({ toolUses: 3 })
  })

  it('keeps the model of an agent whose request the API refused', async () => {
    const { events, replay } = await session()
    const child = (model: string) =>
      ({
        type: 'assistant',
        parent_tool_use_id: 'toolu_task',
        agent_id: 'child',
        uuid: crypto.randomUUID(),
        session_id: 'session',
        message: { id: model, role: 'assistant', type: 'message', model, content: [] },
      }) as unknown as SDKMessage
    await replay([
      {
        type: 'assistant',
        parent_tool_use_id: null,
        uuid: crypto.randomUUID(),
        session_id: 'session',
        message: {
          id: 'message-task',
          role: 'assistant',
          type: 'message',
          model: 'claude-sonnet-5-5',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_task',
              name: 'Agent',
              input: { subagent_type: 'Explore', description: 'Look around', prompt: 'Go' },
            },
          ],
        },
      } as unknown as SDKMessage,
      child('claude-haiku-5-5'),
      child('<synthetic>'),
      { type: 'system', subtype: 'task_started', task_id: 'child', tool_use_id: 'toolu_task' },
      {
        type: 'system',
        subtype: 'task_notification',
        task_id: 'child',
        tool_use_id: 'toolu_task',
        status: 'failed',
        summary: 'API Error',
      },
    ] as SDKMessage[])
    expect(itemsFor(events, 'toolu_task').at(-1)?.subagent).toMatchObject({
      state: 'failed',
      model: 'claude-haiku-5-5',
    })
  })

  it('fails an agent call that ended before Claude started it', async () => {
    const { events, replay } = await session()
    await replay([
      {
        type: 'assistant',
        parent_tool_use_id: null,
        uuid: crypto.randomUUID(),
        session_id: 'session',
        message: {
          id: 'message-task',
          role: 'assistant',
          type: 'message',
          model: 'claude-sonnet-5-5',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_task',
              name: 'Task',
              input: { subagent_type: 'Missing', description: 'Look around', prompt: 'Go' },
            },
          ],
        },
      } as unknown as SDKMessage,
      {
        type: 'user',
        parent_tool_use_id: null,
        uuid: crypto.randomUUID(),
        session_id: 'session',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_task',
              content: 'Agent type not found',
              is_error: true,
            },
          ],
        },
      } as unknown as SDKMessage,
    ])
    expect(itemsFor(events, 'toolu_task').at(-1)).toMatchObject({
      status: 'failed',
      subagent: { id: 'toolu_task', name: 'Missing', description: 'Look around', state: 'failed' },
    })
  })
})

describe('Claude background work', () => {
  const firstResult = () => index((message) => message.type === 'result')
  /** The run Claude starts by itself once the background agent has reported. */
  const ownRun = () => captured.slice(firstResult() + 1)
  /** The live task list as claude 2.1.296 sends it, here for a background shell. */
  const backgroundTasks = (
    ...tasks: Array<{ task_id?: unknown; description?: unknown; ambient?: boolean }>
  ) =>
    ({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: tasks.map((task) => ({ task_type: 'local_bash', ...task })),
      uuid: crypto.randomUUID(),
      session_id: 'session',
    }) as SDKMessage
  const startedTurns = (events: DomainEvent[]) =>
    events.flatMap((event) => (event.type === 'turn.started' ? [event.turn.id] : []))
  const items = (events: DomainEvent[]) =>
    events.flatMap((event) =>
      event.type === 'item.started' || event.type === 'item.completed' ? [event.item] : [],
    )

  it('follows the captured list of live background tasks', async () => {
    const { adapter, replay } = await session()
    const changes: boolean[] = []
    adapter.on('backgroundWorkChanged', () => changes.push(adapter.hasBackgroundWork()))
    const listed = index((message) => message.subtype === 'background_tasks_changed')
    await replay(captured.slice(0, listed + 1))
    expect(adapter.hasBackgroundWork()).toBe(true)
    await replay(captured.slice(listed + 1))
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('keeps work running past its turn and shows the run Claude starts when it ends', async () => {
    const { adapter, events, turnId, replay } = await session()
    // The turn starts a check in the background and ends, waiting for it.
    await replay([backgroundTasks({ task_id: 'check' }), captured[firstResult()]!])
    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId, status: 'completed' },
    ])
    expect(adapter.hasBackgroundWork()).toBe(true)

    // The check ends; Claude reports it in a run nobody sent.
    await replay([backgroundTasks(), ...ownRun()])
    expect(adapter.hasBackgroundWork()).toBe(false)
    const started = startedTurns(events)
    expect(started).toEqual([turnId, expect.any(String)])
    const own = started[1]!
    expect(items(events).filter((item) => item.turnId === own)).toContainEqual(
      expect.objectContaining({
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: expect.stringMatching(/^The background agent finished too\./),
      }),
    )
    // The prompt that woke Claude is a <task-notification>, never the user speaking.
    expect(items(events).filter((item) => item.role === 'user')).toEqual([])
    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId, status: 'completed' },
      { type: 'turn.completed', turnId: own, status: 'completed' },
    ])
  })

  describe('while a new prompt waits for a run Claude started by itself', () => {
    /** The first turn is over, its background agent reported, and the user sent a new prompt. */
    async function promptBehindOwnRun() {
      const run = await session()
      await run.replay(captured.slice(0, firstResult() + 1))
      const ownInit = ownRun().findIndex((message) => message.type === 'system')
      await run.replay(ownRun().slice(0, ownInit + 1))
      const prompt = await run.adapter.sendTurn(run.threadId, 'What is two plus two?')
      await run.nextPrompt()
      const uuid = (await run.nextPrompt()).uuid!
      const lifecycle = (state: string) =>
        ({
          type: 'command_lifecycle',
          command_uuid: uuid,
          state,
          uuid: crypto.randomUUID(),
          session_id: 'session',
        }) as unknown as SDKMessage
      const answer = (fields: object = { user_message_uuid: uuid }) => [
        {
          ...captured.find((message) => message.type === 'assistant')!,
          parent_tool_use_id: null,
          message: {
            id: 'answer',
            role: 'assistant',
            model: 'claude-sonnet-5-5',
            content: [{ type: 'text', text: 'Four.' }],
          },
          ...fields,
        } as unknown as SDKMessage,
        {
          ...captured[firstResult()]!,
          user_message_uuids: undefined,
          user_message_uuid: undefined,
          ...fields,
        } as SDKMessage,
      ]
      const completed = () => run.events.filter((event) => event.type === 'turn.completed').slice(1)
      return {
        ...run,
        prompt,
        uuid,
        lifecycle,
        answer,
        completed,
        own: ownRun().slice(ownInit + 1),
      }
    }
    const texts = (events: DomainEvent[], turnId: string) =>
      events.flatMap((event) =>
        event.type === 'item.completed' &&
        event.item.type === 'message' &&
        event.item.turnId === turnId
          ? [event.item.text]
          : [],
      )

    it("keeps the prompt's turn open until its own answer is there", async () => {
      const { adapter, events, prompt, threadId, replay, own, lifecycle, answer, completed } =
        await promptBehindOwnRun()
      await replay([lifecycle('queued'), ...own])
      expect(completed()).toEqual([])
      // The chat still works on the prompt, so nothing else may start or restart Claude.
      await expect(adapter.sendTurn(threadId, 'Next', [], { effort: 'high' })).rejects.toThrow(
        'running turn',
      )

      await replay([lifecycle('started'), ...answer(), lifecycle('completed')])
      expect(completed()).toEqual([{ type: 'turn.completed', turnId: prompt, status: 'completed' }])
      expect(texts(events, prompt)).toEqual([
        expect.stringMatching(/^The background agent finished too\./),
        'Four.',
      ])
      expect(startedTurns(events)).toHaveLength(2)
    })

    it('waits also when the prompt was not reported as queued, and for more than one run', async () => {
      const { prompt, replay, own, answer, completed } = await promptBehindOwnRun()
      const empty = { ...own.find((message) => message.type === 'result')!, num_turns: 0 }
      await replay([...own, empty as SDKMessage])
      expect(completed()).toEqual([])
      await replay(answer())
      expect(completed()).toEqual([{ type: 'turn.completed', turnId: prompt, status: 'completed' }])
    })

    it('ends the turn with the run that took the prompt in midway', async () => {
      const { prompt, uuid, replay, own, lifecycle, completed } = await promptBehindOwnRun()
      await replay([
        lifecycle('queued'),
        ...own.map((message) =>
          message.type === 'result' ? { ...message, user_message_uuids: [uuid] } : message,
        ),
        lifecycle('completed'),
      ])
      expect(completed()).toEqual([{ type: 'turn.completed', turnId: prompt, status: 'completed' }])
    })

    it("does not end the turn when Claude's own run fails", async () => {
      const { events, prompt, replay, own, lifecycle, answer, completed } =
        await promptBehindOwnRun()
      const failed = {
        ...own.find((message) => message.type === 'result')!,
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['The report failed.'],
      } as SDKMessage
      await replay([lifecycle('queued'), failed])
      expect(completed()).toEqual([])
      expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
      await replay([lifecycle('started'), ...answer()])
      expect(completed()).toEqual([{ type: 'turn.completed', turnId: prompt, status: 'completed' }])
    })

    it('stops the prompt too when the user stops the run before it', async () => {
      const { adapter, query, prompt, replay, own, lifecycle, answer, completed } =
        await promptBehindOwnRun()
      const interrupt = vi.spyOn(query(), 'interrupt')
      await replay([lifecycle('queued')])
      await adapter.interrupt()
      const result = own.find((message) => message.type === 'result')!
      await replay([{ ...result, is_error: true } as SDKMessage])
      expect(completed()).toEqual([])
      expect(interrupt).toHaveBeenCalledTimes(1)

      await replay([lifecycle('started')])
      expect(interrupt).toHaveBeenCalledTimes(2)
      await replay([{ ...answer()[1]!, is_error: true } as SDKMessage])
      expect(completed()).toEqual([
        { type: 'turn.completed', turnId: prompt, status: 'interrupted' },
      ])
    })

    it('ends the turn when Claude drops the prompt', async () => {
      const { prompt, replay, own, lifecycle, completed } = await promptBehindOwnRun()
      await replay([lifecycle('queued'), ...own, lifecycle('cancelled')])
      expect(completed()).toEqual([
        { type: 'turn.completed', turnId: prompt, status: 'interrupted' },
      ])
    })
  })

  it('does not count housekeeping tasks as background work', async () => {
    const { adapter, replay } = await session()
    await replay([backgroundTasks({ task_id: 'watch', ambient: true })])
    expect(adapter.hasBackgroundWork()).toBe(false)
    await replay([backgroundTasks({ task_id: 'watch', ambient: true }, { task_id: 'check' })])
    expect(adapter.hasBackgroundWork()).toBe(true)
  })

  it.each(['disconnect', 'dispose', 'effort change'] as const)(
    'reports only the latest non-ambient tasks lost on %s',
    async (end) => {
      const { adapter, query, threadId, replay } = await session()
      const lost = vi.fn()
      adapter.on('backgroundTasksLost', lost)
      await replay([
        backgroundTasks({ task_id: 'done' }),
        backgroundTasks(
          { task_id: 'read', description: 'Read notes' },
          { task_id: 'check', description: '  ' },
          { task_id: 'watcher', ambient: true },
        ),
        captured[firstResult()]!,
      ])
      expect(lost).not.toHaveBeenCalled()
      if (end === 'disconnect') query().close()
      else if (end === 'dispose') await adapter.dispose()
      else {
        const oldQuery = query()
        await expect(adapter.prepareTurn(threadId, { effort: 'high' })).rejects.toThrow(
          'Keep the current effort',
        )
        expect(query()).toBe(oldQuery)
        expect(lost).not.toHaveBeenCalled()
        expect(adapter.hasBackgroundWork()).toBe(true)
      }
      await tick()
      await adapter.dispose()
      expect(lost.mock.calls).toEqual([[['Read notes', 'check']]])
    },
  )

  it('uses the task ID for a malformed description and a fixed label for blank strings', async () => {
    const { adapter, events, replay } = await session()
    const lost = vi.fn()
    adapter.on('backgroundTasksLost', lost)
    await replay([
      backgroundTasks({}, { description: 42, task_id: 'check' }, { description: ' ', task_id: '' }),
      captured[firstResult()]!,
    ])
    expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
    expect(adapter.hasBackgroundWork()).toBe(true)
    await adapter.dispose()
    expect(lost.mock.calls).toEqual([[['check', 'a background task']]])
  })

  it('keeps an unnamed task alive and skips it when reporting losses', async () => {
    const { adapter, events, replay } = await session()
    const lost = vi.fn()
    adapter.on('backgroundTasksLost', lost)
    await replay([backgroundTasks({})])
    expect(adapter.hasBackgroundWork()).toBe(true)
    await replay([captured[firstResult()]!])
    expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
    await adapter.dispose()
    expect(lost).not.toHaveBeenCalled()
  })

  it('reports no loss when background tasks finished before the process ended', async () => {
    const { adapter, replay } = await session()
    const lost = vi.fn()
    adapter.on('backgroundTasksLost', lost)
    await replay([backgroundTasks({ task_id: 'check' }), backgroundTasks()])
    await adapter.dispose()
    expect(lost).not.toHaveBeenCalled()
  })

  it('ends background work with the process that ran it', async () => {
    const { adapter, query, replay } = await session()
    const changes: boolean[] = []
    adapter.on('backgroundWorkChanged', () => changes.push(adapter.hasBackgroundWork()))
    await replay([backgroundTasks({ task_id: 'check' })])
    query().close()
    await tick()
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('stops a run Claude started by itself', async () => {
    const { adapter, events, turnId, replay } = await session()
    await replay([
      backgroundTasks({ task_id: 'check' }),
      captured[firstResult()]!,
      backgroundTasks(),
    ])
    const run = ownRun()
    await replay(
      run.slice(
        0,
        run.findIndex((message) => message.type === 'assistant'),
      ),
    )
    const own = startedTurns(events).find((id) => id !== turnId)
    expect(own).toBeDefined()

    await adapter.interrupt()
    const result = run.find((message) => message.type === 'result')!
    await replay([
      {
        ...result,
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['[ede_diagnostic] request aborted'],
      } as SDKMessage,
    ])
    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId, status: 'completed' },
      { type: 'turn.completed', turnId: own, status: 'interrupted' },
    ])
    expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
  })
})

describe('Requests from a background agent', () => {
  /** The result that ends the turn which started the agents. */
  const endTurn = () => captured[index((message) => message.type === 'result')]!
  /** A permission ask as the SDK sends it; `agentID` marks one from a sub-agent. */
  const askToRun = (canUseTool: CanUseTool, toolUseID: string, agentID?: string) =>
    canUseTool(
      'Bash',
      { command: 'pnpm test' },
      {
        signal: new AbortController().signal,
        toolUseID,
        requestId: `request-${toolUseID}`,
        ...(agentID ? { agentID } : {}),
      },
    )
  const approvals = (events: DomainEvent[]) =>
    events.flatMap((event) => (event.type === 'approval.requested' ? [event.request] : []))
  const settled = (promise: Promise<unknown>) => {
    let done = false
    void promise.then(() => (done = true))
    return () => done
  }

  it('asks the user for a permission a background agent needs after the turn ended', async () => {
    const { adapter, events, replay, canUseTool } = await session()
    await replay([endTurn()])
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)

    const pending = askToRun(canUseTool(), 'background-bash', 'agent-1')
    const [request] = approvals(events)
    expect(request).toMatchObject({ kind: 'command', command: 'pnpm test' })
    // The chat shows the card although no turn runs.
    expect(events.reduce(reduce, emptyThread).approvals).toEqual([request])
    adapter.respondToApproval(request!.id, 'approve')
    await expect(pending).resolves.toMatchObject({
      behavior: 'allow',
      toolUseID: 'background-bash',
    })
  })

  it("keeps a background agent's open request when the turn that started it ends", async () => {
    const { adapter, events, replay, canUseTool } = await session()
    const pending = askToRun(canUseTool(), 'background-bash', 'agent-1')
    const isSettled = settled(pending)
    const [request] = approvals(events)
    await replay([endTurn()])
    await tick()

    expect(isSettled()).toBe(false)
    // The chat drops a turn's requests when it ends, so the open one is shown again after:
    // closed and asked again under the same id, which every client folds into one card.
    const ended = events.findIndex((event) => event.type === 'turn.completed')
    expect(events.slice(ended + 1)).toEqual([
      { type: 'approval.resolved', id: request!.id },
      { type: 'approval.requested', request },
    ])
    expect(events.reduce(reduce, emptyThread).approvals).toEqual([request])
    adapter.respondToApproval(request!.id, 'deny')
    await expect(pending).resolves.toMatchObject({
      behavior: 'deny',
      message: 'User declined tool execution.',
    })
  })

  it("still answers the main agent's open request when its turn ends", async () => {
    const { events, replay, canUseTool } = await session()
    const pending = askToRun(canUseTool(), 'main-bash')
    const [request] = approvals(events)
    await replay([endTurn()])

    await expect(pending).resolves.toMatchObject({
      behavior: 'deny',
      message: 'Claude turn ended before the request was answered.',
    })
    expect(events.filter((event) => event.type === 'approval.resolved')).toEqual([
      { type: 'approval.resolved', id: request!.id },
    ])
    expect(events.reduce(reduce, emptyThread).approvals).toEqual([])
  })

  it('asks the question a background agent has after the turn ended', async () => {
    const { adapter, events, turnId, replay, canUseTool } = await session()
    await replay([endTurn()])

    const pending = canUseTool()(
      'AskUserQuestion',
      {
        questions: [
          {
            header: 'Suite',
            question: 'Which suite?',
            options: [{ label: 'unit', description: 'Unit tests only' }],
          },
        ],
      },
      {
        signal: new AbortController().signal,
        toolUseID: 'background-ask',
        requestId: 'request-background-ask',
        agentID: 'agent-1',
      },
    )
    const request = events.find((event) => event.type === 'user_input.requested')
    if (request?.type !== 'user_input.requested') throw new Error('question missing')
    // A question belongs to a turn: the one that started the agent.
    expect(request.request.turnId).toBe(turnId)
    expect(events.reduce(reduce, emptyThread).userInputs).toEqual([request.request])
    adapter.respondToUserInput(request.request.id, { 'Which suite?': ['unit'] })
    await expect(pending).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which suite?': 'unit' } },
    })
  })

  /** A question as the SDK sends it from the sub-agent `agent-1`. */
  const askQuestion = (canUseTool: CanUseTool) =>
    canUseTool(
      'AskUserQuestion',
      { questions: [{ header: 'Suite', question: 'Which suite?' }] },
      {
        signal: new AbortController().signal,
        toolUseID: 'background-ask',
        requestId: 'request-background-ask',
        agentID: 'agent-1',
      },
    )
  const questions = (events: DomainEvent[]) =>
    events.flatMap((event) => (event.type === 'user_input.requested' ? [event.request] : []))

  it("shows a background agent's open question again after the turn failed", async () => {
    const { adapter, events, replay, canUseTool } = await session()
    const pending = askQuestion(canUseTool())
    const isSettled = settled(pending)
    const [request] = questions(events)
    // The turn fails, and every client drops the chat's open requests with its error.
    await replay([
      {
        ...endTurn(),
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['API error'],
      } as SDKMessage,
    ])
    await tick()

    expect(isSettled()).toBe(false)
    const ended = events.findIndex((event) => event.type === 'turn.completed')
    expect(events.slice(ended + 1)).toEqual([
      { type: 'user_input.resolved', id: request!.id },
      { type: 'user_input.requested', request },
    ])
    expect(events.reduce(reduce, emptyThread).userInputs).toEqual([request])
    adapter.respondToUserInput(request!.id, { 'Which suite?': ['unit'] })
    await expect(pending).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which suite?': 'unit' } },
    })
  })

  it("leaves a background agent's open question alone when the turn completes", async () => {
    const { events, replay, canUseTool } = await session()
    void askQuestion(canUseTool())
    const [request] = questions(events)
    await replay([endTurn()])
    // Clients keep questions through a completed turn. Asking again would rebuild the card
    // and lose what the user already picked or typed in it.
    expect(events.filter((event) => event.type === 'user_input.resolved')).toEqual([])
    expect(questions(events)).toEqual([request])
    expect(events.reduce(reduce, emptyThread).userInputs).toEqual([request])
  })

  it("preserves a background agent's open request when changing effort would restart it", async () => {
    const { adapter, events, threadId, replay, canUseTool } = await session()
    await replay([endTurn()])
    const pending = askToRun(canUseTool(), 'background-bash', 'agent-1')
    const [request] = approvals(events)
    await expect(adapter.sendTurn(threadId, 'Go on', [], { effort: 'high' })).rejects.toThrow(
      'Keep the current effort',
    )
    expect(events.some((e) => e.type === 'approval.resolved' && e.id === request!.id)).toBe(false)
    adapter.respondToApproval(request!.id, 'deny')
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' })
    await adapter.sendTurn(threadId, 'Go on', [], { effort: 'high' })
    const resolved = events.findIndex(
      (event) => event.type === 'approval.resolved' && event.id === request!.id,
    )
    const started = events.findLastIndex((event) => event.type === 'turn.started')
    expect(resolved).toBeGreaterThan(-1)
    expect(resolved).toBeLessThan(started)
  })

  it("answers a background agent's open request when its process ends", async () => {
    const { events, query, replay, canUseTool } = await session()
    await replay([endTurn()])
    const pending = askToRun(canUseTool(), 'background-bash', 'agent-1')
    const [request] = approvals(events)
    query().close()
    await tick()

    await expect(pending).resolves.toMatchObject({
      behavior: 'deny',
      message: 'Claude session disconnected.',
    })
    expect(events.at(-1)).toEqual({ type: 'approval.resolved', id: request!.id })
  })
})
