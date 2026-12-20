import type { PowerSaveBlocker } from 'electron'

/**
 * How long the block outlives the last running chat, so a queued next turn
 * does not release it and take it again.
 */
export const KEEP_AWAKE_RELEASE_GRACE_MS = 60_000

/**
 * How long a working count holds the block without a report. A live page
 * repeats its count every few minutes while agents work, so this only ends the
 * block of a page that stopped reporting (hung, or its count never corrected)
 * instead of keeping the computer up for good; the next report takes it again.
 */
export const KEEP_AWAKE_MAX_UNCHANGED_MS = 2 * 60 * 60_000

export type SleepBlocker = Pick<PowerSaveBlocker, 'start' | 'stop' | 'isStarted'>

export interface KeepAwake {
  /** The main window's page reported this many chats whose agent works. */
  update(runningChats: number): void
  /** The page that reported is gone (crashed, closed or replaced): its count no longer holds. */
  pageGone(): void
  /** Quit: release now and ignore any later report. */
  dispose(): void
}

/**
 * Keeps the computer from suspending while an agent works, so a turn left
 * running is not cut off by idle sleep. Only 'prevent-app-suspension': the
 * screen may still turn off.
 */
export function createKeepAwake(
  blocker: SleepBlocker,
  {
    graceMs = KEEP_AWAKE_RELEASE_GRACE_MS,
    maxUnchangedMs = KEEP_AWAKE_MAX_UNCHANGED_MS,
  }: { graceMs?: number; maxUnchangedMs?: number } = {},
): KeepAwake {
  let block: number | undefined
  let release: ReturnType<typeof setTimeout> | undefined
  let unchanged: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const stop = () => {
    clearTimeout(release)
    release = undefined
    if (block === undefined) return
    if (blocker.isStarted(block)) blocker.stop(block)
    block = undefined
  }

  const update = (runningChats: number) => {
    if (disposed) return
    clearTimeout(unchanged)
    unchanged = undefined
    if (runningChats > 0) {
      clearTimeout(release)
      release = undefined
      block ??= blocker.start('prevent-app-suspension')
      unchanged = setTimeout(stop, maxUnchangedMs)
      return
    }
    if (block !== undefined && release === undefined) release = setTimeout(stop, graceMs)
  }

  return {
    update,
    pageGone: () => update(0),
    dispose: () => {
      disposed = true
      clearTimeout(unchanged)
      unchanged = undefined
      stop()
    },
  }
}
