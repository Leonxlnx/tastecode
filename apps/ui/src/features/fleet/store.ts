import type { FleetAction, FleetAnswer, FleetState } from '@harness/contracts'
import { useSyncExternalStore } from 'react'
import { host, request } from '../../host'

let current: FleetState | null = null
const listeners = new Set<() => void>()
let watching = false
function subscribe(fn: () => void) {
  listeners.add(fn)
  if (!watching && host.engine && host.on) {
    watching = true
    host.on((message) => {
      if (message.type !== 'fleet.state') return
      current = message.state
      for (const listener of listeners) listener()
    })
    host.send({ type: 'fleet.watch' })
  }
  return () => {
    listeners.delete(fn)
  }
}
export const fleetNow = () => current
/** Hears each new state, for what is no component. */
export const onFleet = subscribe
export const useFleet = () => useSyncExternalStore(subscribe, fleetNow)
export async function fleetAction(action: FleetAction): Promise<FleetAnswer> {
  if (!host.engine) throw new Error('Open Syntax on the desktop to manage devices.')
  const response = await request((id) => ({ type: 'fleet.act', id, action }), 'fleet.answer')
  if (!response.answer) throw new Error(response.error ?? 'Device request failed.')
  return response.answer
}
