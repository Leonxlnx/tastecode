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
    constructor(_child: unknown, _name: string, options: { onFailure?: (error: Error) => void }) {
      const next = rpcQueue.shift() ?? activeFakeRpc
      if (!next) throw new Error('fake ACP RPC was not installed')
      activeFakeRpc = next
      next.failTransport = options.onFailure
      return next
    }
  },
}))

class FakeGrokAcpRpc implements AcpRpc {
  #onNotification: (method: string, params: JsonRpcValue | undefined) => void = () => {}
  #onServerRequest: ServerRequestHandler = (_m, _p, respond) => respond(null)
  #resolvePrompt: ((result: JsonRpcValue) => void) | undefined
  #rejectPrompt: ((error: Error) => void) | undefined
  failTransport: ((error: Error) => void) | undefined
  loadSession = true
  sessionId = 'sess-parent'
  initMeta = { 'x.ai/fs_notify': true }
  newSessionError: Error | undefined
  loadSessionError: Error | undefined
  loadReplayFrames: Array<{ method: string; params: JsonRpcValue }> = []
  requests: Array<{ method: string; params: unknown }> = []
  notificationsSent: Array<{ method: string; params: unknown }> = []
  disposed = false

  onStderr(): void {}
  onNotification(handler: (method: string, params: JsonRpcValue | undefined) => void): void {
    this.#onNotification = handler
  }
  onServerRequest(handler: ServerRequestHandler): void {
    this.#onServerRequest = handler
  }

  emitNotification(method: string, params: JsonRpcValue): void {
    this.#onNotification(method, params)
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
    if (method === 'initialize') {
      return Promise.resolve(
        parse({
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: this.loadSession,
            promptCapabilities: { image: true },
            _meta: this.initMeta,
          },
        }),
      )
    }
    if (method === 'session/new') {
      if (this.newSessionError) return Promise.reject(this.newSessionError)
      return Promise.resolve(parse({ sessionId: this.sessionId }))
    }
    if (method === 'session/load') {
      for (const frame of this.loadReplayFrames) {
        this.#onNotification(frame.method, frame.params)
      }
      if (this.loadSessionError) return Promise.reject(this.loadSessionError)
      return Promise.resolve(parse({}))
    }
    if (method === 'session/prompt') {
      return new Promise<JsonRpcValue>((resolve, reject) => {
        this.#resolvePrompt = resolve
        this.#rejectPrompt = reject
      }).then(parse)
    }
    return Promise.resolve(parse({}))
  }

  notify(method: string, params?: unknown): void {
    this.notificationsSent.push({ method, params })
  }

  dispose(): void {
    this.disposed = true
  }

  endPrompt(stopReason: 'end_turn' | 'cancelled' | 'refusal' = 'end_turn'): void {
    this.#resolvePrompt?.({ stopReason })
    this.#resolvePrompt = undefined
    this.#rejectPrompt = undefined
  }

  failPrompt(error: Error): void {
    this.#rejectPrompt?.(error)
    this.#resolvePrompt = undefined
    this.#rejectPrompt = undefined
  }
}

let activeFakeRpc: FakeGrokAcpRpc | undefined
const rpcQueue: FakeGrokAcpRpc[] = []
const tempDirs: string[] = []

