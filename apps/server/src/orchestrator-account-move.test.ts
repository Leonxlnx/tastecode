import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AccountId, DomainEvent, Model, ProviderId } from '@harness/contracts'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { AccountNotFoundError, type AccountDirectory } from './account-directory.js'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { compactHistoryReplay } from './history-replay.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { HANDOVER_CONTEXT_NOTICE } from './provider-session.js'
import { Store } from './store.js'
import { SubagentBroker } from './subagent-broker.js'

/** Account folders ('default' for the default account) whose sign-in reads say signed out. */
const signedOut = vi.hoisted(() => new Set<string>())

vi.mock('@harness/adapter-claude-code', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/adapter-claude-code')>()),
  claudeAccount: async (options?: { accountHome?: string }) => ({
    signedIn: !signedOut.has(options?.accountHome ?? 'default'),
  }),
}))

const root = mkdtempSync(path.join(os.tmpdir(), 'harness-account-move-'))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const PATIENT = { timeout: 20_000, interval: 5 }

/** One prompt or answer of a session, as the stand-in saves and reads it back. */
type Line = { id: string; who: 'user' | 'agent'; text: string }

type StandIn = AgentSession & {
  id: string
  home: string
  disposed: boolean
  /** The whole conversation this session's agent has before it. */
  knows: () => string[]
  finish(answer?: string, status?: 'completed' | 'interrupted' | 'failed'): void
  ask(id: string): void
  question(id: string): void
  helper(running: boolean): void
  /** The agent begins a turn nobody asked for, as at the report of a helper. */
  begins(): void
}

/**
 * A computer with several accounts of one agent. The agent is a stand-in that, as the real ones
 * do, saves each session as a file in the folder of the account it runs as and knows only what
 * that file says. A move is right when the agent on the other account knows the conversation.
 */
