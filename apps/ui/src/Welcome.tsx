/**
 * The first run, on New chat over the chat box, as the classic client's onboarding has it
 * (Onboarding.tsx: welcome, choose your coding agents, sub-agents on other providers), in one
 * sheet (features/agentset/WelcomeSheet.tsx): every agent the server can run, each with its
 * state, switched on to list it and signed in from here; then whether sub-agents may run on
 * other agents. It comes up while no agent is signed in and it hasn't been put away, stays up
 * until Done (kept on this computer), and only with TasteCode's server. The sheet loads only
 * when it comes up, so New chat doesn't carry Settings' code.
 */
import { lazy, Suspense, useState } from 'react'
import { connected, settled, useAgents } from './agents'
import { canSetUp } from './features/agentset/store'

const WelcomeSheet = lazy(() =>
  import('./features/agentset/WelcomeSheet').then((m) => ({ default: m.WelcomeSheet })),
)

const KEY = 'yolren.welcome'

function done(): boolean {
  try {
    return localStorage.getItem(KEY) === 'done'
  } catch {
    return false
  }
}

export function Welcome() {
  const [gone, setGone] = useState(done)
  const agents = useAgents()
  // Once up it stays until Done, also after an agent is signed in from it.
  const [up, setUp] = useState(false)
  if (!up && !gone && canSetUp() && settled(agents) && !connected(agents.agents)) setUp(true)
  if (!up || gone) return null
  const finish = () => {
    try {
      localStorage.setItem(KEY, 'done')
    } catch {
      // Not kept: it shows again next time, until an agent is signed in.
    }
    setGone(true)
  }
  return (
    <Suspense fallback={null}>
      <WelcomeSheet onDone={finish} />
    </Suspense>
  )
}
