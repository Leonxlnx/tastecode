/**
 * A fenced code block in what an agent writes (Markdown.tsx): his block as he drew it (the
 * code card, his Copy pill in its corner under the pointer), with what the classic client's
 * blocks also have added beside his Copy, there under the pointer (or the keys) as it is:
 * the language, Wrap and Download. Its words get their colours from highlight.ts: once its
 * fence has closed, and while it's still arriving a few times a second, never once per piece
 * of text. What came in since the last painting is plain after the painted part until the next
 * one, so the block never goes back to plain as it grows; it is painted before those words show.
 *
 * Wrap is one choice for every block, kept. Download saves the block as a file named for its
 * language (`code.ts`). Styles: his chat.css (`.yl-md__code`), styles/features/code.css.
 */
import {
  Fragment,
  memo,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { GROUP_LINES, mergePaint, splitLines, type Coloured, type Line } from './code-lines'
import {
  fileOf,
  keptPaint,
  labelOf,
  onWrap,
  Painter,
  readWrap,
  setWrap,
  whenSeen,
  type Piece,
} from './highlight'
import '../styles/features/code.css'
import { CopyPill } from './CopyPill'

/** The painted part of a block: drawn again only when it's painted again. */
function Pieces({ pieces }: { pieces: readonly Piece[] }) {
  return pieces.map(([text, kind], i) =>
    kind ? (
      <span key={i} className={kind}>
        {text}
      </span>
    ) : (
      text
    ),
  )
}

/** The longest block whose colours fade in, in lines. */
const SOFT_LINES = 60

/** A line: its pieces once coloured, its text while plain. */
type Row = Line | string

/**
 * Up to GROUP_LINES lines of a block, a box of their own (code.css `.f-code-g`): a line that
 * streams in lays out and paints only its own group, and a group whose lines didn't change
 * isn't drawn again (its lines are the same objects, or the same plain text). Every line but
 * the block's very last ends with its newline, so the text, a selection and Copy stay as they
 * were.
 */
const Group = memo(
  function Group({ rows, last }: { rows: readonly Row[]; last: boolean }) {
    return (
      <span className="f-code-g">
        <span className="f-code-l">
          {rows.map((row, i) => (
            <Fragment key={i}>
              {typeof row === 'string' ? row : <Pieces pieces={row} />}
              {last && i === rows.length - 1 ? '' : '\n'}
            </Fragment>
          ))}
        </span>
      </span>
    )
  },
  (a, b) =>
    a.last === b.last &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, i) => row === b.rows[i]),
)

/** A block's lines in groups: coloured ones from `coloured` (the last of them with what came in
    since after it), the rest plain. */
function groupsOf(text: string, coloured: Coloured | null): Row[][] {
  const plain = text.split('\n')
  const lines: Row[] = coloured ? [...coloured.lines] : []
  if (coloured && lines.length > 0) {
    const at = lines.length - 1
    const rest = plain[at]!.slice(coloured.text.length - coloured.text.lastIndexOf('\n') - 1)
    if (rest) lines[at] = [...coloured.lines[at]!, [rest, '']]
  }
  const groups: Row[][] = []
  for (let at = 0; at < plain.length; at += GROUP_LINES) {
    const group: Row[] = []
    for (let i = at; i < Math.min(plain.length, at + GROUP_LINES); i++)
      group.push(i < lines.length ? lines[i]! : plain[i]!)
    groups.push(group)
  }
  return groups
}

/** Saves text as a file, through the browser's own download. */
function download(text: string, file: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = file
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** `extra`: a control of the block's owner, first among the block's own (a diagram's
    "Diagram", Mermaid.tsx). */
export function CodeBlock({
  lang,
  text,
  closed,
  extra,
}: {
  lang: string
  text: string
  closed: boolean
  extra?: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const painter = useRef<Painter | null>(null)
  // A block painted before (the chat opened again) has its colours at once.
  const [coloured, setColoured] = useState<Coloured | null>(() => {
    const pieces = keptPaint(lang, text)
    return pieces ? { lang, text, lines: splitLines(pieces) } : null
  })
  const wrap = useSyncExternalStore(onWrap, readWrap)
  // One that came in while it was read keeps its header as its fence closes: taken away then
  // (a one-line block has none), everything under it jumped up.
  const [came] = useState(!closed)
  // One shown plain first, whole, takes its colours softly when they come (code.css); not a
  // long one, whose every word would be drawn again for each frame of it.
  const [plain] = useState(closed && coloured === null)
  const soft = plain && coloured !== null && coloured.lines.length <= SOFT_LINES

  useEffect(() => {
    const el = root.current
    const made = new Painter((painted) => setColoured((prev) => mergePaint(prev, painted)))
    painter.current = made
    const stop = el ? whenSeen(el, () => made.see(true)) : () => {}
    return () => {
      stop()
      made.dispose()
      painter.current = null
    }
  }, [])

  useEffect(() => {
    painter.current?.want(lang, text, closed)
  }, [lang, text, closed])

  // The coloured lines, if they're still the start of the text (they are, as a block streams).
  const fits = coloured !== null && coloured.lang === lang && text.startsWith(coloured.text)
  const groups = groupsOf(text, fits ? coloured : null)
  return (
    <div
      className="yl-md__code"
      ref={root}
      data-wrap={wrap || undefined}
      data-ink={soft || undefined}
      data-one={(!came && !text.trimEnd().includes('\n')) || undefined}
    >
      <span className="f-code-bar">
        <span className="f-code-lang">{labelOf(lang)}</span>
        <span className="f-code-gap" />
        {extra}
        <button className="f-code-pill" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          Wrap
        </button>
        <button className="f-code-pill" onClick={() => download(text, fileOf(lang))}>
          Download
        </button>
        <CopyPill label={lang ? `Copy ${lang} code` : 'Copy code'} text={() => text} />
      </span>
      <pre style={wrap ? { whiteSpace: 'pre-wrap' } : undefined}>
        <code>
          {groups.map((rows, i) => (
            <Group key={i} rows={rows} last={i === groups.length - 1} />
          ))}
        </code>
      </pre>
    </div>
  )
}
