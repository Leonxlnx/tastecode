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

export type ProviderLimit = ResultOf<'usage.summary'>['limits'][number]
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

/** The rows with a bar, in the order reported. The first window of each length is the one
    every model shares; another of the same length is a model's own. A row without a percent
    (a credit balance) has no place in `AgentLimit` and is left out. */
export function limitsOf(rows: readonly ProviderLimit[]): AgentLimit[] {
  const seen = new Set<string>()
  const out: AgentLimit[] = []
  rows.forEach((row, index) => {
    if (row.valueLabel !== undefined) return
    const length = lengthOf(row)
    const kind: AgentLimit['kind'] =
      length === 'other' ? 'other' : seen.has(length) ? 'model' : length
    seen.add(length)
    out.push({
      id: row.id ?? `${row.label}:${index}`,
      label: row.label,
      percent: Math.round(row.usedPercent),
      ...(row.resetsAt !== undefined ? { resetsAt: row.resetsAt } : {}),
      kind,
    })
  })
  return out
}

/** A limit as it stands now: a window whose reset has passed has started over. */
/**
 * Whether a limit window is full with its reset still ahead, read as the server reads it before
 * it opens an engine's own limit-reset dialog (apps/server limit-reset.ts `limitWindowFull`):
 * the raw share, never the rounded one, so 99.6 % is not full.
 */
export function windowFull(rows: readonly ProviderLimit[], now: number): boolean {
  return rows.some(
    (row) =>
      row.action === undefined &&
      row.usedPercent >= 100 &&
      (row.resetsAt === undefined || row.resetsAt > now),
  )
}

export function live(limit: AgentLimit, now: number): AgentLimit {
  if (!limit.resetsAt || limit.resetsAt > now) return limit
  const { resetsAt: _passed, ...rest } = limit
  return { ...rest, percent: 0 }
}

export type Standing = { standing: AgentStanding; until?: number }

/** Where an account stands now (the designer's `standingOf`). */
export function standingOf(
  account: { signedIn: boolean | null; metered?: boolean; limits: readonly AgentLimit[] },
  now: number,
): Standing {
  if (account.signedIn === false) return { standing: 'off' }
  if (account.signedIn === null) return { standing: 'unknown' }
  if (account.metered) return { standing: 'ready' }
  const shared = account.limits.filter((limit) => limit.kind !== 'model').map((l) => live(l, now))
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

/** Whether a signed-in account on a plan shows no limits although its agent reports them:
    not read yet (a provider that reads them only for a view that shows them), so a view that
    shows them asks for them. */
export const accountUnread = (agent: Agent, account: AgentAccount): boolean =>
  agent.can?.limits !== false &&
  account.signedIn === true &&
  !account.metered &&
  account.limits.length === 0

/** Whether any account's limits are still to be read (`accountUnread`). */
export const limitsUnread = (agents: readonly Agent[]): boolean =>
  agents.some((agent) => agent.accounts.some((account) => accountUnread(agent, account)))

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
