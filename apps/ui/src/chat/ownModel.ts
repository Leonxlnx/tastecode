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
import { parseSourceId, sameSource } from '../engine/core/sources'
import { sessionSourcePresentation } from '../engine/lib/provider-presentation'
import { modelById, modelKey, parseModelKey, type Entry } from '../models'
import { runs } from './outgoing'

/** The picker's key for a chat's model that its agent doesn't list (`pickerModel` gives
    null): the chat's own, under the agent as it is known now. */
export function ownModelKey(agent: AgentId, model: string): string | null {
  if (!agent) return null
  const known = agentsNow().agents.find((one) => one.id === agent || sameSource(one.id, agent))
  return modelKey(known?.id ?? agent, model)
}

/**
 * The proper name of a chat's agent when this build doesn't offer its provider (an OpenCode
 * chat from an older profile in the release edition): the agents' state says which providers
 * the build offers. Undefined when it is offered, or when the host can't say.
 */
export function notInBuild(agent: AgentId, offered: readonly string[] | undefined) {
  const ref = parseSourceId(agent)
  if (!offered || !ref || offered.includes(ref.provider)) return undefined
  try {
    return sessionSourcePresentation(ref.provider, ref.agent).label
  } catch {
    // A provider this window has no name for: its id.
    return ref.agent ?? ref.provider
  }
}

/** A chat box's model by its key: as `modelById` has it, except that a key whose agent is
    known but doesn't list it stays that agent's (never another agent's model), and one whose
    agent this build doesn't offer stays that agent's under its proper name. */
export function ownModel(id: string): Entry {
  const entry = modelById(id)
  if (entry.id === id) return entry
  const parsed = parseModelKey(id)
  const { agents, complete, offered } = agentsNow()
  const agent = parsed
    ? agents.find((one) => one.id === parsed.agent || sameSource(one.id, parsed.agent))
    : undefined
  const withheld = parsed && !agent ? notInBuild(parsed.agent, offered) : undefined
  if (complete && parsed && withheld)
    return {
      id,
      model: parsed.model,
      name: parsed.model || PROVIDER_DEFAULT.name,
      efforts: [],
      provider: {
        id: parsed.agent,
        name: withheld,
        logo: logoFor({ id: parsed.agent }),
        models: [],
      },
    }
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
