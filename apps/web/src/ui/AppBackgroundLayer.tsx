import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react'
import {
  dimFactor,
  effectStrength,
  isWindowTranslucent,
  type AppBackground,
} from '../app-background.js'
import {
  backgroundDisplayImage,
  indexedDbBackgroundImages,
  type BackgroundImageStore,
} from '../app-background-image.js'
import { effectPatternStyle, type EffectPatternStyle } from '../app-background-patterns.js'
import { AppBackgroundField } from './AppBackgroundField.js'
import { AppBackgroundMotion } from './AppBackgroundMotion.js'
import '../styles/app-background.css'

type LayerStyle = CSSProperties &
  EffectPatternStyle & { '--app-bg-image'?: string; '--app-bg-dim'?: string }

/**
 * How long the Blur slider has to rest before the display copy is rebuilt.
 * Each rebuild blurs and encodes the whole picture, so a drag rebuilds once
 * it pauses, not on every step.
 */
export const BLUR_SETTLE_MS = 220

/**
 * The window background itself: root attributes that turn the sidebar and
 * chat into panes (see app-background.css), and the layer behind them. Lazy,
 * so its stylesheet is fetched only while translucency or a background is on.
 */
export function AppBackgroundLayer(props: {
  background: AppBackground
  images?: BackgroundImageStore | undefined
  /**
   * Settings covers the whole window: an effect stops moving behind it and the still
   * tile stays, so nothing draws 30 times a second where no one can see it.
   */
  covered?: boolean | undefined
  /**
   * Whether the OS draws behind the window. Without it a translucent window
   * stays solid and Style None shows the window's own field on ink.
   */
  material?: boolean | undefined
  /** The empty new-chat page is showing: the field's light rises behind it. */
  home?: boolean | undefined
}) {
  const { mode, effect, image, dim, blur } = props.background
  const effectiveMode =
    mode !== 'none'
      ? mode
      : isWindowTranslucent(props.background) && props.material !== false
        ? 'transparent'
        : 'field'
  const images = props.images ?? indexedDbBackgroundImages

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset['appBg'] = effectiveMode
    if (effectiveMode === 'effect') root.dataset['appBgEffect'] = effect
    else delete root.dataset['appBgEffect']
    return () => {
      delete root.dataset['appBg']
      delete root.dataset['appBgEffect']
    }
  }, [effectiveMode, effect])

  const settledBlur = useSettled(blur, BLUR_SETTLE_MS)
  const imageUrl = useBackgroundImageUrl(
    effectiveMode === 'image' ? image : undefined,
    settledBlur,
    images,
  )
  const [moving, setMoving] = useState(false)

  // Style None: the window's own dither field, over the OS backdrop where the
  // window is translucent and over ink where it is solid.
  if (effectiveMode === 'transparent' || effectiveMode === 'field') {
    return (
      <div className="app-bg" data-mode={effectiveMode} aria-hidden>
        {props.covered ? null : <AppBackgroundField surface={props.home ? 'home' : 'chat'} />}
      </div>
    )
  }
  const style: LayerStyle = {
    '--app-bg-dim': dimFactor(dim),
    // The still tile stays ready underneath, for wherever the canvas cannot draw.
    ...(effectiveMode === 'effect' ? effectPatternStyle(effect) : {}),
  }
  if (imageUrl) style['--app-bg-image'] = `url("${imageUrl}")`
  return (
    <div
      className="app-bg"
      data-mode={effectiveMode}
      data-effect={effectiveMode === 'effect' ? effect : undefined}
      data-motion={effectiveMode === 'effect' && moving ? '' : undefined}
      data-ready={imageUrl ? '' : undefined}
      style={style}
      aria-hidden
    >
      {effectiveMode !== 'effect' || props.covered ? null : effect === 'dither' ? (
        // Dither is the window's own field (Sable's), drawn as strongly as Dim says.
        <AppBackgroundField surface={props.home ? 'home' : 'chat'} strength={effectStrength(dim)} />
      ) : (
        <AppBackgroundMotion effect={effect} onDrawing={setMoving} />
      )}
    </div>
  )
}

/** `value`, once it has stayed the same for `delay` ms; the first value at once. */
function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    if (Object.is(value, settled)) return
    const timer = setTimeout(() => setSettled(value), delay)
    return () => clearTimeout(timer)
  }, [value, settled, delay])
  return settled
}

/**
 * A blob: URL for the stored image's display copy at `blur`. The previous
 * URL stays on screen until the next one is ready, so a new blur swaps in
 * without the picture fading out; each URL is revoked once it is replaced.
 */
function useBackgroundImageUrl(
  revision: string | undefined,
  blur: number,
  images: BackgroundImageStore,
): string | undefined {
  const [url, setUrl] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!revision) {
      setUrl(undefined)
      return
    }
    let cancelled = false
    void images
      .load()
      .then((stored) => (stored ? backgroundDisplayImage(stored, images, blur) : undefined))
      .then((blob) => {
        if (cancelled || !blob) return
        setUrl(URL.createObjectURL(blob))
      })
      .catch(() => {
        // An unreadable image leaves the plain background; Settings can replace it.
      })
    return () => {
      cancelled = true
    }
  }, [revision, blur, images])
  useEffect(() => {
    if (!url) return
    return () => URL.revokeObjectURL(url)
  }, [url])
  return url
}
