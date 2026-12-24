import { memo } from 'react'
import type { AgentId } from '@yolren/contracts'
import { logoFor, useAgents } from './agents'
import { knownAs } from './engine/agents/known-as'
import { RunningIcon } from './icons'
import { ProviderLogo } from './ProviderLogo'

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
  // Until the roster is in, and for an agent it doesn't name, by what the window itself knows.
  const own = agents.find((one) => one.id === agent) ?? { id: agent, ...knownAs(agent) }
  return (
    <>
      <span className="yl-thread__chip" role="status">
        <span className="yl-thread__logo" aria-hidden>
          <ProviderLogo src={logoFor(own)} />
        </span>
        <span className="yl-thread__name">{own.name}</span>
        {working && <span className="yl-sr"> is working</span>}
      </span>
      {working && <RunningIcon />}
    </>
  )
})
