/**
 * Writes the window's storage to the disk at once, for what must not be a moment old after the
 * app was ended by force: a message the server took would come back as one that was never sent.
 * What is typed goes with `keepStorage.ts`, within two seconds. In a browser instead of the
 * desktop there is nothing to ask.
 */
export function keepStorageNow() {
  try {
    ;(globalThis as { harness?: { keepStorage?: () => void } }).harness?.keepStorage?.()
  } catch {
    // The desktop is closing.
  }
}
