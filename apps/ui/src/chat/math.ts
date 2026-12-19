/**
 * Which text in a reply is a formula (Markdown.tsx draws it with MathFormula.tsx). Agents write math
 * four ways: `\(…\)` and `$…$` in a line, `\[…\]` and `$$…$$` on lines of their own. The rules
 * are the classic interface's (apps/web math-delimiters.ts, removed with it in 44f6cc2c3):
 *
 * - `$x$` is read the way Pandoc reads it: the opening dollar is not escaped or glued to a word,
 *   the formula neither starts nor ends with a space, the closing dollar is not followed by a
 *   digit or a letter; and it holds a math sign, is one letter or is a number ($0.095$). So "$5 and $10", "US$5",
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

/** Whether a `$…$` body is a formula rather than a word between two dollars. */
export const isDollarFormula = (body: string) =>
  MATH_SIGNS.test(body) || SINGLE_LETTER.test(body) || NUMBER.test(body)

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
