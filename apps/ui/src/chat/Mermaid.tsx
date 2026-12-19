/**
 * A ```mermaid block in what an agent writes, drawn as its diagram once the block is
 * complete. While it still streams it is its source, as any code block; a diagram that
 * doesn't parse stays its source, quietly (no error box). The source is a click away
 * (Source / Diagram in the block's corner, beside Copy), and the diagram is drawn again in
 * the other look when the theme changes. A diagram wider than the column scrolls inside its
 * card. When the drawing takes the code's place its card grows from the code block's height to its
 * own over a moment (at once with reduced motion), so a chat that follows the end follows it
 * smoothly instead of jumping. Drawing: mermaid-engine.ts. Styles: styles/features/code.css
 * (`.f-mermaid`).
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { copyText } from '../clipboard'
import { onLook, shownLook } from '../theme'
import { CodeBlock } from './CodeBlock'
import { labelOf } from './highlight'
import { drawDiagram, keepQuiet, keptDiagram, type Inks } from './mermaid-engine'

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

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

const GROW_MS = 480

/** The nearest box around `el` that scrolls up and down (the chat's). */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement)
    if (/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)
      return at
  return null
}

type Drawn = SVGSVGElement | 'failed' | null

export function MermaidBlock({ text, closed }: { text: string; closed: boolean }) {
  const look = useSyncExternalStore(onLook, shownLook)
  const where = useRef<HTMLDivElement>(null)
  const view = useRef<HTMLDivElement>(null)
  // The code block's height once the block is complete, for the drawing to grow from.
  const codeHeight = useRef(0)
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

  const ready = svg !== null && svg !== 'failed'
  const shown = ready && !source

  // Read once the block is complete (it doesn't change then, until the drawing is there), never
  // per delta.
  useLayoutEffect(() => {
    if (!closed || shown) return
    const block = where.current?.firstElementChild
    codeHeight.current = block instanceof HTMLElement ? block.offsetHeight : 0
  })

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
    // From the code block's height to the drawing's, over a moment, one frame at a time. A
    // reader at the end of the chat stays there on every frame of it (the newest line never
    // goes under the chat box); one who has scrolled up is left where they are.
    const card = box.parentElement
    const from = codeHeight.current
    codeHeight.current = 0
    let frame = 0
    if (card && from > 0 && !still()) {
      const to = card.offsetHeight
      if (Math.abs(to - from) > 4) {
        const scroller = scrollerOf(card)
        const end = () => (scroller ? scroller.scrollHeight - scroller.clientHeight : 0)
        let pinned = !!scroller && end() - scroller.scrollTop < 48
        let put = scroller?.scrollTop ?? 0
        const pin = () => {
          if (!scroller || !pinned) return
          // A scroll of the reader's own since the last frame: no longer at the end.
          // (The follow of the streaming answer only ever moves it further down.)
          if (scroller.scrollTop < put - 2) pinned = false
          else scroller.scrollTop = put = end()
        }
        card.style.height = `${from}px`
        card.style.overflow = 'hidden'
        pin()
        keepQuiet(GROW_MS + 200)
        let start = 0
        const step = (now: number) => {
          if (!start) start = now
          const t = Math.min(1, (now - start) / GROW_MS)
          const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
          if (t < 1) card.style.height = `${from + (to - from) * eased}px`
          else {
            card.style.removeProperty('height')
            card.style.removeProperty('overflow')
          }
          pin()
          if (t < 1) frame = requestAnimationFrame(step)
        }
        // From the next frame on, so the first frame painted still shows the code's height.
        frame = requestAnimationFrame(step)
      }
    }
    return () => {
      cancelAnimationFrame(frame)
      card?.style.removeProperty('height')
      card?.style.removeProperty('overflow')
      box.replaceChildren()
    }
  }, [svg, shown])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(timer)
  }, [copied])

  const toggle = (label: string, next: boolean) => (
    <button className="f-code-pill" onClick={() => setSource(next)}>
      {label}
    </button>
  )
  return (
    <div ref={where} className="f-mermaid-at">
      {!shown ? (
        <CodeBlock
          lang="mermaid"
          text={text}
          closed={closed}
          extra={ready ? toggle('Diagram', false) : undefined}
        />
      ) : (
        <div className="yl-md__code f-mermaid">
          <div className="f-mermaid__view" ref={view} role="img" aria-label="Diagram" />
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
