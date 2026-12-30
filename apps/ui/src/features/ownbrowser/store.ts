/**
 * The ways into the browser you already use, as the window knows them (Settings › Browser): a
 * small store outside React, read with useOwnBrowser(), fed by the engine's `ownBrowser.state`
 * (engine/ownbrowser/service.ts). Without a server to ask there are none, and the group stays out.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { OwnBrowserState } from '@yolren/contracts'
import { host } from '../../host'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

let state: OwnBrowserState = { ways: [] }
const listeners = new Set<() => void>()

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'ownBrowser.state') return
    state = message.ownBrowser
    for (const listener of listeners) listener()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

const look = () => {
  if (host.engine) host.send({ type: 'ownBrowser.watch' })
}

/** Looked at again when you come back to the window: from your browser, with its part done. */
export function useOwnBrowser(): OwnBrowserState {
  useEffect(() => {
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [])
  return useSyncExternalStore(subscribe, () => state)
}

export const setOwnBrowser = (id: string, on: boolean) =>
  host.send({ type: 'ownBrowser.set', id, on })
