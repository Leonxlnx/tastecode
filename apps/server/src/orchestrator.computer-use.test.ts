import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Capabilities, ComputerUseStatus, DomainEvent, ProviderId } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID } from './agent-tools-mcp.js'
import { COMPUTER_ACTION_WITHDRAWN, ComputerUseAllowRefusedError } from './computer-use/broker.js'
import type { ComputerDriver } from './computer-use/driver.js'
import {
  DesktopIndicator,
  type ComputerUseIndicator,
  type IndicatorNotice,
} from './computer-use/indicator.js'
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
  readonly capabilities: Capabilities = { ...CAPABILITIES, steer: true }
  interrupted = 0
  answered: string[] = []
  /** Prompts the chat sent, a turn each; the n-th is turn-n. */
  sent: string[] = []
  steered: string[] = []
  inputs: string[] = []
  #listeners: Array<(event: DomainEvent) => void> = []
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  /** How many of the next sends and steers fail, as a provider that refuses them would. */
  failSends = 0
  failSteers = 0
  #disconnected: Array<() => void> = []
  onDisconnected(listener: () => void): () => void {
    this.#disconnected.push(listener)
    return () => {}
  }
  /** The provider's process went away without a turn.completed or thread.error. */
  disconnect(): void {
    for (const listener of this.#disconnected) listener()
  }
  async sendTurn(_threadId: string, text: string): Promise<string> {
    if (this.failSends > 0) {
      this.failSends -= 1
      throw new Error('the provider refused the turn')
    }
    this.sent.push(text)
    return `turn-${this.sent.length}`
  }
  async steer(_threadId: string, text: string): Promise<void> {
    if (this.failSteers > 0) {
      this.failSteers -= 1
      throw new Error('the provider refused the steer')
    }
    this.steered.push(text)
  }
  respondToUserInput(requestId: string): void {
    this.inputs.push(requestId)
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

function harness({
  driver = fakeDriver(),
  indicator,
}: { driver?: ComputerDriver; indicator?: ComputerUseIndicator } = {}) {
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
    // A chat whose process went away comes back on a fresh one.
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
    onEvent: (threadId, event) => events.push({ threadId, event }),
    agentTools: true,
    computerDriver: driver,
    // The desktop's pill and stop key, confirmed at once (indicator.test.ts tests the wait).
    computerIndicator: indicator ?? {
      set: () => {},
      shown: async () => true,
      refused: () => false,
    },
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
      event: { type: 'approval.resolved', id: ask.id, resolvedAt: expect.any(Number) },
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
      event: { type: 'approval.resolved', id: ask.id, resolvedAt: expect.any(Number) },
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
    session.emit({
      type: 'approval.requested',
      request: { id: 'agent-approval-7', kind: 'command', command: 'test', createdAt: 0 },
    })
    h.orchestrator.respondToApproval(chat.id, 'agent-approval-7', 'approve', 'phone')
    expect(session.answered).toEqual(['agent-approval-7'])
  })

  describe('work that did not come from the computer never runs under its permission', () => {
    const started = (session: FakeSession, threadId: string, n: number) =>
      session.emit({
        type: 'turn.started',
        turn: { id: `turn-${n}`, threadId, status: 'running', createdAt: Date.now() },
      })
    const ended = (session: FakeSession, n: number) =>
      session.emit({ type: 'turn.completed', turnId: `turn-${n}`, status: 'completed' })

    /** A chat whose first turn the computer's window started; computer use is on. */
    async function desktopTurn(h: ReturnType<typeof harness>) {
      h.orchestrator.setComputerUseEnabled(true)
      const chat = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
      const session = h.sessions.at(-1)!
      const options = h.started.at(-1)!
      await h.orchestrator.submitTurn(chat.id, 'desktop work', [], {}, undefined, 'desktop')
      started(session, chat.id, 1)
      return { chat, session, options }
    }

    /** The agent acts; the chat asks and the computer answers `decision`. */
    async function allow(
      h: ReturnType<typeof harness>,
      chatId: string,
      options: StartOptions,
      decision: 'approve' | 'approve-session',
    ) {
      const before = asks(h.events).length
      const shot = tool(options, 'computer_screenshot')
      await until(() => asks(h.events).length === before + 1)
      h.orchestrator.respondToApproval(chatId, asks(h.events).at(-1)!.id, decision, 'desktop')
      expect((await shot).isError).toBeUndefined()
    }

    it('a phone\'s queued prompt asks again although the computer said "Always" after it was sent', async () => {
      const h = harness()
      // 1. A turn the computer started runs.
      const { chat, session, options } = await desktopTurn(h)
      // 2-3. The phone sends; the server withdraws, and the prompt queues behind the turn.
      h.orchestrator.withdrawComputerUse(chat.id)
      const queued = await h.orchestrator.submitTurn(
        chat.id,
        'phone work',
        [],
        {},
        undefined,
        'phone',
      )
      expect(queued.queued).toBe(true)
      // 4. Later in the same turn the person at the computer says "Always".
      await allow(h, chat.id, options, 'approve-session')
      expect(asks(h.events)).toHaveLength(1)
      // 5. The turn ends and the phone's prompt starts as the next turn.
      ended(session, 1)
      await until(() => session.sent.length === 2)
      expect(session.sent[1]).toBe('phone work')
      started(session, chat.id, 2)
      // 6. Its first action asks again; nothing happens until the computer answers.
      const click = tool(options, 'computer_click', { x: 10, y: 10 })
      await until(() => asks(h.events).length === 2)
      expect(h.driver.click).not.toHaveBeenCalled()
      expect(() =>
        h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'approve', 'phone'),
      ).toThrow(ComputerUseAllowRefusedError)
      h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'approve', 'desktop')
      expect((await click).isError).toBeUndefined()
      expect(h.driver.click).toHaveBeenCalledTimes(1)
    })

    it('the race: the phone sends while a question is open, then the computer answers it "Always"', async () => {
      const h = harness()
      const { chat, session, options } = await desktopTurn(h)
      const shot = tool(options, 'computer_screenshot')
      await until(() => asks(h.events).length === 1)
      const open = asks(h.events)[0]!
      // The phone's prompt arrives while the question is open.
      h.orchestrator.withdrawComputerUse(chat.id)
      await h.orchestrator.submitTurn(chat.id, 'phone work', [], {}, undefined, 'phone')
      // The question is asked anew; an answer to the old one changes nothing.
      await until(() => asks(h.events).length === 2)
      h.orchestrator.respondToApproval(chat.id, open.id, 'approve-session', 'desktop')
      expect(h.driver.screenshot).not.toHaveBeenCalled()
      h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'approve-session', 'desktop')
      expect((await shot).isError).toBeUndefined()
      // The phone's prompt starts: that "Always" does not cover it.
      ended(session, 1)
      await until(() => session.sent.length === 2)
      started(session, chat.id, 2)
      const typed = tool(options, 'computer_type', { text: 'x' })
      await until(() => asks(h.events).length === 3)
      expect(h.driver.type).not.toHaveBeenCalled()
      h.orchestrator.respondToApproval(chat.id, asks(h.events)[2]!.id, 'deny', 'desktop')
      expect((await typed).isError).toBe(true)
      expect(h.driver.type).not.toHaveBeenCalled()
    })

    it('the computer steering a phone\'s queued prompt into the turn takes "Always" back', async () => {
      const h = harness()
      const { chat, options } = await desktopTurn(h)
      h.orchestrator.withdrawComputerUse(chat.id)
      const queued = await h.orchestrator.submitTurn(
        chat.id,
        'phone work',
        [],
        {},
        undefined,
        'phone',
      )
      if (!queued.queued) throw new Error('expected the prompt to queue')
      await allow(h, chat.id, options, 'approve-session')
      // The person at the computer moves the phone's prompt into the running turn.
      await h.orchestrator.steerQueuedTurn(chat.id, queued.queuedTurn.id, 'desktop')
      const key = tool(options, 'computer_key', { keys: 'Enter' })
      await until(() => asks(h.events).length === 2)
      expect(h.driver.key).not.toHaveBeenCalled()
      h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'deny', 'desktop')
      await key
    })

    it('a phone steering a queued prompt, or answering the agent, takes "Always" back', async () => {
      const h = harness()
      const { chat, session, options } = await desktopTurn(h)
      const queued = await h.orchestrator.submitTurn(
        chat.id,
        'more desktop work',
        [],
        {},
        undefined,
        'desktop',
      )
      if (!queued.queued) throw new Error('expected the prompt to queue')
      await allow(h, chat.id, options, 'approve-session')
      await h.orchestrator.steerQueuedTurn(chat.id, queued.queuedTurn.id, 'phone')
      expect(session.steered).toEqual(['more desktop work'])
      let typed = tool(options, 'computer_type', { text: 'a' })
      await until(() => asks(h.events).length === 2)
      h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'approve-session', 'desktop')
      await typed
      expect(h.driver.type).toHaveBeenCalledTimes(1)

      session.emit({
        type: 'user_input.requested',
        request: {
          id: 'question-1',
          turnId: 'turn-1',
          questions: [],
          autoResolutionMs: null,
          createdAt: 0,
        },
      })
      h.orchestrator.respondToUserInput(chat.id, 'question-1', { q: ['yes'] }, 'phone')
      expect(session.inputs).toEqual(['question-1'])
      typed = tool(options, 'computer_type', { text: 'b' })
      await until(() => asks(h.events).length === 3)
      expect(h.driver.type).toHaveBeenCalledTimes(1)
      h.orchestrator.respondToApproval(chat.id, asks(h.events)[2]!.id, 'deny', 'desktop')
      await typed
    })

    it('a sequence the computer alone drives keeps "Always"', async () => {
      const h = harness()
      const { chat, session, options } = await desktopTurn(h)
      const queued = await h.orchestrator.submitTurn(
        chat.id,
        'next desktop work',
        [],
        {},
        undefined,
        'desktop',
      )
      expect(queued.queued).toBe(true)
      await allow(h, chat.id, options, 'approve-session')
      ended(session, 1)
      await until(() => session.sent.length === 2)
      started(session, chat.id, 2)
      expect((await tool(options, 'computer_click', { x: 1, y: 1 })).isError).toBeUndefined()
      ended(session, 2)
      await until(() => !h.orchestrator.isTurnRunning(chat.id))
      await h.orchestrator.submitTurn(chat.id, 'third', [], {}, undefined, 'desktop')
      started(session, chat.id, 3)
      expect((await tool(options, 'computer_key', { keys: 'Enter' })).isError).toBeUndefined()
      expect(asks(h.events)).toHaveLength(1)
    })

    it('a prompt whose sender is not known starts without the permission', async () => {
      const h = harness()
      const { chat, session, options } = await desktopTurn(h)
      await allow(h, chat.id, options, 'approve-session')
      ended(session, 1)
      await until(() => !h.orchestrator.isTurnRunning(chat.id))
      // No origin given: it counts as not the computer.
      await h.orchestrator.submitTurn(chat.id, 'from somewhere')
      started(session, chat.id, 2)
      const shot = tool(options, 'computer_screenshot')
      await until(() => asks(h.events).length === 2)
      h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'deny', 'desktop')
      await shot
      expect(h.driver.screenshot).toHaveBeenCalledTimes(1)
    })

    describe('a queued prompt id the sender chose decides nothing', () => {
      /** The phone's prompt starts after the computer said "Always": its first action must ask. */
      async function expectAskAfterTurnEnds(
        h: ReturnType<typeof harness>,
        chat: { chat: { id: string }; session: FakeSession; options: StartOptions },
        n: number,
      ) {
        const before = asks(h.events).length
        ended(chat.session, n)
        await until(() => chat.session.sent.length === n + 1)
        expect(chat.session.sent[n]).toBe('phone work')
        started(chat.session, chat.chat.id, n + 1)
        const click = tool(chat.options, 'computer_click', { x: 1, y: 1 })
        await until(() => asks(h.events).length === before + 1)
        expect(h.driver.click).not.toHaveBeenCalled()
        h.orchestrator.respondToApproval(chat.chat.id, asks(h.events).at(-1)!.id, 'deny', 'desktop')
        expect((await click).isError).toBe(true)
        expect(h.driver.click).not.toHaveBeenCalled()
      }

      it("the review's scenario: the phone reuses, in chat B, an id the computer queued in chat A", async () => {
        const h = harness()
        const a = await desktopTurn(h)
        const desktopQueued = await h.orchestrator.submitTurn(
          a.chat.id,
          'desktop queued',
          [],
          {},
          'shared-id',
          'desktop',
        )
        if (!desktopQueued.queued) throw new Error('expected the prompt to queue')
        // 1. The phone reads that id from chat A's queue (thread.queue is a phone method).
        expect(h.orchestrator.queue(a.chat.id).items.map((item) => item.id)).toEqual(['shared-id'])
        // 2. While a turn the computer started runs in chat B, the phone sends to chat B with it.
        const b = await desktopTurn(h)
        h.orchestrator.withdrawComputerUse(b.chat.id)
        const phone = await h.orchestrator.submitTurn(
          b.chat.id,
          'phone work',
          [],
          {},
          'shared-id',
          'phone',
        )
        expect(phone.queued).toBe(true)
        // 3. The person at the computer answers "Always" in chat B's turn.
        await allow(h, b.chat.id, b.options, 'approve-session')
        // 4. Chat B's turn ends and the phone's prompt starts: it asks again.
        await expectAskAfterTurnEnds(h, b, 1)
      })

      it('the computer steering that phone prompt into chat B takes "Always" back as well', async () => {
        const h = harness()
        const a = await desktopTurn(h)
        await h.orchestrator.submitTurn(a.chat.id, 'desktop queued', [], {}, 'shared-id', 'desktop')
        const b = await desktopTurn(h)
        h.orchestrator.withdrawComputerUse(b.chat.id)
        await h.orchestrator.submitTurn(b.chat.id, 'phone work', [], {}, 'shared-id', 'phone')
        await allow(h, b.chat.id, b.options, 'approve-session')
        await h.orchestrator.steerQueuedTurn(b.chat.id, 'shared-id', 'desktop')
        expect(b.session.steered).toEqual(['phone work'])
        const key = tool(b.options, 'computer_key', { keys: 'Enter' })
        await until(() => asks(h.events).length === 2)
        expect(h.driver.key).not.toHaveBeenCalled()
        h.orchestrator.respondToApproval(b.chat.id, asks(h.events)[1]!.id, 'deny', 'desktop')
        expect((await key).isError).toBe(true)
        expect(h.driver.key).not.toHaveBeenCalled()
      })

      it('the same id in the same chat, after the computer removed its own prompt', async () => {
        const h = harness()
        const b = await desktopTurn(h)
        await h.orchestrator.submitTurn(b.chat.id, 'desktop queued', [], {}, 'same-id', 'desktop')
        h.orchestrator.deleteQueuedTurn(b.chat.id, 'same-id')
        h.orchestrator.withdrawComputerUse(b.chat.id)
        await h.orchestrator.submitTurn(b.chat.id, 'phone work', [], {}, 'same-id', 'phone')
        await allow(h, b.chat.id, b.options, 'approve-session')
        await expectAskAfterTurnEnds(h, b, 1)
      })

      it('a stale id after Stop all', async () => {
        const h = harness()
        const b = await desktopTurn(h)
        await h.orchestrator.submitTurn(b.chat.id, 'desktop queued', [], {}, 'stale-id', 'desktop')
        // Stop all empties every queue and stops the turn.
        const stopping = h.orchestrator.panicStop()
        ended(b.session, 1)
        await stopping
        await until(() => !h.orchestrator.isTurnRunning(b.chat.id))
        expect(h.orchestrator.queue(b.chat.id).items).toEqual([])
        // The computer starts a new turn; the phone queues behind it with the old id.
        await h.orchestrator.submitTurn(b.chat.id, 'desktop again', [], {}, undefined, 'desktop')
        started(b.session, b.chat.id, 2)
        h.orchestrator.withdrawComputerUse(b.chat.id)
        const phone = await h.orchestrator.submitTurn(
          b.chat.id,
          'phone work',
          [],
          {},
          'stale-id',
          'phone',
        )
        expect(phone.queued).toBe(true)
        await allow(h, b.chat.id, b.options, 'approve-session')
        await expectAskAfterTurnEnds(h, b, 2)
      })

      it('a prompt the computer queued with its own id still keeps "Always"', async () => {
        const h = harness()
        const b = await desktopTurn(h)
        await h.orchestrator.submitTurn(b.chat.id, 'desktop queued', [], {}, 'desk-id', 'desktop')
        await allow(h, b.chat.id, b.options, 'approve-session')
        ended(b.session, 1)
        await until(() => b.session.sent.length === 2)
        started(b.session, b.chat.id, 2)
        expect((await tool(b.options, 'computer_click', { x: 1, y: 1 })).isError).toBeUndefined()
        expect(asks(h.events)).toHaveLength(1)
      })
    })
  })

  describe('a prompt the computer queued keeps its mark when it goes back onto the queue', () => {
    const started = (session: FakeSession, threadId: string, n: number) =>
      session.emit({
        type: 'turn.started',
        turn: { id: `turn-${n}`, threadId, status: 'running', createdAt: Date.now() },
      })
    const ended = (session: FakeSession, n: number) =>
      session.emit({ type: 'turn.completed', turnId: `turn-${n}`, status: 'completed' })

    async function desktopTurnWithAlways(h: ReturnType<typeof harness>) {
      h.orchestrator.setComputerUseEnabled(true)
      const chat = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
      const session = h.sessions.at(-1)!
      const options = h.started.at(-1)!
      await h.orchestrator.submitTurn(chat.id, 'desktop work', [], {}, undefined, 'desktop')
      started(session, chat.id, 1)
      const shot = tool(options, 'computer_screenshot')
      await until(() => asks(h.events).length === 1)
      h.orchestrator.respondToApproval(chat.id, asks(h.events)[0]!.id, 'approve-session', 'desktop')
      expect((await shot).isError).toBeUndefined()
      return { chat, session, options }
    }

    /** The agent clicks; returns whether the chat asked first (and says no if it did). */
    async function clickAsks(
      h: ReturnType<typeof harness>,
      chatId: string,
      options: StartOptions,
    ): Promise<boolean> {
      const clicked = () => (h.driver.click as ReturnType<typeof vi.fn>).mock.calls.length
      const before = asks(h.events).length
      const clicks = clicked()
      const click = tool(options, 'computer_click', { x: 1, y: 1 })
      await until(() => asks(h.events).length > before || clicked() > clicks)
      const asked = asks(h.events).length > before
      if (asked) {
        h.orchestrator.respondToApproval(chatId, asks(h.events).at(-1)!.id, 'deny', 'desktop')
      }
      await click
      return asked
    }

    it('after a failed start, the computer\'s own queued prompt still keeps "Always"', async () => {
      const h = harness()
      const { chat, session, options } = await desktopTurnWithAlways(h)
      await h.orchestrator.submitTurn(chat.id, 'queued one', [], {}, undefined, 'desktop')
      session.failSends = 1
      ended(session, 1)
      // The start fails and the prompt goes back; the queue is reloaded from the database.
      await until(() => session.failSends === 0)
      await until(() => h.orchestrator.queue(chat.id).items.length === 1)
      const held = h.orchestrator.queue(chat.id)
      expect(held.held).toBe(true)
      await h.orchestrator.steerQueuedTurn(chat.id, held.items[0]!.id, 'desktop')
      await until(() => session.sent.length === 2)
      expect(session.sent[1]).toBe('queued one')
      started(session, chat.id, 2)
      expect(await clickAsks(h, chat.id, options)).toBe(false)
      expect(h.driver.click).toHaveBeenCalledTimes(1)
    })

    it("after a failed start, the computer's other queued prompt keeps its mark and the phone's does not", async () => {
      const h = harness()
      const { chat, session, options } = await desktopTurnWithAlways(h)
      await h.orchestrator.submitTurn(chat.id, 'desktop one', [], {}, undefined, 'desktop')
      await h.orchestrator.submitTurn(chat.id, 'desktop two', [], {}, undefined, 'desktop')
      await h.orchestrator.submitTurn(chat.id, 'phone one', [], {}, undefined, 'phone')
      session.failSends = 1
      ended(session, 1)
      // The first start fails; the whole queue is reloaded from the database.
      await until(() => session.failSends === 0)
      await until(() => h.orchestrator.queue(chat.id).items.length === 3)
      const held = h.orchestrator.queue(chat.id)
      expect(held.held).toBe(true)
      await h.orchestrator.steerQueuedTurn(chat.id, held.items[0]!.id, 'desktop')
      await until(() => session.sent.length === 2)
      expect(session.sent[1]).toBe('desktop one')
      started(session, chat.id, 2)
      expect(await clickAsks(h, chat.id, options)).toBe(false)
      ended(session, 2)
      await until(() => session.sent.length === 3)
      expect(session.sent[2]).toBe('desktop two')
      started(session, chat.id, 3)
      expect(await clickAsks(h, chat.id, options)).toBe(false)
      ended(session, 3)
      await until(() => session.sent.length === 4)
      expect(session.sent[3]).toBe('phone one')
      started(session, chat.id, 4)
      expect(await clickAsks(h, chat.id, options)).toBe(true)
    })

    it('after a failed steer, the computer steering its own prompt again keeps "Always"', async () => {
      const h = harness()
      const { chat, session, options } = await desktopTurnWithAlways(h)
      const queued = await h.orchestrator.submitTurn(
        chat.id,
        'steer me',
        [],
        {},
        undefined,
        'desktop',
      )
      if (!queued.queued) throw new Error('expected the prompt to queue')
      session.failSteers = 1
      await expect(
        h.orchestrator.steerQueuedTurn(chat.id, queued.queuedTurn.id, 'desktop'),
      ).rejects.toThrow('the provider refused the steer')
      expect(h.orchestrator.queue(chat.id).items.map((item) => item.id)).toEqual([
        queued.queuedTurn.id,
      ])
      await h.orchestrator.steerQueuedTurn(chat.id, queued.queuedTurn.id, 'desktop')
      expect(session.steered).toEqual(['steer me'])
      expect(await clickAsks(h, chat.id, options)).toBe(false)
    })

    it('a row only the database knows still takes "Always" back after the reload', async () => {
      const h = harness()
      const { chat, session, options } = await desktopTurnWithAlways(h)
      await h.orchestrator.submitTurn(chat.id, 'mine', [], {}, undefined, 'desktop')
      // A row no client of this run sent (as after a restart): the database says nothing of
      // where it came from, and it carries the same text as the computer's own prompt.
      h.store.enqueueQueuedTurn({
        id: 'from-the-database',
        threadId: chat.id,
        text: 'mine',
        attachments: [],
        options: {},
        createdAt: Date.now(),
      })
      session.failSends = 1
      ended(session, 1)
      await until(() => session.failSends === 0)
      await until(() => h.orchestrator.queue(chat.id).items.length === 2)
      const held = h.orchestrator.queue(chat.id)
      expect(held.held).toBe(true)
      await h.orchestrator.steerQueuedTurn(chat.id, held.items[0]!.id, 'desktop')
      // The computer's own prompt starts first and keeps "Always".
      await until(() => session.sent.length === 2)
      started(session, chat.id, 2)
      expect(await clickAsks(h, chat.id, options)).toBe(false)
      // The database's row starts next: it asks again.
      ended(session, 2)
      await until(() => session.sent.length === 3)
      started(session, chat.id, 3)
      expect(await clickAsks(h, chat.id, options)).toBe(true)
    })
  })

  it('the chat\'s normal Stop takes "Always" back too', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session, options } = await runningChat(h)
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[0]!.id, 'approve-session', 'desktop')
    await shot
    const stopping = h.orchestrator.interrupt(chat.id)
    session.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'interrupted' })
    await stopping
    await until(() => !h.orchestrator.isTurnRunning(chat.id))
    await h.orchestrator.submitTurn(chat.id, 'again', [], {}, undefined, 'desktop')
    session.emit({
      type: 'turn.started',
      turn: { id: 'turn-1', threadId: chat.id, status: 'running', createdAt: Date.now() },
    })
    const click = tool(options, 'computer_click', { x: 1, y: 1 })
    await until(() => asks(h.events).length === 2)
    expect(h.driver.click).not.toHaveBeenCalled()
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'deny', 'desktop')
    await click
  })

  it("refuses while one of the engine's own sub-agents runs: it calls through the chat's connection", async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session, options } = await runningChat(h)
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[0]!.id, 'approve-session', 'desktop')
    await shot
    const spawn = {
      id: 'call-agent-1',
      turnId: 'turn-1',
      type: 'tool_call' as const,
      createdAt: Date.now(),
    }
    session.emit({
      type: 'item.started',
      item: { ...spawn, status: 'started', subagent: { id: 'sub-1', state: 'running' } },
    })
    const refused = await tool(options, 'computer_click', { x: 1, y: 1 })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/sub-agent of this chat is running/)
    expect(h.driver.click).not.toHaveBeenCalled()
    // A background one outlives its call: still refused while it runs.
    session.emit({
      type: 'item.completed',
      item: { ...spawn, status: 'completed', subagent: { id: 'sub-1', state: 'running' } },
    })
    expect((await tool(options, 'computer_type', { text: 'x' })).isError).toBe(true)
    session.emit({
      type: 'item.completed',
      item: { ...spawn, status: 'completed', subagent: { id: 'sub-1', state: 'completed' } },
    })
    expect((await tool(options, 'computer_click', { x: 1, y: 1 })).isError).toBeUndefined()
    expect(h.driver.click).toHaveBeenCalledTimes(1)
  })

  it('goes on while an agent checks an earlier turn of the chat, and after it', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const chat = await h.orchestrator.startThread('codex', h.directory, { approval: 'full' })
    const session = h.sessions[0]!
    const options = h.started[0]!
    const started = (one: FakeSession, threadId: string, id: string) =>
      one.emit({
        type: 'turn.started',
        turn: { id, threadId, status: 'running', createdAt: Date.now() },
      })
    await h.orchestrator.submitTurn(chat.id, 'Make it 2', [], {}, undefined, 'desktop')
    started(session, chat.id, 'turn-1')
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[0]!.id, 'approve-session', 'desktop')
    await shot
    const diff = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-1\n+2\n'
    session.emit({ type: 'diff.updated', turnId: 'turn-1', diff })
    session.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })

    // Its first row names no chat: the checking agent has not started yet.
    const itemId = h.orchestrator.checkTurn(chat.id, { turnId: 'turn-1', provider: 'codex' })
    await until(() => h.sessions[1]?.sent.length === 1)
    const checker = h.sessions[1]!
    started(checker, h.store.subagents.get(itemId)!.threadId!, 'turn-1')
    await h.orchestrator.submitTurn(chat.id, 'Now try it', [], {}, undefined, 'desktop')
    started(session, chat.id, 'turn-2')
    const click = () => tool(options, 'computer_click', { x: 1, y: 1 })
    expect((await click()).isError).toBeUndefined()

    checker.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    expect(h.store.subagents.get(itemId)?.state).toBe('completed')
    expect((await click()).isError).toBeUndefined()
    expect(h.driver.click).toHaveBeenCalledTimes(2)
  })

  it('gives a side chat no agent tools, so no computer use', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session } = await runningChat(h)
    // A side chat opens on a chat with something said in it.
    session.emit({
      type: 'item.completed',
      item: {
        id: 'prompt-1',
        turnId: 'turn-1',
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'hello',
        createdAt: Date.now(),
      },
    })
    await h.orchestrator.startSideThread(chat.id)
    const sideOptions = h.started.at(-1)!
    expect(sideOptions).not.toBe(h.started[0])
    // No token of its own: a side chat cannot reach the computer tools at all.
    expect(sideOptions.mcpServers?.some((entry) => entry.id === AGENT_TOOLS_SERVER_ID)).not.toBe(
      true,
    )
    expect(h.driver.screenshot).not.toHaveBeenCalled()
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

