/**
 * What the limits mean, with nothing read or written here: where an account stands, which
 * account to use first when the one in use can't run at all, and when that is.
 *
 * An account is out while a window every model shares is full (the 5-hour one holds it
 * until that resets; the week spends it until the week ends). A model's own week only holds
 * that model back. Work never moves to another account because of a limit, and never comes
 * back by itself at a reset: the user had both as switches and removed them, since moving
 * between accounts to get round a limit breaks the agents' rules. The account in use only
 * changes by itself when it can't run anything: removed, or signed out.
 */
import type { Agent, AgentAccount, AgentLimit, AgentStanding } from '@yolren/contracts'

/** A window this full is out: the agent refuses work on it. */
const FULL = 100
/** An account isn't moved to with its short window this full: it would be out at once. */
const NEARLY = 97
/** Nor with fewer points of its week left than this. */
const FLOOR = 5
/** Weeks ending within this of each other count as ending together. */
const TOGETHER_MS = 15 * 60_000

type Limits = Pick<AgentAccount, 'signedIn' | 'metered' | 'limits'>

/** A limit as it stands now: a window whose reset has passed has started over. */
export function live(limit: AgentLimit, now: number): AgentLimit {
  if (!limit.resetsAt || limit.resetsAt > now) return limit
  const { resetsAt: _passed, ...rest } = limit
  return { ...rest, percent: 0 }
}

/** The windows every model shares, as they stand now. */
const shared = (account: Limits, now: number) =>
  account.limits.filter((limit) => limit.kind !== 'model').map((limit) => live(limit, now))

export type Standing = {
  standing: AgentStanding
  /** When a held or spent account is back, when every full window says when it resets. */
  until?: number
  /** The window that ran out, as its row names it. */
  window?: string
}

/** Where an account stands now. */
export function standingOf(account: Limits, now: number): Standing {
  if (account.signedIn === false) return { standing: 'off' }
  if (account.signedIn === null) return { standing: 'unknown' }
  // Billed by use: there's no window to run out.
  if (account.metered) return { standing: 'ready' }
  const windows = shared(account, now)
  if (windows.length === 0) return { standing: 'unknown' }
  const full = windows.filter((limit) => limit.percent >= FULL)
  if (full.length === 0) return { standing: 'ready' }
  // Back once every full window has started over: the last of them.
  const resets = full.map((limit) => limit.resetsAt)
  const known = resets.every((at): at is number => at !== undefined)
  const last = full.reduce((a, b) => ((b.resetsAt ?? 0) > (a.resetsAt ?? 0) ? b : a))
  return {
    standing: full.some((limit) => limit.kind === 'week') ? 'spent' : 'held',
    ...(known ? { until: Math.max(...resets) } : {}),
    window: last.label,
  }
}

/** The week's end and what's left of it, for ordering; a metered account has neither. */
function week(account: Limits, now: number) {
  const window = shared(account, now).find((limit) => limit.kind === 'week')
  return { ends: window?.resetsAt, left: window ? 100 - window.percent : 100 }
}

/** Has real room: ready, and not about to be out. */
export function hasRoom(account: Limits, now: number): boolean {
  if (standingOf(account, now).standing !== 'ready') return false
  if (account.metered) return true
  return shared(account, now).every((limit) =>
    limit.kind === 'week' ? 100 - limit.percent >= FLOOR : limit.percent < NEARLY,
  )
}

/**
 * The accounts with room, in the order to use them: plans before accounts billed by use,
 * the week that ends soonest first (what's unused then is gone), more left first between
 * weeks that end together, then the order given.
 */
export function useFirst<T extends Limits & { id: string }>(accounts: T[], now: number): T[] {
  const far = Number.MAX_SAFE_INTEGER
  return accounts
    .map((account, at) => ({ account, at, ...week(account, now) }))
    .filter(({ account }) => hasRoom(account, now))
    .sort(
      (a, b) =>
        Number(Boolean(a.account.metered)) - Number(Boolean(b.account.metered)) ||
        Math.round((a.ends ?? far) / TOGETHER_MS) - Math.round((b.ends ?? far) / TOGETHER_MS) ||
        b.left - a.left ||
        a.at - b.at,
    )
    .map(({ account }) => account)
}

export type Move = { to: string; why: NonNullable<Agent['moved']>['why'] }

/**
 * Whether the account in use should change now, and to which: only when it can't run at all
 * (removed, or signed out) and another has room. A limit never moves it.
 */
export function decide(o: {
  accounts: (Limits & { id: string })[]
  active: string
  now: number
}): Move | undefined {
  const { accounts, active, now } = o
  const current = accounts.find((account) => account.id === active)
  if (current && standingOf(current, now).standing !== 'off') return undefined
  const next = useFirst(
    accounts.filter((account) => account.id !== active),
    now,
  )[0]
  return next ? { to: next.id, why: 'signedOut' } : undefined
}

/**
 * The next moment something changes by the clock alone: the soonest reset still ahead
 * among the accounts' shared windows that are full (after it, an account may be back).
 */
export function nextReset(accounts: Limits[], now: number): number | undefined {
  let soonest: number | undefined
  for (const account of accounts)
    for (const limit of account.limits) {
      if (limit.kind === 'model' || limit.percent < FULL) continue
      if (!limit.resetsAt || limit.resetsAt <= now) continue
      if (soonest === undefined || limit.resetsAt < soonest) soonest = limit.resetsAt
    }
  return soonest
}
