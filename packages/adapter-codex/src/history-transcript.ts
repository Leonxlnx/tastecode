import { createHash } from 'node:crypto'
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
type TurnEnd = { status: 'completed' | 'failed' | 'interrupted'; completedAt?: number }
/** A turn from before the place a read begins at, as far as later records can still change it. */
export type KnownTurn = {
  id: string
  createdAt: number
  end?: TurnEnd
  answered?: true
  prompted?: true
  /** A read gave steps of it. */
  shown?: true
  /** Its calls without a finished step, and the items that show them: the step replaces those. */
  calls?: Array<[call: string, item: string]>
  /** Its file changes by their steps: a later one alone does not tell what the turn changed. */
  changes?: Array<[step: string, patch: string]>
  changesCut?: true
}
/** Where a turn begins in its rollout, and what the parser knew by then: enough to read on there. */
export type TurnPlace = {
  index: number
  bytes: number
  /** What the turn that begins here was called in the end: its first record may not name it. */
  name?: string
  /** How many turns had been opened before it. */
  opened: number
  lifecycle: boolean
  typed: boolean
  /** The turns before it, oldest first, and of those before them only what tells their ids. */
  known: KnownTurn[]
  older: string
  /** Turns that run inside another, by that one, and those that were taken back. */
  inner: Array<[inner: string, root: string]>
  withdrawn: string[]
}
/** `index` is the record that said so, which tells what was known at an earlier one. */
type Known<T> = { index: number; value: T }
type SavedTurn = {
  id: string
  createdAt: number
  completedAt?: number
  status?: TurnEnd['status']
  /** Every end it was given. */
  ends: Array<Known<TurnEnd>>
  entries: Entry[]
  /** It holds work or an answer, so what the user says next begins another turn. */
  answered?: { index: number }
  /** The user said something in it. */
  prompted?: { index: number }
  /** About how many characters its entries hold. */
  weight: number
  /** It began before the records that are read, and what it was like then. */
  before?: KnownTurn
  /** Its oldest entries were let go. */
  cut?: true
  /** Changed files were let go too, so what the turn changed cannot be told. */
  changesCut?: true
  shown?: true
  /** The items its entries are, once its events were taken. */
  items?: Set<string>
}
/** Records of this size are measured without the pictures and files that were taken out. */
const LARGE_RECORD_BYTES = 64 * 1024
/** About how many characters a record holds that was `length` long in its file. */
export function recordWeight(record: RecordValue, length: number): number {
  return length < LARGE_RECORD_BYTES ? length : charactersOf(record)
}
function charactersOf(value: unknown): number {
  if (typeof value === 'string') return value.length
  if (value === null || typeof value !== 'object') return 8
  let total = 16
  for (const nested of Object.values(value)) total += charactersOf(nested)
  return total
}

/** The start of a turn, with what is needed to read on there later. */
export type Opening = {
  turn: SavedTurn
  createdAt: number
  index: number
  bytes: number
  opened: number
  lifecycle: boolean
  typed: boolean
  before: SavedTurn[]
}
/** How many turns, and calls of theirs, a place names when nothing more is to be read soon. */
const KNOWN_TURNS = 256
const KNOWN_CALLS = 1_000
/** How many characters of changes a place holds, the newest turns' first. */
const KNOWN_CHANGES = 256_000
/** Characters of an id's hash: a chat can have thousands of turns, and every read saves them. */
const TOLD_BY = 6
const told = (id: string) => createHash('sha256').update(id).digest('base64').slice(0, TOLD_BY)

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
 * State shared by whole-rollout reads and repeated projections of a growing child. `from` is
 * where the records begin when they are not the whole rollout: a turn's start. A turn that
 * holds more than `most` characters lets its oldest work go.
 */
