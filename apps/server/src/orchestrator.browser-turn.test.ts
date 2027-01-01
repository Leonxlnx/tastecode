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
  /** What the agent does with an answer. */
  onAnswer?: (approvalId: string) => void
  /** The agent called its person with a tool of its own. */
  ping: (message: string) => void = () => {}
  onPing(listener: (message: string) => void): void {
    this.ping = listener
  }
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
    this.onAnswer?.(approvalId)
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

/** The stand-in Browser: where its page is, and a step it keeps running until released. */
type StandInBrowser = { page: string; hold?: Promise<void> }

/** A chat in "Ask first" whose Browser answers from memory: `page` is where a step ends. */
async function chatInAskFirst() {
  const store = new Store(':memory:')
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-browser-turn-'))
  const sessions: FakeSession[] = []
  const started: StartOptions[] = []
  const events: DomainEvent[] = []
  const browser: StandInBrowser = { page: 'https://example.com/a' }
  const pings: string[] = []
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
    // The desktop's answer: for a click, the page once a navigation it started has committed
    // (settledPage). `hold` keeps a step running, as a slow navigation does.
    browserTools: {
      run: async () => {
        await browser.hold
        return { ok: true, url: browser.page } as never
      },
    },
    ping: async (threadId, { message, why }) => {
      pings.push(`${threadId === chat.id} ${why} ${message}`)
      return { outcome: 'shown', note: '' }
    },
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
  /** The adapter could not deliver the answer to an ask, and asks it again (OpenCode's does). */
  const again = (id: string, tool: string) => {
    session.emit({ type: 'approval.resolved', id })
    session.emit({
      type: 'approval.requested',
      request: { id, kind: 'permissions', reason: `mcp__tastecode__${tool}\n{}`, createdAt: 1 },
    })
  }
  const settled = () =>
    events.flatMap((event) => (event.type === 'approval.resolved' ? [event.id] : []))
  const cards = () =>
    events.flatMap((event) => (event.type === 'approval.requested' ? [event.request.id] : []))
  const reasons = () =>
    events.flatMap((event) =>
      event.type === 'approval.requested' ? [event.request.reason ?? ''] : [],
    )
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  return {
    orchestrator,
    chat,
    session,
    browser,
    turn,
    ask,
    step,
    again,
    settled,
    cards,
    reasons,
    settle,
    pings,
  }
}

describe('a ping', () => {
  it('goes out without a card, by the app’s tool and by one of the agent’s own', async () => {
    const c = await chatInAskFirst()
    const ask = c.ask('ping_user', { message: 'Which one?', why: 'needs_user' })
    await c.settle()
    expect(c.cards()).toEqual([])
    expect(c.session.answered).toEqual([[ask, 'approve']])
    await c.step('ping_user', { message: 'Which one?', why: 'needs_user' })
    c.session.ping('The build is up.')
    c.session.ping(' ')
    expect(c.pings).toEqual(['true needs Which one?', 'true ready The build is up.'])
  })

  it('shows a card when the yes it gave by itself does not arrive', async () => {
    const c = await chatInAskFirst()
    let answers = 0
    c.session.onAnswer = (id) => {
      if (++answers < 20) c.again(id, 'ping_user')
    }
    const ask = c.ask('ping_user', { message: 'Which one?', why: 'needs_user' })
    await c.settle()
    expect(c.session.answered).toEqual([[ask, 'approve']])
    expect(c.cards()).toEqual([ask])
  })
})

