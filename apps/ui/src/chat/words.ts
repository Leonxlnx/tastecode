import type { ChatItem } from '@yolren/contracts'

/**
 * The word of the line over the chat box between steps (a running step names itself:
 * ChatInfo.doing): "Writing" while the agent's words arrive, else "Thinking", as Sable says
 * it. It used to cycle playful words ("Simmering", "Conjuring"), which the owner did not read
 * as a sign that work goes on. Looks at the last row only, so it costs nothing per delta.
 */
export function nowWord(items: ChatItem[]): 'Writing' | 'Thinking' {
  const last = items[items.length - 1]
  return last?.kind === 'text' && last.live ? 'Writing' : 'Thinking'
}
