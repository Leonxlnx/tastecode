import { lazy, Suspense } from 'react'
import { useBackdropAwake } from './awake'
import { BackdropEffect } from './BackdropEffect'
import { GroundCues } from './GroundCues'
import { useBackdrop } from './config'
import { GradientBackdrop, GRADIENT_PICTURES } from './GradientBackdrop'
import { PictureBackdrop, usePictureUrl } from './PictureBackdrop'
import { useThemeWallpaper } from '../themes'

/** The field's code (the engine and its worker) loads only once the backdrop is turned on. */
const Backdrop = lazy(() => import('./Backdrop').then((m) => ({ default: m.Backdrop })))
/** A theme's wallpaper, and the code that runs one, only with a theme that has one. */
const ThemeBackdrop = lazy(() =>
  import('../themes/ThemeBackdrop').then((m) => ({ default: m.ThemeBackdrop })),
)

/** The New chat page's backdrop: the theme's own wallpaper, or the person's setting. */
export function HomeBackdrop() {
  const { used } = useThemeWallpaper()
  if (!used) return <OwnBackdrop />
  return (
    <Suspense fallback={null}>
      <ThemeBackdrop />
    </Suspense>
  )
}

/**
 * The backdrop as set in Settings › Appearance: the gradient, the animation,
 * the user's picture, or nothing at all while it is off. The gradient and the picture carry the
 * chosen effect: a layer over them (Grain, Dither) or their own slow Drift.
 */
function OwnBackdrop() {
  const cfg = useBackdrop()
  const gradient = cfg.source === 'gradient'
  const drift = cfg.source === 'picture' && cfg.effect === 'drift' && cfg.effectAmount > 0
  // The gradient lives unless it is set still or Dither redraws it (awake.ts: never with reduced
  // motion, hidden, unfocused or left alone).
  const alive = gradient && !cfg.still && cfg.effect !== 'dither'
  const moving = useBackdropAwake(drift || alive)
  const pictureUrl = usePictureUrl()
  if (cfg.source === 'gradient' || cfg.source === 'picture') {
    return (
      <>
        {gradient ? (
          <>
            <GradientBackdrop look={cfg.look} alive={alive && moving} />
            <GroundCues on={alive} />
          </>
        ) : (
          <PictureBackdrop
            url={pictureUrl}
            drift={drift}
            moving={moving}
            strength={cfg.effectAmount}
          />
        )}
        <BackdropEffect
          effect={cfg.effect}
          amount={cfg.effectAmount}
          src={gradient ? GRADIENT_PICTURES[cfg.look] : pictureUrl}
          fit={gradient ? 'stretch' : 'cover'}
        />
      </>
    )
  }
  if (cfg.source === 'off' || cfg.amount <= 0) return null
  return (
    <Suspense fallback={null}>
      <Backdrop surface="home" />
    </Suspense>
  )
}

/**
 * Behind a chat (Settings › Appearance › Behind chats, off by default): the same gradient, very
 * quiet and still, so a long read stays calm. It only answers the work cues (a glow while an agent
 * works). Nothing is drawn unless the gradient is the background and the switch is on.
 */
export function ChatBackdrop() {
  const cfg = useBackdrop()
  // The app's gradient belongs to its own background, not under a theme's wallpaper.
  const { used } = useThemeWallpaper()
  const on = cfg.source === 'gradient' && cfg.behindChats && !used
  if (!on) return null
  return (
    <div className="yl-backdrop-chat" aria-hidden>
      <GradientBackdrop look={cfg.look} />
      <GroundCues on />
    </div>
  )
}
