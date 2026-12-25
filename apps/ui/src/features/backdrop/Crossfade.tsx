import { useEffect, useState, type ReactNode } from 'react'
import type { Look } from '../../theme'
import { shownSource, type BackdropConfig } from './config'
import { decoded } from './scenes'

/** How long one background takes to lie over the other (backdrop.css, `.yl-backdrop-layer`). */
const FADE_MS = 700

/** A background as it was chosen, and the look it is drawn in. */
export interface Shown {
  cfg: BackdropConfig
  look: Look
}

interface Layer extends Shown {
  key: string
}

/** What is one and the same background: anything else about it changes in place. */
const keyOf = ({ cfg, look }: Shown) =>
  cfg.source === 'scene' ? `${cfg.scene} ${look}` : shownSource(cfg)

/**
 * The chosen background, and while another one was just chosen, what stood there until the new picture
 * is decoded and lies over it: never a gap, never a jump, however fast one tries them all.
 */
export function Crossfade({
  cfg,
  look,
  picture,
  children,
}: Shown & {
  /** The still picture a background needs before it can be shown; null for none. */
  picture: (shown: Shown) => string | null
  children: (shown: Shown) => ReactNode
}) {
  const key = keyOf({ cfg, look })
  const [now, setNow] = useState<Layer>({ key, cfg, look })
  const [old, setOld] = useState<Layer[]>([])
  if (now.key !== key) {
    setOld([...old.filter((one) => one.key !== key), now])
    setNow({ key, cfg, look })
  } else if (now.cfg !== cfg || now.look !== look) setNow({ key, cfg, look })
  return [...old, now].map((layer) => (
    <OneLayer
      key={layer.key}
      layer={layer}
      over={old.length > 0}
      leaving={layer === now ? undefined : now.key === 'off' ? 'out' : 'under'}
      picture={picture(layer)}
      onShown={() => setOld([])}
    >
      {layer.key === 'off' ? null : children(layer)}
    </OneLayer>
  ))
}

function OneLayer({
  layer,
  over,
  leaving,
  picture,
  onShown,
  children,
}: {
  layer: Layer
  /** It comes over another one. */
  over: boolean
  /** Another one comes over it, or it goes and nothing follows. */
  leaving: 'under' | 'out' | undefined
  picture: string | null
  onShown: () => void
  children: ReactNode
}) {
  const [shown, setShown] = useState(!over)
  useEffect(() => {
    if (shown) return
    let here = true
    void decoded(picture).then(() => here && setShown(true))
    return () => {
      here = false
    }
  }, [shown, picture])
  const settled = over && shown && !leaving
  useEffect(() => {
    if (!settled) return
    const timer = setTimeout(onShown, FADE_MS)
    return () => clearTimeout(timer)
    // The way to say so is a new function every time; it is said once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled])
  if (!children) return null
  return (
    <div
      className="yl-backdrop-layer"
      data-kind={layer.cfg.source}
      data-scene={layer.cfg.source === 'scene' ? layer.cfg.scene : undefined}
      // The page's sentence keeps to the look of what is seen behind it (home.css).
      data-look={layer.look}
      data-shown={shown || undefined}
      data-leaving={leaving}
      aria-hidden
    >
      {children}
    </div>
  )
}