export function codexHistoryParser(
  session: ProviderHistorySession,
  turnPrefix = session.id,
  { most = Infinity, from }: { most?: number; from?: TurnPlace | undefined } = {},
) {
  let projected: WeakMap<SavedTurn, Item[]> | undefined
  const turns: SavedTurn[] = (from?.known ?? []).map((known) => ({
    id: known.id,
    createdAt: known.createdAt,
    ...known.end,
    ends: known.end ? [{ index: -1, value: known.end }] : [],
    entries: [],
    weight: 0,
    ...(known.answered ? { answered: { index: -1 } } : {}),
    ...(known.prompted ? { prompted: { index: -1 } } : {}),
    ...(known.shown ? { shown: true } : {}),
    ...(known.changesCut ? { changesCut: true } : {}),
    before: known,
  }))
  let held = 0
  /** Where the record that is being added stands. */
  let here = { index: 0, bytes: 0 }
  /** The newest turn's start, and the one before it: also of turns taken back since. */
  let openings: Opening[] = []
  let reachesBack = false
  /** Names no turn has any more: those of turns taken back, and what a turn was called first. */
  const gone = new Set<string>(from?.name === undefined ? [] : [from.name])
  const withdrawn = new Set<string>(from?.withdrawn)
  const unnamed = (saved: SavedTurn) => saved.id.startsWith(`${turnPrefix}:turn:`)
  const nativeTurns = new Map(
    turns.flatMap((saved) => (unnamed(saved) ? [] : [[saved.id, saved] as const])),
  )
  /**
   * A turn Codex runs inside another, by its root turn. Codex 0.166 starts a
   * review's reviewer this way and never ends it (fixtures/review-rollout-codex-0.166.jsonl).
   */
  const innerTurns = new Map<string, string>(from?.inner)
  let current: SavedTurn | undefined
  /** Turns opened so far, withdrawn ones too: one without an id is named after its place. */
  let opened = from?.opened ?? 0
  /** Codex 0.100 and later says when a turn starts and ends, and which one a record is in. */
  let lifecycle = from?.lifecycle ?? false
  /** What the user typed is there as events; other user messages can be context Codex added. */
  let typed = from?.typed ?? false
  function end(saved: SavedTurn, value: TurnEnd): void {
    saved.status = value.status
    if (value.completedAt !== undefined) saved.completedAt = value.completedAt
    saved.ends.push({ index: here.index, value: { ...value } })
  }
  const isOlder = (id: string) => {
    const hash = told(id)
    for (let at = 0; at < from!.older.length; at += TOLD_BY)
      if (from!.older.startsWith(hash, at)) return true
    return false
  }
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
      end(current, { status: 'completed' })
    if (current && !current.status && nativeId && unnamed(current)) {
      projected?.delete(current)
      gone.add(current.id)
      current.id = nativeId
      nativeTurns.set(nativeId, current)
      return current
    }
    if (from?.older && nativeId && isOlder(nativeId)) reachesBack = true
    current = {
      id: nativeId ?? `${turnPrefix}:turn:${opened}`,
      createdAt,
      ends: [],
      entries: [],
      weight: 0,
    }
    openings = [
      ...openings.slice(-1),
      { turn: current, createdAt, ...here, opened, lifecycle, typed, before: turns.slice() },
    ]
    opened += 1
    if (nativeId) nativeTurns.set(nativeId, current)
    turns.push(current)
    return current
  }

  /** The user took back the last `count` prompts and everything after them. */
  function rollBack(count: number): void {
    while (count > 0 && turns.length > 0) {
      const taken = turns.pop()!
      nativeTurns.delete(taken.id)
      gone.add(taken.id)
      withdrawn.add(taken.id)
      held -= taken.weight
      if (taken.prompted) count -= 1
    }
    if (count > 0 && from?.older) reachesBack = true
    current = undefined
  }

  /** Lets a turn's oldest work go. */
  function fit(saved: SavedTurn): void {
    // Down to half, or every further record would go through all the entries again.
    cutTurn(saved, saved.weight - most / 2, (entry) => framesTurn(entry) || isFileChange(entry))
    if (saved.weight <= most) return
    saved.changesCut = true
    cutTurn(saved, saved.weight - most / 2, framesTurn)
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
    here = { index, bytes: bytes ?? 0 }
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
      end(active, {
        status:
          payload.type === 'turn_aborted'
            ? 'interrupted'
            : payload.type === 'task_failed'
              ? 'failed'
              : 'completed',
        completedAt: timestamp(payload.completed_at, createdAt),
      })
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
        end(current, { status: 'completed' })
      if (current.status) current = undefined
    }
    if (prompt && kind === 'event') typed = true
    const saved = turn(kind === 'rich' ? payload.turn_id : undefined, createdAt)
    projected?.delete(saved)
    if (prompt) saved.prompted ??= { index }
    else saved.answered ??= { index }
    saved.entries.push(entry)
    saved.weight += weight
    held += weight
    if (saved.weight > most) fit(saved)
  }

  /** What was known where a turn began: what came after it is read again from there. */
  function placeOf(
    { turn: { id: name }, createdAt: _at, before, ...opening }: Opening,
    last: boolean,
  ): TurnPlace {
    let calls = last ? KNOWN_CALLS : Infinity
    let room = KNOWN_CHANGES
    // What comes after the opening is read again from here: a turn it is about stays known.
    const late = ({ entries, ends }: SavedTurn) =>
      (entries.at(-1)?.index ?? -1) > opening.index || (ends.at(-1)?.index ?? -1) > opening.index
    const present = new Set(turns)
    const takenBack = before.findIndex((saved) => !present.has(saved))
    const first = Math.min(
      before.length - KNOWN_TURNS,
      takenBack === -1 ? before.length : takenBack,
    )
    const kept = last ? before.filter((saved, at) => at >= first || late(saved)) : before
    const named = new Set(kept)
    const known = kept.toReversed().map((saved): KnownTurn => {
      // The record that opens a turn can end the one before it.
      const ended = saved.ends.findLast(({ index }) => index <= opening.index)?.value
      const open = calls > 0 ? openCalls(saved).slice(-calls) : []
      calls -= open.length
      const changes = saved.changesCut ? [] : changesOf(saved, session.workspacePath, opening.index)
      const size = changes.reduce((total, [step, patch]) => total + step.length + patch.length, 0)
      const fits = !saved.changesCut && size <= room
      if (fits) room -= size
      return {
        id: saved.id,
        createdAt: saved.createdAt,
        ...(ended ? { end: ended } : {}),
        ...(saved.answered && saved.answered.index < opening.index ? { answered: true } : {}),
        ...(saved.prompted && saved.prompted.index < opening.index ? { prompted: true } : {}),
        ...(saved.shown ? { shown: true } : {}),
        ...(open.length > 0 ? { calls: open } : {}),
        ...(!fits ? { changesCut: true } : changes.length > 0 ? { changes } : {}),
      }
    })
    return {
      ...opening,
      name,
      known: known.toReversed(),
      older:
        (from?.older ?? '') +
        before
          .filter((saved) => !named.has(saved))
          .map(({ id }) => told(id))
          .join(''),
      inner: [...innerTurns].slice(last ? -KNOWN_TURNS : 0),
      withdrawn: [...withdrawn].slice(last ? -KNOWN_TURNS : 0),
    }
  }

  return {
    add,
    /**
     * Whole turns, and what is new of those from before `from`. A new Codex that goes on in an
     * old one's rollout changes what a turn without an end counts as.
     */
    *events(): Generator<DomainEvent[]> {
      const unended = lifecycle ? 'interrupted' : 'completed'
      const given = turns.filter(
        (saved) =>
          !saved.before ||
          saved.entries.length > 0 ||
          (saved.shown &&
            (saved.ends.length > (saved.before.end ? 1 : 0) ||
              (!saved.status && lifecycle !== from?.lifecycle))),
      )
      yield* historyEvents(given, session, unended)
    },
    /** About how many characters are held. */
    weight: () => held,
    /**
     * Lets the oldest work of all turns go until at most `most` characters are held, and
     * prompts only where that is not enough. Returns how many items less that shows.
     */
    keepNewest(most: number): number {
      let less = 0
      const itemsOf = (saved: SavedTurn) => turnItems(saved, session.workspacePath).length
      for (const stays of [framesTurn, () => false])
        for (const saved of turns) {
          if (held <= most) return less
          if (saved.entries.length === 0) continue
          const before = itemsOf(saved)
          cutTurn(saved, held - most, stays)
          less += before - itemsOf(saved)
        }
      return less
    },
    /** What `events`, once they were taken, do not say themselves. */
    missing: () => {
      const earlier = turns.filter(({ before }) => before)
      return {
        cut: turns.flatMap((saved) => (saved.cut || saved.before ? [saved.id] : [])),
        known: earlier.flatMap(({ id, before }) => (before!.shown ? [id] : [])),
        // A name can be given again: by a turn that was taken back and goes on.
        gone: [
          ...[...gone].filter((id) => !turns.some((saved) => saved.id === id)),
          ...turns.flatMap(({ id, before, shown }) => (before || shown ? [] : [id])),
        ],
        // Of the turns whose other items the chat keeps, whatever a read has of them.
        goneItems: turns.flatMap(({ id, entries, before, cut, items }) => {
          if (!before && !cut) return []
          const finished = new Set(entries.map(({ payload }) => payload.id))
          return [
            ...(before?.calls ?? []).flatMap(([call, item]) => (finished.has(call) ? [item] : [])),
            // A message is saved up to three times. The last read can have come between them.
            ...entries.flatMap((entry) => {
              const item = itemName(id, entry)
              return entry.kind === 'rich' || items?.has(item) ? [] : [item]
            }),
          ]
        }),
        /** A record is about a turn from before all that is known: these alone do not tell which. */
        reachesBack,
      }
    },
    /** The newest turn's start, also when it was taken back since, and the one before it. */
    openings: (): readonly Opening[] => openings,
    /** Leaves out the newest turn: it is read from its start later. */
    leaveOut({ turn }: Opening): void {
      if (turns.at(-1) === turn) turns.pop()
    },
    placeOf,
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
    if (saved.before || saved.cut) saved.items = new Set(items.map(({ item }) => item.id))
    if (items.length === 0 && !(saved.before && saved.shown)) continue
    saved.shown = true
    const status = saved.status ?? unended
    const mapped: Turn = {
      id: saved.id,
      threadId: session.id,
      status: 'running',
      createdAt: saved.createdAt,
    }
    const events: DomainEvent[] = [{ type: 'turn.started', turn: mapped }]
    const changes = new Map(saved.before?.changes)
    const earlier = changes.size
    let changed = false
    for (const { item, diff } of items) {
      events.push({ type: 'item.completed', item })
      if (diff) changes.set(item.id, diff)
      if (diff) changed = true
    }
    // What a turn changed in all is told by all of its changes.
    const patch = saved.changesCut || !changed ? undefined : turnDiff([...changes.values()])
    // A late change can take back what the chat already shows.
    if (patch || (patch === '' && earlier > 0))
      events.push({ type: 'diff.updated', turnId: saved.id, diff: patch })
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

/** What a turn cannot do without: the prompts, and which of them the user did not write. */
function framesTurn(entry: Entry): boolean {
  return (
    isPrompt(entry) ||
    (entry.kind === 'rich' &&
      (entry.payload.type === 'EnteredReviewMode' || entry.payload.type === 'ExitedReviewMode'))
  )
}

function isFileChange({ kind, payload }: Entry): boolean {
  return kind === 'rich' && String(payload.type).toLowerCase() === 'filechange'
}

/** The turn's file changes up to the record at `end`, by their steps. */
function changesOf(
  saved: SavedTurn,
  root: string,
  end: number,
): Array<[step: string, patch: string]> {
  const changes = new Map(saved.before?.changes)
  const entries = saved.entries.filter((entry) => entry.index < end && isFileChange(entry))
  if (entries.length > 0)
    for (const { item, diff } of turnItems({ ...saved, entries }, root))
      if (diff) changes.set(item.id, diff)
  return [...changes]
}

/** An item without an id of its own is named after its record's place. */
function itemName(turnId: string, { payload, index }: Pick<Entry, 'payload' | 'index'>): string {
  return typeof payload.id === 'string' ? payload.id : `${turnId}:item:${index}`
}

/** The turn's calls that no finished step stands for, by the names of the items that show them. */
function openCalls({ id, entries, before }: SavedTurn): Array<[call: string, item: string]> {
  const finished = new Set(
    entries.flatMap(({ kind, payload }) => (kind === 'rich' ? [payload.id] : [])),
  )
  const calls = entries.flatMap(({ kind, payload, index }): Array<[string, string]> =>
    kind === 'response' &&
    String(payload.type).endsWith('_call') &&
    typeof payload.call_id === 'string'
      ? [[payload.call_id, itemName(id, { payload, index })]]
      : [],
  )
  return [...(before?.calls ?? []), ...calls].filter(([call]) => !finished.has(call))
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
      id: itemName(turn.id, entry),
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
