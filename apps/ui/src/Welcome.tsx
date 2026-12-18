/**
 * The first run, on New chat over the chat box, as the classic client's onboarding has it
 * (Onboarding.tsx: welcome, choose your coding agents, sub-agents on other providers), in one
 * sheet (features/agentset/WelcomeSheet.tsx): every agent the server can run, each with its
 * state, switched on to list it and signed in from here; then whether sub-agents may run on
 * other agents. It comes up while no agent is signed in and it hasn't been put away, stays up
 * until Done (kept on this computer), and only with TasteCode's server. The sheet loads only
 * when it comes up, so New chat doesn't carry Settings' code.
 */
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react'
import { connected, settled, useAgents } from './agents'
import { canSetUp } from './features/agentset/store'

const WelcomeSheet = lazy(() =>
  import('./features/agentset/WelcomeSheet').then((m) => ({ default: m.WelcomeSheet })),
)

const KEY = 'yolren.welcome'

/** Whether the sheet was put away with Done on this computer. */
function welcomeDone(): boolean {
  try {
    return localStorage.getItem(KEY) === 'done'
  } catch {
    return false
  }
}

/* For whoever must wait for the sheet: how many sheets are up now (each New chat tab draws
   its own), and whether it was put away. Both are hooks, so a sheet that goes draws them
   again (a plain read of the storage while drawing can be memoized away). */
let showing = 0
const watchers = new Set<() => void>()
const tell = (by: number) => {
  showing += by
  for (const watcher of watchers) watcher()
}
const watch = (watcher: () => void) => {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}

/** Whether the Welcome sheet is up anywhere in this window. */
export const useWelcomeUp = () => useSyncExternalStore(watch, () => showing > 0)

/** Whether the Welcome sheet was put away with Done on this computer. */
export const useWelcomeDone = () => useSyncExternalStore(watch, welcomeDone)

/** `onDone`: after Done, once the sheet is gone (New chat puts the focus in its chat box). */
export function Welcome({ onDone }: { onDone?: () => void } = {}) {
  const [gone, setGone] = useState(welcomeDone)
  const agents = useAgents()
  // Once up it stays until Done, also after an agent is signed in from it.
  const [up, setUp] = useState(false)
  if (!up && !gone && canSetUp() && settled(agents) && !connected(agents.agents)) setUp(true)
  const shown = up && !gone
  useEffect(() => {
    if (!shown) return
    tell(1)
    return () => tell(-1)
  }, [shown])
  if (!shown) return null
  const finish = () => {
    try {
      localStorage.setItem(KEY, 'done')
    } catch {
      // Not kept: it shows again next time, until an agent is signed in.
    }
    setGone(true)
    onDone?.()
  }
  return (
    <Suspense fallback={null}>
      <WelcomeSheet onDone={finish} />
    </Suspense>
  )
}
