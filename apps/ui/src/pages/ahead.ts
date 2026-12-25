import { lazy, type ComponentType } from 'react'

/** Long enough for the window to have come up and its chats to be there. */
const AFTER_MS = 3000

type Load = () => Promise<unknown>
const parts: Load[] = []

/**
 * React.lazy for a part that is opened often (a page, a tool): `loadAhead` has its code before it
 * is opened, and it is then drawn in the same step as the place it stands in. React.lazy alone
 * draws nothing first, also with the code there, and React keeps that nothing for 300 ms.
 */
// `any`, as React.lazy has it: a part may ask for any props.
export function early<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  let had: { default: T } | undefined
  const get = async () => (had = await load())
  parts.push(get)
  return lazy(() => {
    const part = had
    if (!part) return get()
    // Answers as it is asked: React takes that as a part that was there.
    // oxlint-disable-next-line unicorn/no-thenable -- only React.lazy gets it, nothing awaits it
    const now = { then: (use: (part: { default: T }) => void) => use(part) }
    return now as unknown as Promise<{ default: T }>
  })
}

/**
 * Loads the `early` parts one after another, each only while there is nothing else to do. Gives
 * back what stops it.
 */
export function loadAhead(list: readonly Load[] = parts, after = AFTER_MS) {
  let at = 0
  let over = false
  const next = () => {
    const part = over ? undefined : list[at++]
    // One that can't be had now is asked for again when it is opened.
    if (part) void part().then(rest, rest)
  }
  const rest = () => {
    if (over || at >= list.length) return
    if (typeof requestIdleCallback === 'function') requestIdleCallback(next)
    else setTimeout(next, 50)
  }
  const timer = setTimeout(rest, after)
  return () => {
    over = true
    clearTimeout(timer)
  }
}
