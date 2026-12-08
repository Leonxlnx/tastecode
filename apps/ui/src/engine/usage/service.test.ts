import type { HostMessage, UsageState } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../../../../web/src/test-transport.js'
import { createConnection } from '../core/connection'
import type { UsageHistoryResult, UsageHistoryTotals } from '../core/dev-usage'
import type { RosterStore } from '../core/types'
import { createUsageService, historyOf, type PageVisibility } from './service'

const totals = (tokens: number, value: number, priced = tokens): UsageHistoryTotals => ({
  uncachedInputTokens: Math.round(tokens * 0.2),
  cachedInputTokens: Math.round(tokens * 0.6),
  cacheWriteInputTokens: 0,
  outputTokens: Math.round(tokens * 0.2),
  reasoningTokens: 0,
  processedTokens: tokens,
  estimatedCostUsd: value,
  cacheSavingsUsd: value / 4,
  providerReportedCostUsd: 0,
  providerReportedTokens: 0,
  pricedTokens: priced,
  unpricedTokens: tokens - priced,
})

/** A day key `offset` days before 2026-12-08. */
const day = (offset: number) => {
  const date = new Date(Date.UTC(2026, 11, 8 - offset))
  return date.toISOString().slice(0, 10)
}

/** A period of `days` days: Claude Code every day, Codex on even days. */
function history(
  days: number,
  extra: Partial<UsageHistoryResult> = {},
  range: UsageHistoryResult['range'] = '7d',
): UsageHistoryResult {
  const daily = Array.from({ length: days }, (_, index) => {
    const offset = days - 1 - index
    const claude = 1_000 * (index + 1)
    const codex = index % 2 === 0 ? 500 : 0
    return {
      date: day(offset),
      sessionCount: 1,
      totals: totals(claude + codex, (claude + codex) / 1_000),
      providers: [
        { provider: 'claude-code' as const, tokens: claude, estimatedCostUsd: claude / 1_000 },
        ...(codex
          ? [{ provider: 'codex' as const, tokens: codex, estimatedCostUsd: codex / 1_000 }]
          : []),
      ],
    }
  })
  const claude = daily.reduce((all, entry) => all + entry.providers[0]!.tokens, 0)
  const codex = daily.reduce((all, entry) => all + (entry.providers[1]?.tokens ?? 0), 0)
  return {
    range,
    startDate: day(days - 1),
    endDate: day(0),
    generatedAt: 1_800_000_000_000,
    sessionCount: days,
    activeDays: days,
    totals: totals(claude + codex, (claude + codex) / 1_000, claude),
    providers: [
      { provider: 'codex', sessionCount: 2, totals: totals(codex, codex / 1_000) },
      { provider: 'claude-code', sessionCount: days, totals: totals(claude, claude / 1_000) },
    ],
    models: [
      {
        provider: 'claude-code',
        model: 'claude-sonnet-4-5',
        sessionCount: 2,
        pricing: 'exact',
        totals: totals(claude / 4, claude / 4_000),
      },
      {
        provider: 'claude-code',
        model: 'claude-opus-4-5',
        sessionCount: days,
        pricing: 'family',
        totals: totals((claude * 3) / 4, (claude * 3) / 4_000),
      },
      {
        provider: 'codex',
        model: 'gpt-5-codex',
        sessionCount: 2,
        pricing: 'unpriced',
        totals: totals(codex, 0, 0),
      },
    ],
    daily,
    sources: [
      { provider: 'claude-code', available: true, sessionCount: days },
      { provider: 'codex', available: true, sessionCount: 2 },
      { provider: 'grok', available: false, sessionCount: 0 },
    ],
    scan: { status: 'idle', filesProcessed: 12, filesTotal: 12 },
    warnings: [],
    ...extra,
  }
}

const scanning = (result: UsageHistoryResult, done = 3): UsageHistoryResult => ({
  ...result,
  scan: { status: 'scanning', filesProcessed: done, filesTotal: 12 },
})

