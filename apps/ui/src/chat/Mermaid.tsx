/**
 * A ```mermaid block in what an agent writes, drawn as its diagram once the block is
 * complete. While it still streams it is its source, as any code block; a diagram that
 * doesn't parse stays its source, quietly (no error box). The source is a click away
 * (Source / Diagram in the block's corner, beside Copy), and the diagram is drawn again in
 * the other look when the theme changes. A diagram wider than the column scrolls inside its
 * card. Drawing: mermaid-engine.ts. Styles: styles/features/code.css (`.f-mermaid`).
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { copyText } from '../clipboard'
import { onLook, shownLook } from '../theme'
import { CodeBlock } from './CodeBlock'
import { labelOf } from './highlight'
import { drawDiagram, keptDiagram, type Inks } from './mermaid-engine'

/** A colour token as a plain rgb()/rgba() Mermaid can compute with. */
function resolve(
  probe: HTMLElement,
  paint: CanvasRenderingContext2D | null,
  value: string,
  fallback: string,
): string {
  probe.style.color = value
  const shown = getComputedStyle(probe).color
  if (!paint) return /^rgba?\(/.test(shown) ? shown : fallback
  paint.clearRect(0, 0, 1, 1)
  paint.fillStyle = shown
  paint.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0, a = 255] = paint.getImageData(0, 0, 1, 1).data
  return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`
}

/** The text over the ground at `share`, as one opaque colour. */
function mix(text: string, ground: string, share: number) {
  const parts = (colour: string) => colour.match(/[\d.]+/g)!.map(Number)
  const [tr = 0, tg = 0, tb = 0] = parts(text)
  const [gr = 0, gg = 0, gb = 0] = parts(ground)
  const at = (t: number, g: number) => Math.round(g + (t - g) * share)
  return `rgb(${at(tr, gr)}, ${at(tg, gg)}, ${at(tb, gb)})`
}

/** The app's inks where the block sits. */
function inksAt(where: HTMLElement): Inks {
  const probe = document.createElement('span')
  probe.hidden = true
  where.append(probe)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const paint = canvas.getContext('2d', { willReadFrequently: true })
  const ink = (token: string, fallback: string) =>
    resolve(probe, paint, `var(${token}, ${fallback})`, fallback)
  const text = ink('--nd-text', 'rgb(31, 31, 34)')
  const ground = ink('--yl-code-bg', 'rgb(250, 250, 251)')
  const inks: Inks = {
    text,
    text2: ink('--nd-text-2', '#6b6b70'),
    text3: ink('--nd-text-3', '#8a8a90'),
    line: ink('--yl-menu-line', '#eceef1'),
    paper: ink('--yl-paper', '#ffffff'),
    ground,
    warn: ink('--yl-warn', '#b77f00'),
    font: getComputedStyle(where).getPropertyValue('--font-ui').trim() || 'system-ui',
    shades: SHARES.map((share) => mix(text, ground, share)),
  }
  probe.remove()
  return inks
}

/** Pie slices and the like: the text over the ground, light enough that the text reads on each. */
const SHARES = [0.42, 0.32, 0.24, 0.17, 0.12, 0.08]

type Drawn = SVGSVGElement | 'failed' | null

export function MermaidBlock({ text, closed }: { text: string; closed: boolean }) {
  const look = useSyncExternalStore(onLook, shownLook)
  const where = useRef<HTMLDivElement>(null)
  const view = useRef<HTMLDivElement>(null)
  // A diagram drawn before (the chat opened again) is there at once.
  const [drawn, setDrawn] = useState<{ look: string; text: string; svg: Drawn }>(() => ({
    look,
    text,
    svg: closed ? (keptDiagram(look, text) ?? null) : null,
  }))
  const [source, setSource] = useState(false)
  const [copied, setCopied] = useState(false)
  // While it's drawn again in the other look, the one drawn before stays.
  const svg = drawn.text === text ? drawn.svg : null
  const due = closed && (drawn.text !== text || drawn.look !== look || drawn.svg === null)

  useEffect(() => {
    if (!due) return
    const at = where.current
    if (!at) return
    let live = true
    const width = at.parentElement?.clientWidth ?? 640
    void drawDiagram(look, text, inksAt(at), width - 32).then((result) => {
      if (live) setDrawn({ look, text, svg: result })
    })
    return () => {
      live = false
    }
  }, [due, look, text])

  useLayoutEffect(() => {
    const box = view.current
    if (!box || !svg || svg === 'failed') return
    const own = svg.viewBox?.baseVal?.width || parseFloat(svg.getAttribute('width') ?? '') || 0
    // A pie is drawn on a large fixed canvas: no larger than a reply's picture.
    const width = svg.getAttribute('aria-roledescription') === 'pie' ? Math.min(own, 520) : own
    svg.removeAttribute('height')
    svg.style.removeProperty('max-width')
    if (width) {
      // Its own size; a little smaller to fit the column, and wider than that it scrolls.
      svg.setAttribute('width', String(Math.round(width)))
      svg.style.maxWidth = `max(100%, ${Math.round(width * 0.72)}px)`
    }
    svg.style.height = 'auto'
    box.replaceChildren(svg)
    return () => box.replaceChildren()
  }, [svg, source])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(timer)
  }, [copied])

  const ready = svg !== null && svg !== 'failed'
  const toggle = (label: string, next: boolean) => (
    <button className="f-code-pill" onClick={() => setSource(next)}>
      {label}
    </button>
  )
  return (
    <div ref={where} className="f-mermaid-at">
      {!ready || source ? (
        <CodeBlock
          lang="mermaid"
          text={text}
          closed={closed}
          extra={ready ? toggle('Diagram', false) : undefined}
        />
      ) : (
        <div className="yl-md__code f-mermaid">
          <div className="f-mermaid__view" ref={view} role="img" aria-label="Diagram" />
          {/* The source stays, unseen: a streaming reply's reveal counts its characters
              (smooth.tsx), and a drawing that took their place made it lose its place and race
              ahead through the text under the diagram. */}
          <span hidden>{text}</span>
          <span className="f-code-bar">
            <span className="f-code-lang">{labelOf('mermaid')}</span>
            {toggle('Source', true)}
            <button
              className="f-code-pill"
              aria-label={copied ? 'Copied' : 'Copy mermaid source'}
              onClick={() => {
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
      )}
    </div>
  )
}
