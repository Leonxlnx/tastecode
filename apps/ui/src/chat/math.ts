/**
 * Which text in a reply is a formula (Markdown.tsx draws it with MathFormula.tsx). Agents write math
 * four ways: `\(…\)` and `$…$` in a line, `\[…\]` and `$$…$$` on lines of their own. The rules
 * are the classic interface's (apps/web math-delimiters.ts, removed with it in 44f6cc2c3):
 *
 * - `$x$` is read the way Pandoc reads it: the opening dollar is not escaped or glued to a word,
 *   the formula neither starts nor ends with a space, the closing dollar is not followed by a
 *   digit or a letter; and it holds a math sign, is one letter, a letter with primes ($f'$), an interval of
 *   two numbers or letters ($[1, 2]$) or a number ($0.095$). So "$5 and $10", "US$5",
 *   "$HOME" and "cost $3" stay text.
 * - `\[…\]` must hold a math sign, so a bracketed word (`\[1\]`) stays text.
 * - Nothing inside code: fences are read before formulas, and a code span is matched before a
 *   formula that would start inside it; a formula's body holds no backtick.
 * - A formula that has not closed yet (a reply still arriving) is not one: it stays text until
 *   its closing delimiter arrives.
 *
 * Regular-expression tests only: they run on a chunk each time it changes while a reply streams.
 */

/** A math sign: `\[1\]` and `$HOME$` are not formulas. */
const MATH_SIGNS = /[\\^_{}=+\-*/<>|]/
const SINGLE_LETTER = /^[A-Za-z]$/
/** A bare number between two dollars with no space at its edges ($1.6449$): agents write results so. */
const NUMBER = /^\d+(?:[.,]\d+)*$/

/** In a line: `$$…$$`, `\[…\]`, `\(…\)` and Pandoc's `$…$`, as the regular expression's parts. */
export const INLINE_MATH = [
  String.raw`\$\$([^$\x60]+?)\$\$`,
  String.raw`\\\[([^\x60]+?)\\\]`,
  String.raw`\\\(([^\n\x60]+?)\\\)`,
  String.raw`(?<![\\$\w])\$(?=[^\s$])([^$\n\x60]+?)(?<=[^\s\\])\$(?![\d$\w])`,
].join('|')

/** A letter with primes ($f'$, $y''$): a derivative, which has no other math sign. */
const PRIMED_LETTER = /^[A-Za-z]'+$/
/** An interval or a pair of two numbers or letters ($[1, 2]$, $(0, 1]$, $(a, b)$). */
const INTERVAL = /^[[(]\s*-?(?:\d+(?:\.\d+)?|[A-Za-z])\s*,\s*-?(?:\d+(?:\.\d+)?|[A-Za-z])\s*[\])]$/

/** Whether a `$…$` body is a formula rather than a word between two dollars. */
export const isDollarFormula = (body: string) =>
  MATH_SIGNS.test(body) ||
  SINGLE_LETTER.test(body) ||
  NUMBER.test(body) ||
  PRIMED_LETTER.test(body) ||
  INTERVAL.test(body)

/** Whether a `\[…\]` body is a formula rather than a bracketed word. */
export const isBracketFormula = (body: string) => MATH_SIGNS.test(body)

/**
 * Whether a chunk may hold a formula worth loading KaTeX for: a TeX delimiter, a double dollar
 * or a dollar before a letter or a backslash, read as soon as it arrives, so KaTeX is usually
 * there by the time the formula closes and the first one draws without showing its source
 * first. Prices alone ("$5 and $10") load nothing.
 */
