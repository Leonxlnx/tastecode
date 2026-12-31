import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Capabilities, DomainEvent, Item } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, TurnOptions } from './adapters.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import type { CodexControlAdapter } from './provider-controls.js'
import { GO_ON_PROMPT, lostTasksNotice, WENT_ON_LINE } from './provider-session.js'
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
  sent: string[] = []
  options: Array<TurnOptions | undefined> = []
  sendError: Error | undefined
  /** What it runs in the background. */
  tasks: Array<{ id: string; description: string }> = []
  #tasksChanged: () => void = () => {}
  #listeners: Array<(event: DomainEvent) => void> = []
  #turns = 0
  constructor(
    readonly threadId: string,
    readonly name: string,
  ) {}
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  /** A turn begins, as after every prompt it takes. */
  async sendTurn(
    _threadId: string,
    text: string,
    _attachments?: string[],
    options?: TurnOptions,
  ): Promise<string> {
    if (this.sendError) throw this.sendError
    this.sent.push(text)
    this.options.push(options)
    const id = `${this.name}-turn-${(this.#turns += 1)}`
    this.emit({
      type: 'turn.started',
      turn: { id, threadId: this.threadId, status: 'running', createdAt: Date.now() },
    })
    return id
  }
  end(status: 'completed' | 'failed' | 'interrupted' = 'completed'): void {
    this.emit({ type: 'turn.completed', turnId: `${this.name}-turn-${this.#turns}`, status })
  }
  backgroundTasks(): ReadonlyArray<{ id: string; description: string }> {
    return this.tasks
  }
  onBackgroundTasksChanged(listener: () => void): () => void {
    this.#tasksChanged = listener
    return () => {}
  }
  runs(...descriptions: string[]): void {
    this.tasks = descriptions.map((description, at) => ({ id: `task-${at}`, description }))
    this.#tasksChanged()
  }
  async interrupt(): Promise<void> {}
  respondToApproval(): void {}
  dispose(): void {}
  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
  }
}

/** Codex lists its models from a process of its own; no test may start a real one. */
class CodexControl extends EventEmitter {
  async start() {}
  async dispose() {}
  onUsageChanged() {}
  async listModels() {
    return []
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** The app's data, which outlives each of its servers. */
function app(signedIn = true) {
  // Not a Git checkout, so no checkpoint slows a turn.
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-after-crash-'))
  cleanups.push(() =>
    rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
  )
  let servers = 0

  /** Starts as the desktop does: `crashed` when the server before it ended by itself. */
  function server(crashed: boolean, { begin = true }: { begin?: boolean } = {}) {
    servers += 1
    const name = `s${servers}`
    const store = new Store(path.join(directory, 'harness.db'))
    const sessions = new Map<string, FakeSession>()
    const log: string[] = []
    /** Set to hold an agent's start open. */
    let gate: Promise<void> | undefined
    const open = (threadId: string) => {
      const session = new FakeSession(threadId, `${name}-${threadId}`)
      sessions.set(threadId, session)
      return session
    }
    const runtimeFor = (provider: 'grok'): ProviderRuntime => ({
      async start(workspacePath) {
        const id = `chat-${sessions.size + 1}`
        return {
          thread: { id, provider, workspacePath, createdAt: Date.now() },
          session: open(id),
        }
      },
      async resume(threadId, workspacePath) {
        await gate
        return {
          thread: { id: threadId, provider, workspacePath, createdAt: Date.now() },
          session: open(threadId),
        }
      },
      listModels: async () => [],
    })
    const orchestrator = new Orchestrator(store, {
      onEvent: () => {},
      onLog: (line) => log.push(line),
      onLogin: () => {},
      mcpConfig: new McpConfigStore(path.join(directory, 'mcp.json')),
      createCodex: () => new CodexControl() as unknown as CodexControlAdapter,
      runtimeFor: runtimeFor as (provider: never) => ProviderRuntime,
      providerServices: { grok: { account: async () => ({ signedIn }) } },
      goOnLimits: { waitMs: 60, gapMs: 5 },
    })
    orchestrator.noteStart({ crashed, cut: store.recoverInterruptedThreads() })
    if (begin) orchestrator.goOnAfterCrash(async () => {})
    let ended = false
    /** Ends it as a crash does: what ran stays open in the log. */
    const end = async () => {
      if (ended) return
      ended = true
      await orchestrator.disposeAll()
      store.close()
    }
    cleanups.push(end)
    const items = (threadId: string): Item[] =>
      store
        .history(threadId)
        .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item] : []))
    return {
      store,
      orchestrator,
      sessions,
      log,
      holdStarts: (until: Promise<void>) => (gate = until),
      end,
      items,
      start: async () => (await orchestrator.startThread('grok', directory)).id,
      sent: (threadId: string) => sessions.get(threadId)?.sent ?? [],
    }
  }
  return { server }
}

