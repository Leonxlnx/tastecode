/** What New chat's two looks share of a chat: its mark, its name for a screen reader, its line. */
import { logoFor, useAgents } from '../../agents'
import { FailedIcon } from '../../icons'
import { ProviderLogo } from '../../ProviderLogo'
import type { HomeEntry } from './data'
import type { Reason } from './order'
import { REASON_WORDS } from './words'

/** Which agent works on it: the sidebar's mark (WorkingMark.tsx), at rest. */
function AgentMark({ id }: { id: string }) {
  const { agents } = useAgents()
  return (
    <span className="f-home__agent" aria-hidden>
      <ProviderLogo src={logoFor(agents.find((one) => one.id === id) ?? { id })} />
    </span>
  )
}

/** Its state: the sidebar's own dot and marks, with the word. Nothing here moves. */
export function Mark({ reason, agent }: { reason: Reason; agent?: string }) {
  if (reason === 'latest') return null
  return (
    <span className="f-home__mark" data-reason={reason}>
      {reason === 'news' && <span className="yl-dot" aria-hidden />}
      {reason === 'failed' && <FailedIcon size={13} />}
      {reason === 'running' && agent && <AgentMark id={agent} />}
      {REASON_WORDS[reason]}
    </span>
  )
}

/** Everything on it but its line, in the order it matters. */
export const nameOf = (entry: HomeEntry) =>
  entry.kind === 'start'
    ? entry.title
    : [entry.title, REASON_WORDS[entry.reason], entry.chat.folder, entry.age]
        .filter(Boolean)
        .join(', ')

export const lineOf = (entry: HomeEntry) => (entry.kind === 'start' ? entry.line : entry.chat.line)
