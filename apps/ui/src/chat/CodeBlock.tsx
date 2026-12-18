/**
 * A fenced code block in what an agent writes (Markdown.tsx): his block as he drew it (the
 * code card, his Copy pill in its corner under the pointer), with what the classic client's
 * blocks also have added beside his Copy, there under the pointer (or the keys) as it is:
 * the language, Wrap and Download. Its words get their colours from highlight.ts: once its
 * fence has closed, and while it's still arriving at most every few hundred milliseconds,
 * never once per piece of text. What came in since the last painting shows plain after the
 * painted part until the next one, so the block never goes back to plain as it grows.
 *
 * Wrap is one choice for every block, kept. Download saves the block as a file named for its
 * language (`code.ts`). Styles: his chat.css (`.yl-md__code`), styles/features/code.css.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  fileOf,
  keptPaint,
  labelOf,
  onWrap,
  Painter,
  readWrap,
  setWrap,
  whenSeen,
  type Painted,
  type Piece,
} from './highlight'
import '../styles/features/code.css'
import { copyText } from '../clipboard'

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

/** Saves text as a file, through the browser's own download. */
function download(text: string, file: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = file
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function CodeBlock({ lang, text, closed }: { lang: string; text: string; closed: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const painter = useRef<Painter | null>(null)
  // A block painted before (the chat opened again) has its colours at once.
  const [painted, setPainted] = useState<Painted | null>(() => {
    const pieces = keptPaint(lang, text)
    return pieces ? { lang, text, pieces } : null
  })
  const [copied, setCopied] = useState(false)
  const wrap = useSyncExternalStore(onWrap, readWrap)

  useEffect(() => {
    const el = root.current
    const made = new Painter(setPainted)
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

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(timer)
  }, [copied])

  // The painted part, if it's still the start of the text (it is, as a block streams).
  const fits = painted !== null && painted.lang === lang && text.startsWith(painted.text)
  return (
    <div className="yl-md__code" ref={root} data-wrap={wrap || undefined}>
      <pre style={wrap ? { whiteSpace: 'pre-wrap' } : undefined}>
        <code>
          {fits ? (
            <>
              <Pieces pieces={painted.pieces} />
              {text.slice(painted.text.length)}
            </>
          ) : (
            text
          )}
        </code>
      </pre>
      <span className="f-code-bar">
        <span className="f-code-lang">{labelOf(lang)}</span>
        <button className="f-code-pill" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          Wrap
        </button>
        <button className="f-code-pill" onClick={() => download(text, fileOf(lang))}>
          Download
        </button>
        <button
          className="f-code-pill"
          aria-label={copied ? 'Copied' : lang ? `Copy ${lang} code` : 'Copy code'}
          onClick={() => {
            // "Copied" only once the clipboard has it: a write can be refused (the window
            // not focused), and then the button stays as it was.
            void copyText(text).then(
              () => setCopied(true),
              () => {},
            )
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </span>
    </div>
  )
}
