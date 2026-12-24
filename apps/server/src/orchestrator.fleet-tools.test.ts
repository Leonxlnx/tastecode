import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Capabilities, DomainEvent } from '@harness/contracts'
import type { AgentSession, StartOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID, type FleetToolsBroker } from './agent-tools-mcp.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { Store } from './store.js'

class FakeSession implements AgentSession {
  readonly capabilities: Capabilities = {
    steer: false,
    fork: false,
    interrupt: true,
    reasoningItems: false,
    approvals: true,
    images: false,
  }
  #listeners: Array<(event: DomainEvent) => void> = []
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(): Promise<string> {
    return 'turn-1'
  }
  async interrupt(): Promise<void> {}
  respondToApproval(): void {}
  dispose(): void {}
  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function runningChat(fleetTools?: FleetToolsBroker) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-fleet-tools-'))
  const session = new FakeSession()
  let started: StartOptions = {}
  const orchestrator = new Orchestrator(new Store(':memory:'), {
    onEvent: () => {},
    agentTools: true,
    ...(fleetTools ? { fleetTools } : {}),
    onLog: () => {},
    onLogin: () => {},
    mcpConfig: new McpConfigStore(path.join(directory, 'mcp.json')),
    readCredential: () => 'secret',
    runtimeFor: (provider) => ({
      async start(workspacePath, options) {
        started = options
        return {
          thread: { id: 'chat', provider, workspacePath, createdAt: Date.now() },
          session,
        }
      },
      async listModels() {
        return []
      },
    }),
  })
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }),
    () => orchestrator.disposeAll(),
  )
  const chat = await orchestrator.startThread('codex', directory, { approval: 'full' })
  const server = started.mcpServers?.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)
  if (!server?.enabled || server.transport.type !== 'http') throw new Error('no agent tools')
  const { url, headers } = server.transport
  const header = headers?.['Authorization']
  if (typeof header === 'string' || header?.source !== 'credential')
    throw new Error('no credential header')
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: started.mcpCredentials?.[header.credentialRef] ?? '',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return ((await response.json()) as { result: Record<string, unknown> }).result
  }
  return {
    chat,
    session,
    names: async () =>
      ((await rpc('tools/list')) as { tools: Array<{ name: string }> }).tools.map(
        (entry) => entry.name,
      ),
    call: async (name: string, args: Record<string, unknown> = {}) =>
      (await rpc('tools/call', { name, arguments: args })) as {
        content: Array<{ text: string }>
        isError?: true
      },
  }
}

it('offers a chat no device tools without a fleet', async () => {
  expect(await (await runningChat()).names()).not.toContain('run_on_device')
})

it("holds devices back while one of the engine's own sub-agents runs", async () => {
  const fleet = {
    offered: vi.fn(() => true),
    list: vi.fn(async () => ({ devices: [] })),
    run: vi.fn(async () => ({ run_id: 'run-1' })),
    runs: vi.fn(async () => ({ runs: [] })),
  }
  const { chat, session, names, call } = await runningChat(fleet)
  expect(await names()).toContain('run_on_device')
  const spawn = {
    id: 'call-agent-1',
    turnId: 'turn-1',
    type: 'tool_call' as const,
    createdAt: Date.now(),
  }
  session.emit({
    type: 'turn.started',
    turn: { id: 'turn-1', threadId: chat.id, status: 'running', createdAt: Date.now() },
  })
  session.emit({
    type: 'item.started',
    item: { ...spawn, status: 'started', subagent: { id: 'sub-1', state: 'running' } },
  })
  for (const name of ['list_devices', 'run_on_device', 'device_runs']) {
    const refused = await call(name, name === 'run_on_device' ? { target_id: 't' } : {})
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toContain('sub-agent of this chat is running')
  }
  expect(fleet.run).not.toHaveBeenCalled()
  session.emit({
    type: 'item.completed',
    item: { ...spawn, status: 'completed', subagent: { id: 'sub-1', state: 'completed' } },
  })
  expect((await call('run_on_device', { target_id: 't' })).isError).toBeUndefined()
  expect(fleet.run).toHaveBeenCalledWith({ threadId: chat.id }, { target_id: 't' })
})
