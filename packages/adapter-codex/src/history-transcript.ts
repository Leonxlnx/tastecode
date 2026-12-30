import type { DomainEvent, Item, ProviderHistorySession, Turn } from '@harness/contracts'
import { object, timestamp } from './history-values.js'
import {
  historyItem,
  isContext,
  responseItem,
  shellCommand,
  userWords,
  type HistoryItem,
} from './history-items.js'
import { turnDiff } from './turn-diff.js'

type RecordValue = Record<string, unknown>
type Entry = {
  payload: RecordValue
  index: number
  createdAt: number
  kind: 'rich' | 'response' | 'event'
  weight: number
}
/** Where a turn begins in its rollout, and what the parser knew by then: enough to read on there. */
export type TurnPlace = {
  index: number
  bytes: number
  /** How many turns had been opened before it. */
  opened: number
  lifecycle: boolean
  typed: boolean
}
type SavedTurn = {
  id: string
  createdAt: number
  completedAt?: number
  status?: 'completed' | 'failed' | 'interrupted'
  entries: Entry[]
  /** It holds work or an answer, so what the user says next begins another turn. */
  answered?: true
  /** The user said something in it. */
  prompted?: true
  place?: TurnPlace
  /** About how many characters its entries hold. */
  weight: number
  /** All of its entries were let go, or its oldest ones. */
  left?: true
  cut?: true
  /** Changed files were let go too, so what the turn changed cannot be told. */
  changesCut?: true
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
  return [...parseCodexTurns(records, session, turnPrefix)].flat()
}

/** The same in parts, a turn at a time, for a caller with other work to do in between. */
export function* parseCodexTurns(
  records: ReadonlyArray<{ index: number; record: RecordValue }>,
  session: ProviderHistorySession,
  turnPrefix = session.id,
): Generator<DomainEvent[]> {
  const parser = codexHistoryParser(session, turnPrefix)
  for (const [at, { index, record }] of records.entries()) {
    parser.add(index, record)
    if (at % 1_000 === 999) yield []
  }
  yield* parser.events()
}

/**
 * State shared by whole-rollout reads and repeated projections of a growing child. With a
 * `limit` it holds about that many characters at most and lets the oldest work go for newer
 * work. `from` is where the records begin when they are not the whole rollout.
 */
