import { useEffect, useState, type CSSProperties } from 'react'
import { displayUrl, useKeptPicture, usePictureLook } from './picture'
// `.yl-backdrop` and Settings' `.yl-bg__*` rules. DitherField brings them only with the animation's
// lazy chunk, which never loads when the app starts with the picture.
import '../../styles/features/backdrop.css'

/**
 * The user's picture where the animated background sits (`.yl-backdrop`: behind the New chat
 * page's content, or inside Settings' miniature), faded in once it has loaded. Its strength is
 * its opacity over the page's own ground, so dark and light keep their ground under it. Nothing
 * is mounted while there is no picture or its amount is 0.
 */
export function PictureBackdrop() {
  const { picture } = useKeptPicture()
  const { amount, blur } = usePictureLook()
  const [url, setUrl] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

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

  if (!picture || amount <= 0 || !url) return null
  return (
    <div
      className="yl-backdrop yl-backdrop--picture"
      data-ready={ready || undefined}
      style={{ '--dither-opacity': amount / 100 } as CSSProperties}
      aria-hidden
    >
      <img src={url} alt="" decoding="async" draggable={false} onLoad={() => setReady(true)} />
    </div>
  )
}
