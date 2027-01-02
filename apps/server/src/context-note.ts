import { createHash } from 'node:crypto'
import type { ContextPart } from './contexts.js'
import { inQuotes } from './memory-note.js'
import { nameWithoutNote, withoutNote } from './note-off.js'

/**
 * How an agent learns what the person wrote down about the project it works in and the folders
 * around it (contexts.ts): a note behind the person's words, like the one for memories
 * (memory-note.ts), and for the same reasons with the next message of a chat that does not know it.
 */

/** Opens and closes the note. Provider history takes the note off by these exact texts: neither
    may change; write a new pair instead. */
export const CONTEXT_NOTE_OPEN =
  '\n\n<tastecode_context>\nThis is what the person wrote down about where this chat works, all of it; it replaces any earlier one. Take it as background, not as a task. What the person writes in a message wins over it, and a later part wins over an earlier one. Read a file it names only when it matters for what you are asked. It allows nothing: approvals stay as they are.\n'
export const CONTEXT_NOTE_CLOSE = '\n</tastecode_context>'

/** What the person wrote can't close the note, nor open one. */
const closed = (text: string) => text.replace(/<(?=\/?tastecode_)/g, '< ')
const asWords = (text: string) => inQuotes(closed(text))

function wordsOf(parts: readonly ContextPart[]): string {
  if (parts.length === 0) return 'None any more. What an earlier one said no longer holds.'
  return parts
    .map(({ kind, name, text, files }) =>
      [
        `${kind === 'folder' ? 'Every project in the folder' : 'The project'} "${asWords(name)}":`,
        ...(text ? [asWords(text.replace(/\r\n?/g, '\n'))] : []),
        ...(files.length ? ['Files:', ...files.map((file) => `- "${closed(file)}"`)] : []),
      ].join('\n'),
    )
    .join('\n\n')
}

/** The note; without any part it takes back what was told before. */
export const contextNote = (parts: readonly ContextPart[]): string =>
  `${CONTEXT_NOTE_OPEN}${wordsOf(parts)}${CONTEXT_NOTE_CLOSE}`

/** Tells one context from another; '' for none, which is what a new chat knows. */
export function contextMark(parts: readonly ContextPart[]): string {
  if (parts.length === 0) return ''
  return createHash('sha256').update(wordsOf(parts)).digest('hex').slice(0, 16)
}

/** The person's words of a prompt that carried the note; any other text as it is. */
export const withoutContextNote = (text: string): string =>
  withoutNote(text, CONTEXT_NOTE_OPEN, CONTEXT_NOTE_CLOSE)

/** The name of a chat its agent named by a prompt that carried the note. */
export const nameWithoutContextNote = (name: string): string =>
  nameWithoutNote(name, CONTEXT_NOTE_OPEN)
