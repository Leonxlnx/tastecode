import { lazy, Suspense } from 'react'
import { useBackdropAwake } from './awake'
import { BackdropEffect } from './BackdropEffect'
import { Crossfade, type Shown } from './Crossfade'
import { GroundCues } from './GroundCues'
import { shownSource, useBackdrop } from './config'
import { GradientBackdrop, GRADIENT_PICTURES } from './GradientBackdrop'
import { PictureBackdrop, usePictureUrl } from './PictureBackdrop'
import { SceneBackdrop } from './SceneBackdrop'
import { SCENES } from './scenes'
import { useShownLook, useThemeWallpaper } from '../themes'

/** The field's code (the engine and its worker) loads only once the backdrop is turned on. */
const Backdrop = lazy(() => import('./Backdrop').then((m) => ({ default: m.Backdrop })))
/** A theme's wallpaper, and the code that runs one, only with a theme that has one. */
const ThemeBackdrop = lazy(() =>
  import('../themes/ThemeBackdrop').then((m) => ({ default: m.ThemeBackdrop })),
)

/** The background behind the New chat page; `miniature`: as Settings shows it, standing. */
export function HomeBackdrop({ miniature = false }: { miniature?: boolean }) {
  const { used } = useThemeWallpaper()
  if (!used) return <OwnBackdrop miniature={miniature} />
  return (
    <Suspense fallback={null}>
      <ThemeBackdrop still={miniature} />
    </Suspense>
  )
}

/** The still picture a background of the app's own is first seen as; null for one without. */
const stillOf = ({ cfg, look }: Shown): string | null =>
  cfg.source === 'scene'
    ? SCENES[cfg.scene].still[look]
    : cfg.source === 'gradient'
      ? GRADIENT_PICTURES[cfg.look]
      : null

/** The still picture New chat opens with, for what wants to arrive together with it. */
export function useHomePicture(): string | null {
  const cfg = useBackdrop()
  const look = useShownLook()
  const { used } = useThemeWallpaper()
  return used ? null : stillOf({ cfg, look })
}

/**
 * The backdrop as set in Settings › Appearance: one of the app's pictures, the gradient, the
 * animation, the user's picture, or nothing at all while it is off; from one to the other in a soft
 * fade. The gradient and the user's picture carry the chosen effect: a layer over them (Grain,
 * Dither) or their own slow Drift.
 */
function OwnBackdrop({ miniature }: { miniature: boolean }) {
  const cfg = useBackdrop()
  const look = useShownLook()
  const pictureUrl = usePictureUrl()
  const picture = (shown: Shown) =>
    shown.cfg.source === 'picture' ? pictureUrl : stillOf(shown)
  return (
    <Crossfade cfg={cfg} look={look} picture={picture}>
      {(shown) => <OneBackdrop {...shown} pictureUrl={pictureUrl} miniature={miniature} />}
    </Crossfade>
  )
}

function OneBackdrop({
  cfg,
  look,
  pictureUrl,
  miniature,
}: Shown & { pictureUrl: string | null; miniature: boolean }) {
  const { source } = cfg
  const drift = source === 'picture' && cfg.effect === 'drift' && cfg.effectAmount > 0
  // The gradient lives unless Dither redraws it, a picture of the app's always may.
  const alive =
    !miniature &&
    !cfg.still &&
    (source === 'scene' || (source === 'gradient' && cfg.effect !== 'dither'))
  // awake.ts: never with reduced motion, hidden, unfocused or left alone.
  const moving = useBackdropAwake((drift && !cfg.still && !miniature) || alive)
  if (source === 'scene')
    return (
      <>
        <SceneBackdrop id={cfg.scene} look={look} living={alive} moving={moving} />
        <GroundCues on={alive && SCENES[cfg.scene].answers === true} />
      </>
    )
  if (source === 'pattern')
    return (
      <Suspense fallback={null}>
        <Backdrop surface={miniature ? 'preview' : 'home'} />
      </Suspense>
    )
  const gradient = source === 'gradient'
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

/**
 * Behind a chat (Settings › Appearance › Behind chats, off by default): the background of the New
 * chat page, whichever it is, very quiet and still, so a long read stays calm. Only the gradient
 * answers the work cues (a glow while an agent works).
 * Nothing is drawn while the switch is off.
 */
export function ChatBackdrop() {
  const cfg = useBackdrop()
  const look = useShownLook()
  const picture = usePictureUrl()
  const { used, wallpaper } = useThemeWallpaper()
  const source = shownSource(cfg)
  const kind = used
    ? wallpaper?.kind === 'colour'
      ? null
      : 'theme'
    : source === 'off'
      ? null
      : source
  if (!cfg.behindChats || !kind) return null
  const what = {
    theme: () => <ThemeBackdrop still />,
    scene: () => <SceneBackdrop key={`${cfg.scene} ${look}`} id={cfg.scene} look={look} />,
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