afterEach(() => {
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

async function startGrok(
  approval: 'ask' | 'auto' | 'full' = 'ask',
  overrides: Partial<AcpLaunchOptions> = {},
) {
  const fake = new FakeGrokAcpRpc()
  activeFakeRpc = fake
  const adapter = new AcpAdapter('grok', { ...GROK_LAUNCH, ...overrides })
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  const workspace = tempWorkspace()
  const thread = await adapter.startThread(workspace, { approval })
  return { adapter, fake, events, thread, workspace }
}

describe('S104: Grok _x.ai/exit_plan_mode and stuck plan mode recovery', () => {
  it('surfaces _x.ai/exit_plan_mode as an approval in ask/auto mode and answers in Grok shape', async () => {
    const { adapter, fake, events, thread } = await startGrok('ask')
    await adapter.sendTurn(thread.id, 'Plan and build it')

    fake.emitNotification('session/update', {
      sessionId: fake.sessionId,
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
    })

    const exitResponse = fake.sendServerRequest('_x.ai/exit_plan_mode', {
      sessionId: fake.sessionId,
      toolCallId: 'call_63_0',
      planContent: '# Plan\n1. Edit file',
    })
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
    await adapter.dispose()
  })

  it('answers revise on deny, abandoned on abort, and auto-approves on full access or mode upgrade', async () => {
    const { adapter, fake, events, thread } = await startGrok('full')
    await adapter.sendTurn(thread.id, 'Build it')
    await expect(
      fake.sendServerRequest('_x.ai/exit_plan_mode', {
        sessionId: fake.sessionId,
        toolCallId: 'call_full',
        planContent: 'Quick plan',
      }),
    ).resolves.toEqual({ outcome: 'approved', feedback: null })
    fake.endPrompt()
    await tick()

    await adapter.setApproval('ask')
    await adapter.sendTurn(thread.id, 'Second plan')
    const denied = fake.sendServerRequest('_x.ai/exit_plan_mode', {
      sessionId: fake.sessionId,
      toolCallId: 'call_deny',
      planContent: null,
    })
    await tick()
    adapter.respondToApproval('call_deny', 'deny')
    await expect(denied).resolves.toEqual({ outcome: 'revise', feedback: null })

    const upgraded = fake.sendServerRequest('_x.ai/exit_plan_mode', {
      sessionId: fake.sessionId,
      toolCallId: 'call_upgrade',
      planContent: null,
    })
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
    const aborted = fake.sendServerRequest('_x.ai/exit_plan_mode', {
      sessionId: fake.sessionId,
      toolCallId: 'call_abort',
      planContent: null,
    })
    await tick()
    adapter.respondToApproval('call_abort', 'abort')
    await expect(aborted).resolves.toEqual({ outcome: 'abandoned', feedback: null })
    expect(fake.notificationsSent).toContainEqual({
      method: 'session/cancel',
      params: { sessionId: fake.sessionId },
    })
    await adapter.dispose()
  })

  it('keeps Syntax plan turns read-only and exits stuck plan mode on a resumed build turn', async () => {
    const { adapter, fake, thread } = await startGrok('full')
    await adapter.sendTurn(thread.id, 'Just plan', [], { plan: true })
    fake.emitNotification('session/update', {
      sessionId: fake.sessionId,
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
    })
    await expect(
      fake.sendServerRequest('_x.ai/exit_plan_mode', {
        sessionId: fake.sessionId,
        toolCallId: 'call_plan_turn',
        planContent: 'Plan body',
      }),
    ).resolves.toEqual({ outcome: 'revise', feedback: PLAN_HANDED_OVER })
    fake.endPrompt()
    await tick()

    // Next non-plan turn exits Grok's plan mode automatically via session/set_mode.
    await adapter.sendTurn(thread.id, 'Go ahead, build it')
    expect(fake.requests).toContainEqual({
      method: 'session/set_mode',
      params: { sessionId: fake.sessionId, modeId: 'default' },
    })
    await adapter.dispose()

    // Resuming a session that was already saved in plan mode also recovers on build.
    const resumedRpc = new FakeGrokAcpRpc()
    resumedRpc.loadReplayFrames = [
      {
        method: 'session/update',
        params: {
          sessionId: 'sess-stuck',
          update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
          _meta: { isReplay: true },
        },
      },
    ]
    activeFakeRpc = resumedRpc
    const resumed = new AcpAdapter('grok', GROK_LAUNCH)
    const workspace = tempWorkspace()
    const loaded = await resumed.resumeThread('acp-grok-sess-stuck', workspace, {
      approval: 'full',
    })
    await resumed.sendTurn(loaded.id, 'Build it now')
    expect(resumedRpc.requests).toContainEqual({
      method: 'session/set_mode',
      params: { sessionId: 'sess-stuck', modeId: 'default' },
    })
    await resumed.dispose()
  })
})

describe('S105: Grok subagent isolation, progress routing, and child permissions', () => {
  it('keeps concurrent subagent text and usage out of the parent transcript and tracks progress', async () => {
    const { adapter, fake, events, thread } = await startGrok('ask')
    expect(adapter.capabilities.subagents).toBe('progress')
    await adapter.sendTurn(thread.id, 'Run two helpers')

    // Two concurrent spawn_subagent calls in parent session.
    fake.emitNotification('session/update', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_2_0',
        title: 'spawn_subagent',
        rawInput: {
          description: 'child alpha',
          subagent_type: 'general-purpose',
          background: false,
        },
        _meta: { 'x.ai/tool': { name: 'spawn_subagent' } },
      },
    })
    fake.emitNotification('session/update', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_2_1',
        title: 'spawn_subagent',
        rawInput: {
          description: 'child beta',
          subagent_type: 'general-purpose',
          background: false,
        },
        _meta: { 'x.ai/tool': { name: 'spawn_subagent' } },
      },
    })

    // subagent_spawned arrives out of order (beta first, then alpha), matching raw-two.log.
    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'subagent_spawned',
        subagent_id: 'child-beta',
        child_session_id: 'child-beta',
        subagent_type: 'general-purpose',
        description: 'child beta',
      },
    })
    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'subagent_spawned',
        subagent_id: 'child-alpha',
        child_session_id: 'child-alpha',
        subagent_type: 'general-purpose',
        description: 'child alpha',
      },
    })

    // Interleaved child text, thought, tool_call, usage, and unrelated session updates.
    fake.emitNotification('session/update', {
      sessionId: 'child-alpha',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'alpha0 ' } },
    })
    fake.emitNotification('session/update', {
      sessionId: 'child-beta',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'beta0 ' } },
    })
    fake.emitNotification('session/update', {
      sessionId: 'child-alpha',
      update: { sessionUpdate: 'usage_update', used: 999, size: 256_000 },
    })
    fake.emitNotification('session/update', {
      sessionId: 'unrelated-session',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'LEAK' } },
    })
    fake.emitNotification('session/update', {
      sessionId: 'child-alpha',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'child_call_1',
        title: 'read_file',
        _meta: { 'x.ai/tool': { name: 'read_file' } },
      },
    })

    // Child permission request arrives on parent sessionId with x.ai/requestingSessionId = child-alpha.
    const childPerm = fake.sendServerRequest('session/request_permission', {
      sessionId: fake.sessionId,
      toolCall: {
        toolCallId: 'child_edit_1',
        kind: 'edit',
        title: 'Write child.txt',
        _meta: { 'x.ai/requestingSessionId': 'child-alpha' },
      },
      options: [
        { optionId: 'allow-once', kind: 'allow_once', name: 'Yes' },
        { optionId: 'reject-once', kind: 'reject_once', name: 'No' },
      ],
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
    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'subagent_finished',
        child_session_id: 'child-alpha',
        status: 'completed',
        tool_calls: 2,
        duration_ms: 1500,
        output: 'alpha result',
        will_wake: false,
      },
    })
    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'subagent_finished',
        child_session_id: 'child-beta',
        status: 'failed',
        tool_calls: 1,
        duration_ms: 800,
        output: 'beta failed',
        will_wake: false,
      },
    })

    // Parent reply arrives cleanly with zero child leakage.
    fake.emitNotification('session/update', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'parent done' },
      },
    })
    fake.endPrompt()
    await tick()

    const messages = events.filter(
      (event) => event.type === 'item.completed' && event.item.type === 'message',
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]?.type === 'item.completed' && messages[0].item.text).toBe('parent done')
    expect(events.some((event) => event.type === 'usage.updated')).toBe(false)

    const alphaUpdates = events.filter(
      (event) =>
        (event.type === 'item.started' || event.type === 'item.completed') &&
        event.item.id === 'call_2_0',
    )
    const lastAlpha = alphaUpdates.at(-1)
    expect(lastAlpha && 'item' in lastAlpha ? lastAlpha.item.subagent : undefined).toMatchObject({
      id: 'call_2_0',
      name: 'general-purpose',
      description: 'child alpha',
      state: 'completed',
      toolUses: 2,
      durationMs: 1500,
      summary: 'alpha result',
    })

    const betaUpdates = events.filter(
      (event) =>
        (event.type === 'item.started' || event.type === 'item.completed') &&
        event.item.id === 'call_2_1',
    )
    const lastBeta = betaUpdates.at(-1)
    expect(lastBeta && 'item' in lastBeta ? lastBeta.item.subagent : undefined).toMatchObject({
      id: 'call_2_1',
      description: 'child beta',
      state: 'failed',
      summary: 'beta failed',
    })
    await adapter.dispose()
  })
})

