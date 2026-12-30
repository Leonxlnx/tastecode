/**
 * Whose connections and skills a page shows. An agent reached through a provider (one behind
 * ACP, a wrapper of your own around Codex) has none for itself: they are kept for the provider,
 * and every agent of it loads them. Its page calls them by the agent's own name and says who
 * else gets them.
 */
import type { Agent, ToolAgent } from '@yolren/contracts'
import { useAgents } from '../../agents'
import { parseSourceId } from '../../engine/core/sources'

type Shown = { agents: ToolAgent[]; agent: string }

/** Whether an agent's chats load what is kept for `kept` (a `ToolAgent`'s id). */
const loads = (agent: Agent, kept: string) => {
  if (agent.id === kept) return true
  const ref = parseSourceId(agent.id)
  return ref?.agent !== undefined && ref.provider === kept
}

/** `only`: the agent whose page this is on; none where one is picked from the list. */
export function useToolsOf(state: Shown | null, only: string | undefined) {
  const { agents } = useAgents()
  const kept = state?.agent ?? ''
  const listed = state?.agents.find((one) => one.id === kept)?.name ?? ''
  const page = only === undefined ? undefined : agents.find((one) => one.id === only)
  if (!page) return { name: listed, others: [] }
  return {
    name: page.name,
    others: kept
      ? agents
          .filter((one) => one !== page && one.installed !== false && loads(one, kept))
          .map((one) => one.name)
      : [],
    /** Why there is nothing to show on this page: nobody else's stand in for its own. */
    ...(kept ? {} : { none: page.installed === false ? 'missing' : ('no-tools' as const) }),
  }
}

/** Names in one line; from four on the first two and how many more. */
const namesOf = (names: readonly string[]) => {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

export function SharedWith({ others }: { others: readonly string[] }) {
  if (others.length === 0) return null
  return (
    <p className="yl-set__hint yl-set__hint--after">
      {namesOf(others)} {others.length === 1 ? 'uses' : 'use'} these too.
    </p>
  )
}
