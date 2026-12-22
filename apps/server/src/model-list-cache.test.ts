import type { Model, ProviderId } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import {
  ModelListCache,
  type ModelListCacheOptions,
  type ModelListRead,
} from './model-list-cache.js'

function model(id: string): Model {
  return { id, displayName: id, isDefault: false, reasoningEfforts: [], serviceTiers: [] }
}

type Pending = {
  provider: ProviderId
  agent: string | undefined
  resolve: (models: Model[]) => void
  reject: (error: Error) => void
  /** Says the answer is not from the CLI. */
  notLive: () => void
}

function setup(options: Partial<ModelListCacheOptions> = {}) {
  let now = 1_000_000
  const reads: Pending[] = []
  const list = vi.fn(
    (provider: ProviderId, agent: string | undefined, read: ModelListRead) =>
      new Promise<Model[]>((resolve, reject) =>
        reads.push({ provider, agent, resolve, reject, notLive: () => read.notLive?.() }),
      ),
  )
  const onChanged = vi.fn()
  const onLog = vi.fn()
  const cache = new ModelListCache({ list, onChanged, onLog, now: () => now, ...options })
  return {
    cache,
    list,
    reads,
    onChanged,
    onLog,
    advance: (ms: number) => {
      now += ms
    },
  }
}

