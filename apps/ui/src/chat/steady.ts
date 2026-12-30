/**
 * The end of a reply that is still arriving, as it will read once it is there (Markdown.tsx,
 * live only). Markdown says what something is after it has begun: `**bo` is two stars until its
 * close comes, `[label](https://…` is a long address that shrinks to a word, a table is a line
 * of pipes until its divider is there. Laid out as they came, those characters were taken back
 * a moment later: a line got shorter, a wrapped address gave its line back, and the text under
 * the reader's eyes moved. So the last line is read ahead: bold, italics, struck words and code
 * that have begun are closed where they stand, a link shows its words while its address comes,
 * and marks that say nothing yet (a lone bullet, the first ticks of a fence, a table's head)
 * wait for what follows them. A table's row comes in whole: cell by cell, each piece of it made
 * its column wider and moved the columns beside it. What it guessed wrong (a star that stays a star) shows as written
 * when the line ends.
 *
 * Only the last line is looked at closely, so the work per arriving piece doesn't grow with the
 * reply; formulas are held by math.ts until they are whole, and stepped over here like code.
 */
import { closesFence, fenceAt } from './fence'
import { plain } from './marks'
import { INLINE_MATH } from './math'
import { signBegun } from './signs'

const FORMULA = new RegExp(INLINE_MATH, 'y')

/** Marks alone on a line, which the next characters give a meaning: a bullet, a number, a
    quote, a heading, a rule, the box of a task, a picture. */
const MARKS_ALONE =
  /^\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)]?|#{1,6}|[-*_]{2,}|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]?\]?|[-*_#>+]+)|!)?\s*$/