function computer(
  given: {
    accounts?: string[]
    store?: Store
    homes?: Record<string, string>
    provider?: ProviderId
    /** The agent cannot take a saved session on: the conversation goes as text. */
    noCarry?: boolean
    /** Answers reach the file only when \`save()\` is called. */
    savesLate?: boolean
    models?: Record<string, string[]>
    /** How long a stopped turn's agent may take to end it. */
    stopSettleMs?: number
  } = {},
) {
  const provider = given.provider ?? 'claude-code'
  const homes =
    given.homes ??
    Object.fromEntries(
      ['default', ...(given.accounts ?? ['work'])].map((id) => {
        const home = mkdtempSync(path.join(root, `${id}-`))
        mkdirSync(path.join(home, 'sessions'))
        return [id, home]
      }),
    )
  const folder = mkdtempSync(path.join(root, 'project-'))
  const store = given.store ?? new Store(':memory:')
  const sessions: StandIn[] = []
  const log: string[] = []
  const picks: boolean[] = []
  const behaviour = {
    /** Why no session starts on an account, by account id. */
    broken: {} as Record<string, string>,
    /** The agent takes a Stop and goes on for a while; `finish` ends its turn. */
    slowStop: false,
    /** What an agent still saves while its process ends. */
    lastWords: undefined as string | undefined,
    /** Why the agent takes no prompt. */
    refuses: undefined as string | undefined,
    /** Held until resolved, to look at the chat while its agent is brought back. */
    resumeGate: undefined as Promise<void> | undefined,
    /** Held until resolved, to look at the chat while it moves. */
    gate: undefined as Promise<void> | undefined,
  }
  const accountOf = (home: string) => Object.keys(homes).find((id) => homes[id] === home)!
  const file = (home: string, id: string) => path.join(home, 'sessions', `${id}.jsonl`)
  const read = (home: string, id: string): Line[] =>
    readFileSync(file(home, id), 'utf8')
      .split('\n')
      .flatMap((line) => (line ? [JSON.parse(line) as Line] : []))
  let count = 0

  const open = (home: string, id: string, options: StartOptions | undefined): StandIn => {
    const listeners: Array<(event: DomainEvent) => void> = []
    let changed: (() => void) | undefined
    let agents: Array<{ id: string; description: string }> = []
    let running: string | undefined
    let threadIdOfTurn = ''
    let newest: string | undefined
    const emit = (event: DomainEvent) => {
      for (const listener of listeners) listener(event)
    }
    const save = (line: Line) => {
      newest = line.id
      appendFileSync(file(home, id), `${JSON.stringify(line)}\n`)
    }
    const created: StandIn = {
      id,
      home,
      disposed: false,
      knows: () => read(home, id).map(({ text }) => text),
      capabilities: {
        steer: false,
        fork: false,
        interrupt: true,
        reasoningItems: false,
        approvals: true,
        images: false,
      },
      savedThrough: () => newest,
      sendTurn: async (threadId, text) => {
        if (behaviour.refuses) {
          await behaviour.gate
          throw new Error(behaviour.refuses)
        }
        // Two agents at work in one folder is what must never happen.
        const others = sessions.filter((one) => one !== created && !one.disposed)
        if (others.length > 0) log.push(`BESIDE ${others.map((one) => one.id).join()}`)
        log.push(`${accountOf(home)}: ${text}`)
        save({ id: crypto.randomUUID(), who: 'user', text })
        const turnId = `turn-${crypto.randomUUID()}`
        running = turnId
        threadIdOfTurn = threadId
        setImmediate(() =>
          emit({
            type: 'turn.started',
            turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
          }),
        )
        return turnId
      },
      finish: (answer, status = 'completed') => {
        const turnId = running!
        running = undefined
        if (answer !== undefined) {
          save({ id: crypto.randomUUID(), who: 'agent', text: answer })
          emit({
            type: 'item.completed',
            item: {
              id: `${turnId}-answer`,
              turnId,
              type: 'message',
              role: 'assistant',
              status: 'completed',
              text: answer,
              createdAt: Date.now(),
            },
          })
        }
        emit({ type: 'turn.completed', turnId, status })
      },
      ask: (approvalId) =>
        emit({
          type: 'approval.requested',
          request: { id: approvalId, kind: 'command', command: 'pnpm test', createdAt: Date.now() },
        }),
      question: (id) =>
        emit({
          type: 'user_input.requested',
          request: {
            id,
            turnId: running!,
            questions: [
              {
                id: 'which',
                header: 'Tests',
                question: 'Which tests?',
                allowOther: true,
                secret: false,
                options: null,
              },
            ],
            autoResolutionMs: null,
            createdAt: Date.now(),
          },
        }),
      respondToUserInput: (id, answers) => log.push(`answered ${id}: ${answers['which']?.join()}`),
      backgroundAgents: () => agents,
      backgroundTasks: () => [],
      onBackgroundTasksChanged: (listener) => {
        changed = listener
        return () => {}
      },
      helper: (works) => {
        agents = works ? [{ id: 'helper-1', description: 'Reads the docs' }] : []
        changed?.()
      },
      interrupt: async () => {
        if (running && !behaviour.slowStop)
          setImmediate(() => running && created.finish(undefined, 'interrupted'))
      },
      begins: () => {
        running = `turn-${crypto.randomUUID()}`
        emit({
          type: 'turn.started',
          turn: {
            id: running,
            threadId: threadIdOfTurn,
            status: 'running',
            createdAt: Date.now(),
          },
        })
      },
      respondToApproval: (approvalId) => log.push(`answered ${approvalId} for ${threadIdOfTurn}`),
      dispose: async () => {
        const words = behaviour.lastWords
        if (words !== undefined && !created.disposed) {
          await new Promise((resolve) => setTimeout(resolve, 30))
          save({ id: crypto.randomUUID(), who: 'agent', text: words })
        }
        created.disposed = true
      },
      on: (event: 'event' | 'log', listener: (value: never) => void) => {
        if (event === 'event') listeners.push(listener as (event: DomainEvent) => void)
      },
    }
    log.push(`${accountOf(home)} opened${options?.model ? ` with ${options.model}` : ''}`)
    sessions.push(created)
    return created
  }

  const runtimeFor = (
    provider: ProviderId,
    _onLog: (line: string) => void,
    accountHome?: string,
  ): ProviderRuntime => {
    const home = accountHome ?? homes['default']!
    /** As at every adapter, a start that is called off ends its process and fails. */
    const pass = async (gate: Promise<void> | undefined, { cancel }: StartOptions) => {
      const calledOff = new Promise<never>((_resolve, reject) =>
        cancel?.addEventListener('abort', () => reject(new Error('called off'))),
      )
      if (gate) await Promise.race([gate, calledOff])
    }
    const start = async (workspacePath: string, options: StartOptions, lines: Line[]) => {
      await pass(behaviour.gate, options)
      const broken = behaviour.broken[accountOf(home)]
      if (broken) throw new Error(broken)
      count += 1
      const id = `session-${count}`
      writeFileSync(file(home, id), lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
      return {
        thread: { id, provider, workspacePath, createdAt: Date.now() },
        session: open(home, id, options),
      }
    }
    return {
      start: (workspacePath, options) => start(workspacePath, options, []),
      async resume(threadId, workspacePath, options) {
        const id = options.providerSessionId ?? threadId
        await pass(behaviour.resumeGate, options)
        if (!existsSync(file(home, id))) throw new Error(`No saved session ${id}`)
        return {
          thread: { id: threadId, provider, workspacePath, createdAt: Date.now() },
          session: open(home, id, options),
        }
      },
      ...(given.noCarry
        ? {}
        : {
            async fork(workspacePath, from, options) {
              const source = from.accountHome ?? homes['default']!
              if (!existsSync(file(source, from.providerSessionId)))
                throw new Error('no saved conversation to carry on')
              const lines = read(source, from.providerSessionId)
              if (from.through !== undefined && !lines.some(({ id }) => id === from.through))
                throw new Error('the end of the conversation is not saved')
              return start(workspacePath, options, lines)
            },
          }),
      listModels: async () =>
        (given.models?.[accountOf(home)] ?? ['opus']).map((id): Model => ({
          id,
          displayName: id,
          isDefault: true,
          reasoningEfforts: [],
        })),
    }
  }
  const accounts: AccountDirectory = {
    home: (_provider, accountId) => {
      if (accountId === undefined || accountId === 'default') return undefined
      if (!homes[accountId]) throw new AccountNotFoundError()
      return homes[accountId]
    },
    active: () => 'default',
    accounts: (of) =>
      of === provider
        ? Object.keys(homes).map((id) => ({
            id,
            provider,
            label: id,
            managed: id !== 'default',
          }))
        : [],
  }
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    onLog: () => {},
    onLogin: () => {},
    runtimeFor,
    accounts,
    onAccountPick: (_threadId, moved) => picks.push(moved),
    mcpConfig: new McpConfigStore(path.join(root, 'mcp.json')),
    worktreeRoot: path.join(root, 'trees'),
    ...(given.stopSettleMs === undefined ? {} : { stopSettleMs: given.stopSettleMs }),
  })
  const move = (threadId: string, accountId: AccountId, when: 'afterTurn' | 'stop' = 'afterTurn') =>
    orchestrator.switchAccount(threadId, { provider, accountId, model: 'opus' }, when)
  /** Sends as a window does, and waits until the agent works on it or it waits in the queue. */
  const send = async (threadId: string, text: string) => {
    const sent = await orchestrator.submitTurn(threadId, text, [], {}, crypto.randomUUID())
    await settle()
    return sent
  }
  const say = async (threadId: string, text: string, answer: string) => {
    await send(threadId, text)
    sessions.at(-1)!.finish(answer)
    await settle()
  }
  /** Everything said in the chat, as every window shows it. */
  const shown = (threadId: string) =>
    compactHistoryReplay(store.history(threadId)).flatMap(({ event }) =>
      event.type === 'item.completed' && event.item.type === 'message' ? [event.item.text] : [],
    )
  const notices = (threadId: string) =>
    compactHistoryReplay(store.history(threadId)).flatMap(({ event }) =>
      event.type === 'item.completed' && event.item.type === 'notice'
        ? [
            event.item.text ??
              `${event.item.notice?.accountOnly ? 'moved' : 'left its agent'} to ${event.item.notice?.accountId ?? 'default'}`,
          ]
        : [],
    )
  const on = (threadId: string) => store.thread(threadId)?.accountId ?? 'default'
  return {
    provider,
    homes,
    folder,
    store,
    sessions,
    log,
    picks,
    behaviour,
    orchestrator,
    move,
    send,
    say,
    shown,
    notices,
    on,
  }
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve))
}

const open: Array<{ disposeAll(): Promise<void> }> = []
const closeAll = async () => {
  for (const one of open.splice(0)) await one.disposeAll()
}
afterEach(async () => {
  signedOut.clear()
  await closeAll()
})

