/** The most characters of it that are kept and sent: one line on a wide window. */
export const SAID_LINE_MOST = 180

/** Only so much of a long answer is read for it, at its beginning and at its end. */
const READ_MOST = 4000
/** A first line shorter than this ("Done.") says too little when there is another. */
const SHORT = 12

/**
 * What an agent said, as one short line of plain text that can be read alone. An answer begins with
 * its outcome and ends with details, so it is the first sentence; only a question at the end comes
 * before it, since that is what you are asked. A line that only announces what follows it (with a
 * colon) is passed over.
 */
export function saidLine(text: string): string | undefined {
  const long = text.length > READ_MOST
  const first = prose(long ? text.slice(0, READ_MOST) : text)
  // A cut text starts in the middle of a line, and perhaps of a code block.
  const last = (long ? prose(text.slice(-READ_MOST), true) : first).at(-1)
  const whole = first.filter((line) => !line.endsWith(':'))
  const said = last?.endsWith('?')
    ? last
    : (whole.find((line) => line.length >= SHORT) ?? whole[0] ?? last)
  return said === undefined ? undefined : short(said)
}

/** Its lines of prose. Code, tables and headings are no sentence to read alone. */
function prose(text: string, cut = false): string[] {
  let fenced = false
  const found: string[] = []
  for (const line of text.split(/\r?\n/).slice(cut ? 1 : 0)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced || /^\s*(#{1,6}\s|\||([-*_]\s*){3,}$|\[[^\]]+\]:\s)/.test(line)) continue
    const plain = plainText(line)
    if (/[\p{L}\p{N}]/u.test(plain)) found.push(plain)
  }
  return found
}

function short(line: string): string {
  if (line.length <= SAID_LINE_MOST) return line
  const cut = line.slice(0, SAID_LINE_MOST - 1)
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
