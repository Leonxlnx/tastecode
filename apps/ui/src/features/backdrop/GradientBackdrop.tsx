import type { CSSProperties } from 'react'
import corner from '../../assets/backdrop/corner.png'
import deeper from '../../assets/backdrop/deeper.png'
import logo from '../../assets/backdrop/logo.png'
import type { GradientLook } from './config'
// `.yl-backdrop` and its gradient live with the other backdrop rules; this loads them without the
// animation's lazy chunk.
import '../../styles/features/backdrop.css'

/** The pictures, made from the logo by scripts/backdrop-logo.mjs. */
const PICTURES: Record<GradientLook, string> = { logo, deeper, corner }

/**
 * The default backdrop: the logo's own ground (its blue-violet field, the magenta-to-pink band, the
 * navy outside it) enlarged to the page, deeper where the page's text sits. A still picture: no
 * canvas, no worker, no animation; it is painted once and never again while a chat streams.
 */
export function GradientBackdrop({ look }: { look: GradientLook }) {
  return (
    <div
      className="yl-backdrop yl-backdrop--gradient"
      data-look={look}
      data-ready
      style={{ '--yl-backdrop-picture': `url(${PICTURES[look]})` } as CSSProperties}
      aria-hidden
    />
  )
}