/** A chat on the default account with one turn behind it. */
async function chatWithATurn(given: Parameters<typeof computer>[0] = {}) {
  const made = computer(given)
  open.push(made.orchestrator)
  const chat = await made.orchestrator.startThread(made.provider, made.folder)
  await made.say(chat.id, 'Rename the loader', 'Renamed it')
  return { ...made, id: chat.id }
}

describe('switching the account of an open chat', () => {
  it('takes a message along whose agent was still coming back when it left at once', async () => {
    const database = path.join(mkdtempSync(path.join(root, 'store-')), 'app.db')
    const before = await chatWithATurn({ store: new Store(database) })
    await closeAll()
    before.store.close()
    const after = computer({ store: new Store(database), homes: before.homes })
    open.push(after.orchestrator)
    after.behaviour.resumeGate = new Promise(() => {})
    const sent = after.orchestrator.submitTurn(before.id, 'Go on', [], {}, 'go-on')
    await settle()

    await expect(after.move(before.id, 'work', 'stop')).resolves.toBe(true)

    await expect(sent).resolves.toMatchObject({ queued: false })
    expect(after.on(before.id)).toBe('work')
    expect(after.log).toEqual(['work opened', 'work: Go on'])
    expect(after.sessions[0]!.knows()).toEqual(['Rename the loader', 'Renamed it', 'Go on'])
    await closeAll()
    after.store.close()
  })

  it('takes nothing along that a Stop called off meanwhile', async () => {
    const database = path.join(mkdtempSync(path.join(root, 'store-')), 'app.db')
    const before = await chatWithATurn({ store: new Store(database) })
    await closeAll()
    before.store.close()
    const after = computer({ store: new Store(database), homes: before.homes })
    open.push(after.orchestrator)
    after.behaviour.resumeGate = new Promise(() => {})
    after.behaviour.gate = new Promise(() => {})
    const sent = after.orchestrator
      .submitTurn(before.id, 'Go on', [], {}, 'go-on')
      .catch((error: Error) => error.message)
    await settle()
    await after.move(before.id, 'work', 'stop')
    await settle()
    await after.orchestrator.interrupt(before.id)

    await expect(sent).resolves.toBe('The move was stopped.')
    expect(after.log).toEqual([])
    expect(after.on(before.id)).toBe('default')
    await closeAll()
    after.store.close()
  })

  it.each([
    ['the conversation carried on', {}],
    ['a new session', { noCarry: true }],
  ])('ends the start of the next agent at a Stop, and goes on where it is (%s)', async (_, how) => {
    const { id, move, say, on, behaviour, orchestrator, sessions, log } = await chatWithATurn(how)
    behaviour.gate = new Promise(() => {})
    const moving = move(id, 'work').catch((error: Error) => error.message)
    await settle()
    const sent = orchestrator
      .submitTurn(id, 'Then the docs', [], {}, 'docs')
      .catch((error: Error) => error.message)
    await settle()

    await orchestrator.interrupt(id)

    await expect(moving).resolves.toBe('The move was stopped.')
    await expect(sent).resolves.toBe('The move was stopped.')
    expect(on(id)).toBe('default')
    // The next message waits for nothing.
    await say(id, 'Now the tests', 'Done')
    expect(sessions).toHaveLength(1)
    expect(log.at(-1)).toBe('default: Now the tests')
    // The account can be picked again.
    behaviour.gate = undefined
    await expect(move(id, 'work')).resolves.toBe(false)
    expect(on(id)).toBe('work')
  })

  it('moves an idle chat at once, with its whole conversation and one line about it', async () => {
    const { id, move, say, sessions, shown, notices, on, log } = await chatWithATurn()

    await expect(move(id, 'work')).resolves.toBe(false)

    expect(on(id)).toBe('work')
    expect(sessions[0]!.disposed).toBe(true)
    await say(id, 'Now the tests', 'Done')
    expect(sessions[1]!.knows()).toEqual([
      'Rename the loader',
      'Renamed it',
      'Now the tests',
      'Done',
    ])
    expect(shown(id)).toEqual(['Rename the loader', 'Renamed it', 'Now the tests', 'Done'])
    expect(notices(id)).toEqual(['moved to work'])
    expect(log.filter((line) => line.startsWith('BESIDE'))).toEqual([])
  })

  it('comes back with everything that was said on the other account', async () => {
    const { id, move, say, sessions, shown, on, store, orchestrator } = await chatWithATurn({
      accounts: ['work', 'third'],
    })
    await move(id, 'work')
    await say(id, 'Now the tests', 'Tests done')
    await move(id, 'default')
    await say(id, 'Now the docs', 'Docs done')
    await move(id, 'third')
    await say(id, 'Now commit', 'Committed')
    await move(id, 'default')
    await say(id, 'Now push', 'Pushed')

    const all = [
      'Rename the loader',
      'Renamed it',
      'Now the tests',
      'Tests done',
      'Now the docs',
      'Docs done',
      'Now commit',
      'Committed',
      'Now push',
      'Pushed',
    ]
    expect(sessions.at(-1)!.knows()).toEqual(all)
    expect(shown(id)).toEqual(all)
    expect(on(id)).toBe('default')
    // One chat, whatever sessions it ran on.
    expect(store.threads().map((thread) => thread.id)).toEqual([id])
    expect(orchestrator.queue(id).items).toEqual([])
  })

  it('moves by itself when the turn under way has ended, and only then', async () => {
    const { id, move, send, sessions, on, store, picks, notices } = await chatWithATurn()
    await send(id, 'Now the tests')

    await expect(move(id, 'work')).resolves.toBe(true)

    expect(on(id)).toBe('default')
    expect(sessions).toHaveLength(1)
    expect(store.threadSettings(id).nextAccountId).toBe('work')
    sessions[0]!.finish('Tests done')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
    await settle()
    expect(store.threadSettings(id).nextAccountId).toBeUndefined()
    expect(picks).toEqual([false, true])
    expect(sessions[1]!.knows()).toEqual([
      'Rename the loader',
      'Renamed it',
      'Now the tests',
      'Tests done',
    ])
    expect(notices(id)).toEqual(['moved to work'])
  })

  it('takes waiting messages along, in order and each once', async () => {
    const { id, move, send, sessions, log, orchestrator, on } = await chatWithATurn()
    await send(id, 'Now the tests')
    await send(id, 'Then the docs')
    await send(id, 'Then commit')
    await move(id, 'work')

    sessions[0]!.finish('Tests done')
    await vi.waitFor(() => expect(log).toContain('work: Then the docs'), PATIENT)
    expect(orchestrator.queue(id).items.map(({ text }) => text)).toEqual(['Then commit'])
    await settle()
    sessions[1]!.finish('Docs done')
    await vi.waitFor(() => expect(log).toContain('work: Then commit'), PATIENT)

    expect(on(id)).toBe('work')
    expect(log.filter((line) => line.includes(': '))).toEqual([
      'default: Rename the loader',
      'default: Now the tests',
      'work: Then the docs',
      'work: Then commit',
    ])
    expect(log.filter((line) => line.startsWith('BESIDE'))).toEqual([])
  })

  it('stops the turn and moves at once when asked to; what waited keeps waiting', async () => {
    const { id, move, send, sessions, log, orchestrator, on, shown } = await chatWithATurn()
    await send(id, 'Now the tests')
    await send(id, 'Then the docs')

    await move(id, 'work', 'stop')

    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
    await settle()
    expect(orchestrator.queue(id)).toMatchObject({ held: true, items: [{ text: 'Then the docs' }] })
    expect(log).not.toContain('work: Then the docs')
    await send(id, 'Go on')
    await vi.waitFor(() => expect(sessions[1]!.knows()).toContain('Then the docs'), PATIENT)
    await settle()
    sessions[1]!.finish('Docs done')
    await vi.waitFor(() => expect(sessions[1]!.knows()).toContain('Go on'), PATIENT)
    expect(shown(id).filter((text) => text === 'Then the docs')).toHaveLength(1)
  })

  it.each(['a Stop, then the account', 'one press for both'])(
    'lets the agent end a stopped turn before another one starts (%s)',
    async (how) => {
      const { id, move, send, sessions, behaviour, log, orchestrator, on } = await chatWithATurn()
      behaviour.slowStop = true
      await send(id, 'Now the tests')
      let moved: Promise<boolean> | undefined
      // A window sends what is written next once the server has taken the Stop.
      if (how === 'one press for both') await move(id, 'work', 'stop')
      else {
        await orchestrator.interrupt(id)
        moved = move(id, 'work')
      }
      const written = send(id, 'Only the unit tests')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(sessions).toHaveLength(1)
      expect(on(id)).toBe('default')

      sessions[0]!.finish('Half of the tests', 'interrupted')
      await moved
      await written
      await vi.waitFor(() => expect(log).toContain('work: Only the unit tests'), PATIENT)
      expect(sessions[1]!.knows()).toContain('Half of the tests')
      expect(sessions.map(({ disposed }) => disposed)).toEqual([true, false])
      expect(log.filter((line) => line.startsWith('BESIDE'))).toEqual([])
    },
  )

  it('moves also when the agent never ends its stopped turn, whose process is ended first', async () => {
    const { id, move, send, sessions, behaviour, log, on } = await chatWithATurn({
      stopSettleMs: 40,
    })
    behaviour.slowStop = true
    await send(id, 'Now the tests')
    await move(id, 'work', 'stop')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
    await settle()
    expect(sessions[0]!.disposed).toBe(true)
    expect(sessions.filter(({ disposed }) => !disposed).map(({ home }) => home)).toHaveLength(1)
    await send(id, 'Go on')
    await vi.waitFor(() => expect(log).toContain('work: Go on'), PATIENT)
    expect(log.filter((line) => line.startsWith('BESIDE'))).toEqual([])
  })

  it.each(['now', 'after its turn'])(
    'does not bring an ended agent back for what was written after the Stop (%s)',
    async (when) => {
      const { id, move, send, sessions, behaviour, log, orchestrator, on } = await chatWithATurn({
        stopSettleMs: 40,
      })
      behaviour.slowStop = true
      await send(id, 'Now the tests')
      await orchestrator.interrupt(id)
      const written = send(id, 'Only the unit tests')
      await move(id, 'work', when === 'now' ? 'stop' : 'afterTurn')
      await written

      await vi.waitFor(() => expect(log).toContain('work: Only the unit tests'), PATIENT)
      expect(on(id)).toBe('work')
      const opened = log.filter((line) => line.includes('opened'))
      expect(opened.map((line) => line.split(' ')[0])).toEqual(['default', 'work'])
      expect(sessions.map(({ disposed }) => disposed)).toEqual([true, false])
    },
  )

  it('still moves when what was written after the Stop is taken back by another one', async () => {
    const { id, move, send, sessions, behaviour, log, orchestrator, on } = await chatWithATurn()
    behaviour.slowStop = true
    await send(id, 'Now the tests')
    await orchestrator.interrupt(id)
    const written = send(id, 'Only the unit tests')
    void written.catch(() => undefined)
    await settle()
    await expect(move(id, 'work')).resolves.toBe(true)
    await orchestrator.interrupt(id)
    await expect(written).rejects.toThrow('cancelled')
    expect(sessions).toHaveLength(1)

    sessions[0]!.finish('Half of the tests', 'interrupted')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
    await settle()
    expect(sessions.map(({ disposed }) => disposed)).toEqual([true, false])
    expect(log.filter((line) => line.includes('Only the unit tests'))).toEqual([])
  })

  it('sends a held message where the chat moves to when the user picks it out', async () => {
    const database = path.join(mkdtempSync(path.join(root, 'store-')), 'app.db')
    const before = await chatWithATurn({ store: new Store(database) })
    await before.send(before.id, 'Now the tests')
    await before.send(before.id, 'Then the docs')
    await before.move(before.id, 'work')
    await closeAll()
    before.store.close()

    const after = computer({ store: new Store(database), homes: before.homes })
    open.push(after.orchestrator)
    after.store.recoverInterruptedThreads()
    const [waiting] = after.orchestrator.queue(before.id).items
    await after.orchestrator.steerQueuedTurn(before.id, waiting!.id)

    await vi.waitFor(() => expect(after.log).toContain('work: Then the docs'), PATIENT)
    // The account it leaves starts no agent for that.
    expect(after.log.filter((line) => line.startsWith('default'))).toEqual([])
    await closeAll()
    after.store.close()
  })

  it('sends a message its window sends again on the account the chat moves to', async () => {
    const database = path.join(mkdtempSync(path.join(root, 'store-')), 'app.db')
    const before = await chatWithATurn({ store: new Store(database) })
    await before.send(before.id, 'Now the tests')
    await before.orchestrator.submitTurn(before.id, 'Then the docs', [], {}, 'sent-1')
    await before.move(before.id, 'work')
    await closeAll()
    before.store.close()

    const after = computer({ store: new Store(database), homes: before.homes })
    open.push(after.orchestrator)
    after.store.recoverInterruptedThreads()
    await expect(after.orchestrator.sentBefore(before.id, 'sent-1')).resolves.toMatchObject({
      queued: true,
    })

    await vi.waitFor(() => expect(after.log).toContain('work: Then the docs'), PATIENT)
    // The account it leaves starts no agent for that.
    expect(after.log.filter((line) => line.startsWith('default'))).toEqual([])
    await closeAll()
    after.store.close()
  })

  it('leaves an open permission card answerable until the turn has ended', async () => {
    const { id, move, send, sessions, log, orchestrator, on } = await chatWithATurn()
    await send(id, 'Now the tests')
    sessions[0]!.ask('ask-1')
    await settle()

    await expect(move(id, 'work')).resolves.toBe(true)
    orchestrator.respondToApproval(id, 'ask-1', 'approve')

    expect(log).toContain(`answered ask-1 for ${id}`)
    expect(on(id)).toBe('default')
    sessions[0]!.finish('Tests done')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
  })

  it('leaves an open question answerable until the turn has ended', async () => {
    const { id, move, send, sessions, log, orchestrator, on } = await chatWithATurn()
    await send(id, 'Now the tests')
    sessions[0]!.question('question-1')
    await settle()

    await expect(move(id, 'work')).resolves.toBe(true)
    orchestrator.respondToUserInput(id, 'question-1', { which: ['The unit tests'] })

    expect(log).toContain('answered question-1: The unit tests')
    expect(on(id)).toBe('default')
    sessions[0]!.finish('Tests done')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
  })

  it('waits for the helpers its agent still runs, and holds new messages until it moved', async () => {
    const { id, move, send, sessions, log, orchestrator, on } = await chatWithATurn()
    await send(id, 'Now the tests')
    sessions[0]!.helper(true)
    await move(id, 'work')
    sessions[0]!.finish('A helper reads the docs')
    await settle()

    expect(on(id)).toBe('default')
    await expect(send(id, 'And commit')).resolves.toMatchObject({ queued: true })
    expect(log).not.toContain('default: And commit')
    expect(sessions[0]!.disposed).toBe(false)

    sessions[0]!.helper(false)
    await vi.waitFor(() => expect(log).toContain('work: And commit'), PATIENT)
    expect(orchestrator.queue(id).items).toEqual([])
  })

  it('does not wait for helpers when the user says now', async () => {
    const { id, move, send, sessions, on } = await chatWithATurn()
    await send(id, 'Now the tests')
    sessions[0]!.helper(true)
    await move(id, 'work', 'stop')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
    expect(sessions[0]!.disposed).toBe(true)
  })

  it('lets a chat go on elsewhere whose turn failed with messages held', async () => {
    const { id, send, sessions, log, orchestrator, on, provider } = await chatWithATurn()
    await send(id, 'Now the tests')
    await send(id, 'Then the docs')
    // As at a plan limit: the turn ends, and what waits is held for the user.
    await orchestrator.interrupt(id)
    await settle()
    expect(orchestrator.queue(id).held).toBe(true)

    await orchestrator.changeProvider(id, { provider, accountId: 'work' })
    await settle()

    expect(on(id)).toBe('work')
    expect(orchestrator.queue(id)).toMatchObject({ held: true, items: [{ text: 'Then the docs' }] })
    expect(log).not.toContain('work: Then the docs')
    // Continue on the limit card: it goes before what waited.
    await orchestrator.submitTurn(id, 'Continue', [], {}, crypto.randomUUID(), 'desktop', true)
    await vi.waitFor(() => expect(sessions[1]!.knows().at(-1)).toBe('Continue'), PATIENT)
    await settle()
    sessions[1]!.finish('Went on')
    await vi.waitFor(() => expect(sessions[1]!.knows().at(-1)).toBe('Then the docs'), PATIENT)
  })

  it('makes a pick from before a restart with the next message', async () => {
    const database = path.join(mkdtempSync(path.join(root, 'store-')), 'app.db')
    const before = await chatWithATurn({ store: new Store(database) })
    await before.send(before.id, 'Now the tests')
    await before.move(before.id, 'work')
    await closeAll()
    before.store.close()

    const after = computer({ store: new Store(database), homes: before.homes })
    open.push(after.orchestrator)
    after.store.recoverInterruptedThreads()
    expect(after.on(before.id)).toBe('default')
    expect(after.store.threadSettings(before.id).nextAccountId).toBe('work')
    await after.send(before.id, 'Go on')

    expect(after.log).toEqual(['work opened', 'work: Go on'])
    expect(after.sessions[0]!.knows()).toEqual([
      'Rename the loader',
      'Renamed it',
      'Now the tests',
      'Go on',
    ])
    expect(after.on(before.id)).toBe('work')
    await closeAll()
    after.store.close()
  })

  it('leaves what a restart left waiting where it is, for the user to send', async () => {
    const database = path.join(mkdtempSync(path.join(root, 'store-')), 'app.db')
    const before = await chatWithATurn({ store: new Store(database) })
    await before.send(before.id, 'Now the tests')
    await before.send(before.id, 'Then the docs')
    await closeAll()
    before.store.close()

    const after = computer({ store: new Store(database), homes: before.homes })
    open.push(after.orchestrator)
    after.store.recoverInterruptedThreads()
    await after.move(before.id, 'work')
    await settle()

    expect(after.on(before.id)).toBe('work')
    expect(after.orchestrator.queue(before.id)).toMatchObject({
      held: true,
      items: [{ text: 'Then the docs' }],
    })
    await closeAll()
    after.store.close()
  })

  it('carries a chat brought in from the agent’s own history', async () => {
    const made = computer()
    open.push(made.orchestrator)
    writeFileSync(
      path.join(made.homes['default']!, 'sessions', 'theirs.jsonl'),
      `${JSON.stringify({ id: 'a', who: 'user', text: 'Said in the terminal' })}\n`,
    )
    made.store.addProviderThread('external:claude-code:theirs', made.provider, {
      id: 'theirs',
      workspacePath: made.folder,
      title: 'From the terminal',
      createdAt: 1,
      updatedAt: 1,
      revision: '1',
    })

    await made.move('external:claude-code:theirs', 'work')
    await made.say('external:claude-code:theirs', 'Go on here', 'Yes')

    expect(made.sessions[0]!.knows()).toEqual(['Said in the terminal', 'Go on here', 'Yes'])
    expect(made.on('external:claude-code:theirs')).toBe('work')
  })

  it('stays in its private checkout', async () => {
    const made = computer()
    open.push(made.orchestrator)
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: made.folder, stdio: 'ignore' })
    git('init', '--initial-branch=main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    writeFileSync(path.join(made.folder, 'loader.ts'), 'export const loader = 1\n')
    git('add', '.')
    git('commit', '-m', 'initial')
    const chat = await made.orchestrator.startThread(made.provider, made.folder, { isolate: true })
    await made.say(chat.id, 'Rename the loader', 'Renamed it')
    const checkout = made.store.thread(chat.id)!.worktreePath!
    writeFileSync(path.join(checkout, 'loader.ts'), 'export const loader = 2\n')

    await made.move(chat.id, 'work')

    expect(made.store.thread(chat.id)).toMatchObject({ accountId: 'work', worktreePath: checkout })
    expect(readFileSync(path.join(checkout, 'loader.ts'), 'utf8')).toBe('export const loader = 2\n')
    expect(made.sessions[1]!.knows()).toEqual(['Rename the loader', 'Renamed it'])
  })

  it('sends the conversation as text where the agent cannot take its session on', async () => {
    const { id, move, send, sessions, provider } = await chatWithATurn({
      provider: 'grok',
      noCarry: true,
    })
    expect(provider).toBe('grok')
    await move(id, 'work')
    await send(id, 'Now the tests')
    const [first] = sessions[1]!.knows()
    expect(first!.startsWith(HANDOVER_CONTEXT_NOTICE)).toBe(true)
    expect(first).toContain('Rename the loader')
    expect(first).toContain('Renamed it')
    expect(first).toContain('Now the tests')
  })

  it('sends it as text too when the saved session is gone or lacks its end', async () => {
    for (const harm of [
      (session: StandIn) => rmSync(path.join(session.home, 'sessions', `${session.id}.jsonl`)),
      (session: StandIn) =>
        writeFileSync(path.join(session.home, 'sessions', `${session.id}.jsonl`), ''),
    ]) {
      const { id, move, send, sessions } = await chatWithATurn()
      harm(sessions[0]!)
      await move(id, 'work')
      await send(id, 'Now the tests')
      expect(sessions[1]!.knows()[0]).toContain('Renamed it')
    }
  })
})

