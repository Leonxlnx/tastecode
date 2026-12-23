/**
 * What is read once at start changes while the app stays open for days: which agents are
 * installed and in which version, the models each one lists, and the newer versions there are.
 * It is read again when the window is looked at, and at a calm interval while it stays in view
 * (a computer that wakes with the window in front sends no focus).
 *
 * Asking often is cheap: the server looks the tools up in process and answers the rest from
 * what it holds, so an agent's tool is started for its models at most every ten minutes, or at
 * once when it changed. What a read brings that is new reaches every window as a push.
 */
import type { Roster } from '../core/roster'
import type { RosterStore } from '../core/types'
import type { SetupService } from './setup'

/** Looked at again: the agents and their models, unless read this recently. */
export const LOOKED_AT_MS = 2 * 60_000
/** Left in view: the same, this far apart. */
export const CALM_MS = 60 * 60_000
/** Newer versions come from the internet, and the server keeps its answer as long. */
export const UPDATES_MS = 60 * 60_000
/** How often the interval is looked at; the clock decides, since timers stop with the computer. */
export const TICK_MS = 5 * 60_000

export type Freshness = {
  /** The window came back into view. */
  looked(): void
  /** Time passed with the window in view. */
  tick(): void
  /** Everything is read again by hand: newer versions are looked for along with it. */
  asked(): void
}

export function createFreshness(deps: {
  roster: RosterStore & Partial<Pick<Roster, 'refresh'>>
  setup: Pick<SetupService, 'refresh' | 'readUpdates'>
  now?: () => number
}): Freshness {
  const { roster, setup } = deps
  const now = deps.now ?? Date.now
  // The roster and the setup service read everything as they start.
  let listedAt = now()
  let updatesAt = now()

  const readAfter = (listsMs: number) => {
    const at = now()
    if (at - listedAt >= listsMs) {
      listedAt = at
      setup.refresh()
      void roster.refresh?.()
    }
    if (at - updatesAt >= UPDATES_MS) {
      updatesAt = at
      setup.readUpdates(false)
    }
  }

  return {
    looked: () => readAfter(LOOKED_AT_MS),
    tick: () => readAfter(CALM_MS),
    asked: () => {
      listedAt = updatesAt = now()
      setup.refresh()
      setup.readUpdates(true)
    },
  }
}
