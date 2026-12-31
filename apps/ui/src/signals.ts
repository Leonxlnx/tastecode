/**
 * The window's line to the desktop shell for its signals and TasteCode's updates: one
 * `updates` for the window (the update button, Settings › About), and `watchChats`, which
 * the window's main page starts once (pages/NewDesign.tsx): it tells the shell about the
 * chats (attention.ts) and opens a chat whose notification was pressed.
 *
 * The server's half (the running count read afresh, stopping turns, comparing a checkout)
 * goes through the engine's `shell.*` messages (engine/shell/service.ts).
 */
import { useSyncExternalStore } from 'react'
import { createChatSignals, modeOf, type ChatSignals } from './attention'
import { notifyLevel } from './features/notify/choices'
import { host, request } from './host'
import { shellBridge } from './shell'
import { createUpdates, type UpdateGate } from './updates'

// Holds the window's update and the shell's last report: a hot update would start them over
// (and report from scratch, which the shell reads as a new page). Reload instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const bridge = shellBridge() ?? null

const gate: UpdateGate | null = host.engine
  ? {
      runningChats: () => request((id) => ({ type: 'shell.running', id }), 'shell.runningCount'),
      stopRunningChats: async () => {
        await request((id) => ({ type: 'shell.stop', id }), 'shell.stopped')
      },
    }
  : null

export const updates = createUpdates({
  bridge,
  gate,
  ...(host.engine && !bridge?.testBuild
    ? {
        source: async () =>
          (await request((id) => ({ type: 'shell.source', id }), 'shell.sourceChecked')).check,
      }
    : {}),
})

/** The app updater's state; undefined until the shell has said. */
export const useUpdate = () => useSyncExternalStore(updates.subscribe, updates.update)
/** Where an install stands (it may wait for running chats). */
export const useInstall = () => useSyncExternalStore(updates.subscribe, updates.install)

let signals: ChatSignals | null = null
const openers = new Set<(chat: string) => void>()

/**
 * Tells the shell about the chats from now on (once per window) and calls `open` with a
 * chat whose notification was pressed. Only in the desktop app; elsewhere it does nothing.
 */
export function watchChats(open: (chat: string) => void): () => void {
  if (!bridge) return () => {}
  if (!signals) {
    const started = createChatSignals({
      bridge,
      mode: () => modeOf(notifyLevel()),
      onRunning: (count, asking) => updates.reportRunningChats(count, asking),
    })
    signals = started
    // The sidebar's list, as the engine sends it: on status changes, never per streamed
    // delta. Every other message is passed over at the cost of one comparison.
    host.on((message) => {
      if (message.type === 'chat.list') started.list(message.chats)
    })
    // A list that came before this listened is said again (the same list: nothing changes).
    host.send({ type: 'chat.watch' })
    bridge.onOpenChat?.((chat) => {
      for (const one of openers) one(chat)
    })
  }
  openers.add(open)
  return () => void openers.delete(open)
}
