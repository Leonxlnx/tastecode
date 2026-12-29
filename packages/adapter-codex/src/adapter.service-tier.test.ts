import { describe, expect, it, vi } from 'vitest'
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

/** `kept`: the tier Codex saved with the thread. `configured`: `service_tier` in config.toml. */
function tierAdapter({ kept, configured }: { kept?: string; configured?: string } = {}) {
  let turns = 0
  const rpc = new FakeCodexRpc((method, params) => {
    const asked = (params as { serviceTier?: string } | undefined)?.serviceTier
    if (method === 'thread/start')
      return {
        thread: { id: 'thread-1' },
        model: 'gpt-6.2',
        serviceTier: asked ?? (configured === 'fast' ? 'priority' : (configured ?? null)),
      }
    if (method === 'thread/resume')
      return {
        thread: { id: 'thread-1', createdAt: 1_700_000_000 },
        model: 'gpt-6.2',
        serviceTier: kept ?? null,
      }
    if (method === 'config/read') return { config: { service_tier: configured ?? null } }
    if (method === 'turn/start') return { turn: { id: `turn-${++turns}` } }
    return {}
  })
  proc.rpc = rpc
  return {
    adapter: new CodexAdapter(),
    rpc,
    tiers: () =>
      rpc.calls
        .filter((call) => call.method === 'turn/start')
        .map((call) => {
          const params = call.params as Record<string, unknown>
          return 'serviceTier' in params ? params['serviceTier'] : 'left out'
        }),
  }
}

describe('Codex service tier', () => {
  it('clears the tier on the first turn after it is switched off', async () => {
    const { adapter, tiers } = tierAdapter()
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo', { approval: 'auto' })
      await adapter.sendTurn(thread.id, 'Fast', [], { serviceTier: 'priority' })
      await adapter.sendTurn(thread.id, 'Normal')
      await adapter.sendTurn(thread.id, 'Still normal')
      expect(tiers()).toEqual(['priority', null, 'left out'])
    } finally {
      await adapter.dispose()
    }
  })

  it('clears a tier the thread was started with', async () => {
    const { adapter, tiers } = tierAdapter()
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo', { serviceTier: 'priority' })
      await adapter.sendTurn(thread.id, 'Normal')
      expect(tiers()).toEqual([null])
    } finally {
      await adapter.dispose()
    }
  })

  it('clears the tier Codex saved with a resumed thread', async () => {
    const { adapter, tiers } = tierAdapter({ kept: 'priority' })
    try {
      await adapter.start()
      const thread = await adapter.resumeThread('thread-1', 'C:\\repo')
      await adapter.sendTurn(thread.id, 'Normal')
      expect(tiers()).toEqual([null])
    } finally {
      await adapter.dispose()
    }
  })

  it.each(['priority', 'fast'])(
    'leaves a tier alone that config.toml sets itself (%s)',
    async (configured) => {
      const { adapter, rpc, tiers } = tierAdapter({ kept: 'priority', configured })
      try {
        await adapter.start()
        const started = await adapter.startThread('C:\\repo')
        await adapter.sendTurn(started.id, 'Normal')
        const resumed = await adapter.resumeThread('thread-1', 'C:\\repo')
        await adapter.sendTurn(resumed.id, 'Normal')
        expect(tiers()).toEqual(['left out', 'left out'])
        // Given up early on a busy computer, the tier would be cleared.
        expect(rpc.calls.find(({ method }) => method === 'config/read')?.timeoutMs).toBe(60_000)
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('never reads the configuration for a chat that has no tier', async () => {
    const { adapter, rpc, tiers } = tierAdapter()
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo')
      await adapter.sendTurn(thread.id, 'Normal')
      expect(tiers()).toEqual(['left out'])
      expect(rpc.calls.some(({ method }) => method === 'config/read')).toBe(false)
    } finally {
      await adapter.dispose()
    }
  })
})
