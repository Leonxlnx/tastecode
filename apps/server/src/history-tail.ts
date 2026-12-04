import type { DomainEvent } from '@harness/contracts'
import {
  DEFAULT_HISTORY_PAGE_TURNS,
  historyTurnKey,
  readNewestHistoryPageFromTail,
  type HistoryCarry,
  type HistoryPage,
} from './history-page.js'
import { compactHistoryReplay, historyItemId, needsHistoryCompaction } from './history-replay.js'

type HistoryEntry = { seq: number; event: DomainEvent }

/** The rows a newest page carries state from, besides the rows inside it. */
export const HISTORY_STATE_EVENT_TYPES: ReadonlySet<DomainEvent['type']> = new Set([
  'usage.updated',
  'approval.requested',
  'approval.resolved',
  'user_input.requested',
  'user_input.resolved',
  'turn.completed',
  'thread.error',
])

/** The turn and item an event names, as the history index stores them. */
export function historyIndexKeys(event: DomainEvent): string[] {
  const keys: string[] = []
  const turn = historyTurnKey(event)
  if (turn !== undefined) keys.push(`t:${turn}`)
  const item = historyItemId(event)
  if (item !== undefined) keys.push(`i:${item}`)
  return keys
}

/** One read of the log's end: oldest row first, and whether no older row exists. */
export type HistoryTailRows = {
  entries: HistoryEntry[]
  /** The lowest sequence read, readable or not. */
  oldestSeq: number | undefined
  complete: boolean
}

/** The store's history index, as the bounded reader uses it. */
export type HistoryTailSource = {
  historyIndexed(threadId: string): boolean
  historyHasImportedTurns(threadId: string): boolean
  /**
   * Readable active rows before `beforeSeq`, oldest first, like `Store.history`:
   * the newest `limit` of them (`complete` when fewer exist), or all from `fromSeq` on.
   */
  historyRowsBefore(
    threadId: string,
    beforeSeq: number,
    range: { limit: number } | { fromSeq: number },
  ): HistoryTailRows
  historyKeyFirstSeqs(threadId: string, keys: readonly string[]): Map<string, number>
  historyCarryBefore(threadId: string, seq: number): HistoryCarry
}

/** What reading one turn's rows needs of the store. */
export type TurnRowsSource = Pick<
  HistoryTailSource,
  'historyIndexed' | 'historyRowsBefore' | 'historyKeyFirstSeqs'
> & {
  /** Readable active rows after `afterSeq`, oldest first. */
  history(threadId: string, afterSeq?: number): HistoryEntry[]
}

/**
 * The rows a projection of `turnId`'s items needs, reading each row once.
 * That is the rows from the first one naming the turn on, when no item in them
 * occurs in an older row by the index: projecting them alone gives the turn's
 * items as projecting the whole log does. Otherwise it is the whole log.
 */
export function readTurnRows(
  source: TurnRowsSource,
  threadId: string,
  turnId: string,
): HistoryEntry[] {
  if (!turnId || !source.historyIndexed(threadId)) return source.history(threadId)
  const turnKey = `t:${turnId}`
  const first = source.historyKeyFirstSeqs(threadId, [turnKey]).get(turnKey)
  if (first === undefined) return source.history(threadId)
  // Matches the whole log's bounds: rows from sequence 1 on.
  const rows = source.history(threadId, Math.max(0, first - 1))
  const keys = new Set<string>()
  let alone = true
  for (const { event } of rows) {
    const item = historyItemId(event)
    if (item === undefined) continue
    // Thread errors project as `thread-error:<n>` items, numbered across the whole log.
    if (item.startsWith('thread-error:')) alone = false
    keys.add(`i:${item}`)
  }
  if (alone) {
    const firstSeqs = source.historyKeyFirstSeqs(threadId, [...keys])
    // An item that began in an older turn keeps its place and state from there.
    for (const key of keys) {
      const seq = firstSeqs.get(key)
      if (seq === undefined || seq < first) alone = false
    }
  }
  if (alone) return rows
  return source.historyRowsBefore(threadId, first, { fromSeq: 1 }).entries.concat(rows)
}

