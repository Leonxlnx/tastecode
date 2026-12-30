/**
 * What the engine's `mcp` and `skills` services share: which agents keep servers and skills
 * of their own, and the lease that keeps the server watching one agent's list for a folder
 * while the window shows it.
 */
import type { ToolAgent } from '@yolren/contracts'
import type { ProviderId } from '../core/dev'
import { DEFAULT_ACCOUNT_ID } from '../core/dev-agents'
import type { Roster } from '../core/roster'
import { parseSourceId, sourceId } from '../core/sources'
import type { Connection, RosterStore } from '../core/types'

/**
 * The server's installed agents, in its order. One of an agent's own agents and an API
 * connection are left out: their servers and skills are their provider's. A provider reached
 * only through its agents (ACP: every agent is one of its own) is listed once, under its own
 * name, after them: its agents' chats load its servers and skills, which were otherwise never
 * offered.
 */
export function toolAgents(roster: RosterStore): ToolAgent[] {
  const sources = roster.sources()
  const own: ToolAgent[] = sources
    .filter(
      (source) =>
        source.ref.agent === undefined &&
        source.ref.connectionId === undefined &&
        source.installed === true,
    )
    .map((source) => ({ id: source.id, name: source.name }))
  const full = roster as Partial<Roster>
  const through: ToolAgent[] = []
  for (const source of sources) {
    const provider = source.ref.provider
    const id = sourceId({ provider })
    if (
      source.ref.agent === undefined ||
      source.installed !== true ||
      roster.source(id) ||
      through.some((one) => one.id === id)
    )
      continue
    through.push({ id, name: full.providerName?.(provider) ?? provider })
  }
  return [...own, ...through]
}

/**
 * The one of `toolAgents` whose servers and skills an agent's chats load: its own, or those of
 * the provider it is reached through. "" for one that is there and has none: nobody else's may
 * stand in for them, or a change made on its page would reach another agent. The first one for
 * an agent that is not there (any more).
 */
export function toolAgentFor(
  roster: RosterStore,
  agents: readonly ToolAgent[],
  asked: string,
): string {
  const has = (id: string) => agents.some((one) => one.id === id)
  if (has(asked)) return asked
  const ref = parseSourceId(asked)
  if (ref?.agent !== undefined && has(ref.provider)) return ref.provider
  return roster.source(asked) ? '' : (agents[0]?.id ?? '')
}

/** The provider the server knows an agent by (`toolAgents` names a provider reached only
    through its agents by the provider itself). */
export const providerOf = (roster: RosterStore, agent: string): ProviderId | undefined => {
  const listed = roster.source(agent)?.ref.provider
  if (listed) return listed
  const ref = parseSourceId(agent)
  return ref && ref.agent === undefined && ref.connectionId === undefined
    ? roster.sources().find((source) => source.ref.provider === ref.provider)?.ref.provider
    : undefined
}

/**
 * The account an agent's own servers and skills are read and changed as: the one asked for,
 * else the one its new chats start on. Undefined: its default account, which the server
 * answers for when a call names none.
 */
export function accountOf(
  roster: RosterStore,
  provider: ProviderId | undefined,
  asked?: string,
): string | undefined {
  return ownAccount(asked || (provider ? roster.activeAccount(provider) : undefined))
}

/** An account as this service keeps it: undefined for the default one. */
export const ownAccount = (account: string | undefined) =>
  account && account !== DEFAULT_ACCOUNT_ID ? account : undefined

/** The account field of a call: none for the default account, as an older server expects. */
export const accountField = (account: string | undefined) => (account ? { accountId: account } : {})

/**
 * Whether a push concerns an account. `pushed` as the push names it: a change push
 * (`mcp.changed`, `skills.changed`) that names none may concern every account's list.
 */
export const pushedFor = (pushed: string | undefined, account: string | undefined) =>
  pushed === undefined || ownAccount(pushed) === account

/** How often the lease is renewed; the server lets one go a while after this. */
export const LEASE_MS = 30_000

/**
 * Keeps the server watching one agent's list for a folder (`providers.watch`), so a change
 * made outside TasteCode reaches the window as a push. Reading the list starts the watch;
 * this renews it every 30 s and when the line comes back, until it's let go (as the classic
 * client's `useProviderWatch`).
 */
export function createLease(connection: Connection, target: 'mcp' | 'skills') {
  /** `accountId`: the account whose own list is watched; absent: the default one. */
  let place: { provider: ProviderId; projectPath: string; accountId?: string } | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let pending = false

  const renew = () => {
    if (!place || pending || connection.state !== 'open') return
    pending = true
    connection
      .request('providers.watch', { ...place, targets: [target] })
      .catch(() => {})
      .finally(() => {
        pending = false
      })
  }
  connection.onState((state) => {
    if (state === 'open') renew()
  })

  return {
    hold(next: { provider: ProviderId; projectPath: string; accountId?: string } | undefined) {
      if (
        next?.provider === place?.provider &&
        next?.projectPath === place?.projectPath &&
        next?.accountId === place?.accountId
      )
        return
      place = next
      clearInterval(timer)
      timer = next ? setInterval(renew, LEASE_MS) : undefined
    },
  }
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
