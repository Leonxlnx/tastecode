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
  if (setup.tier !== undefined || !setup.agent) return setup
  const agent = agentsNow().agents.find(
    (one) => one.id === setup.agent || sameSource(one.id, setup.agent),
  )
  const agentId = agent?.id ?? setup.agent
  const modelId =
    setup.model || (agent?.models?.find((one) => one.default) ?? agent?.models?.[0])?.id || ''
  if (!modelId) return setup
  const picked = tierFor(modelKey(agentId, modelId))
  return picked.tier ? { ...setup, tier: picked.tier } : setup
}

setTierResolver(resolveSetupTier)
