import type { DomainEvent, Item, ProviderHistorySession, Turn } from '@harness/contracts'
import { object, timestamp } from './history-values.js'
import { historyItem, responseItem, type HistoryItem } from './history-items.js'
import { turnDiff } from './turn-diff.js'

type RecordValue = Record<string, unknown>
type Entry = {
  payload: RecordValue
  index: number
  createdAt: number
  kind: 'rich' | 'response' | 'event'
}
type SavedTurn = {
  id: string
  createdAt: number
  completedAt?: number
  status?: 'completed' | 'failed' | 'interrupted'
  entries: Entry[]
}

/**
 * Native lifecycle items take precedence over their wire/event echoes. Each
 * record keeps its position among the rollout's records, which items without
 * a native id use as their stable id.
 */
export function parseCodexHistory(
  records: ReadonlyArray<{ index: number; record: RecordValue }>,
  session: ProviderHistorySession,
  turnPrefix = session.id,
): DomainEvent[] {
  const parser = codexHistoryParser(session, turnPrefix)
  for (const { index, record } of records) parser.add(index, record)
  return parser.events()
}

/** State shared by whole-rollout reads and repeated projections of a growing child. */
export function codexHistoryParser(session: ProviderHistorySession, turnPrefix = session.id) {
  let projected: WeakMap<SavedTurn, Item[]> | undefined
  const turns: SavedTurn[] = []
  const nativeTurns = new Map<string, SavedTurn>()
  /**
   * A turn Codex runs inside another, by its root turn. Codex 0.166 starts a
   * review's reviewer this way and never ends it (fixtures/review-rollout-codex-0.166.jsonl).
   */
  const innerTurns = new Map<string, string>()
  let current: SavedTurn | undefined
  function turn(id: unknown, createdAt: number, start = false): SavedTurn {
    const nativeId = typeof id === 'string' ? (innerTurns.get(id) ?? id) : undefined
    const existing = nativeId ? nativeTurns.get(nativeId) : undefined
    if (existing) {
      // A late item or end of an earlier turn joins it, but the records
      // without a turn ID that follow still belong to the current turn.
      if (start) current = existing
      return existing
    }
    if (current && !nativeId) return current
    if (current && !current.status) {
      if (nativeId && current.id.startsWith(`${turnPrefix}:turn:`)) {
        projected?.delete(current)
        current.id = nativeId
        nativeTurns.set(nativeId, current)
      }
      if (!nativeId || current.id === nativeId) return current
    }
    current = { id: nativeId ?? `${turnPrefix}:turn:${turns.length}`, createdAt, entries: [] }
    if (nativeId) nativeTurns.set(nativeId, current)
    turns.push(current)
    return current
  }

  function add(index: number, record: RecordValue): void {
    const payload = object(record.payload)
    const createdAt = timestamp(record.timestamp, session.createdAt)
    if (
      record.type === 'turn_context' ||
      (record.type === 'event_msg' && payload.type === 'task_started')
    ) {
      const root = innerRoot(payload)
      if (root) innerTurns.set(String(payload.turn_id), root)
      turn(payload.turn_id, timestamp(payload.started_at, createdAt), true)
      return
    }
    if (
      record.type === 'event_msg' &&
      ['task_complete', 'turn_aborted', 'task_failed'].includes(String(payload.type))
    ) {
      // An inner turn's end does not end the turn it runs in.
      if (innerTurns.has(String(payload.turn_id))) return
      const active = turn(payload.turn_id, createdAt)
      active.status =
        payload.type === 'turn_aborted'
          ? 'interrupted'
          : payload.type === 'task_failed'
            ? 'failed'
            : 'completed'
      active.completedAt = timestamp(payload.completed_at, createdAt)
      return
    }
    const kind =
      record.type === 'response_item'
        ? 'response'
        : record.type === 'event_msg'
          ? payload.type === 'item_completed'
            ? 'rich'
            : ['user_message', 'agent_message', 'agent_reasoning'].includes(String(payload.type))
              ? 'event'
              : undefined
          : undefined
    if (!kind) return
    if (
      kind === 'response' &&
      payload.type === 'message' &&
      payload.role !== 'user' &&
      payload.role !== 'assistant'
    )
      return
    const entry = kind === 'rich' ? object(payload.item) : payload
    if (
      current?.status &&
      kind !== 'rich' &&
      (payload.type === 'user_message' || (payload.type === 'message' && payload.role === 'user'))
    )
      current = undefined
    const saved = turn(kind === 'rich' ? payload.turn_id : undefined, createdAt)
    projected?.delete(saved)
    saved.entries.push({
      payload: entry,
      index,
      kind,
      createdAt: timestamp(payload.started_at_ms, createdAt),
    })
  }

  return {
    add,
    events: () => historyEvents(turns, session),
    items: () => {
      const cache = (projected ??= new WeakMap<SavedTurn, Item[]>())
      return turns.flatMap((saved) => {
        let items = cache.get(saved)
        if (!items) {
          items = turnItems(saved, session.workspacePath).map(({ item }) => item)
          cache.set(saved, items)
        }
        return items
      })
    },
  }
}

