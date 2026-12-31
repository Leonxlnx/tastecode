import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DomainEvent } from '@harness/contracts'
import type {
  JsonRpcRequestOptions,
  JsonRpcValue,
  ParsedJsonRpcRequestOptions,
  ServerRequestHandler,
} from '@harness/proc'
import { JsonRpcError } from '@harness/proc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpAdapter, type AcpLaunchOptions, type AcpRpc } from './adapter.js'
import { GROK_SIGN_IN_AGAIN } from './errors.js'
import { PLAN_HANDED_OVER } from './xai.js'

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      const next = rpcQueue.shift() ?? activeFakeRpc
      if (!next) throw new Error('fake ACP RPC was not installed')
      activeFakeRpc = next
      return next
    }
  },
}))

const ALLOW_REJECT_OPTIONS = [
  { optionId: 'allow-once', kind: 'allow_once', name: 'Yes' },
  { optionId: 'reject-once', kind: 'reject_once', name: 'No' },
]

const rpcError = (data?: JsonRpcValue, code = -32603, message = 'Internal error') =>
  new JsonRpcError(code, message, data)

class FakeGrokAcpRpc implements AcpRpc {
  #onNotification: (method: string, params: JsonRpcValue | undefined) => void = () => {}
  #onServerRequest: ServerRequestHandler = (_m, _p, respond) => respond(null)
  #resolvePrompt: ((result: JsonRpcValue) => void) | undefined
  #rejectPrompt: ((error: Error) => void) | undefined
  sessionId = 'sess-parent'
  newSessionError: Error | undefined
  loadSessionError: Error | undefined
  onLoad: (() => void) | undefined
  requests: Array<{ method: string; params: unknown }> = []
  notificationsSent: Array<{ method: string; params: unknown }> = []

  onStderr(): void {}
  dispose(): void {}
  onNotification(handler: (method: string, params: JsonRpcValue | undefined) => void): void {
    this.#onNotification = handler
  }
  onServerRequest(handler: ServerRequestHandler): void {
    this.#onServerRequest = handler
  }
  notify(method: string, params?: unknown): void {
    this.notificationsSent.push({ method, params })
  }
  emitNotification(method: string, params: JsonRpcValue): void {
    this.#onNotification(method, params)
  }

  update(
    update: Record<string, JsonRpcValue>,
    meta?: Record<string, JsonRpcValue>,
    sessionId = this.sessionId,
  ): void {
    this.emitNotification('session/update', {
      sessionId,
      update,
      ...(meta ? { _meta: meta } : {}),
    })
  }

  text(text: string, meta?: Record<string, JsonRpcValue>, sessionId = this.sessionId): void {
    this.update(
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      meta,
      sessionId,
    )
  }

  xai(
    update: Record<string, JsonRpcValue>,
    method = '_x.ai/session_notification',
    sessionId = this.sessionId,
  ): void {
    this.emitNotification(method, { sessionId, update })
  }

  taskBg(task_id: string, command: string, description: string): void {
    this.xai(
      { sessionUpdate: 'task_backgrounded', task_id, command, description },
      '_x.ai/task_backgrounded',
    )
  }

  taskDone(task_id: string, command: string, description: string, will_wake = true): void {
    this.xai(
      {
        sessionUpdate: 'task_completed',
        task_snapshot: { task_id, command, description },
        will_wake,
      },
      '_x.ai/task_completed',
    )
  }

  turnDone(prompt_id: string, stop_reason = 'end_turn'): void {
    this.xai({ sessionUpdate: 'turn_completed', prompt_id, stop_reason })
  }

  sendServerRequest(method: string, params: JsonRpcValue): Promise<JsonRpcValue> {
    return new Promise((resolve, reject) => {
      try {
        this.#onServerRequest(method, params, resolve)
      } catch (error) {
        reject(error)
      }
    })
  }

  exitPlan(toolCallId: string, planContent: string | null = null): Promise<JsonRpcValue> {
    return this.sendServerRequest('_x.ai/exit_plan_mode', {
      sessionId: this.sessionId,
      toolCallId,
      planContent,
    })
  }

  requestPerm(toolCall: Record<string, JsonRpcValue>): Promise<JsonRpcValue> {
    return this.sendServerRequest('session/request_permission', {
      sessionId: this.sessionId,
      toolCall,
      options: ALLOW_REJECT_OPTIONS,
    })
  }

  askQuestions(
    toolCallId: string,
    questions: JsonRpcValue[],
    mode?: string,
  ): Promise<JsonRpcValue> {
    return this.sendServerRequest('_x.ai/ask_user_question', {
      sessionId: this.sessionId,
      toolCallId,
      questions,
      ...(mode ? { mode } : {}),
    })
  }

