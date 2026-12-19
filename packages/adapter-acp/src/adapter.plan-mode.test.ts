import type { DomainEvent } from '@harness/contracts'
import type {
  JsonRpcRequestOptions,
  JsonRpcValue,
  ParsedJsonRpcRequestOptions,
  ServerRequestHandler,
} from '@harness/proc'
import { describe, expect, it, vi } from 'vitest'
import { AcpAdapter, type AcpLaunchOptions, type AcpRpc } from './adapter.js'
import type { ToolKind } from './protocol.js'

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      if (!rpc) throw new Error('fake ACP RPC was not installed')
      return rpc
    }
  },
}))

/** Permission requests as `grok agent stdio` 1.0.106 sends them before an edit. */
class FakeAcpRpc implements AcpRpc {
  #onServerRequest: ServerRequestHandler = (_method, _params, respond) => respond(null)
  #resolvePrompt: ((result: JsonRpcValue) => void) | undefined
  onStderr(): void {}
  onNotification(): void {}
  onServerRequest(handler: ServerRequestHandler): void {
    this.#onServerRequest = handler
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
    _params: unknown = {},
    options: JsonRpcRequestOptions | ParsedJsonRpcRequestOptions<Result> = {},
  ): Promise<JsonRpcValue | undefined | Result> {
    const parse = (value: JsonRpcValue) =>
      'result' in options ? options.result.parse(value) : value
    if (method === 'initialize')
      return Promise.resolve(parse({ protocolVersion: 1, agentCapabilities: {} }))
    if (method === 'session/new') return Promise.resolve(parse({ sessionId: 'sess-1' }))
    if (method === 'session/prompt')
      return new Promise<JsonRpcValue>((resolve) => (this.#resolvePrompt = resolve)).then(parse)
    return Promise.resolve(parse({}))
  }
  notify(): void {}
  dispose(): void {}
  endPrompt(): void {
    this.#resolvePrompt?.({ stopReason: 'end_turn' })
    this.#resolvePrompt = undefined
  }
  requestPermission(kind: ToolKind, toolCallId: string): Promise<JsonRpcValue> {
    return new Promise((resolve) =>
      this.#onServerRequest(
        'session/request_permission',
        {
          sessionId: 'sess-1',
          toolCall: { toolCallId, title: `${kind} something`, kind },
          options: [
            { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
            { optionId: 'always', kind: 'allow_always', name: 'Always' },
            { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
          ],
        },
        resolve,
      ),
    )
  }
}

let rpc: FakeAcpRpc | undefined

const LAUNCH: AcpLaunchOptions = { name: 'Grok', command: 'grok', provider: 'grok' }

async function started(approval: 'ask' | 'auto' | 'full', launch: AcpLaunchOptions) {
  rpc = new FakeAcpRpc()
  const adapter = new AcpAdapter('grok', launch)
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  await adapter.startThread('C:\\repo', { approval })
  return { adapter, events, rpc }
}

const selected = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } })
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('ACP plan turns', () => {
  it('can plan only where the launch says the agent asks before every write', async () => {
    const plain = await started('ask', LAUNCH)
    expect(plain.adapter.capabilities.plan).toBeUndefined()
    await expect(
      plain.adapter.sendTurn('acp-grok-sess-1', 'Plan', [], { plan: true }),
    ).rejects.toThrow('Grok has no plan mode here')
    await plain.adapter.dispose()
    const planning = await started('ask', { ...LAUNCH, plan: 'instructed' })
    expect(planning.adapter.capabilities.plan).toBe('instructed')
    await planning.adapter.dispose()
  })

  it('runs a plan turn read-only even with full access: edits refused, commands asked', async () => {
    const { adapter, events, rpc } = await started('full', { ...LAUNCH, plan: 'instructed' })
    await adapter.sendTurn('acp-grok-sess-1', 'Plan it', [], { plan: true })
    await expect(rpc.requestPermission('read', 'read-1')).resolves.toEqual(selected('allow'))
    await expect(rpc.requestPermission('edit', 'edit-1')).resolves.toEqual(selected('deny'))
    await expect(rpc.requestPermission('delete', 'delete-1')).resolves.toEqual(selected('deny'))
    const command = rpc.requestPermission('execute', 'run-1')
    await tick()
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'approval.requested',
        request: expect.objectContaining({ id: 'run-1', kind: 'command' }),
      }),
    )
    adapter.respondToApproval('run-1', 'deny')
    await expect(command).resolves.toEqual(selected('deny'))
    await adapter.dispose()
  })

  it('answers with the access level again once a turn leaves plan mode', async () => {
    const { adapter, rpc } = await started('full', { ...LAUNCH, plan: 'instructed' })
    await adapter.sendTurn('acp-grok-sess-1', 'Plan it', [], { plan: true })
    rpc.endPrompt()
    await tick()
    await adapter.sendTurn('acp-grok-sess-1', 'Build it')
    await expect(rpc.requestPermission('edit', 'edit-2')).resolves.toEqual(selected('allow'))
    await expect(rpc.requestPermission('execute', 'run-2')).resolves.toEqual(selected('allow'))
    await adapter.dispose()
  })
})

