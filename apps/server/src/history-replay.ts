import {
  COMPACTING,
  joinedWaits,
  waitKind,
  type DomainEvent,
  type Item,
  type Usage,
} from '@harness/contracts'
import { projectHistoryItems } from './side-chat.js'
import { orderProviderHistory } from './provider-history-order.js'

type HistoryEntry = { seq: number; event: DomainEvent }

const replayStateEvents = new Set<DomainEvent['type']>([
  'diff.updated',
  'plan.updated',
  'usage.updated',
])

/**
 * Removes superseded streaming and presentation events from a fresh replay.
 * The durable log stays untouched, and incremental reads still return every
 * event; only the state snapshot sent when opening a thread is compacted.
 */
export function compactHistoryReplay(entries: readonly HistoryEntry[]): HistoryEntry[] {
  if (entries.length === 0) return []
  entries = orderProviderHistory(entries.slice())
  return needsHistoryCompaction(entries) ? compactOrderedReplay(entries) : entries.slice()
}

/**
 * The same for part of a replay, whose rows are in the order they are shown in. `older`: the log
 * goes on after it, so a turn without an end there is not one that still runs.
 */
export function compactOrderedReplay(
  entries: readonly HistoryEntry[],
  { older = false }: { older?: boolean } = {},
): HistoryEntry[] {
  if (entries.length === 0) return []
  const finalItems = new Map(projectHistoryItems(entries).map((item) => [item.id, item]))
  const firstItemEvent = new Map<string, { index: number; type: DomainEvent['type'] }>()
  let lastUsage = -1
  // A report without a context window leaves the meter on the last one that had it, as the
  // renderer's reducer does, so that one stays too.
  let lastContextUsage = -1
  /** Each turn's last change: the card of an ended turn reads its own (the window's mirror). */
  const lastDiffs = new Map<string, number>()
  // How the tasks stand now: told in the last turn, or before one the agent began by itself, which
  // goes on with them (the window's mirror). As the newest prompt found them they stay as well: the
  // window leaves out of the list what was finished by then.
  let lastPlan = -1
  let planAtPrompt = -1

  for (let index = 0; index < entries.length; index += 1) {
    const event = entries[index]!.event
    if (event.type === 'turn.started') {
      if (older) lastPlan = -1
    } else if (event.type === 'usage.updated') {
      lastUsage = index
      if (carriesContextWindow(event)) lastContextUsage = index
    } else if (event.type === 'diff.updated') lastDiffs.set(event.turnId, index)
    else if (event.type === 'plan.updated') lastPlan = index

    const itemId = historyItemId(event)
    if (itemId !== undefined && !firstItemEvent.has(itemId)) {
      firstItemEvent.set(itemId, { index, type: event.type })
      if (!older && isPrompt(event)) planAtPrompt = lastPlan
    }
  }

  const retainedState = new Set([
    lastUsage,
    lastContextUsage,
    ...lastDiffs.values(),
    lastPlan,
    planAtPrompt,
  ])
  const compacted: HistoryEntry[] = []
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!
    if (
      replayStateEvents.has(entry.event.type) &&
      !retainedState.has(index) &&
      !countsTokens(entry.event)
    )
      continue

    const itemId = historyItemId(entry.event)
    if (itemId === undefined) {
      compacted.push(entry)
      continue
    }

    const first = firstItemEvent.get(itemId)
    // A delta before an item boundary is legal recovery input, but its
    // synthesized timestamp is renderer-owned. Keep that rare sequence exact.
    if (!first || first.type === 'item.delta') {
      compacted.push(entry)
      continue
    }
    if (index !== first.index) continue

    const item = finalItems.get(itemId)
    compacted.push(item ? { ...entry, event: finalItemEvent(item) } : entry)
  }

  // The compacted state covers every durable event in the source replay. Keep
  // that coverage visible to reconnecting clients even when the final source
  // event was folded into an earlier item boundary.
  const sourceTailSeq = entries.at(-1)!.seq
  const joined = joinLines(compacted, older ? undefined : runningTurn(compacted))
  const compactedTail = joined.at(-1)
  if (compactedTail && compactedTail.seq !== sourceTailSeq) {
    joined[joined.length - 1] = { ...compactedTail, seq: sourceTailSeq }
  }
  return joined
}

/**
 * One line for what the log tells more than once: a compaction, a service that was asked again,
 * a move to another agent that was moved on at once, the same error again. Two with nothing to
 * see between them are the first, saying what both say. Ones with work between them stay where
 * they were, and so do those of a turn that still runs: either can be told again, and one that
 * is not in the replay any more would then be a new line.
 */
function joinLines(entries: readonly HistoryEntry[], running: string | undefined): HistoryEntry[] {
  const joined: HistoryEntry[] = []
  /** The last such lines, while nothing to see came after them. */
  let lines: Array<{ at: number; item: Item }> = []
  let error: string | undefined
  for (const entry of entries) {
    const { event } = entry
    const item = event.type === 'item.completed' ? event.item : undefined
    if (item && neverEnded(item)) {
      joined.push({
        ...entry,
        event: { type: 'item.completed', item: { ...item, status: 'failed' } },
      })
      continue
    }
    if (event.type === 'thread.error' && event.message === error) continue
    if (isSeen(event)) error = event.type === 'thread.error' ? event.message : undefined
    if (!item || !canJoin(item)) {
      if (isSeen(event)) lines = []
      joined.push(entry)
      continue
    }
    let line = { at: joined.length, item }
    joined.push(entry)
    // Once it is one with the line before it, that can be one with the line before that.
    for (let above = lines.at(-1); above && item.turnId !== running; above = lines.at(-1)) {
      const both = joinedLine(above.item, line.item)
      if (!both) break
      joined[above.at] = { ...joined[above.at]!, event: { type: 'item.completed', item: both } }
      joined.splice(line.at, 1)
      line = { at: above.at, item: both }
      lines.pop()
    }
    lines.push(line)
  }
  return joined
}

