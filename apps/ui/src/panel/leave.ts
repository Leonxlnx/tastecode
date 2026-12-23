/**
 * Panel tabs that hold something of the user's (Files with a file edited and not saved) are
 * asked before they close, however the tab is closed.
 */
import { useEffect, useRef } from 'react'
import type { TabId } from '../RightPanel'

/** A panel tab of one of the window's tabs. */
export const paneKey = (owner: string, tab: TabId) => `${owner} ${tab}`

/** True: the pane has its question up, and goes on with `then` when the user says so. */
type Ask = (then: () => void) => boolean

const asks = new Map<string, Ask>()

export const askToClose = (pane: string, then: () => void) => asks.get(pane)?.(then) ?? false

export function useAskToClose(pane: string | undefined, ask: Ask) {
  // Its identity changes every render: the latest one is called.
  const latest = useRef(ask)
  useEffect(() => {
    latest.current = ask
  })
  useEffect(() => {
    if (!pane) return
    asks.set(pane, (then) => latest.current(then))
    return () => void asks.delete(pane)
  }, [pane])
}
