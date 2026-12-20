import { lazy, Suspense } from 'react'
import { useBackdrop } from './config'
import { GradientBackdrop } from './GradientBackdrop'
import { PictureBackdrop } from './PictureBackdrop'

/** The field's code (the engine and its worker) loads only once the backdrop is turned on. */
const Backdrop = lazy(() => import('./Backdrop').then((m) => ({ default: m.Backdrop })))

/**
 * The New chat page's backdrop, as set in Settings › Appearance: the gradient, the animation,
 * the user's picture, or nothing at all while it is off.
 */
export function HomeBackdrop() {
  const cfg = useBackdrop()
  if (cfg.source === 'gradient') return <GradientBackdrop look={cfg.look} />
  if (cfg.source === 'picture') return <PictureBackdrop />
  if (cfg.source === 'off' || cfg.amount <= 0) return null
  return (
    <Suspense fallback={null}>
      <Backdrop surface="home" />
    </Suspense>
  )
}
