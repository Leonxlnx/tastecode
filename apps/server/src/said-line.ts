/** The most characters of it that are kept and sent: one line on a wide window. */
export const SAID_LINE_MOST = 180

/** Only the end of a long answer is read for it. */
const READ_MOST = 4000

/**
 * What an agent said, as one short line of plain text: its last line of prose, without Markdown's
 * signs. Code, tables and headings are no sentence to read alone, so they are passed over.
 */
export function saidLine(text: string): string | undefined {
  const end = text.length > READ_MOST ? text.slice(-READ_MOST) : text
  let fenced = false
  let last: string | undefined
  const lines = end.split(/\r?\n/)
  // A cut text starts in the middle of a line, and perhaps of a code block.
  if (text.length > READ_MOST) lines.shift()
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced || /^\s*(#{1,6}\s|\||([-*_]\s*){3,}$|\[[^\]]+\]:\s)/.test(line)) continue
    const plain = plainText(line)
    if (/[\p{L}\p{N}]/u.test(plain)) last = plain
  }
  if (last === undefined) return undefined
  if (last.length <= SAID_LINE_MOST) return last
  const cut = last.slice(0, SAID_LINE_MOST - 1)
  // Whole words, and never half of a surrogate pair.
  const space = cut.lastIndexOf(' ')
  const whole = space > SAID_LINE_MOST / 2 ? cut.slice(0, space) : cut
  return `${whole.replace(/[\uD800-\uDBFF]$/, '').replace(/[\s,;:]+$/, '')}…`
}

function plainText(line: string): string {
  return line
    .replace(/^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)\*(?!\w)/g, '$1$2')
    .replace(/(^|\W)_(?=\S)([^_]+?)_(?!\w)/g, '$1$2')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}
