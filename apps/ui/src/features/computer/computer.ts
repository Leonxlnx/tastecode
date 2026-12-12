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

/** The desktop shell's key that stops computer use. The shell learns from the server, not from
    this page, when an agent uses the computer. */
const shell = host.engine ? shellBridge() : undefined

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'computer.state') return
    state = message.computer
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

shell?.onStopComputerUse?.(() => stopAllComputerUse())

/** Whether this chat uses the computer right now. */
export const useUsingComputer = (chat: string | null) =>
  useSyncExternalStore(subscribe, () =>
    chat === null ? false : state.using.some((one) => one.chat === chat),
  )

export const setComputerUse = (on: boolean) => host.send({ type: 'computer.enable', on })
export const stopComputerUse = (chat: string) => host.send({ type: 'computer.stop', chat })
export const stopAllComputerUse = () => host.send({ type: 'computer.stopAll' })
