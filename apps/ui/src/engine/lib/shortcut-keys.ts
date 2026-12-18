/**
 * TasteCode's helpers for the shell's global keys (pages/NewDesign.tsx), kept out of the
 * designer's file so they can be tested on their own.
 */

/**
 * Whether a Ctrl+Alt press types a character rather than meaning a shortcut. On Windows and
 * Linux AltGr arrives as Ctrl+Alt: AltGr+E is € on German layouts, AltGr+Q is @. Such a press
 * types a character other than its key's own letter. macOS turns every ⌥ letter into another
 * character (⌥B is ∫), so there the ⌥⌘ shortcuts are matched by their code and this is false.
 */
export function typesCharacter(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'altKey'>,
  mac: boolean,
): boolean {
  if (mac || !e.altKey || e.key.length !== 1) return false
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1]
  return letter === undefined || e.key.toLowerCase() !== letter.toLowerCase()
}
