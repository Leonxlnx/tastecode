/**
 * The window's `usage.*` messages (Settings › Usage), answered from TasteCode's server: the
 * usage the agents' own local histories hold for a period, per agent, model and day, priced at
 * public API list prices (`usage.history`), told to the window whole (`usage.state`) on every
 * change, and the index built again from scratch (`usage.resetHistory`).
 *
 * It behaves as the classic client's usage page did (apps/web `usage-history-state.ts`,
 * `ui/usage/usage-sheets.ts`): an answer is kept per period, so a period picked again shows at
 * once and is read again only after a few seconds; while the server is still reading the
 * histories, the watched period is read again every 2 s, backing off to 10 s, and not while
 * the page is hidden; a refresh asked while a read runs follows it. One thing the classic
 * left out: the server's `usage.changed` (an agent's usage moved, after a turn) and a
 * reconnect read the watched period again, so the page follows new use without a press.
 *
 * The time axis is the classic's: a slot a day, or a week (the last one ending today) on a
 * period longer than a quarter.
 */
import type {
  ClientMessage,
  UsageAgent,
  UsageHistory,
  UsagePeriod,
  UsageSlot,
  UsageState,
} from '@yolren/contracts'
import {
  DEFAULT_ACCOUNT_ID,
  type UsageHistoryResult,
  type UsageHistoryTotals,
} from '../core/dev-usage'
import type { Connection, Emit, RosterStore } from '../core/types'

export type UsageClientMessage = Extract<ClientMessage, { type: `usage.${string}` }>

/** Whether the page can be seen, so reading on its own stops while it can't. */
export type PageVisibility = {
  hidden(): boolean
  subscribe(listener: () => void): () => void
}

/** First wait between reads while the server is still indexing, and the longest. */
const POLL_MS = 2_000
const MAX_POLL_MS = 10_000
const BACKOFF = 1.5
/** An answer younger than this is shown again without asking. */
const FRESH_MS = 5_000
/** Pushes that an agent's usage moved come in bursts at a turn's end: one read for them. */
const CHANGED_MS = 1_000
/** A period longer than this many days is drawn a week to a slot. */
const DAILY_DAYS = 92

/** The agents' names when the roster doesn't know one (a provider this build doesn't run). */
const NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  cursor: 'Grok Build',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
  // Kiro, Devin, Droid and others, which are counted together.
  acp: 'Other agents',
  api: 'API connections',
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

const documentVisibility: PageVisibility = {
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  subscribe(listener) {
    if (typeof document === 'undefined') return () => {}
    document.addEventListener('visibilitychange', listener)
    return () => document.removeEventListener('visibilitychange', listener)
  },
}

const sum = <T>(items: readonly T[], read: (item: T) => number) =>
  items.reduce((total, item) => total + read(item), 0)

/** Index ranges of the slots, each `span` days, the last ending on the last day. */
function slotRanges(days: number, span: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  for (let end = days - 1; end >= 0; end -= span) ranges.unshift([Math.max(0, end - span + 1), end])
  return ranges
}

/** Share of tokens with a public or provider-reported price; absent without tokens. */
function pricedShare(totals: UsageHistoryTotals): number | undefined {
  if (totals.processedTokens <= 0) return undefined
  return Math.min(1, (totals.pricedTokens + totals.providerReportedTokens) / totals.processedTokens)
}

/**
 * The server's answer as the window's: the period's axis, then each agent with use in it (by
 * value, then tokens), its tokens per slot, its models and, when its use is split over more
 * than one sign-in, each of them. `name` and `label` name agents and accounts.
 */
