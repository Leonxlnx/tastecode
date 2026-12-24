/**
 * The key that brings up Waiting (Waiting.tsx), or closes it when it's up: Ctrl+Shift+A, ⇧⌘A on
 * a Mac. Ctrl+I, Sable's key for its overview, is Chat info's here (RightPanel.tsx).
 */
const MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

export const WAITING_KEYS = MAC ? '⇧⌘A' : 'Ctrl Shift A'

/** The page's own keys (Waiting.tsx), as Settings › Keyboard shortcuts lists them. */
export const WAITING_PAGE_KEYS: [label: string, keys: string][] = [
  ['Next or previous', '↑ ↓'],
  ['Open the chat', '↵'],
  ['Allow, or send your answer', 'A'],
  ['Always allow', MAC ? '⇧A' : 'Shift A'],
  ['Deny', 'D'],
  ['Pick an answer', '1 – 9'],
  ['Skip the question', 'S'],
]

export function isWaitingKey(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
) {
  const primary = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  return primary && e.shiftKey && !e.altKey && (e.code === 'KeyA' || e.key.toLowerCase() === 'a')
}
