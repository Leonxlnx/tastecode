/**
 * What a diff's lines are drawn with beside their text: the colours of the file's language and
 * the words that changed inside a line (DiffLine.tsx draws them, in the chat and in Changes).
 *
 * A diff shows pieces of a file, so each hunk is read on its own, once as it was (the lines
 * around and the removed ones) and once as it is (the lines around and the added ones): a
 * string left open in one hunk doesn't colour the next.
 */
import { splitLines, type Line } from './code-lines'
import type { Piece } from './highlight'
import { changedWords, type Span } from './word-diff'

/** A line of a diff, as both views read it (`kind`: what a line that didn't change is called
    differs between them). */
export type DiffRow = { kind: string; text: string }

/** One hunk as it was or as it is, and the row each of its lines is drawn in. */
export type Side = { text: string; rows: number[] }

/** Past this much of a diff its lines stay plain: colours are read here, not on a whole file. */
const MAX_ROWS = 2000
const MAX_CHARS = 120_000

/** Files known by their whole name, not by what comes after the dot. */
const NAMED: Record<string, string> = {
  dockerfile: 'dockerfile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  jenkinsfile: 'groovy',
  pkgbuild: 'bash',
  'cmakelists.txt': 'cmake',
}

/** The language a file is written in, as highlight.ts looks it up; '' when its name says none. */
export function languageOf(file: string): string {
  const name = file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1).toLowerCase()
  const dot = name.lastIndexOf('.')
  return NAMED[name] ?? (dot > 0 ? name.slice(dot + 1) : '')
}

/** What of a diff is read for its colours. */
export function sidesOf(rows: readonly DiffRow[]): Side[] {
  const sides: Side[] = []
  let was: number[] = []
  let is: number[] = []
  let added = false
  let removed = false
  const end = () => {
    const take = (at: readonly number[], keep: (kind: string) => boolean) => {
      const text = at.map((row) => rows[row]!.text).join('\n')
      // A line around the change is on both sides: coloured by the one that is read anyway.
      if (text.trim()) sides.push({ text, rows: at.map((i) => (keep(rows[i]!.kind) ? i : -1)) })
    }
    if (added || !removed) take(is, () => true)
    if (removed) take(was, (kind) => kind === 'del' || !added)
    was = []
    is = []
    added = removed = false
  }
  let chars = 0
  for (let i = 0; i < rows.length && i < MAX_ROWS; i++) {
    const { kind, text } = rows[i]!
    if (kind === 'note') continue
    if (kind === 'hunk') {
      end()
      continue
    }
    if ((chars += text.length) > MAX_CHARS) break
    if (kind !== 'add') was.push(i)
    if (kind !== 'del') is.push(i)
    added ||= kind === 'add'
    removed ||= kind === 'del'
  }
  end()
  return sides
}

/** A diff's colours: by row, and by the line's text for the moment in which its rows have
    moved and the new colours aren't read yet. */
export type Ink = { key: string; rows: readonly (Line | undefined)[]; byText: Map<string, Line> }

export function inkOf(
  key: string,
  sides: readonly Side[],
  painted: readonly (readonly Piece[])[],
): Ink {
  const rows: (Line | undefined)[] = []
  const byText = new Map<string, Line>()
  sides.forEach((side, i) => {
    const lines = splitLines(painted[i]!)
    side.rows.forEach((row, at) => {
      const line = lines[at]
      if (row < 0 || !line) return
      rows[row] = line
      byText.set(textOf(line), line)
    })
  })
  return { key, rows, byText }
}

const textOf = (line: Line) => line.map(([text]) => text).join('')

/** The most lines in a row that were replaced one by one; a longer block was rewritten. */
const MAX_PAIRS = 40

/** The changed words of each row: a removed line and the added one that took its place are
    the pairs, the first of a block with the first after it. */
export function marksOf(rows: readonly DiffRow[]): readonly (readonly Span[] | undefined)[] {
  const marks: (readonly Span[] | undefined)[] = []
  const last = Math.min(rows.length, MAX_ROWS)
  for (let at = 0; at < last; at++) {
    if (rows[at]!.kind !== 'del') continue
    const removed = at
    while (rows[at]?.kind === 'del') at++
    const added = at
    while (rows[at]?.kind === 'add') at++
    const pairs = Math.min(added - removed, at - added)
    for (let i = 0; i < pairs && pairs <= MAX_PAIRS; i++) {
      const words = changedWords(rows[removed + i]!.text, rows[added + i]!.text)
      if (!words) continue
      marks[removed + i] = words.old
      marks[added + i] = words.now
    }
    // The line the added ones ended on is looked at next.
    at--
  }
  return marks
}

/** A line in its parts: each with its colour, together where they are one changed run. */
export type Part = { marked: boolean; pieces: readonly Piece[] }

export function partsOf(
  text: string,
  ink: Line | undefined,
  marks: readonly Span[] | undefined,
): Part[] {
  const pieces: readonly Piece[] = ink && textOf(ink) === text ? ink : [[text, '']]
  if (!marks?.length) return [{ marked: false, pieces }]
  const parts: Part[] = []
  let piece = 0
  let inside = 0
  /** The next characters of the line, up to `to`, cut out of its pieces. */
  const take = (from: number, to: number, marked: boolean) => {
    const cut: Piece[] = []
    for (let left = to - from; left > 0 && piece < pieces.length;) {
      const [words, kind] = pieces[piece]!
      const part = words.slice(inside, inside + left)
      if (part) cut.push([part, kind])
      left -= part.length
      inside += part.length
      if (inside < words.length) continue
      piece++
      inside = 0
    }
    if (cut.length) parts.push({ marked, pieces: cut })
  }
  let at = 0
  for (const [from, to] of marks) {
    take(at, from, false)
    take(from, to, true)
    at = to
  }
  take(at, text.length, false)
  return parts
}
