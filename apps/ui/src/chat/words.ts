import type { ChatItem } from '@yolren/contracts'
import { doingOf } from '../engine/chat/words'

/**
 * The word of the line over the chat box between steps (a running step names itself:
 * ChatInfo.doing): "Writing" while the agent's words arrive, else "Thinking", as Sable says
 * it. It used to cycle playful words ("Simmering", "Conjuring"), which the owner did not read
 * as a sign that work goes on. "Working" while a thought that can be read stands under the line
 * (`thoughts`: they are shown) with "Thinking" on its own row: the same word stood there twice.
 * It stays so once the thought is done, until something else comes: a short one flipped the word
 * there and back within a blink.
 * Looks at the last row only, so it costs nothing per delta.
 */
export function nowWord(
  items: readonly ChatItem[],
  thoughts = false,
): 'Writing' | 'Thinking' | 'Working' {
  // A message that waits stands under what the agent does.
  const last = items.findLast((item) => !(item.kind === 'user' && item.queued))
  if (last?.kind === 'text' && last.live) return 'Writing'
  return thoughts && last?.kind === 'thinking' && last.text ? 'Working' : 'Thinking'
}

const thousands = new Intl.NumberFormat('en-US')

/** A count as a line of the chat says it: a turn of a night takes thousands of steps ("8,130"). */
export const grouped = (count: number) => thousands.format(count)

/** How much has been done: "1 step", "12 steps", "8,130 steps". */
export const stepsSaid = (count: number) => `${grouped(count)} ${count === 1 ? 'step' : 'steps'}`

/**
 * The steps the agent waits for now: those that run since it last wrote or thought (one it left
 * running then is no longer what it is on, engine/chat/doing.ts). A step's row comes anew each
 * time it prints, so the same rows mean that nothing came, whatever they show: a progress bar
 * that rewrites its line, or a long log cut to its end, stays as long as it was.
 */
export function awaited(items: readonly ChatItem[]): ChatItem[] {
  const steps: ChatItem[] = []
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!
    if (item.kind === 'text' || item.kind === 'thinking' || item.kind === 'turn') break
    if (item.kind === 'tool' && item.state === 'running') steps.push(item)
  }
  return steps
}

/** Since when the step has run that the line over the turn names (`doing`); undefined where it says
    something else: how many helpers work, that a service is asked again. */
export function namedSince(items: readonly ChatItem[], doing: string): number | undefined {
  if (!doing) return undefined
  for (const step of awaited(items))
    if (step.kind === 'tool' && doingOf(step) === doing) return step.at
  return undefined
}
