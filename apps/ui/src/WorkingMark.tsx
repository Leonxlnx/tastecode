import { memo, useState } from 'react'
import type { AgentId } from '@yolren/contracts'
import { logoFor, useAgents } from './agents'
import { ProviderLogo } from './ProviderLogo'

/** One breath of the working mark: the length of `yl-working` in styles/desktop.css. */
const BREATH_MS = 2000

/** The agent's name as the roster gives it; the id until the roster is in. */
export function useAgentName(agent: AgentId | undefined): string {
  const { agents } = useAgents()
  return agents.find((one) => one.id === agent)?.name ?? agent ?? ''
}

/** An agent's own mark, by its id. */
export function AgentMark({ agent }: { agent: AgentId }) {
  const { agents } = useAgents()
  return <ProviderLogo src={logoFor(agents.find((one) => one.id === agent) ?? { id: agent })} />
}

/**
 * Which agent is working on a chat right now: its own mark, breathing slowly (one CSS
 * animation on opacity, nothing per streamed piece). Drawn only while a turn runs, so it is
 * gone the moment the turn ends. Its props change when a turn starts or ends, never with the
 * text, so the memo keeps it out of a streaming answer's renders.
 */
export const WorkingMark = memo(function WorkingMark({ agent }: { agent: AgentId }) {
  // Every working mark breathes in step with the others, wherever it came in.
  const [delay] = useState(() => `${-(performance.now() % BREATH_MS)}ms`)
  return (
    <span className="yl-working" style={{ animationDelay: delay }} aria-hidden>
      <AgentMark agent={agent} />
    </span>
  )
})

/** The chat page's header: the working agent's mark and name, while its turn runs. */
export const WorkingChip = memo(function WorkingChip({ agent }: { agent: AgentId }) {
  const name = useAgentName(agent)
  return (
    <span className="yl-thread__chip yl-thread__working" role="status">
      <WorkingMark agent={agent} />
      <span className="yl-thread__name">{name}</span>
      <span className="yl-sr"> is working</span>
    </span>
  )
})
