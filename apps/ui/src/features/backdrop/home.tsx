import { lazy, Suspense } from 'react'
import { useBackdropAwake } from './awake'
import { BackdropEffect } from './BackdropEffect'
import { GroundCues } from './GroundCues'
import { onGradient, shownSource, useBackdrop } from './config'
import { GradientBackdrop, GRADIENT_PICTURES } from './GradientBackdrop'
import { PictureBackdrop, usePictureUrl } from './PictureBackdrop'
import { useBehindChats } from '../home/ground'
import { useThemeWallpaper } from '../themes'

/** The field's code (the engine and its worker) loads only once the backdrop is turned on. */
const Backdrop = lazy(() => import('./Backdrop').then((m) => ({ default: m.Backdrop })))
/** A theme's wallpaper, and the code that runs one, only with a theme that has one. */
const ThemeBackdrop = lazy(() =>
  import('../themes/ThemeBackdrop').then((m) => ({ default: m.ThemeBackdrop })),
)

/** How fast a theme's wallpaper moves beside Quiet's list. */
const CALM = 0.4

/** The New chat page's backdrop: the theme's own wallpaper, or the person's setting. `calm`: it is
    the neighbour of a list that is read, and takes its time. */
export function HomeBackdrop({ calm = false }: { calm?: boolean }) {
  const { used } = useThemeWallpaper()
  if (!used) return <OwnBackdrop />
  return (
    <Suspense fallback={null}>
      <ThemeBackdrop pace={calm ? CALM : 1} />
    </Suspense>
  )
}

/**
 * The backdrop as set in Settings › Appearance: the gradient, the animation,
 * the user's picture, or nothing at all while it is off. The gradient and the picture carry the
 * chosen effect: a layer over them (Grain, Dither) or their own slow Drift. The page's own arcs are
 * drawn by the page (features/home); where there are none, as in the first run, the gradient stands.
 */
function OwnBackdrop() {
  const cfg = useBackdrop()
  const gradient = onGradient(cfg.source)
  const drift = cfg.source === 'picture' && cfg.effect === 'drift' && cfg.effectAmount > 0
  // The gradient lives unless it is set still or Dither redraws it (awake.ts: never with reduced
  // motion, hidden, unfocused or left alone).
  const alive = gradient && !cfg.still && cfg.effect !== 'dither'
  const moving = useBackdropAwake((drift && !cfg.still) || alive)
  const pictureUrl = usePictureUrl()
  if (gradient || cfg.source === 'picture') {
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
  if (shownSource(cfg) === 'off') return null
  return (
    <Suspense fallback={null}>
      <Backdrop surface="home" />
    </Suspense>
  )
}

/**
 * Behind a chat (Settings › Appearance › Behind chats, off by default): the background of the New
 * chat page, whichever it is, very quiet and still, so a long read stays calm. Only the gradient
 * answers the work cues (a glow while an agent works); it is there for the app's own bands too.
 * Nothing is drawn while the switch is off.
 */
export function ChatBackdrop() {
  const cfg = useBackdrop()
  const picture = usePictureUrl()
  const kind = useBehindChats()
  if (!cfg.behindChats || !kind) return null
  const what = {
    theme: () => <ThemeBackdrop still />,
    gradient: () => (
      <>
        <GradientBackdrop look={cfg.look} />
        <GroundCues on />
      </>
    ),
    pattern: () => <Backdrop surface="chat" />,
    picture: () => picture && <PictureBackdrop url={picture} />,
  }[kind]()
  if (!what) return null
  return (
    <div className="yl-backdrop-chat" data-kind={kind} aria-hidden>
      <Suspense fallback={null}>{what}</Suspense>
    </div>
  )
}
