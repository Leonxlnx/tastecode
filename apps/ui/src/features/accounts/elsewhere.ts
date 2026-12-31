/**
 * The accounts of the other agents a chat can go on in: what the menus of accounts list after those of
 * the chat's own agent, and what picking one of them changes in the chat. As a model of another agent
 * does in the model picker, it moves the chat there with the next message.
 */
import { useMemo } from 'react'
import type { Agent, AgentAccount, AgentId, ChatSetup } from '@yolren/contracts'
import { useAgents } from '../../agents'
import { atLimit } from '../../chat/accountRoom'
import { pickerModel, runnableMode } from '../../chat/outgoing'
import { parseSourceId, sameSource } from '../../engine/core/sources'
import { carryEffort, modelById, modelKey, startsOn, usable } from '../../models'
import { tierFor } from '../agentset/fast'

/** An agent with those of its accounts that can be picked. */
export type Elsewhere = { agent: Agent; accounts: AgentAccount[] }

/** The accounts of an agent that work can go to. One whose tool can't say whether it is signed in
    counts, where the agent runs at all; one that takes no accounts goes by the one it has. */
export const pickable = (agent: Agent): AgentAccount[] =>
  agent.can?.accounts === false
    ? agent.accounts.filter((one) => one.id === agent.active && one.signedIn !== false)
    : agent.accounts.filter(
        (one) => one.signedIn === true || (one.builtIn && one.signedIn !== false),
      )

export function elsewhereOf(
  agents: Agent[],
  known: boolean,
  complete: boolean,
  own: AgentId | undefined,
  /** For a chat that is there already: it can't move to an API connection. */
  moves: boolean,
): Elsewhere[] {
  return usable(agents, known, complete).flatMap((provider) => {
    if (own && sameSource(provider.id, own)) return []
    if (moves && parseSourceId(provider.id)?.connectionId) return []
    const agent = agents.find((one) => one.id === provider.id)
    const accounts = agent ? pickable(agent) : []
    return agent && accounts.length > 0 ? [{ agent, accounts }] : []
  })
}

/** Every other agent you can use now, in the agents' order, each with its accounts: for a chat that
    `moves` there, or a new one that starts there. */
export function useElsewhere(own: AgentId | undefined, moves: boolean): Elsewhere[] {
  const { agents, known, complete } = useAgents()
  return useMemo(
    () => elsewhereOf(agents, known, complete, own, moves),
    [agents, known, complete, own, moves],
  )
}

/** The model an agent goes on with when one of its accounts is picked. */
export function modelThere(agent: Agent) {
  const [provider] = usable([agent], true)
  return provider && startsOn(provider)
}

/** The first account with room, over all the other agents. */
export function roomThere(others: readonly Elsewhere[]) {
  for (const { agent, accounts } of others) {
    const ready = accounts.filter((one) => !atLimit(one) && one.standing !== 'off')
    const account = ready.find((one) => one.id === agent.active) ?? ready[0]
    if (account) return { agent, account }
  }
  return undefined
}

/** What a chat's setup becomes on an account of another agent: that agent's model, with the effort and
    the permissions the chat has now, as far as that agent has them. `on`: the agent the chat is on
    still, whose own model it goes back to. */
export function setupThere(
  chat: string,
  now: ChatSetup,
  agent: Agent,
  account: string,
  on?: AgentId,
): Partial<ChatSetup> | undefined {
  if (on && sameSource(agent.id, on)) return { agent: agent.id, account }
  const model = modelThere(agent)
  if (!model) return undefined
  const from = pickerModel(now.agent, now.model) ?? modelKey(now.agent, now.model)
  return {
    agent: agent.id,
    model: model.model,
    effort: now.effort
      ? carryEffort(now.effort, modelById(from), model, chat)
      : (model.effort ?? ''),
    mode: runnableMode(agent.id, now.mode),
    account,
    ...(now.questions === false ? { questions: false } : {}),
    ...(now.wait === undefined ? {} : { wait: now.wait }),
    ...tierFor(model.id),
  }
}
