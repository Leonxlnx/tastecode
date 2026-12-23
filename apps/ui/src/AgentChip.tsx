import { memo } from 'react'
import type { AgentId } from '@yolren/contracts'
import { logoFor, useAgents } from './agents'
import { RunningIcon } from './icons'
import { ProviderLogo } from './ProviderLogo'

/** The agent's name as the roster gives it; the id until the roster is in. */
export function useAgentName(agent: AgentId | undefined): string {
  const { agents } = useAgents()
  return agents.find((one) => one.id === agent)?.name ?? agent ?? ''
}

/**
 * Whose chat it is, in its head: the agent's own mark and name, and the app's sign for work while
 * its turn runs. Its props change when a turn starts or ends, never with the text, so the memo keeps
 * it out of a streaming answer's renders.
 */
export const AgentChip = memo(function AgentChip({
  agent,
  working,
}: {
  agent: AgentId
  working: boolean
}) {
  const { agents } = useAgents()
  const found = agents.find((one) => one.id === agent)
  const name = useAgentName(agent)
  return (
    <>
      <span className="yl-thread__chip" role="status">
        <span className="yl-thread__logo" aria-hidden>
          <ProviderLogo src={logoFor(found ?? { id: agent })} />
        </span>
        <span className="yl-thread__name">{name}</span>
        {working && <span className="yl-sr"> is working</span>}
      </span>
      {working && <RunningIcon />}
    </>
  )
})