  request(
    method: string,
    params?: unknown,
    options?: JsonRpcRequestOptions,
  ): Promise<JsonRpcValue | undefined>
  request<Result>(
    method: string,
    params: unknown,
    options: ParsedJsonRpcRequestOptions<Result>,
  ): Promise<Result>
  request<Result>(
    method: string,
    params: unknown = {},
    options: JsonRpcRequestOptions | ParsedJsonRpcRequestOptions<Result> = {},
  ): Promise<JsonRpcValue | undefined | Result> {
    const parse = (value: JsonRpcValue) =>
      'result' in options ? options.result.parse(value) : value
    this.requests.push({ method, params })
    switch (method) {
      case 'initialize':
        return Promise.resolve(
          parse({
            protocolVersion: 1,
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true },
              _meta: { 'x.ai/fs_notify': true },
            },
          }),
        )
      case 'session/new':
        return this.newSessionError
          ? Promise.reject(this.newSessionError)
          : Promise.resolve(parse({ sessionId: this.sessionId }))
      case 'session/load':
        this.onLoad?.()
        return this.loadSessionError
          ? Promise.reject(this.loadSessionError)
          : Promise.resolve(parse({}))
      case 'session/prompt':
        return new Promise<JsonRpcValue>((resolve, reject) => {
          this.#resolvePrompt = resolve
          this.#rejectPrompt = reject
        }).then(parse)
      default:
        return Promise.resolve(parse({}))
    }
  }

  endPrompt(stopReason: 'end_turn' | 'cancelled' | 'refusal' = 'end_turn'): void {
    this.#resolvePrompt?.({ stopReason })
    this.#resolvePrompt = this.#rejectPrompt = undefined
  }

  failPrompt(error: Error): void {
    this.#rejectPrompt?.(error)
    this.#resolvePrompt = this.#rejectPrompt = undefined
  }
}

let activeFakeRpc: FakeGrokAcpRpc | undefined
const rpcQueue: FakeGrokAcpRpc[] = []
const tempDirs: string[] = []
const adapters: AcpAdapter[] = []

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose()
  activeFakeRpc = undefined
  rpcQueue.length = 0
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'acp-grok-test-'))
  tempDirs.push(dir)
  return dir
}

const GROK_LAUNCH: AcpLaunchOptions = {
  name: 'Grok',
  command: 'grok',
  provider: 'grok',
  plan: 'instructed',
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function createGrok(overrides: Partial<AcpLaunchOptions> = {}) {
  const fake = new FakeGrokAcpRpc()
  activeFakeRpc = fake
  const adapter = new AcpAdapter('grok', { ...GROK_LAUNCH, ...overrides })
  adapters.push(adapter)
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  return { adapter, fake, events }
}

async function startGrok(
  approval: 'ask' | 'auto' | 'full' = 'ask',
  overrides: Partial<AcpLaunchOptions> = {},
) {
  const ctx = createGrok(overrides)
  const workspace = tempWorkspace()
  const thread = await ctx.adapter.startThread(workspace, { approval })
  return { ...ctx, thread, workspace }
}

async function resumeGrok(
  sessionId: string,
  configure: (rpc: FakeGrokAcpRpc) => void,
  workspace = tempWorkspace(),
  approval: 'ask' | 'auto' | 'full' = 'full',
) {
  const ctx = createGrok()
  configure(ctx.fake)
  const thread = await ctx.adapter.resumeThread(`acp-grok-${sessionId}`, workspace, { approval })
  return { ...ctx, thread }
}

function lastSubagent(events: readonly DomainEvent[], itemId: string) {
  const last = events
    .filter(
      (e) => (e.type === 'item.started' || e.type === 'item.completed') && e.item.id === itemId,
    )
    .at(-1)
  return last && 'item' in last ? last.item.subagent : undefined
}

// The names of these notifications are in the installed grok; none was captured in a run.
describe('Grok compacts the conversation', () => {
  const shown = (events: readonly DomainEvent[]) => [
    ...new Map(
      events.flatMap((event) =>
        event.type === 'item.started' || event.type === 'item.completed'
          ? [[event.item.id, `${event.item.status}: ${event.item.text}`] as const]
          : [],
      ),
    ).values(),
  ]

  it('has one line for each time, between what it wrote', async () => {
    const { adapter, fake, events, thread } = await startGrok()
    await adapter.sendTurn(thread.id, 'Go on')
    fake.text('On it.')
    fake.xai({ sessionUpdate: 'auto_compact_started', percentage: 86 })
    expect(shown(events)).toEqual(['completed: On it.', 'started: Compacting the conversation'])
    fake.xai({ sessionUpdate: 'auto_compact_completed', tokens_before: 9, tokens_after: 1 })
    fake.text('More.')
    fake.xai({ sessionUpdate: 'auto_compact_started' })
    fake.xai({ sessionUpdate: 'auto_compact_failed', error: { message: 'Too long' } })
    // A helper that compacts its own conversation says so of that one.
    fake.xai({ sessionUpdate: 'auto_compact_started' }, undefined, 'child-1')
    fake.xai({ sessionUpdate: 'auto_compact_completed' }, undefined, 'child-1')
    fake.text('Done.')
    fake.endPrompt()
    await tick()
    expect(shown(events)).toEqual([
      'completed: On it.',
      'completed: Compacted the conversation',
      'completed: More.',
      'completed: The conversation could not be compacted: Too long',
      'completed: Done.',
    ])
  })

  it('no longer waits once Grok goes on, and does not say that it worked', async () => {
    const { adapter, fake, events, thread } = await startGrok()
    await adapter.sendTurn(thread.id, 'Go on')
    const call = { toolCallId: 'call-1', title: 'read', kind: 'read' }
    fake.update({ sessionUpdate: 'tool_call', ...call })
    fake.xai({ sessionUpdate: 'auto_compact_started' })
    // A call from before that says more is no step after it.
    fake.update({ sessionUpdate: 'tool_call_update', ...call, status: 'completed' })
    expect(shown(events).at(-1)).toBe('started: Compacting the conversation')
    fake.text('On with it.')
    const waited = 'failed: Compacting the conversation'
    expect(shown(events).slice(1)).toEqual([waited, 'started: On with it.'])
    // Grok says it later after all: of the same line.
    fake.xai({ sessionUpdate: 'auto_compact_completed' })
    expect(shown(events)[1]).toBe('completed: Compacted the conversation')
    fake.xai({ sessionUpdate: 'auto_compact_started' })
    fake.update({ sessionUpdate: 'tool_call', ...call, toolCallId: 'call-2' })
    expect(shown(events).slice(-2)).toEqual([waited, 'started: read'])
    fake.endPrompt()
    await tick()
  })

  it('leaves no line of one that was stopped, or that the turn ended in', async () => {
    const { adapter, fake, events, thread } = await startGrok()
    await adapter.sendTurn(thread.id, 'Go on')
    fake.xai({ sessionUpdate: 'auto_compact_started' })
    fake.xai({ sessionUpdate: 'auto_compact_cancelled', reason: 'user_cancelled' })
    fake.xai({ sessionUpdate: 'auto_compact_started' })
    fake.endPrompt('cancelled')
    await tick()
    expect(shown(events)).toEqual([
      'failed: Compacting the conversation',
      'failed: Compacting the conversation',
    ])
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'interrupted' })
  })
})

