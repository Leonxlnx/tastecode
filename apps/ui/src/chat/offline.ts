import { useSyncExternalStore } from 'react'
import { parseSourceId } from '../engine/core/sources'

const listen = (changed: () => void) => {
  window.addEventListener('online', changed)
  window.addEventListener('offline', changed)
  return () => {
    window.removeEventListener('online', changed)
    window.removeEventListener('offline', changed)
  }
}

/** What the line of a turn under way says while its model can't be reached from here. */
export const NO_INTERNET = 'No internet connection'

/**
 * Whether this computer is known to have no network at all, which an agent (`source`) whose model
 * is asked over the internet then waits for. An API connection may lead to a model on this very
 * computer, so nothing is said of one.
 */
export function useOffline(source: string | undefined): boolean {
  const offline = useSyncExternalStore(
    listen,
    () => navigator.onLine === false,
    () => false,
  )
  return offline && !(source && parseSourceId(source)?.connectionId)
}