const soon = (check: () => void) => vi.waitFor(check, { timeout: 15_000 })
/** Long enough for every chat that would go on to have done so. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 250))
const tasks = ['pnpm test', 'Review the parser']

describe('chats after the server ended by itself', { timeout: 30_000 }, () => {
  it('go on once, with the note about lost work and a line in place of a message', async () => {
    const { server } = app()
    const first = server(false)
    const chat = await first.start()
    first.store.setThreadSettings(chat, { model: 'grok-code', effort: 'high' })
    await first.orchestrator.submitTurn(chat, 'Fix the login', [], {}, 'local:first')
    first.sessions.get(chat)!.runs(...tasks)
    first.sessions.get(chat)!.end()
    await first.end()

    const second = server(true)
    expect(second.orchestrator.lostBackground(chat)?.count).toBe(2)
    await soon(() => expect(second.sent(chat)).toHaveLength(1))
    expect(second.sent(chat)).toEqual([lostTasksNotice(tasks) + GO_ON_PROMPT])
    expect(second.sessions.get(chat)!.options[0]).toEqual({ model: 'grok-code', effort: 'high' })
    expect(second.orchestrator.lostBackground(chat)).toBeUndefined()
    const items = second.items(chat)
    expect(items.filter((item) => item.role === 'user').map((item) => item.text)).toEqual([
      'Fix the login',
    ])
    expect(items.filter((item) => item.type === 'notice')).toMatchObject([{ text: WENT_ON_LINE }])
    second.sessions.get(chat)!.end()
    await settled()
    expect(second.sent(chat)).toHaveLength(1)
  })

  it('go on where a turn was cut off, one after the other, and leave the resting ones alone', async () => {
    const { server } = app()
    const first = server(false)
    const [cut, rests, alsoCut] = [await first.start(), await first.start(), await first.start()]
    for (const chat of [cut, rests, alsoCut])
      await first.orchestrator.submitTurn(chat, 'Fix the login')
    first.sessions.get(rests)!.end()
    await first.end()

    const second = server(true)
    const yetToGo = () =>
      [cut, rests, alsoCut].map((chat) => second.orchestrator.startsByItself(chat))
    expect(yetToGo()).toEqual([true, false, true])
    // Their rows say so, so no window asks the person to press Continue meanwhile.
    const goesOn = () => [cut, rests, alsoCut].map((chat) => second.orchestrator.goesOnSoon(chat))
    expect(goesOn()).toEqual([true, false, true])
    const told = second.orchestrator.sidebarStatusRevision()
    await soon(() => expect(second.sent(alsoCut)).toHaveLength(1))
    await settled()
    expect(yetToGo()).toEqual([false, false, false])
    expect(goesOn()).toEqual([false, false, false])
    expect(second.orchestrator.sidebarStatusChangesSince(told)).toEqual(
      expect.arrayContaining([cut, alsoCut]),
    )
    expect(second.sent(cut)).toEqual([GO_ON_PROMPT])
    expect(second.sent(alsoCut)).toEqual([GO_ON_PROMPT])
    expect(second.sent(rests)).toEqual([])
  })

  it('go on once their saved history was read, whatever that adds', async () => {
    const { server } = app()
    const first = server(false)
    const began = Date.now()
    const chat = await first.start()
    await first.orchestrator.submitTurn(chat, 'Fix the login')
    await first.end()
    const second = server(true, { begin: false })
    const read: string[] = []
    second.orchestrator.goOnAfterCrash(async (threadId) => {
      read.push(threadId)
      // The agent's own session kept an older turn that this chat's log does not have.
      const id = 'import:native-9'
      second.store.append(threadId, {
        type: 'turn.started',
        turn: { id, threadId, status: 'running', createdAt: began },
      })
      second.store.append(threadId, { type: 'turn.completed', turnId: id, status: 'completed' })
    })
    await soon(() => expect(second.sent(chat)).toEqual([GO_ON_PROMPT]))
    expect(read).toEqual([chat])
  })

  it('go on from the store of an older version that ended in order for an update', async () => {
    const { server } = app()
    const old = server(false)
    const [cut, stopped, rests, works] = [
      await old.start(),
      await old.start(),
      await old.start(),
      await old.start(),
    ]
    for (const chat of [cut, stopped, rests, works])
      await old.orchestrator.submitTurn(chat, 'Fix the login')
    await old.orchestrator.interrupt(stopped)
    for (const chat of [rests, works]) old.sessions.get(chat)!.end()
    // As that version wrote it: what ran, and nothing of chats that went on by themselves.
    old.store.setBackgroundWorkSnapshot(JSON.stringify({ [works]: { running: [{ name: 'e2e' }] } }))
    expect(old.store.goOnSnapshot()).toBeUndefined()
    await old.end()

    const updated = server(true)
    await soon(() => expect(updated.sent(works)).toHaveLength(1))
    await settled()
    expect(updated.sent(cut)).toEqual([GO_ON_PROMPT])
    expect(updated.sent(works)).toEqual([lostTasksNotice(['e2e']) + GO_ON_PROMPT])
    expect([updated.sent(stopped), updated.sent(rests)]).toEqual([[], []])
    expect(GO_ON_PROMPT).not.toMatch(/crash|unexpected/i)
  })

  it('stay as they are after a quit, and when a later crash finds them so', async () => {
    const { server } = app()
    const first = server(false)
    const [cut, lost] = [await first.start(), await first.start()]
    for (const chat of [cut, lost]) await first.orchestrator.submitTurn(chat, 'Fix the login')
    first.sessions.get(lost)!.runs(...tasks)
    first.sessions.get(lost)!.end()
    await first.end()
    for (const crashed of [false, true]) {
      const next = server(crashed)
      await settled()
      expect([next.sent(cut), next.sent(lost)]).toEqual([[], []])
      expect(next.orchestrator.isStopped(cut)).toBe(true)
      expect(next.orchestrator.lostBackground(lost)?.count).toBe(2)
      await next.end()
    }
  })

  it('stay as they are with the switch off', async () => {
    const { server } = app()
    const first = server(false)
    const chat = await first.start()
    await first.orchestrator.submitTurn(chat, 'Fix the login')
    first.store.setSubagentsContinueAfterRestart(false)
    await first.end()
    const second = server(true)
    expect(second.orchestrator.goesOnSoon(chat)).toBe(false)
    await settled()
    expect(second.sent(chat)).toEqual([])
    expect(second.orchestrator.isStopped(chat)).toBe(true)
  })

  it('go on twice within an hour, then wait for the person', async () => {
    const { server } = app()
    const first = server(false)
    const chat = await first.start()
    await first.orchestrator.submitTurn(chat, 'Fix the login')
    await first.end()
    // The chat brings the server down in each turn it goes on with.
    for (const expected of [1, 1, 0]) {
      const next = server(true)
      if (expected) await soon(() => expect(next.sent(chat)).toHaveLength(1))
      await settled()
      expect(next.sent(chat)).toHaveLength(expected)
      if (!expected) {
        expect(next.orchestrator.isStopped(chat)).toBe(true)
        // The person still can.
        await next.orchestrator.submitTurn(chat, 'Continue where you left off.')
        expect(next.sent(chat)).toEqual(['Continue where you left off.'])
      }
      await next.end()
    }
  })

  it('leave it to the person who was faster, before the wait is over or while the agent starts', async () => {
    const { server } = app()
    const first = server(false)
    const [early, late] = [await first.start(), await first.start()]
    for (const chat of [early, late]) await first.orchestrator.submitTurn(chat, 'Fix the login')
    await first.end()

    const second = server(true, { begin: false })
    await second.orchestrator.submitTurn(early, 'Do the tests first')
    second.sessions.get(early)!.end()
    let open!: () => void
    second.holdStarts(new Promise((resolve) => (open = resolve)))
    second.orchestrator.goOnAfterCrash(async () => {})
    await soon(() => expect(second.orchestrator.inboxStatus(late)).toBe('starting'))
    const own = second.orchestrator.submitTurn(late, 'Leave the login', [], {}, 'local:mine')
    open()
    await own
    await settled()
    expect(second.sent(early)).toEqual(['Do the tests first'])
    expect(second.sent(late)).toEqual(['Leave the login'])
    expect(second.orchestrator.queue(late).items).toEqual([])
    expect(second.items(late).some((item) => item.type === 'notice')).toBe(false)
  })

  it('stay as they are once stopped, whenever that Stop arrives', async () => {
    const { server } = app()
    const first = server(false)
    const [before, reading, starting, running] = [
      await first.start(),
      await first.start(),
      await first.start(),
      await first.start(),
    ]
    const chats = [before, reading, starting, running]
    for (const chat of chats) await first.orchestrator.submitTurn(chat, 'Fix the login')
    await first.end()

    const second = server(true, { begin: false })
    // Pressed before the app was back: the window sends it again to this server.
    await second.orchestrator.interrupt(before)
    let open!: () => void
    second.orchestrator.goOnAfterCrash(async (chat) => {
      if (chat === reading) await second.orchestrator.interrupt(chat)
      if (chat === starting) second.holdStarts(new Promise((resolve) => (open = resolve)))
    })
    await soon(() => expect(second.orchestrator.inboxStatus(starting)).toBe('starting'))
    const stopped = second.orchestrator.interrupt(starting)
    open()
    await stopped
    await soon(() => expect(second.sent(running)).toHaveLength(1))
    await second.orchestrator.interrupt(running)
    await settled()
    for (const chat of [before, reading, starting]) {
      expect(second.sent(chat)).toEqual([])
      expect(second.orchestrator.isStopped(chat)).toBe(true)
    }
    expect(second.orchestrator.isTurnRunning(running)).toBe(false)
    expect(second.store.latestTurnState(running)?.status).toBe('stopped')
  })

  it('stay as they are once put away or moved, also when that is taken back at once', async () => {
    const { server } = app()
    const first = server(false)
    const chats: Record<string, string> = {}
    for (const name of ['settled', 'snoozed', 'moved', 'task', 'helper', 'closed', 'goes']) {
      chats[name] = await first.start()
      await first.orchestrator.submitTurn(chats[name], 'Fix the login')
    }
    first.sessions.get(chats['task']!)!.runs('pnpm dev')
    await first.end()

    const second = server(true, { begin: false })
    const { orchestrator } = second
    orchestrator.settleThread(chats['settled']!)
    orchestrator.unsettleThread(chats['settled']!, true)
    orchestrator.snoozeThread(chats['snoozed']!, Date.now() + 60_000)
    orchestrator.unsnoozeThread(chats['snoozed']!, true)
    // Wherever it ends up: the person has it in hand.
    await orchestrator
      .switchAccount(
        chats['moved']!,
        { provider: 'grok', accountId: 'other' } as never,
        'afterTurn',
      )
      .catch(() => {})
    await orchestrator.stopBackgroundTask(chats['task']!, 'task-0')
    await orchestrator.stopSubagent(chats['helper']!, 'gone').catch(() => {})
    await orchestrator.close(chats['closed']!)
    orchestrator.goOnAfterCrash(async () => {})
    await soon(() => expect(second.sent(chats['goes']!)).toHaveLength(1))
    await settled()
    expect([...second.sessions.keys()]).toEqual([chats['goes']])
  })

  it('stay as they are when the person went on in the agent’s own program', async () => {
    const { server } = app()
    const first = server(false)
    const [finished, stopped, older, lost] = [
      await first.start(),
      await first.start(),
      await first.start(),
      await first.start(),
    ]
    const began = Date.now() - 60_000
    for (const chat of [finished, stopped, older, lost])
      await first.orchestrator.submitTurn(chat, 'Fix the login')
    // The person stopped this one here, and its server went down with a task of it.
    first.sessions.get(lost)!.runs('pnpm dev')
    first.sessions.get(lost)!.end('interrupted')
    await first.end()

    const second = server(true, { begin: false })
    second.orchestrator.goOnAfterCrash(async (threadId) => {
      const id = 'import:native-9'
      const createdAt = threadId === older || threadId === lost ? began : Date.now()
      second.store.append(threadId, {
        type: 'turn.started',
        turn: { id, threadId, status: 'running', createdAt },
      })
      second.store.append(threadId, {
        type: 'turn.completed',
        turnId: id,
        status: threadId === stopped ? 'interrupted' : 'completed',
      })
    })
    // One that is only found late says nothing.
    await soon(() => expect(second.sent(older)).toEqual([GO_ON_PROMPT]))
    await settled()
    for (const chat of [finished, stopped, lost]) expect(second.sent(chat)).toEqual([])
    expect(second.log.join('\n')).toContain('it went on in the agent’s own program')
  })

  it('take the messages that waited behind the cut off turn once they went on', async () => {
    const { server } = app()
    const first = server(false)
    const [chat, fails] = [await first.start(), await first.start()]
    for (const one of [chat, fails]) {
      await first.orchestrator.submitTurn(one, 'Fix the login')
      await first.orchestrator.submitTurn(one, 'Then the logout')
      await first.orchestrator.submitTurn(one, 'Then the docs')
    }
    await first.end()

    const second = server(true, { begin: false })
    const sendTurn = FakeSession.prototype.sendTurn
    const refusing = vi.spyOn(FakeSession.prototype, 'sendTurn').mockImplementation(function (
      this: FakeSession,
      ...sent
    ) {
      if (this.threadId === fails) throw new Error('no connection')
      return sendTurn.apply(this, sent)
    })
    cleanups.push(() => refusing.mockRestore())
    second.orchestrator.goOnAfterCrash(async () => {})
    await soon(() => expect(second.log.join('\n')).toContain(`${fails} did not go on`))
    await soon(() => expect(second.sent(chat)).toEqual([GO_ON_PROMPT]))
    await settled()
    expect(second.sent(chat)).toHaveLength(1)
    expect(second.orchestrator.queue(chat)).toMatchObject({ held: false })
    second.sessions.get(chat)!.end()
    await soon(() => expect(second.sent(chat)).toEqual([GO_ON_PROMPT, 'Then the logout']))
    second.sessions.get(chat)!.end()
    await soon(() => expect(second.sent(chat)).toHaveLength(3))
    // Its agent did not start: they wait for the person, in their order.
    const left = second.orchestrator.queue(fails)
    expect(left.held).toBe(true)
    expect(left.items.map((item) => item.text)).toEqual(['Then the logout', 'Then the docs'])
  })

  it('leave them where a Stop put them, also when it comes while the chat goes on', async () => {
    const { server } = app()
    const first = server(false)
    const chat = await first.start()
    await first.orchestrator.submitTurn(chat, 'Fix the login')
    await first.orchestrator.submitTurn(chat, 'Then the logout')
    await first.end()
    const second = server(true)
    await soon(() => expect(second.sent(chat)).toEqual([GO_ON_PROMPT]))
    await second.orchestrator.interrupt(chat)
    await settled()
    expect(second.sent(chat)).toEqual([GO_ON_PROMPT])
    expect(second.orchestrator.queue(chat)).toMatchObject({ held: true })
  })

  it('leave them where a Stop put them before the app closed, until the person sends', async () => {
    const { server } = app()
    const first = server(false)
    const chat = await first.start()
    await first.orchestrator.submitTurn(chat, 'Fix the login')
    await first.orchestrator.submitTurn(chat, 'Then the logout')
    await first.orchestrator.interrupt(chat)
    first.sessions.get(chat)!.end('interrupted')
    // Its agent begins a turn of its own, as when a task it left running ends.
    const own = { id: 'own', threadId: chat, status: 'running', createdAt: Date.now() } as const
    first.sessions.get(chat)!.emit({ type: 'turn.started', turn: own })
    await first.end()

    const second = server(true)
    await soon(() => expect(second.log.join('\n')).toContain('messages wait in it'))
    await settled()
    expect(second.sent(chat)).toEqual([])
    expect(second.orchestrator.queue(chat).items).toHaveLength(1)
    // They send again, which lets what waits go behind it.
    await second.orchestrator.submitTurn(chat, 'Go on')
    await soon(() => expect(second.sent(chat)).toHaveLength(1))
    await second.end()

    const third = server(true)
    await soon(() => expect(third.sent(chat)).toEqual([GO_ON_PROMPT]))
    third.sessions.get(chat)!.end()
    await soon(() => expect(third.sent(chat)).toHaveLength(2))
  })

  it('go on around a message the agent refused, which stays for the person', async () => {
    const { server } = app()
    const first = server(false)
    const [chat, solved, rests] = [await first.start(), await first.start(), await first.start()]
    for (const one of [chat, solved, rests]) {
      const session = first.sessions.get(one)!
      await first.orchestrator.submitTurn(one, 'Fix the login')
      await first.orchestrator.submitTurn(one, 'Delete the old table')
      session.sendError = new Error('no connection')
      session.end()
      await soon(() => expect(first.orchestrator.queue(one)).toMatchObject({ held: true }))
      session.sendError = undefined
      // Something else first; the app closes in the middle of it.
      await first.orchestrator.submitTurn(one, 'Look at the docs')
      await soon(() => expect(session.sent).toEqual(['Fix the login', 'Look at the docs']))
    }
    // Here the person took it out, so nothing waits for them any more.
    first.orchestrator.deleteQueuedTurn(solved, first.orchestrator.queue(solved).items[0]!.id)
    await first.orchestrator.submitTurn(solved, 'Then the logout')
    first.sessions.get(rests)!.end()
    await first.end()

    const second = server(true)
    for (const one of [chat, solved])
      await soon(() => expect(second.sent(one)).toEqual([GO_ON_PROMPT]))
    for (const one of [chat, solved]) second.sessions.get(one)!.end()
    await soon(() => expect(second.sent(solved)).toEqual([GO_ON_PROMPT, 'Then the logout']))
    await settled()
    const refused = { held: true, items: [{ text: 'Delete the old table' }] }
    expect(second.sent(chat)).toEqual([GO_ON_PROMPT])
    expect(second.orchestrator.queue(chat)).toMatchObject(refused)
    expect(second.sent(rests)).toEqual([])
    // Another message goes past it here too, and it goes once the person sends it.
    await second.orchestrator.submitTurn(rests, 'Now the footer')
    await soon(() => expect(second.sent(rests)).toEqual(['Now the footer']))
    second.sessions.get(rests)!.end()
    await settled()
    expect(second.sent(rests)).toHaveLength(1)
    expect(second.orchestrator.queue(rests)).toMatchObject(refused)
    await second.orchestrator.steerQueuedTurn(rests, second.orchestrator.queue(rests).items[0]!.id)
    expect(second.sent(rests)).toEqual(['Now the footer', 'Delete the old table'])
    expect([...second.store.refusedPrompts().keys()]).toEqual([chat])
  })

  it('leave them where they are when the version before did not note who holds them', async () => {
    const { server } = app()
    const old = server(false)
    const chat = await old.start()
    await old.orchestrator.submitTurn(chat, 'Fix the login')
    await old.orchestrator.submitTurn(chat, 'Then the logout')
    vi.spyOn(Store.prototype, 'heldQueues').mockReturnValueOnce(undefined)
    cleanups.push(() => vi.restoreAllMocks())
    await old.end()
    const updated = server(true)
    await soon(() => expect(updated.log.join('\n')).toContain('messages wait in it'))
    await settled()
    expect(updated.sent(chat)).toEqual([])
    expect(updated.store.heldQueues()).toEqual([chat])
  })

  it('wait where the person has to say something first, or put the chat away', async () => {
    const { server } = app()
    const first = server(false)
    const chats: Record<string, string> = {}
    for (const name of ['asks', 'queue', 'settled', 'closed', 'deleted', 'stopped', 'goes']) {
      chats[name] = await first.start()
      await first.orchestrator.submitTurn(chats[name], 'Fix the login')
    }
    first.sessions.get(chats['asks']!)!.emit({
      type: 'approval.requested',
      request: {
        id: 'ask-1',
        turnId: `s1-${chats['asks']}-turn-1`,
        kind: 'command',
        command: 'pnpm install',
        createdAt: Date.now(),
      } as never,
    })
    // At rest with a message that waits: only the person sends that.
    first.sessions.get(chats['queue']!)!.runs('pnpm dev')
    first.sessions.get(chats['queue']!)!.end()
    first.store.enqueueQueuedTurn({
      threadId: chats['queue']!,
      id: 'local:waits',
      text: 'Then this',
      attachments: [],
      createdAt: Date.now(),
      options: {},
      channel: 'main',
    } as never)
    first.sessions.get(chats['stopped']!)!.runs('pnpm dev')
    first.sessions.get(chats['stopped']!)!.end('interrupted')
    await first.end()

    const second = server(true, { begin: false })
    second.orchestrator.settleThread(chats['settled']!)
    await second.orchestrator.close(chats['closed']!)
    second.store.deleteThread(chats['deleted']!)
    second.orchestrator.forgetDeletedThread(chats['deleted']!)
    second.orchestrator.goOnAfterCrash(async () => {})
    await soon(() => expect(second.sent(chats['goes']!)).toHaveLength(1))
    await settled()
    expect([...second.sessions.keys()]).toEqual([chats['goes']])
    expect(second.orchestrator.queue(chats['queue']!).items).toHaveLength(1)
    expect(second.orchestrator.lostBackground(chats['stopped']!)?.count).toBe(1)
  })

  it('wait where the account is signed out or at its limit', async () => {
    for (const trouble of ['signed out', 'full'] as const) {
      const { server } = app(trouble !== 'signed out')
      const first = server(false)
      const chat = await first.start()
      await first.orchestrator.submitTurn(chat, 'Fix the login')
      await first.end()
      const second = server(true, { begin: false })
      if (trouble === 'signed out') await second.orchestrator.account('grok')
      else
        vi.spyOn(second.orchestrator, 'accountPool').mockReturnValue({
          provider: 'grok',
          accounts: [
            {
              accountId: 'default',
              label: 'Default',
              status: 'ready',
              windows: [
                {
                  id: 'five_hour',
                  label: '5 hours',
                  kind: 'session',
                  usedPercent: 100,
                  resetsAt: Date.now() + 3_600_000,
                },
              ],
            },
          ],
        } as never)
      second.orchestrator.goOnAfterCrash(async () => {})
      await settled()
      expect(second.sessions.size).toBe(0)
      expect(second.log.join('\n')).toContain(
        trouble === 'full' ? 'its account is at its limit' : 'its account is signed out',
      )
      expect(second.orchestrator.isStopped(chat)).toBe(true)
    }
  })

  it('keep the card, and the note for the next prompt, when the agent does not start', async () => {
    const { server } = app()
    const first = server(false)
    const [chat, next] = [await first.start(), await first.start()]
    for (const one of [chat, next]) await first.orchestrator.submitTurn(one, 'Fix the login')
    first.sessions.get(chat)!.runs(...tasks)
    await first.end()

    const second = server(true, { begin: false })
    // Looked at just now, so its agent is there already; it refuses the prompt.
    await second.orchestrator.prepareThread(chat, async () => {})
    second.sessions.get(chat)!.sendError = new Error('no connection')
    second.orchestrator.goOnAfterCrash(async () => {})
    await soon(() => expect(second.sent(next)).toHaveLength(1))
    await settled()
    expect(second.sent(chat)).toEqual([])
    expect(second.orchestrator.isStopped(chat)).toBe(true)
    expect(second.orchestrator.lostBackground(chat)?.count).toBe(2)
    second.sessions.get(chat)!.sendError = undefined
    await second.orchestrator.submitTurn(chat, 'Go on')
    expect(second.sent(chat)).toEqual([lostTasksNotice(tasks) + 'Go on'])
  })
})
