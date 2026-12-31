import type { AccountId, PoolAccount, PoolWindow, SubagentAccounts } from '@harness/contracts'

/**
 * How full a provider account is, from the limits already held for it. A
 * window whose reset has passed counts as empty: the reading is from before it.
 *
 * - `full`: a window is used up.
 * - `nearly_full`: the session window is at 97 % or more, or the weekly one has
 *   under 5 points left. A sub-agent is never placed there: it would stop
 *   within minutes.
 * - `near`: the session window is at 85 % or more, or the weekly one at 90 %
 *   or more. A sub-agent goes to another account with more room when there is
 *   one.
 * - `free`: read, and none of the above.
 * - `unknown`: no limits were read for it yet.
 */
export type AccountRoom = 'free' | 'near' | 'nearly_full' | 'full' | 'unknown'

/** Never placed at or above these (Sable's numbers, `shared/use-first.ts`). */
export const NEARLY_FULL_PERCENT = { session: 97, weekly: 95 } as const
/** At or above these, another account with more room goes first. */
export const NEAR_LIMIT_PERCENT = { session: 85, weekly: 90 } as const

/** One account of the sub-agent's provider, as the picker weighs it. */
export type HelperAccount = {
  pool: PoolAccount
  /** From the account's last sign-in check; undefined when none is held. */
  signedIn?: boolean | undefined
  /** False when the account's held model list lacks the model asked for. */
  offersModel?: boolean | undefined
  /** TasteCode sub-agents running on it now, across the app. */
  running: number
}

export type HelperAccountRequest = {
  /** Every account of the sub-agent's provider, as the pool lists them. */
  accounts: readonly HelperAccount[]
  /**
   * Where the sub-agent runs unless these rules move it: the chat's own
   * account on the chat's provider, else the provider's active account.
   */
  home: AccountId
  mode: SubagentAccounts
  /** It needs a sign-in only `home` holds, such as a project MCP server's. */
  pinned?: boolean | undefined
  /** Accounts this sub-agent already failed on. */
  tried?: ReadonlySet<AccountId> | undefined
  now: number
}

export type HelperAccountChoice =
  | {
      kind: 'account'
      accountId: AccountId
      /**
       * The server chose among several accounts, so a start that fails for a
       * limit or a sign-in may move to another one.
       */
      placed: boolean
    }
  | {
      kind: 'none'
      /** Labels of the accounts at or nearly at a limit. */
      full: string[]
      /** Labels of the accounts that are signed out. */
      signedOut: string[]
      /** Labels of the accounts whose model list lacks the model asked for. */
      noModel: string[]
      /** The soonest reset among the full accounts' windows, when known. */
      nextResetAt?: number
    }

/** How full an account is now; see `AccountRoom`. */
export function accountRoom(account: PoolAccount, now: number): AccountRoom {
  if (account.status !== 'ready') return 'unknown'
  const windows = current(account.windows, now)
  if (windows.some((window) => window.usedPercent >= 100)) return 'full'
  if (windows.some((window) => window.usedPercent >= NEARLY_FULL_PERCENT[window.kind]))
    return 'nearly_full'
  if (windows.some((window) => window.usedPercent >= NEAR_LIMIT_PERCENT[window.kind])) return 'near'
  return 'free'
}

/**
 * The account a sub-agent TasteCode starts runs as. It names no provider: it
 * weighs only the pool's readings, the held sign-in and model list, and how
 * many sub-agents already run on each account.
 *
 * With `same`, one account, or a sub-agent pinned to its home account, the
 * answer is `home` and nothing is checked: the start fails or succeeds there
 * as it always has. Otherwise (`spread`) it never picks an account that is
 * gone, full, nearly full, signed out, lacking the model or already tried,
 * and among the rest prefers, in this order: one not near a limit, then one
 * with read limits; one running the fewest sub-agents; `home`; the soonest
 * weekly reset, so the allowance that refills first is used first; the most
 * room. So a lone sub-agent stays on the chat's account while it has room,
 * and several running at once take turns over the accounts that have some.
 */
export function pickHelperAccount(request: HelperAccountRequest): HelperAccountChoice {
  const { accounts, home, mode, now } = request
  if (mode === 'same' || accounts.length < 2 || request.pinned)
    return { kind: 'account', accountId: home, placed: false }
  const tried = request.tried ?? new Set<AccountId>()
  const full: HelperAccount[] = []
  const signedOut: string[] = []
  const noModel: string[] = []
  const usable: Array<{ account: HelperAccount; room: UsableRoom }> = []
  for (const account of accounts) {
    const { pool } = account
    if (tried.has(pool.accountId) || pool.status === 'unavailable') continue
    const room = accountRoom(pool, now)
    if (room === 'full' || room === 'nearly_full') full.push(account)
    else if (account.signedIn === false) signedOut.push(pool.label)
    else if (account.offersModel === false) noModel.push(pool.label)
    else usable.push({ account, room })
  }
  if (usable.length === 0) {
    const nextResetAt = soonestReset(full, now)
    return {
      kind: 'none',
      full: full.map((account) => account.pool.label),
      signedOut,
      noModel,
      ...(nextResetAt === undefined ? {} : { nextResetAt }),
    }
  }
  const ranked = usable
    .map(({ account, room }) => ({
      accountId: account.pool.accountId,
      tier: TIER[room],
      running: account.running,
      home: account.pool.accountId === home ? 0 : 1,
      reset: weeklyReset(account.pool, now),
      room: weightedRoom(account.pool, now),
    }))
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        a.running - b.running ||
        a.home - b.home ||
        a.reset - b.reset ||
        b.room - a.room,
    )
  return { kind: 'account', accountId: ranked[0]!.accountId, placed: true }
}