/** The first ticks of a fence, or a whole one whose line may still say more. */
const FENCE_BEGUN = /^\s*(?:`{1,2}|~{1,2})$/
/** What stands before a line's words. */
const LEAD = /^\s*(?:(?:>|[-*+]|\d{1,9}[.)]|#{1,6})\s+)*(?:\[[ xX]\]\s+)?/

/** How much may be held back or guessed before the text shows as written: a link's words, its
    address, words in bold, words in italics or struck, code. */
const LABEL_MAX = 120
const ADDRESS_MAX = 2000
const BOLD_MAX = 400
const EM_MAX = 120
const CODE_MAX = 300
/** A line of pipes longer than this is no table's head. */
const HEAD_MAX = 600
/** A row longer than this shows as it comes. */
const ROW_MAX = 400

/** What stands between `<` and `>` that isn't shown as it is written (marks.ts, HTML, and the parts
    that fold): held back until it is there, or what follows says it is none of these. */
const TAGS = ['<br>', '<br/>', '<br />', '<kbd>', '<sub>', '<sup>', '<http://', '<https://'].concat(
  ['<details>', '</details>', '<summary>'],
)
/** Keys and small letters that have begun, and an address: their words show, the marks don't. */
const SMALL_BEGUN = /^<(kbd|sub|sup)>([^<\n]{0,60})(?:<(?:\/[a-z]{0,3})?)?$/
const ADDRESS_BEGUN = /^<(https?:\/\/[^\s<>]+)$/
/** What a folding part is called, up to its close. */
const NAME_BEGUN = /^\s*(?:<details(?:\s[^<>]*)?>\s*)?<summary>(?!.*<\/summary>).{0,200}$/i

/** The chunk's end that may show now; the chunk itself when there is nothing to do. */
export function steadyEnd(chunk: string): string {
  const lines = chunk.split('\n')
  const at = lines.length - 1
  const last = lines[at]!
  let fence: string | null = null
  for (let i = 0; i < at; i++) {
    if (fence) {
      if (closesFence(lines[i]!, fence)) fence = null
    } else fence = fenceAt(lines[i]!)?.mark ?? null
  }
  const without = (from: number) => lines.slice(0, from).join('\n')
  if (fence) {
    // The first ticks of the block's end: no row of code.
    const begun = last.trim()
    return begun && begun.length < fence.length && fence.startsWith(begun) ? without(at) : chunk
  }
  if (
    last &&
    (FENCE_BEGUN.test(last) || fenceAt(last) || MARKS_ALONE.test(last) || NAME_BEGUN.test(last))
  )
    return without(at)
  const head = tableBegun(lines, last ? at : at - 1)
  if (head >= 0) return without(head)
  if (last && rowBegun(lines, at)) return without(at)
  const lead = LEAD.exec(last)![0].length
  const words = steadyWords(last.slice(lead))
  if (words === null) return chunk
  // A mark with no words behind it yet waits for them.
  if (!words.trim()) return without(at)
  return [...lines.slice(0, at), last.slice(0, lead) + words].join('\n')
}

/** Where a table's head stands whose divider isn't whole yet, or -1. */
function tableBegun(lines: readonly string[], last: number): number {
  const piped = (at: number) => at >= 0 && /^\s{0,3}\|/.test(lines[at]!)
  if (!piped(last)) return -1
  if (!piped(last - 1)) return lines[last]!.length > HEAD_MAX ? -1 : last
  if (piped(last - 2)) return -1
  // Two lines of pipes: the second is the divider, whole when it has the head's cells.
  const divider = lines[last]!
  if (!/^[\s|:-]*$/.test(divider)) return -1
  const marks = cellsOf(divider)
  const whole = marks.every((mark) => /^\s*:?-+:?\s*$/.test(mark))
  return whole && marks.length >= cellsOf(lines[last - 1]!).length ? -1 : last - 1
}

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
const PIPED = /^\s{0,3}\|/

/** Whether the last line is a row of a table that hasn't all of its cells yet. */
function rowBegun(lines: readonly string[], at: number): boolean {
  const row = lines[at]!
  if (!PIPED.test(row) || row.length > ROW_MAX) return false
  let first = at
  while (first > 0 && PIPED.test(lines[first - 1]!)) first--
  // The head, its divider, then rows.
  if (at - first < 2 || !/^[\s|:-]*$/.test(lines[first + 1]!)) return false
  const whole = /(?<!\\)\|\s*$/.test(row.trimEnd()) && row.trim().length > 1
  return !whole || cellsOf(row).length < cellsOf(lines[first]!).length
}

/** A line's words with what has begun in them closed or held back; null when nothing has. */
function steadyWords(line: string): string | null {
  /** Bold, italics and struck words that are open, and where their words start. */
  const open: { mark: string; from: number }[] = []
  const close = (words: string) =>
    open
      .toReversed()
      .reduce(
        (out, { mark, from }) =>
          out.length > from ? out + mark : out.slice(0, from - mark.length),
        words,
      )
  /** The line up to here, what's open closed; `more`: said in place of what follows. */
  const end = (upTo: number, more = '') => {
    const written = line.slice(0, upTo) + more
    if (!open.length) return written
    // A close that has half arrived (`**bold*`) is none of the words.
    const closed = close(more ? written : written.replace(/[*~\s]+$/, ''))
    // Where the answer's own rules (marks.ts) take none of it for a mark, as in
    // `f(*args, **kwargs)`, what closes it would stand there as stars nobody wrote.
    const shown = plain(more ? close(`${line.slice(0, upTo)}x`) : closed)
    return /[*~]$/.test(shown) ? written : closed
  }
  for (let at = 0; at < line.length;) {
    const char = line[at]!
    const formula = char === '$' || char === '\\' ? formulaEnd(line, at) : -1
    if (formula >= 0) at = formula
    else if (char === '\\') {
      if (at + 1 === line.length) return end(at)
      at += 2
    } else if (char === '`') {
      const ticks = /^`+/.exec(line.slice(at))![0]
      const from = at + ticks.length
      const close = codeEnd(line, from, ticks.length)
      if (close >= 0) at = close
      else if (line.length - from > CODE_MAX) at = from
      else {
        // Of several ticks that close it, the first ones are none of the code.
        const code = ticks.length > 1 ? line.slice(from).replace(/`+$/, '') : line.slice(from)
        return code.trim() ? end(at, ticks + code + ticks) : end(at)
      }
    } else if (char === '[') {
      const close = labelEnd(line, at + 1)
      const picture = line[at - 1] === '!'
      const start = picture ? at - 1 : at
      const target = close < 0 ? '' : line.slice(close + 1)
      const link = LINK.exec(target)
      if (link) at = close + 1 + link[0].length
      else if (!mayName(line.slice(at + 1, close < 0 ? at + 1 + LABEL_MAX : close))) at++
      else if (close < 0 ? line.length - at <= LABEL_MAX : close === line.length - 1)
        return end(start)
      else if (LINK_BEGUN.test(target) && target.length <= ADDRESS_MAX)
        return picture ? end(start) : end(at, line.slice(at + 1, close))
      else at++
    } else if (char === '<') {
      const rest = line.slice(at)
      const [, tag, inner] = SMALL_BEGUN.exec(rest) ?? []
      if (tag) return inner?.trim() ? end(at, `<${tag}>${inner}</${tag}>`) : end(at)
      const address = ADDRESS_BEGUN.exec(rest)?.[1]
      if (address) return end(at, address)
      if (TAGS.some((one) => one.startsWith(rest))) return end(at)
      at++
    } else if (char === '&') {
      if (line.length - at < 8 && signBegun(line.slice(at + 1))) return end(at)
      at++
    } else if (char === '*' || line.startsWith('~~', at)) {
      const top = open.at(-1)?.mark
      const mark = char === '~' ? '~~' : line[at + 1] === '*' ? '**' : '*'
      const from = at + mark.length
      // The first star of a close, or marks that open something or not by what comes next.
      if (from === line.length && top !== mark) return end(at)
      if (top === mark) open.pop()
      else if (opens(line, at, mark)) open.push({ mark, from })
      else if (top === '*' && mark === '**') {
        open.pop()
        at++
        continue
      }
      at = from
    } else at++
  }
  return open.length ? end(line.length) : null
}