describe('S106: Grok wake turns after background commands', () => {
  it('opens a provider-initiated turn, honors permissions in full/ask mode, and closes on turn_completed', async () => {
    const { adapter, fake, events, thread } = await startGrok('full')
    const turn1 = await adapter.sendTurn(thread.id, 'Start bg command')
    fake.emitNotification('_x.ai/task_backgrounded', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'task_backgrounded',
        task_id: 'task-1',
        command: 'npm test',
        description: 'run tests',
      },
    })
    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'turn_completed',
        prompt_id: 'prompt-user-1',
        stop_reason: 'end_turn',
      },
    })
    fake.endPrompt()
    await tick()

    // Background task finishes while idle and wakes Grok up.
    fake.emitNotification('_x.ai/queue/changed', {
      sessionId: fake.sessionId,
      runningPromptId: 'task-completed-task-1',
      runningKind: 'prompt',
    })
    fake.emitNotification('_x.ai/task_completed', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'task_completed',
        task_snapshot: { task_id: 'task-1', command: 'npm test', description: 'run tests' },
        will_wake: true,
      },
    })
    fake.emitNotification('session/update', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Wake answer' },
      },
      _meta: { promptId: 'task-completed-task-1' },
    })

    // Permission request during the wake turn is auto-allowed in Full access (not cancelled!).
    await expect(
      fake.sendServerRequest('session/request_permission', {
        sessionId: fake.sessionId,
        toolCall: { toolCallId: 'call_wake_write', kind: 'edit', title: 'Write wake.txt' },
        options: [
          { optionId: 'allow-once', kind: 'allow_once', name: 'Yes' },
          { optionId: 'reject-once', kind: 'reject_once', name: 'No' },
        ],
      }),
    ).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })

    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'turn_completed',
        prompt_id: 'task-completed-task-1',
        stop_reason: 'end_turn',
      },
    })
    await tick()

    // Late frame for the already-completed prompt must NOT open another turn.
    fake.emitNotification('session/update', {
      sessionId: fake.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } },
      _meta: { promptId: 'task-completed-task-1' },
    })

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
    await adapter.dispose()
  })

  it('does not open a spurious wake turn during session/load history replay', async () => {
    const fake = new FakeGrokAcpRpc()
    fake.loadReplayFrames = [
      {
        method: 'session/update',
        params: {
          sessionId: 'sess-replay',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old' } },
          _meta: { promptId: 'task-completed-old', isReplay: true },
        },
      },
      {
        method: '_x.ai/task_backgrounded',
        params: {
          sessionId: 'sess-replay',
          update: { sessionUpdate: 'task_backgrounded', task_id: 'old-task', command: 'sleep 9' },
        },
      },
    ]
    activeFakeRpc = fake
    const adapter = new AcpAdapter('grok', GROK_LAUNCH)
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    await adapter.resumeThread('acp-grok-sess-replay', tempWorkspace(), { approval: 'full' })
    expect(events.filter((event) => event.type === 'turn.started')).toEqual([])
    expect(adapter.hasBackgroundWork()).toBe(false)
    await adapter.dispose()
  })
})

