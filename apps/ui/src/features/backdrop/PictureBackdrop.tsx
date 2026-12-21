import { useEffect, useState, type CSSProperties } from 'react'
import { displayUrl, useKeptPicture, usePictureLook } from './picture'
// `.yl-backdrop` and Settings' `.yl-bg__*` rules. DitherField brings them only with the animation's
// lazy chunk, which never loads when the app starts with the picture.
import '../../styles/features/backdrop.css'

/** The kept picture as a URL to draw (its blur baked in), or null while there is none. */
export function usePictureUrl(): string | null {
  const { picture } = useKeptPicture()
  const { amount, blur } = usePictureLook()
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!picture || amount <= 0) return
    let live = true
    displayUrl(picture, blur).then(
      (next) => live && setUrl(next),
      () => live && setUrl(null),
    )
    return () => {
      live = false
    }
  }, [picture, blur, amount])
  return picture && amount > 0 ? url : null
}

/**
 * The user's picture where the backdrop sits (`.yl-backdrop`: behind the New chat page's
 * content, or inside Settings' miniature), faded in once it has loaded. The picture itself is
 * drawn whole and sharp, covering the page; its strength is how far a calm shade of the page's
 * own ground lies over it, deepest where the page's text sits, so the panels and the words stay
 * calm without washing the picture grey. `drift`: it moves very slowly while `moving`.
 */
export function PictureBackdrop({
  url,
  drift = false,
  moving = false,
  strength = 50,
}: {
  url: string | null
  drift?: boolean
  moving?: boolean
  /** Drift's distance, 0-100. */
  strength?: number
}) {
  const { amount } = usePictureLook()
  const [ready, setReady] = useState(false)
  if (!url) return null
  return (
    <div
      className="yl-backdrop yl-backdrop--picture"
      data-ready={ready || undefined}
      data-drift={drift ? (moving ? 'on' : 'rest') : undefined}
      style={{ '--yl-pic-show': amount / 100, '--yl-drift': strength / 100 } as CSSProperties}
      aria-hidden
    >
      <img
        className="yl-backdrop__pic"
        src={url}
        alt=""
        decoding="async"
        draggable={false}
        onLoad={() => setReady(true)}
      />
    </div>
  )
}
