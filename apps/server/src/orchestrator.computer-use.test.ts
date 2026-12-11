import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Capabilities, ComputerUseStatus, DomainEvent, ProviderId } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID } from './agent-tools-mcp.js'
import { ComputerUseAllowRefusedError } from './computer-use/broker.js'
import type { ComputerDriver } from './computer-use/driver.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { Store } from './store.js'

const CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: true,
  images: false,
}

class FakeSession implements AgentSession {
  readonly capabilities = CAPABILITIES
  interrupted = 0
  answered: string[] = []
  #listeners: Array<(event: DomainEvent) => void> = []
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(): Promise<string> {
    return 'turn-1'
  }
  async interrupt(): Promise<void> {
    this.interrupted += 1
  }
  respondToApproval(approvalId: string): void {
    this.answered.push(approvalId)
  }
  dispose(): void {}
  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A driver that answers from memory: no test here reads the real screen or moves anything. */
function fakeDriver(): ComputerDriver {
  return {
    screen: vi.fn(async () => ({ width: 1920, height: 1080 })),
    screenshot: vi.fn(async () => ({ png: 'iVBORw0KGgo=', screen: { width: 1920, height: 1080 } })),
    click: vi.fn(async () => {}),
    type: vi.fn(async () => {}),
    key: vi.fn(async () => {}),
    scroll: vi.fn(async () => {}),
    close: vi.fn(),
  }
}

function harness({ driver = fakeDriver() }: { driver?: ComputerDriver } = {}) {
  const store = new Store(':memory:')
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-computer-use-'))
  const sessions: FakeSession[] = []
  const started: StartOptions[] = []
  const events: Array<{ threadId: string; event: DomainEvent }> = []
  const statuses: ComputerUseStatus[] = []
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath, options) {
      started.push(options)
      const session = new FakeSession()
      sessions.push(session)
      return {
        thread: { id: `thread-${sessions.length}`, provider, workspacePath, createdAt: Date.now() },
        session,
      }
    },
    async listModels() {
      return []
    },
  })
  const orchestrator = new Orchestrator(store, {
    onEvent: (threadId, event) => events.push({ threadId, event }),
    agentTools: true,
    computerDriver: driver,
    onComputerUseChanged: (status) => statuses.push(status),
    onLog: () => {},
    onLogin: () => {},
    mcpConfig: new McpConfigStore(path.join(directory, 'mcp.json')),
    readCredential: (reference) => `secret:${reference}`,
    runtimeFor,
  })
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }),
    () => orchestrator.disposeAll(),
  )
  return { store, orchestrator, sessions, started, events, statuses, directory, driver }
}

/** One JSON-RPC call to the chat's agent tools, the way an engine makes it. */
async function rpc(options: StartOptions, method: string, params: Record<string, unknown>) {
  const server = options.mcpServers?.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)
  if (!server?.enabled || server.transport.type !== 'http') throw new Error('no agent tools')
  const header = server.transport.headers?.['Authorization']
  if (!header || typeof header === 'string' || header.source !== 'credential') {
    throw new Error('no credential header')
  }
  const response = await fetch(server.transport.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: options.mcpCredentials?.[header.credentialRef] ?? '',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return ((await response.json()) as { result: Record<string, unknown> }).result
}

const tool = async (options: StartOptions, name: string, args: Record<string, unknown> = {}) =>
  (await rpc(options, 'tools/call', { name, arguments: args })) as {
    content: Array<{ type: string; text?: string; data?: string }>
    isError?: true
  }

const listed = async (options: StartOptions) =>
  ((await rpc(options, 'tools/list', {})) as { tools: Array<{ name: string }> }).tools.map(
    (entry) => entry.name,
  )

const until = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 1_000 && !check(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  expect(check()).toBe(true)
}

const asks = (events: Array<{ threadId: string; event: DomainEvent }>) =>
  events.flatMap(({ threadId, event }) =>
    event.type === 'approval.requested' ? [{ threadId, ...event.request }] : [],
  )

async function runningChat(h: ReturnType<typeof harness>) {
  // Full access: computer use still asks, whatever the chat's access level.
  const chat = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
  const session = h.sessions.at(-1)!
  const options = h.started.at(-1)!
  session.emit({
    type: 'turn.started',
    turn: { id: 'turn-1', threadId: chat.id, status: 'running', createdAt: Date.now() },
  })
  return { chat, session, options }
}

