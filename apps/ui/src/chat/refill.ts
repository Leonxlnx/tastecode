import { insertInField } from '../features/composer/insert'

/**
 * Edit as a new message (items.tsx), where the chat can't go back to before a message of
 * yours: its words go in the chat box, in place of what's there, as if typed, so the box's
 * own undo brings back what it held. Nothing is sent; the caret ends after the words.
 */
export function refill(from: Element | null, text: string): boolean {
  const field = from?.closest('.yl-thread')?.querySelector<HTMLElement>('.yl-chat__field')
  if (!field) return false
  insertInField(field, text, 'replace')
  return true
}

/** Puts words in a chat box as if typed, after what is there already. */
export function addWords(field: HTMLElement, text: string) {
  insertInField(field, field.textContent?.trim() ? `\n\n${text}` : text, 'append')
}
