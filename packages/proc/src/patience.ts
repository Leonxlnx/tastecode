/** The longest stretch counted at once. */
const STEP_MS = 1_000
/** A timer this much over its time may have run ahead of an answer that is already here. */
const LATE_MS = 20

export type Patience = {
  /** What was waited for has come. */
  end(): void
  /** Starts the whole limit over. */
  refresh(): void
}

/**
 * A `setTimeout` for giving up on another program.
 *
 * A plain timer runs out while this process stands still: on a computer whose processor is full
 * it can wait seconds for its turn, and one that slept wakes up past every limit. Timers then run
 * before the pipes are read, so an answer that had long arrived was thrown away and a healthy
 * program stopped. Here only time counts in which this process was running: a stretch counts
 * for its own length however late it ends, a last one that ends late is waited once more, and
 * what lies in the pipes by then is read before `giveUp`.
 */
export function patience(ms: number, giveUp: () => void): Patience {
  let left = ms
  let again = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let last: ReturnType<typeof setImmediate> | undefined
  const step = () => {
    const part = Math.min(left, STEP_MS)
    const due = performance.now() + part
    timer = setTimeout(() => {
      const over = performance.now() - due
      left -= part
      if (left <= 0 && over > part && !again) {
        again = true
        left = part
      }
      if (left > 0) step()
      else if (over > LATE_MS) last = setImmediate(giveUp)
      else giveUp()
    }, part)
  }
  const end = () => {
    clearTimeout(timer)
    clearImmediate(last)
  }
  step()
  return {
    end,
    refresh: () => {
      end()
      left = ms
      again = false
      step()
    },
  }
}
