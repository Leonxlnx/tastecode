/**
 * Computer use as the window knows it: whether agents may use this computer's screen, mouse
 * and keyboard, and which chats use it now. A small store outside React, read with
 * useComputerUse(), fed by the engine's `computer.state` (engine/computer/service.ts), which
 * answers from TasteCode's server. Asked for the first time when something reads it.
 *
 * Without a server to ask (a plain browser with no engine) there's no computer use: the state
 * says so at once, and nothing shows it.
 */
import { useSyncExternalStore } from 'react'
import type { ComputerUseState } from '@yolren/contracts'
import { host } from '../../host'
import { shellBridge } from '../../shell'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const NOTHING: ComputerUseState = { known: false, available: false, enabled: false, using: [] }

let state: ComputerUseState = host.engine ? NOTHING : { ...NOTHING, known: true }
let watching = false
const listeners = new Set<() => void>()

/** The desktop shell shows over every app that an agent uses the computer, and has a key
    that stops it: told after every change, from the start. */
const shell = host.engine ? shellBridge() : undefined
let told: boolean | undefined
const tellShell = () => {
  const using = state.using.length > 0
  if (using === told) return
  told = using
  shell?.reportComputerUse?.(using)
}

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'computer.state') return
    state = message.computer
    tellShell()
    for (const listener of listeners) listener()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!watching && host.engine) {
    watching = true
    host.send({ type: 'computer.watch' })
  }
  return () => void listeners.delete(listener)
}

export const useComputerUse = () => useSyncExternalStore(subscribe, () => state)

if (shell?.reportComputerUse) {
  tellShell()
  shell.onStopComputerUse?.(() => stopAllComputerUse())
  // Heard from the start, so the shell knows even before anything on screen reads it.
  subscribe(() => {})
}

/** Whether this chat uses the computer right now. */
export const useUsingComputer = (chat: string | null) =>
  useSyncExternalStore(subscribe, () =>
    chat === null ? false : state.using.some((one) => one.chat === chat),
  )

export const setComputerUse = (on: boolean) => host.send({ type: 'computer.enable', on })
export const stopComputerUse = (chat: string) => host.send({ type: 'computer.stop', chat })
export const stopAllComputerUse = () => host.send({ type: 'computer.stopAll' })