export function historyOf(
  result: UsageHistoryResult,
  name: (provider: string) => string,
  label: (provider: string, account: string) => string,
): UsageHistory {
  const days = result.daily
  const span = days.length > DAILY_DAYS ? 7 : 1
  const ranges = slotRanges(days.length, span).map(([from, to]) => days.slice(from, to + 1))
  const slots: UsageSlot[] = ranges.map((range) => ({
    start: range[0]?.date ?? '',
    end: range.at(-1)?.date ?? '',
    tokens: sum(range, (day) => day.totals.processedTokens),
    value: sum(range, (day) => day.totals.estimatedCostUsd),
  }))

  const ids: string[] = []
  for (const row of result.providers) if (!ids.includes(row.provider)) ids.push(row.provider)
  const agents = ids
    .map((provider): UsageAgent => {
      // A provider split by account has one row per account; the agent is their sum.
      const rows = result.providers.filter((row) => row.provider === provider)
      const share = (day: (typeof days)[number]) =>
        day.providers.find((entry) => entry.provider === provider)
      const accounts =
        rows.length > 1 ||
        rows.some((row) => (row.accountId ?? DEFAULT_ACCOUNT_ID) !== DEFAULT_ACCOUNT_ID)
          ? rows
              .map((row) => {
                const id = row.accountId ?? DEFAULT_ACCOUNT_ID
                return {
                  id,
                  label: label(provider, id),
                  sessions: row.sessionCount,
                  tokens: row.totals.processedTokens,
                  value: row.totals.estimatedCostUsd,
                }
              })
              // The default account first, then the others by name, so the order holds.
              .sort(
                (a, b) =>
                  Number(a.id !== DEFAULT_ACCOUNT_ID) - Number(b.id !== DEFAULT_ACCOUNT_ID) ||
                  a.label.localeCompare(b.label),
              )
          : undefined
      return {
        id: provider,
        name: name(provider),
        sessions: sum(rows, (row) => row.sessionCount),
        tokens: sum(rows, (row) => row.totals.processedTokens),
        value: sum(rows, (row) => row.totals.estimatedCostUsd),
        activeDays: days.filter((day) => (share(day)?.tokens ?? 0) > 0).length,
        slots: ranges.map((range) => ({
          tokens: sum(range, (day) => share(day)?.tokens ?? 0),
          value: sum(range, (day) => share(day)?.estimatedCostUsd ?? 0),
        })),
        models: result.models
          .filter((model) => model.provider === provider)
          .map((model) => ({
            name: model.model,
            sessions: model.sessionCount,
            pricing: model.pricing,
            tokens: model.totals.processedTokens,
            value: model.totals.estimatedCostUsd,
          }))
          .sort((a, b) => b.value - a.value || b.tokens - a.tokens),
        ...(accounts ? { accounts } : {}),
      }
    })
    .filter((agent) => agent.tokens > 0 || agent.sessions > 0)
    .sort((a, b) => b.value - a.value || b.tokens - a.tokens)

  const { totals, scan } = result
  const priced = pricedShare(totals)
  return {
    period: result.range,
    startDate: result.startDate,
    endDate: result.endDate,
    days: days.length,
    activeDays: result.activeDays,
    sessions: result.sessionCount,
    span,
    slots,
    agents,
    tokens: totals.processedTokens,
    value: totals.estimatedCostUsd,
    cacheSavings: totals.cacheSavingsUsd,
    ...(priced !== undefined ? { priced } : {}),
    sources: result.sources
      .filter((source) => source.available)
      .map((source) => name(source.provider)),
    indexedAt: result.generatedAt,
    files: scan.filesTotal,
    ...(scan.status === 'scanning'
      ? { scanning: { done: scan.filesProcessed, total: scan.filesTotal } }
      : {}),
    warnings: result.warnings,
  }
}

type Entry = { result: UsageHistoryResult; loadedAt: number }

