import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capabilities, DomainEvent, PlanMode, ProviderId } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, TurnOptions } from './adapters.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { PLAN_ONLY_INSTRUCTION } from './plan-mode.js'
import { Store } from './store.js'

const BASE: Capabilities = {
  steer: true,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: false,
  images: false,
}

type Sent = { text: string; options: TurnOptions | undefined; turnId: string }

class FakeSession implements AgentSession {
  readonly capabilities: Capabilities
  readonly sent: Sent[] = []
  readonly steered: string[] = []
  #turns = 0
  #listeners: Array<(event: DomainEvent) => void> = []
  constructor(plan: PlanMode | undefined) {
    this.capabilities = { ...BASE, ...(plan ? { plan } : {}) }
  }
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(
    threadId: string,
    text: string,
    _attachments?: string[],
    options?: TurnOptions,
  ): Promise<string> {
    const turnId = `turn-${++this.#turns}`
    this.sent.push({ text, options, turnId })
    // As Claude does: the turn starts before sendTurn answers.
    this.emit({
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
    })
    return turnId
  }
  async steer(_threadId: string, text: string): Promise<void> {
    this.steered.push(text)
  }
  complete(turnId: string): void {
    this.emit({ type: 'turn.completed', turnId, status: 'completed' })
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

function harness(plan: PlanMode | undefined) {
  const store = new Store(':memory:')
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-plan-mode-'))
  const sessions: FakeSession[] = []
  const events: Array<{ threadId: string; event: DomainEvent }> = []
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath) {
      const session = new FakeSession(plan)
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
  const started = (threadId: string) =>
    events.flatMap(({ threadId: id, event }) =>
      id === threadId && event.type === 'turn.started' ? [event.turn] : [],
    )
  const userWords = (threadId: string) =>
    events.flatMap(({ threadId: id, event }) =>
      id === threadId &&
      event.type === 'item.completed' &&
      event.item.type === 'message' &&
      event.item.role === 'user'
        ? [event.item.text]
        : [],
    )
  return { store, orchestrator, sessions, directory, started, userWords }
}

describe('plan mode', () => {
  it('refuses a plan turn on an engine that declared no plan mode, and sends nothing', async () => {
    const h = harness(undefined)
    const thread = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await expect(
      h.orchestrator.submitTurn(thread.id, 'Plan the refactor', [], { plan: true }),
    ).rejects.toThrow('This agent has no plan mode')
    expect(h.sessions[0]!.sent).toEqual([])
  })

  it('refuses a plan prompt at once, not when the queue reaches it, on an engine without plan mode', async () => {
    const h = harness(undefined)
    const thread = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(thread.id, 'Work', [], {})
    await expect(
      h.orchestrator.submitTurn(thread.id, 'Plan the refactor', [], { plan: true }),
    ).rejects.toThrow('This agent has no plan mode')
    expect(h.orchestrator.queue(thread.id).items).toEqual([])
  })

  it('hands a native engine the plan flag and the words alone, and marks the turn', async () => {
    const h = harness('native')
    const thread = await h.orchestrator.startThread('claude-code', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(thread.id, 'Plan the refactor', [], { plan: true })
    const [sent] = h.sessions[0]!.sent
    expect(sent).toMatchObject({ text: 'Plan the refactor', options: { plan: true } })
    expect(h.started(thread.id)).toEqual([expect.objectContaining({ plan: 'native' })])
  })

  it('tells an instructed engine to only plan, and the transcript keeps the user’s words', async () => {
    const h = harness('instructed')
    const thread = await h.orchestrator.startThread('pi', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(thread.id, 'Plan the refactor', [], { plan: true }, 'sub-1')
    const [sent] = h.sessions[0]!.sent
    expect(sent!.text).toBe(`${PLAN_ONLY_INSTRUCTION}Plan the refactor`)
    expect(sent!.options).toMatchObject({ plan: true })
    expect(h.started(thread.id)).toEqual([expect.objectContaining({ plan: 'instructed' })])
    expect(h.userWords(thread.id)).toEqual(['Plan the refactor'])
  })

  it('leaves an ordinary turn unmarked on an engine that can plan', async () => {
    const h = harness('native')
    const thread = await h.orchestrator.startThread('claude-code', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(thread.id, 'Build it', [], {})
    expect(h.sessions[0]!.sent[0]!.options?.plan).toBeUndefined()
    expect(h.started(thread.id)[0]).not.toHaveProperty('plan')
  })

  it('keeps plan mode on a prompt that waits, and sends it as a plan turn', async () => {
    const h = harness('native')
    const thread = await h.orchestrator.startThread('claude-code', h.directory, { approval: 'ask' })
    const first = await h.orchestrator.submitTurn(thread.id, 'Look around', [], {})
    expect(first).toMatchObject({ queued: false })
    const waiting = await h.orchestrator.submitTurn(thread.id, 'Now plan it', [], { plan: true })
    expect(waiting).toMatchObject({ queued: true, queuedTurn: { text: 'Now plan it', plan: true } })
    expect(h.orchestrator.queue(thread.id).items).toEqual([
      expect.objectContaining({ text: 'Now plan it', plan: true }),
    ])
    const session = h.sessions[0]!
    session.complete(session.sent[0]!.turnId)
    await expect.poll(() => session.sent.length).toBe(2)
    expect(session.sent[1]).toMatchObject({ text: 'Now plan it', options: { plan: true } })
    await expect
      .poll(() => h.started(thread.id).map((turn) => turn.plan))
      .toEqual([undefined, 'native'])
  })

  it('does not hand a prompt to build into a turn that only plans', async () => {
    const h = harness('native')
    const thread = await h.orchestrator.startThread('claude-code', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(thread.id, 'Plan it', [], { plan: true })
    const waiting = await h.orchestrator.submitTurn(thread.id, 'Build it', [], {})
    if (!waiting.queued) throw new Error('expected the prompt to wait')
    await expect(h.orchestrator.steerQueuedTurn(thread.id, waiting.queuedTurn.id)).rejects.toThrow(
      'This turn only plans',
    )
    expect(h.sessions[0]!.steered).toEqual([])
    expect(h.orchestrator.queue(thread.id).items).toHaveLength(1)
  })

  it('hands a plan prompt into a turn that plans', async () => {
    const h = harness('native')
    const thread = await h.orchestrator.startThread('claude-code', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(thread.id, 'Plan it', [], { plan: true })
    const waiting = await h.orchestrator.submitTurn(thread.id, 'Also cover tests', [], {
      plan: true,
    })
    if (!waiting.queued) throw new Error('expected the prompt to wait')
    await h.orchestrator.steerQueuedTurn(thread.id, waiting.queuedTurn.id)
    expect(h.sessions[0]!.steered).toEqual(['Also cover tests'])
  })
})