describe('a provider that ends without ending its turn', { timeout: 30_000 }, () => {
  async function controllingChat(h: ReturnType<typeof harness>) {
    h.orchestrator.setComputerUseEnabled(true)
    const running = await runningChat(h)
    const shot = tool(running.options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(
      running.chat.id,
      asks(h.events)[0]!.id,
      'approve-session',
      'desktop',
    )
    expect((await shot).isError).toBeUndefined()
    expect(h.orchestrator.computerUseStatus().controlling.map((entry) => entry.threadId)).toEqual([
      running.chat.id,
    ])
    return running
  }

  it('gives the computer back when the process goes away, and another chat may act', async () => {
    const h = harness()
    const { session } = await controllingChat(h)
    // No turn.completed, no thread.error: the process died or was killed.
    session.disconnect()
    await until(() => h.orchestrator.computerUseStatus().controlling.length === 0)
    expect(h.statuses.at(-1)?.controlling).toEqual([])
    const other = await runningChat(h)
    const shot = tool(other.options, 'computer_screenshot')
    await until(() => asks(h.events).length === 2)
    expect(asks(h.events)[1]!.threadId).toBe(other.chat.id)
    h.orchestrator.respondToApproval(other.chat.id, asks(h.events)[1]!.id, 'approve', 'desktop')
    expect((await shot).isError).toBeUndefined()
  })

  it('ends the action under way and an open ask when the process goes away', async () => {
    const driver = fakeDriver()
    driver.type = vi.fn(
      (_text: string, signal: AbortSignal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')))
        }),
    )
    const h = harness({ driver })
    const { session, options } = await controllingChat(h)
    const typing = tool(options, 'computer_type', { text: 'long text' })
    await until(() => (driver.type as ReturnType<typeof vi.fn>).mock.calls.length === 1)
    session.disconnect()
    const typed = await typing
    expect(typed.isError).toBe(true)
    expect(driver.close).toHaveBeenCalled()
    expect(h.orchestrator.computerUseStatus().controlling).toEqual([])
  })

  it('ends an open ask when the process goes away before the user answered', async () => {
    const h = harness()
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session, options } = await runningChat(h)
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    const ask = asks(h.events)[0]!
    session.disconnect()
    expect((await shot).isError).toBe(true)
    expect(h.events).toContainEqual({
      threadId: chat.id,
      event: { type: 'approval.resolved', id: ask.id, resolvedAt: expect.any(Number) },
    })
    expect(h.driver.screenshot).not.toHaveBeenCalled()
  })

  it('gives the computer back when the chat stops with its project', async () => {
    const h = harness()
    const { chat } = await controllingChat(h)
    await h.orchestrator.stopThread(chat.id)
    expect(h.orchestrator.computerUseStatus().controlling).toEqual([])
  })

  it('keeps "Always this session" after the process went away, as before', async () => {
    const h = harness()
    const { chat, session } = await controllingChat(h)
    session.disconnect()
    await until(() => h.orchestrator.computerUseStatus().controlling.length === 0)
    await h.orchestrator.submitTurn(chat.id, 'again', [], {}, undefined, 'desktop')
    await until(() => h.sessions.length === 2 && h.sessions[1]!.sent.length === 1)
    h.sessions[1]!.emit({
      type: 'turn.started',
      turn: { id: 'turn-1', threadId: chat.id, status: 'running', createdAt: Date.now() },
    })
    expect((await tool(h.started.at(-1)!, 'computer_screenshot')).isError).toBeUndefined()
    expect(asks(h.events)).toHaveLength(1)
  })

  it('finishes the cleanup when ending computer use throws', async () => {
    let failNext = false
    const h = harness({
      indicator: {
        set: () => {
          if (!failNext) return
          failNext = false
          throw new Error('the pill could not be updated')
        },
        shown: async () => true,
        refused: () => false,
      },
    })
    const { chat, session } = await controllingChat(h)
    const queued = await h.orchestrator.submitTurn(chat.id, 'next', [], {}, undefined, 'desktop')
    expect(queued.queued).toBe(true)
    failNext = true
    expect(() => session.disconnect()).not.toThrow()
    expect(failNext).toBe(false)
    // The rest of the cleanup ran: the queued prompt starts on a fresh process.
    await until(() => h.sessions.length === 2 && h.sessions[1]!.sent.length === 1)
    expect(h.sessions[1]!.sent).toEqual(['next'])
  })
})