describe('S104: Grok _x.ai/exit_plan_mode and stuck plan mode recovery', () => {
  it('surfaces _x.ai/exit_plan_mode as an approval in ask/auto mode and answers in Grok shape', async () => {
    const { adapter, fake, events, thread } = await startGrok('ask')
    await adapter.sendTurn(thread.id, 'Plan and build it')
    fake.update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })

    const exitResponse = fake.exitPlan('call_63_0', '# Plan\n1. Edit file')
    await tick()

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'item.completed',
        item: expect.objectContaining({ type: 'plan', text: '# Plan\n1. Edit file' }),
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'approval.requested',
        request: expect.objectContaining({
          id: 'call_63_0',
          kind: 'permissions',
          path: 'Exit plan mode',
          reason: '# Plan\n1. Edit file',
        }),
      }),
    )

    adapter.respondToApproval('call_63_0', 'approve')
    await expect(exitResponse).resolves.toEqual({ outcome: 'approved', feedback: null })
    expect(events).toContainEqual({ type: 'approval.resolved', id: 'call_63_0' })
  })

  it('answers a plan or a question that crosses the Stop on its way here', async () => {
    const { adapter, fake, events, thread } = await startGrok('full')
    await adapter.sendTurn(thread.id, 'Plan and build it')
    await adapter.interrupt()
    await expect(fake.exitPlan('call_late', 'Late plan')).resolves.toEqual({
      outcome: 'revise',
      feedback: null,
    })
    await expect(
      fake.askQuestions('q_late', [{ question: 'Which one?', options: [{ label: 'A' }] }]),
    ).resolves.toEqual({ outcome: 'cancelled' })
    expect(events.some((event) => event.type === 'user_input.requested')).toBe(false)
  })

  it('answers revise on deny, abandoned on abort, and auto-approves on full access or mode upgrade', async () => {
    const { adapter, fake, events, thread } = await startGrok('full')
    await adapter.sendTurn(thread.id, 'Build it')
    await expect(fake.exitPlan('call_full', 'Quick plan')).resolves.toEqual({
      outcome: 'approved',
      feedback: null,
    })
    fake.endPrompt()
    await tick()

    await adapter.setApproval('ask')
    await adapter.sendTurn(thread.id, 'Second plan')
    const denied = fake.exitPlan('call_deny')
    await tick()
    adapter.respondToApproval('call_deny', 'deny')
    await expect(denied).resolves.toEqual({ outcome: 'revise', feedback: null })

    const upgraded = fake.exitPlan('call_upgrade')
    await tick()
    await adapter.setApproval('full')
    await expect(upgraded).resolves.toEqual({ outcome: 'approved', feedback: null })
    expect(events).toContainEqual({
      type: 'approval.resolved',
      id: 'call_upgrade',
      by: 'mode',
      mode: 'full',
    })

    await adapter.setApproval('ask')
    const aborted = fake.exitPlan('call_abort')
    await tick()
    adapter.respondToApproval('call_abort', 'abort')
    await expect(aborted).resolves.toEqual({ outcome: 'abandoned', feedback: null })
    expect(fake.notificationsSent).toContainEqual({
      method: 'session/cancel',
      params: { sessionId: fake.sessionId },
    })
  })

  it('keeps Syntax plan turns read-only and exits stuck plan mode on a resumed build turn', async () => {
    const { adapter, fake, thread } = await startGrok('full')
    await adapter.sendTurn(thread.id, 'Just plan', [], { plan: true })
    fake.update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
    await expect(fake.exitPlan('call_plan_turn', 'Plan body')).resolves.toEqual({
      outcome: 'revise',
      feedback: PLAN_HANDED_OVER,
    })
    fake.endPrompt()
    await tick()

    // Next non-plan turn exits Grok's plan mode automatically via session/set_mode.
    await adapter.sendTurn(thread.id, 'Go ahead, build it')
    expect(fake.requests).toContainEqual({
      method: 'session/set_mode',
      params: { sessionId: fake.sessionId, modeId: 'default' },
    })

    // Resuming a session that was already saved in plan mode also recovers on build.
    const resumed = await resumeGrok('sess-stuck', (rpc) => {
      rpc.onLoad = () =>
        rpc.update(
          { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
          { isReplay: true },
          'sess-stuck',
        )
    })
    await resumed.adapter.sendTurn(resumed.thread.id, 'Build it now')
    expect(resumed.fake.requests).toContainEqual({
      method: 'session/set_mode',
      params: { sessionId: 'sess-stuck', modeId: 'default' },
    })
  })
})

