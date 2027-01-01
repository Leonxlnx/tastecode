import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { WebSocket, type ServerOptions, type WebSocketServer } from 'ws'
import type { DomainEvent, ProviderHistorySource } from '@harness/contracts'
import { startServer } from './server.js'

const state = vi.hoisted(() => ({
  servers: [] as WebSocketServer[],
  source: undefined as unknown,
}))
const nothing = vi.hoisted(() => () => ({ list: async () => [], read: async () => [] }))

// The real server, history service and store, without user data, key chain or agents.
vi.mock('./data-location.js', () => ({
  storeLocation: () => ':memory:',
  // No such folder: the chat needs none, and the user's own is not looked at.
  dataFolder: () => path.join(os.tmpdir(), 'history-rest-no-data'),
}))
vi.mock('./data-lease.js', () => ({ acquireDataLease: () => () => undefined }))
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
vi.mock('@harness/adapter-claude-code/history', () => ({
  createClaudeHistorySource: () => state.source,
}))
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
let folder: string | undefined

afterEach(async () => {
  vi.useRealTimers()
  await running?.close()
  running = undefined
  if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 5 })
})

const THREAD = 'external:claude-code:native'
/** Longer than the gap between two polls. */
const READ_MS = 3_500

/** What the reader gives of a session whose turn has no end yet. */
const transcript = (workspacePath: string, parts: number): DomainEvent[] => [
  {
    type: 'thread.started',
    thread: { id: 'native', provider: 'claude-code', workspacePath, createdAt: 1000 },
  },
  {
    type: 'turn.started',
    turn: { id: 'turn', threadId: 'native', status: 'running', createdAt: 1000 },
  },
  ...Array.from({ length: parts }, (_, part): DomainEvent => ({
    type: 'item.completed',
    item: {
      id: `part-${part + 1}`,
      turnId: 'turn',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      text: `Part ${part + 1}`,
      createdAt: 1001 + part,
    },
  })),
  { type: 'turn.completed', turnId: 'turn', status: 'interrupted', completedAt: 5000 },
]

it('reads a long chat that keeps growing elsewhere a fifth of the time, however it is told', async () => {
  const workspacePath = (folder = await mkdtemp(path.join(os.tmpdir(), 'history-rest-')))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  let written = 0
  let reads = 0
  /** What the last finished read found. */
  let found = 0
  let endRead = () => {}
  const source: ProviderHistorySource = {
    // The session is another revision at every listing, and has grown at every poll.
    list: async () => [
      {
        id: 'native',
        workspacePath,
        title: 'From the terminal',
        createdAt: 1000,
        updatedAt: 1000 + written,
        revision: String(written),
      },
    ],
    live: async () => [{ id: 'native', fingerprint: String((written += 1)) }],
    read: async () => {
      reads += 1
      const parts = written
      await new Promise<void>((resolve) => {
        endRead = resolve
        setTimeout(resolve, READ_MS)
      })
      found = parts
      return transcript(workspacePath, parts)
    },
    // The server closes once a read under way is over.
    dispose: () => endRead(),
  }
  state.source = source
  running = startServer({ port: 0 })
  const listener = state.servers.at(-1)!
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('Missing listener address')

  // A window that shows the chat: it reads the chat whenever it is told to.
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`)
  let shown = 0
  let answers = 0
  const ask = (method: string, params: unknown) =>
    client.send(JSON.stringify({ id: method, method, params }))
  const show = () => ask('thread.history', { threadId: THREAD, page: { turnLimit: 10 } })
  client.on('message', (raw) => {
    const message = JSON.parse(String(raw)) as {
      id?: string
      channel?: string
      data?: { threadIds: string[] }
      result?: { events: Array<{ event: DomainEvent }> }
    }
    if (message.channel === 'providerHistory.changed' && message.data?.threadIds.includes(THREAD))
      show()
    if (message.id !== 'thread.history' || !message.result) return
    answers += 1
    shown = message.result.events.filter(({ event }) => event.type === 'item.completed').length
  })
  await once(client, 'message')
  /** Lets the time pass, and everything sent meanwhile arrive on both sides. */
  const pass = async (ms: number) => {
    for (let passed = 0; passed < ms; passed += 250) {
      await vi.advanceTimersByTimeAsync(250)
      for (let trip = 0; trip < 2; trip += 1) {
        const pong = once(client, 'pong')
        client.ping()
        await pong
      }
    }
  }
  try {
    ask('projects.add', { path: workspacePath })
    await pass(15_000)
    show()
    await pass(15_000)
    expect(shown).toBeGreaterThan(0)

    const before = { reads, answers, shown }
    const minutes = 4
    await pass(minutes * 60_000)
    const share = ((reads - before.reads) * READ_MS) / (minutes * 60_000)
    expect(share).toBeLessThan(0.21)
    // It still moves on, and shows what each read found once that is over.
    expect(reads - before.reads).toBeGreaterThan(minutes * 2)
    expect(answers).toBeGreaterThan(before.answers)
    expect(shown).toBeGreaterThan(before.shown)
    expect(shown).toBe(found)
  } finally {
    client.terminate()
  }
}, 60_000)

it('shows a chat with the first part of its session, and closes before the last', async () => {
  const workspacePath = (folder = await mkdtemp(path.join(os.tmpdir(), 'history-rest-')))
  let asked = false
  state.source = {
    list: async () => [
      {
        id: 'native',
        workspacePath,
        title: 'From the terminal',
        createdAt: 1000,
        updatedAt: 9000,
        revision: 'long',
      },
    ],
    read: () => Promise.reject(new Error('Too long to be read at once')),
    readOn: async (_, options) => {
      if (!options?.since) return { events: transcript(workspacePath, 2), mark: 'one', until: 6000 }
      asked = true
      // The rest takes minutes, and nothing ends it.
      return new Promise(() => undefined)
    },
  } satisfies ProviderHistorySource
  running = startServer({ port: 0 })
  const listener = state.servers.at(-1)!
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('Missing listener address')
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`)
  const answer = (method: string, params: unknown) =>
    new Promise<{ events?: Array<{ event: DomainEvent }> } | undefined>((resolve) => {
      const id = `${method} ${JSON.stringify(params)}`
      client.on('message', (raw) => {
        const message = JSON.parse(String(raw)) as { id?: string; result?: object }
        if (message.id === id) resolve(message.result)
      })
      client.send(JSON.stringify({ id, method, params }))
    })
  await once(client, 'message')
  try {
    await answer('projects.add', { path: workspacePath })
    // The first scan finds the chat a moment after the window has its projects.
    await vi.waitFor(
      async () => {
        const page = await answer('thread.history', { threadId: THREAD, page: { turnLimit: 10 } })
        const said = page?.events?.flatMap(({ event }) =>
          event.type === 'item.completed' ? [event.item.text] : [],
        )
        expect(said).toEqual(['Part 1', 'Part 2'])
      },
      { timeout: 20_000, interval: 250 },
    )
    expect(asked).toBe(true)
    // The desktop ends a server by force that needs more than three seconds.
    const closing = performance.now()
    await running.close()
    running = undefined
    expect(performance.now() - closing).toBeLessThan(2_500)
  } finally {
    client.terminate()
  }
}, 30_000)
