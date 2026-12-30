/**
 * The browser writes the window's storage to the disk when it likes, up to a minute later: what
 * was written since is gone when the app is ended by force, or the power goes. This asks for it
 * within two seconds, once for all that was written in it (a draft is written with every letter).
 */
const WITHIN_MS = 2_000
let timer: ReturnType<typeof setTimeout> | undefined

export function keepStorage() {
  const { harness } = globalThis as { harness?: { keepStorage?: () => void } }
  if (!harness?.keepStorage || timer !== undefined) return
  timer = setTimeout(() => {
    timer = undefined
    harness.keepStorage!()
  }, WITHIN_MS)
}
