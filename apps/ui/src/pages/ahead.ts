/** Long enough for the window to have come up and its chats to be there. */
const AFTER_MS = 3000

/**
 * Loads parts that open later (a page, a tool), one after another and only while there is nothing
 * else to do: the first time one is opened it then comes in like every other time, instead of
 * after a moment of nothing. Gives back what stops it.
 */
export function loadAhead(parts: readonly (() => Promise<unknown>)[], after = AFTER_MS) {
  let at = 0
  let over = false
  const next = () => {
    const part = over ? undefined : parts[at++]
    // One that can't be had now is asked for again when it is opened.
    if (part) void part().then(rest, rest)
  }
  const rest = () => {
    if (over || at >= parts.length) return
    if (typeof requestIdleCallback === 'function') requestIdleCallback(next)
    else setTimeout(next, 50)
  }
  const timer = setTimeout(rest, after)
  return () => {
    over = true
    clearTimeout(timer)
  }
}
