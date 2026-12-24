/**
 * The notes of GitHub's Markdown: a quote whose first line says what it is (`> [!WARNING]`).
 * Pure (Markdown.tsx reads them, MarkdownNote.tsx draws them).
 */
export type NoteKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'

const MARK = /^\s*\[!(note|tip|important|warning|caution)\]\s*(.*)$/i

/** What a quote's lines are a note of, and the lines without its mark; null for a quote.
    Agents also put the words right behind the mark, where GitHub wants a line of their own. */
export function noteIn(lines: readonly string[]): { note: NoteKind; body: string[] } | null {
  const mark = MARK.exec(lines[0] ?? '')
  if (!mark) return null
  const rest = lines.slice(1)
  return {
    note: mark[1]!.toLowerCase() as NoteKind,
    body: mark[2]!.trim() ? [mark[2]!, ...rest] : rest,
  }
}

const OPEN_MARK = /^\s{0,3}>\s?\[(?:![a-z]*)?$/i

/** Text still arriving, without the mark it has only half of at its end (`> [!WAR`): it would
    show as a quote's words and turn into a note a moment later. */
export function holdOpenNote(text: string): string {
  const line = text.lastIndexOf('\n') + 1
  return OPEN_MARK.test(text.slice(line)) ? text.slice(0, line) : text
}
