import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type {
  ModelInfo,
  SDKControlInitializeResponse,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { DomainEvent, Item } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { CLAUDE_CAPABILITIES, ClaudeCodeAdapter, PLAN_HANDED_OVER } from './adapter.js'
import type { ClaudeQueryFactory, ClaudeQueryRuntime } from './sdk-runtime.js'

/** A real plan turn and the turn that built it (claude 2.1.332, `claude -p` stream-json). */
const FRAMES = readFileSync(
  new URL('./fixtures/plan-mode-claude-2.1.332.jsonl', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { dir: 'in' | 'out'; frame: Record<string, unknown> })

/** What Claude sent in the first (plan) turn, up to and including its result. */
const PLAN_TURN = (() => {
  const end = FRAMES.findIndex(({ dir, frame }) => dir === 'in' && frame['type'] === 'result')
  return FRAMES.slice(0, end + 1)
    .filter(({ dir, frame }) => dir === 'in' && frame['type'] !== 'control_request')
    .map(({ frame }) => frame as unknown as SDKMessage)
})()

const EXIT_PLAN = FRAMES.find(
  ({ frame }) =>
    frame['type'] === 'control_request' &&
    (frame['request'] as { tool_name?: string }).tool_name === 'ExitPlanMode',
)!.frame['request'] as { input: Record<string, unknown>; tool_use_id: string }

class FakeQuery implements ClaudeQueryRuntime {
  readonly #messages: SDKMessage[] = []
  readonly #waiters: Array<(value: IteratorResult<SDKMessage>) => void> = []
  readonly permissionModes: string[] = []
  closed = false
  emitMessage(message: SDKMessage): void {
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: message, done: false })
    else this.#messages.push(message)
  }
  close(): void {
    this.closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }
  async interrupt() {
    return undefined
  }
  async setModel(): Promise<void> {}
  async setPermissionMode(mode: Parameters<ClaudeQueryRuntime['setPermissionMode']>[0]) {
    this.permissionModes.push(mode)
  }
  async supportedModels(): Promise<ModelInfo[]> {
    return []
  }
  async mcpServerStatus() {
    return []
  }
  async supportedCommands() {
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
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
    }
  }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

async function session(approval: 'ask' | 'full' = 'ask', environment?: NodeJS.ProcessEnv) {
  const queries: FakeQuery[] = []
  const inputs: Parameters<ClaudeQueryFactory>[0][] = []
  const createQuery: ClaudeQueryFactory = (input) => {
    inputs.push(input)
    const query = new FakeQuery()
    queries.push(query)
    return query
  }
  const adapter = new ClaudeCodeAdapter({ createQuery, ...(environment ? { environment } : {}) })
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  const thread = await adapter.startThread('/repo', { approval })
  const ask = (tool: string, input: Record<string, unknown>, toolUseID: string) =>
    inputs[0]!.options.canUseTool!(tool, input, {
      signal: new AbortController().signal,
      toolUseID,
      requestId: `request-${toolUseID}`,
    })
  return { adapter, events, thread, query: queries[0]!, ask }
}

const finalItems = (events: DomainEvent[]) => {
  const items = new Map<string, Item>()
  for (const event of events)
    if (event.type === 'item.started' || event.type === 'item.completed')
      items.set(event.item.id, event.item)
  return [...items.values()]
}

