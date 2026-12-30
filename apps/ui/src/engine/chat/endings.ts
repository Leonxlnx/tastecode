/**
 * How each chat's last turn ended (`ChatSummary.ended`), for the notification that says so: the
 * first sentence of its answer, and whether the agent began the turn by itself and changed no
 * file. Every chat's events come here but streamed text (service.ts), so a finished message
 * costs one assignment, and the sentence is taken once, at the turn's end.
 */
import type { ChatEnding } from '@yolren/contracts'
import type { DomainEvent } from '../core/dev'

/** How the server's lines begin that say what started a turn nobody asked for: results of
    sub-agents, or the app's restart after a crash (WAKE_PREFIX and WENT_ON_PREFIX in
    apps/server/src/orchestrator.ts). */
const BY_ITSELF = ['subagents-done-', 'went-on-']

/** The most characters of the sentence; a notification shows about two lines. */
const SENTENCE_MAX = 140
/** Only the start of a long answer is read for it. */
const READ_MAX = 4000

/** A line of an answer without Markdown's marks. */
const plain = (line: string) =>
  line
    .replace(/^\s*(?:>\s?)*(?:[-*+]\s+|\d+[.)]\s+)?/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*?)[*_](?=[\s.,;:!?]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()

/** A line that is one bold name is a heading as well ("**New**"). */
const BOLD = /^\s*(\*\*|__)(?:(?!\1).)+\1:?\s*$/

/** The first line of prose: code, tables, headings and rules are nothing to read alone. A bold line
    is only taken where there is nothing else. */
function firstLine(text: string): string | undefined {
  let fenced = false
  let bold: string | undefined
  for (const line of text.slice(0, READ_MAX).split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    else if (!fenced && !/^\s*(#{1,6}\s|\|)/.test(line)) {
      const words = plain(line)
      if (!/[\p{L}\p{N}]/u.test(words)) continue
      if (!BOLD.test(line)) return words
      bold ??= words
    }
  }
  return bold
}

/** The first sentence of an answer, as plain text; nothing where it has none. */
export function firstSentence(text: string): string | undefined {
  const line = firstLine(text)
  if (!line) return undefined
  // "Done." alone says nothing: a very short one brings the next along.
  const sentence = /^.{12,}?[.!?](?=\s)/.exec(line)?.[0] ?? line
  if (sentence.length <= SENTENCE_MAX) return sentence
  const cut = sentence.slice(0, SENTENCE_MAX - 1)
  const space = cut.lastIndexOf(' ')
  // Whole words, and never half of a surrogate pair.
  const whole = space > SENTENCE_MAX / 2 ? cut.slice(0, space) : cut
  return `${whole.replace(/[\uD800-\uDBFF]$/, '').replace(/[\s,;:]+$/, '')}…`
}

type Turn = { id: string; changed: boolean; said: string }

export type Endings = {
  /** Takes in one of a chat's events (never `item.delta`). */
  heard(threadId: string, event: DomainEvent): void
  of(threadId: string): ChatEnding | undefined
  forget(threadId: string): void
  /** Everything goes: after a reconnect events are missing. */
  clear(): void
}

export function createEndings(): Endings {
  const running = new Map<string, Turn>()
  /** The turn your newest message in a chat went into; it can come before that turn begins. */
  const asked = new Map<string, string>()
  const ended = new Map<string, ChatEnding>()

  return {
    heard(threadId, event) {
      switch (event.type) {
        case 'turn.started':
          ended.delete(threadId)
          running.set(threadId, { id: event.turn.id, changed: false, said: '' })
          return
        case 'diff.updated': {
          const turn = running.get(threadId)
          if (turn) turn.changed = true
          return
        }
        case 'item.started':
        case 'item.completed': {
          const { item } = event
          // A turn that sub-agents' results or a restart started answers what you asked before it.
          if (
            (item.type === 'message' && item.role === 'user') ||
            (item.type === 'notice' && BY_ITSELF.some((start) => item.id.startsWith(start)))
          ) {
            asked.set(threadId, item.turnId)
            return
          }
          const turn = running.get(threadId)
          if (!turn) return
          if (item.type === 'file_change') turn.changed = true
          else if (item.type === 'message' && item.text) turn.said = item.text
          return
        }
        case 'turn.completed': {
          const turn = running.get(threadId)
          running.delete(threadId)
          ended.delete(threadId)
          // Under way before this window heard of it: nobody can say who began it.
          if (!turn || turn.id !== event.turnId) return
          const said = firstSentence(turn.said)
          // A message whose turn isn't told apart counts as yours: better one call too many.
          const minor = !turn.changed && !asked.has(threadId)
          if (asked.get(threadId) === turn.id) asked.delete(threadId)
          ended.set(threadId, {
            ...(said ? { said } : {}),
            ...(minor ? { minor: true } : {}),
            ...(event.status === 'completed' ? {} : { cut: true }),
          })
          return
        }
        case 'thread.error':
          running.delete(threadId)
          asked.delete(threadId)
          return
        default:
          return
      }
    },
    of: (threadId) => ended.get(threadId),
    forget(threadId) {
      running.delete(threadId)
      asked.delete(threadId)
      ended.delete(threadId)
    },
    clear() {
      running.clear()
      asked.clear()
      ended.clear()
    },
  }
}