describe('S105: Grok subagent isolation, progress routing, and child permissions', () => {
  it('keeps concurrent subagent text and usage out of the parent transcript and tracks progress', async () => {
    const { adapter, fake, events, thread } = await startGrok('ask')
    expect(adapter.capabilities.subagents).toBe('progress')
    await adapter.sendTurn(thread.id, 'Run two helpers')

    // Two concurrent spawn_subagent calls in parent session.
    for (const [toolCallId, description] of [
      ['call_2_0', 'child alpha'],
      ['call_2_1', 'child beta'],
    ] as const) {
      fake.update({
        sessionUpdate: 'tool_call',
        toolCallId,
        title: 'spawn_subagent',
        rawInput: { description, subagent_type: 'general-purpose', background: false },
        _meta: { 'x.ai/tool': { name: 'spawn_subagent' } },
      })
    }

    // subagent_spawned arrives out of order (beta first, then alpha), matching raw-two.log.
    for (const [id, description] of [
      ['child-beta', 'child beta'],
      ['child-alpha', 'child alpha'],
    ] as const) {
      fake.xai({
        sessionUpdate: 'subagent_spawned',
        subagent_id: id,
        child_session_id: id,
        subagent_type: 'general-purpose',
        description,
      })
    }

    // Interleaved child text, tool_call, usage, and unrelated session updates.
    fake.text('alpha0 ', undefined, 'child-alpha')
    fake.text('beta0 ', undefined, 'child-beta')
    fake.update(
      { sessionUpdate: 'usage_update', used: 999, size: 256_000 },
      undefined,
      'child-alpha',
    )
    fake.text('LEAK', undefined, 'unrelated-session')
    fake.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'child_call_1',
        title: 'read_file',
        _meta: { 'x.ai/tool': { name: 'read_file' } },
      },
      undefined,
      'child-alpha',
    )

    // Child permission request arrives on parent sessionId with x.ai/requestingSessionId = child-alpha.
    const childPerm = fake.requestPerm({
      toolCallId: 'child_edit_1',
      kind: 'edit',
      title: 'Write child.txt',
      _meta: { 'x.ai/requestingSessionId': 'child-alpha' },
    })
    await tick()
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'approval.requested',
        request: expect.objectContaining({ id: 'child_edit_1', kind: 'file_change' }),
      }),
    )
    adapter.respondToApproval('child_edit_1', 'approve')
    await expect(childPerm).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    })

    // Finish both children.
    for (const [child_session_id, status, tool_calls, duration_ms, output] of [
      ['child-alpha', 'completed', 2, 1500, 'alpha result'],
      ['child-beta', 'failed', 1, 800, 'beta failed'],
    ] as const) {
      fake.xai({
        sessionUpdate: 'subagent_finished',
        child_session_id,
        status,
        tool_calls,
        duration_ms,
        output,
        will_wake: false,
      })
    }

    // Parent reply arrives cleanly with zero child leakage.
    fake.text('parent done')
    fake.endPrompt()
    await tick()

    const messages = events.filter(
      (event) => event.type === 'item.completed' && event.item.type === 'message',
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]?.type === 'item.completed' && messages[0].item.text).toBe('parent done')
    expect(events.some((event) => event.type === 'usage.updated')).toBe(false)

    expect(lastSubagent(events, 'call_2_0')).toMatchObject({
      id: 'call_2_0',
      name: 'general-purpose',
      description: 'child alpha',
      state: 'completed',
      toolUses: 2,
      durationMs: 1500,
      summary: 'alpha result',
    })
    expect(lastSubagent(events, 'call_2_1')).toMatchObject({
      id: 'call_2_1',
      description: 'child beta',
      state: 'failed',
      summary: 'beta failed',
    })
  })
})

