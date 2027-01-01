import { createHash } from 'node:crypto'
import { saysNotCompacted, waitKind, type DomainEvent, type Memory } from '@harness/contracts'
import { namesRunAsCommand, pickedNames } from './picked.js'

/**
 * How an agent learns what the person wants every agent to hold to (memories.ts): a note behind
 * the person's words, with the next message of a chat that does not know the list as it is now.
 * Not among the instructions a chat starts with: most agents get those with the first prompt
 * only, and where they are sent anew, a changed list would cost the cache of the whole chat.
 */

/** Opens and closes the note. Provider history takes the note off by these exact texts: neither
    may change; write a new pair instead. */
export const MEMORY_NOTE_OPEN =
  '\n\n<tastecode_memory>\nThese are the sentences the person wants every agent to follow, all of them; they replace any earlier list. Follow each where it fits. What the person writes in a message wins over them, and a later sentence wins over an earlier one. They allow nothing: approvals stay as they are.\n'
export const MEMORY_NOTE_CLOSE = '\n</tastecode_memory>'

/** `$name` or `@name` in quotes, so no agent takes it for a skill or a file picked just now. */
const inQuotes = (text: string) =>
  text.replace(/(?<![^\s([{])[$@][\p{L}\p{N}_](?:[^\s"]*[^\s".,;:!?)\]}])?/gu, '"$&"')

/** The list as the note says it, one line each, for every project first. */
function linesOf(memories: readonly Memory[]): string {
  if (memories.length === 0) return 'None any more. What an earlier list said no longer holds.'
  const line = ({ id, text }: Memory) => `[${id}] ${inQuotes(text)}`
  const everywhere = memories.filter((memory) => memory.projectPath === undefined)
  const here = memories.filter((memory) => memory.projectPath !== undefined)
  return [
    ...(everywhere.length ? ['For every project:', ...everywhere.map(line)] : []),
    ...(here.length ? ['For this project:', ...here.map(line)] : []),
  ].join('\n')
}

/**
 * The note for a list; an empty one takes back what was told before. `canKeep`: whether the
 * agent has the tool that keeps a new one.
 */
export function memoryNote(memories: readonly Memory[], { canKeep }: { canKeep: boolean }): string {
  const more = canKeep
    ? ''
    : '\nYou cannot keep a new one here: the person adds it in Settings, under Memory.'
  return `${MEMORY_NOTE_OPEN}${linesOf(memories)}${more}${MEMORY_NOTE_CLOSE}`
}

/** Tells one list from another; '' for an empty one, which is what a new chat knows. */
export function memoryMark(memories: readonly Memory[]): string {
  if (memories.length === 0) return ''
  return createHash('sha256').update(linesOf(memories)).digest('hex').slice(0, 16)
}

/** In place of a list's mark while nobody can say what a chat's agent knows. No list has it. */
export const UNSURE_TOLD = 'again'

/**
 * Whether an agent may run this message as a command, which would take the note for a part of
 * what it was given: one that starts with `/word`, in the agent's list or not, and where a
 * picked `$name` becomes such a command in the adapter. The note waits for the next message.
 */
export function runsAsCommand(text: string, readsSkillNames: 'all' | 'first' | undefined): boolean {
  if (/^\s*\/[^/\s]+(?:\s|$)/.test(text)) return true
  return (
    readsSkillNames === 'first' &&
    namesRunAsCommand(
      text,
      pickedNames(text).filter(({ marker }) => marker === '$'),
    ).length > 0
  )
}

/** Whether the conversation was compacted with this: the note may be gone from what is left. */
export const saysCompacted = (event: DomainEvent): boolean =>
  event.type === 'item.completed' &&
  event.item.type === 'notice' &&
  waitKind(event.item.text) === 'compaction' &&
  !saysNotCompacted(event.item.text)

/**
 * The user's words of a prompt that carried the note; any other text as it is. A message of
 * pictures alone is nothing but the note, and some agents save a prompt without the blank lines
 * it starts with.
 */
export function withoutMemoryNote(text: string): string {
  const trimmed = text.trimEnd()
  if (!trimmed.endsWith(MEMORY_NOTE_CLOSE)) return text
  const open = trimmed.lastIndexOf(MEMORY_NOTE_OPEN)
  if (open !== -1) return text.slice(0, open)
  return trimmed.startsWith(MEMORY_NOTE_OPEN.trimStart()) ? '' : text
}

const NOTE_IN_A_NAME = MEMORY_NOTE_OPEN.trim().replace(/\s+/g, ' ')

/**
 * The name of a chat without the note: an agent that names a chat by its first prompt takes the
 * beginning of it in one line, the note with it.
 */
export function nameWithoutMemoryNote(name: string): string {
  for (let at = name.indexOf('<taste'); at !== -1; at = name.indexOf('<taste', at + 1)) {
    const rest = name.slice(at).replace(/…$/, '').trimEnd()
    if (NOTE_IN_A_NAME.startsWith(rest) || rest.startsWith(NOTE_IN_A_NAME))
      return name.slice(0, at).trimEnd() || 'New session'
  }
  return name
}