describe('a chat that is busy with something else than its turn', () => {
  it('does not wait for the sub-agents the app runs, which go on through the move', async () => {
    const { id, move, orchestrator, on } = await chatWithATurn()
    // The agent itself reports none.
    vi.spyOn(orchestrator, 'hasBackgroundAgents').mockReturnValue(true)
    await expect(move(id, 'work')).resolves.toBe(false)
    expect(on(id)).toBe('work')
  })

  it('sends what waited for the move when the pick is taken back', async () => {
    const ready = vi.spyOn(SubagentBroker.prototype, 'resultsReady')
    const { id, move, send, sessions, log, orchestrator, on } = await chatWithATurn()
    await send(id, 'Now the tests')
    sessions[0]!.helper(true)
    await move(id, 'work')
    sessions[0]!.finish('A helper reads the docs')
    await settle()
    await send(id, 'And commit')
    expect(log).not.toContain('default: And commit')
    ready.mockClear()

    await expect(move(id, 'default')).resolves.toBe(false)

    await vi.waitFor(() => expect(log).toContain('default: And commit'), PATIENT)
    expect(orchestrator.queue(id).items).toEqual([])
    expect(ready).toHaveBeenCalledWith(id)
    expect(on(id)).toBe('default')
    ready.mockRestore()
  })

  it('goes on where it is when the account it moves from is picked and the move fails', async () => {
    const { id, move, send, sessions, behaviour, on, store, log } = await chatWithATurn()
    await send(id, 'Now the tests')
    await send(id, 'Then the docs')
    await move(id, 'work')
    let go!: () => void
    behaviour.gate = new Promise((resolve) => (go = resolve))
    behaviour.broken['work'] = 'The agent could not start.'
    sessions[0]!.finish('Tests done')
    await settle()
    await move(id, 'default')
    go()
    await vi.waitFor(() => expect(log).toContain('default: Then the docs'), PATIENT)
    expect(on(id)).toBe('default')
    expect(store.threadSettings(id).nextAccountId).toBeUndefined()
  })

  it.each(['picked while it was idle', 'picked during its turn'])(
    'moves after a turn its agent began by itself meanwhile (%s)',
    async (how) => {
      const { id, move, send, sessions, behaviour, on, notices, store, log, provider } =
        await chatWithATurn()
      let go!: () => void
      const gate = new Promise<void>((resolve) => (go = resolve))
      let moved: Promise<boolean> | undefined
      if (how === 'picked while it was idle') {
        behaviour.gate = gate
        moved = move(id, 'work')
      } else {
        await send(id, 'Now the tests')
        await move(id, 'work')
        behaviour.gate = gate
        sessions[0]!.finish('Tests done')
      }
      await settle()
      const written = send(id, 'And commit')
      sessions[0]!.begins()
      await settle()
      go()

      if (moved) await expect(moved).resolves.toBe(true)
      await expect(written).resolves.toMatchObject({ queued: true })
      expect(on(id)).toBe('default')
      expect(store.threadSettings(id).nextAccountId).toBe('work')
      // The copy made for the first try never comes back as a chat of its own.
      expect(store.leftProviderSessions(provider)).toEqual(['session-2'])
      sessions[0]!.finish('The helper found it')

      await vi.waitFor(() => expect(log).toContain('work: And commit'), PATIENT)
      expect(sessions.at(-1)!.knows()).toContain('The helper found it')
      expect(notices(id)).toEqual(['moved to work'])
      expect(log.filter((line) => line.includes('And commit'))).toHaveLength(1)
      expect(sessions.filter(({ disposed }) => !disposed)).toHaveLength(1)
    },
  )

  it('takes along what an agent that had to be ended still saved', async () => {
    const { id, move, send, sessions, behaviour, on } = await chatWithATurn({ stopSettleMs: 40 })
    behaviour.slowStop = true
    behaviour.lastWords = 'Half of the tests'
    await send(id, 'Now the tests')
    await move(id, 'work', 'stop')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
    expect(sessions[1]!.knows()).toContain('Half of the tests')
  })

  it('does not take a session along that lacks what such an agent last said', async () => {
    const { id, move, send, sessions, behaviour, on } = await chatWithATurn({ stopSettleMs: 40 })
    behaviour.slowStop = true
    await send(id, 'Now the tests')
    const saved = path.join(sessions[0]!.home, 'sessions', `${sessions[0]!.id}.jsonl`)
    writeFileSync(
      saved,
      `${readFileSync(saved, 'utf8').trimEnd().split('\n').slice(0, -1).join('\n')}\n`,
    )
    await move(id, 'work', 'stop')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
    await send(id, 'Go on')
    // As text, from what the app itself keeps.
    expect(sessions.at(-1)!.knows()).toHaveLength(1)
    expect(sessions.at(-1)!.knows()[0]).toContain('Now the tests')
  })

  it('moves once a restore has ended', async () => {
    const made = computer()
    open.push(made.orchestrator)
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: made.folder, stdio: 'ignore' })
    git('init', '--initial-branch=main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    writeFileSync(path.join(made.folder, 'loader.ts'), 'export const loader = 1\n')
    git('add', '.')
    git('commit', '-m', 'initial')
    const chat = await made.orchestrator.startThread(made.provider, made.folder)
    await made.say(chat.id, 'Rename the loader', 'Renamed it')
    const [checkpoint] = made.orchestrator.checkpoints(chat.id)

    const restored = made.orchestrator.restoreCheckpoint(chat.id, checkpoint!.id)
    await expect(made.move(chat.id, 'work')).resolves.toBe(true)
    await restored

    await vi.waitFor(() => expect(made.on(chat.id)).toBe('work'), PATIENT)
  })

  it('moves once a message has failed to start a turn', async () => {
    const { id, move, orchestrator, behaviour, on } = await chatWithATurn()
    let go!: () => void
    behaviour.gate = new Promise((resolve) => (go = resolve))
    behaviour.refuses = 'The agent takes no prompt.'
    const sent = orchestrator.submitTurn(id, 'Now the tests', [], {}, crypto.randomUUID())
    void sent.catch(() => undefined)
    await settle()
    await expect(move(id, 'work')).resolves.toBe(true)
    go()
    await expect(sent).rejects.toThrow('takes no prompt')
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
  })

  it('sends a message on the account picked while it brought the agent back', async () => {
    const database = path.join(mkdtempSync(path.join(root, 'store-')), 'app.db')
    const before = await chatWithATurn({ store: new Store(database) })
    await closeAll()
    before.store.close()
    const after = computer({ store: new Store(database), homes: before.homes })
    open.push(after.orchestrator)
    after.store.recoverInterruptedThreads()
    let go!: () => void
    after.behaviour.resumeGate = new Promise((resolve) => (go = resolve))

    const sent = after.send(before.id, 'Go on')
    await settle()
    const moved = after.move(before.id, 'work')
    await settle()
    go()
    await sent
    await moved

    await vi.waitFor(() => expect(after.log).toContain('work: Go on'), PATIENT)
    expect(after.log.filter((line) => line.includes('Go on'))).toHaveLength(1)
    expect(after.sessions.filter(({ disposed }) => !disposed)).toHaveLength(1)
    await closeAll()
    after.store.close()
  })
})

