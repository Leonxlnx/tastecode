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
  const [come, setCome] = useState(false)
  return (
    <span className="yl-av" style={{ width: size, height: size }} aria-hidden>
      <span className="yl-av__letter">{(who[0] ?? '?').toUpperCase()}</span>
      {src && !failed && (
        <img
          src={src}
          alt=""
          draggable={false}
          data-come={come || undefined}
          // One that is at hand is there with the letter's first frame; one that comes fades over it.
          ref={(img) => {
            if (img?.complete && img.naturalWidth) setCome(true)
          }}
          onLoad={() => setCome(true)}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  )
}
