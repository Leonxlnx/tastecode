import type {
  AccountId,
  PoolAccount,
  ProviderId,
  ProviderLimit,
  ProviderLimitSource,
  ResultOf,
} from '@harness/contracts'
import { PRODUCT_NAME } from '@harness/contracts'
import {
  accountRoom,
  agentAccountRoom,
  durationText,
  type AgentAccountRoom,
} from './subagent-account.js'

/**
 * The `usage_limits` agent tool's answer: the plan limits TasteCode already holds
 * for each account of the providers a chat can use. It is built only from held
 * readings (the account pool, each account's held limit snapshot and its last
 * sign-in check), so it never starts a vendor process or asks a vendor.
 *
 * It names accounts by the label the user gave them in TasteCode and nothing
 * else: no account id, folder, email or plan identity reaches the agent.
 */

/** One provider as the orchestrator hands it over: its pool and each account's held values. */
export type UsageLimitsProvider = {
  provider: ProviderId
  name: string
  pool: ResultOf<'accounts.pool'>
  held: ReadonlyMap<
    AccountId,
    { source: ProviderLimitSource | undefined; signedIn: boolean | undefined }
  >
}

export type UsageLimitsInput = {
  /** The calling chat's provider and account. */
  chat: { provider: ProviderId; accountId: AccountId }
  /** The chat's provider first, then the providers sub-agents can use. */
  providers: readonly UsageLimitsProvider[]
  now: number
}

type UsageWindow =
  | {
      name: string
      used_percent: number
      /** The window's length, such as "5 h" or "7 d". */
      window?: string
      resets_in?: string
      resets_at?: string
    }
  | { name: string; value: string }

type UsageAccount = {
  name: string
  this_chat?: true
  room:
    | AgentAccountRoom['room']
    | 'reports no plan limits'
    | 'no plan with limits'
    | 'could not be read'
  /** How long until a full or nearly full account takes work again. */
  resets_in?: string
  windows?: UsageWindow[]
  /** How old the reading is, such as "4 min ago". */
  read?: string
  /** The newest read failed: these are the last known values. */
  stale?: true
}

export type UsageLimitsAnswer = {
  chat: {
    provider: ProviderId
    agent: string
    account?: string
    /** The pool would start new work on this other account now. */
    another_account_recommended?: string
  }
  providers: Array<{
    provider: ProviderId
    name: string
    accounts: UsageAccount[]
    /** The account TasteCode would start new work on now, when there are several. */
    recommended?: string
  }>
  note: string
}

const NOTE = `From readings ${PRODUCT_NAME} already holds; no provider was asked. A reading does not count work done after its "read" time. ${PRODUCT_NAME} chooses the account each sub-agent runs as.`

/** Why a provider holds no windows although its read succeeded or ended. */
const UNAVAILABLE_ROOM = {
  unsupported: 'reports no plan limits',
  noPlan: 'no plan with limits',
  failed: 'could not be read',
} as const satisfies Record<
  NonNullable<Extract<ProviderLimitSource, { status: 'unavailable' }>['reason']>,
  UsageAccount['room']
>

export function usageLimitsAnswer(input: UsageLimitsInput): UsageLimitsAnswer {
  const { chat, now } = input
  const providers = input.providers.map((entry) => {
    const accounts = entry.pool.accounts.map((account) => usageAccount(entry, account, chat, now))
    const recommended = recommendedAccount(entry, now)
    return {
      provider: entry.provider,
      name: entry.name,
      accounts,
      ...(recommended ? { recommended: recommended.label } : {}),
    }
  })
  const own = input.providers.find((entry) => entry.provider === chat.provider)
  const ownAccount = own?.pool.accounts.find((account) => account.accountId === chat.accountId)
  const recommended = own && recommendedAccount(own, now)
  return {
    chat: {
      provider: chat.provider,
      agent: own?.name ?? chat.provider,
      ...(ownAccount ? { account: ownAccount.label } : {}),
      ...(recommended && recommended.accountId !== chat.accountId
        ? { another_account_recommended: recommended.label }
        : {}),
    },
    providers,
    note: NOTE,
  }
}

function usageAccount(
  entry: UsageLimitsProvider,
  account: PoolAccount,
  chat: UsageLimitsInput['chat'],
  now: number,
): UsageAccount {
  const held = entry.held.get(account.accountId)
  const source = held?.source
  const { name, room, resets_in } = agentAccountRoom(account, held?.signedIn, now)
  const base: UsageAccount = {
    name,
    ...(entry.provider === chat.provider && account.accountId === chat.accountId
      ? { this_chat: true as const }
      : {}),
    room:
      room === 'not read yet' && source?.status === 'unavailable' && source.reason
        ? UNAVAILABLE_ROOM[source.reason]
        : room,
    ...(resets_in === undefined ? {} : { resets_in }),
  }
  if (source?.status !== 'ready' || room === 'unavailable') return base
  const windows = source.limits.map((limit) => usageWindow(limit, now))
  return {
    ...base,
    ...(windows.length > 0 ? { windows } : {}),
    ...(source.checkedAt === undefined ? {} : { read: ageText(now - source.checkedAt) }),
    ...(source.stale ? { stale: true as const } : {}),
  }
}

/** How old a reading is, in whole minutes passed: "4 min ago", never rounded up. */
function ageText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  return minutes < 1 ? 'under a minute ago' : `${durationText(minutes * 60_000)} ago`
}

function usageWindow(limit: ProviderLimit, now: number): UsageWindow {
  if (limit.valueLabel !== undefined) return { name: limit.label, value: limit.valueLabel }
  return {
    name: limit.label,
    used_percent: Math.round(limit.usedPercent),
    ...(limit.windowMinutes === undefined
      ? {}
      : { window: durationText(limit.windowMinutes * 60_000) }),
    ...(limit.resetsAt === undefined
      ? {}
      : limit.resetsAt <= now
        ? { resets_in: 'reset since this reading' }
        : {
            resets_in: durationText(limit.resetsAt - now),
            resets_at: new Date(limit.resetsAt).toISOString(),
          }),
  }
}

/**
 * The pool's choice for new work, unless its last sign-in check found it signed
 * out or it is at or nearly at a limit (the pool ranks by reset, not by room).
 */
function recommendedAccount(entry: UsageLimitsProvider, now: number): PoolAccount | undefined {
  if (entry.pool.accounts.length < 2 || entry.pool.recommended === undefined) return undefined
  if (entry.held.get(entry.pool.recommended)?.signedIn === false) return undefined
  const account = entry.pool.accounts.find(
    (candidate) => candidate.accountId === entry.pool.recommended,
  )
  if (!account) return undefined
  const room = accountRoom(account, now)
  return room === 'full' || room === 'nearly_full' ? undefined : account
}