describe('an action under way and input that reaches the chat', { timeout: 30_000 }, () => {
  /** The typing under way: its signal, and how to let it finish. */
  type Typing = { signal?: AbortSignal; finish?: () => void }

  /** A driver whose typing runs until it is told to end, or until `finish`. */
  function typingDriver() {
    const driver = fakeDriver()
    const typing: Typing = {}
    driver.type = vi.fn(
      (_text: string, signal: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          typing.signal = signal
          typing.finish = resolve
          signal.addEventListener('abort', () => reject(new Error('cancelled')))
        }),
    )
    return { driver, typing }
  }

  async function typingUnderAlways(h: ReturnType<typeof harness>) {
    h.orchestrator.setComputerUseEnabled(true)
    const running = await runningChat(h)
    const shot = tool(running.options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(
      running.chat.id,
      asks(h.events)[0]!.id,
      'approve-session',
      'desktop',
    )
    await shot
    return running
  }

  it("a phone's prompt ends the typing under way; the next action asks again", async () => {
    const { driver, typing } = typingDriver()
    const h = harness({ driver })
    const { chat, options } = await typingUnderAlways(h)
    const typed = tool(options, 'computer_type', { text: 'a long text' })
    await until(() => typing.signal !== undefined)
    // What server.ts does first for a phone's request that names the chat.
    h.orchestrator.withdrawComputerUse(chat.id)
    await h.orchestrator.submitTurn(chat.id, 'from the phone', [], {}, undefined, 'phone')
    const answer = await typed
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toContain(COMPUTER_ACTION_WITHDRAWN)
    expect(typing.signal!.aborted).toBe(true)
    expect(driver.close).toHaveBeenCalled()

    const key = tool(options, 'computer_key', { keys: 'Enter' })
    await until(() => asks(h.events).length === 2)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'deny', 'desktop')
    expect((await key).isError).toBe(true)
    expect(driver.key).not.toHaveBeenCalled()
  })

  it("the computer's own prompt leaves the typing under way running", async () => {
    const { driver, typing } = typingDriver()
    const h = harness({ driver })
    const { chat, options } = await typingUnderAlways(h)
    const typed = tool(options, 'computer_type', { text: 'a long text' })
    await until(() => typing.signal !== undefined)
    await h.orchestrator.submitTurn(chat.id, 'from the window', [], {}, undefined, 'desktop')
    expect(typing.signal!.aborted).toBe(false)
    expect(driver.close).not.toHaveBeenCalled()
    typing.finish!()
    const answer = await typed
    expect(answer.isError).toBeUndefined()
    expect(answer.content[0]!.text).toBe('Typed 11 characters.')
  })
})