describe('Grok sub-agents that go on after the turn', () => {
  const ALLOWED = { outcome: { outcome: 'selected', optionId: 'allow-once' } }
  const CANCELLED = { outcome: { outcome: 'cancelled' } }

  async function withBackgroundChild(
    approval: 'ask' | 'full',
    turn: { plan?: boolean } = {},
    overrides: Partial<AcpLaunchOptions> = {},
  ) {
    const ctx = await startGrok(approval, overrides)
    const turnId = await ctx.adapter.sendTurn(ctx.thread.id, 'Start a helper', [], turn)
    ctx.fake.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_bg',
      title: 'spawn_subagent',
      rawInput: { description: 'helper', subagent_type: 'general-purpose' },
    })
    ctx.fake.xai({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'child-bg',
      child_session_id: 'child-bg',
      subagent_type: 'general-purpose',
      description: 'helper',
    })
    const childEdit = (toolCallId: string) =>
      ctx.fake.requestPerm({
        toolCallId,
        kind: 'edit',
        title: 'Write helper.txt',
        _meta: { 'x.ai/requestingSessionId': 'child-bg' },
      })
    const approvals = () =>
      ctx.events.flatMap((event) =>
        event.type === 'approval.requested'
          ? [`asked ${event.request.id}`]
          : event.type === 'approval.resolved'
            ? [`closed ${event.id}`]
            : event.type === 'turn.completed'
              ? ['turn over']
              : [],
      )
    return { ...ctx, turnId, childEdit, approvals }
  }

  it('allows what the access level allows, and asks for the rest', async () => {
    const full = await withBackgroundChild('full')
    full.fake.endPrompt()
    await tick()
    await expect(full.childEdit('edit-1')).resolves.toEqual(ALLOWED)

    const ask = await withBackgroundChild('ask')
    ask.fake.endPrompt()
    await tick()
    const answer = ask.childEdit('edit-2')
    expect(ask.approvals()).toEqual(['turn over', 'asked edit-2'])
    ask.adapter.respondToApproval('edit-2', 'approve')
    await expect(answer).resolves.toEqual(ALLOWED)
    expect(ask.events.filter((event) => event.type === 'turn.started')).toHaveLength(1)
  })

  it('keeps the question open over the end of the turn, and asks it again there', async () => {
    const { adapter, fake, childEdit, approvals } = await withBackgroundChild('ask')
    const answer = childEdit('edit-1')
    fake.endPrompt()
    await tick()
    expect(approvals()).toEqual(['asked edit-1', 'turn over', 'closed edit-1', 'asked edit-1'])
    adapter.respondToApproval('edit-1', 'approve')
    await expect(answer).resolves.toEqual(ALLOWED)
  })

  it('refuses a sub-agent of a stopped turn without a card', async () => {
    const { adapter, fake, childEdit, approvals } = await withBackgroundChild('ask')
    const open = childEdit('edit-1')
    await adapter.interrupt()
    await expect(open).resolves.toEqual(CANCELLED)
    await expect(childEdit('edit-2')).resolves.toEqual(CANCELLED)
    fake.endPrompt('cancelled')
    await tick()
    await expect(childEdit('edit-3')).resolves.toEqual(CANCELLED)
    expect(approvals()).toEqual(['asked edit-1', 'closed edit-1', 'turn over'])
  })

  it('closes the card of a sub-agent that ends, and of a process that is replaced', async () => {
    const ended = await withBackgroundChild('ask')
    const first = ended.childEdit('edit-1')
    ended.fake.xai({
      sessionUpdate: 'subagent_finished',
      child_session_id: 'child-bg',
      status: 'failed',
      will_wake: false,
    })
    await expect(first).resolves.toEqual(CANCELLED)
    expect(ended.approvals()).toEqual(['asked edit-1', 'closed edit-1'])

    const replaced = await withBackgroundChild(
      'ask',
      {},
      { argsFor: ({ effort }) => (effort ? ['--effort', effort] : []) },
    )
    replaced.fake.endPrompt()
    await tick()
    const second = replaced.childEdit('edit-2')
    await replaced.adapter.sendTurn(replaced.thread.id, 'Think harder', [], { effort: 'high' })
    await expect(second).resolves.toEqual(CANCELLED)
  })

  it('holds a sub-agent of a plan turn to reading after that turn', async () => {
    const { adapter, fake, thread, childEdit } = await withBackgroundChild('full', { plan: true })
    fake.endPrompt()
    await tick()
    await adapter.sendTurn(thread.id, 'Now something else')
    await expect(childEdit('edit-1')).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'reject-once' },
    })
  })
})

