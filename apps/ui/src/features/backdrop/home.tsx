import { lazy, Suspense } from 'react'
import { useBackdrop } from './config'

/** The field's code (the engine and its worker) loads only once the backdrop is turned on. */
const Backdrop = lazy(() => import('./Backdrop').then((m) => ({ default: m.Backdrop })))

/** The New chat page's backdrop, as set in Settings › Appearance; nothing at all while it is off. */
export function HomeBackdrop() {
  const cfg = useBackdrop()
  if (cfg.source === 'off' || cfg.amount <= 0) return null
  return (
    <Suspense fallback={null}>
      <Backdrop surface="home" />
    </Suspense>
  )
}
