import { DomainEventSchema } from '@harness/contracts'
import type { DomainEvent } from '@harness/contracts'

// A long command or tool result is found by its command, its opening output or
// its final lines. Indexing a whole log duplicates it into the full-text index.
const SEARCH_OUTPUT_HEAD_CHARACTERS = 12 * 1024
const SEARCH_OUTPUT_TAIL_CHARACTERS = 4 * 1024

export type SearchableEntry = { turnId: string; createdAt?: number | undefined; text: string }

/**
 * What search finds of an event: messages and commands. Tool calls and errors
 * stay out: their text is raw JSON or an engine's error, listed as if it were a
 * message, and opening such a hit found nothing the chat draws.
 */
export function searchableEntry(event: DomainEvent): SearchableEntry | undefined {
  if (event.type !== 'item.completed') return undefined
  const { item } = event
  const text =
    item.type === 'message'
      ? item.text
      : item.type === 'command'
        ? [item.command, item.text].filter(Boolean).join('\n')
        : undefined
  if (!text?.trim()) return undefined
  return {
    turnId: item.turnId,
    createdAt: item.createdAt,
    text: item.type === 'message' ? text : boundedSearchText(text),
  }
}

function boundedSearchText(text: string): string {
  if (text.length <= SEARCH_OUTPUT_HEAD_CHARACTERS + SEARCH_OUTPUT_TAIL_CHARACTERS) return text
  let headEnd = SEARCH_OUTPUT_HEAD_CHARACTERS
  if (isHighSurrogate(text.charCodeAt(headEnd - 1))) headEnd -= 1
  let tailStart = text.length - SEARCH_OUTPUT_TAIL_CHARACTERS
  if (isHighSurrogate(text.charCodeAt(tailStart - 1))) tailStart += 1
  return `${text.slice(0, headEnd)}\n…\n${text.slice(tailStart)}`
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

export function userSubmissionItemId(event: DomainEvent): string | undefined {
  if (event.type !== 'item.started' && event.type !== 'item.completed') return undefined
  return event.item.type === 'message' && event.item.role === 'user' ? event.item.id : undefined
}

/**
 * Read one stored event without letting a row this build cannot interpret
 * deny the rest of the log. The table is shared across builds: a payload a
 * newer version wrote fails this schema, and the row becomes a tombstone —
 * still stored, skipped by every reader.
 */
export function parseDomainEvent(serialized: string, context: string): DomainEvent | undefined {
  let value: unknown
  try {
    value = JSON.parse(serialized)
  } catch {
    console.warn(`[store] ${context}: skipped a stored event with malformed JSON`)
    return undefined
  }
  // item.delta stays hand-checked: hundreds a second and zod never sees them.
  if (value !== null && typeof value === 'object') {
    const event = value as Record<string, unknown>
    if (
      event.type === 'item.delta' &&
      typeof event.turnId === 'string' &&
      typeof event.itemId === 'string' &&
      typeof event.textDelta === 'string'
    ) {
      return {
        type: 'item.delta',
        turnId: event.turnId,
        itemId: event.itemId,
        textDelta: event.textDelta,
      }
    }
  }
  const parsed = DomainEventSchema.safeParse(value)
  if (parsed.success) return parsed.data
  const type =
    value !== null && typeof value === 'object' ? (value as { type?: unknown }).type : undefined
  console.warn(
    `[store] ${context}: skipped a stored event this build cannot read` +
      (typeof type === 'string' ? ` (type '${type}')` : ''),
  )
  return undefined
}
