import type { DomainEvent } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dayFormatter, profileStats } from './profile-stats.js'
import { Store } from './store.js'

const stores: Store[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const store of stores.splice(0)) store.close()
})

function open(): Store {
  const store = new Store(':memory:')
  stores.push(store)
  return store
}

const DAY = 86_400_000
/** Noon UTC, so a day is the same day in every time zone the tests name. */
const NOON = Date.UTC(2026, 11, 16, 12)

function at(time: number, write: () => void) {
  vi.setSystemTime(time)
  write()
}

function turn(store: Store, threadId: string, turnId: string, time: number, said = true) {
  at(time, () => {
    if (said)
      store.append(threadId, {
        type: 'item.completed',
        item: {
          id: `${turnId}-said`,
          turnId,
          type: 'message',
          role: 'user',
          status: 'completed',
          text: 'go',
          createdAt: time,
        },
      } as DomainEvent)
    store.append(threadId, {
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: time },
    })
  })
  at(time + 60_000, () =>
    store.append(threadId, { type: 'turn.completed', turnId, status: 'completed' }),
  )
}

function usage(
  store: Store,
  threadId: string,
  time: number,
  tokens: { input: number; cached?: number; output: number },
  more: { model?: string; cumulative?: boolean; inputIncludesCached?: boolean } = {},
) {
  at(time, () =>
    store.append(threadId, {
      type: 'usage.updated',
      usage: {
        inputTokens: tokens.input,
        cachedInputTokens: tokens.cached ?? 0,
        outputTokens: tokens.output,
        reasoningTokens: 0,
        totalTokens: tokens.input + (tokens.cached ?? 0) + tokens.output,
        ...more,
      },
    }),
  )
}

/** Three chats on two sources and a side chat, over three days. */
function seeded(): Store {
  vi.useFakeTimers()
  const store = open()
  at(NOON - 10 * DAY, () =>
    store.addThread({ id: 'a', projectPath: 'C:\\p', provider: 'codex', title: 'A' }),
  )
  at(NOON - 2 * DAY, () =>
    store.addThread({
      id: 'b',
      projectPath: 'C:\\p',
      provider: 'claude-code',
      accountId: 'work-1a2b3c',
      title: 'B',
    }),
  )
  at(NOON - DAY, () =>
    store.addThread({
      id: 'c',
      projectPath: 'C:\\p',
      provider: 'acp',
      agent: 'gemini',
      title: 'C',
    }),
  )
  at(NOON, () =>
    store.addThread({
      id: 'side',
      projectPath: 'C:\\p',
      provider: 'codex',
      title: 'Side',
      ephemeral: true,
      ownerThreadId: 'a',
    }),
  )
  turn(store, 'a', 'a1', NOON - 10 * DAY)
  turn(store, 'a', 'a2', NOON - 2 * DAY)
  turn(store, 'b', 'b1', NOON - 2 * DAY)
  turn(store, 'b', 'b2', NOON - 2 * DAY + 3_600_000)
  turn(store, 'c', 'c1', NOON - DAY, false)
  turn(store, 'side', 's1', NOON)
  // Codex reports each response on its own.
  usage(store, 'a', NOON - 10 * DAY, { input: 100, cached: 50, output: 10 }, { model: 'gpt-5.5' })
  usage(store, 'a', NOON - 2 * DAY, { input: 200, output: 20 }, { model: 'gpt-5.5' })
  // Claude Code reports a running total with cached input inside the input.
  usage(
    store,
    'b',
    NOON - 2 * DAY,
    { input: 1_000, cached: 400, output: 100 },
    { model: 'claude-opus-5-5', cumulative: true, inputIncludesCached: true },
  )
  usage(
    store,
    'b',
    NOON - 2 * DAY + 3_600_000,
    { input: 1_500, cached: 600, output: 160 },
    { model: 'claude-opus-5-5', cumulative: true, inputIncludesCached: true },
  )
  // An agent that names no model.
  usage(store, 'c', NOON - DAY, { input: 30, output: 3 })
  usage(store, 'side', NOON, { input: 7, output: 1 }, { model: 'gpt-5.5' })
  return store
}

