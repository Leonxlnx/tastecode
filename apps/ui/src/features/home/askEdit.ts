/**
 * Settings › Appearance asks for the headline's editor, which is on New chat itself (HomeFace.tsx): the
 * shell brings that page up, and the headline there takes the ask, once.
 */
const asks = new EventTarget()
let wanted = false

export function askHomeEdit() {
  wanted = true
  asks.dispatchEvent(new Event('edit'))
}

export function takeHomeEdit(): boolean {
  const was = wanted
  wanted = false
  return was
}

export function onHomeEditAsk(answer: () => void) {
  asks.addEventListener('edit', answer)
  return () => asks.removeEventListener('edit', answer)
}