describe('computer use when the desktop cannot show its stop key', { timeout: 30_000 }, () => {
  it('refuses, gives control back, refuses the rest of the turn at once and tries again next turn', async () => {
    // The desktop side as the overlay answers it: "cannot show" while another app holds the key.
    let keyFree = false
    const notices: IndicatorNotice[] = []
    const desktop: DesktopIndicator = new DesktopIndicator((notice) => {
      notices.push(notice)
      if (notice.using) queueMicrotask(() => desktop.confirm(notice.seq, keyFree))
    })
    const h = harness({ indicator: desktop })
    h.orchestrator.setComputerUseEnabled(true)
    const { chat, session, options } = await runningChat(h)
    const shot = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 1)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[0]!.id, 'approve', 'desktop')
    expect((await shot).isError).toBe(true)
    expect(h.orchestrator.computerUseStatus().controlling).toEqual([])

    const started = Date.now()
    const click = await tool(options, 'computer_click', { x: 1, y: 1 })
    expect(click.isError).toBe(true)
    expect(Date.now() - started).toBeLessThan(1_500)
    expect(asks(h.events)).toHaveLength(1)
    expect(notices.map((notice) => [notice.seq, notice.using])).toEqual([
      [1, true],
      [2, false],
    ])
    expect(h.driver.screenshot).not.toHaveBeenCalled()
    expect(h.driver.click).not.toHaveBeenCalled()

    keyFree = true
    session.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    await until(() => !h.orchestrator.isTurnRunning(chat.id))
    await h.orchestrator.submitTurn(chat.id, 'again', [], {}, undefined, 'desktop')
    session.emit({
      type: 'turn.started',
      turn: { id: 'turn-1', threadId: chat.id, status: 'running', createdAt: Date.now() },
    })
    await until(() => h.orchestrator.isTurnRunning(chat.id))
    const again = tool(options, 'computer_screenshot')
    await until(() => asks(h.events).length === 2)
    h.orchestrator.respondToApproval(chat.id, asks(h.events)[1]!.id, 'approve', 'desktop')
    expect((await again).isError).toBeUndefined()
    expect(notices.at(-1)).toMatchObject({ seq: 3, using: true })
    expect(h.driver.screenshot).toHaveBeenCalledTimes(1)
  })
})
