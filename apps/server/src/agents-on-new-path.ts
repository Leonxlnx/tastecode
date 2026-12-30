import type { ProviderStatus } from '@harness/contracts'

/** Whether agents are there now that a window was not told of: one more, or another version of
    one. For the agents that share an entry its version says their names. Nothing is news before
    the first listing. */
export const newAgents = (told: readonly ProviderStatus[], now: readonly ProviderStatus[]) =>
  told.length > 0 &&
  now.some((one) => {
    const before = told.find((entry) => entry.id === one.id)
    if (!before || before.installed !== one.installed) return true
    return (
      before.version !== undefined && one.version !== undefined && before.version !== one.version
    )
  })

/**
 * PATH got new folders after a window may have listed the agents: looks again, and says so only
 * where that found something. Listing the agents again reads the models of each one.
 */
export async function agentsOnNewPath(deps: {
  look(): Promise<ProviderStatus[]>
  /** Forgets which commands were found, and which were not. */
  forget(): void
  /** What a window was told last; empty before the first listing. */
  told(): readonly ProviderStatus[]
  changed(): void
}): Promise<void> {
  // One under way may have looked before the folders were known.
  await deps.look()
  deps.forget()
  const now = await deps.look()
  if (newAgents(deps.told(), now)) deps.changed()
}
