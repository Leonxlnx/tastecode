/**
 * Whether the window is in front of you. The desktop shell knows it best: while a web page in it
 * (a Browser tab) has the focus this page's own `document.hasFocus()` is false, and behind the
 * lock screen it stays true (apps/desktop/src/window-front.ts). In a browser, and in the side
 * chat's own window, the page's word counts.
 */
let said: boolean | undefined
const listeners = new Set<() => void>()

window.yolren?.notifications?.onFront((front) => {
  if (said === front) return
  said = front
  if (front) for (const listener of listeners) listener()
})
window.addEventListener('focus', () => {
  if (inFront()) for (const listener of listeners) listener()
})

export const inFront = (): boolean => said ?? document.hasFocus()

/** Called each time the window comes to the front. */
export function onFront(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