export function createUsageService(deps: {
  connection: Connection
  roster: RosterStore
  emit: Emit
  now?: () => number
  visibility?: PageVisibility
  pollMs?: number
  maxPollMs?: number
}): { handle(message: UsageClientMessage): void } {
  const { connection, roster, emit } = deps
  const now = deps.now ?? Date.now
  const visibility = deps.visibility ?? documentVisibility
  const pollMs = deps.pollMs ?? POLL_MS
  const maxPollMs = deps.maxPollMs ?? MAX_POLL_MS

  let period: UsagePeriod = '30d'
  let watching = false
  const entries = new Map<UsagePeriod, Entry>()
  /** The last answer told, shown while a period with none yet loads. */
  let shown: UsageHistoryResult | undefined
  /** The read whose answer counts, and its period. */
  let latest = 0
  let reading: UsagePeriod | undefined
  let pendingRefresh = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let changed: ReturnType<typeof setTimeout> | undefined
  let polls = 0
  /** A read came due while the page was hidden. */
  let due = false
  let rebuilding = false
  let rebuilt = false
  let failed: UsageState['failed']
  let stopVisibility: (() => void) | undefined
  /** Account names by `provider:account`, and the providers asked for them. */
  const labels = new Map<string, string>()
  const asked = new Set<string>()
  let queued = false

  const name = (provider: string) => roster.source(provider)?.name ?? NAMES[provider] ?? provider
  const label = (provider: string, account: string) =>
    labels.get(`${provider}:${account}`) ?? (account === DEFAULT_ACCOUNT_ID ? 'Default' : 'Account')

  const stateOf = (): UsageState => {
    const result = entries.get(period)?.result ?? shown
    return {
      period,
      ...(result ? { history: historyOf(result, name, label) } : {}),
      reading: reading !== undefined,
      ...(rebuilding ? { rebuilding } : {}),
      ...(rebuilt ? { rebuilt } : {}),
      ...(failed ? { failed } : {}),
    }
  }

  /** Tells the window, once for however many changes came together. */
  const say = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      emit({ type: 'usage.state', usage: stateOf() })
    })
  }

  const clearTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }

  /** Names the sign-ins of a provider whose use is split by account, once. */
  const nameAccounts = (result: UsageHistoryResult) => {
    for (const row of result.providers) {
      const account = row.accountId ?? DEFAULT_ACCOUNT_ID
      if (account === DEFAULT_ACCOUNT_ID || labels.has(`${row.provider}:${account}`)) continue
      if (asked.has(row.provider)) continue
      asked.add(row.provider)
      connection.request('accounts.list', { provider: row.provider }).then(
        ({ accounts }) => {
          for (const one of accounts) labels.set(`${one.provider}:${one.id}`, one.label)
          say()
        },
        // Unnamed, they stay "Account"; asked again with the next answer.
        () => asked.delete(row.provider),
      )
    }
  }

  const schedule = (delay: number) => {
    clearTimer()
    if (!watching) return
    timer = setTimeout(() => {
      timer = undefined
      if (!watching) return
      if (visibility.hidden()) {
        due = true
        return
      }
      read(false)
    }, delay)
  }

  const poll = () => {
    const delay = Math.min(pollMs * BACKOFF ** polls, maxPollMs)
    polls += 1
    schedule(delay)
  }

  function read(refresh: boolean) {
    clearTimer()
    due = false
    pendingRefresh = false
    const asking = period
    const request = ++latest
    reading = asking
    say()
    connection
      .request('usage.history', { range: asking, ...(refresh ? { refresh: true } : {}) })
      .then(
        (result) => {
          entries.set(asking, { result, loadedAt: now() })
          if (request !== latest) return
          reading = undefined
          shown = result
          if (failed?.action === 'read') failed = undefined
          // Read again from the start: done once the server has finished reading.
          if (rebuilt && result.scan.status === 'idle') rebuilt = false
          nameAccounts(result)
          say()
          if (pendingRefresh) read(true)
          else if (result.scan.status === 'scanning') poll()
          else polls = 0
        },
        (error: unknown) => {
          if (request !== latest) return
          reading = undefined
          failed = { action: 'read', error: reason(error) }
          say()
          if (pendingRefresh) read(true)
          // A failed read doesn't stop following a scan that's still running.
          else if (entries.get(asking)?.result.scan.status === 'scanning') poll()
        },
      )
  }

  /** Whether the watched period has to be asked for, or its answer will do. */
  const stale = () => {
    const entry = entries.get(period)
    return (
      !entry ||
      failed?.action === 'read' ||
      entry.result.scan.status === 'scanning' ||
      now() - entry.loadedAt >= FRESH_MS
    )
  }

  const watch = (next: UsagePeriod) => {
    const moved = next !== period
    period = next
    if (!watching) {
      watching = true
      stopVisibility = visibility.subscribe(() => {
        if (watching && due && !visibility.hidden() && reading === undefined) read(false)
      })
    }
    if (moved) {
      clearTimer()
      polls = 0
    }
    say()
    // A read of another period gives way; one of this period is waited for.
    if (reading === period && !moved) return
    if (stale()) read(false)
  }

  const unwatch = () => {
    watching = false
    clearTimer()
    clearTimeout(changed)
    due = false
    stopVisibility?.()
    stopVisibility = undefined
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('usage.changed', () => {
    if (!watching) return
    clearTimeout(changed)
    changed = setTimeout(() => {
      if (watching && reading === undefined) read(false)
    }, CHANGED_MS)
  })
  connection.onResync(() => {
    if (watching) read(false)
  })

  return {
    handle(message) {
      switch (message.type) {
        case 'usage.watch':
          return watch(message.period)
        case 'usage.unwatch':
          return unwatch()
        case 'usage.refresh':
          polls = 0
          if (reading !== undefined) {
            pendingRefresh = true
            return
          }
          return read(true)
        case 'usage.rebuild':
          if (rebuilding) return
          rebuilding = true
          if (failed?.action === 'rebuild') failed = undefined
          say()
          connection.request('usage.resetHistory', {}).then(
            () => {
              rebuilding = false
              rebuilt = true
              // Every kept answer counted the old index.
              entries.clear()
              polls = 0
              read(false)
            },
            (error: unknown) => {
              rebuilding = false
              failed = { action: 'rebuild', error: reason(error) }
              say()
            },
          )
          return
      }
    },
  }
}