describe('a chat whose agent is brought back while its next message is written', () => {
  /** The app was closed after one turn, and the chat is open again. */
  async function reopened(pick = false) {
    const database = path.join(mkdtempSync(path.join(root, 'store-')), 'app.db')
    const before = await chatWithATurn({ store: new Store(database) })
    if (pick) {
      await before.send(before.id, 'Now the tests')
      await before.move(before.id, 'work')
    }
    await closeAll()
    before.store.close()
    const after = computer({ store: new Store(database), homes: before.homes })
    open.push(after.orchestrator)
    after.store.recoverInterruptedThreads()
    const prepare = () => after.orchestrator.prepareThread(before.id, async () => undefined)
    return { ...after, id: before.id, prepare }
  }

  it.each(['is there', 'still starts'])(
    'ends that agent when the account is changed right after the first letter (it %s)',
    async (how) => {
      const { id, prepare, move, send, sessions, behaviour, log, on, store } = await reopened()
      let go!: () => void
      if (how === 'still starts') behaviour.resumeGate = new Promise((resolve) => (go = resolve))
      else go = () => undefined
      const prepared = prepare().catch(() => undefined)
      await settle()

      const moved = move(id, 'work')
      await settle()
      go()
      await prepared
      await expect(moved).resolves.toBe(false)

      expect(on(id)).toBe('work')
      await vi.waitFor(
        () => expect(sessions.filter(({ disposed }) => !disposed)).toHaveLength(1),
        PATIENT,
      )
      await send(id, 'Go on')
      expect(sessions.at(-1)!.knows()).toEqual(['Rename the loader', 'Renamed it', 'Go on'])
      expect(log.filter((line) => line.includes(': '))).toEqual(['work: Go on'])
      expect(log.filter((line) => line.startsWith('BESIDE'))).toEqual([])
      await closeAll()
      store.close()
    },
  )

  it('brings back the one of the account picked before the app was closed', async () => {
    const { id, prepare, send, log, on, store } = await reopened(true)
    await prepare()
    await vi.waitFor(() => expect(on(id)).toBe('work'), PATIENT)
    await send(id, 'Go on')
    expect(log).toEqual(['work opened', 'work: Go on'])
    await closeAll()
    store.close()
  })
})

