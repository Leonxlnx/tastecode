import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { McpServerConfig } from '@harness/contracts'
import type { JsonRpcValue } from '@harness/proc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'

const proc = vi.hoisted(() => ({ rpc: undefined as FakeCodexRpc | undefined }))

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      if (!proc.rpc) throw new Error('fake Codex RPC was not installed')
      return proc.rpc
    }
  },
}))

const adapters: CodexAdapter[] = []
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const enabledServer = (id: string): McpServerConfig => ({
  id,
  enabled: true,
  transport: { type: 'stdio', command: 'mcp-bin' },
})

function makeAdapter(
  mcpServers: McpServerConfig[],
  configRead: () => JsonRpcValue | Promise<JsonRpcValue>,
  accountHome?: string,
) {
  const rpc = new FakeCodexRpc((method) => {
    if (method === 'config/read') return configRead()
    if (method === 'thread/start' || method === 'thread/fork') {
      return { thread: { id: 'thread-new' }, model: 'gpt-6.3' }
    }
    if (method === 'thread/resume') {
      return { thread: { id: 'thread-1', createdAt: 1_700_000_000 }, model: 'gpt-6.3' }
    }
    return {}
  })
  proc.rpc = rpc
  const adapter = new CodexAdapter({ mcpServers, ...(accountHome ? { accountHome } : {}) })
  adapters.push(adapter)
  return { adapter, rpc }
}

describe('Codex disabled MCP server filtering (S088)', () => {
  it('omits disabled overrides for servers absent from the account config on start, resume, and fork', async () => {
    const { adapter, rpc } = makeAdapter(
      [enabledServer('docs'), { id: 'github', enabled: false }, { id: 'linear', enabled: false }],
      () => ({ config: { mcp_servers: { linear: { enabled: true } } } }),
    )
    await adapter.start()
    await adapter.startThread('/project')
    await adapter.resumeThread('thread-1', '/project')

    const startConfig = (
      rpc.calls.find((c) => c.method === 'thread/start')?.params as
        { config?: { mcp_servers?: Record<string, unknown> } } | undefined
    )?.config
    const resumeConfig = (
      rpc.calls.find((c) => c.method === 'thread/resume')?.params as
        { config?: { mcp_servers?: Record<string, unknown> } } | undefined
    )?.config

    // github is absent from this account's config.toml -> omitted; linear is present -> disabled.
    expect(startConfig?.mcp_servers).toEqual({
      docs: { command: 'mcp-bin', enabled: true },
      linear: { enabled: false },
    })
    expect(resumeConfig?.mcp_servers).toEqual({
      docs: { command: 'mcp-bin', enabled: true },
      linear: { enabled: false },
    })
    expect(rpc.calls.filter((c) => c.method === 'config/read').map((c) => c.params)).toEqual([
      { includeLayers: false, cwd: '/project' },
      { includeLayers: false, cwd: '/project' },
    ])
  })

  it('omits mcp_servers entirely when an account has an empty config.toml and only disabled overrides exist', async () => {
    const { adapter, rpc } = makeAdapter([{ id: 'github', enabled: false }], () => ({
      config: { mcp_servers: null },
    }))
    await adapter.start()
    await adapter.startThread('/project')

    const startParams = rpc.calls.find((c) => c.method === 'thread/start')?.params as Record<
      string,
      unknown
    >
    expect(startParams['config']).toBeUndefined()
  })

  it('filters disabled overrides on forkThread as well', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'codex-s088-fork-'))
    tempDirs.push(root)
    const fromHome = path.join(root, 'home-a')
    const toHome = path.join(root, 'home-b')
    const sessionsDir = path.join(fromHome, 'sessions', '2026', '12', '24')
    mkdirSync(sessionsDir, { recursive: true })
    mkdirSync(toHome, { recursive: true })
    writeFileSync(
      path.join(sessionsDir, 'rollout-2026-12-24T10-00-00-thread-src.jsonl'),
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'thread-src', cwd: '/project' } })}\n`,
    )

    const { adapter, rpc } = makeAdapter(
      [
        { id: 'github', enabled: false },
        { id: 'present', enabled: false },
      ],
      () => ({ config: { mcp_servers: { present: { enabled: true } } } }),
      toHome,
    )
    await adapter.start()
    await adapter.forkThread('/project', { threadId: 'thread-src', accountHome: fromHome })

    // Given up early on a busy computer, the overrides would go out unfiltered.
    expect(rpc.calls.find((c) => c.method === 'config/read')?.timeoutMs).toBe(60_000)

    const forkParams = rpc.calls.find((c) => c.method === 'thread/fork')?.params as {
      config?: { mcp_servers?: Record<string, unknown> }
    }
    expect(forkParams.config?.mcp_servers).toEqual({
      present: { enabled: false },
    })
  })

  it('skips config/read when no disabled overrides exist', async () => {
    const { adapter, rpc } = makeAdapter([enabledServer('docs')], () => ({
      config: { mcp_servers: {} },
    }))
    await adapter.start()
    await adapter.startThread('/project')

    expect(rpc.calls.map((c) => c.method)).toEqual(['initialize', 'thread/start'])
  })

  it('falls back to keeping disabled overrides if config/read fails on an older server', async () => {
    const { adapter, rpc } = makeAdapter([{ id: 'github', enabled: false }], () =>
      Promise.reject(new Error('method not found')),
    )
    const logs: string[] = []
    adapter.on('log', (line) => logs.push(line))
    await adapter.start()
    await adapter.startThread('/project')

    const startParams = rpc.calls.find((c) => c.method === 'thread/start')?.params as {
      config?: { mcp_servers?: Record<string, unknown> }
    }
    expect(startParams.config?.mcp_servers).toEqual({ github: { enabled: false } })
    expect(logs.some((line) => line.includes('method not found'))).toBe(true)
  })
})
