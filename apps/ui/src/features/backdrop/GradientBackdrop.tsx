// `.yl-backdrop` and its gradient live with the other backdrop rules; this loads them without the
// animation's lazy chunk.
import '../../styles/features/backdrop.css'

/**
 * The default backdrop: a still wallpaper in the logo's colours (blue-violet low on the left,
 * magenta low on the right, deep navy rising from the bottom edge), drawn by CSS alone. No canvas,
 * no worker, no animation: it is painted once and never again while a chat streams.
 */
export function GradientBackdrop() {
  return <div className="yl-backdrop yl-backdrop--gradient" data-ready aria-hidden />
}
