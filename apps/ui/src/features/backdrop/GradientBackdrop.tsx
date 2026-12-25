import { useEffect, useRef, type CSSProperties } from 'react'
import low from '../../assets/backdrop/gradient-low.webp'
import left from '../../assets/backdrop/gradient-left.webp'
import right from '../../assets/backdrop/gradient-right.webp'
import type { GradientLook } from './config'
import { FRAMINGS } from './ground'
import { groundPainter } from './ground-gl'
import { LiveCanvas } from './live'
// `.yl-backdrop` and its gradient live with the other backdrop rules; this loads them without the
// animation's lazy chunk.
import '../../styles/features/backdrop.css'

/** The stills, made from the icon by scripts/backdrop-logo.mjs (first paint, and under Dither). */
export const GRADIENT_PICTURES: Record<GradientLook, string> = {
  logo: left,
  right,
  horizon: low,
}

let bloomed = false

/**
 * The default backdrop: the app icon's own ground (measured from it, ground.ts), framed in the page.
 * The still picture paints at once; the shader (ground-gl.ts) draws the same picture over it, at the
 * page's exact size, and lets it live while `alive`.
 */
export function GradientBackdrop({ look, alive = false }: { look: GradientLook; alive?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const ground = useRef<LiveCanvas | null>(null)
  /** Read by the painter at every frame. */
  const framing = useRef(FRAMINGS[look])
  const picture = GRADIENT_PICTURES[look]

  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const g = LiveCanvas.create(el, (gl) => groundPainter(gl, () => framing.current), { alive })
    if (!g) return
    ground.current = g
    g.onFirst = () => (el.dataset['ready'] = 'true')
    // The first start's first paint: light arrives in the wallpaper (once a session).
    if (!bloomed && el.closest('.f-onboard')) {
      bloomed = true
      g.cue('bloom')
    }
    const lost = (e: Event) => {
      e.preventDefault()
      delete el.dataset['ready']
    }
    el.addEventListener('webglcontextlost', lost)
    return () => {
      el.removeEventListener('webglcontextlost', lost)
      g.dispose()
      ground.current = null
    }
    // Created once; the look and aliveness reach it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    framing.current = FRAMINGS[look]
    ground.current?.live(alive)
  }, [look, alive])

  return (
    <div
      className="yl-backdrop yl-backdrop--gradient"
      data-look={look}
      data-ready
      data-alive={alive ? 'on' : undefined}
      aria-hidden
    >
      <div
        className="yl-backdrop__pic"
        style={{ '--yl-backdrop-picture': `url(${picture})` } as CSSProperties}
      />
      <canvas ref={canvas} className="yl-backdrop__gl" />
    </div>
  )
}