const roster = {
  known: true,
  sources: () => [],
  source: (id: string) => (id === 'claude-code' ? { name: 'Claude Code' } : undefined),
  defaults: () => undefined,
  activeAccount: () => undefined,
  subscribe: () => () => {},
} as unknown as RosterStore

function setup(resolver: TestRequestResolver, options: { hidden?: boolean } = {}) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: UsageState[] = []
  let clock = 1_800_000_000_000
  let hidden = options.hidden ?? false
  const seen = new Set<() => void>()
  const visibility: PageVisibility = {
    hidden: () => hidden,
    subscribe(listener) {
      seen.add(listener)
      return () => seen.delete(listener)
    },
  }
  const usage = createUsageService({
    connection,
    roster,
    emit: (message: HostMessage) => {
      if (message.type === 'usage.state') said.push(message.usage)
    },
    now: () => clock,
    visibility,
  })
  connection.connect()
  return {
    transport,
    usage,
    said,
    last: () => said.at(-1)!,
    tick: (ms: number) => (clock += ms),
    show(next: boolean) {
      hidden = !next
      for (const listener of seen) listener()
    },
    reads: () =>
      transport.requests
        .filter((request) => request.method === 'usage.history')
        .map((request) => request.params as { range: string; refresh?: boolean }),
  }
}

/** Lets the answers and the coalesced word to the window go through. */
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('the usage history as the window gets it', () => {
  it('draws a day to a slot, agents by value, models by value, and names what it knows', () => {
    const out = historyOf(
      history(7),
      (id) => (id === 'claude-code' ? 'Claude Code' : 'Codex'),
      () => '',
    )
    expect(out.span).toBe(1)
    expect(out.slots).toHaveLength(7)
    expect(out.slots[0]).toMatchObject({ start: day(6), end: day(6), tokens: 1_500 })
    expect(out.agents.map((agent) => agent.name)).toEqual(['Claude Code', 'Codex'])
    const [claude, codex] = out.agents
    expect(claude!.slots.map((slot) => slot.tokens)).toEqual([
      1000, 2000, 3000, 4000, 5000, 6000, 7000,
    ])
    expect(claude!.activeDays).toBe(7)
    expect(codex!.activeDays).toBe(4)
    expect(claude!.models.map((model) => model.name)).toEqual([
      'claude-opus-4-5',
      'claude-sonnet-4-5',
    ])
    expect(claude!.models[0]!.pricing).toBe('family')
    expect(codex!.models[0]).toMatchObject({ name: 'gpt-5-codex', pricing: 'unpriced', value: 0 })
    expect(claude!.accounts).toBeUndefined()
    expect(out.sources).toEqual(['Claude Code', 'Codex'])
    expect(out.priced).toBeCloseTo(28_000 / 30_000)
    expect(out.scanning).toBeUndefined()
    expect(out).toMatchObject({ days: 7, sessions: 7, tokens: 30_000, files: 12 })
  })

  it('draws a week to a slot past a quarter, the last week ending on the last day', () => {
    const out = historyOf(
      history(100, {}, '365d'),
      (id) => id,
      () => '',
    )
    expect(out.span).toBe(7)
    expect(out.slots).toHaveLength(15)
    expect(out.slots.at(-1)).toMatchObject({ start: day(6), end: day(0) })
    // The first slot holds what's left over: 100 = 14 weeks and 2 days.
    expect(out.slots[0]).toMatchObject({ start: day(99), end: day(98) })
    expect(out.agents[0]!.slots).toHaveLength(15)
  })

  it('leaves out agents with no use, and lists the sign-ins of one split by account', () => {
    const base = history(3)
    const out = historyOf(
      {
        ...base,
        providers: [
          { provider: 'grok', sessionCount: 0, totals: totals(0, 0) },
          { provider: 'codex', sessionCount: 1, totals: totals(100, 1) },
          { provider: 'codex', accountId: 'work', sessionCount: 2, totals: totals(300, 3) },
        ],
      },
      (id) => id,
      (_provider, account) => (account === 'work' ? 'Work' : 'Personal'),
    )
    expect(out.agents.map((agent) => agent.id)).toEqual(['codex'])
    expect(out.agents[0]).toMatchObject({ sessions: 3, tokens: 400, value: 4 })
    expect(out.agents[0]!.accounts).toEqual([
      { id: 'default', label: 'Personal', sessions: 1, tokens: 100, value: 1 },
      { id: 'work', label: 'Work', sessions: 2, tokens: 300, value: 3 },
    ])
  })

  it('says how far a scan is', () => {
    const out = historyOf(
      scanning(history(2), 5),
      (id) => id,
      () => '',
    )
    expect(out.scanning).toEqual({ done: 5, total: 12 })
  })
})

