/**
 * The order the agents stand in wherever they are listed: those that can work, then those that
 * wait for a sign-in, then those that aren't installed; within each, the server's own order.
 *
 * While what an agent is like is still being read, it stands where it was known to stand last,
 * the launch before included, and before the first full roster nobody moves: the answers come in
 * one by one, and a list that took each of them at once would jump several times under the pointer.
 */
import type { Agent } from '@yolren/contracts'
import { needsSignIn } from '../../settings/problem'

const READY = 0
const SIGNED_OUT = 1
const MISSING = 2
const PLACES = [READY, SIGNED_OUT, MISSING]

const KEY = 'yolren.agents.places'

/** Where an agent belongs; undefined while that isn't known. */
function placeOf(agent: Agent): number | undefined {
  if (agent.installed === false) return MISSING
  if (agent.installed === null) return undefined
  if (agent.problem) return SIGNED_OUT
  const account = agent.accounts.find((one) => one.id === agent.active)
  if (!account) return undefined
  if (needsSignIn(account)) return SIGNED_OUT
  return account.signedIn === null ? undefined : READY
}

function kept(): Map<string, number> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (saved && typeof saved === 'object')
      return new Map(Object.entries(saved).filter(([, place]) => PLACES.includes(place)))
  } catch {}
  return new Map()
}

/** Puts each list of agents it is given in order. Holds what it knew, so one per window. */
export function agentOrder(): (agents: Agent[], complete: boolean) => Agent[] {
  let known: Map<string, number> | undefined
  return (agents, complete) => {
    const places = (known ??= kept())
    if (complete) {
      let moved = false
      for (const agent of agents) {
        const place = placeOf(agent)
        if (place === undefined || places.get(agent.id) === place) continue
        places.set(agent.id, place)
        moved = true
      }
      if (moved)
        try {
          localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(places)))
        } catch {}
    }
    const at = (agent: Agent) => places.get(agent.id) ?? READY
    // In order already: the same list, since what is worked out from it is kept by the list.
    return agents.every((agent, i) => i === 0 || at(agents[i - 1]!) <= at(agent))
      ? agents
      : [...agents].sort((a, b) => at(a) - at(b))
  }
}
