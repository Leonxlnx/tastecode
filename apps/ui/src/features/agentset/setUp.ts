/**
 * One press sets an agent up: its install, then its sign-in. What it was pressed for goes on to
 * the sign-in once it is installed, while the person is still there (`at`): a browser never opens
 * over something else. `onSignIn` hears of that, to show where it goes on: some agents ask for it
 * in a terminal of their own.
 */
import { useEffect, useRef, useState } from 'react'
import type { AgentChoice } from '@yolren/contracts'
import { signIn, useAgents } from '../../agents'
import { listAgent, useSetup } from './store'

export function useOnToSignIn(
  at: boolean,
  shown: readonly AgentChoice[],
  onSignIn?: (agent: string) => void,
) {
  const setup = useSetup()
  const { agents } = useAgents()
  const [wants, setWants] = useState<readonly string[]>([])
  const listed = useRef(new Set<string>())
  useEffect(() => {
    const over = wants.filter((id) => {
      const choice = shown.find((one) => one.id === id)
      const run = setup.runs.find((one) => one.agent === id && one.kind === 'install')
      if (!at || !choice || run?.phase === 'failed' || run?.phase === 'stopped') return true
      if (!choice.installed || run?.phase === 'running') return false
      const agent = agents.find((one) => one.id === choice.id)
      if (!choice.added || !agent) {
        if (!listed.current.has(id)) listAgent(id, true)
        listed.current.add(id)
        return false
      }
      const account = agent.accounts.find((one) => one.id === agent.active)
      if (!account || account.signedIn === null) return false
      if (account.signedIn === false && !account.signingIn && agent.login) {
        signIn(agent.id, account.id)
        onSignIn?.(agent.id)
      }
      return true
    })
    if (over.length > 0) setWants((all) => all.filter((id) => !over.includes(id)))
  })
  return (id: string) => {
    listed.current.delete(id)
    setWants((all) => (all.includes(id) ? all : [...all, id]))
  }
}
