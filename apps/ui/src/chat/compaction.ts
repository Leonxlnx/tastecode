/**
 * A compaction is something that happens to the chat, not something said in it. Agents take it as
 * a message all the same (`/compact`) and end a turn with it, some with a word or two of their own
 * ("Compacted"), so the chat read as if you had said one thing and been answered another. Here the
 * message, those words and the turn's end become one row, `compact`, which the chat draws as a line
 * of its own (Compacting.tsx). One an agent did by itself, in the middle of a turn, looks the same.
 * Such a line that says what it is (`of`) stays a notice in the list, so that several of them can
 * become one (rows.ts); `compactionOf` reads it where it is drawn.
 *
 * The items stay as they are: only what is drawn of them changes. A `/compact` that was not one
 * (an agent that doesn't know the command answers it in prose) stays a message with its answer.
 */
import type { ChatItem } from '@yolren/contracts'

export type Compaction = {
  /** The message's, or the notice's of one the agent did by itself. */
  id: string
  kind: 'compact'
  state: 'running' | 'done' | 'stopped' | 'failed'
  /** How long it took, where that is known. */
  ms?: number
  /** More than one try in one line: "2 times", "on try 2", "in 3 tries". */
  tries?: string
  /** Done: what came of it ("168k tokens are now 21k"). Failed: why. */
  detail?: string
  /** What you asked it to keep in mind (`/compact the API notes`). */
  keep?: string
  /** The agent did it by itself, in the middle of its work: nobody sent `/compact`. */
  self?: true
}

type Said = Extract<ChatItem, { kind: 'user' }>
type Notice = Extract<ChatItem, { kind: 'notice' }>
type Outcome = Pick<Compaction, 'state' | 'detail' | 'tries'>

const COMMAND = /^\/compact(?:\s+([\s\S]+))?$/

/** What follows `/compact` in a message that is that command, else undefined. */
function asked(item: Said): string | undefined {
  // Most messages are ruled out by their first character.
  const first = item.parts[0]
  if (item.queued || !first || !('text' in first) || !/^\s*\/c/.test(first.text)) return undefined
  if (!item.parts.every((part) => 'text' in part)) return undefined
  const text = item.parts.map((part) => ('text' in part ? part.text : '')).join('')
  const command = COMMAND.exec(text.trim())
  return command ? (command[1]?.trim() ?? '') : undefined
}

/** Whether a message is the command itself, whatever came of it. */
export const isCompactCommand = (item: Said) => asked(item) !== undefined

const DONE = /^(?:(?:the )?(?:context|conversation|chat|session) )?(?:was |has been )?compacted\b/i
const TOKENS = /: (\S+ tokens are now \S+)$/
/** Several in a row as one line (contracts, waits.ts). */
const TRIES = /^[^:]*? ((?:\d+ times)?(?: ?(?:on try \d+|in \d+ tries))?)(?::|\.?$)/i
/** As Claude Code prints it, and as its adapter says it. */
const FAILED = [
  /^Error during compaction: (.+)$/i,
  /^(?:the )?conversation could not be compacted(?: in \d+ tries)?(?:: (.+)|\.)$/i,
  /^(?:Error: )?((?:No|Not enough) messages to compact\b.*)$/i,
]
const MOST = 400

/** How a compaction went, from the words an agent or its adapter has for it. */
function outcomeOf(item: ChatItem): Outcome | undefined {
  if (item.kind !== 'notice' && item.kind !== 'text') return undefined
  if (item.text.length > MOST) return undefined
  const text = item.text.trim()
  if (text.includes('\n')) return undefined
  const tries = TRIES.exec(text)?.[1]
  const counted = tries ? { tries } : {}
  if (DONE.test(text)) {
    const detail = TOKENS.exec(text)?.[1]
    return { state: 'done', ...counted, ...(detail ? { detail } : {}) }
  }
  for (const failed of FAILED) {
    const found = failed.exec(text)
    const why = found?.[1]?.replace(/\.$/, '')
    if (found) return { state: 'failed', ...counted, ...(why ? { detail: why } : {}) }
  }
  return undefined
}

