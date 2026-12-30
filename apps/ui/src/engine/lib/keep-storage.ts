/**
 * The browser writes the window's storage to the disk when it likes: seconds after a change, and
 * up to a minute after when there were several. The app ended by force before that starts with
 * what the storage held then: a sent message is one that was never sent, a side chat an ordinary
 * chat, a draft gone. In a browser instead of the desktop there is nothing to ask.
 */
export function keepStorage() {
  try {
    ;(globalThis as { harness?: { keepStorage?: () => void } }).harness?.keepStorage?.()
  } catch {
    // The desktop is closing.
  }
}

/** What is typed changes with every key: it is on the disk at most this much later. */
export const KEPT_WITHIN_MS = 1_000
let soon: ReturnType<typeof setTimeout> | undefined

export function keepStorageSoon() {
  soon ??= setTimeout(() => {
    soon = undefined
    keepStorage()
  }, KEPT_WITHIN_MS)
}
