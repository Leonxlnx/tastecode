import type { ProviderStatus } from '@harness/contracts'

/** Whether something is there that a window was not told: an agent, or another version of one. For
    the agents that share an entry its version says their names. */
const isNews = (told: readonly ProviderStatus[], now: readonly ProviderStatus[]) =>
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
  const told = deps.told()
  if (told.length > 0 && isNews(told, now)) deps.changed()
}
