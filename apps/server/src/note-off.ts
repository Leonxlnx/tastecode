/**
 * Takes a note TasteCode put behind the person's words off again (memory-note.ts,
 * context-note.ts). It is known by the exact texts that open and close it.
 */

/**
 * The person's words of a prompt that carried the note; any other text as it is. A message of
 * pictures alone is nothing but the note, and some agents save a prompt without the blank lines
 * it starts with.
 */
export function withoutNote(text: string, open: string, close: string): string {
  const trimmed = text.trimEnd()
  if (!trimmed.endsWith(close)) return text
  const at = trimmed.lastIndexOf(open)
  if (at !== -1) return text.slice(0, at)
  return trimmed.startsWith(open.trimStart()) ? '' : text
}

/**
 * The name of a chat without the note: an agent that names a chat by its first prompt takes the
 * beginning of it in one line, the note with it.
 */
export function nameWithoutNote(name: string, open: string): string {
  const inAName = open.trim().replace(/\s+/g, ' ')
  for (let at = name.indexOf('<taste'); at !== -1; at = name.indexOf('<taste', at + 1)) {
    const rest = name.slice(at).replace(/…$/, '').trimEnd()
    if (inAName.startsWith(rest) || rest.startsWith(inAName))
      return name.slice(0, at).trimEnd() || 'New session'
  }
  return name
}