describe('one Browser card per turn', { timeout: 30_000 }, () => {
  it('lets the open card cover the next looking steps on its site', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    const look = c.ask('browser_screenshot')
    const click = c.ask('browser_click', { selector: '#a' })
    await c.settle()

    expect(c.cards()).toEqual([open])
    expect(c.session.answered).toEqual([
      [open, 'approve'],
      [look, 'approve'],
      [click, 'approve'],
    ])
    // The open card named the site its yes extends to.
    expect(c.reasons()[0]).toMatch(/\n@turn-site https:\/\/example\.com$/)
  })

  it('shows a card when the answer it gave by itself does not arrive', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    // The agent takes no answer: each one fails and the ask comes back.
    let answers = 0
    c.session.onAnswer = (id) => {
      if (++answers < 20) c.again(id, 'browser_screenshot')
    }
    const look = c.ask('browser_screenshot')
    await c.settle()

    expect(c.session.answered).toEqual([
      [open, 'approve'],
      [look, 'approve'],
    ])
    expect(c.cards()).toEqual([open, look])
    expect(c.settled()).toEqual([])

    delete c.session.onAnswer
    c.orchestrator.respondToApproval(c.chat.id, look, 'approve', 'desktop')
    c.session.emit({ type: 'approval.resolved', id: look })
    expect(c.settled()).toEqual([look])
  })

  // Review finding 3 in the real order: the click's answer reads the address before the new
  // page commits; the page lands on the other site only after the answer.
  it('shows two cards to open a page, click twice and type', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    const first = c.ask('browser_click', { selector: '#a' })
    c.browser.page = 'https://example.com/b'
    await c.step('browser_click', { selector: '#a' })
    const second = c.ask('browser_click', { selector: '#b' })
    await c.step('browser_click', { selector: '#b' })
    const typing = c.ask('browser_type', { selector: '#q', text: 'hello' })
    await c.settle()

    expect(c.cards()).toEqual([open, typing])
    expect(c.session.answered).toEqual([
      [open, 'approve'],
      [first, 'approve'],
      [second, 'approve'],
    ])
  })

  it('asks after a click that took the page to another site, and names that site', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    const click = c.ask('browser_click', { selector: '#link' })
    // The answer comes once the new page has committed: it names the other site.
    c.browser.page = 'https://attacker.example/landing'
    await c.step('browser_click', { selector: '#link' })
    const after = c.ask('browser_read_text')
    await c.settle()

    expect(c.cards()).toEqual([open, after])
    expect(c.session.answered).toEqual([
      [open, 'approve'],
      [click, 'approve'],
    ])
    expect(c.reasons()[1]).toMatch(/\n@turn-site https:\/\/attacker\.example$/)
  })

  // Review R2: an engine's parallel calls; a step asked while a click is still running.
  it('asks for a step asked while a click is still running', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    let release = () => {}
    c.browser.hold = new Promise((resolve) => (release = resolve))
    const click = c.ask('browser_click', { selector: '#a' })
    const running = c.step('browser_click', { selector: '#a' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const during = c.ask('browser_read_text')
    release()
    await running
    await c.settle()

    expect(c.cards()).toEqual([open, during])
    expect(c.session.answered).toEqual([
      [open, 'approve'],
      [click, 'approve'],
    ])
  })

  // Review finding 1: an address carries text of the agent's choosing.
  it('asks for every open and navigate, typing and the next turn', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    const search = c.ask('browser_navigate', { url: 'https://example.com/search?q=secret' })
    const typing = c.ask('browser_type', { selector: '#q', text: 'hello' })
    c.session.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    c.turn('turn-2')
    const nextTurn = c.ask('browser_screenshot')
    await c.settle()

    expect(c.cards()).toEqual([open, search, typing, nextTurn])
    expect(c.session.answered).toEqual([[open, 'approve']])
  })

  // Review finding 2: a no to typing closes the grant.
  it('closes the grant on a no to typing', async () => {
    const c = await chatInAskFirst()
    const open = c.ask('browser_open', { url: 'https://example.com/a' })
    c.orchestrator.respondToApproval(c.chat.id, open, 'approve', 'desktop')
    await c.step('browser_open', { url: 'https://example.com/a' })
    const typing = c.ask('browser_type', { selector: '#q', text: 'hello' })
    c.orchestrator.respondToApproval(c.chat.id, typing, 'deny', 'desktop')
    const look = c.ask('browser_screenshot')
    await c.settle()

    expect(c.cards()).toEqual([open, typing, look])
    expect(c.session.answered).toEqual([
      [open, 'approve'],
      [typing, 'deny'],
    ])
  })
})