describe('S106: Grok wake turns after background commands', () => {
  it('opens a provider-initiated turn, honors permissions in full/ask mode, and closes on turn_completed', async () => {
    const { adapter, fake, events, thread } = await startGrok('full')
    const turn1 = await adapter.sendTurn(thread.id, 'Start bg command')
    fake.taskBg('task-1', 'npm test', 'run tests')
    fake.turnDone('prompt-user-1')
    fake.endPrompt()
    await tick()

    // Background task finishes while idle and wakes Grok up.
    fake.emitNotification('_x.ai/queue/changed', {
      sessionId: fake.sessionId,
      runningPromptId: 'task-completed-task-1',
      runningKind: 'prompt',
    })
    fake.taskDone('task-1', 'npm test', 'run tests', true)
    fake.text('Wake answer', { promptId: 'task-completed-task-1' })

    // Permission request during the wake turn is auto-allowed in Full access (not cancelled!).
    await expect(
      fake.requestPerm({ toolCallId: 'call_wake_write', kind: 'edit', title: 'Write wake.txt' }),
    ).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })

    fake.turnDone('task-completed-task-1')
    await tick()

    // Late frame for the already-completed prompt must NOT open another turn.
    fake.text('late', { promptId: 'task-completed-task-1' })

    const startedTurns = events.flatMap((event) =>
      event.type === 'turn.started' ? [event.turn.id] : [],
    )
    expect(startedTurns).toHaveLength(2)
    expect(startedTurns[0]).toBe(turn1)
    const wakeTurnId = startedTurns[1]!
    expect(events).toContainEqual({
      type: 'turn.completed',
      turnId: wakeTurnId,
      status: 'completed',
    })
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'item.completed',
        item: expect.objectContaining({ turnId: wakeTurnId, type: 'message', text: 'Wake answer' }),
      }),
    )
  })

  it('tells how a background command ended, by its last snapshot', async () => {
    const { adapter, fake, thread } = await startGrok('full')
    const ends: unknown[] = []
    adapter.on('backgroundTaskEnded', (end) => ends.push(end))
    await adapter.sendTurn(thread.id, 'Start bg commands')
    for (const id of ['task-1', 'task-2', 'task-3', 'task-4']) fake.taskBg(id, 'npm test', id)
    const done = (task_id: string, more: Record<string, JsonRpcValue>) =>
      fake.xai(
        { sessionUpdate: 'task_completed', task_snapshot: { task_id, ...more } },
        '_x.ai/task_completed',
      )
    done('task-1', { exit_code: 1, output: '2 failed' })
    done('task-2', { exit_code: 0, output: '' })
    // Its end is known, and nothing of how it went.
    done('task-3', { exit_code: null })
    fake.xai({
      sessionUpdate: 'background_tasks',
      tasks: [{ task_id: 'task-4', status: 'killed', exit_code: 1 }],
    })
    done('never-listed', { exit_code: 1 })
    expect(ends).toEqual([
      { id: 'task-1', how: 'failed', exitCode: 1, output: '2 failed' },
      { id: 'task-2', how: 'done', exitCode: 0 },
      { id: 'task-3' },
      { id: 'task-4', how: 'stopped', exitCode: 1 },
    ])
    expect(adapter.backgroundTasks()).toEqual([])
  })

  it('counts a follow-up that ran inside the turn of the user, or never came', async () => {
    const { adapter, fake, events, thread } = await startGrok('full')
    await adapter.sendTurn(thread.id, 'Start bg command')
    fake.taskBg('task-1', 'npm test', 'run tests')
    fake.taskBg('task-2', 'npm run lint', 'run lint')
    fake.endPrompt()
    await tick()

    // Its message goes out before the first word of the follow-up.
    fake.taskDone('task-1', 'npm test', 'run tests', true)
    await adapter.sendTurn(thread.id, 'Something else')
    fake.text('Tests are green. ', { promptId: 'task-completed-task-1' })
    fake.turnDone('task-completed-task-1')
    fake.turnDone('task-completed-task-1')
    fake.taskDone('task-2', 'npm run lint', 'run lint', true)
    fake.endPrompt()
    await tick()
    // The second one was promised during this turn, so it is still to come.
    expect(adapter.hasBackgroundWork()).toBe(true)

    await adapter.sendTurn(thread.id, 'And one more thing')
    fake.endPrompt()
    await tick()
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(3)
  })

  it('does not open a spurious wake turn during session/load history replay', async () => {
    const { adapter, events } = await resumeGrok('sess-replay', (rpc) => {
      rpc.onLoad = () => {
        rpc.text('old', { promptId: 'task-completed-old', isReplay: true }, 'sess-replay')
        rpc.xai(
          { sessionUpdate: 'task_backgrounded', task_id: 'old-task', command: 'sleep 9' },
          '_x.ai/task_backgrounded',
          'sess-replay',
        )
      }
    })
    expect(events.filter((event) => event.type === 'turn.started')).toEqual([])
    expect(adapter.hasBackgroundWork()).toBe(false)
  })
})

describe('S107: readable ACP errors and Grok 401 sign-in refusals', () => {
  it('extracts structured data.message, data.error, string data, and formats 401 refusals', async () => {
    const { adapter, fake, events, thread } = await startGrok('full')

    const cases: Array<[string, JsonRpcError, string]> = [
      // 1. Grok x.ai 401 refusal strips diagnostics block and adds sign-in guidance.
      [
        'hi',
        rpcError({
          http_status: 401,
          message:
            'Unauthorized (401) from https://api.x.ai/v1/chat/completions: token expired\n\n  Model:     grok-4.6\n  Auth:      OAuth\n  Available: grok-4.6, grok-4.5',
        }),
        `Unauthorized (401) from https://api.x.ai/v1/chat/completions: token expired ${GROK_SIGN_IN_AGAIN}`,
      ],
      // 2. Third-party 401 keeps refusing service line without Grok login prompt.
      [
        'hi 2',
        rpcError({
          http_status: 401,
          message:
            'Unauthorized (401) from http://127.0.0.1:4545/v1/chat/completions: bad key\n\n  Model: mock',
        }),
        'Unauthorized (401) from http://127.0.0.1:4545/v1/chat/completions: bad key',
      ],
      // 3. /compact failure with data.kind + data.message.
      [
        '/compact',
        rpcError({
          kind: 'compact_failed',
          message: 'degenerate summary (9 chars for ~2029 input tokens)',
        }),
        'degenerate summary (9 chars for ~2029 input tokens)',
      ],
      // 4. String data and data.error (ACP Python SDK).
      ['hi 4', rpcError('Rate limit exceeded'), 'Rate limit exceeded'],
      ['hi 5', rpcError({ error: 'Upstream overloaded' }), 'Upstream overloaded'],
    ]

    for (const [prompt, error, message] of cases) {
      await adapter.sendTurn(thread.id, prompt)
      fake.failPrompt(error)
      await tick()
      expect(events.findLast((event) => event.type === 'thread.error')).toEqual({
        type: 'thread.error',
        threadId: thread.id,
        message,
      })
    }

    // 5. session/new error also unwraps JsonRpcError.data.
    const second = createGrok()
    second.fake.newSessionError = rpcError({ message: 'Workspace not trusted' })
    await expect(second.adapter.startThread(tempWorkspace())).rejects.toThrow(
      'Workspace not trusted',
    )
  })
})

