import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Capabilities, DomainEvent, McpServerConfig, ProviderId } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { PROVIDER_CAPABILITIES } from './provider-capabilities.js'
import { Store } from './store.js'

const CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: true,
  images: false,
}

const CHROME: McpServerConfig = {
  id: 'chrome-devtools',
  displayName: 'Google Chrome',
  enabled: true,
  transport: { type: 'stdio', command: 'npx', args: ['-y', 'stand-in', '--autoConnect'] },
}
const WHICH_BROWSER = 'Which browser is for what.'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function harness(connected: McpServerConfig[] = []) {
  const store = new Store(':memory:')
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-own-browser-chat-'))
  const own = { servers: connected }
  const started: StartOptions[] = []
  const reloaded: McpServerConfig[][] = []
  let disposed = 0
  const listeners: Array<(event: DomainEvent) => void> = []
  const session = (provider: ProviderId): AgentSession => ({
    capabilities: CAPABILITIES,
    sendTurn: async () => 'turn-1',
    interrupt: async () => {},
    respondToApproval: () => {},
    respondToUserInput: () => {},
    dispose: () => {
      disposed += 1
    },
    on: (event: 'event' | 'log', listener: (value: never) => void) => {
      if (event === 'event') listeners.push(listener as (event: DomainEvent) => void)
    },
    // As a provider with a live reload has it; the others are resumed with the new servers.
    ...(PROVIDER_CAPABILITIES[provider].inheritedMcp
      ? {
          reloadMcpServers: async (_threadId: string, servers: McpServerConfig[]) => {
            reloaded.push(servers)
          },
        }
      : {}),
  })
  let count = 0
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath, options) {
      started.push(options)
      count += 1
      return {
        thread: { id: `thread-${count}`, provider, workspacePath, createdAt: Date.now() },
        session: session(provider),
      }
    },
    async resume(threadId, workspacePath, options) {
      started.push(options)
      return {
        thread: { id: threadId, provider, workspacePath, createdAt: Date.now() },
        session: session(provider),
      }
    },
    async listModels() {
      return []
    },
  })
  const mcpConfig = new McpConfigStore(path.join(directory, 'mcp.json'))
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    onLog: () => {},
    onLogin: () => {},
    mcpConfig,
    runtimeFor,
    ownBrowser: {
      servers: () => own.servers,
      instructions: () => (own.servers.length > 0 ? WHICH_BROWSER : undefined),
    },
  })
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }),
    () => orchestrator.disposeAll(),
  )
  return {
    orchestrator,
    own,
    started,
    reloaded,
    directory,
    mcpConfig,
    disposed: () => disposed,
    emit: (event: DomainEvent) => listeners.forEach((listener) => listener(event)),
  }
}

const ids = (options: StartOptions | undefined) =>
  (options?.mcpServers ?? []).map((server) => server.id)

describe("the user's own browser in chats", { timeout: 30_000 }, () => {
  it('goes to every agent that takes MCP servers, with a word on which browser is for what', async () => {
    const h = harness([CHROME])
    const providers = (Object.keys(PROVIDER_CAPABILITIES) as ProviderId[]).filter(
      (provider) => PROVIDER_CAPABILITIES[provider].managedMcp,
    )
    expect(providers.length).toBeGreaterThan(3)
    for (const provider of providers) {
      await h.orchestrator.startThread(provider, h.directory, {
        approval: 'ask',
        ...(provider === 'acp' ? { agent: 'example' } : {}),
      })
      expect(h.started.at(-1)?.mcpServers, provider).toContainEqual(CHROME)
      expect(h.started.at(-1)?.instructions, provider).toContain(WHICH_BROWSER)
    }
  })

  it('is not there, and not spoken of, while nothing is connected', async () => {
    const h = harness()
    await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    expect(ids(h.started[0])).not.toContain('chrome-devtools')
    expect(h.started[0]!.instructions).not.toContain(WHICH_BROWSER)
  })

  it("leaves a name to the project's own server, also to one turned off there", async () => {
    const h = harness([CHROME])
    h.mcpConfig.add('codex', h.directory, { id: CHROME.id, enabled: false })
    await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    expect(h.started[0]!.mcpServers).toEqual([{ id: CHROME.id, enabled: false }])
  })

  it('reaches a running chat when it is connected, and leaves it when it is not', async () => {
    const h = harness()
    await h.orchestrator.startThread('codex', h.directory, { approval: 'ask' })
    h.own.servers = [CHROME]
    await h.orchestrator.ownBrowserChanged()
    expect(h.reloaded.at(-1)).toContainEqual(CHROME)
    h.own.servers = []
    await h.orchestrator.ownBrowserChanged()
    expect(h.reloaded).toHaveLength(2)
    expect(h.reloaded.at(-1)).toEqual([])
  })

  it('ends an idle agent that keeps the servers it started with, so it cannot go on using it', async () => {
    const h = harness([CHROME])
    const chat = await h.orchestrator.startThread('claude-code', h.directory, { approval: 'ask' })
    h.emit({
      type: 'turn.started',
      turn: { id: 'turn-1', threadId: chat.id, status: 'running', createdAt: Date.now() },
    })
    h.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(h.disposed()).toBe(0)
    h.own.servers = []
    await h.orchestrator.ownBrowserChanged()
    await vi.waitFor(() => expect(h.disposed()).toBe(1), 10_000)
  })
})
