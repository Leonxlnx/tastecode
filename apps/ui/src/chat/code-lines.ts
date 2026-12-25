/**
 * A code block's colours by line (CodeBlock.tsx), so a block that's still arriving keeps the
 * colours it has already shown and its finished lines' DOM untouched.
 *
 * highlight.ts paints a streaming block from a few lines before its last complete line on
 * (`Painted.from`); `mergePaint` takes the new colours for those lines and keeps every older
 * line as it was: the same pieces, the same objects, so React leaves their DOM alone. A line
 * once shown in colour never changes colour again, except within the last `RECOLOUR_TAIL`
 * lines (a grammar can only tell late what those were: the end of a string, a comment). The
 * unfinished last line is coloured as far as it was read; what came in since is plain after it.
 * The words show a moment after they arrive (reveal-clock.ts), so they show in their colours.
 */
import type { Painted, Piece } from './highlight'

/** One line's pieces, without its newline. */
export type Line = readonly Piece[]

/** The colours a block shows: its lines from the first on, the last of them as far as it had
    come in, and the text they cover. */
export type Coloured = { lang: string; text: string; lines: readonly Line[] }

/** How many of the last coloured lines a new painting may still colour differently. */
export const RECOLOUR_TAIL = 3

/** How many lines a block is drawn in, each laid out and painted on its own. */
export const GROUP_LINES = 20

/** Pieces split at their newlines: one list per line. */
export function splitLines(pieces: readonly Piece[]): Piece[][] {
  const lines: Piece[][] = [[]]
  for (const [text, kind] of pieces) {
    const parts = text.split('\n')
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([])
      if (parts[i]) lines[lines.length - 1]!.push([parts[i]!, kind])
    }
  }
  return lines
}

const sameLine = (a: Line, b: Line) =>
  a.length === b.length && a.every((piece, i) => piece[0] === b[i]![0] && piece[1] === b[i]![1])

/** Where the colouring of a block that's still arriving starts again: the start of the line
    `RECOLOUR_TAIL` lines before its unfinished last one (0 for a short block). */
export function recolourFrom(text: string): number {
  let at = text.length
  for (let n = 0; n <= RECOLOUR_TAIL; n++) {
    const nl = text.lastIndexOf('\n', at - 1)
    if (nl < 0) return 0
    at = nl
  }
  return at + 1
}

/** Lines before offset `at` of `text`. */
function lineAt(text: string, at: number): number {
  let n = 0
  for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) n++
  return n
}

/** The colours after a painting: new ones for the lines it may change, the old ones kept. */
export function mergePaint(prev: Coloured | null, painted: Painted): Coloured | null {
  const all = painted.text.split('\n')
  const first = painted.from ? lineAt(painted.text, painted.from) : 0
  const fresh = splitLines(painted.pieces)
  const kept =
    prev && prev.lang === painted.lang && painted.text.startsWith(prev.text) ? prev.lines : []
  // A painting that starts past the lines kept leaves a gap: keep what was there.
  if (first > kept.length) return kept.length ? prev : null
  const lines: Line[] = []
  for (let i = 0; i < all.length; i++) {
    const old = kept[i]
    // Before the unfinished last line and the few before it.
    if (old && i < kept.length - 1 - RECOLOUR_TAIL) {
      lines.push(old)
      continue
    }
    const made = i >= first ? fresh[i - first] : old
    if (!made) break
    lines.push(old && sameLine(old, made) ? old : made)
  }
  if (
    prev &&
    kept === prev.lines &&
    lines.length === kept.length &&
    lines.every((l, i) => l === kept[i])
  )
    return prev
  const text =
    lines.length === 0
      ? ''
      : all.slice(0, lines.length).join('\n') + (lines.length < all.length ? '\n' : '')
  return { lang: painted.lang, text, lines }
}