describe('S110: _x.ai/ask_user_question and unknown server request errors', () => {
  it('maps questions to user_input.requested, answers in Grok shape, and cancels on empty/interrupt', async () => {
    const { adapter, fake, events, thread } = await startGrok('ask')
    const turnId = await adapter.sendTurn(thread.id, 'Help me choose')

    const answerPromise = fake.askQuestions(
      'call_49_0',
      [
        {
          question: 'Which color?',
          options: [
            { label: 'Red', description: 'r' },
            { label: 'Blue', description: 'b' },
          ],
          multiSelect: false,
        },
        {
          question: 'Which features?',
          header: 'Features',
          options: [
            { label: 'Auth', description: '' },
            { label: 'Logs', description: 'structured logs' },
          ],
          multiSelect: true,
        },
      ],
      'default',
    )
    await tick()

    const requested = events.find((event) => event.type === 'user_input.requested')
    expect(requested).toBeDefined()
    if (!requested || requested.type !== 'user_input.requested') throw new Error('missing request')
    expect(requested.request).toMatchObject({
      id: 'call_49_0',
      turnId,
      autoResolutionMs: null,
      questions: [
        {
          id: 'Which color?',
          header: 'Question 1',
          question: 'Which color?',
          allowOther: true,
          secret: false,
          options: [
            { label: 'Red', description: 'r' },
            { label: 'Blue', description: 'b' },
          ],
        },
        {
          id: 'Which features?',
          header: 'Features',
          question: 'Which features?',
          allowOther: true,
          secret: false,
          multiSelect: true,
          options: [
            { label: 'Auth', description: 'Choose Auth' },
            { label: 'Logs', description: 'structured logs' },
          ],
        },
      ],
    })

    adapter.respondToUserInput('call_49_0', {
      'Which color?': ['Blue'],
      'Which features?': ['Auth', 'Logs'],
    })
    await expect(answerPromise).resolves.toEqual({
      outcome: 'accepted',
      answers: { 'Which color?': 'Blue', 'Which features?': ['Auth', 'Logs'] },
      annotations: {},
    })
    expect(events).toContainEqual({ type: 'user_input.resolved', id: 'call_49_0' })

    // Empty answers cancel cleanly.
    const declined = fake.askQuestions('call_50_0', [
      { question: 'Proceed?', options: [{ label: 'Yes', description: 'go' }] },
    ])
    await tick()
    adapter.respondToUserInput('call_50_0', {})
    await expect(declined).resolves.toEqual({ outcome: 'cancelled' })

    // Interrupt cancels pending question cleanly.
    const interrupted = fake.askQuestions('call_51_0', [{ question: 'Wait?', options: [] }])
    await tick()
    await adapter.interrupt()
    await expect(interrupted).resolves.toEqual({ outcome: 'cancelled' })
    expect(events).toContainEqual({ type: 'user_input.resolved', id: 'call_51_0' })
  })

  it('rejects unknown server request methods with JSON-RPC -32601 instead of null', async () => {
    const { fake } = await startGrok('ask')
    await expect(fake.sendServerRequest('_x.ai/some_future_method', {})).rejects.toMatchObject({
      name: 'JsonRpcError',
      code: -32601,
    })
  })
})

describe('S111: background task retention, task list, stop, and loss reporting', () => {
  it('tracks running tasks, holds runtime through wake follow-up, supports stop, and reports lost tasks', async () => {
    const { adapter, fake, thread } = await startGrok('full')
    const workStates: boolean[] = []
    const taskLists: Array<ReadonlyArray<{ id: string; description: string }>> = []
    const lostReports: Array<readonly string[]> = []

    adapter.onBackgroundWorkChanged(() => workStates.push(adapter.hasBackgroundWork()))
    adapter.onBackgroundTasksChanged(() => taskLists.push(adapter.backgroundTasks()))
    adapter.onBackgroundTasksLost((tasks) => lostReports.push(tasks))

    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(adapter.backgroundTasks()).toEqual([])

    const bg1 = { task_id: 'bg-1', command: 'pnpm dev', description: 'dev server' }
    await adapter.sendTurn(thread.id, 'Start dev server')
    fake.taskBg(bg1.task_id, bg1.command, bg1.description)
    fake.xai({
      sessionUpdate: 'background_tasks',
      tasks: [{ ...bg1, kind: 'bash', status: 'running' }],
    })
    fake.endPrompt()
    await tick()

    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(adapter.backgroundTasks()).toEqual([
      { id: 'bg-1', description: 'dev server', kind: 'command', command: 'pnpm dev' },
    ])

    // When the task finishes with will_wake=true, hasBackgroundWork stays true until wake finishes.
    fake.taskDone(bg1.task_id, bg1.command, bg1.description, true)
    fake.xai({ sessionUpdate: 'background_tasks', tasks: [{ ...bg1, status: 'completed' }] })
    expect(adapter.backgroundTasks()).toEqual([])
    expect(adapter.hasBackgroundWork()).toBe(true)

    // Wake runs and finishes -> hasBackgroundWork becomes false.
    fake.text('Stopped.', { promptId: 'task-completed-bg-1' })
    expect(adapter.hasBackgroundWork()).toBe(true)
    fake.turnDone('task-completed-bg-1')
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(workStates).toEqual([true, false])
    expect(taskLists.at(-1)).toEqual([])

    // Start another background task and stop it explicitly.
    fake.taskBg('bg-2', 'vite', 'vite server')
    expect(adapter.backgroundTasks()).toMatchObject([{ id: 'bg-2', description: 'vite server' }])
    await adapter.stopBackgroundTask('bg-2')
    expect(fake.requests).toContainEqual({
      method: '_x.ai/task/kill',
      params: { sessionId: fake.sessionId, taskId: 'bg-2', source: 'user' },
    })
    expect(adapter.backgroundTasks()).toEqual([])
    // Stopping an already-ended task is a no-op.
    await expect(adapter.stopBackgroundTask('bg-2')).resolves.toBeUndefined()

    // Start a third task, then dispose -> reports lost background task.
    fake.taskBg('bg-3', 'next dev', 'next dev server')
    await adapter.dispose()
    expect(lostReports).toEqual([['next dev server']])
    expect(adapter.hasBackgroundWork()).toBe(false)
  })
})

