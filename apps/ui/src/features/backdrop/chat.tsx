import { lazy, Suspense } from 'react'
import { useBackdrop } from './config'
import '../../styles/features/backdrop.css'

/** The field's code (the engine and its worker) loads only once the band is turned on. */
const Backdrop = lazy(() => import('./Backdrop').then((m) => ({ default: m.Backdrop })))

/**
 * The band of the field behind a chat's chat box (Sable's "Sessions" amount), as set in Settings ›
 * Appearance › Behind a chat; nothing at all while its amount is 0 (the default) or the background
 * is off. Lit and quicker while the agent works.
 */
export function ChatBackdrop({ working }: { working: boolean }) {
  const cfg = useBackdrop()
  if (cfg.source === 'off' || cfg.chatAmount <= 0) return null
  return (
    <div className="f-chat-band" aria-hidden>
      <Suspense fallback={null}>
        <Backdrop surface="chat" working={working} />
      </Suspense>
    </div>
  )
}