/** What reading a sub-agent chat's finished turn needs of the store. */
export type ChildTurnRowsSource = TurnRowsSource & {
  /** Whether this store created the thread empty, and so wrote all of its index. */
  historyIndexWrittenHere(threadId: string): boolean
  repairHistoryIndex(threadId: string, entries: readonly HistoryEntry[]): void
}

/**
 * The rows a sub-agent chat's finished turn is read from: its own rows once
 * the chat's history index can be trusted, else the whole log. The index is
 * trusted for a chat this store created, and for one this process has read
 * whole and put right (`checked`): a failed write of an earlier run can leave
 * a key naming a later row than its first. A failed repair leaves it unchecked.
 */
export function readChildTurnRows(
  source: ChildTurnRowsSource,
  checked: Set<string>,
  threadId: string,
  turnId: string,
): HistoryEntry[] {
  if (checked.has(threadId)) return readTurnRows(source, threadId, turnId)
  const history = source.history(threadId)
  if (!source.historyIndexWrittenHere(threadId)) {
    try {
      source.repairHistoryIndex(threadId, history)
    } catch {
      // The index only bounds later reads; this turn's answer is in the rows read.
      return history
    }
  }
  checked.add(threadId)
  return history
}

const FIRST_READ_ROWS = 512
const MAX_READ_ROWS = 8_192

/**
 * The newest history page read from the end of the event log, without
 * parsing the rows before it. Returns undefined when the index cannot vouch
 * for the result; the caller then compacts the whole log as before.
 *
 * The page equals `readHistoryPage(compactHistoryReplay(all rows))`. Reading
 * newest first, the tail grows until no turn or item in it also occurs in an
 * older row (the index stores each key's first row). Compacting such a tail
 * alone gives the same events as compacting the whole log, and the blocks
 * after its first one are the whole log's blocks. What older rows still hold
 * open (usage, approvals, questions) comes from the index's state rows.
 */
export function readIndexedNewestHistoryPage(
  source: HistoryTailSource,
  threadId: string,
  turnLimit: number | undefined,
  firstReadRows = FIRST_READ_ROWS,
): HistoryPage | undefined {
  // Imported provider turns display in time order, not log order.
  if (!source.historyIndexed(threadId) || source.historyHasImportedTurns(threadId)) return undefined
  const limit = Math.max(1, turnLimit ?? DEFAULT_HISTORY_PAGE_TURNS)
  let tail: HistoryEntry[] = []
  let oldestSeq = Number.MAX_SAFE_INTEGER
  let firstNamed = Number.MAX_SAFE_INTEGER
  let rows = firstReadRows
  for (;;) {
    // A read that cut through a turn or item first reads back to the row that
    // names it; only a closed tail grows by whole chunks.
    const closing = firstNamed < oldestSeq
    const read = source.historyRowsBefore(
      threadId,
      oldestSeq,
      closing ? { fromSeq: firstNamed } : { limit: rows },
    )
    // The whole log fits in what was read. Compacting it as before also saves
    // the replay that older pages are cut from.
    if (read.complete) return undefined
    tail = read.entries.concat(tail)
    if (closing) oldestSeq = firstNamed
    else {
      oldestSeq = read.oldestSeq!
      rows = Math.min(rows * 2, MAX_READ_ROWS)
    }

    const keys = new Set<string>()
    for (const { event } of read.entries) {
      for (const key of historyIndexKeys(event)) keys.add(key)
      // Thread errors project as `thread-error:<n>` items; a real item with
      // such an id would depend on how many items came before the tail.
      if (historyItemId(event)?.startsWith('thread-error:')) return undefined
    }
    const firstSeqs = source.historyKeyFirstSeqs(threadId, [...keys])
    for (const key of keys) {
      const first = firstSeqs.get(key)
      // A key the index never saw was written around it: trust nothing.
      if (first === undefined) return undefined
      firstNamed = Math.min(firstNamed, first)
    }
    if (firstNamed < oldestSeq) continue
    // Compaction keeps a log it would not change; a tail that would not
    // change cannot tell whether the rows before it would.
    if (!needsHistoryCompaction(tail)) continue

    const page = readNewestHistoryPageFromTail(threadId, compactHistoryReplay(tail), limit, () =>
      source.historyCarryBefore(threadId, oldestSeq),
    )
    if (page) return page
  }
}
