import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRuntime } from './adapters.js'

const adapters = vi.hoisted(() => ({
  providerRuntime: vi.fn(),
  verifyCustomHarness: vi.fn(),
}))

vi.mock('./adapters.js', () => adapters)

const { providerRuntime } = await import('./runtime-loader.js')

function fakeRuntime(): ProviderRuntime {
  return {
    async start() {
      throw new Error('not used')
    },
    async resume() {
      throw new Error('not used')
    },
    async listModels() {
      return []
    },
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('provider runtime loading', () => {
  it('does not construct an adapter runtime until the first provider operation', async () => {
    const loaded = fakeRuntime()
    const listModels = vi.spyOn(loaded, 'listModels')
    adapters.providerRuntime.mockReturnValue(loaded)

    const runtime = providerRuntime('codex', () => {})

    expect(adapters.providerRuntime).not.toHaveBeenCalled()
    await runtime.listModels()
    await runtime.listModels()

    expect(adapters.providerRuntime).toHaveBeenCalledTimes(1)
    expect(listModels).toHaveBeenCalledTimes(2)
  })

  it('tells the loaded runtime when a model read refreshes a kept list', async () => {
    const loaded = fakeRuntime()
    const listModels = vi.spyOn(loaded, 'listModels')
    adapters.providerRuntime.mockReturnValue(loaded)

    await providerRuntime('claude-code', () => {}).listModels(undefined, { refresh: true })

    expect(listModels).toHaveBeenCalledExactlyOnceWith(undefined, { refresh: true }, undefined)
  })

  it('tells the loaded runtime how the read starts the engine', async () => {
    const loaded = fakeRuntime()
    const listModels = vi.spyOn(loaded, 'listModels')
    adapters.providerRuntime.mockReturnValue(loaded)

    await providerRuntime('claude-code', () => {}).listModels(
      undefined,
      { refresh: false },
      { runtime: 'cli' },
    )

    expect(listModels).toHaveBeenCalledExactlyOnceWith(
      undefined,
      { refresh: false },
      { runtime: 'cli' },
    )
  })

  it('preserves which providers support restart resume', () => {
    adapters.providerRuntime.mockReturnValue(fakeRuntime())

    for (const provider of [
      'codex',
      'claude-code',
      'grok',
      'cursor',
      'opencode',
      'antigravity',
      'acp',
    ] as const) {
      expect(providerRuntime(provider, () => {}).resume).toEqual(expect.any(Function))
    }
    for (const provider of ['pi'] as const) {
      expect(providerRuntime(provider, () => {}).resume).toBeUndefined()
    }
  })

  it('offers to carry a saved session on only for providers that can', () => {
    adapters.providerRuntime.mockReturnValue(fakeRuntime())

    for (const provider of ['codex', 'claude-code'] as const) {
      expect(providerRuntime(provider, () => {}).fork).toEqual(expect.any(Function))
    }
    for (const provider of ['grok', 'cursor', 'opencode', 'acp', 'pi', 'antigravity'] as const) {
      expect(providerRuntime(provider, () => {}).fork).toBeUndefined()
    }
  })

  it('passes the usage copy report on when it carries a saved session on', async () => {
    const carried = { thread: {}, session: {} } as Awaited<
      ReturnType<NonNullable<ProviderRuntime['fork']>>
    >
    const fork = vi.fn<NonNullable<ProviderRuntime['fork']>>(async () => carried)
    adapters.providerRuntime.mockReturnValue({ ...fakeRuntime(), fork })
    const saved = { providerSessionId: 'saved', accountHome: 'home' }
    const onCopy = vi.fn()

    await expect(
      providerRuntime('claude-code', () => {}).fork!('workspace', saved, {}, onCopy),
    ).resolves.toBe(carried)

    expect(fork).toHaveBeenCalledExactlyOnceWith('workspace', saved, {}, onCopy)
  })

  it('says API connections were removed when an old API chat starts again', () => {
    expect(() => providerRuntime('api', () => {})).toThrow(
      'API key connections were removed from TasteCode',
    )
  })

  it('retries runtime construction after a temporary failure', async () => {
    const loaded = fakeRuntime()
    adapters.providerRuntime
      .mockImplementationOnce(() => {
        throw new Error('temporary failure')
      })
      .mockReturnValue(loaded)
    const runtime = providerRuntime('codex', () => {})

    await expect(runtime.listModels()).rejects.toThrow('temporary failure')
    await expect(runtime.listModels()).resolves.toEqual([])
    expect(adapters.providerRuntime).toHaveBeenCalledTimes(2)
  })
})