describe('S107: readable ACP errors and Grok 401 sign-in refusals', () => {
  it('extracts structured data.message, data.error, string data, and formats 401 refusals', async () => {
    const { adapter, fake, events, thread } = await startGrok('full')

    // 1. Grok x.ai 401 refusal strips diagnostics block and adds sign-in guidance.
    await adapter.sendTurn(thread.id, 'hi')
    fake.failPrompt(
      new JsonRpcError(-32603, 'Internal error', {
        http_status: 401,
        message:
          'Unauthorized (401) from https://api.x.ai/v1/chat/completions: token expired\n\n  Model:     grok-4.6\n  Auth:      OAuth\n  Available: grok-4.6, grok-4.5',
      }),
    )
    await tick()
    expect(events.findLast((event) => event.type === 'thread.error')).toEqual({
      type: 'thread.error',
      threadId: thread.id,
      message: `Unauthorized (401) from https://api.x.ai/v1/chat/completions: token expired ${GROK_SIGN_IN_AGAIN}`,
    })

    // 2. Third-party 401 keeps refusing service line without Grok login prompt.
    await adapter.sendTurn(thread.id, 'hi 2')
    fake.failPrompt(
      new JsonRpcError(-32603, 'Internal error', {
        http_status: 401,
        message:
          'Unauthorized (401) from http://127.0.0.1:4545/v1/chat/completions: bad key\n\n  Model: mock',
      }),
    )
    await tick()
    expect(events.findLast((event) => event.type === 'thread.error')).toEqual({
      type: 'thread.error',
      threadId: thread.id,
      message: 'Unauthorized (401) from http://127.0.0.1:4545/v1/chat/completions: bad key',
    })

    // 3. /compact failure with data.kind + data.message.
    await adapter.sendTurn(thread.id, '/compact')
    fake.failPrompt(
      new JsonRpcError(-32603, 'Internal error', {
        kind: 'compact_failed',
        message: 'degenerate summary (9 chars for ~2029 input tokens)',
      }),
    )
    await tick()
    expect(events.findLast((event) => event.type === 'thread.error')).toEqual({
      type: 'thread.error',
      threadId: thread.id,
      message: 'degenerate summary (9 chars for ~2029 input tokens)',
    })

    // 4. String data and data.error (ACP Python SDK).
    await adapter.sendTurn(thread.id, 'hi 4')
    fake.failPrompt(new JsonRpcError(-32603, 'Internal error', 'Rate limit exceeded'))
    await tick()
    expect(events.findLast((event) => event.type === 'thread.error')).toEqual({
      type: 'thread.error',
      threadId: thread.id,
      message: 'Rate limit exceeded',
    })

    await adapter.sendTurn(thread.id, 'hi 5')
    fake.failPrompt(new JsonRpcError(-32603, 'Internal error', { error: 'Upstream overloaded' }))
    await tick()
    expect(events.findLast((event) => event.type === 'thread.error')).toEqual({
      type: 'thread.error',
      threadId: thread.id,
      message: 'Upstream overloaded',
    })
    await adapter.dispose()

    // 5. session/new error also unwraps JsonRpcError.data.
    const failingNew = new FakeGrokAcpRpc()
    failingNew.newSessionError = new JsonRpcError(-32603, 'Internal error', {
      message: 'Workspace not trusted',
    })
    activeFakeRpc = failingNew
    const adapter2 = new AcpAdapter('grok', GROK_LAUNCH)
    await expect(adapter2.startThread(tempWorkspace())).rejects.toThrow('Workspace not trusted')
    await adapter2.dispose()
  })
})

