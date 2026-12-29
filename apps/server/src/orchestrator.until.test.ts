import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Capabilities, DomainEvent, ProviderId, ThreadUntil } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions, TurnOptions } from './adapters.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { Store } from './store.js'
import type { UntilCheck } from './until.js'

const CAPABILITIES: Capabilities = {
  steer: true,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: true,
  images: false,
  plan: 'native',
}

class FakeSession implements AgentSession {
  readonly capabilities = CAPABILITIES
  readonly sent: Array<{ text: string; options: TurnOptions | undefined; turnId: string }> = []
  /** Its turns end before it says that they started. */
  early = false
  /** It takes a Stop without ending the turn yet. */
  slowToStop = false
  /** Holds a turn before its prompt goes to the agent, and before the agent begins it. */
  preparing: Promise<void> | undefined
  beginning: Promise<void> | undefined
  prepared = 0
  taken = 0
  stops = 0
  #listeners: Array<(event: DomainEvent) => void> = []
  #emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  prepareTurn(): Promise<void> | undefined {
    this.prepared += 1
    return this.preparing
  }
  async sendTurn(
    threadId: string,
    text: string,
    _attachments?: string[],
    options?: TurnOptions,
  ): Promise<string> {
    this.taken += 1
    await this.beginning
    const turnId = `turn-${this.sent.length + 1}`
    this.sent.push({ text, options, turnId })
    this.#emit({
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
    })
    if (this.early) this.end()
    return turnId
  }
  /** Ends the turn that runs. */
  end(status: 'completed' | 'interrupted' = 'completed'): void {
    this.#emit({ type: 'turn.completed', turnId: this.sent.at(-1)!.turnId, status })
  }
  async steer(): Promise<void> {}
  async interrupt(): Promise<void> {
    this.stops += 1
    if (!this.slowToStop) this.end('interrupted')
  }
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

interface Hooks {
  /** Called as the work towards a command goes on, before anything is sent for it. */
  until?: (until: ThreadUntil | null) => void
}

async function harness(store = new Store(':memory:')) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-until-'))
  const session = new FakeSession()
  const said: string[] = []
  const heard: Array<ThreadUntil | null> = []
  const on: Hooks = {}
  /** What the chat's session was opened again with. */
  const resumed: StartOptions[] = []
  /** The command's runs, each held open until the test answers it. */
  const runs: Array<{ command: string; folder: string; answer: (check: UntilCheck) => void }> = []
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath) {
      return {
        thread: { id: 'thread-1', provider, workspacePath, createdAt: Date.now() },
        session,
      }
    },
    async resume(threadId, workspacePath, options) {
      resumed.push(options)
      return { thread: { id: threadId, provider, workspacePath, createdAt: Date.now() }, session }
    },
    async listModels() {
      return []
    },
  })
  const orchestrator = new Orchestrator(store, {
    onEvent: (_threadId, event) => {
      if (event.type === 'item.completed' && event.item.type === 'notice' && event.item.text)
        said.push(event.item.text)
    },
    onLog: () => {},
    onLogin: () => {},
    onUntil: (_threadId, until) => {
      heard.push(until)
      on.until?.(until)
    },
    runUntilCheck: (command, folder) =>
      new Promise((answer) => runs.push({ command, folder, answer })),
    mcpConfig: new McpConfigStore(path.join(directory, 'mcp.json')),
    readCredential: (reference) => `secret:${reference}`,
    runtimeFor,
  })
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
    () => orchestrator.disposeAll(),
  )
  return { store, orchestrator, session, directory, said, heard, on, runs, resumed }
}

/** A turn starts once git has kept where its files stood. */
const soon = (check: () => void) => vi.waitFor(check, { timeout: 30_000, interval: 20 })

const FAILS: UntilCheck = { kind: 'failed', code: 1, output: '1 test failed' }

