/**
 * A table of an answer as data: how its columns are set, and what its Copy gives. Pure
 * (Markdown.tsx reads the table, MarkdownTable.tsx draws it).
 */
import { signOf } from './signs'

/** How a column is set, when not from the left. */
export type Align = 'center' | 'end' | undefined

/** A line's marks: code (nothing inside it is one), links, bold, struck, italic, a break and
    an escaped sign. */
const MARKS =
  /(`+)(.+?)\1|!?\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?:<[^<>]+>|(?:[^()\s]|\([^()\s]*\))*)\)|\*\*(\S.*?)\*\*|__(\S.*?)__|~~(\S.*?)~~|(?<![\w*])\*([^\s*][^*]*)\*(?![\w*])|(?<!\w)_([^\s_][^_]*)_(?!\w)|(<br\s*\/?>)|\\([\\`*_~[\]#])|<\/?(kbd|sub|sup)>|&([a-z]{2,6}|#x?[\da-f]{2,6});/gi

const unmarked = (text: string): string =>
  text.replace(
    MARKS,
    (whole, _ticks, code, label, bold, bold2, struck, em, em2, lineBreak, escaped, tag, sign) =>
      code ??
      (lineBreak
        ? ' '
        : tag
          ? ''
          : sign
            ? (signOf(sign) ?? whole)
            : (escaped ?? unmarked(label ?? bold ?? bold2 ?? struck ?? em ?? em2))),
  )

/** A cell's words without the marks around them (`code`, bold, a link's address). */
export const plainCell = (cell: string) => unmarked(cell).replace(/\s+/g, ' ').trim()

/** A number with what stands around one: a sign, a currency, a unit (`1,240`, `−3.2 %`,
    `≈ 12 ms`, `$4.50`, `3/10`, `2x`). Not a date, a version or an address. */
const FIGURE =
  /^(?:[~≈<>≤≥]\s?)?[+\-−±]?\s?[$€£¥]?\s?(?:\d{1,3}(?:[,. '’\u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?(?:\s?\/\s?\d+(?:[.,]\d+)?)?\s?(?:%|‰|°[CF]?|[$€£¥]|×|[a-zA-Zµ]{1,3}(?:\/[a-z]{1,4})?)?$/

/** A cell that says there is no figure: it doesn't make its column one of words. */
const NONE = /^(?:[-–—]|n\/?a|none)?$/i

function ofFigures(cells: readonly string[]): boolean {
  let figures = 0
  for (const cell of cells) {
    const words = plainCell(cell)
    if (NONE.test(words)) continue
    if (!FIGURE.test(words)) return false
    figures++
  }
  return figures > 0
}

/** How each column is set: as the line under the head says (`:-:`, `--:`), else a column of
    figures from the right, so their places stand under each other. */
export const alignsOf = (marks: readonly string[], rows: readonly (readonly string[])[]): Align[] =>
  marks.map((mark, at) => {
    if (mark.endsWith(':')) return mark.startsWith(':') ? 'center' : 'end'
    if (mark.startsWith(':')) return undefined
    return ofFigures(rows.map((row) => row[at] ?? '')) ? 'end' : undefined
  })

/** The table as text a spreadsheet takes with its columns: tabs between them. */
export const tabbed = (head: readonly string[], rows: readonly (readonly string[])[]) =>
  [head, ...rows].map((row) => head.map((_, at) => plainCell(row[at] ?? '')).join('\t')).join('\n')
