import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebSocket, type ServerOptions, type WebSocketServer } from 'ws'
import type { DomainEvent } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import type { ProviderControlsOptions } from './provider-controls.js'
import { startServer } from './server.js'

/** An agent that works on what it is sent until it is told to stop. */
class Agent implements AgentSession {
  readonly capabilities = {
    steer: false,
    fork: false,
    interrupt: true,
    reasoningItems: false,
    approvals: false,
    images: false,
  }
  sent: string[] = []
  interrupts = 0
  ended = false
  /** Set to let a stopped turn go on until the test ends it. */
  slowToStop = false
  #turns = 0
  #tell: (event: DomainEvent) => void = () => {}

  constructor(readonly threadId: string) {}

  async sendTurn(_threadId: string, text: string): Promise<string> {
    this.sent.push(text)
    const id = `${text} turn`
    this.#turns += 1
    this.#tell({
      type: 'turn.started',
      turn: { id, threadId: this.threadId, status: 'running', createdAt: Date.now() },
    })
    return id
  }
  async interrupt(): Promise<void> {
    this.interrupts += 1
    if (!this.slowToStop) this.finish('interrupted')
  }
  finish(status: 'completed' | 'interrupted'): void {
    if (this.#turns === 0) return
    this.#turns = 0
    const turnId = `${this.sent.at(-1)} turn`
    this.#tell({ type: 'turn.completed', turnId, status, completedAt: Date.now() })
  }
  respondToApproval(): void {}
  dispose(): void {
    this.ended = true
  }
  on(event: 'event' | 'log', listener: (value: never) => void): void {
    if (event === 'event') this.#tell = listener as (event: DomainEvent) => void
  }
}

const state = vi.hoisted(() => ({
  servers: [] as WebSocketServer[],
  runtime: undefined as unknown,
  database: '',
  folder: '',
}))

// The real server, orchestrator and store, without user data, key chain or agents.
vi.mock('./data-location.js', () => ({
  storeLocation: () => state.database,
  dataFolder: () => path.join(state.folder, 'data'),
}))
vi.mock('./data-lease.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./data-lease.js')>()),
  acquireDataLease: () => () => undefined,
}))
vi.mock('./credentials.js', () => ({
  readCredential: () => {
    throw new Error('missing')
  },
  writeCredential: () => undefined,
  hasCredential: () => false,
  eraseCredential: () => undefined,
  removeCredential: () => undefined,
}))
vi.mock('@harness/proc/desktop-path', () => ({ applyDesktopPath: () => undefined }))
vi.mock('./providers.js', () => ({
  prewarmProviders: () => undefined,
  launchCommandFor: async () => undefined,
  keepScanIn: () => undefined,
}))
vi.mock('./usage-history.js', () => ({
  UsageHistoryService: class {
    async startBackgroundRefresh() {}
    dispose() {}
  },
}))
vi.mock('./adapters.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./adapters.js')>()),
  providerRuntime: () => state.runtime,
}))
vi.mock('./provider-controls.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./provider-controls.js')>()
  const services: ProviderControlsOptions['services'] = {
    grok: {
      projectInventory: {
        mcpCapabilities: { list: true, configure: false, oauth: false },
        discover: async () => ({ commands: [], servers: [] }),
      } as never,
      account: async () => ({ signedIn: false }),
      usageLimitSource: async () => ({ status: 'unavailable' }),
    },
  }
  return {
    ...actual,
    ProviderControls: class extends actual.ProviderControls {
      constructor(options: ProviderControlsOptions) {
        super({ ...options, services })
      }
    },
  }
})
const nothing = vi.hoisted(() => () => ({ list: async () => [], read: async () => [] }))
vi.mock('@harness/adapter-claude-code/history', () => ({ createClaudeHistorySource: nothing }))
vi.mock('@harness/adapter-codex/history', () => ({ createCodexHistorySource: nothing }))
vi.mock('@harness/adapter-grok/history', () => ({ createGrokHistorySource: nothing }))
vi.mock('@harness/adapter-opencode/history', () => ({ createOpenCodeHistorySource: nothing }))
vi.mock('@harness/adapter-cursor/history', () => ({ createCursorHistorySource: nothing }))
vi.mock('@harness/adapter-pi/history', () => ({ createPiHistorySource: nothing }))
vi.mock('@harness/adapter-antigravity/history', () => ({
  createAntigravityHistorySource: nothing,
}))
vi.mock('ws', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ws')>()
  return {
    ...actual,
    WebSocketServer: class extends actual.WebSocketServer {
      constructor(options: ServerOptions) {
        super(options)
        state.servers.push(this)
      }
    },
  }
})