describe('a chat that works until a command passes', () => {
  it('sends the agent on with what failed, on the setup of the chat, until it passes', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    h.store.setThreadSettings(id, { effort: 'high' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], { effort: 'high' })
    h.orchestrator.setUntil(id, 'pnpm test')
    expect(h.orchestrator.until(id)).toMatchObject({ phase: 'working', round: 0, rounds: 5 })
    expect(h.runs).toEqual([])

    h.session.end()
    await soon(() => expect(h.runs).toHaveLength(1))
    expect(h.runs[0]).toMatchObject({ command: 'pnpm test', folder: h.directory })
    expect(h.orchestrator.until(id)?.phase).toBe('checking')
    h.runs[0]!.answer(FAILS)
    await soon(() => expect(h.session.sent).toHaveLength(2))
    expect(h.session.sent[1]!.text).toContain('1 test failed')
    expect(h.session.sent[1]!.options).toMatchObject({ effort: 'high' })
    expect(h.orchestrator.until(id)).toMatchObject({ phase: 'working', round: 1 })

    h.session.end()
    await soon(() => expect(h.runs).toHaveLength(2))
    h.runs[1]!.answer({ kind: 'passed' })
    await soon(() => expect(h.said).toEqual(['“pnpm test” passes after 1 round.']))
    expect(h.orchestrator.until(id)).toBeNull()
    expect(h.heard.at(-1)).toBeNull()
    expect(h.session.sent).toHaveLength(2)
  })

  it('runs on the model the chat shows, picked since its last turn or before a restart', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], { model: 'small', effort: 'low' })
    h.session.end()
    const picked = { model: 'large', effort: 'high' }
    h.store.setThreadSettings(id, picked)
    h.orchestrator.setUntil(id, 'pnpm test')
    await soon(() => expect(h.runs).toHaveLength(1))
    h.runs[0]!.answer(FAILS)
    await soon(() => expect(h.session.sent).toHaveLength(2))
    expect(h.session.sent[1]!.options).toEqual(picked)
    await h.orchestrator.disposeAll()

    const next = await harness(h.store)
    next.orchestrator.setUntil(id, 'pnpm test')
    await soon(() => expect(next.runs).toHaveLength(1))
    next.runs[0]!.answer(FAILS)
    await soon(() => expect(next.session.sent).toHaveLength(1))
    expect(next.resumed).toMatchObject([picked])
    expect(next.session.sent[0]!.options).toEqual(picked)
  })

  it('goes on after a turn that ended before its start had returned', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    h.session.early = true
    h.orchestrator.setUntil(id, 'pnpm test')
    await soon(() => expect(h.runs).toHaveLength(1))
    h.runs[0]!.answer(FAILS)
    await soon(() => expect(h.runs).toHaveLength(2))
    expect(h.session.sent).toHaveLength(1)
  })

  it('goes on after a queued message whose turn ended while it was handed over', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], {})
    h.orchestrator.setUntil(id, 'pnpm test')
    await h.orchestrator.submitTurn(id, 'Rename it too', [], {})
    h.session.early = true
    h.session.end()
    await soon(() => expect(h.runs).toHaveLength(1))
    expect(h.session.sent).toHaveLength(2)
  })

  it('waits for the agent that still ends a stopped turn', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], {})
    h.session.slowToStop = true
    await h.orchestrator.interrupt(id)
    h.orchestrator.setUntil(id, 'pnpm test')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(h.runs).toEqual([])
    h.session.end('interrupted')
    await soon(() => expect(h.runs).toHaveLength(1))
  })

  it('waits for the user while a Stop holds their messages', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], {})
    await h.orchestrator.submitTurn(id, 'Rename it too', [], {})
    await h.orchestrator.interrupt(id)
    h.orchestrator.setUntil(id, 'pnpm test')
    await soon(() => expect(h.orchestrator.until(id)?.phase).toBe('paused'))
    expect(h.runs).toEqual([])
    expect(h.orchestrator.queue(id)).toMatchObject({ held: true, items: [{}] })

    // Sending again lets both go, one after the other, and then the command runs.
    await h.orchestrator.submitTurn(id, 'Go on', [], {})
    for (const count of [2, 3]) {
      await soon(() => expect(h.session.sent).toHaveLength(count))
      h.session.end()
    }
    await soon(() => expect(h.runs).toHaveLength(1))
  })

  it('lets the user’s own message go first', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], {})
    h.orchestrator.setUntil(id, 'pnpm test')
    await h.orchestrator.submitTurn(id, 'Rename it too', [], {})
    h.session.end()
    await soon(() => expect(h.session.sent).toHaveLength(2))
    expect(h.session.sent[1]!.text).toBe('Rename it too')
    expect(h.runs).toEqual([])
    h.session.end()
    await soon(() => expect(h.runs).toHaveLength(1))
  })

  it('waits after a Stop, and ends when it is stopped itself', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], {})
    h.orchestrator.setUntil(id, 'pnpm test')
    await h.orchestrator.interrupt(id)
    expect(h.orchestrator.until(id)?.phase).toBe('paused')
    expect(h.runs).toEqual([])

    await h.orchestrator.submitTurn(id, 'Go on', [], {})
    h.session.end()
    await soon(() => expect(h.runs).toHaveLength(1))
    h.orchestrator.stopUntil(id)
    h.runs[0]!.answer(FAILS)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(h.session.sent).toHaveLength(2)
    expect(h.orchestrator.until(id)).toBeNull()
  })

  it('holds its message back when it is stopped before that has reached the agent', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    let go!: () => void
    h.session.preparing = new Promise((resolve) => (go = resolve))
    h.orchestrator.setUntil(id, 'pnpm test')
    await soon(() => expect(h.runs).toHaveLength(1))
    h.runs[0]!.answer(FAILS)
    await soon(() => expect(h.session.prepared).toBe(1))
    h.orchestrator.stopUntil(id)
    // What the user writes meanwhile still goes.
    await h.orchestrator.submitTurn(id, 'Look at something else', [], {})
    h.session.preparing = undefined
    go()
    await soon(() => expect(h.session.sent).toHaveLength(1))
    expect(h.session.sent[0]!.text).toBe('Look at something else')
    expect(h.said).toEqual([])
    expect(h.orchestrator.until(id)).toBeNull()
  })

  it('ends the turn the agent was only beginning when it is stopped', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    let go!: () => void
    h.session.beginning = new Promise((resolve) => (go = resolve))
    h.orchestrator.setUntil(id, 'pnpm test')
    await soon(() => expect(h.runs).toHaveLength(1))
    h.runs[0]!.answer(FAILS)
    await soon(() => expect(h.session.taken).toBe(1))
    h.orchestrator.stopUntil(id)
    go()
    await soon(() => expect(h.session.stops).toBe(1))
    await soon(() => expect(h.orchestrator.isTurnRunning(id)).toBe(false))
    expect(h.said).toEqual([])
  })

  it('takes its message out of the queue when it is stopped behind one of the user’s', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    h.on.until = (until) => {
      if (until?.round !== 1) return
      delete h.on.until
      void h.orchestrator.submitTurn(id, 'Look at something else', [], {})
    }
    h.orchestrator.setUntil(id, 'pnpm test')
    await soon(() => expect(h.runs).toHaveLength(1))
    h.runs[0]!.answer(FAILS)
    await soon(() => expect(h.orchestrator.queue(id).items).toHaveLength(1))
    await soon(() => expect(h.session.sent).toHaveLength(1))
    expect(h.session.sent[0]!.text).toBe('Look at something else')
    h.orchestrator.stopUntil(id)
    expect(h.orchestrator.queue(id).items).toEqual([])
  })

  it('holds its message back when it is stopped as that leaves the queue', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    h.on.until = (until) => {
      if (until?.round !== 1) return
      delete h.on.until
      void h.orchestrator.submitTurn(id, 'Look at something else', [], {})
    }
    h.orchestrator.setUntil(id, 'pnpm test')
    await soon(() => expect(h.runs).toHaveLength(1))
    h.runs[0]!.answer(FAILS)
    await soon(() => expect(h.orchestrator.queue(id).items).toHaveLength(1))
    await soon(() => expect(h.session.sent).toHaveLength(1))
    let go!: () => void
    h.session.preparing = new Promise((resolve) => (go = resolve))
    h.session.end()
    await soon(() => expect(h.session.prepared).toBe(2))
    h.orchestrator.stopUntil(id)
    await h.orchestrator.submitTurn(id, 'Rename it too', [], {})
    h.session.preparing = undefined
    go()
    await soon(() => expect(h.session.sent).toHaveLength(2))
    expect(h.session.sent[1]!.text).toBe('Rename it too')
    expect(h.orchestrator.queue(id).items).toEqual([])
  })

  it('waits for the user’s word on a plan', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Plan the fix', [], { plan: true })
    h.orchestrator.setUntil(id, 'pnpm test')
    h.session.end()
    expect(h.orchestrator.until(id)?.phase).toBe('paused')
    await h.orchestrator.submitTurn(id, 'Do it', [], {})
    h.session.end()
    await soon(() => expect(h.runs).toHaveLength(1))
  })

  it('ends on a full disk as it would with space, and keeps that once there is some', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], {})
    h.orchestrator.setUntil(id, 'pnpm test')
    h.session.end()
    await soon(() => expect(h.runs).toHaveLength(1))
    const keep = vi.spyOn(h.store, 'setUntilRuns').mockImplementation(() => {
      throw Object.assign(new Error('database or disk is full'), { errcode: 13 })
    })
    h.runs[0]!.answer({ kind: 'passed' })
    await soon(() => expect(h.said).toEqual(['“pnpm test” passes.']))
    expect(h.heard.at(-1)).toBeNull()
    expect(h.orchestrator.until(id)).toBeNull()

    // One set meanwhile runs all the same.
    expect(h.orchestrator.setUntil(id, 'pnpm lint')).toMatchObject({ command: 'pnpm lint' })
    await soon(() => expect(h.runs).toHaveLength(2))
    expect(h.store.untilRuns()).toEqual([{ threadId: id, command: 'pnpm test' }])
    keep.mockRestore()
    await soon(() => expect(h.store.untilRuns()).toEqual([{ threadId: id, command: 'pnpm lint' }]))
  })

  it('says at the next start that it ended with the app', async () => {
    const h = await harness()
    const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    await h.orchestrator.submitTurn(id, 'Fix the tests', [], {})
    h.orchestrator.setUntil(id, 'pnpm test')
    expect(h.store.untilRuns()).toEqual([{ threadId: id, command: 'pnpm test' }])
    await h.orchestrator.disposeAll()

    const next = await harness(h.store)
    expect(next.said).toEqual(['The app closed before “pnpm test” passed. Work on it has ended.'])
    expect(next.orchestrator.until(id)).toBeNull()
    expect(h.store.untilRuns()).toEqual([])
  })
})

it('uses the chat folder and stops only the current phone owner’s Until check', async () => {
  const h = await harness()
  const { id } = await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
  h.orchestrator.setUntil(id, 'test', 1, 'one')
  await soon(() => expect(h.runs).toHaveLength(1))
  expect(h.runs[0]?.folder).toBe(h.directory)
  h.orchestrator.stopPhoneChecks('two')
  expect(h.orchestrator.until(id)).not.toBeNull()
  h.orchestrator.stopPhoneChecks('one')
  expect(h.orchestrator.until(id)).toBeNull()
  h.runs[0]!.answer(FAILS)
  h.orchestrator.setUntil(id, 'desktop')
  h.orchestrator.stopPhoneChecks('one')
  expect(h.orchestrator.until(id)?.command).toBe('desktop')
  h.orchestrator.stopUntil(id)
})