describe('profile stats', () => {
  it('counts the seeded chats, turns, messages, days and tokens', () => {
    const stats = seeded().profileStats('UTC', NOON)
    expect(stats).toEqual({
      chats: 3,
      firstChatAt: NOON - 10 * DAY,
      turns: 6,
      messages: 5,
      // a: 150 + 200 in, 30 out; b: 1500 in, 160 out (the running total's end);
      // c: 30 in, 3 out; side: 7 in, 1 out.
      tokens: { input: 1_887, output: 194 },
      days: [
        { date: '2026-12-06', turns: 1 },
        { date: '2026-12-14', turns: 3 },
        { date: '2026-12-15', turns: 1 },
        { date: '2026-12-16', turns: 1 },
      ],
      sources: [
        { provider: 'claude-code', accountId: 'work-1a2b3c', chats: 1, turns: 2, tokens: 1_660 },
        { provider: 'codex', chats: 1, turns: 3, tokens: 388 },
        { provider: 'acp', agent: 'gemini', chats: 1, turns: 1, tokens: 33 },
      ],
      models: [
        { provider: 'claude-code', model: 'claude-opus-5-5', chats: 1, tokens: 1_660 },
        { provider: 'codex', model: 'gpt-5.5', chats: 2, tokens: 388 },
      ],
    })
  })

  it('counts days in the asked time zone', () => {
    vi.useFakeTimers()
    const store = open()
    const lateEvening = Date.UTC(2026, 11, 16, 23, 30)
    at(lateEvening, () =>
      store.addThread({ id: 'a', projectPath: 'C:\\p', provider: 'codex', title: 'A' }),
    )
    turn(store, 'a', 't', lateEvening - 60_000)
    expect(store.profileStats('UTC', lateEvening + DAY).days).toEqual([
      { date: '2026-12-16', turns: 1 },
    ])
    expect(store.profileStats('Europe/Berlin', lateEvening + DAY).days).toEqual([
      { date: '2026-12-17', turns: 1 },
    ])
  })

  it('is empty for an empty store', () => {
    expect(open().profileStats('UTC')).toEqual({
      chats: 0,
      turns: 0,
      messages: 0,
      tokens: { input: 0, output: 0 },
      days: [],
      sources: [],
      models: [],
    })
  })

  it('leaves out a deleted chat', () => {
    const store = seeded()
    vi.useRealTimers()
    store.deleteThread('b')
    const stats = store.profileStats('UTC', NOON)
    expect(stats.chats).toBe(2)
    expect(stats.turns).toBe(4)
    expect(stats.sources.map((source) => source.provider)).toEqual(['codex', 'acp'])
  })

  it('reads again only the usage of chats that have new reports', () => {
    const store = seeded()
    const parsed = vi.spyOn(JSON, 'parse')
    const before = store.profileStats('UTC', NOON)
    expect(parsed).toHaveBeenCalledTimes(6)

    parsed.mockClear()
    expect(store.profileStats('UTC', NOON)).toEqual(before)
    expect(parsed).not.toHaveBeenCalled()

    usage(store, 'c', NOON, { input: 5, output: 2 })
    parsed.mockClear()
    const after = store.profileStats('UTC', NOON)
    expect(parsed).toHaveBeenCalledTimes(2)
    expect(after.tokens).toEqual({
      input: before.tokens.input + 5,
      output: before.tokens.output + 2,
    })

    store.deleteThread('a')
    // Its side chat goes with it.
    expect(store.profileStats('UTC', NOON).tokens).toEqual({
      input: after.tokens.input - 357,
      output: after.tokens.output - 31,
    })
  })

  it('leaves out of the usage history the accounts it is told to', () => {
    const store = seeded()
    const chats = (without?: Parameters<Store['usageEvents']>[0]) => [
      ...new Set(store.usageEvents(without).map(({ threadId }) => threadId)),
    ]
    expect(chats()).toEqual(['a', 'b', 'c', 'side'])
    expect(chats(new Map([['codex', new Set(['default'])]]))).toEqual(['b', 'c'])
    expect(chats(new Map([['claude-code', new Set(['default'])]]))).toEqual(['a', 'b', 'c', 'side'])
    expect(chats(new Map([['claude-code', new Set(['work-1a2b3c'])]]))).toEqual(['a', 'c', 'side'])

    const revision = store.usageRevision()
    store.append('a', { type: 'turn.completed', turnId: 'a2', status: 'completed' })
    expect(store.usageRevision()).toBe(revision)
    usage(store, 'a', NOON, { input: 1, output: 1 })
    expect(store.usageRevision()).not.toBe(revision)
  })

  it('keeps only the last 400 days and never a day after today', () => {
    const stats = profileStats({
      threads: [{ id: 'a', provider: 'codex', createdAt: 0, hidden: false }],
      turns: [
        { threadId: 'a', at: NOON - 401 * DAY },
        { threadId: 'a', at: NOON - 399 * DAY },
        { threadId: 'a', at: NOON + 2 * DAY },
        { threadId: 'gone', at: NOON },
      ],
      messages: new Map([
        ['a', 2],
        ['gone', 9],
      ]),
      tokens: new Map(),
      now: NOON,
      timeZone: 'UTC',
    })
    expect(stats.turns).toBe(3)
    expect(stats.messages).toBe(2)
    expect(stats.days).toEqual([{ date: dayFormatter('UTC')(NOON - 399 * DAY), turns: 1 }])
  })

  it('falls back to the server time zone for an unknown one', () => {
    expect(dayFormatter('Not/AZone')(NOON)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
