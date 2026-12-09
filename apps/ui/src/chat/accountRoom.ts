/**
 * The other account a failed chat could carry on in (the failed-turn row, ErrorActions.tsx).
 * Read from what the window already holds about the agent's accounts (`agents.state`), never
 * asked anew: offered only when the chat's own account is full by those readings and another
 * account of the same agent is signed in with room. A failure the readings don't explain
 * offers nothing here, so the row never claims a cause it can't see.
 */
import type { Agent, AgentAccount, AgentId } from '@yolren/contracts'
import { sameSource } from '../engine/core/sources'

/** Full by the readings: its short window (`held`) or its week (`spent`). */
const FULL = new Set(['held', 'spent'])

export function roomElsewhere(
  agents: readonly Agent[],
  chatAgent: AgentId,
  /** The account the chat runs as (`ChatInfo.account`); none: the agent's account in use. */
  chatAccount: string | undefined,
): { agent: Agent; account: AgentAccount } | undefined {
  const agent = agents.find((one) => one.id === chatAgent || sameSource(one.id, chatAgent))
  if (!agent || agent.accounts.length < 2) return undefined
  const own = chatAccount ?? agent.active
  const mine = agent.accounts.find((account) => account.id === own)
  if (!mine || !FULL.has(mine.standing)) return undefined
  const room = (account: AgentAccount) =>
    account.id !== mine.id && account.signedIn === true && account.standing === 'ready'
  // The account in use first, where it has room; else the first in the agent's order.
  const active = agent.accounts.find((account) => account.id === agent.active)
  const account = active && room(active) ? active : agent.accounts.find(room)
  return account ? { agent, account } : undefined
}