describe('S110: _x.ai/ask_user_question and unknown server request errors', () => {
  it('maps questions to user_input.requested, answers in Grok shape, and cancels on empty/interrupt', async () => {
    const { adapter, fake, events, thread } = await startGrok('ask')
    const turnId = await adapter.sendTurn(thread.id, 'Help me choose')

    const answerPromise = fake.sendServerRequest('_x.ai/ask_user_question', {
      sessionId: fake.sessionId,
      toolCallId: 'call_49_0',
      questions: [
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
      mode: 'default',
    })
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
      answers: {
        'Which color?': 'Blue',
        'Which features?': ['Auth', 'Logs'],
      },
      annotations: {},
    })
    expect(events).toContainEqual({ type: 'user_input.resolved', id: 'call_49_0' })

    // Empty answers cancel cleanly.
    const declined = fake.sendServerRequest('_x.ai/ask_user_question', {
      sessionId: fake.sessionId,
      toolCallId: 'call_50_0',
      questions: [{ question: 'Proceed?', options: [{ label: 'Yes', description: 'go' }] }],
    })
    await tick()
    adapter.respondToUserInput('call_50_0', {})
    await expect(declined).resolves.toEqual({ outcome: 'cancelled' })

    // Interrupt cancels pending question cleanly.
    const interrupted = fake.sendServerRequest('_x.ai/ask_user_question', {
      sessionId: fake.sessionId,
      toolCallId: 'call_51_0',
      questions: [{ question: 'Wait?', options: [] }],
    })
    await tick()
    await adapter.interrupt()
    await expect(interrupted).resolves.toEqual({ outcome: 'cancelled' })
    expect(events).toContainEqual({ type: 'user_input.resolved', id: 'call_51_0' })
    await adapter.dispose()
  })

  it('rejects unknown server request methods with JSON-RPC -32601 instead of null', async () => {
    const { adapter, fake } = await startGrok('ask')
    await expect(fake.sendServerRequest('_x.ai/some_future_method', {})).rejects.toMatchObject({
      name: 'JsonRpcError',
      code: -32601,
    })
    await adapter.dispose()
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

    await adapter.sendTurn(thread.id, 'Start dev server')
    fake.emitNotification('_x.ai/task_backgrounded', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'task_backgrounded',
        task_id: 'bg-1',
        command: 'pnpm dev',
        description: 'dev server',
      },
    })
    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'background_tasks',
        tasks: [
          {
            task_id: 'bg-1',
            command: 'pnpm dev',
            description: 'dev server',
            kind: 'bash',
            status: 'running',
          },
        ],
      },
    })
    fake.endPrompt()
    await tick()

    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(adapter.backgroundTasks()).toEqual([{ id: 'bg-1', description: 'dev server' }])

    // When the task finishes with will_wake=true, hasBackgroundWork stays true until wake finishes.
    fake.emitNotification('_x.ai/task_completed', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'task_completed',
        task_snapshot: { task_id: 'bg-1', command: 'pnpm dev', description: 'dev server' },
        will_wake: true,
      },
    })
    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'background_tasks',
        tasks: [
          { task_id: 'bg-1', command: 'pnpm dev', description: 'dev server', status: 'completed' },
        ],
      },
    })
    expect(adapter.backgroundTasks()).toEqual([])
    expect(adapter.hasBackgroundWork()).toBe(true)

    // Wake runs and finishes -> hasBackgroundWork becomes false.
    fake.emitNotification('session/update', {
      sessionId: fake.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Stopped.' } },
      _meta: { promptId: 'task-completed-bg-1' },
    })
    expect(adapter.hasBackgroundWork()).toBe(true)
    fake.emitNotification('_x.ai/session_notification', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'turn_completed',
        prompt_id: 'task-completed-bg-1',
        stop_reason: 'end_turn',
      },
    })
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(workStates).toEqual([true, false])
    expect(taskLists.at(-1)).toEqual([])

    // Start another background task and stop it explicitly.
    fake.emitNotification('_x.ai/task_backgrounded', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'task_backgrounded',
        task_id: 'bg-2',
        command: 'vite',
        description: 'vite server',
      },
    })
    expect(adapter.backgroundTasks()).toEqual([{ id: 'bg-2', description: 'vite server' }])
    await adapter.stopBackgroundTask('bg-2')
    expect(fake.requests).toContainEqual({
      method: '_x.ai/task/kill',
      params: { sessionId: fake.sessionId, taskId: 'bg-2', source: 'user' },
    })
    expect(adapter.backgroundTasks()).toEqual([])
    // Stopping an already-ended task is a no-op.
    await expect(adapter.stopBackgroundTask('bg-2')).resolves.toBeUndefined()

    // Start a third task, then dispose -> reports lost background task.
    fake.emitNotification('_x.ai/task_backgrounded', {
      sessionId: fake.sessionId,
      update: {
        sessionUpdate: 'task_backgrounded',
        task_id: 'bg-3',
        command: 'next dev',
        description: 'next dev server',
      },
    })
    await adapter.dispose()
    expect(lostReports).toEqual([['next dev server']])
    expect(adapter.hasBackgroundWork()).toBe(false)
  })
})

