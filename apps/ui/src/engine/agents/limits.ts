/**
 * A provider's plan limits as the window shows them (`AgentLimit`), and where an account
 * stands because of them. The windows are told apart by their length, never their position
 * or name (dev's account-pool.ts `poolWindows`); the standing follows the designer's host
 * (apps/desktop/src/host/agents/policy.ts `standingOf`): a full window every model shares
 * holds the account until it resets, a full week spends it; a model's own window holds only
 * that model back.
 */
import type { Agent, AgentAccount, AgentLimit, AgentStanding } from '@yolren/contracts'
import type { ResultOf } from '../core/dev'
import { limitGroups } from './limit-words'

export type ProviderLimit = ResultOf<'usage.summary'>['limits'][number] & {
  /** Declared by the provider adapter: true for shared plan windows that hold/spend the
      whole account, false for model-scoped or overage windows. */
  overall?: boolean | undefined
}
export type LimitSource = NonNullable<ResultOf<'usage.summary'>['limitSource']>

const DAY = 24 * 60
/** A window this full is out: the agent refuses work on it. */
const FULL = 100

function lengthOf(limit: ProviderLimit): 'session' | 'week' | 'other' {
  const minutes = limit.windowMinutes
  if (minutes === undefined) return 'other'
  if (minutes <= DAY) return 'session'
  if (minutes >= 6 * DAY && minutes <= 8 * DAY) return 'week'
  return 'other'
}

/** Bucket prefix of a bucketed limit id (`<bucket>:<slot>`), excluding `model:<slug>`. */
function bucketOf(id: string | undefined): string | undefined {
  if (!id || id.startsWith('model:')) return undefined
  const colon = id.indexOf(':')
  return colon > 0 ? id.slice(0, colon) : undefined
}

/** First bucket prefix reported among bar rows (adapters sort the main plan bucket first). */
function primaryBucketOf(rows: readonly ProviderLimit[]): string | undefined {
  for (const row of rows) {
    if (row.valueLabel !== undefined) continue
    const bucket = bucketOf(row.id)
    if (bucket !== undefined) return bucket
  }
  return undefined
}

/**
 * Classifies whether a bar row is a shared account-wide plan window.
 * Prefers the adapter's explicit `overall` flag; falls back to structural cues for older servers
 * (non-primary `<bucket>:<slot>` buckets, `model:*`, `extra_usage`, and repeat windows of the
 * same length).
 */
function rowKind(
  row: ProviderLimit,
  primaryBucket: string | undefined,
  seen: Set<string>,
): AgentLimit['kind'] {
  const length = lengthOf(row)
  if (row.overall === false) return 'model'
  if (row.overall === true) {
    seen.add(length)
    return length
  }
  if (row.id === 'extra_usage' || row.id?.startsWith('model:')) return 'model'
  const bucket = bucketOf(row.id)
  if (primaryBucket !== undefined && bucket !== undefined && bucket !== primaryBucket)
    return 'model'
  const kind: AgentLimit['kind'] =
    length === 'other' ? 'other' : seen.has(length) ? 'model' : length
  seen.add(length)
  return kind
}

/** The rows with a bar, in the order reported. Shared plan windows are identified by the
    adapter's explicit `overall` flag when present, else by primary bucket and window length.
    A row without a percent (a credit balance) has no place in `AgentLimit` and is left out. */
export function limitsOf(rows: readonly ProviderLimit[]): AgentLimit[] {
  const seen = new Set<string>()
  const primaryBucket = primaryBucketOf(rows)
  const out: AgentLimit[] = []
  rows.forEach((row, index) => {
    if (row.valueLabel !== undefined) return
    const kind = rowKind(row, primaryBucket, seen)
    out.push({
      id: row.id ?? `${row.label}:${index}`,
      label: row.label,
      // The display value also drives account standing. Only an exhausted window can show 100.
      percent: row.usedPercent < FULL ? Math.min(FULL - 1, Math.round(row.usedPercent)) : FULL,
      ...(row.resetsAt !== undefined ? { resetsAt: row.resetsAt } : {}),
      kind,
    })
  })
  return out
}

/** The limits an account's one figure is taken from: those every model shares, or all of them where the
    plan is split by family (each family is then as much the plan as the other). */
export const planLimits = (limits: readonly AgentLimit[]): readonly AgentLimit[] =>
  limitGroups(limits).length > 1 ? limits : limits.filter((limit) => limit.kind !== 'model')

