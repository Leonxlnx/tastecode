import { useEffect, useRef, type CSSProperties } from 'react'
import far from '../../assets/backdrop/far.png'
import icon from '../../assets/backdrop/icon.png'
import logo from '../../assets/backdrop/logo.png'
import rim from '../../assets/backdrop/rim.png'
import turned from '../../assets/backdrop/turned.png'
import wide from '../../assets/backdrop/wide.png'
import type { GradientLook } from './config'
import { FRAMINGS } from './ground'
import { Ground } from './ground-gl'
// `.yl-backdrop` and its gradient live with the other backdrop rules; this loads them without the
// animation's lazy chunk.
import '../../styles/features/backdrop.css'

/** The stills, made from the icon by scripts/backdrop-logo.mjs (first paint, and under Dither). */
export const GRADIENT_PICTURES: Record<GradientLook, string> = {
  logo,
  icon,
  rim,
  far,
  wide,
  turned,
}

let bloomed = false

/**
 * The default backdrop: the app icon's own ground (measured from it, ground.ts), framed in the page.
 * The still picture paints at once; the shader (ground-gl.ts) draws the same picture over it, at the
 * page's exact size, and lets it live while `alive`.
 */
export function GradientBackdrop({ look, alive = false }: { look: GradientLook; alive?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const ground = useRef<Ground | null>(null)
  const framing = FRAMINGS[look]
  const picture = GRADIENT_PICTURES[look]

  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const g = Ground.create(el, { framing, alive })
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
    // Created once; framing and aliveness reach it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    ground.current?.set({ framing, alive })
  }, [framing, alive])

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
