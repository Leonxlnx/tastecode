/**
 * Phone access as the window knows it (Settings › Phone): whether phones may connect, the
 * pairing code this window opened, the paired phones. A small store outside React, read with
 * usePhone(), fed by the engine's `phone.state` (engine/phone/service.ts), which answers from
 * TasteCode's server. Asked for the first time when something reads it (Settings' nav row),
 * as the classic client asked when Settings opened.
 *
 * Without a server to ask (a plain browser with no engine) there's no phone access: the
 * state says so at once, and Settings leaves Phone out.
 */
import { useSyncExternalStore } from 'react'
import type { PhoneState } from '@yolren/contracts'
import { host } from '../../host'
import { ago } from '../../when'
import { notifyLevel } from '../notify/choices'
import { placeTag } from '../notify/places'
import { sendNote } from '../notify/tell'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const NOTHING: PhoneState = {
  known: false,
  available: false,
  enabled: false,
  listening: false,
  serverName: '',
  port: 0,
  addresses: [],
  devices: [],
}

let state: PhoneState = host.engine ? NOTHING : { ...NOTHING, known: true }
let watching = false
const listeners = new Set<() => void>()

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'phone.state') return
    const next = message.phone
    if (state.known && next.paired && !location.hash.startsWith('#side-chat')) {
      const added = next.devices.find(
        (device) => !state.devices.some((old) => old.id === device.id),
      )
      if (added && notifyLevel() !== 'off')
        sendNote({
          tag: placeTag('phone'),
          kind: 'done',
          title: 'Phone paired',
          body: added.name,
        })
    }
    state = next
    for (const listener of listeners) listener()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!watching && host.engine) {
    watching = true
    host.send({ type: 'phone.watch' })
  }
  return () => void listeners.delete(listener)
}

export const usePhone = () => useSyncExternalStore(subscribe, () => state)

export const setPhoneAccess = (on: boolean) => host.send({ type: 'phone.enable', on })
export const pairPhone = () => host.send({ type: 'phone.pair' })
export const cancelPairing = () => host.send({ type: 'phone.cancel' })
export const removePhone = (device: string) => host.send({ type: 'phone.remove', device })

/** When a phone or another device that isn't connected was last seen. */
export const lastSeen = (at: number | undefined, now: number): string =>
  at === undefined ? 'Not connected' : `Seen ${ago(at, now)}`

/** What's left of a code, as m:ss. */
export function timeLeft(expiresAt: number, now: number): string {
  const left = Math.max(0, expiresAt - now)
  const minutes = Math.floor(left / 60_000)
  const seconds = Math.floor((left % 60_000) / 1_000)
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}
