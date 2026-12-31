import type { ChatItem } from '@yolren/contracts'
import { useState, useSyncExternalStore } from 'react'
import { parseSourceId } from '../engine/core/sources'

/** Calls `changed` whenever this computer's network comes or goes. */
export const listenOnline = (changed: () => void) => {
  window.addEventListener('online', changed)
  window.addEventListener('offline', changed)
  return () => {
    window.removeEventListener('online', changed)
    window.removeEventListener('offline', changed)
  }
}

/** What the line of a turn under way says while its model can't be reached from here. */
export const NO_INTERNET = 'No internet connection'

/** The newest row that came of the model's answer. */
const answered = (items: ChatItem[]) =>
  items.findLast((item) => item.kind === 'text' || item.kind === 'thinking' || item.kind === 'tool')
    ?.id

/**
 * Whether this computer is known to have no network at all, which an agent (`source`) whose model
 * is asked over the internet then waits for. An API connection may lead to a model on this very
 * computer, so nothing is said of one. Nor once the agent has gone on without a network: its model
 * answers, so it is here too, or the computer is wrong about its network (some VPNs do that).
 * `items`: the chat's, once they are here.
 */
export function useOffline(source: string | undefined, items: ChatItem[] | null): boolean {
  const none = useSyncExternalStore(
    listenOnline,
    () => navigator.onLine === false,
    () => false,
  )
  const offline = none && items !== null
  const newest = offline ? answered(items) : undefined
  const [lost, setLost] = useState<{ newest: string | undefined } | null>(null)
  if (offline !== (lost !== null)) setLost(offline ? { newest } : null)
  if (!offline || (lost && lost.newest !== newest)) return false
  return !(source && parseSourceId(source)?.connectionId)
}
