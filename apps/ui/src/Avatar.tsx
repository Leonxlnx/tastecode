/**
 * Someone's picture from GitHub (the pull requests page, Settings' GitHub section), with
 * their first letter on grey under it: shown while it loads, and if it never does. Only
 * GitHub's avatar addresses reach here (the host's github.ts). Styles: desktop.css.
 */
import { useState } from 'react'

export function Avatar({
  who,
  src,
  size: sizeIn,
}: {
  who: string
  src?: string | undefined
  size?: number
}) {
  const size = sizeIn ?? 20
  const [failed, setFailed] = useState(false)
  return (
    <span className="yl-av" style={{ width: size, height: size }} aria-hidden>
      <span className="yl-av__letter">{(who[0] ?? '?').toUpperCase()}</span>
      {src && !failed && <img src={src} alt="" draggable={false} onError={() => setFailed(true)} />}
    </span>
  )
}