describe('S112: provider_session_missing classification on session/load', () => {
  it('tags ACP -32002 and Grok FS_NOT_FOUND / Path not found. only when workspace exists', async () => {
    const existing = tempWorkspace()
    const missingWorkspace = join(existing, 'does-not-exist')

    // 1. Standard ACP -32002 Resource not found.
    const rpc32002 = new FakeGrokAcpRpc()
    rpc32002.loadSessionError = new JsonRpcError(-32002, 'Resource not found')
    activeFakeRpc = rpc32002
    const a1 = new AcpAdapter('grok', GROK_LAUNCH)
    await expect(a1.resumeThread('acp-grok-gone-1', existing)).rejects.toMatchObject({
      code: 'provider_session_missing',
    })
    await a1.dispose()

    // 2. Grok -32603 FS_NOT_FOUND when workspace exists -> provider_session_missing.
    const rpcFs = new FakeGrokAcpRpc()
    rpcFs.loadSessionError = new JsonRpcError(-32603, 'Internal error', {
      code: 'FS_NOT_FOUND',
      message: 'Path not found.',
    })
    activeFakeRpc = rpcFs
    const a2 = new AcpAdapter('grok', GROK_LAUNCH)
    await expect(a2.resumeThread('acp-grok-gone-2', existing)).rejects.toMatchObject({
      code: 'provider_session_missing',
      message: 'Path not found.',
    })
    await a2.dispose()

    // 3. Grok -32603 "Path not found." when workspace itself does NOT exist -> NOT missing session.
    const rpcNoWs = new FakeGrokAcpRpc()
    rpcNoWs.loadSessionError = new JsonRpcError(-32603, 'Internal error', {
      code: 'FS_NOT_FOUND',
      message: 'Path not found.',
    })
    activeFakeRpc = rpcNoWs
    const a3 = new AcpAdapter('grok', GROK_LAUNCH)
    await expect(a3.resumeThread('acp-grok-gone-3', missingWorkspace)).rejects.not.toMatchObject({
      code: 'provider_session_missing',
    })
    await a3.dispose()

    // 4. Auth, permission, and config errors stay distinct.
    for (const err of [
      new JsonRpcError(-32000, 'Authentication required'),
      new JsonRpcError(-32603, 'Internal error', {
        http_status: 401,
        message: 'Unauthorized (401) from https://api.x.ai/v1: expired',
      }),
      new JsonRpcError(-32603, 'Internal error', {
        code: 'FS_PERMISSION_DENIED',
        message: 'Permission denied.',
      }),
      new JsonRpcError(-32603, 'Internal error', {
        message: 'Model "old" is no longer available.',
      }),
    ]) {
      const rpcOther = new FakeGrokAcpRpc()
      rpcOther.loadSessionError = err
      activeFakeRpc = rpcOther
      const aOther = new AcpAdapter('grok', GROK_LAUNCH)
      await expect(aOther.resumeThread('acp-grok-other', existing)).rejects.not.toMatchObject({
        code: 'provider_session_missing',
      })
      await aOther.dispose()
    }
  })

  it('also tags missing-session errors when relaunching for settings changes (#applySettings)', async () => {
    const first = new FakeGrokAcpRpc()
    const second = new FakeGrokAcpRpc()
    second.loadSessionError = new JsonRpcError(-32603, 'Internal error', {
      code: 'FS_NOT_FOUND',
      message: 'Path not found.',
    })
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
    const workspace = tempWorkspace()
    const thread = await adapter.startThread(workspace, { approval: 'full' })
    await expect(
      adapter.sendTurn(thread.id, 'Next turn with lower effort', [], { effort: 'low' }),
    ).rejects.toMatchObject({
      code: 'provider_session_missing',
      message: 'Path not found.',
    })
    await adapter.dispose()
  })
})
