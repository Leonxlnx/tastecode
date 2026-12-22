import type { ProfileStats, ProviderId, Usage } from '@harness/contracts'

/** How far back the profile's days reach: a year of weeks and a little more. */
export const PROFILE_DAYS_KEPT = 400
const DAY_MS = 86_400_000

/** One chat as the store keeps it, the fields the profile reads. */
export type ProfileThread = {
  id: string
  provider: ProviderId
  agent?: string | undefined
  connectionId?: string | undefined
  accountId?: string | undefined
  createdAt: number
  /** Hidden threads (side chats and the like) count turns and tokens, not as chats. */
  hidden: boolean
}

/** One turn: its chat and when it ended (or started, while it runs). */
export type ProfileTurn = { threadId: string; at: number }

/** What a chat's usage reports add up to, in all and per model. */
export type ThreadTokens = { input: number; output: number; models: ReadonlyMap<string, number> }

export type ProfileInput = {
  threads: readonly ProfileThread[]
  turns: readonly ProfileTurn[]
  /** Messages the user sent, per chat. */
  messages: ReadonlyMap<string, number>
  /** Tokens per chat that has reported any. */
  tokens: ReadonlyMap<string, ThreadTokens>
  now: number
  timeZone?: string | undefined
}

type Tokens = { input: number; output: number }

const tokensOf = (usage: Usage): Tokens => ({
  input:
    count(usage.inputTokens) + (usage.inputIncludesCached ? 0 : count(usage.cachedInputTokens)),
  output: count(usage.outputTokens),
})

const count = (value: number) => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0)

/** A running total counts what it added since the last one; a reset starts again. */
const increment = (now: Tokens, before: Tokens | undefined): Tokens => {
  if (!before) return now
  const delta = (a: number, b: number) => (a >= b ? a - b : a)
  return { input: delta(now.input, before.input), output: delta(now.output, before.output) }
}

/** Adds up one chat's usage reports, given in the order it recorded them. */
export function threadTokens(reports: Iterable<Usage>): ThreadTokens {
  const total: Tokens = { input: 0, output: 0 }
  const models = new Map<string, number>()
  let running: Tokens | undefined
  for (const usage of reports) {
    const reported = tokensOf(usage)
    let added = reported
    if (usage.cumulative) {
      added = increment(reported, running)
      running = reported
    }
    const used = added.input + added.output
    if (used === 0) continue
    total.input += added.input
    total.output += added.output
    if (usage.model) models.set(usage.model, (models.get(usage.model) ?? 0) + used)
  }
  return { ...total, models }
}

/** `YYYY-MM-DD` in the given time zone (the server's own when absent or unknown). */
export function dayFormatter(timeZone: string | undefined): (at: number) => string {
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
  } catch {
    format = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' })
  }
  return (at) => {
    const parts = format.formatToParts(at)
    const part = (type: string) => parts.find((one) => one.type === type)?.value ?? ''
    return `${part('year')}-${part('month')}-${part('day')}`
  }
}

/**
 * The profile page's totals over the store's chats. Every figure is a count of what the store
 * recorded; nothing is estimated or priced.
 */
export function profileStats(input: ProfileInput): ProfileStats {
  const threads = new Map(input.threads.map((thread) => [thread.id, thread]))
  const dayOf = dayFormatter(input.timeZone)
  const oldest = dayOf(input.now - PROFILE_DAYS_KEPT * DAY_MS)
  const today = dayOf(input.now)

  type Source = ProfileStats['sources'][number]
  const sources = new Map<string, Source>()
  const sourceOf = (thread: ProfileThread): Source => {
    const key = [
      thread.provider,
      thread.agent ?? '',
      thread.connectionId ?? '',
      thread.accountId ?? '',
    ]
      .map((part) => encodeURIComponent(part))
      .join('/')
    let source = sources.get(key)
    if (!source) {
      source = {
        provider: thread.provider,
        ...(thread.agent ? { agent: thread.agent } : {}),
        ...(thread.connectionId ? { connectionId: thread.connectionId } : {}),
        ...(thread.accountId ? { accountId: thread.accountId } : {}),
        chats: 0,
        turns: 0,
        tokens: 0,
      }
      sources.set(key, source)
    }
    return source
  }

  let chats = 0
  let firstChatAt: number | undefined
  for (const thread of input.threads) {
    if (thread.hidden) continue
    chats += 1
    sourceOf(thread).chats += 1
    if (firstChatAt === undefined || thread.createdAt < firstChatAt) firstChatAt = thread.createdAt
  }

  let turns = 0
  const days = new Map<string, number>()
  for (const turn of input.turns) {
    const thread = threads.get(turn.threadId)
    if (!thread) continue
    turns += 1
    sourceOf(thread).turns += 1
    const day = dayOf(turn.at)
    if (day < oldest || day > today) continue
    days.set(day, (days.get(day) ?? 0) + 1)
  }

  let messages = 0
  for (const [threadId, sent] of input.messages) if (threads.has(threadId)) messages += sent

  const tokens: Tokens = { input: 0, output: 0 }
  const models = new Map<string, ProfileStats['models'][number]>()
  for (const [threadId, used] of input.tokens) {
    const thread = threads.get(threadId)
    if (!thread || used.input + used.output === 0) continue
    tokens.input += used.input
    tokens.output += used.output
    sourceOf(thread).tokens += used.input + used.output
    for (const [model, count] of used.models) {
      const key = `${thread.provider}\u0000${model}`
      let entry = models.get(key)
      if (!entry) {
        entry = { provider: thread.provider, model, chats: 0, tokens: 0 }
        models.set(key, entry)
      }
      entry.tokens += count
      entry.chats += 1
    }
  }

  return {
    chats,
    ...(firstChatAt === undefined ? {} : { firstChatAt }),
    turns,
    messages,
    tokens,
    days: [...days]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([date, turns]) => ({ date, turns })),
    sources: [...sources.values()]
      .filter((source) => source.chats > 0 || source.turns > 0 || source.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens || b.turns - a.turns),
    models: [...models.values()].sort((a, b) => b.tokens - a.tokens),
  }
}