/** A link's address in its parentheses, whole or as far as it has come. */
const LINK = /^\((?:<[^<>]+>|(?:[^()\s<]|\([^()\s]*\))(?:[^()\s]|\([^()\s]*\))*)(?:\s+"[^"]*")?\)/
const LINK_BEGUN =
  /^\((?:<[^<>]*|(?:<[^<>]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\([^()\s]*|\s+(?:"[^"]*"?)?)?)$/

/** Where a link's words end: at the bracket that closes the one before `from`, past any pair
    between them (`[app/[slug]/page.tsx](…)`); -1 while it hasn't come. */
function labelEnd(line: string, from: number): number {
  const inner = line.indexOf('[', from)
  const close = line.indexOf(']', from)
  // A link that stands in brackets itself (`[a [b](…)`) is the one these words are of.
  if (inner < 0 || close < inner || line[close + 1] === '(') return close
  return line.indexOf(']', close + 1)
}

/** Whether marks at a place open something: they stand before a word, not in or after one
    (`2*3`, `src/*.ts`), and what they open hasn't stayed open for too long. */
function opens(line: string, at: number, mark: string): boolean {
  const from = at + mark.length
  return (
    /[^\s*/.,;:)]/.test(line[from] ?? ' ') &&
    (at === 0 || /[\s("'“‘[*~—–-]/.test(line[at - 1]!)) &&
    (line.includes(mark, from) || line.length - from <= (mark === '**' ? BOLD_MAX : EM_MAX))
  )
}

/** Whether what stands after a `[` can be a link's words: not once it closes a parenthesis it
    didn't open, as an interval does (`[0, 10)`). */
function mayName(words: string): boolean {
  let open = 0
  for (const char of words.replace(/`[^`]*(?:`|$)/g, '')) {
    if (char === '(') open++
    else if (char === ')' && --open < 0) return false
  }
  return true
}

/** Where the formula that starts here ends, or -1 when none does. */
function formulaEnd(line: string, at: number): number {
  FORMULA.lastIndex = at
  return FORMULA.test(line) ? FORMULA.lastIndex : -1
}

/** Where the code that `count` ticks opened ends (after its ticks), or -1. */
function codeEnd(line: string, from: number, count: number): number {
  for (const run of line.slice(from).matchAll(/`+/g))
    if (run[0].length >= count) return from + run.index + count
  return -1
}
