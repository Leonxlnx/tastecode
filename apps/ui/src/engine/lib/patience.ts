/** The longest stretch counted at once. */
const STEP_MS = 15_000
/** A timer this much over its time says that the window stood still, or had no turn on the processor. */
const LATE_MS = 500
/** How long is waited once more then: what has arrived meanwhile is read in that time. */
export const LAST_LOOK_MS = 1_000

/**
 * A `setTimeout` for giving up on an answer. Gives the way to call it off.
 *
 * A plain timer also counts the time in which this window did not run: the computer slept, or its
 * processor was full. It then runs out at once, and often before the answer that waits in the
 * socket is read. Here a stretch counts for its own length however late it ends, and one that
 * ends late is never the last.
 */
export function patience(ms: number, giveUp: () => void): () => void {
  let left = ms
  let timer: ReturnType<typeof setTimeout> | undefined
  const step = () => {
    const part = Math.min(left, STEP_MS)
    const due = performance.now() + part
    timer = setTimeout(() => {
      left -= part
      if (left <= 0 && performance.now() - due > LATE_MS) left = Math.min(ms, LAST_LOOK_MS)
      if (left > 0) step()
      else giveUp()
    }, part)
  }
  step()
  return () => clearTimeout(timer)
}