function historyEvents(turns: SavedTurn[], session: ProviderHistorySession): DomainEvent[] {
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: {
        id: session.id,
        provider: 'codex',
        workspacePath: session.workspacePath,
        title: session.title,
        createdAt: session.createdAt,
      },
    },
  ]
  for (const saved of turns) {
    const items = turnItems(saved, session.workspacePath)
    if (items.length === 0) continue
    const status = saved.status ?? 'interrupted'
    const mapped: Turn = {
      id: saved.id,
      threadId: session.id,
      status: 'running',
      createdAt: saved.createdAt,
    }
    events.push({ type: 'turn.started', turn: mapped })
    const diffs: string[] = []
    for (const { item, diff } of items) {
      events.push({ type: 'item.completed', item })
      if (diff) diffs.push(diff)
    }
    const patch = turnDiff(diffs)
    if (patch) events.push({ type: 'diff.updated', turnId: saved.id, diff: patch })
    events.push({
      type: 'turn.completed',
      turnId: saved.id,
      status,
      ...(saved.completedAt === undefined ? {} : { completedAt: saved.completedAt }),
    })
  }
  return events
}

/** The root turn a started turn runs inside, when it is not its own. */
export function innerRoot(payload: RecordValue): string | undefined {
  const root = payload.root_turn_id
  return typeof root === 'string' && typeof payload.turn_id === 'string' && root !== payload.turn_id
    ? root
    : undefined
}

/**
 * Messages between EnteredReviewMode and ExitedReviewMode are the reviewer's:
 * its prompt, and the review handed back to the model. The review itself is
 * the message after them.
 */
function withoutReviewerMessages(entries: Entry[]): Entry[] {
  let reviewing = false
  return entries.filter(({ kind, payload }) => {
    if (kind === 'rich' && payload.type === 'EnteredReviewMode') reviewing = true
    else if (kind === 'rich' && payload.type === 'ExitedReviewMode') reviewing = false
    const message =
      kind === 'rich'
        ? payload.type === 'UserMessage' || payload.type === 'AgentMessage'
        : kind === 'response'
          ? payload.type === 'message'
          : payload.type === 'user_message' || payload.type === 'agent_message'
    return !reviewing || !message
  })
}

