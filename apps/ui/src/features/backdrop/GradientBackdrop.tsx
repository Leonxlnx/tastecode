import type { CSSProperties } from 'react'
import bright from '../../assets/backdrop/bright.png'
import corner from '../../assets/backdrop/corner.png'
import deeper from '../../assets/backdrop/deeper.png'
import logo from '../../assets/backdrop/logo.png'
import type { GradientLook } from './config'
// `.yl-backdrop` and its gradient live with the other backdrop rules; this loads them without the
// animation's lazy chunk.
import '../../styles/features/backdrop.css'

/** The pictures, made from the logo by scripts/backdrop-logo.mjs. */
export const GRADIENT_PICTURES: Record<GradientLook, string> = { logo, bright, deeper, corner }

/**
 * The default backdrop: the logo's own ground (its blue-violet field, the magenta-to-pink band, the
 * navy outside it) enlarged to the page, deeper where the page's text sits. A still picture: no
 * canvas, no worker; painted once. `drift`: the ring's highlight travels along it while `moving`.
 */
export function GradientBackdrop({
  look,
  drift = false,
  moving = false,
  strength = 50,
}: {
  look: GradientLook
  drift?: boolean
  moving?: boolean
  /** Drift's distance, 0-100. */
  strength?: number
}) {
  return (
    <div
      className="yl-backdrop yl-backdrop--gradient"
      data-look={look}
      data-ready
      data-drift={drift ? (moving ? 'on' : 'rest') : undefined}
      style={{ '--yl-drift': strength / 100 } as CSSProperties}
      aria-hidden
    >
      <div
        className="yl-backdrop__pic"
        style={{ '--yl-backdrop-picture': `url(${GRADIENT_PICTURES[look]})` } as CSSProperties}
      />
      {/* Drift: the ring's highlight travels along it; the picture itself holds still. */}
      {drift && (
        <div className="yl-backdrop__sweep">
          <i />
        </div>
      )}
    </div>
  )
}
