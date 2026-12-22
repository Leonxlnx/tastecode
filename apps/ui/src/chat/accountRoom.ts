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

/** With less than this left of its week, an account would be full again after a turn or two. */
const WEEK_LEFT = 5

/**
 * Where an account stands in line, as the server's own advice for a new chat has it
 * (apps/server/src/account-pool.ts): the one whose week ends soonest goes first, because what
 * it has left is lost then. One with no week to come (billed by use, or its week just started
 * over) follows, and one with next to nothing left of its week is last.
 */
function turnOf(account: AgentAccount, now: number): [late: number, ends: number] {
  const weeks = account.limits.filter(
    (limit) => limit.kind === 'week' && !(limit.resetsAt !== undefined && limit.resetsAt <= now),
  )
  const late = weeks.some((week) => week.percent > 100 - WEEK_LEFT) ? 1 : 0
  return [late, Math.min(...weeks.map((week) => week.resetsAt ?? Infinity))]
}

export function roomElsewhere(
  agents: readonly Agent[],
  chatAgent: AgentId,
  /** The account the chat runs as (`ChatInfo.account`); none: the agent's account in use. */
  chatAccount: string | undefined,
  now = Date.now(),
): { agent: Agent; account: AgentAccount } | undefined {
  const agent = agents.find((one) => one.id === chatAgent || sameSource(one.id, chatAgent))
  if (!agent || agent.accounts.length < 2) return undefined
  const own = chatAccount ?? agent.active
  const mine = agent.accounts.find((account) => account.id === own)
  if (!mine || !FULL.has(mine.standing)) return undefined
  const room = (account: AgentAccount) =>
    account.id !== mine.id && account.signedIn === true && account.standing === 'ready'
  // Between accounts whose turn is the same, the one in use, then the agent's order.
  const [first] = agent.accounts
    .filter(room)
    .map((account) => ({ account, turn: turnOf(account, now) }))
    .sort(
      (a, b) =>
        a.turn[0] - b.turn[0] ||
        (a.turn[1] === b.turn[1] ? 0 : a.turn[1] - b.turn[1]) ||
        Number(b.account.id === agent.active) - Number(a.account.id === agent.active),
    )
  return first ? { agent, account: first.account } : undefined
}