describe('the usage half of the engine', () => {
  it('answers a watch at once, then with the period from the server', async () => {
    const t = setup((method) => {
      if (method === 'usage.history') return history(7)
      throw new Error(`unexpected ${method}`)
    })
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await Promise.resolve()
    expect(t.said[0]).toMatchObject({ period: '7d', reading: true })
    expect(t.said[0]!.history).toBeUndefined()
    await settle()
    expect(t.last()).toMatchObject({ period: '7d', reading: false })
    expect(t.last().history?.agents.map((agent) => agent.name)).toEqual(['Claude Code', 'Codex'])
    expect(t.reads()).toEqual([{ range: '7d' }])
  })

  it('keeps a period’s answer: picked again soon it shows at once, later it’s read again', async () => {
    const t = setup((_method, params) =>
      history(7, {}, (params as { range: UsageHistoryResult['range'] }).range),
    )
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    t.usage.handle({ type: 'usage.watch', period: '30d' })
    await Promise.resolve()
    // The last answer stays up while the new period loads.
    expect(t.last()).toMatchObject({ period: '30d', reading: true, history: { period: '7d' } })
    await settle()
    expect(t.last().history?.period).toBe('30d')
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    expect(t.last()).toMatchObject({ period: '7d', reading: false, history: { period: '7d' } })
    expect(t.reads().map((read) => read.range)).toEqual(['7d', '30d'])
    t.tick(6_000)
    t.usage.handle({ type: 'usage.watch', period: '30d' })
    await settle()
    expect(t.reads().map((read) => read.range)).toEqual(['7d', '30d', '30d'])
  })

  it('reads again while the server is indexing, backing off, and stops when the page goes', async () => {
    vi.useFakeTimers()
    let answer = scanning(history(3))
    const t = setup(() => answer)
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    expect(t.last().history?.scanning).toEqual({ done: 3, total: 12 })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.reads()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2_000)
    // The second wait is 3 s.
    expect(t.reads()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.reads()).toHaveLength(3)
    answer = history(3)
    await vi.advanceTimersByTimeAsync(4_500)
    expect(t.reads()).toHaveLength(4)
    expect(t.last().history?.scanning).toBeUndefined()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(t.reads()).toHaveLength(4)

    answer = scanning(history(3))
    t.usage.handle({ type: 'usage.refresh' })
    await settle()
    t.usage.handle({ type: 'usage.unwatch' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(t.reads()).toHaveLength(5)
  })

  it('doesn’t read on its own while the page is hidden, and catches up when it’s seen', async () => {
    vi.useFakeTimers()
    const t = setup(() => scanning(history(3)))
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    t.show(false)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(t.reads()).toHaveLength(1)
    t.show(true)
    await settle()
    expect(t.reads()).toHaveLength(2)
  })

  it('looks for new usage when asked, after a read already under way', async () => {
    let release: (() => void) | undefined
    const t = setup(
      () =>
        new Promise((resolve) => {
          release = () => resolve(history(3))
        }),
    )
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    t.usage.handle({ type: 'usage.refresh' })
    await settle()
    expect(t.reads()).toEqual([{ range: '7d' }])
    release!()
    await settle()
    expect(t.reads()).toEqual([{ range: '7d' }, { range: '7d', refresh: true }])
    release!()
    await settle()
    expect(t.last().reading).toBe(false)
  })

  it('keeps the last figures when a read fails, and says why', async () => {
    let fail = false
    const t = setup(() => {
      if (fail) throw new Error('The usage index could not be read.')
      return history(3)
    })
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    fail = true
    t.usage.handle({ type: 'usage.refresh' })
    await settle()
    expect(t.last()).toMatchObject({
      reading: false,
      failed: { action: 'read', error: 'The usage index could not be read.' },
    })
    expect(t.last().history?.agents).toHaveLength(2)
    fail = false
    t.usage.handle({ type: 'usage.refresh' })
    await settle()
    expect(t.last().failed).toBeUndefined()
  })

  it('rebuilds the index, then follows the new reading until it’s done', async () => {
    vi.useFakeTimers()
    let answer = history(3)
    const t = setup((method) => {
      if (method === 'usage.resetHistory') {
        answer = scanning(history(3, { generatedAt: 0 }), 0)
        return { started: true }
      }
      return answer
    })
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    t.usage.handle({ type: 'usage.rebuild' })
    await Promise.resolve()
    expect(t.last().rebuilding).toBe(true)
    await settle()
    expect(t.transport.requests.map((request) => request.method)).toEqual([
      'usage.history',
      'usage.resetHistory',
      'usage.history',
    ])
    expect(t.last()).toMatchObject({
      rebuilt: true,
      history: { indexedAt: 0, scanning: { done: 0 } },
    })
    expect(t.last().rebuilding).toBeUndefined()
    answer = history(3)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.last().rebuilt).toBeUndefined()
  })

  it('says when the index couldn’t be cleared', async () => {
    const t = setup((method) => {
      if (method === 'usage.resetHistory')
        throw new Error('Usage history is unavailable after shutdown.')
      return history(3)
    })
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    t.usage.handle({ type: 'usage.rebuild' })
    await settle()
    expect(t.last()).toMatchObject({
      failed: { action: 'rebuild', error: 'Usage history is unavailable after shutdown.' },
    })
    expect(t.last().rebuilding).toBeUndefined()
  })

  it('reads again when an agent’s usage moved, once for a burst, and after a reconnect', async () => {
    vi.useFakeTimers()
    const t = setup(() => history(3))
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    t.transport.emit('usage.changed', { provider: 'codex' })
    t.transport.emit('usage.changed', { provider: 'claude-code' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.reads()).toHaveLength(2)
    t.transport.emitState('reconnecting')
    t.transport.emitState('open')
    await settle()
    expect(t.reads()).toHaveLength(3)
    t.usage.handle({ type: 'usage.unwatch' })
    t.transport.emit('usage.changed', { provider: 'codex' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.reads()).toHaveLength(3)
  })

  it('names the sign-ins of an agent split by account from the server’s list', async () => {
    const base = history(3)
    const t = setup((method) => {
      if (method === 'accounts.list')
        return {
          accounts: [
            { id: 'default', provider: 'codex', label: 'Personal', managed: false },
            { id: 'work', provider: 'codex', label: 'Work', managed: true, home: 'C:\\codex-work' },
          ],
          active: {},
        }
      return {
        ...base,
        providers: [
          { provider: 'codex', sessionCount: 1, totals: totals(100, 1) },
          { provider: 'codex', accountId: 'work', sessionCount: 2, totals: totals(300, 3) },
        ],
      }
    })
    t.usage.handle({ type: 'usage.watch', period: '7d' })
    await settle()
    await settle()
    expect(t.last().history?.agents[0]?.accounts?.map((account) => account.label)).toEqual([
      'Personal',
      'Work',
    ])
  })
})
