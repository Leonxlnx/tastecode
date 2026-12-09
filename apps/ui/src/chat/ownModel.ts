/**
 * A chat's own model for its box (Composer.tsx), also when the chat's agent doesn't list it
 * now: an agent that is signed out lists no models, and an old chat can name a model its agent
 * no longer offers. `modelById` then gives another agent's model (the right start for a new
 * chat), and the box showed that model and would have moved the chat to its agent with the
 * next message. Here such a chat keeps its own: the model named by its id under the chat's
 * agent, listed by no one, so the box says why it can't send (as 0.5.1 did) until you pick
 * another model yourself.
 */
import type { AgentId } from '@yolren/contracts'
import { agentsNow, logoFor } from '../agents'
import { PROVIDER_DEFAULT } from '../engine/agents/words'
import { sameSource } from '../engine/core/sources'
import { modelById, modelKey, parseModelKey, type Entry } from '../models'
import { runs } from './outgoing'

/** The picker's key for a chat's model that its agent doesn't list (`pickerModel` gives
    null): the chat's own, under the agent as it is known now. */
export function ownModelKey(agent: AgentId, model: string): string | null {
  if (!agent) return null
  const known = agentsNow().agents.find((one) => one.id === agent || sameSource(one.id, agent))
  return modelKey(known?.id ?? agent, model)
}

/** A chat box's model by its key: as `modelById` has it, except that a key whose agent is
    known but doesn't list it stays that agent's (never another agent's model). */
export function ownModel(id: string): Entry {
  const entry = modelById(id)
  if (entry.id === id) return entry
  const parsed = parseModelKey(id)
  const { agents, complete } = agentsNow()
  const agent = parsed
    ? agents.find((one) => one.id === parsed.agent || sameSource(one.id, parsed.agent))
    : undefined
  if (!complete || !parsed || !agent) return entry
  return {
    id,
    model: parsed.model,
    name: parsed.model || PROVIDER_DEFAULT.name,
    efforts: [],
    provider: { id: agent.id, name: agent.name, logo: logoFor(agent), models: [] },
  }
}

/** The agent that runs a chat box's model, as `runs` has it, but only for that very model: a
    key no agent lists runs nowhere (`runs` would give the default model's agent). */
export function ownRuns(id: string): ReturnType<typeof runs> {
  const run = runs(id)
  return run && modelKey(run.agent, run.model) === id ? run : null
}