describe('an account that does not take the chat', () => {
  it('leaves an idle chat exactly where it was, and says why', async () => {
    const { id, move, send, sessions, behaviour, on, notices, store } = await chatWithATurn()
    behaviour.broken['work'] = 'The agent could not start.'

    await expect(move(id, 'work')).rejects.toThrow('The agent could not start.')

    expect(on(id)).toBe('default')
    expect(sessions[0]!.disposed).toBe(false)
    expect(notices(id)).toEqual([])
    expect(store.threadSettings(id).nextAccountId).toBeUndefined()
    await send(id, 'Go on')
    expect(sessions[0]!.knows().at(-1)).toBe('Go on')
  })

  it('says it in the chat when the turn ended, and keeps what waited', async () => {
    const { id, move, send, sessions, behaviour, on, notices, orchestrator, log } =
      await chatWithATurn()
    await send(id, 'Now the tests')
    await send(id, 'Then the docs')
    await move(id, 'work')
    behaviour.broken['work'] = 'The agent could not start.'
    sessions[0]!.finish('Tests done')

    await vi.waitFor(
      () =>
        expect(notices(id)).toEqual(['The chat stays on its account. The agent could not start.']),
      PATIENT,
    )
    await settle()
    expect(on(id)).toBe('default')
    expect(orchestrator.queue(id)).toMatchObject({ held: true, items: [{ text: 'Then the docs' }] })
    expect(log).not.toContain('default: Then the docs')
    expect(log.filter((line) => line.includes('opened'))).toHaveLength(1)
  })

  it('says so to who asked for it at once when the move failed while the turn ended', async () => {
    const ready = vi.spyOn(SubagentBroker.prototype, 'resultsReady')
    const { id, move, send, behaviour, on, orchestrator, notices } = await chatWithATurn()
    await send(id, 'Now the tests')
    behaviour.broken['work'] = 'The agent could not start.'
    const interrupt = orchestrator.interrupt.bind(orchestrator)
    vi.spyOn(orchestrator, 'interrupt').mockImplementation(async (threadId) => {
      await interrupt(threadId)
      await vi.waitFor(() => expect(notices(id)).toHaveLength(1), PATIENT)
      ready.mockClear()
    })
    ready.mockClear()

    await expect(move(id, 'work', 'stop')).rejects.toThrow('The chat stays on its account.')

    expect(on(id)).toBe('default')
    ready.mockRestore()
  })

  it('still gives the chat the results of its sub-agents when a move failed', async () => {
    const ready = vi.spyOn(SubagentBroker.prototype, 'resultsReady')
    const { id, move, send, sessions, behaviour, notices } = await chatWithATurn()
    await send(id, 'Now the tests')
    await move(id, 'work')
    behaviour.broken['work'] = 'The agent could not start.'
    const started = Promise.withResolvers<void>()
    behaviour.gate = started.promise
    sessions[0]!.finish('Tests done')
    await settle()
    ready.mockClear()
    started.resolve()
    await vi.waitFor(() => expect(notices(id)).toHaveLength(1), PATIENT)
    expect(ready).toHaveBeenCalledWith(id)
    ready.mockRestore()
  })

  it('refuses a signed-out account before anything starts, also during a turn', async () => {
    const { id, move, send, sessions, homes, on, orchestrator, provider, store } =
      await chatWithATurn()
    signedOut.add(homes['work']!)
    await orchestrator.account(provider, undefined, 'work')

    await expect(move(id, 'work')).rejects.toThrow(/signed out\. Sign in to it in Settings/)
    await send(id, 'Now the tests')
    await expect(move(id, 'work')).rejects.toThrow(/signed out/)

    expect(sessions).toHaveLength(1)
    expect(on(id)).toBe('default')
    expect(store.threadSettings(id).nextAccountId).toBeUndefined()
  })

  it('refuses one that lacks the model of the chat, and names what to do', async () => {
    const { id, move, orchestrator, provider, on } = await chatWithATurn({
      models: { default: ['opus'], work: ['sonnet'] },
    })
    await orchestrator.listModels(provider)
    await orchestrator.listModels(provider, undefined, 'work')
    await expect(move(id, 'work')).rejects.toThrow(/does not offer the model/)
    expect(on(id)).toBe('default')
  })

  it('refuses one that was removed', async () => {
    const { id, move, on } = await chatWithATurn()
    await expect(move(id, 'gone')).rejects.toThrow()
    expect(on(id)).toBe('default')
  })
})

