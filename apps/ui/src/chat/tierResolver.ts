/**
 * Registers the live Fast / effort-mode tier resolver with `setupTier.ts`. Imported by modules
 * that already load `agents.ts` (such as `ErrorActions.tsx`, `resumeWatch.ts`, `panel/Info.tsx`)
 * so every follow-up sender and `store.sendMessage` inherits the active tier without pulling
 * `agents.ts` into lightweight host-free unit tests.
 */
import type { ChatSetup } from '@yolren/contracts'
import { agentsNow } from '../agents'
import { sameSource } from '../engine/core/sources'
import { tierFor } from '../features/agentset/fast'
import { modelKey } from '../models'
import { setTierResolver } from './setupTier'

export function resolveSetupTier(setup: ChatSetup): ChatSetup {
  if (!setup.agent) return setup
  const agent = agentsNow().agents.find(
    (one) => one.id === setup.agent || sameSource(one.id, setup.agent),
  )
  const agentId = agent?.id ?? setup.agent
  const modelId =
    setup.model || (agent?.models?.find((one) => one.default) ?? agent?.models?.[0])?.id || ''
  if (!modelId) return setup
  const tiers = agent?.models?.find((one) => one.id === modelId)?.tiers ?? []
  // A chat's setup has the tier it ran on last. One the switches choose is theirs to say, so a
  // follow-up is not sent on Fast after Fast was turned off.
  if (setup.tier !== undefined && !tiers.some((one) => one.id === setup.tier)) return setup
  const { tier: _last, ...rest } = setup
  return { ...rest, ...tierFor(modelKey(agentId, modelId)) }
}

setTierResolver(resolveSetupTier)
