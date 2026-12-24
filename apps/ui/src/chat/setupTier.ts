/**
 * Resolves the active service tier (Fast or a mode beside the effort such as Ultracode) for a
 * chat setup when the caller didn't name one explicitly. Kept free of side-effectful imports
 * (`agents.ts` subscribes to `host` on load); `tierResolver.ts` registers the live resolver when
 * the agents module is loaded.
 */
import type { ChatSetup } from '@yolren/contracts'

export type TierResolver = (setup: ChatSetup) => ChatSetup

let resolver: TierResolver | null = null

/** Registers the live tier resolver (called by `tierResolver.ts`). */
export function setTierResolver(next: TierResolver | null) {
  resolver = next
}

/** Adds the active tier for `setup.agent` + `setup.model` when `setup.tier` is not set. */
export function withTier(setup: ChatSetup): ChatSetup {
  if (setup.tier !== undefined || !setup.agent || !resolver) return setup
  return resolver(setup)
}