describe('more than one wish at a time', () => {
  it('lets a message sent while the chat moves wait, and sends it once, there', async () => {
    const { id, move, send, sessions, behaviour, log } = await chatWithATurn()
    let go!: () => void
    behaviour.gate = new Promise((resolve) => (go = resolve))
    const moving = move(id, 'work')
    await settle()
    const sent = send(id, 'Now the tests')
    await settle()
    expect(log).not.toContain('default: Now the tests')
    go()
    await moving
    await expect(sent).resolves.toMatchObject({ queued: false })
    expect(sessions[1]!.knows()).toEqual(['Rename the loader', 'Renamed it', 'Now the tests'])
  })

  it('does not send it on the old account when the move fails', async () => {
    const { id, move, send, behaviour, log } = await chatWithATurn()
    let go!: () => void
    behaviour.gate = new Promise((resolve) => (go = resolve))
    behaviour.broken['work'] = 'The agent could not start.'
    const moving = move(id, 'work')
    await settle()
    const sent = send(id, 'Now the tests')
    void moving.catch(() => undefined)
    void sent.catch(() => undefined)
    await settle()
    go()
    await expect(moving).rejects.toThrow('could not start')
    await expect(sent).rejects.toThrow('could not start')
    expect(log.filter((line) => line.includes('Now the tests'))).toEqual([])
  })

  it('takes a pick back when the account in use is picked again', async () => {
    const { id, move, send, sessions, on, store, log } = await chatWithATurn()
    await send(id, 'Now the tests')
    await move(id, 'work')
    await expect(move(id, 'default')).resolves.toBe(false)
    expect(store.threadSettings(id).nextAccountId).toBeUndefined()
    sessions[0]!.finish('Tests done')
    await settle()
    expect(on(id)).toBe('default')
    expect(log.filter((line) => line.includes('opened'))).toHaveLength(1)
  })

  it('goes to the newest pick, also one made while it moves', async () => {
    const { id, move, send, sessions, on, behaviour } = await chatWithATurn({
      accounts: ['work', 'third'],
    })
    await send(id, 'Now the tests')
    await move(id, 'third')
    await move(id, 'work')
    let go!: () => void
    behaviour.gate = new Promise((resolve) => (go = resolve))
    sessions[0]!.finish('Tests done')
    await settle()
    await expect(move(id, 'third')).resolves.toBe(true)
    go()
    await vi.waitFor(() => expect(on(id)).toBe('third'), PATIENT)
    await settle()
    expect(sessions.at(-1)!.knows()).toEqual([
      'Rename the loader',
      'Renamed it',
      'Now the tests',
      'Tests done',
    ])
    expect(sessions.filter((one) => !one.disposed)).toHaveLength(1)
  })

  it('never moves a chat by itself', async () => {
    const { id, say, on, log } = await chatWithATurn()
    await say(id, 'Now the tests', 'Done')
    await say(id, 'Then the docs', 'Done')
    expect(on(id)).toBe('default')
    expect(log.filter((line) => line.includes('opened'))).toHaveLength(1)
  })
})