describe('ACP: a mode change while requests wait', () => {
  const resolved = (events: DomainEvent[]) =>
    events.filter((event) => event.type === 'approval.resolved')

  it('allows what the new mode would not have shown, and says the mode answered it', async () => {
    const { adapter, events, rpc } = await started('ask', LAUNCH)
    await adapter.sendTurn('acp-grok-sess-1', 'Work')
    const search = rpc.requestPermission('search', 'search-1')
    const run = rpc.requestPermission('execute', 'run-1')
    await tick()
    expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(2)

    // Auto-approve lets a search through, but still asks before a command.
    await adapter.setApproval('auto')
    await expect(search).resolves.toEqual(selected('allow'))
    expect(resolved(events)).toEqual([
      { type: 'approval.resolved', id: 'search-1', by: 'mode', mode: 'auto' },
    ])

    await adapter.setApproval('full')
    await expect(run).resolves.toEqual(selected('allow'))
    expect(resolved(events).at(-1)).toEqual({
      type: 'approval.resolved',
      id: 'run-1',
      by: 'mode',
      mode: 'full',
    })
    await adapter.dispose()
  })

  it('answers nothing on a stricter mode, and asks again from the next request on', async () => {
    const { adapter, events, rpc } = await started('auto', LAUNCH)
    await adapter.sendTurn('acp-grok-sess-1', 'Work')
    await expect(rpc.requestPermission('read', 'read-1')).resolves.toEqual(selected('allow'))
    const run = rpc.requestPermission('execute', 'run-1')
    await adapter.setApproval('ask')
    const read = rpc.requestPermission('read', 'read-2')
    await tick()
    expect(resolved(events)).toEqual([])
    expect(
      events.flatMap((event) => (event.type === 'approval.requested' ? [event.request.id] : [])),
    ).toEqual(['run-1', 'read-2'])
    adapter.respondToApproval('run-1', 'deny')
    adapter.respondToApproval('read-2', 'deny')
    await expect(run).resolves.toEqual(selected('deny'))
    await expect(read).resolves.toEqual(selected('deny'))
    await adapter.dispose()
  })

  it('keeps a plan turn read-only: a waiting command is not allowed by Full access', async () => {
    const { adapter, events, rpc } = await started('ask', { ...LAUNCH, plan: 'instructed' })
    await adapter.sendTurn('acp-grok-sess-1', 'Plan it', [], { plan: true })
    void rpc.requestPermission('execute', 'run-1')
    await tick()
    await adapter.setApproval('full')
    await tick()
    expect(resolved(events)).toEqual([])
    await adapter.dispose()
  })
})
