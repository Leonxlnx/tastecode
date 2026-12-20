/**
 * A formula in a reply (Markdown.tsx finds them, math.ts says what counts as one), drawn by
 * KaTeX. KaTeX is a chunk of its own (katex-render.ts), loaded the first time a reply may hold
 * a formula; until it has arrived, and for a formula KaTeX cannot read, the formula's source
 * shows as quiet text, never an error. A screen reader reads the MathML KaTeX writes beside
 * the drawing; Copy and Copy as Markdown take the reply's source, and copying a selection
 * gives the formula's TeX. Styles: chat.css (`.yl-math`).
 *
 * KaTeX's output is the one place the reply is set as HTML: it is KaTeX's own markup for a TeX
 * string, with trust off (no links, no classes, no styles from the reply).
 */
import { useEffect, useSyncExternalStore } from 'react'

type Renderer = typeof import('./katex-render')

let renderer: Renderer | null = null
/** Set when the KaTeX chunk could not be loaded: formulas then show their source. */
let failed = false
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

/** Starts loading KaTeX, once. A load that fails leaves every formula as its source. */
export function loadMath(): Promise<void> {
  loading ??= import('./katex-render').then(
    (module) => {
      renderer = module
      for (const listener of listeners) listener()
    },
    () => {
      failed = true
      for (const listener of listeners) listener()
    },
  )
  return loading
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const FAILED = 'failed' as const
const current = () => renderer ?? (failed ? FAILED : null)

/**
 * A formula: `source` is how it was written (with its delimiters). While KaTeX is still loading it
 * holds an empty place instead of flashing its source; the source shows only when KaTeX cannot
 * read the formula or could not be loaded.
 */
export function MathFormula({
  tex,
  source,
  display,
}: {
  tex: string
  source: string
  display: boolean
}) {
  const ready = useSyncExternalStore(subscribe, current, current)
  useEffect(() => {
    void loadMath()
  }, [])
  const kind = display ? 'yl-math yl-math--display' : 'yl-math'
  if (ready === null)
    return <span key="wait" className={`${kind} yl-math--wait`} aria-hidden="true" />
  const html = ready === FAILED ? null : ready.renderMath(tex, display)
  // Keyed apart: React makes a new element rather than swap text for HTML in one.
  if (html === null)
    return (
      <span key="source" className={`${kind} yl-math--source`}>
        {source}
      </span>
    )
  return <span key="drawn" className={kind} dangerouslySetInnerHTML={{ __html: html }} />
}
