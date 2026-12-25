import type { DomainEvent } from '@harness/contracts'
import type { JsonRpcValue } from '@harness/proc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'

const proc = vi.hoisted(() => ({ rpc: undefined as FakeCodexRpc | undefined }))

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      if (!proc.rpc) throw new Error('fake Codex RPC was not installed')
      return proc.rpc
    }
  },
}))

const THREAD = 'thread-1'
const TURN = 'turn-1'
const adapters: CodexAdapter[] = []

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
})

async function runningTurn(approval: 'ask' | 'full' = 'ask') {
  const rpc = new FakeCodexRpc((method) => {
    if (method === 'thread/start') return { thread: { id: THREAD }, model: 'fake-model' }
    if (method === 'turn/start') return { turn: { id: TURN } }
    return {}
  })
  proc.rpc = rpc
  const adapter = new CodexAdapter()
  adapters.push(adapter)
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  await adapter.start()
  const thread = await adapter.startThread('C:\\project', { approval })
  await adapter.sendTurn(thread.id, 'Work')
  return { adapter, rpc, events }
}

const command = (rpc: FakeCodexRpc, itemId: string, threadId = THREAD) =>
  rpc.emitServerRequest('item/commandExecution/requestApproval', {
    threadId,
    turnId: TURN,
    itemId,
    command: 'npm test',
  })

const settled = async (answer: Promise<JsonRpcValue>) => {
  let done = false
  void answer.then(() => (done = true))
  await new Promise((resolve) => setTimeout(resolve, 0))
  return done
}

describe('Codex: what an edit asks for', () => {
  it('names every file of the patch, the deleted and the moved ones too', async () => {
    const { rpc, events } = await runningTurn('ask')
    rpc.emitNotification('item/started', {
      threadId: THREAD,
      turnId: TURN,
      startedAtMs: 1,
      item: {
        type: 'fileChange',
        id: 'patch-1',
        status: 'inProgress',
        changes: [
          { path: 'a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n--- old\n+++ new\n' },
          { path: 'gone.ts', kind: { type: 'delete' }, diff: 'one\n' },
          { path: 'from.ts', kind: { type: 'update', move_path: 'to.ts' }, diff: '' },
        ],
      },
    })
    void rpc.emitServerRequest('item/fileChange/requestApproval', {
      threadId: THREAD,
      turnId: TURN,
      itemId: 'patch-1',
    })
    expect(events.find((event) => event.type === 'approval.requested')).toMatchObject({
      request: { kind: 'file_change', path: 'a.ts', reason: 'a.ts\ngone.ts\nfrom.ts\nto.ts' },
    })
  })
})

describe('Codex: a mode change while the turn runs', () => {
  it('allows what waits when Full access is chosen, and says the mode answered it', async () => {
    const { adapter, rpc, events } = await runningTurn('ask')
    const waiting = command(rpc, 'exec-1')
    expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(1)

    await adapter.setApproval('full')

    await expect(waiting).resolves.toEqual({ decision: 'accept' })
    expect(events.at(-1)).toEqual({
      type: 'approval.resolved',
      id: 'exec-1',
      by: 'mode',
      mode: 'full',
    })
  })

  it('answers later requests of the same turn by Full access, without a card', async () => {
    const { adapter, rpc, events } = await runningTurn('ask')
    await adapter.setApproval('full')
    await expect(command(rpc, 'exec-2')).resolves.toEqual({ decision: 'accept' })
    expect(events.some((event) => event.type === 'approval.requested')).toBe(false)
  })

  it('leaves a question to the person and a tool call of an MCP server waiting', async () => {
    const { adapter, rpc, events } = await runningTurn('ask')
    const question = rpc.emitServerRequest('item/tool/requestUserInput', {
      threadId: THREAD,
      turnId: TURN,
      itemId: 'ask-1',
      questions: [
        {
          id: 'kind',
          header: 'Kind',
          question: 'Which kind?',
          isOther: true,
          isSecret: false,
          options: null,
        },
      ],
      autoResolutionMs: null,
    })
    const mcp = rpc.emitServerRequest('mcpServer/elicitation/request', {
      threadId: THREAD,
      turnId: TURN,
      serverName: 'docs',
      mode: 'form',
      message: 'Allow the docs server to run tool "search"?',
      requestedSchema: { type: 'object', properties: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'search' },
    })
    const mcpAsked = events.some((event) => event.type === 'approval.requested')

    await adapter.setApproval('full')

    expect(await settled(question)).toBe(false)
    if (mcpAsked) expect(await settled(mcp)).toBe(false)
    expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
  })

  it.each(['ask', 'auto', 'auto-review'] as const)(
    'answers nothing when %s is chosen',
    async (mode) => {
      const { adapter, rpc, events } = await runningTurn('ask')
      const waiting = command(rpc, 'exec-1')
      await adapter.setApproval(mode)
      expect(await settled(waiting)).toBe(false)
      expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
    },
  )

  it('does not answer for another thread, a sub-agent of the chat included', async () => {
    const { adapter, rpc, events } = await runningTurn('ask')
    const child = command(rpc, 'exec-child', 'child-thread')
    await adapter.setApproval('full')
    expect(await settled(child)).toBe(false)
    expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
  })

  it('keeps a plan turn read-only: Full access allows nothing waiting or later', async () => {
    const rpc = new FakeCodexRpc((method) => {
      if (method === 'thread/start') return { thread: { id: THREAD }, model: 'fake-model' }
      if (method === 'turn/start') return { turn: { id: TURN } }
      return {}
    })
    proc.rpc = rpc
    const adapter = new CodexAdapter()
    adapters.push(adapter)
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    await adapter.start()
    const thread = await adapter.startThread('C:\\project', { approval: 'ask' })
    await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
    const waiting = command(rpc, 'exec-1')
    await adapter.setApproval('full')
    const later = command(rpc, 'exec-2')
    expect(await settled(waiting)).toBe(false)
    expect(await settled(later)).toBe(false)
    expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(2)
    expect(events.some((event) => event.type === 'approval.resolved')).toBe(false)
  })

  it('asks again after a stricter mode is chosen', async () => {
    const { adapter, rpc, events } = await runningTurn('ask')
    await adapter.setApproval('full')
    await adapter.setApproval('ask')
    const waiting = command(rpc, 'exec-3')
    expect(await settled(waiting)).toBe(false)
    expect(events.filter((event) => event.type === 'approval.requested')).toHaveLength(1)
  })
})
