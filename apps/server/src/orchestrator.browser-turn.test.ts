import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, Capabilities, DomainEvent, ProviderId } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID } from './agent-tools-mcp.js'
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
  answered: Array<[string, string]> = []
  #listeners: Array<(event: DomainEvent) => void> = []
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(): Promise<string> {
    return 'turn-1'
  }
  async interrupt(): Promise<void> {}
  respondToApproval(approvalId: string, decision: string): void {
    this.answered.push([approvalId, decision])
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

/** A chat in "Ask first" whose Browser answers from memory: `page` is where a step ends. */
async function chatInAskFirst() {
  const store = new Store(':memory:')
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-browser-turn-'))
  const sessions: FakeSession[] = []
  const started: StartOptions[] = []
  const events: DomainEvent[] = []
  const browser = { page: 'https://example.com/a' }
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
    async resume(threadId, workspacePath, options) {
      started.push(options)
      const session = new FakeSession()
      sessions.push(session)
      return { thread: { id: threadId, provider, workspacePath, createdAt: Date.now() }, session }
    },
    async listModels() {
      return []
    },
  })
  const orchestrator = new Orchestrator(store, {
    onEvent: (_threadId, event) => events.push(event),
    agentTools: true,
    browserTools: { run: async () => ({ ok: true, url: browser.page }) as never },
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
  const chat = await orchestrator.startThread('claude-code', directory, { approval: 'ask' })
  const session = sessions.at(-1)!
  const options = started.at(-1)!
  const turn = (id: string) =>
    session.emit({
      type: 'turn.started',
      turn: { id, threadId: chat.id, status: 'running', createdAt: Date.now() },
    })
  turn('turn-1')
  let n = 0
  /** The agent asks before a Browser step, as Claude Code's asks name their call. */
  const ask = (tool: string, args: Record<string, unknown> = {}) => {
    const request: ApprovalRequest = {
      id: `ask-${++n}`,
      kind: 'permissions',
      reason: `mcp__tastecode__${tool}\n${JSON.stringify(args)}`,
      createdAt: Date.now(),
    }
    session.emit({ type: 'approval.requested', request })
    return request.id
  }
  /** The step itself, through the chat's agent tools, after the ask was answered. */
  const step = async (name: string, args: Record<string, unknown> = {}) => {
    const server = options.mcpServers?.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)
    if (!server?.enabled || server.transport.type !== 'http') throw new Error('no agent tools')
    const header = server.transport.headers?.['Authorization']
    if (!header || typeof header === 'string' || header.source !== 'credential')
      throw new Error('no credential header')
    await fetch(server.transport.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: options.mcpCredentials?.[header.credentialRef] ?? '',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
  }
  const cards = () =>
    events.flatMap((event) => (event.type === 'approval.requested' ? [event.request.id] : []))
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  return { orchestrator, chat, session, browser, turn, ask, step, cards, settle }
}

describe('one Browser card per turn', { timeout: 30_000 }, () => {
  it('shows one card to open a page and click twice', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    const first = c.ask('browser_click', { selector: '#a' })
    const second = c.ask('browser_click', { selector: '#b' })
    await c.settle()

    expect(c.cards()).toEqual([open])
    expect(c.session.answered).toEqual([
      [open, 'approve'],
      [first, 'approve'],
      [second, 'approve'],
    ])
  })

  it('asks again for typing, on another site and in the next turn', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    const typing = c.ask('browser_type', { selector: '#q', text: 'hello' })
    const away = c.ask('browser_navigate', { url: 'https://other.example/' })
    c.browser.page = 'https://other.example/landing'
    await c.step('browser_click', { selector: '#link' })
    const afterLink = c.ask('browser_click', { selector: '#c' })
    c.session.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    c.turn('turn-2')
    c.browser.page = 'https://example.com/a'
    await c.step('browser_screenshot')
    const nextTurn = c.ask('browser_click', { selector: '#a' })
    await c.settle()

    expect(c.cards()).toEqual([open, typing, away, afterLink, nextTurn])
    expect(c.session.answered).toEqual([[open, 'approve']])
  })

  it('opens nothing when the first card is denied', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'deny', 'desktop')
    await c.step('browser_screenshot')
    const click = c.ask('browser_click', { selector: '#a' })
    await c.settle()

    expect(c.cards()).toEqual([open, click])
    expect(c.session.answered).toEqual([[open, 'deny']])
  })
})
