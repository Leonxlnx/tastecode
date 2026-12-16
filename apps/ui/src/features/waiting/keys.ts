/**
 * The key that brings up Waiting (Waiting.tsx), or closes it when it's up: Ctrl+Shift+A, ⇧⌘A on
 * a Mac. Ctrl+I, Sable's key for its overview, is Chat info's here (RightPanel.tsx).
 */
const MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

export const WAITING_KEYS = MAC ? '⇧⌘A' : 'Ctrl Shift A'

export function isWaitingKey(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
) {
  const primary = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  return primary && e.shiftKey && !e.altKey && (e.code === 'KeyA' || e.key.toLowerCase() === 'a')
}
