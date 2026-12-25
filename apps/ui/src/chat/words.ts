import type { ChatItem } from '@yolren/contracts'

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
export function nowWord(items: ChatItem[], thoughts = false): 'Writing' | 'Thinking' | 'Working' {
  const last = items[items.length - 1]
  if (last?.kind === 'text' && last.live) return 'Writing'
  return thoughts && last?.kind === 'thinking' && last.text ? 'Working' : 'Thinking'
}

/** How much has been done: "1 step", "12 steps". */
export const stepsSaid = (count: number) => `${count} ${count === 1 ? 'step' : 'steps'}`

/**
 * Whether the agent is known to be at work although nothing new arrives: a thinking block is
 * open, or a step runs (`doing`: a command running, a tool's input still being written). Then
 * the line says what it does and never "Quiet for". Claude's thinking streams no words (only
 * its start and end), so a long think sent nothing for minutes and read as stuck: a real
 * Claude Code turn thought for 91 s and the line showed "Quiet for 1m 25s". Looks at the last
 * row only, so it costs nothing per delta.
 */
export function atWork(items: ChatItem[], doing: string | undefined): boolean {
  if (doing) return true
  const last = items[items.length - 1]
  return last?.kind === 'thinking' && last.live === true
}

/**
 * The steps the agent waits for now: those that run since it last wrote or thought (one it left
 * running then is no longer what it is on, engine/chat/doing.ts). A step's row comes anew each
 * time it prints, so the same rows mean that nothing came, whatever they show: a progress bar
 * that rewrites its line, or a long log cut to its end, stays as long as it was.
 */
export function awaited(items: ChatItem[]): ChatItem[] {
  const steps: ChatItem[] = []
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!
    if (item.kind === 'text' || item.kind === 'thinking' || item.kind === 'turn') break
    if (item.kind === 'tool' && item.state === 'running') steps.push(item)
  }
  return steps
}
