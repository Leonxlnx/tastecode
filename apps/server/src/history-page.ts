import { createHash } from 'node:crypto'
import { APP_ASK_PREFIX } from './app-asks.js'
import { carriesContextWindow } from './history-replay.js'
import type { DomainEvent } from '@harness/contracts'

export type HistoryEntry = { seq: number; event: DomainEvent }

/** What the rows before a cut still hold open: the latest usage and unanswered requests. */
export type HistoryCarry = {
  usage?: HistoryEntry | undefined
  /** The latest usage with a context window; `usage` itself when that has one. */
  contextUsage?: HistoryEntry | undefined
  approvals: ReadonlyMap<string, HistoryEntry>
  userInputs: ReadonlyMap<string, HistoryEntry>
}

/** Newest whole turns sent when a client asks for a page without a size. */
export const DEFAULT_HISTORY_PAGE_TURNS = 10

/** Where a page begins: the row, and the turn that row names. */
export type HistoryPageCursor = {
  /** The chat's newest row when the page was read. */
  seq: number
  turnHash: string
  row: number
}

export type HistoryPage = {
  events: HistoryEntry[]
  page: { olderCursor: string | null; snapshotSeq: number; opening?: HistoryEntry[] }
  reset?: true
}

/** A cursor this server never issued for the requested thread. */
export class InvalidHistoryCursorError extends Error {
  constructor() {
    super('invalid history cursor')
  }
}

/**
 * Cursors name the row the oldest loaded page begins with and its turn, hashed so a long
 * provider id cannot exceed the protocol's cursor length. A later read finds that row gone
 * after a restore or an import that replaced it. One without a row is an earlier build's.
 */
export function encodeHistoryCursor(threadId: string, cursor: HistoryPageCursor): string {
  const value = { v: 1, t: shortHash(threadId), s: cursor.seq, k: cursor.turnHash, r: cursor.row }
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

export function decodeHistoryCursor(threadId: string, value: string): HistoryPageCursor {
  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
  } catch {
    throw new InvalidHistoryCursorError()
  }
  if (typeof decoded !== 'object' || decoded === null) throw new InvalidHistoryCursorError()
  const cursor = decoded as Record<string, unknown>
  if (
    cursor['v'] !== 1 ||
    cursor['t'] !== shortHash(threadId) ||
    typeof cursor['s'] !== 'number' ||
    !Number.isSafeInteger(cursor['s']) ||
    cursor['s'] < 0 ||
    typeof cursor['k'] !== 'string' ||
    cursor['k'].length === 0 ||
    (cursor['r'] !== undefined && !Number.isSafeInteger(cursor['r']))
  ) {
    throw new InvalidHistoryCursorError()
  }
  // No row has the number 0, so an earlier build's cursor starts again from the newest page.
  return { seq: cursor['s'], turnHash: cursor['k'], row: (cursor['r'] as number | undefined) ?? 0 }
}

/** The turn an event belongs to for page boundaries; undefined for thread-level events. */
export function historyTurnKey(event: DomainEvent): string | undefined {
  switch (event.type) {
    case 'turn.started':
      return event.turn.id || undefined
    case 'item.started':
    case 'item.completed':
      // A check of a finished turn runs beside later ones: it holds no page open.
      if (event.item.subagent?.check) return undefined
      return event.item.turnId || undefined
    case 'item.delta':
    case 'turn.completed':
    case 'plan.updated':
    case 'diff.updated':
      return event.turnId || undefined
    case 'user_input.requested':
      return event.request.turnId
    case 'approval.review.started':
    case 'approval.review.completed':
      return event.review.turnId || undefined
    default:
      return undefined
  }
}

/**
 * What a newest page carries of the rows before it: the latest usage and requests nobody has
 * answered yet, by the renderer's thread-level rules. `prior` is what rows before `entries`
 * left open; those rows rank first, in log order.
 */
export function carriedState(
  entries: readonly HistoryEntry[],
  prior: HistoryCarry,
): HistoryEntry[] {
  const earlier = [...prior.approvals.values(), ...prior.userInputs.values()]
  if (prior.usage) earlier.push(prior.usage)
  if (prior.contextUsage && prior.contextUsage !== prior.usage) earlier.push(prior.contextUsage)
  earlier.sort((left, right) => left.seq - right.seq)
  const ranks = new Map(earlier.map((entry, index) => [entry, index - earlier.length]))
  const rank = (entry: HistoryEntry) => ranks.get(entry)!
  let usage = prior.usage ? rank(prior.usage) : undefined
  let contextUsage = prior.contextUsage ? rank(prior.contextUsage) : undefined
  const approvals = new Map([...prior.approvals].map(([id, entry]) => [id, rank(entry)]))
  const userInputs = new Map([...prior.userInputs].map(([id, entry]) => [id, rank(entry)]))
  for (let index = 0; index < entries.length; index += 1) {
    const event = entries[index]!.event
    if (event.type === 'usage.updated') {
      usage = index
      if (carriesContextWindow(event)) contextUsage = index
    } else if (event.type === 'approval.requested') approvals.set(event.request.id, index)
    else if (event.type === 'approval.resolved') approvals.delete(event.id)
    else if (event.type === 'turn.completed') {
      for (const id of [...approvals.keys()])
        if (!id.startsWith(APP_ASK_PREFIX)) approvals.delete(id)
    } else if (event.type === 'user_input.requested') userInputs.set(event.request.id, index)
    else if (event.type === 'user_input.resolved') userInputs.delete(event.id)
    else if (event.type === 'thread.error') {
      // A failed thread can no longer answer its own requests; app asks outlive the turn.
      for (const id of [...approvals.keys()])
        if (!id.startsWith(APP_ASK_PREFIX)) approvals.delete(id)
      userInputs.clear()
    }
  }
  const carried = [...approvals.values(), ...userInputs.values()]
  if (usage !== undefined) carried.push(usage)
  if (contextUsage !== undefined && contextUsage !== usage) carried.push(contextUsage)
  return carried
    .sort((left, right) => left - right)
    .map((index) => (index < 0 ? earlier[index + earlier.length]! : entries[index]!))
}

export function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('base64url').slice(0, 16)
}