describe('Claude Code plan mode', () => {
  it('declares its own plan mode', () => {
    expect(CLAUDE_CAPABILITIES.plan).toBe('native')
  })

  it('runs a plan turn in plan mode and the next turn in the access level again', async () => {
    const { adapter, thread, query } = await session('ask')
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    expect(query.permissionModes).toEqual(['plan'])
    for (const message of PLAN_TURN) query.emitMessage(message)
    await tick()
    await adapter.sendTurn(thread.id, 'Build it')
    expect(query.permissionModes).toEqual(['plan', 'default'])
    await adapter.dispose()
  })

  it('stays in plan mode across plan turns without asking again', async () => {
    const { adapter, thread, query } = await session('ask')
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    for (const message of PLAN_TURN) query.emitMessage(message)
    await tick()
    await adapter.sendTurn(thread.id, 'Cover the tests too', [], { plan: true })
    expect(query.permissionModes).toEqual(['plan'])
    await adapter.dispose()
  })

  it('shows the plan ExitPlanMode carries as a plan, not as a failed tool call', async () => {
    const { adapter, thread, query, events } = await session('ask')
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    for (const message of PLAN_TURN) query.emitMessage(message)
    await tick()
    const plans = finalItems(events).filter((item) => item.type === 'plan')
    expect(plans).toEqual([
      expect.objectContaining({
        type: 'plan',
        status: 'completed',
        text: EXIT_PLAN.input['plan'],
      }),
    ])
    expect(plans[0]!.text).toMatch(/^# Plan: Add a hello README\.md/)
    expect(events.some((event) => event.type === 'turn.completed')).toBe(true)
    await adapter.dispose()
  })

  it('takes the plan from the permission request when the call itself carries none', async () => {
    // Through the SDK, claude 2.1.332 streamed the call as `ExitPlanMode {}` and put the plan
    // only on its permission request (seen in the end-to-end run of 2026-12-11).
    const { adapter, thread, query, events, ask } = await session('ask')
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    const at = PLAN_TURN.findIndex((message) =>
      JSON.stringify(message).includes('"name":"ExitPlanMode"'),
    )
    const empty = structuredClone(PLAN_TURN[at]) as unknown as {
      message: { content: Array<{ name?: string; input?: object }> }
    }
    for (const block of empty.message.content) if (block.name === 'ExitPlanMode') block.input = {}
    expect(JSON.stringify(empty)).toContain('"name":"ExitPlanMode","input":{}')
    for (const message of [...PLAN_TURN.slice(0, at), empty as unknown as SDKMessage])
      query.emitMessage(message)
    await tick()
    await ask('ExitPlanMode', EXIT_PLAN.input, EXIT_PLAN.tool_use_id)
    for (const message of PLAN_TURN.slice(at + 1)) query.emitMessage(message)
    await tick()
    const plans = finalItems(events).filter((item) => item.type === 'plan')
    expect(plans).toEqual([
      expect.objectContaining({ status: 'completed', text: EXIT_PLAN.input['plan'] }),
    ])
    await adapter.dispose()
  })

  it('keeps plan mode on by refusing ExitPlanMode in a plan turn, with no approval card', async () => {
    const { adapter, thread, events, ask } = await session('full')
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    await expect(ask('ExitPlanMode', EXIT_PLAN.input, EXIT_PLAN.tool_use_id)).resolves.toEqual({
      behavior: 'deny',
      message: PLAN_HANDED_OVER,
      toolUseID: EXIT_PLAN.tool_use_id,
    })
    expect(events.some((event) => event.type === 'approval.requested')).toBe(false)
    await adapter.dispose()
  })

  it('leaves ExitPlanMode to the access level outside a plan turn', async () => {
    const { adapter, thread, ask } = await session('full')
    await adapter.sendTurn(thread.id, 'Work')
    await expect(ask('ExitPlanMode', EXIT_PLAN.input, 'own')).resolves.toMatchObject({
      behavior: 'allow',
    })
    await adapter.dispose()
  })

  it('holds an access level change made in plan mode until plan mode ends', async () => {
    const { adapter, thread, query } = await session('ask')
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    for (const message of PLAN_TURN) query.emitMessage(message)
    await tick()
    await adapter.setApproval('auto')
    expect(query.permissionModes).toEqual(['plan'])
    await adapter.sendTurn(thread.id, 'Build it')
    expect(query.permissionModes).toEqual(['plan', 'acceptEdits'])
    await adapter.dispose()
  })

  it('keeps a plan turn read-only when Full access is chosen: nothing waiting or later is allowed', async () => {
    const { adapter, thread, events, ask } = await session('ask')
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    let settled = false
    void ask('Bash', { command: 'rm -rf dist' }, 'tool-1').then(() => (settled = true))
    await adapter.setApproval('full')
    void ask('Bash', { command: 'npm publish' }, 'tool-2')
    await tick()
    expect(settled).toBe(false)
    expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(2)
    expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
    await adapter.dispose()
  })

  it('tells its own plan file as the plan, not as an edit, and shows no ToolSearch step', async () => {
    // The capture wrote the plan to C:\Users\dev\.claude\plans; here that is a folder of
    // this machine, so the account folder is the one the adapter runs with.
    const config = path.join(tmpdir(), 'claude-account')
    const was = JSON.stringify('C:\\Users\\dev\\.claude\\plans\\').slice(1, -1)
    // The whole folder with its separators, so a macOS path has no backslash in it.
    const now = JSON.stringify(path.join(config, 'plans') + path.sep).slice(1, -1)
    const turn = JSON.parse(JSON.stringify(PLAN_TURN).split(was).join(now)) as SDKMessage[]
    const { adapter, thread, query, events } = await session('ask', { CLAUDE_CONFIG_DIR: config })
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    for (const message of turn) query.emitMessage(message)
    await tick()
    const items = finalItems(events)
    expect(items.filter((item) => item.type === 'file_change')).toEqual([])
    const plan = items.find((item) => item.text?.startsWith('plan_file'))
    expect(plan).toMatchObject({ type: 'tool_call', status: 'completed' })
    expect(plan!.text).toContain(JSON.stringify(path.join(config, 'plans')).slice(1, -1))
    expect(plan!.text).toContain('# Plan: Add a hello README.md')
    expect(items.some((item) => item.text?.startsWith('ToolSearch'))).toBe(false)
    await adapter.dispose()
  })
})
