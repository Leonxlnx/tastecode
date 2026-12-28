/**
 * The first start (features/onboard): a few questions, one at a time, on every first start of a
 * profile whether an agent is signed in or not, and never again once finished or skipped
 * (features/onboard/state.ts decides). NewDesign mounts it once. Only with TasteCode's server.
 *
 * On a Mac the shell gives them a small window of their own and keeps this one hidden behind it;
 * elsewhere, and in a full screen, they stand in this one. They load only when they come up, so New
 * chat doesn't carry their code.
 */
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useChats, useChatsKnown } from './chat/store'
import { canSetUp } from './features/agentset/store'
import {
  finishOnboard,
  onboardKept,
  settle,
  STEPS,
  useOnboardKept,
  type Kept,
} from './features/onboard/state'
import { usePlaces } from './features/sidebar/store'
import { shellBridge } from './shell'

const Onboarding = lazy(() =>
  import('./features/onboard/Onboarding').then((m) => ({ default: m.Onboarding })),
)

/* For whoever must wait for the steps: how many are up now, and whether they were put away.
   Both are hooks, so the steps going draws them again. */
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

const isStep = (kept: Kept) => (STEPS as readonly unknown[]).includes(kept)

/** Whether the first start's steps are up anywhere in this window. */
export const useWelcomeUp = () => useSyncExternalStore(watch, () => showing > 0)

/** Whether the first start's steps were finished or skipped (or never due) on this computer. */
export function useWelcomeDone() {
  const kept = useOnboardKept()
  return kept === 'done' || kept === 'skip'
}

/** `onDone`: after the steps, once they are gone (New chat puts the focus in its chat box). */
export function Welcome({ onDone }: { onDone?: () => void } = {}) {
  const kept = useOnboardKept()
  const chatsKnown = useChatsKnown()
  const chats = useChats()
  const places = usePlaces()
  const can = canSetUp()
  const due = can && kept === null && chatsKnown && places !== null
  useEffect(() => {
    if (due) settle(chats.length, places?.length ?? 0)
  }, [due, chats.length, places?.length])

  const shown = can && isStep(kept)
  const none = !can || (kept !== null && !shown)
  // Where they are: in a window of their own, or here. Null until the shell has answered.
  const [where, setWhere] = useState<'own' | 'here' | null>(null)
  useEffect(() => {
    if (!shown) {
      if (none) shellBridge()?.noSetup?.()
      return
    }
    tell(1)
    let up = true
    const ask = shellBridge()?.openSetup
    if (!ask) setWhere('here')
    else
      void ask()
        .catch(() => false)
        .then((own) => up && setWhere(own ? 'own' : 'here'))
    return () => {
      up = false
      tell(-1)
    }
  }, [shown, none])
  // Closed before its end: that is an answer too.
  useEffect(
    () => shellBridge()?.onSetupClosed?.(() => isStep(onboardKept()) && finishOnboard()),
    [],
  )
  // In their own window they end over there, and this one goes on.
  const done = useRef(onDone)
  done.current = onDone
  useEffect(() => {
    if (shown || where !== 'own') return
    setWhere(null)
    done.current?.()
  }, [shown, where])

  if (where !== 'here') return null
  return (
    <Suspense fallback={null}>
      <Onboarding
        onGone={() => {
          setWhere(null)
          onDone?.()
        }}
      />
    </Suspense>
  )
}