/** The turn at the end of a replay that has not ended. */
function runningTurn(entries: readonly HistoryEntry[]): string | undefined {
  const began = entries.findLast(({ event }) => event.type === 'turn.started')?.event
  if (began?.type !== 'turn.started') return undefined
  const { id } = began.turn
  return entries.some(({ event }) => event.type === 'turn.completed' && event.turnId === id)
    ? undefined
    : id
}

/** The one line two of them are, in the place of the first; undefined when both stay. */
function joinedLine(first: Item, second: Item): Item | undefined {
  if (first.turnId !== second.turnId) return undefined
  if (first.notice && second.notice && first.notice.reason === second.notice.reason)
    return { ...second, id: first.id, createdAt: first.createdAt }
  const text = first.notice || second.notice ? undefined : joinedWaits(first.text, second.text)
  return text === undefined ? undefined : { ...first, text }
}

const canJoin = (item: Item): boolean => isLine(item) && (Boolean(item.notice) || isWait(item))
const isLine = (item: Item): boolean => item.type === 'notice' && item.status === 'completed'
const isWait = (item: Item): boolean => isLine(item) && waitKind(item.text) !== undefined
/** Until 2026-12-29 a compaction the turn ended in was saved as done, still saying it runs. */
const neverEnded = (item: Item): boolean => isLine(item) && item.text === COMPACTING

/** Whether the chat shows anything of an event (joinLines). */
function isSeen(event: DomainEvent): boolean {
  if (replayStateEvents.has(event.type)) return false
  if (event.type !== 'item.started' && event.type !== 'item.completed') return true
  const { item } = event
  // One still open is told by the line of the turn under way.
  if (item.type === 'notice') return item.status === 'completed'
  const words = item.type === 'reasoning' || (item.type === 'message' && item.role !== 'user')
  return !words || item.status === 'started' || Boolean(item.text?.trim())
}

/**
 * A usage report with its own turn's token counts rather than running totals. A later
 * report never replaces it: a client adds them up for what a chat has used (Chat info's
 * tokens and API price), so the replay keeps each one.
 */
export function countsTokens(event: DomainEvent): boolean {
  if (event.type !== 'usage.updated' || event.usage.cumulative) return false
  const { inputTokens, cachedInputTokens, outputTokens, reasoningTokens, costUsd } = event.usage
  return (
    inputTokens !== 0 ||
    cachedInputTokens !== 0 ||
    outputTokens !== 0 ||
    reasoningTokens !== 0 ||
    (costUsd ?? 0) !== 0
  )
}

/**
 * A usage report that says only what is in context now: its total is not tokens used. Codex and
 * Claude Code send one beside each count, ACP agents one that is marked cumulative as well.
 */
export function readsContextOnly(usage: Usage): boolean {
  return Boolean(
    usage.contextWindow &&
    usage.inputTokens === 0 &&
    usage.cachedInputTokens === 0 &&
    usage.outputTokens === 0 &&
    usage.reasoningTokens === 0,
  )
}

/** A usage report that sets the context meter, not only the token counts. */
export function carriesContextWindow(event: DomainEvent): boolean {
  return event.type === 'usage.updated' && event.usage.contextWindow !== undefined
}

/** Whether compaction would change the replay at all. */
function needsHistoryCompaction(entries: readonly HistoryEntry[]): boolean {
  const itemIds = new Set<string>()
  let hasLine = false
  let hasError = false
  let hasUsage = false
  let hasDiff = false
  let hasPlan = false

  for (const { event } of entries) {
    if (event.type === 'turn.started') {
      hasDiff = false
      hasPlan = false
    } else if (event.type === 'usage.updated') {
      // Each turn's own counts stay; only reports a later one replaces are folded.
      if (!countsTokens(event)) {
        if (hasUsage) return true
        hasUsage = true
      }
    } else if (event.type === 'diff.updated') {
      if (hasDiff) return true
      hasDiff = true
    } else if (event.type === 'plan.updated') {
      if (hasPlan) return true
      hasPlan = true
    }

    if (event.type === 'item.completed') {
      if (neverEnded(event.item) || (hasLine && canJoin(event.item))) return true
      hasLine ||= canJoin(event.item)
    } else if (event.type === 'thread.error') {
      if (hasError) return true
      hasError = true
    }
    const itemId = historyItemId(event)
    if (itemId === undefined) continue
    if (itemIds.has(itemId)) return true
    itemIds.add(itemId)
  }
  return false
}

/** Whether an event is something the user said. */
export function isPrompt(event: DomainEvent): boolean {
  return (
    (event.type === 'item.completed' || event.type === 'item.started') &&
    event.item.type === 'message' &&
    event.item.role === 'user'
  )
}

/** The item an event streams into or finalizes. */
export function historyItemId(event: DomainEvent): string | undefined {
  if (event.type === 'item.started' || event.type === 'item.completed') return event.item.id
  if (event.type === 'item.delta') return event.itemId
  return undefined
}

function finalItemEvent(item: Item): DomainEvent {
  return item.status === 'started'
    ? { type: 'item.started', item }
    : { type: 'item.completed', item }
}
