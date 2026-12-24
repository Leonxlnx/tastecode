/**
 * The devices TasteCode's server runs, as the window knows them (the right panel's Simulator
 * tool off macOS: panel/Devices.tsx). A small store outside React, read with useDevices(),
 * fed by the engine's `devices.state` (engine/devices/service.ts). Asked for the first time
 * when something reads it.
 *
 * When the agent of the chat on screen opens a device, the right panel brings the Simulator
 * tool up (useDevicesPanel) and the tool shows that device first.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { DevicesState } from '@yolren/contracts'
import { host } from '../host'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const NOTHING: DevicesState = {
  known: false,
  available: false,
  on: false,
  agents: false,
  platforms: [],
  devices: [],
}

let state: DevicesState = host.engine ? NOTHING : { ...NOTHING, known: true }
/** The device the agent opened last, shown first. */
let opened: string | null = null
let watching = false
const listeners = new Set<() => void>()
const openers = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

if (host.engine) {
  host.on((message) => {
    if (message.type === 'devices.state') {
      state = message.devices
      tell()
    } else if (message.type === 'devices.opened') {
      opened = message.device
      tell()
      for (const open of openers) open()
    }
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!watching && host.engine) {
    watching = true
    host.send({ type: 'devices.watch' })
  }
  return () => void listeners.delete(listener)
}

export const useDevices = () => useSyncExternalStore(subscribe, () => state)
/** The device the agent opened last (null: none). */
export const useOpenedDevice = () => useSyncExternalStore(subscribe, () => opened)

export const refreshDevices = () => host.send({ type: 'devices.refresh' })
export const setUpDevices = () => host.send({ type: 'devices.setup' })
export const letAgentsUseDevices = (on: boolean) => host.send({ type: 'devices.agents', on })
export const startDevice = (device: string) => host.send({ type: 'devices.start', device })
export const stopDevice = (device: string) => host.send({ type: 'devices.stop', device })

/** The tool's own devices off macOS: TasteCode's server's (the host's iOS ones are a Mac's). */
export const serverDevices = !navigator.userAgent.includes('Mac') && host.engine

/**
 * The right panel's part: when the agent of the chat on screen opens a device, the
 * Simulator tool comes up (`open`: the panel's way to open a tool).
 */
export function useDevicesPanel(open: (tool: 'simulator') => void) {
  const latest = useRef(open)
  useEffect(() => {
    latest.current = open
  })
  useEffect(() => {
    if (!serverDevices) return
    const bringUp = () => latest.current('simulator')
    openers.add(bringUp)
    return () => void openers.delete(bringUp)
  }, [])
}

/** "Android 15", "iOS 18.2": a device's system, as its row says it. The server names the system in
    most versions itself ("Android 16.0"). */
export function systemOf(device: { platform: 'ios' | 'android'; version: string }) {
  const name = device.platform === 'ios' ? 'iOS' : 'Android'
  if (device.version.startsWith(name)) return device.version
  return device.version ? `${name} ${device.version}` : name
}