let running: ReturnType<typeof startServer> | undefined
let agents: Agent[] = []
/** What each start and each resume was asked for; `hold` keeps the next ones from answering. */
let begun: StartOptions[] = []
let hold: Promise<void> | undefined

beforeEach(() => {
  agents = []
  begun = []
  hold = undefined
  state.folder = mkdtempSync(path.join(os.tmpdir(), 'server-stop-'))
  state.database = path.join(state.folder, 'chats.db')
  const begin = async (id: string, workspacePath: string, options: StartOptions) => {
    begun.push(options)
    // As every adapter: a start that is called off ends its process and fails.
    const calledOff = new Promise<never>((_resolve, reject) =>
      options.cancel?.addEventListener('abort', () => reject(new Error('called off'))),
    )
    if (hold) await Promise.race([hold, calledOff])
    const agent = new Agent(id)
    agents.push(agent)
    const thread = { id, provider: 'grok' as const, workspacePath, createdAt: Date.now() }
    return { thread, session: agent }
  }
  state.runtime = {
    start: (workspacePath, options) => begin(`chat-${begun.length + 1}`, workspacePath, options),
    resume: begin,
    listModels: async () => [],
  } satisfies ProviderRuntime
})

afterEach(async () => {
  await running?.close()
  running = undefined
  rmSync(state.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** What the answers read here hold: a new chat's id, whether a chat runs, what waits in it. */
type Result = { threadId: string; running: boolean; items: unknown[] }
type Message = { id?: string; result?: Result; error?: { message: string } }
/** The line under a WebSocket, which `ws` keeps to itself. */
type OnSocket = { _socket: Socket }

async function serve() {
  running = startServer({ port: 0 })
  const listener = state.servers.at(-1)!
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('Missing listener address')
  return address.port
}

/** A window's line to the server. `atOnce` puts several requests into one write. */
async function connect(port: number) {
  const client = new WebSocket(`ws://127.0.0.1:${port}`)
  const answers = new Map<string, Message>()
  client.on('message', (raw) => {
    const message = JSON.parse(String(raw)) as Message
    if (message.id) answers.set(message.id, message)
  })
  await once(client, 'open')
  const socket = (client as unknown as OnSocket)._socket
  let next = 0
  const atOnce = (...requests: Array<[string, object, string?]>) => {
    socket.cork()
    const ids = requests.map(([method, params, again]) => {
      const id = `${method} ${++next}`
      client.send(JSON.stringify({ id, method, params, ...(again ? { once: again } : {}) }))
      return id
    })
    socket.uncork()
    return ids
  }
  const answered = (id: string) =>
    vi.waitFor(
      () => {
        const answer = answers.get(id)
        if (!answer) throw new Error(`${id} was not answered`)
        return answer
      },
      { timeout: 10_000 },
    )
  const ask = async (method: string, params: object) => {
    const { result, error } = await answered(atOnce([method, params])[0]!)
    if (!result) throw new Error(error?.message)
    return result
  }
  const isRunning = async (threadId: string) => (await ask('thread.history', { threadId })).running
  return { client, answers, atOnce, answered, ask, isRunning }
}
type Line = Awaited<ReturnType<typeof connect>>
/** For what comes in its own time, on a busy computer too. */
const PATIENT = { timeout: 10_000, interval: 10 }

const newChat = async (line: Line) =>
  (await line.ask('thread.start', { provider: 'grok', workspacePath: state.folder })).threadId
const prompt = (threadId: string, text: string): [string, object, string] => [
  'thread.sendTurn',
  { threadId, text, clientSubmissionId: `id of ${text}` },
  `sent ${text}`,
]
const stop = (threadId: string, again = 'stop'): [string, object, string] => [
  'thread.interrupt',
  { threadId },
  again,
]
/** A chat whose first turn has ended. */
const usedChat = async (line: Line) => {
  const threadId = await newChat(line)
  await line.ask('thread.sendTurn', { threadId, text: 'first', clientSubmissionId: 'first' })
  agents[0]!.finish('completed')
  await vi.waitFor(async () => expect(await line.isRunning(threadId)).toBe(false), PATIENT)
  return threadId
}
/** Long enough for a prompt that nothing stopped to have reached its agent. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300))

/** Nothing runs in the chat, and an agent that was handed the message was told to stop it. */
async function expectStopped(line: Line, threadId: string, text: string) {
  await settle()
  expect(await line.isRunning(threadId)).toBe(false)
  for (const agent of agents)
    if (agent.sent.includes(text)) expect(agent.interrupts).toBeGreaterThan(0)
}

it.each([
  ['a new chat', newChat],
  ['a chat whose agent is there', usedChat],
])('ends the turn of a message that came in one piece with its Stop, in %s', async (_, chat) => {
  const line = await connect(await serve())
  const threadId = await chat(line)
  const [, stopped] = line.atOnce(prompt(threadId, 'go'), stop(threadId))
  await line.answered(stopped!)
  await expectStopped(line, threadId, 'go')
  line.client.terminate()
})

it('calls the agent off for a message that came in one piece with its Stop after a restart', async () => {
  let line = await connect(await serve())
  const threadId = await usedChat(line)
  line.client.terminate()
  await running!.close()
  line = await connect(await serve())
  begun = []
  hold = new Promise(() => {})
  const [sent, stopped] = line.atOnce(prompt(threadId, 'go'), stop(threadId))
  await expect(line.answered(stopped!)).resolves.toHaveProperty('result')
  // Its words go back to the box.
  await expect(line.answered(sent!)).resolves.toMatchObject({
    error: { message: 'turn cancelled while resuming' },
  })
  hold = undefined
  await expectStopped(line, threadId, 'go')
  expect(begun.every(({ cancel }) => cancel?.aborted)).toBe(true)
  line.client.terminate()
})

it('ends the turn when both are sent again on a new line', async () => {
  const port = await serve()
  let line = await connect(port)
  const threadId = await usedChat(line)
  const both = [prompt(threadId, 'go'), stop(threadId)] as const
  // The first line went with the message only.
  line.atOnce(both[0])
  await vi.waitFor(() => expect(agents[0]!.sent).toContain('go'), PATIENT)
  line.client.terminate()
  line = await connect(port)
  const [sent, stopped] = line.atOnce(...both)
  await line.answered(stopped!)
  await expect(line.answered(sent!)).resolves.toHaveProperty('result')
  expect(agents[0]!.sent).toEqual(['first', 'go'])
  await expectStopped(line, threadId, 'go')
  line.client.terminate()
})

it('calls the agent off when both are sent again to a server that found the message waiting', async () => {
  let line = await connect(await serve())
  const threadId = await usedChat(line)
  line.client.terminate()
  await running!.close()
  // The next server went while the agent came back for the message.
  hold = new Promise(() => {})
  line = await connect(await serve())
  begun = []
  line.atOnce(prompt(threadId, 'go'))
  await vi.waitFor(() => expect(begun).toHaveLength(1), PATIENT)
  line.client.terminate()
  await running!.close()
  line = await connect(await serve())
  begun = []
  const [sent, stopped] = line.atOnce(prompt(threadId, 'go'), stop(threadId))
  await expect(line.answered(stopped!)).resolves.toHaveProperty('result')
  await expect(line.answered(sent!)).resolves.toHaveProperty('error')
  hold = undefined
  await expectStopped(line, threadId, 'go')
  expect(begun.every(({ cancel }) => cancel?.aborted)).toBe(true)
  // Its words are in the box again, so they do not wait here as well.
  await expect(line.ask('thread.queue', { threadId })).resolves.toMatchObject({ items: [] })
  line.client.terminate()
})

it('takes back a message that came in one piece with a second Stop while the first settles', async () => {
  const line = await connect(await serve())
  const threadId = await newChat(line)
  await line.ask('thread.sendTurn', { threadId, text: 'long', clientSubmissionId: 'long' })
  agents[0]!.slowToStop = true
  line.atOnce(stop(threadId, 'first stop'))
  await vi.waitFor(() => expect(agents[0]!.interrupts).toBe(1), PATIENT)
  // Stopped for everybody who asks, however long its agent takes.
  expect(await line.isRunning(threadId)).toBe(false)
  const [sent, stopped] = line.atOnce(prompt(threadId, 'go'), stop(threadId, 'second stop'))
  await settle()
  agents[0]!.finish('interrupted')
  await line.answered(stopped!)
  await expect(line.answered(sent!)).resolves.toHaveProperty('error')
  await expectStopped(line, threadId, 'go')
  expect(agents[0]!.sent).toEqual(['long'])
  line.client.terminate()
})

it('calls the start of a new chat off, by the name its window gave it', async () => {
  const line = await connect(await serve())
  hold = new Promise(() => {})
  const params = { provider: 'grok', workspacePath: state.folder }
  line.client.send(JSON.stringify({ id: 'new chat/7', method: 'thread.start', params, once: 'a' }))
  await vi.waitFor(() => expect(begun).toHaveLength(1), PATIENT)
  line.atOnce(stop('new chat'))
  await expect(line.answered('new chat/7')).resolves.toHaveProperty('error')
  expect(begun[0]!.cancel?.aborted).toBe(true)
  expect(agents).toEqual([])
  // Sent again, it starts anew, and a late Stop for the name finds nothing to end.
  hold = undefined
  line.client.send(JSON.stringify({ id: 'new chat/8', method: 'thread.start', params, once: 'b' }))
  await expect(line.answered('new chat/8')).resolves.toHaveProperty('result.threadId')
  await line.answered(line.atOnce(stop('new chat', 'late'))[0]!)
  expect(agents[0]!.ended).toBe(false)
  line.client.terminate()
})

it('keeps a held message back whose Send now came in one piece with a Stop', async () => {
  const line = await connect(await serve())
  const threadId = await newChat(line)
  await line.ask('thread.sendTurn', { threadId, text: 'long', clientSubmissionId: 'long' })
  await line.ask('thread.sendTurn', { threadId, text: 'next', clientSubmissionId: 'next' })
  await line.answered(line.atOnce(stop(threadId, 'first stop'))[0]!)
  await settle()
  const sendNow: [string, object, string] = [
    'thread.steerQueuedTurn',
    { threadId, queuedTurnId: 'next' },
    'send now',
  ]
  // The agent is there: it may have been handed the message, and was stopped then.
  agents[0]!.interrupts = 0
  await line.answered(line.atOnce(sendNow, stop(threadId, 'second stop'))[1]!)
  await expectStopped(line, threadId, 'next')
  line.client.terminate()
})

it('does the same for a chat whose agent has to come back first', async () => {
  let line = await connect(await serve())
  const threadId = await newChat(line)
  await line.ask('thread.sendTurn', { threadId, text: 'long', clientSubmissionId: 'long' })
  await line.ask('thread.sendTurn', { threadId, text: 'next', clientSubmissionId: 'next' })
  line.client.terminate()
  await running!.close()
  line = await connect(await serve())
  begun = []
  hold = new Promise(() => {})
  const { items } = await line.ask('thread.queue', { threadId })
  const [sent, stopped] = line.atOnce(
    ['thread.steerQueuedTurn', { threadId, queuedTurnId: (items[0] as { id: string }).id }],
    stop(threadId),
  )
  await expect(line.answered(stopped!)).resolves.toHaveProperty('result')
  await expect(line.answered(sent!)).resolves.toHaveProperty('error')
  expect(begun.every(({ cancel }) => cancel?.aborted)).toBe(true)
  // It waits on, for the next word of the person.
  await expect(line.ask('thread.queue', { threadId })).resolves.toMatchObject({
    items: [{ text: 'next' }],
  })
  line.client.terminate()
})