function turnItems(turn: SavedTurn, root: string): HistoryItem[] {
  const entries = withoutReviewerMessages(turn.entries)
  const mapped: Array<HistoryItem & { kind: Entry['kind']; index: number }> = []
  const richIds = new Set(
    entries
      .filter((entry) => entry.kind === 'rich')
      .map((entry) => entry.payload.id)
      .filter((id) => typeof id === 'string'),
  )
  const outputs = new Map(
    entries
      .filter(
        (entry) => entry.kind === 'response' && String(entry.payload.type).endsWith('_output'),
      )
      .map((entry) => [entry.payload.call_id, entry.payload.output]),
  )
  const userKind = entries.some(
    (entry) => entry.kind === 'rich' && entry.payload.type === 'UserMessage',
  )
    ? 'rich'
    : entries.some((entry) => entry.kind === 'event' && entry.payload.type === 'user_message')
      ? 'event'
      : 'response'

  for (const entry of entries) {
    const base = {
      id:
        typeof entry.payload.id === 'string' ? entry.payload.id : `${turn.id}:item:${entry.index}`,
      turnId: turn.id,
      createdAt: entry.createdAt,
      status: 'completed' as const,
    }
    let items: HistoryItem[]
    if (entry.kind === 'rich') items = historyItem(entry.payload, base, root)
    else if (entry.kind === 'response') {
      if (
        (typeof entry.payload.id === 'string' && richIds.has(entry.payload.id)) ||
        (typeof entry.payload.call_id === 'string' && richIds.has(entry.payload.call_id))
      )
        continue
      items = responseItem(entry.payload, base, outputs.get(entry.payload.call_id))
    } else {
      const user = entry.payload.type === 'user_message'
      const reasoning = entry.payload.type === 'agent_reasoning'
      const attachments = [
        entry.payload.local_images,
        entry.payload.images,
        entry.payload.local_audio,
      ].flatMap((value) =>
        Array.isArray(value)
          ? value.filter((item): item is string => typeof item === 'string')
          : [],
      )
      items = [
        {
          item: {
            ...base,
            type: reasoning ? 'reasoning' : 'message',
            ...(reasoning ? {} : { role: user ? 'user' : 'assistant' }),
            ...(entry.payload.phase === 'commentary' || entry.payload.phase === 'final_answer'
              ? { phase: entry.payload.phase }
              : {}),
            text: String(entry.payload.message ?? entry.payload.text ?? ''),
            ...(attachments.length ? { attachments } : {}),
          },
        },
      ]
    }
    for (const result of items) {
      if (result.item.role === 'user' && entry.kind !== userKind) continue
      mapped.push({ ...result, kind: entry.kind, index: entry.index })
    }
  }

  // Match duplicate occurrences across sources, while preserving repeated messages within one source.
  const ranks = { rich: 0, response: 1, event: 2 }
  const counts = new Map<string, number>()
  const accepted: typeof mapped = []
  const acceptedByContent = new Map<string, typeof mapped>()
  for (const kind of ['rich', 'response', 'event'] as const) {
    const occurrences = new Map<string, number>()
    for (const result of mapped.filter((entry) => entry.kind === kind)) {
      const { item } = result
      if (item.type !== 'message' && item.type !== 'reasoning') {
        accepted.push(result)
        continue
      }
      const key = `${item.type}:${item.role ?? ''}:${item.text ?? ''}`
      // A reasoning item also counts once for each part, so its part events match it.
      const keys = [key, ...(result.parts ?? []).map((part) => `${item.type}::${part}`)]
      const occurrence = (occurrences.get(key) ?? 0) + 1
      for (const each of keys) occurrences.set(each, (occurrences.get(each) ?? 0) + 1)
      if (occurrence <= (counts.get(key) ?? 0)) {
        const original = acceptedByContent.get(key)?.[occurrence - 1]
        if (original) original.index = Math.min(original.index, result.index)
        continue
      }
      accepted.push(result)
      for (const each of keys) {
        const byContent = acceptedByContent.get(each) ?? []
        byContent.push(result)
        acceptedByContent.set(each, byContent)
      }
    }
    for (const [key, count] of occurrences) counts.set(key, Math.max(counts.get(key) ?? 0, count))
  }
  const byId = new Map<string, (typeof mapped)[number]>()
  for (const entry of accepted) {
    const previous = byId.get(entry.item.id)
    if (!previous || ranks[entry.kind] <= ranks[previous.kind]) {
      byId.set(entry.item.id, {
        ...entry,
        index: Math.min(previous?.index ?? entry.index, entry.index),
      })
    }
  }
  return [...byId.values()]
    .sort((a, b) => a.index - b.index)
    .map(({ item, diff }) => {
      return { item, ...(diff ? { diff } : {}) }
    })
}
