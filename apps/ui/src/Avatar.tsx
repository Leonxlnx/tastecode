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