/** Whether an item's words can be how a compaction went: only then do more of them change which
    row they stand in. */
export const saysCompacted = (item: ChatItem) => outcomeOf(item) !== undefined

/** The row made last for an item, handed back while it says the same: a row that didn't change
    is not drawn again with each piece of an answer. */
const made = new WeakMap<ChatItem, Compaction>()

function kept(item: ChatItem, now: Compaction): Compaction {
  const was = made.get(item)
  if (
    was &&
    was.state === now.state &&
    was.ms === now.ms &&
    was.tries === now.tries &&
    was.detail === now.detail &&
    was.keep === now.keep
  )
    return was
  made.set(item, now)
  return now
}

/** A line of the chat that tells of a compaction, as the row that draws it. */
export function compactionOf(item: Notice): Compaction | undefined {
  const outcome = outcomeOf(item)
  return outcome && kept(item, { id: item.id, kind: 'compact', ...outcome, self: true })
}

/**
 * The items with each compaction as one row. `working`: the agent is at work, so one the list ends
 * with is under way until its turn's end is heard. The end goes with it: a finished compaction then
 * stands between two turns, as a notice does. The end of one that failed or was cut off stays,
 * for what it offers (Try again, Continue).
 */
export function withCompactions(
  list: readonly ChatItem[],
  working = false,
): (ChatItem | Compaction)[] {
  const out: (ChatItem | Compaction)[] = []
  for (let at = 0; at < list.length; at++) {
    const item = list[at]!
    if (item.kind === 'notice') {
      out.push((!item.of && compactionOf(item)) || item)
      continue
    }
    const keep = item.kind === 'user' ? asked(item) : undefined
    if (keep === undefined) {
      out.push(item)
      continue
    }
    let outcome: Outcome | undefined
    let to = at + 1
    for (; to < list.length; to++) {
      const said = outcomeOf(list[to]!)
      if (!said) break
      // The notice says how much came of it, the agent's own word after it only that it's done.
      outcome = outcome?.detail && !said.detail ? outcome : said
    }
    const next = list[to]
    const end = next?.kind === 'turn' ? next : undefined
    if (next && !end && !outcome) {
      out.push(item)
      continue
    }
    const state =
      !next && (working || !outcome)
        ? 'running'
        : end?.state === 'failed'
          ? 'failed'
          : (outcome?.state ?? end!.state)
    const ms = end && end.ms > 0 && (state === 'done' || state === 'stopped') ? end.ms : 0
    const detail = state === 'running' || state === 'stopped' ? undefined : outcome?.detail
    out.push(
      kept(item, {
        id: item.id,
        kind: 'compact',
        state,
        ...(ms ? { ms } : {}),
        ...(outcome?.tries && (state === 'done' || state === 'failed')
          ? { tries: outcome.tries }
          : {}),
        ...(detail ? { detail } : {}),
        ...(keep ? { keep } : {}),
      }),
    )
    // The words are in the row; the end too, unless it has something to offer.
    at = end && end.state !== 'failed' && !end.cut && !end.limit ? to : to - 1
  }
  return out
}

/** What the line says. `took`: a time in the words of where it stands. */
export function compactionWords(item: Compaction, took: (ms: number) => string): string {
  const time = item.ms ? took(item.ms) : ''
  const tries = item.tries ? ` ${item.tries}` : ''
  switch (item.state) {
    case 'running':
      return 'Compacting context'
    case 'done':
      return [`Context compacted${tries}${time && ` in ${time}`}`, item.detail]
        .filter(Boolean)
        .join(' · ')
    case 'stopped':
      return `Compacting stopped${time && ` after ${time}`}`
    case 'failed':
      return `Context could not be compacted${tries}${item.detail ? `: ${item.detail}` : ''}`
  }
}
