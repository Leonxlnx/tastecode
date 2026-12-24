import type { JsonRpcValue } from '@harness/proc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { codexLoginStatus } from './auth.js'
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

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
})

async function adapterWithAccount(accountResponse: JsonRpcValue) {
  const rpc = new FakeCodexRpc((method) => {
    if (method === 'account/read') return accountResponse
    return {}
  })
  proc.rpc = rpc
  const adapter = new CodexAdapter()
  adapters.push(adapter)
  await adapter.start()
  return { adapter, rpc }
}

describe('Codex custom API provider auth (S087)', () => {
  it('treats account:null with requiresOpenaiAuth:false as usable without claiming a ChatGPT subscription', async () => {
    const { adapter, rpc } = await adapterWithAccount({
      account: null,
      requiresOpenaiAuth: false,
    })

    await expect(adapter.account()).resolves.toEqual({
      signedIn: true,
      plan: 'Own provider',
    })
    await expect(adapter.rateLimitSource()).resolves.toEqual({ status: 'unavailable' })
    expect(rpc.calls.map((c) => c.method)).not.toContain('account/rateLimits/read')
  })

  it('still reports signedOut when account:null and requiresOpenaiAuth is true or omitted', async () => {
    const explicit = await adapterWithAccount({ account: null, requiresOpenaiAuth: true })
    await expect(explicit.adapter.account()).resolves.toEqual({ signedIn: false })

    const omitted = await adapterWithAccount({ account: null })
    await expect(omitted.adapter.account()).resolves.toEqual({ signedIn: false })
  })

  it('does not let Not logged in from codex login status block custom providers', async () => {
    const run = vi.fn().mockResolvedValue({ code: 1, stdout: 'Not logged in\n', stderr: '' })
    await expect(codexLoginStatus(run)).resolves.toBe('unknown')
  })
})
