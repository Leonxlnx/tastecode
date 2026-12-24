/**
 * A line of a diff, one part for the chat's steps (items.tsx) and the panel's Changes
 * (panel/Changes.tsx): its number (Changes makes it a button for a comment), its sign, and its
 * text in the colours of the file's language, with the words that changed inside it marked.
 *
 * The colours are read by the chat's highlighter (highlight.ts: queued, in slices) once the
 * diff comes into view, and kept; until then, and for a file whose language isn't known or a
 * very long diff, the text is plain as before. A diff that is still being written is read
 * again only once it rests. Styles: `.yl-diff` in panel.css, `.f-code-*` in features/code.css.
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import '../styles/features/code.css'
import type { Line } from './code-lines'
import {
  inkOf,
  languageOf,
  marksOf,
  partsOf,
  sidesOf,
  type DiffRow,
  type Ink,
  type Side,
} from './diff-ink'
import { keptPaint, paint, STREAM_MS, whenSeen, type Piece } from './highlight'
import type { Span } from './word-diff'

/** The colours of a diff read before (its file opened again), at once. */
function keptInk(key: string, language: string, sides: readonly Side[]): Ink | null {
  if (!language || sides.length === 0) return null
  const painted: (readonly Piece[])[] = []
  for (const side of sides) {
    const pieces = keptPaint(language, side.text)
    if (!pieces) return null
    painted.push(pieces)
  }
  return inkOf(key, sides, painted)
}

/**
 * What each row of a diff is drawn with: `box` goes on the diff's own box (its colours are
 * read when it comes into view), `at(row)` gives a line's colours and its changed words.
 * `rows` are compared by identity: keep them while the diff stays the same, or its changed
 * words are worked out, and its lines drawn, again with every drawing.
 */
export function useDiffInk(file: string, rows: readonly DiffRow[]) {
  const box = useRef<HTMLDivElement>(null)
  const language = languageOf(file)
  const sides = useMemo(() => sidesOf(rows), [rows])
  const marks = useMemo(() => marksOf(rows), [rows])
  const key = useMemo(
    () => [language, ...sides.map((side) => side.text)].join('\u0000'),
    [language, sides],
  )
  const [ink, setInk] = useState<Ink | null>(() => keptInk(key, language, sides))
  const done = ink?.key === key
  // What the diff said when it was first drawn: only what it says after that waits.
  const first = useRef(key)

  useEffect(() => {
    const el = box.current
    if (!el || !language || done || sides.length === 0) return
    let gone = false
    let timer: number | undefined
    const read = async () => {
      const painted = await Promise.all(sides.map((side) => paint(language, side.text)))
      if (gone) return
      const all = painted.filter((pieces) => pieces !== null)
      // A language with no grammar: the diff stays plain.
      if (all.length === sides.length) setInk(inkOf(key, sides, all))
    }
    const stop = whenSeen(el, () => {
      const wait = first.current === key ? 0 : STREAM_MS
      timer = window.setTimeout(() => void read().catch(() => undefined), wait)
    })
    return () => {
      gone = true
      stop()
      window.clearTimeout(timer)
    }
    // `sides` says no more than `key` does.
  }, [key, language, done])

  return {
    box,
    at: (row: number): { ink: Line | undefined; marks: readonly Span[] | undefined } => ({
      ink: done ? ink.rows[row] : ink?.byText.get(rows[row]!.text),
      marks: marks[row],
    }),
  }
}

/** A line's text, drawn again only when it, its colours or its changed words did. */
const DiffText = memo(function DiffText({
  text,
  ink,
  marks,
}: {
  text: string
  ink: Line | undefined
  marks: readonly Span[] | undefined
}) {
  if (!text || (!ink && !marks)) return <span className="yl-diff__text">{text || ' '}</span>
  return (
    <span className="yl-diff__text">
      {partsOf(text, ink, marks).map(({ marked, pieces }, i) => {
        const words = pieces.map(([part, kind], at) =>
          kind ? (
            <span key={at} className={kind}>
              {part}
            </span>
          ) : (
            part
          ),
        )
        return marked ? (
          <span key={i} className="yl-diff__word">
            {words}
          </span>
        ) : (
          words
        )
      })}
    </span>
  )
})

export function DiffLine({
  kind,
  number,
  picked,
  text,
  ink,
  marks,
  children,
}: {
  kind: string | undefined
  number: ReactNode
  /** In the range a comment is about. */
  picked?: string | undefined
  text: string
  ink: Line | undefined
  marks: readonly Span[] | undefined
  /** What stands at the line's end (a hunk's actions). */
  children?: ReactNode
}) {
  return (
    <div className="yl-diff__line" data-kind={kind} data-picked={picked}>
      {number}
      <span className="yl-diff__sign">{kind === 'add' ? '+' : kind === 'del' ? '−' : ''}</span>
      <DiffText text={text} ink={ink} marks={marks} />
      {children}
    </div>
  )
}
