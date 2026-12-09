/**
 * What the engine's `mcp` and `skills` services share: which agents keep servers and skills
 * of their own, and the lease that keeps the server watching one agent's list for a folder
 * while the window shows it.
 */
import type { ToolAgent } from '@yolren/contracts'
import type { ProviderId } from '../core/dev'
import type { Connection, RosterStore } from '../core/types'

/**
 * The server's installed agents, in its order. One of an agent's own agents and an API
 * connection are left out: their servers and skills are their provider's.
 */
export function toolAgents(roster: RosterStore): ToolAgent[] {
  return roster
    .sources()
    .filter(
      (source) =>
        source.ref.agent === undefined &&
        source.ref.connectionId === undefined &&
        source.installed === true,
    )
    .map((source) => ({ id: source.id, name: source.name }))
}

/** The provider the server knows an agent by. */
export const providerOf = (roster: RosterStore, agent: string): ProviderId | undefined =>
  roster.source(agent)?.ref.provider

/** How often the lease is renewed; the server lets one go a while after this. */
export const LEASE_MS = 30_000

/**
 * Keeps the server watching one agent's list for a folder (`providers.watch`), so a change
 * made outside TasteCode reaches the window as a push. Reading the list starts the watch;
 * this renews it every 30 s and when the line comes back, until it's let go (as the classic
 * client's `useProviderWatch`).
 */
export function createLease(connection: Connection, target: 'mcp' | 'skills') {
  let place: { provider: ProviderId; projectPath: string } | undefined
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
    hold(next: { provider: ProviderId; projectPath: string } | undefined) {
      if (next?.provider === place?.provider && next?.projectPath === place?.projectPath) return
      place = next
      clearInterval(timer)
      timer = next ? setInterval(renew, LEASE_MS) : undefined
    },
  }
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
