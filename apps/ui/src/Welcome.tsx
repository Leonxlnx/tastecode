/**
 * The first start (features/onboard): four steps, the welcome, the agents found on this
 * computer, the chats other agents saved here and the first project, each skippable, on every
 * first start of a profile whether an agent is signed in or not, and never again once finished
 * or skipped (features/onboard/state.ts decides). Drawn in one of two shells: on New chat as
 * the old welcome sheet sat (`page`), or over the whole window (`window`); NewDesign mounts
 * both places and the one that matches the shell draws. Only with TasteCode's server. The steps
 * load only when they come up, so New chat doesn't carry their code.
 */
import { lazy, Suspense, useEffect, useSyncExternalStore } from 'react'
import { useChats, useChatsKnown } from './chat/store'
import { canSetUp } from './features/agentset/store'
import { onboardShell, type OnboardShell } from './features/onboard/shell'
import { settle, STEPS, useOnboardKept, type Kept } from './features/onboard/state'
import { usePlaces } from './features/sidebar/store'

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

/** `onDone`: after the steps, once they are gone (New chat puts the focus in its chat box).
    `where`: the place this one stands in; it draws only where the shell goes. */
export function Welcome({
  onDone,
  where: whereIn,
}: { onDone?: () => void; where?: OnboardShell } = {}) {
  const where = whereIn ?? 'page'
  const kept = useOnboardKept()
  const chatsKnown = useChatsKnown()
  const chats = useChats()
  const places = usePlaces()
  const can = canSetUp()
  const due = can && kept === null && chatsKnown && places !== null
  useEffect(() => {
    if (due) settle(chats.length, places?.length ?? 0)
  }, [due, chats.length, places?.length])
  const shown = can && isStep(kept) && onboardShell() === where
  useEffect(() => {
    if (!shown) return
    tell(1)
    return () => tell(-1)
  }, [shown])
  if (!shown) return null
  return (
    <Suspense fallback={null}>
      <Onboarding shell={where} onDone={onDone} />
    </Suspense>
  )
}