/** The room of an account a sub-agent may be placed on. */
type UsableRoom = Exclude<AccountRoom, 'full' | 'nearly_full'>

const TIER = {
  free: 0,
  unknown: 1,
  near: 2,
} satisfies Record<UsableRoom, number>

/** The windows that still apply: one whose reset passed holds an old reading. */
function current(windows: readonly PoolWindow[], now: number): PoolWindow[] {
  return windows.filter((window) => window.resetsAt === undefined || window.resetsAt > now)
}

function weeklyReset(account: PoolAccount, now: number): number {
  const resets = current(account.windows, now).flatMap((window) =>
    window.kind === 'weekly' && window.resetsAt !== undefined ? [window.resetsAt] : [],
  )
  return resets.length > 0 ? Math.min(...resets) : Number.POSITIVE_INFINITY
}

/** The least room left in any of its windows, weighted by the plan's size; 100 when none is read. */
function weightedRoom(account: PoolAccount, now: number): number {
  const windows = current(account.windows, now)
  if (windows.length === 0) return 100
  return Math.min(
    ...windows.map((window) => (100 - window.usedPercent) * (account.weights?.[window.kind] ?? 1)),
  )
}

/** When the first of these accounts takes work again; unknown when none says. */
function soonestReset(accounts: readonly HelperAccount[], now: number): number | undefined {
  let soonest: number | undefined
  for (const { pool } of accounts) {
    const at = availableAgainAt(pool, now)
    if (at !== undefined && (soonest === undefined || at < soonest)) soonest = at
  }
  return soonest
}

/**
 * When a full or nearly full account takes work again: once every window that
 * blocks it has reset. Undefined when it is not blocked or a blocking window
 * names no reset.
 */
export function availableAgainAt(account: PoolAccount, now: number): number | undefined {
  const blocking = current(account.windows, now).filter(
    (window) => window.usedPercent >= NEARLY_FULL_PERCENT[window.kind],
  )
  if (blocking.length === 0 || blocking.some((window) => window.resetsAt === undefined))
    return undefined
  return Math.max(...blocking.map((window) => window.resetsAt!))
}

/** How much room one account has, as `list_agent_models` tells the calling agent. */
export type AgentAccountRoom = {
  name: string
  room:
    | 'has room'
    | 'near its limit'
    | 'nearly full'
    | 'at its limit'
    | 'not read yet'
    | 'signed out'
    | 'unavailable'
  /** How long until a full or nearly full account takes work again, such as "2 h 10 min". */
  resets_in?: string
}

const ROOM_TEXT = {
  free: 'has room',
  near: 'near its limit',
  nearly_full: 'nearly full',
  full: 'at its limit',
  unknown: 'not read yet',
} satisfies Record<AccountRoom, AgentAccountRoom['room']>

export function agentAccountRoom(
  account: PoolAccount,
  signedIn: boolean | undefined,
  now: number,
): AgentAccountRoom {
  if (account.status === 'unavailable') return { name: account.label, room: 'unavailable' }
  if (signedIn === false) return { name: account.label, room: 'signed out' }
  const room = accountRoom(account, now)
  const at = room === 'full' || room === 'nearly_full' ? availableAgainAt(account, now) : undefined
  return {
    name: account.label,
    room: ROOM_TEXT[room],
    ...(at === undefined ? {} : { resets_in: durationText(at - now) }),
  }
}

/** Why no account of a provider can take a sub-agent, as the calling agent reads it. */
export function noAccountText(
  providerName: string,
  choice: Extract<HelperAccountChoice, { kind: 'none' }>,
  options: { now: number; model?: string | undefined; othersWithRoom: readonly string[] },
): string {
  const parts = [`No ${providerName} account can take a sub-agent now.`]
  if (choice.full.length > 0) parts.push(`At or near a plan limit: ${choice.full.join(', ')}.`)
  if (choice.signedOut.length > 0)
    parts.push(`Signed out: ${choice.signedOut.join(', ')} (sign in under Settings > Accounts).`)
  if (choice.noModel.length > 0)
    parts.push(`Without ${options.model ?? 'that model'}: ${choice.noModel.join(', ')}.`)
  if (choice.nextResetAt !== undefined)
    parts.push(`The first one has room again in ${durationText(choice.nextResetAt - options.now)}.`)
  if (options.othersWithRoom.length > 0)
    parts.push(`Providers with room: ${options.othersWithRoom.join(', ')}.`)
  return parts.join(' ')
}

/** A wait as a person says it: "2 h 10 min", "45 min", "under a minute". */
export function durationText(ms: number): string {
  const minutes = Math.ceil(Math.max(0, ms) / 60_000)
  if (minutes < 1) return 'under a minute'
  const days = Math.floor(minutes / (24 * 60))
  const hours = Math.floor((minutes % (24 * 60)) / 60)
  const rest = minutes % 60
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`
  if (hours > 0) return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`
  return `${rest} min`
}