/** The options of a read, whatever else they carry. */
const as = (refresh: boolean) => expect.objectContaining({ refresh })
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('model list cache', () => {
  it('shares one read between concurrent requests and answers later ones from it', async () => {
    const { cache, list, reads } = setup()
    const first = cache.list('codex')
    const second = cache.list('codex')
    await flush()
    expect(list).toHaveBeenCalledTimes(1)
    reads[0]!.resolve([model('gpt-6.1-sol')])
    await expect(Promise.all([first, second])).resolves.toEqual([
      [model('gpt-6.1-sol')],
      [model('gpt-6.1-sol')],
    ])

    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6.1-sol')])
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('keeps sources apart by provider and agent', async () => {
    const { cache, list, reads } = setup()
    void cache.list('codex')
    void cache.list('codex', 'work-codex')
    void cache.list('acp', 'kimi')
    await flush()
    expect(list.mock.calls).toEqual([
      ['codex', undefined, as(false)],
      ['codex', 'work-codex', as(false)],
      ['acp', 'kimi', as(false)],
    ])
    expect(reads).toHaveLength(3)
  })

  it('answers an older list at once and replaces it in the background', async () => {
    const { cache, list, reads, onChanged, advance } = setup()
    const first = cache.list('claude-code')
    await flush()
    reads[0]!.resolve([model('opus')])
    await first

    advance(10 * 60_000)
    await expect(cache.list('claude-code')).resolves.toEqual([model('opus')])
    await flush()
    expect(list).toHaveBeenCalledTimes(2)
    // The provider learns the list survives a failed read, so it need not guess.
    expect(list.mock.calls.map((call) => call[2]?.refresh)).toEqual([false, true])
    // A request during the refresh answers from the same list without another read.
    await expect(cache.list('claude-code')).resolves.toEqual([model('opus')])
    expect(list).toHaveBeenCalledTimes(2)

    reads[1]!.resolve([model('opus'), model('claude-fable-5-2')])
    await flush()
    expect(onChanged).toHaveBeenCalledExactlyOnceWith('claude-code', undefined)
    await expect(cache.list('claude-code')).resolves.toEqual([
      model('opus'),
      model('claude-fable-5-2'),
    ])
  })

  it('stays quiet when a refresh finds the same list', async () => {
    const { cache, reads, onChanged, advance } = setup()
    const first = cache.list('grok')
    await flush()
    reads[0]!.resolve([model('grok-4.7')])
    await first
    advance(11 * 60_000)
    await cache.list('grok')
    await flush()
    reads[1]!.resolve([model('grok-4.7')])
    await flush()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('never stores a failure and reads again when nothing usable is cached', async () => {
    const { cache, list, reads } = setup()
    const first = cache.list('cursor')
    await flush()
    reads[0]!.reject(new Error('CLI did not respond within the time limit'))
    await expect(first).rejects.toThrow('CLI did not respond within the time limit')

    const second = cache.list('cursor')
    await flush()
    expect(list).toHaveBeenCalledTimes(2)
    reads[1]!.resolve([model('composer-2.5')])
    await expect(second).resolves.toEqual([model('composer-2.5')])
  })

  it('keeps the last good list through a failed refresh for up to a day', async () => {
    const { cache, list, reads, onLog, advance } = setup()
    const first = cache.list('cursor')
    await flush()
    reads[0]!.resolve([model('composer-2.5')])
    await first

    advance(20 * 60_000)
    await expect(cache.list('cursor')).resolves.toEqual([model('composer-2.5')])
    await flush()
    reads[1]!.reject(new Error('timed out'))
    await flush()
    expect(onLog).toHaveBeenCalledWith(
      'Kept the last cursor model list; refreshing it failed: timed out',
    )
    // The failure is spaced out instead of retried on every request.
    await expect(cache.list('cursor')).resolves.toEqual([model('composer-2.5')])
    expect(list).toHaveBeenCalledTimes(2)
    advance(60_000)
    await cache.list('cursor')
    await flush()
    expect(list).toHaveBeenCalledTimes(3)
    reads[2]!.reject(new Error('timed out'))
    await flush()

    // Past a day the old list no longer answers on its own.
    advance(24 * 60 * 60_000)
    const late = cache.list('cursor')
    await flush()
    reads[3]!.reject(new Error('timed out'))
    await expect(late).rejects.toThrow('timed out')
  })

  it('refreshes an invalidated list on the next request and ignores a read it overtook', async () => {
    const { cache, list, reads, onChanged } = setup()
    const first = cache.list('codex')
    await flush()
    reads[0]!.resolve([model('gpt-6-astra')])
    await first

    // A read for the old account is still running when the account changes.
    cache.invalidate('codex')
    void cache.list('codex')
    await flush()
    expect(list).toHaveBeenCalledTimes(2)
    cache.invalidate('codex')
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6-astra')])
    await flush()
    expect(list).toHaveBeenCalledTimes(3)

    reads[1]!.resolve([model('stale-account-model')])
    await flush()
    reads[2]!.resolve([model('gpt-6.1-sol')])
    await flush()
    expect(onChanged).toHaveBeenCalledExactlyOnceWith('codex', undefined)
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6.1-sol')])
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('tells of a list that comes after callers were given a failure', async () => {
    const { cache, reads, onChanged } = setup()
    const first = cache.list('cursor')
    await flush()
    reads[0]!.reject(new Error('Sign in to Cursor first'))
    await expect(first).rejects.toThrow('Sign in to Cursor first')

    cache.invalidate('cursor')
    void cache.list('cursor')
    await flush()
    reads[1]!.resolve([model('composer-2.5')])
    await flush()
    expect(onChanged).toHaveBeenCalledExactlyOnceWith('cursor', undefined)
  })

  it('reads a list that failed at first once more by itself', async () => {
    const { cache, list, reads, onChanged } = setup({ retryMs: 5 })
    const first = cache.list('claude-code')
    await flush()
    reads[0]!.reject(new Error('timed out'))
    await expect(first).rejects.toThrow('timed out')
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    reads[1]!.resolve([model('claude-opus-6')])
    await flush()
    expect(onChanged).toHaveBeenCalledExactlyOnceWith('claude-code', undefined)

    // Only once: a CLI that keeps failing is asked again when someone asks for its models.
    const other = cache.list('cursor')
    await flush()
    reads[2]!.reject(new Error('timed out'))
    await expect(other).rejects.toThrow('timed out')
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(4))
    reads[3]!.reject(new Error('timed out'))
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(list).toHaveBeenCalledTimes(4)
    cache.dispose()
  })

  it('takes built-in values as a stopgap: read again soon, never saved', async () => {
    const saved: string[] = []
    const { cache, list, reads, onChanged } = setup({
      retryMs: 5,
      snapshot: { read: () => undefined, write: (value) => saved.push(value) },
    })
    const first = cache.list('claude-code')
    await flush()
    reads[0]!.notLive()
    reads[0]!.resolve([model('claude-opus-5-5')])
    await expect(first).resolves.toEqual([model('claude-opus-5-5')])
    expect(saved).toEqual([])

    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(list).toHaveBeenLastCalledWith('claude-code', undefined, as(true))
    reads[1]!.resolve([model('claude-opus-6')])
    await flush()
    expect(onChanged).toHaveBeenCalledExactlyOnceWith('claude-code', undefined)
    expect(saved).toHaveLength(1)
    cache.dispose()
  })

  it('keeps its list, still out of date, when a refresh did not reach the CLI', async () => {
    const { cache, list, reads, onChanged, advance } = setup()
    const first = cache.list('claude-code')
    await flush()
    reads[0]!.resolve([model('claude-opus-5-5')])
    await first
    cache.invalidate('claude-code')
    void cache.list('claude-code')
    await flush()
    reads[1]!.notLive()
    reads[1]!.resolve([model('older-answer')])
    await flush()
    await expect(cache.list('claude-code')).resolves.toEqual([model('claude-opus-5-5')])
    expect(list).toHaveBeenCalledTimes(2)
    advance(60_000)
    await cache.list('claude-code')
    await flush()
    expect(list).toHaveBeenCalledTimes(3)
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('reads again by itself when a change overtakes the read under way', async () => {
    const { cache, list, reads, onChanged } = setup()
    const first = cache.list('cursor')
    await flush()
    cache.invalidate('cursor')
    await flush()
    expect(list).toHaveBeenCalledTimes(2)
    reads[0]!.resolve([model('of-the-old-account')])
    await expect(first).resolves.toEqual([model('of-the-old-account')])
    reads[1]!.resolve([model('of-the-new-account')])
    await flush()
    expect(onChanged).toHaveBeenCalledExactlyOnceWith('cursor', undefined)
  })

  it('notices a CLI updated outside the app while its list is still fresh', async () => {
    let installed = 'claude\u00002.1.330'
    const onBinaryChanged = vi.fn()
    const { cache, list, reads, onChanged } = setup({
      binary: async () => installed,
      onBinaryChanged,
    })
    const first = cache.list('claude-code')
    await flush()
    reads[0]!.resolve([model('claude-opus-5-5')])
    await first
    await flush()
    await cache.list('claude-code')
    await flush()
    expect(list).toHaveBeenCalledOnce()

    installed = 'claude\u00002.1.340'
    await expect(cache.list('claude-code')).resolves.toEqual([model('claude-opus-5-5')])
    await flush()
    expect(onBinaryChanged).toHaveBeenCalledExactlyOnceWith('claude-code')
    expect(list).toHaveBeenCalledTimes(2)
    reads[1]!.resolve([model('claude-opus-5-5'), model('claude-opus-6')])
    await flush()
    expect(onChanged).toHaveBeenCalledExactlyOnceWith('claude-code', undefined)
  })

  it('invalidates one agent or every source of a provider', async () => {
    const { cache, list, reads } = setup()
    const reads0 = [cache.list('codex'), cache.list('codex', 'work'), cache.list('grok')]
    await flush()
    for (const read of reads) read.resolve([model('row')])
    await Promise.all(reads0)

    cache.invalidate('codex', 'work')
    await Promise.all([cache.list('codex'), cache.list('codex', 'work'), cache.list('grok')])
    await flush()
    expect(list).toHaveBeenCalledTimes(4)
    expect(list).toHaveBeenLastCalledWith('codex', 'work', as(true))

    cache.invalidate('codex')
    await Promise.all([cache.list('codex'), cache.list('codex', 'work'), cache.list('grok')])
    await flush()
    // The read `work` had in flight predates this invalidation, so it reads again.
    expect(list.mock.calls).toHaveLength(6)
    expect(list.mock.calls.slice(4)).toEqual(
      expect.arrayContaining([
        ['codex', undefined, as(true)],
        ['codex', 'work', as(true)],
      ]),
    )
  })

  it('forgets a removed agent so its next request waits for a fresh read', async () => {
    const { cache, list, reads } = setup()
    const first = cache.list('opencode', 'work-opencode')
    await flush()
    reads[0]!.resolve([model('old-row')])
    await first

    cache.forgetAgent('work-opencode')
    const next = cache.list('opencode', 'work-opencode')
    await flush()
    expect(list).toHaveBeenCalledTimes(2)
    reads[1]!.resolve([model('new-row')])
    await expect(next).resolves.toEqual([model('new-row')])
  })
})

describe('model lists across launches', () => {
  function memory(initial?: string) {
    const saved = { value: initial }
    return {
      saved,
      store: {
        read: () => saved.value,
        write: (value: string) => {
          saved.value = value
        },
      },
    }
  }
  const snapshot = (lists: unknown[]) => JSON.stringify({ version: 1, lists })
  /** A clock late enough for lists saved days before it. */
  const LATER = 30 * 24 * 60 * 60_000

  it('answers from the last launch at once and reads the source again after launch work', async () => {
    const launchedAt = Date.now()
    const { saved, store } = memory(
      snapshot([
        { provider: 'codex', listedAt: launchedAt - 3_600_000, models: [model('gpt-6-astra')] },
      ]),
    )
    const { cache, list, reads, onChanged } = setup({
      snapshot: store,
      restoredRefreshDelayMs: 200,
      now: () => Date.now(),
    })

    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6-astra')])
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6-astra')])
    await flush()
    expect(list).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(list).toHaveBeenCalledOnce())
    expect(Date.now() - launchedAt).toBeGreaterThanOrEqual(190)
    // A failed read keeps the last launch's list, so the provider must not guess.
    expect(list).toHaveBeenCalledWith('codex', undefined, as(true))

    reads[0]!.resolve([model('gpt-6.1-sol'), model('gpt-6-astra')])
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledExactlyOnceWith('codex', undefined))
    const saved1 = JSON.parse(saved.value!) as { lists: { listedAt: number }[] }
    expect(saved1).toEqual({
      version: 1,
      lists: [
        {
          provider: 'codex',
          listedAt: expect.any(Number),
          models: [model('gpt-6.1-sol'), model('gpt-6-astra')],
        },
      ],
    })
    expect(saved1.lists[0]!.listedAt).toBeGreaterThanOrEqual(launchedAt + 190)
    // Read in this launch, it is fresh again.
    await cache.list('codex')
    expect(list).toHaveBeenCalledOnce()
  })
  it('refreshes a list from the last launch at once when launch work is over', async () => {
    const { store } = memory(
      snapshot([
        { provider: 'grok', listedAt: 1_000_000 - 11 * 60_000, models: [model('grok-4.7')] },
      ]),
    )
    const { cache, list } = setup({ snapshot: store, restoredRefreshDelayMs: 0 })
    await expect(cache.list('grok')).resolves.toEqual([model('grok-4.7')])
    await flush()
    expect(list).toHaveBeenCalledOnce()
  })

  it('does not read a list from the last launch again while it is fresh', async () => {
    const { store } = memory(
      snapshot([
        { provider: 'codex', listedAt: 1_000_000 - 2 * 60_000, models: [model('gpt-6.1-sol')] },
      ]),
    )
    const { cache, list, advance } = setup({ snapshot: store, restoredRefreshDelayMs: 0 })
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6.1-sol')])
    advance(7 * 60_000)
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6.1-sol')])
    await flush()
    // A restart minutes after a read does not start every listing process again.
    expect(list).not.toHaveBeenCalled()

    // Once its age passes the fresh window it refreshes like a list read in this launch.
    advance(60_000)
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6.1-sol')])
    await flush()
    expect(list).toHaveBeenCalledExactlyOnceWith('codex', undefined, as(true))
  })

  it('reads the older lists from the last launch one after another', async () => {
    vi.useFakeTimers()
    try {
      const listedAt = Date.now() - 3_600_000
      const providers: ProviderId[] = ['claude-code', 'codex', 'grok']
      const { store } = memory(
        snapshot(providers.map((provider) => ({ provider, listedAt, models: [model(provider)] }))),
      )
      const { cache, list, reads } = setup({
        snapshot: store,
        restoredRefreshDelayMs: 20_000,
        restoredRefreshStaggerMs: 5_000,
        now: () => Date.now(),
      })
      await Promise.all(providers.map((provider) => cache.list(provider)))
      const started = () => list.mock.calls.map((call) => call[0])

      await vi.advanceTimersByTimeAsync(19_999)
      expect(started()).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(started()).toEqual(['claude-code'])
      await vi.advanceTimersByTimeAsync(4_999)
      expect(started()).toEqual(['claude-code'])
      await vi.advanceTimersByTimeAsync(1)
      expect(started()).toEqual(['claude-code', 'codex'])
      await vi.advanceTimersByTimeAsync(5_000)
      expect(started()).toEqual(['claude-code', 'codex', 'grok'])
      for (const read of reads) read.resolve([model(read.provider)])
      await vi.advanceTimersByTimeAsync(0)
      expect(list).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not wait for launch work once the list is known to be out of date', async () => {
    const { store } = memory(
      snapshot([{ provider: 'claude-code', listedAt: 999_000, models: [model('opus')] }]),
    )
    const { cache, list } = setup({ snapshot: store, restoredRefreshDelayMs: 60_000 })
    await cache.list('claude-code')
    await flush()
    expect(list).not.toHaveBeenCalled()
    cache.invalidate('claude-code')
    await expect(cache.list('claude-code')).resolves.toEqual([model('opus')])
    await flush()
    expect(list).toHaveBeenCalledOnce()
  })

  it('leaves out lists older than a day, lists it cannot read and other formats', async () => {
    const day = 24 * 60 * 60_000
    const { store } = memory(
      snapshot([
        { provider: 'codex', listedAt: 1_000_000 - day, models: [model('old')] },
        { provider: 'nope', listedAt: 999_000, models: [model('unknown-provider')] },
        { provider: 'grok', listedAt: 999_000, models: [{ id: 1 }] },
        { provider: 'acp', agent: 'kimi', listedAt: 999_000, models: [model('kimi-k3')] },
      ]),
    )
    const { cache, list } = setup({ snapshot: store, restoredRefreshDelayMs: 60_000 })
    await expect(cache.list('acp', 'kimi')).resolves.toEqual([model('kimi-k3')])
    void cache.list('codex')
    void cache.list('grok')
    await flush()
    expect(list.mock.calls).toEqual([
      ['codex', undefined, as(false)],
      ['grok', undefined, as(false)],
    ])

    for (const raw of ['{', JSON.stringify({ version: 2, lists: [] }), undefined]) {
      const other = setup({ snapshot: memory(raw).store })
      void other.cache.list('codex')
      await flush()
      expect(other.list).toHaveBeenCalledOnce()
    }
  })

  it('saves a provider list with the binary that listed it, never a custom source', async () => {
    const { saved, store } = memory()
    const binary = vi.fn(async (provider: ProviderId) => `${provider}.exe\u00001.2.3`)
    const { cache, reads } = setup({ snapshot: store, binary })
    const reading = [cache.list('codex'), cache.list('codex', 'work')]
    await flush()
    reads[0]!.resolve([model('gpt-6-astra')])
    reads[1]!.resolve([model('work-row')])
    await Promise.all(reading)
    await vi.waitFor(() =>
      expect(JSON.parse(saved.value!).lists).toEqual([
        {
          provider: 'codex',
          listedAt: 1_000_000,
          models: [model('gpt-6-astra')],
          binary: 'codex.exe\u00001.2.3',
        },
        { provider: 'codex', agent: 'work', listedAt: 1_000_000, models: [model('work-row')] },
      ]),
    )
    expect(binary).toHaveBeenCalledExactlyOnceWith('codex')
  })

  it('answers a list older than a day at once while the same binary is installed', async () => {
    const day = 24 * 60 * 60_000
    const { store } = memory(
      snapshot([
        {
          provider: 'codex',
          listedAt: LATER - 3 * day,
          models: [model('gpt-6-astra')],
          binary: 'codex.exe\u00001.2.3',
        },
      ]),
    )
    const { cache, list, reads, onChanged } = setup({
      snapshot: store,
      now: () => LATER,
      binary: async () => 'codex.exe\u00001.2.3',
      restoredRefreshDelayMs: 0,
    })
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6-astra')])
    // It is still read again in the background, and a failed read keeps it.
    await vi.waitFor(() => expect(list).toHaveBeenCalledWith('codex', undefined, as(true)))
    reads[0]!.reject(new Error('codex app-server did not start'))
    await flush()
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6-astra')])
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('reads a list again at once when another binary listed it', async () => {
    const { store } = memory(
      snapshot([
        {
          provider: 'codex',
          listedAt: LATER - 60 * 60_000,
          models: [model('gpt-6-astra')],
          binary: 'codex.exe\u00001.2.3',
        },
        {
          provider: 'grok',
          listedAt: LATER - 3 * 24 * 60 * 60_000,
          models: [model('grok-4.5')],
          binary: 'grok.exe\u00000.9.0',
        },
      ]),
    )
    const { cache, list, reads, onChanged } = setup({
      snapshot: store,
      now: () => LATER,
      binary: async (provider) => `${provider}.exe\u00002.0.0`,
      // Launch work would otherwise hold the refresh for a minute.
      restoredRefreshDelayMs: 60_000,
    })
    // Younger than a day: it answers, and is read again without waiting for launch work.
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6-astra')])
    await vi.waitFor(() => expect(list).toHaveBeenCalledWith('codex', undefined, as(true)))
    reads[0]!.resolve([model('gpt-6.1-sol')])
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledExactlyOnceWith('codex', undefined))
    await expect(cache.list('codex')).resolves.toEqual([model('gpt-6.1-sol')])

    // Older than a day: it waits for the new binary's list.
    const grok = cache.list('grok')
    await vi.waitFor(() => expect(list).toHaveBeenCalledWith('grok', undefined, as(false)))
    reads[1]!.resolve([model('grok-5')])
    await expect(grok).resolves.toEqual([model('grok-5')])
  })

  it('drops a list older than a day whose binary cannot be named', async () => {
    const { store } = memory(
      snapshot([
        {
          provider: 'codex',
          listedAt: LATER - 3 * 24 * 60 * 60_000,
          models: [model('gpt-6-astra')],
          binary: 'codex.exe\u00001.2.3',
        },
      ]),
    )
    const { cache, list, reads } = setup({
      snapshot: store,
      now: () => LATER,
      binary: async () => undefined,
    })
    const listing = cache.list('codex')
    await vi.waitFor(() => expect(list).toHaveBeenCalledWith('codex', undefined, as(false)))
    reads[0]!.resolve([model('gpt-6.1-sol')])
    await expect(listing).resolves.toEqual([model('gpt-6.1-sol')])
  })

  it('keeps a very large list for this launch only and forgets a removed agent', async () => {
    const { saved, store } = memory()
    const { cache, reads } = setup({ snapshot: store })
    const huge = Array.from({ length: 2_001 }, (_, index) => model(`row-${index}`))
    const reading = [cache.list('opencode'), cache.list('opencode', 'work')]
    await flush()
    reads[0]!.resolve(huge)
    reads[1]!.resolve([model('work-row')])
    await Promise.all(reading)
    expect(JSON.parse(saved.value!).lists).toEqual([
      { provider: 'opencode', agent: 'work', listedAt: 1_000_000, models: [model('work-row')] },
    ])

    cache.forgetAgent('work')
    expect(JSON.parse(saved.value!).lists).toEqual([])
  })
})