describe('a changed effort while a background command runs', () => {
  it('ends the command before the turn is sent, so this message can tell of it', async () => {
    const { adapter, fake, thread } = await startGrok('full', {
      argsFor: ({ effort }) => (effort ? ['--effort', effort] : []),
    })
    await adapter.sendTurn(thread.id, 'Start the server')
    fake.taskBg('task-1', 'npm run dev', 'dev server')
    fake.endPrompt()
    await tick()
    const lost: string[][] = []
    adapter.onBackgroundTasksLost((tasks) => lost.push([...tasks]))

    expect(adapter.prepareTurn(thread.id, {})).toBeUndefined()
    await adapter.prepareTurn(thread.id, { effort: 'high' })
    expect(lost).toEqual([['dev server']])

    const loads = () => fake.requests.filter((request) => request.method === 'session/load').length
    expect(loads()).toBe(1)
    await adapter.sendTurn(thread.id, 'Go on', [], { effort: 'high' })
    expect(loads()).toBe(1)
    expect(() => adapter.prepareTurn(thread.id, { effort: 'low' })).toThrow(/running turn/)
  })
})

describe('a changed effort while a sub-agent works in the background', () => {
  it('ends its row with the process it works in', async () => {
    const { adapter, fake, events, thread } = await startGrok('ask', {
      argsFor: ({ effort }) => (effort ? ['--effort', effort] : []),
    })
    await adapter.sendTurn(thread.id, 'Send a helper')
    fake.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_1',
      title: 'spawn_subagent',
      rawInput: { description: 'helper', subagent_type: 'general-purpose', background: true },
      _meta: { 'x.ai/tool': { name: 'spawn_subagent' } },
    })
    fake.endPrompt()
    await tick()
    const states = () =>
      events.flatMap((event) =>
        (event.type === 'item.started' || event.type === 'item.completed') && event.item.subagent
          ? [event.item.subagent.state]
          : [],
      )
    expect(states().at(-1)).toBe('running')

    await adapter.prepareTurn(thread.id, { effort: 'high' })
    expect(states().at(-1)).toBe('interrupted')
  })
})

describe('S112: provider_session_missing classification on session/load', () => {
  it('tags ACP -32002 and Grok FS_NOT_FOUND / Path not found. only when workspace exists', async () => {
    const existing = tempWorkspace()
    const missingWorkspace = join(existing, 'does-not-exist')
    const fsNotFound = rpcError({ code: 'FS_NOT_FOUND', message: 'Path not found.' })

    const loadFailure = (sessionId: string, workspace: string, err: Error) => {
      const { adapter, fake } = createGrok()
      fake.loadSessionError = err
      return adapter.resumeThread(`acp-grok-${sessionId}`, workspace)
    }

    // 1. Standard ACP -32002 Resource not found.
    await expect(
      loadFailure('gone-1', existing, rpcError(undefined, -32002, 'Resource not found')),
    ).rejects.toMatchObject({ code: 'provider_session_missing' })

    // 2. Grok -32603 FS_NOT_FOUND when workspace exists -> provider_session_missing.
    await expect(loadFailure('gone-2', existing, fsNotFound)).rejects.toMatchObject({
      code: 'provider_session_missing',
      message: 'Path not found.',
    })

    // 3. Grok -32603 "Path not found." when workspace itself does NOT exist -> NOT missing session.
    await expect(loadFailure('gone-3', missingWorkspace, fsNotFound)).rejects.not.toMatchObject({
      code: 'provider_session_missing',
    })

    // 4. Auth, permission, and config errors stay distinct.
    for (const err of [
      rpcError(undefined, -32000, 'Authentication required'),
      rpcError({
        http_status: 401,
        message: 'Unauthorized (401) from https://api.x.ai/v1: expired',
      }),
      rpcError({ code: 'FS_PERMISSION_DENIED', message: 'Permission denied.' }),
      rpcError({ message: 'Model "old" is no longer available.' }),
    ]) {
      await expect(loadFailure('other', existing, err)).rejects.not.toMatchObject({
        code: 'provider_session_missing',
      })
    }
  })

  it('also tags missing-session errors when relaunching for settings changes (#applySettings)', async () => {
    const first = new FakeGrokAcpRpc()
    const second = new FakeGrokAcpRpc()
    second.loadSessionError = rpcError({ code: 'FS_NOT_FOUND', message: 'Path not found.' })
    rpcQueue.push(first, second)

    const adapter = new AcpAdapter('grok', {
      ...GROK_LAUNCH,
      argsFor: ({ model, effort }) => [
        'agent',
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--reasoning-effort', effort] : []),
        'stdio',
      ],
      settings: { model: 'grok-4.6', effort: 'high' },
    })
    adapters.push(adapter)
    const thread = await adapter.startThread(tempWorkspace(), { approval: 'full' })
    await expect(
      adapter.sendTurn(thread.id, 'Next turn with lower effort', [], { effort: 'low' }),
    ).rejects.toMatchObject({
      code: 'provider_session_missing',
      message: 'Path not found.',
    })
  })
})