const MAY_DRAW = /\\\(|\\\[|\$\$|(?<![\\$\w])\$(?=[A-Za-z\\])/
export const mayHaveMath = (text: string) =>
  (text.includes('$') || text.includes('\\')) && MAY_DRAW.test(text)

/** A line that opens a display formula: `$$` or `\[` at its start. */
export const DISPLAY_OPEN = /^\s{0,3}(\$\$|\\\[)(.*)$/

const FENCE = /^\s*(`{3,}|~{3,})/

export type DisplayMath = { tex: string; source: string; end: number }

/**
 * The display formula that starts at `lines[at]`, or null: on one line (`$$ x $$`, `\[ x \]`)
 * or over several, closed by a line that ends with the closing delimiter. One that has not
 * closed yet is null, so it stays text while it arrives; so is one with text after its close
 * (that is a formula in a line).
 */
export function displayMathAt(lines: readonly string[], at: number): DisplayMath | null {
  const open = DISPLAY_OPEN.exec(lines[at] ?? '')
  if (!open) return null
  const dollars = open[1] === '$$'
  const close = dollars ? '$$' : '\\]'
  const body: string[] = []
  let rest = open[2]!
  for (let line = at; line < lines.length; line++) {
    if (line > at) {
      rest = lines[line]!
      if (FENCE.test(rest)) return null
    }
    const stop = rest.indexOf(close)
    if (stop < 0) {
      body.push(rest)
      continue
    }
    if (rest.slice(stop + close.length).trim()) return null
    body.push(rest.slice(0, stop))
    const tex = body.join('\n').trim()
    if (!tex || (dollars && tex.includes('$')) || (!dollars && !isBracketFormula(tex))) return null
    return { tex, source: lines.slice(at, line + 1).join('\n'), end: line + 1 }
  }
  return null
}

/**
 * The closing delimiter a line leaves open, for chunking a reply (Markdown.tsx `chunks`): a
 * display formula is one chunk even when it holds a blank line. Null when the line opens
 * nothing or closes what it opens.
 */
export function openDisplay(line: string): string | null {
  const open = DISPLAY_OPEN.exec(line)
  if (!open) return null
  const close = open[1] === '$$' ? '$$' : '\\]'
  return open[2]!.includes(close) ? null : close
}

/** How far a formula may stay open before its text shows as written: characters in a line, lines in a block. */
export const HOLD_INLINE = 300
export const HOLD_LINES = 40

/** Complete code spans and formulas in a line: an opener inside one opens nothing. */
const COMPLETE = new RegExp(String.raw`(\x60+)[\s\S]+?\1|` + INLINE_MATH, 'g')

/** A number still arriving after a dollar, up to the line's end: `1`, `1.6`, `1,000`, `3.`. */
const NUMBER_SO_FAR = /^\d+(?:[.,]\d*)*$/

/** "$HOME", "$PATH,": a dollar before a word and a space or a stop is a variable, not a formula. */
const WORD_AFTER_DOLLAR = /^[A-Za-z]{2,}(?=[\s,;:.!?)\]]|$)/

/**
 * Where an inline formula opens in `line` and has not closed yet, or -1. Openers are `\(`, `\[`,
 * `$$` and a `$` that may start a formula under the dollar rule (not escaped or glued to a word,
 * followed by neither a space nor a dollar). A dollar before a number (`$1.6449$`) holds only while
 * nothing but the number has arrived after it: the next character decides, so a price ("$5 and
 * $10", "cost $3") shows the moment the space or word after it arrives. "$HOME" opens nothing
 * once its word has ended. Nothing opens inside a code span.
 */
export function openInlineAt(line: string): number {
  if (!line.includes('$') && !line.includes('\\')) return -1
  const covered: [number, number][] = []
  for (const match of line.matchAll(COMPLETE))
    covered.push([match.index, match.index + match[0].length])
  let span = 0
  let ticks = 0
  for (let at = 0; at < line.length; at++) {
    while (span < covered.length && covered[span]![1] <= at) span++
    if (span < covered.length && covered[span]![0] <= at) {
      at = covered[span]![1] - 1
      continue
    }
    const char = line[at]
    if (char === '`') ticks++
    if (ticks % 2) continue
    if (char === '\\' && (line[at + 1] === '(' || line[at + 1] === '[')) return at
    if (char !== '$') continue
    if (line[at + 1] === '$') return at
    const before = line[at - 1]
    if (before && /[\\$\w]/.test(before)) continue
    const next = line[at + 1]
    if (next === undefined) return at
    if (/\d/.test(next)) {
      if (NUMBER_SO_FAR.test(line.slice(at + 1))) return at
      continue
    }
    if (/[\s$]/.test(next)) continue
    if (WORD_AFTER_DOLLAR.test(line.slice(at + 1))) continue
    return at
  }
  return -1
}

/**
 * The part of the last chunk of a reply that is still arriving which may show now (Markdown.tsx,
 * live only): a formula that has opened but not closed is held back, so its TeX never shows as
 * text. A display formula (`$$` or `\[` on its own line) is cut at its opening line and
 * `placeholder` asks for a quiet line in its place; an inline one is cut at its opener. Only the
 * chunk's own lines are read (a chunk is one block), so the work per arriving piece is bounded
 * by the last block, never the whole reply. Null when nothing is held: no open formula, an open
 * code fence, or one open past HOLD_INLINE characters or HOLD_LINES lines (then its text shows as
 * written, as when the reply ends with it open).
 */
export function holdOpenFormula(chunk: string): { shown: string; placeholder: boolean } | null {
  if (!chunk.includes('$') && !chunk.includes('\\')) return null
  const lines = chunk.split('\n')
  let fence: string | null = null
  let display = -1
  /** The line that closed the last display formula: no inline formula opens on it. */
  let closedAt = -1
  let close = ''
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!
    const mark = FENCE.exec(line)?.[1]
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null
      continue
    }
    if (mark) {
      fence = mark
      display = -1
      continue
    }
    if (display >= 0) {
      if (line.includes(close)) {
        display = -1
        closedAt = at
      }
      continue
    }
    const open = openDisplay(line)
    if (open) {
      display = at
      close = open
    }
  }
  if (fence) return null
  if (display >= 0) {
    if (lines.length - display > HOLD_LINES) return null
    return { shown: lines.slice(0, display).join('\n'), placeholder: true }
  }
  if (closedAt === lines.length - 1) return null
  const last = lines[lines.length - 1]!
  const at = openInlineAt(last)
  if (at < 0 || last.length - at > HOLD_INLINE) return null
  lines[lines.length - 1] = last.slice(0, at).trimEnd()
  return { shown: lines.join('\n'), placeholder: false }
}