describe('computer use in a chat', { timeout: 30_000 }, () => {
  it('is off until the user turns it on, and then offered to every chat', async () => {
    const h = harness()
    expect(h.orchestrator.computerUseStatus()).toEqual({
      available: true,
      enabled: false,
      controlling: [],
    })
    const { options } = await runningChat(h)
    expect(await listed(options)).not.toContain('computer_screenshot')
    const off = await tool(options, 'computer_screenshot')
    expect(off.isError).toBe(true)
    expect(off.content[0]!.text).toMatch(/Computer use is off/)

    expect(h.orchestrator.setComputerUseEnabled(true).enabled).toBe(true)
    expect(h.store.computerUseEnabled()).toBe(true)
    expect(h.statuses.at(-1)).toEqual({ available: true, enabled: true, controlling: [] })
    expect(await listed(options)).toEqual(
      expect.arrayContaining(['computer_screenshot', 'computer_click', 'computer_type']),
    )
  })

  it('asks in the chat before the first action, acts once allowed, and lets go when the turn ends', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session, options } = await runningChat(h)
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    const ask = asks(h.events)[0]!
    expect(ask).toMatchObject({ threadId: chat.id, kind: 'permissions' })
    // The chat shows that it waits for the user.
    expect(h.orchestrator.isTurnRunning(chat.id)).toBe(true)

    h.orchestrator.respondToApproval(chat.id, ask.id, 'approve', 'desktop')
    const answer = await shot
    expect(answer.isError).toBeUndefined()
    expect(answer.content[1]).toEqual({
      type: 'image',
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
    })
    // TasteCode's own question never reaches the agent.
    expect(session.answered).toEqual([])
    expect(h.events).toContainEqual({
      threadId: chat.id,
      event: { type: 'approval.resolved', id: ask.id },
    })
    expect(h.orchestrator.computerUseStatus().controlling).toEqual([
      { threadId: chat.id, since: expect.any(Number) },
    ])

    await tool(options, 'computer_click', { x: 10, y: 10 })
    expect(h.driver.click).toHaveBeenCalledWith(
      { x: 15, y: 15 },
      'left',
      1,
      expect.any(AbortSignal),
    )
    expect(asks(h.events)).toHaveLength(1)

    session.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    await until(() => h.orchestrator.computerUseStatus().controlling.length === 0)
    expect(h.statuses.at(-1)?.controlling).toEqual([])
  })

  it('Stop takes the computer back and stops the turn', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session, options } = await runningChat(h)
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[0]!.id, 'approve-session', 'desktop')
    await shot
    const status = h.orchestrator.stopComputerUse(chat.id)
    expect(status.controlling).toEqual([])
    await until(() => session.interrupted > 0)
  })

  it('lets only the computer allow it: a phone may say no, never allow', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session, options } = await runningChat(h)
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    const ask = asks(h.events)[0]!
    for (const decision of ['approve', 'approve-session'] as const) {
      expect(() => h.orchestrator.respondToApproval(chat.id, ask.id, decision, 'phone')).toThrow(
        ComputerUseAllowRefusedError,
      )
    }
    // The question stays open, nothing ran, and the agent was told nothing.
    expect(h.events).not.toContainEqual({
      threadId: chat.id,
      event: { type: 'approval.resolved', id: ask.id },
    })
    expect(h.driver.screenshot).not.toHaveBeenCalled()
    expect(session.answered).toEqual([])
    expect(h.orchestrator.computerUseStatus().controlling).toEqual([])

    h.orchestrator.respondToApproval(chat.id, ask.id, 'deny', 'phone')
    const answer = await shot
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toMatch(/did not allow/)
    expect(h.driver.screenshot).not.toHaveBeenCalled()
  })

  it('lets a phone stop the turn from the question', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session, options } = await runningChat(h)
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[0]!.id, 'abort', 'phone')
    expect((await shot).isError).toBe(true)
    await until(() => session.interrupted > 0)
    expect(h.driver.screenshot).not.toHaveBeenCalled()
  })

  it('asks again after a phone writes to a chat the computer allowed "Always"', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, options } = await runningChat(h)
    const first = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[0]!.id, 'approve-session', 'desktop')
    await first
    await tool(options, 'computer_key', { keys: 'Enter' })
    expect(asks(h.events)).toHaveLength(1)

    h.orchestrator.withdrawComputerUse(chat.id)
    const typed = tool(options, 'computer_type', { text: 'hi' })
    await until(() => asks(h.events).length === 2)
    const again = asks(h.events)[1]!
    expect(() =>
      h.orchestrator.respondToApproval(chat.id, again.id, 'approve-session', 'phone'),
    ).toThrow(ComputerUseAllowRefusedError)
    expect(h.driver.type).not.toHaveBeenCalled()
    h.orchestrator.respondToApproval(chat.id, again.id, 'approve', 'desktop')
    expect((await typed).isError).toBeUndefined()
    expect(h.driver.type).toHaveBeenCalledWith('hi', expect.any(AbortSignal))
  })

  it('leaves the agent its own approvals', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session } = await runningChat(h)
    h.orchestrator.respondToApproval(chat.id, 'agent-approval-7', 'approve', 'phone')
    expect(session.answered).toEqual(['agent-approval-7'])
  })

  it('is not available where there is no driver', async () => {
    const store = new Store(':memory:')
    store.setComputerUseEnabled(true)
    const orchestrator = new Orchestrator(store, {
      onEvent: () => {},
      agentTools: true,
      onLog: () => {},
      onLogin: () => {},
    })
    cleanups.push(() => orchestrator.disposeAll())
    expect(orchestrator.computerUseStatus()).toEqual({
      available: false,
      enabled: true,
      controlling: [],
    })
  })
})