export function codexHistoryParser(
  session: ProviderHistorySession,
  turnPrefix = session.id,
  { limit = Infinity, from }: { limit?: number; from?: TurnPlace | undefined } = {},
) {
  let projected: WeakMap<SavedTurn, Item[]> | undefined
  const turns: SavedTurn[] = []
  /** The first turn whose entries are still held. */
  let firstHeld = 0
  let held = 0
  /** Where the record that is being added stands. */
  let here: { index: number; bytes: number } | undefined
  /** Takes what belongs to a turn from before `from`. */
  const earlier: SavedTurn = { id: '', createdAt: 0, entries: [], weight: 0, left: true }
  let reachesBack = false
  const nativeTurns = new Map<string, SavedTurn>()
  /**
   * A turn Codex runs inside another, by its root turn. Codex 0.166 starts a
   * review's reviewer this way and never ends it (fixtures/review-rollout-codex-0.166.jsonl).
   */
  const innerTurns = new Map<string, string>()
  let current: SavedTurn | undefined
  /** Turns opened so far, withdrawn ones too: one without an id is named after its place. */
  let opened = from?.opened ?? 0
  /** Codex 0.100 and later says when a turn starts and ends, and which one a record is in. */
  let lifecycle = from?.lifecycle ?? false
  /** What the user typed is there as events; other user messages can be context Codex added. */
  let typed = from?.typed ?? false
  const unnamed = (saved: SavedTurn) => saved.id.startsWith(`${turnPrefix}:turn:`)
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
    // An older Codex left its last turn without an end, and a newer one went on from there.
    if (current && !current.status && start && unnamed(current) && current.answered)
      current.status = 'completed'
    if (current && !current.status && nativeId && unnamed(current)) {
      projected?.delete(current)
      current.id = nativeId
      nativeTurns.set(nativeId, current)
      return current
    }
    if (from && nativeId && !start) return earlier
    current = {
      id: nativeId ?? `${turnPrefix}:turn:${opened}`,
      createdAt,
      entries: [],
      weight: 0,
      ...(here ? { place: { ...here, opened, lifecycle, typed } } : {}),
    }
    opened += 1
    if (nativeId) nativeTurns.set(nativeId, current)
    turns.push(current)
    return current
  }

  /** The user took back the last `count` prompts and everything after them. */
  function rollBack(count: number): void {
    while (count > 0 && turns.length > 0) {
      const gone = turns.pop()!
      nativeTurns.delete(gone.id)
      held -= gone.weight
      if (gone.prompted) count -= 1
    }
    firstHeld = Math.min(firstHeld, turns.length)
    if (from && count > 0) reachesBack = true
    current = undefined
  }

  /** Lets the oldest work go until what is held fits: whole turns first, then the newest one's. */
  function fit(): void {
    while (held > limit && firstHeld < turns.length - 1 && turns[firstHeld] !== current) {
      const oldest = turns[firstHeld++]!
      held -= oldest.weight
      projected?.delete(oldest)
      Object.assign(oldest, { entries: [], weight: 0, left: true })
    }
    const last = turns[firstHeld]
    // Down to half, or every further record would go through all the entries again.
    if (held > limit && last) cutTurn(last, held - limit / 2, isPromptOrChange)
    if (held > limit && last) {
      last.changesCut = true
      cutTurn(last, held - limit / 2, isPrompt)
    }
  }

  function cutTurn(saved: SavedTurn, excess: number, stays: (entry: Entry) => boolean): void {
    let left = excess
    let end = 0
    while (end < saved.entries.length && left > 0) {
      const entry = saved.entries[end++]!
      if (!stays(entry)) left -= entry.weight
    }
    // A message is saved up to three times in a row. Before a call none of them is parted.
    const call = saved.entries.findIndex((entry, at) => at >= end && beginsCall(entry))
    if (call !== -1) end = call
    saved.entries = saved.entries.filter((entry, at) => at >= end || stays(entry))
    const weight = saved.entries.reduce((total, entry) => total + entry.weight, 0)
    held += weight - saved.weight
    saved.weight = weight
    saved.cut = true
    projected?.delete(saved)
  }

  function add(
    index: number,
    record: RecordValue,
    { bytes, weight = 0 }: { bytes?: number; weight?: number } = {},
  ): void {
    here = bytes === undefined ? undefined : { index, bytes }
    const payload = object(record.payload)
    const createdAt = timestamp(record.timestamp, session.createdAt)
    if (typeof payload.turn_id === 'string' || payload.type === 'task_started') lifecycle = true
    if (record.type === 'event_msg' && payload.type === 'thread_rolled_back') {
      rollBack(Number(payload.num_turns))
      return
    }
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
    if (kind === 'response' && isContext(payload)) return
    const entry: Entry = {
      payload: kind === 'rich' ? object(payload.item) : payload,
      index,
      kind,
      createdAt: timestamp(payload.started_at_ms, createdAt),
      weight,
    }
    const prompt = isPrompt(entry)
    if (prompt && kind !== 'rich' && current) {
      // Codex before 0.100 marked no turns. A prompt is saved twice there, as a message and
      // as an event, and only the event begins the turn: the message can be context.
      if (!current.status && unnamed(current) && current.answered && (kind === 'event' || !typed))
        current.status = 'completed'
      if (current.status) current = undefined
    }
    if (prompt && kind === 'event') typed = true
    const saved = turn(kind === 'rich' ? payload.turn_id : undefined, createdAt)
    projected?.delete(saved)
    if (prompt) saved.prompted = true
    else saved.answered = true
    if (saved.left) return
    saved.entries.push(entry)
    saved.weight += weight
    held += weight
    if (held > limit) fit()
  }

  return {
    add,
    events: () =>
      historyEvents(turns.slice(firstHeld), session, lifecycle ? 'interrupted' : 'completed'),
    /** What the held entries weigh, and what is missing from them. */
    held: () => ({
      weight: held,
      /** Turns, or work of the first ones held, were let go or come before `from`. */
      later: from !== undefined || firstHeld > 0 || turns.some((saved) => saved.cut),
      cut: turns.flatMap((saved) => (saved.cut ? [saved.id] : [])),
      /** The user took back turns from before `from`: these records alone do not tell which. */
      reachesBack,
    }),
    /**
     * Where the next read goes on: at the newest turn, or at one shortly before it that has
     * no end yet, for that end can still come.
     */
    place: (): TurnPlace | undefined => {
      let at = turns.length - 1
      for (let back = 0; back < 2 && at > firstHeld && !turns[at - 1]!.status; back += 1) at -= 1
      return turns[at]?.place
    },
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

/** One turn's events after the other. `unended` is what a turn without a saved end counts as. */
function* historyEvents(
  turns: SavedTurn[],
  session: ProviderHistorySession,
  unended: 'completed' | 'interrupted',
): Generator<DomainEvent[]> {
  yield [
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
    const status = saved.status ?? unended
    const mapped: Turn = {
      id: saved.id,
      threadId: session.id,
      status: 'running',
      createdAt: saved.createdAt,
    }
    const events: DomainEvent[] = [{ type: 'turn.started', turn: mapped }]
    const diffs: string[] = []
    for (const { item, diff } of items) {
      events.push({ type: 'item.completed', item })
      if (diff) diffs.push(diff)
    }
    const patch = saved.changesCut ? undefined : turnDiff(diffs)
    if (patch) events.push({ type: 'diff.updated', turnId: saved.id, diff: patch })
    events.push({
      type: 'turn.completed',
      turnId: saved.id,
      status,
      ...(saved.completedAt === undefined ? {} : { completedAt: saved.completedAt }),
    })
    yield events
  }
}

/** Whether the user's side of the conversation is in it. */
function isPrompt({ kind, payload }: Entry): boolean {
  if (kind === 'rich') return payload.type === 'UserMessage'
  if (kind === 'event') return payload.type === 'user_message'
  return payload.type === 'message' && payload.role === 'user'
}

function isPromptOrChange(entry: Entry): boolean {
  return (
    isPrompt(entry) ||
    (entry.kind === 'rich' && String(entry.payload.type).toLowerCase() === 'filechange')
  )
}

/** Whether the entry is a tool call, with which the agent goes on after what it said. */
function beginsCall({ kind, payload }: Entry): boolean {
  return kind === 'response' && String(payload.type).endsWith('_call')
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
  const ranCommand = entries.some(
    (entry) => entry.kind === 'rich' && entry.payload.type === 'CommandExecution',
  )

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
      const command = shellCommand(entry.payload, base)
      // A newer Codex saves the user's own command as a command too.
      if (command && ranCommand) continue
      items = command
        ? [{ item: command }]
        : responseItem(entry.payload, base, outputs.get(entry.payload.call_id))
    } else {
      const user = entry.payload.type === 'user_message'
      const reasoning = entry.payload.type === 'agent_reasoning'
      const words = String(entry.payload.message ?? entry.payload.text ?? '')
      const said = user ? userWords(words) : { text: words, files: [] }
      const attachments = [
        ...new Set([
          ...[entry.payload.local_images, entry.payload.images, entry.payload.local_audio].flatMap(
            (value) =>
              Array.isArray(value)
                ? value.filter((item): item is string => typeof item === 'string')
                : [],
          ),
          ...said.files,
        ]),
      ]
      items = [
        {
          item: {
            ...base,
            type: reasoning ? 'reasoning' : 'message',
            ...(reasoning ? {} : { role: user ? 'user' : 'assistant' }),
            ...(entry.payload.phase === 'commentary' || entry.payload.phase === 'final_answer'
              ? { phase: entry.payload.phase }
              : {}),
            text: said.text,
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
