/**
 * Edit as a new message (items.tsx), where the chat can't go back to before a message of
 * yours: its words go in the chat box, in place of what's there, as if typed, so the box's
 * own undo brings back what it held. Nothing is sent; the caret ends after the words.
 */
export function refill(from: Element | null, text: string): boolean {
  const field = from?.closest('.yl-thread')?.querySelector<HTMLElement>('.yl-chat__field')
  if (!field) return false
  type(field, text, false)
  return true
}

/** Puts words in a chat box as if typed, after what is there already. */
export function addWords(field: HTMLElement, text: string) {
  type(field, field.textContent?.trim() ? `\n\n${text}` : text, true)
}

function type(field: HTMLElement, text: string, after: boolean) {
  field.focus({ preventScroll: true })
  const all = document.createRange()
  all.selectNodeContents(field)
  if (after) all.collapse(false)
  const selection = getSelection()
  selection?.removeAllRanges()
  selection?.addRange(all)
  // Typing it is the only way the field's undo keeps what was there.
  if (!document.execCommand('insertText', false, text)) {
    field.textContent = after ? `${field.textContent ?? ''}${text}` : text
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
}
