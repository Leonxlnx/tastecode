/**
 * Reads the plan limits of every signed-in account while a page shows them: once as it opens (the
 * server answers with fresh values it already has, and fills in what is missing or old), and once
 * more after each reset, as what was read before it says nothing any more.
 */
import { useEffect, useRef } from 'react'
import type { Agent } from '@yolren/contracts'
import { readLimits } from '../agents'
import { accountCanReadLimits, lastReset } from '../engine/agents/limits'

export function useFreshLimits(agents: readonly Agent[], complete: boolean, now: number) {
  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (!complete) return
    for (const agent of agents) {
      for (const account of agent.accounts) {
        if (!accountCanReadLimits(agent, account)) continue
        const key = [agent.id, account.id, lastReset(account, now)].join('\u0000')
        if (asked.current.has(key)) continue
        asked.current.add(key)
        readLimits(agent.id, account.id)
      }
    }
  }, [complete, agents, now])
}
