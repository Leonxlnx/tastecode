/** The words for what a chat goes on with after its turn, and for what of it was lost. */
import type { ChatBackground, ChatSummary } from '@yolren/contracts'

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** The helpers of its agent that wait for you: each asks in a conversation of its own, which only
    the chat leads to. The chat itself may be at work or at rest meanwhile (`state`). */
export const helpersAsking = (chat: Pick<ChatSummary, 'waiting'>): number =>
  chat.waiting?.reduce((count, one) => count + (one.helper === undefined ? 0 : 1), 0) ?? 0

/** "1 subagent needs you", "2 subagents need you": before what else goes on, which can wait. */
export const asksWords = (count: number) =>
  `${counted(count, 'subagent')} ${count === 1 ? 'needs' : 'need'} you`

/** Stop has something to end: the chat's turn, or the subagents of its agent, which can go on
    after it. A command left running is no such thing: it is stopped on its own (Background tasks). */
export const canStop = (chat: Pick<ChatSummary, 'state' | 'background'> | null | undefined) =>
  chat?.state === 'running' || chat?.state === 'waiting' || (chat?.background?.agents ?? 0) > 0

/** "2 subagents working", "1 command running", "2 subagents, 1 workflow and 1 command running": the
    kinds and the counts of the Tasks tab. A workflow is one of the `agents`. */
export function goesOnWords({
  agents,
  workflows = 0,
  commands,
}: Pick<ChatBackground, 'agents' | 'workflows' | 'commands'>) {
  const helpers = agents - workflows
  const parts = [
    helpers && counted(helpers, 'subagent'),
    workflows && counted(workflows, 'workflow'),
    commands && counted(commands, 'command'),
  ].filter(Boolean)
  const last = parts.pop()
  const all = parts.length ? `${parts.join(', ')} and ${last}` : last
  return `${all} ${agents && !commands && !workflows ? 'working' : 'running'}`
}

/** A finished chat's notification: the first sentence of its answer, where it has one, and on
    its own line what its agent left running. */
export function finishedWords(
  background: Pick<ChatBackground, 'commands'> | undefined,
  said?: string,
) {
  if (!background?.commands) return said ?? 'Finished'
  const goesOn = `${counted(background.commands, 'command')} still running`
  return said ? `${said}\n${goesOn}` : `Finished, ${goesOn}`
}

export const lostWords = (count: number) =>
  count === 1
    ? '1 background task stopped before it finished'
    : `${count} background tasks stopped before they finished`

/** What was lost, by the names the list carries: "pnpm test, Read the parser and 3 more". */
export function lostNames({ count, names }: { count: number; names: readonly string[] }) {
  const more = count - names.length
  if (more > 0) return `${names.join(', ')} and ${more} more`
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join()
}