/** Whether a limit window's reset time has already passed, making its stored percent stale. */
export function isElapsed(limit: Pick<AgentLimit, 'resetsAt'>, now: number): boolean {
  return limit.resetsAt !== undefined && limit.resetsAt <= now
}

/**
 * Whether a shared plan limit window is full with its reset still ahead, read as the server
 * reads it before it opens an engine's own limit-reset dialog (apps/server limit-reset.ts
 * `limitWindowFull`): the raw share, never the rounded one, so 99.6 % is not full, and
 * model-scoped or overage windows never trigger an account-wide reset.
 */
export function windowFull(rows: readonly ProviderLimit[], now: number): boolean {
  const seen = new Set<string>()
  const primaryBucket = primaryBucketOf(rows)
  return rows.some((row) => {
    if (row.action !== undefined || row.valueLabel !== undefined) return false
    const kind = rowKind(row, primaryBucket, seen)
    if (kind === 'model') return false
    return row.usedPercent >= 100 && (row.resetsAt === undefined || row.resetsAt > now)
  })
}

/** A limit as it stands now: preserves an elapsed reset timestamp so views treat it as stale
    and trigger a fresh read instead of fabricating 0%. */
export function live(limit: AgentLimit, _now: number): AgentLimit {
  return limit
}

export type Standing = { standing: AgentStanding; until?: number }

/** Where an account stands now (the designer's `standingOf`). Elapsed windows no longer hold
    the account, nor do they fabricate a ready 0% reading: when no current shared window remains,
    standing is `unknown` until a fresh read confirms it. */
export function standingOf(
  account: { signedIn: boolean | null; metered?: boolean; limits: readonly AgentLimit[] },
  now: number,
): Standing {
  if (account.signedIn === false) return { standing: 'off' }
  if (account.signedIn === null) return { standing: 'unknown' }
  if (account.metered) return { standing: 'ready' }
  const shared = account.limits.filter((limit) => limit.kind !== 'model' && !isElapsed(limit, now))
  if (shared.length === 0) return { standing: 'unknown' }
  const full = shared.filter((limit) => limit.percent >= FULL)
  if (full.length === 0) return { standing: 'ready' }
  const resets = full.map((limit) => limit.resetsAt)
  const known = resets.every((at): at is number => at !== undefined)
  return {
    standing: full.some((limit) => limit.kind === 'week') ? 'spent' : 'held',
    ...(known ? { until: Math.max(...resets) } : {}),
  }
}

/** Whether a signed-in account on a plan can have its limits read by a visible view. */
export const accountCanReadLimits = (agent: Agent, account: AgentAccount): boolean =>
  agent.can?.limits !== false && account.signedIn === true && !account.metered

/** Whether a signed-in account on a plan shows no current limits (never read yet, or has an
    elapsed window whose reset has passed), so a view that shows them asks for a read. */
export const accountUnread = (agent: Agent, account: AgentAccount, now = Date.now()): boolean =>
  accountCanReadLimits(agent, account) &&
  (account.limits.length === 0 || account.limits.some((limit) => isElapsed(limit, now)))

/** When a window of the account last passed its reset, 0 while none has: a view that shows the
    limits reads them again as this changes. */
export const lastReset = (account: AgentAccount, now: number): number =>
  Math.max(
    0,
    ...account.limits.flatMap((limit) => (isElapsed(limit, now) ? [limit.resetsAt ?? 0] : [])),
  )

/** Whether any account's limits are still to be read or have elapsed (`accountUnread`). */
export const limitsUnread = (agents: readonly Agent[], now = Date.now()): boolean =>
  agents.some((agent) => agent.accounts.some((account) => accountUnread(agent, account, now)))

/** The rows a limit source holds: none when it reports none or could not be read. */
export function rowsOf(source: LimitSource | undefined): readonly ProviderLimit[] {
  return source?.status === 'ready' ? source.limits : []
}

/** How many limit resets an account can spend: the row that declares it can be spent as one
    (`action: 'consume-reset'`), never a provider's name. Its count is the number its words
    start with (the adapter writes "<n> available"), else the credits it lists. */
export function resetsOf(rows: readonly ProviderLimit[]): number | undefined {
  const row = rows.find((one) => one.action === 'consume-reset')
  if (!row) return undefined
  const said = Number.parseInt(row.valueLabel ?? '', 10)
  const count = Number.isFinite(said) ? said : (row.resetCredits?.length ?? 0)
  return count > 0 ? count : undefined
}
