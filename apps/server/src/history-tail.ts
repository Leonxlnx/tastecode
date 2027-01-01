import { setImmediate as nextTurn } from 'node:timers/promises'
import type { DomainEvent, Item } from '@harness/contracts'
import { WHOLE_LOG, type HistoryRange } from './history-order.js'
import {
  carriedState,
  DEFAULT_HISTORY_PAGE_TURNS,
  encodeHistoryCursor,
  historyTurnKey,
  shortHash,
  type HistoryCarry,
  type HistoryEntry,
  type HistoryPage,
  type HistoryPageCursor,
} from './history-page.js'
import {
  carriesContextWindow,
  compactOrderedReplay,
  countsTokens,
  historyItemId,
  isPrompt,
} from './history-replay.js'
import { shortenEvent, shortenWholeItem } from './history-shorten.js'
import { orderedTurnId } from './provider-history-order.js'
import { projectHistoryItems } from './side-chat.js'

/** The rows a newest page carries state from, besides the rows inside it. */
export const HISTORY_STATE_EVENT_TYPES: ReadonlySet<DomainEvent['type']> = new Set([
  'usage.updated',
  'approval.requested',
  'approval.resolved',
  'user_input.requested',
  'user_input.resolved',
  'turn.completed',
  'thread.error',
  'plan.updated',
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

/** Rows of a chat read from one end of a part of its log, in the order they were read. */
export type HistoryRows = {
  rows: HistoryEntry[]
  /** Every row between the end it began at and this one was looked at. */
  reached: number
}

/** The store's log and its history index, as the bounded reader uses them. */
export type HistorySource = {
  lastSeq(threadId: string): number
  /** Changes whenever rows of the chat went. */
  historyEpoch(threadId: string): number
  /** The order rows are shown in; undefined until `indexHistory` indexed the chat. */
  historyRanges(threadId: string): { ranges: readonly HistoryRange[]; exact: boolean } | undefined
  indexHistory(threadId: string): Promise<void>
  /** Readable active rows from `from` up to before `before`, at most about as many as asked. */
  historyRowsFrom(
    end: 'newest' | 'oldest',
    threadId: string,
    range: { from: number; before: number },
    limits: { rows: number; characters: number },
  ): HistoryRows
  /** The rows of a part of the log that name an item, oldest first. */
  historyRowsNaming(threadId: string, itemId: string, from: number, before: number): HistoryEntry[]
  historyStateIn(
    threadId: string,
    type: DomainEvent['type'],
    from: number,
    before: number,
  ): HistoryEntry | undefined
  historyKeyFirstSeqs(threadId: string, keys: readonly string[]): Map<string, number>
  historyCarryBefore(threadId: string, seq: number): HistoryCarry
  /** The change a turn reported last, if that row is in this part of the log. */
  latestTurnDiff(
    threadId: string,
    turnId: string,
    range: { from: number; before: number },
  ): HistoryEntry | undefined
}

export type HistoryPageLimits = {
  /** What a page holds at most, in bytes on the wire; the newest step is on it whatever it takes. */
  bytes: number
  /** The rows of the first read; the next ones grow. */
  rows: number
}

export const HISTORY_PAGE_LIMITS: HistoryPageLimits = { bytes: 800_000, rows: 128 }

const MAX_READ_ROWS = 1_024
/** What one read takes at most: reading and parsing a megabyte kept other requests waiting. */
const READ_CHARACTERS = 250_000
/** How many more reads look for the newest prompt, where it is on no row of the page. */
const PROMPT_READS = 8
/** A turn's start and its prompt are among its first rows. */
const OPENING = { rows: 64, characters: 1_000_000 }
/** What stands around an event: `{"seq":123456,"event":…},`. */
const ENTRY_BYTES = 24
/** How much of a text that still streams counts: a step's is cut to about this much. */
const STREAMED_CHARACTERS = 8_000
/** Other requests are answered at least this often while a page is read. */
const SLICE_MS = 12

/** The chat's rows changed under a read; it starts again. */
class HistoryMoved extends Error {}
/** The rows are not in the order the ends of the turns told; only the chat's index says it. */
class HistoryUnordered extends Error {}

type Pause = () => Promise<void> | undefined

/**
 * Reads one page of a chat from the end of its log, or before `before`, without reading the
 * rows older than the page. A page ends between turns, after `turnLimit` of them: at a row no
 * turn and no item of the page began before, so a prompt recorded ahead of its turn, a tool
 * that finished turns later and turns that overlap stay together. One that would hold more
 * than the limit in bytes ends inside a turn instead. It then begins with that turn's start
 * and what its earlier rows left unfinished, and says which prompt it answers.
 *
 * The newest page also carries what older rows still hold: the latest usage and requests
 * nobody has answered.
 */
export async function readHistoryPage(
  source: HistorySource,
  threadId: string,
  request: { before?: HistoryPageCursor | undefined; turnLimit?: number | undefined },
  limits: HistoryPageLimits = HISTORY_PAGE_LIMITS,
): Promise<HistoryPage> {
  const turnLimit = Math.max(1, request.turnLimit ?? DEFAULT_HISTORY_PAGE_TURNS)
  return readSteadily(source, threadId, async (pause) => {
    const order = await orderOf(source, threadId)
    const read = (before?: HistoryPageCursor) =>
      new PageReader(source, threadId, order, limits, pause).read(turnLimit, before)
    if (!request.before) return (await read())!
    return (await read(request.before)) ?? { ...(await read())!, reset: true }
  })
}

/**
 * What was written after `afterSeq`, for a client that fell behind; undefined when that is
 * more than one answer holds, and the client is better off with the newest page.
 */
export function readHistoryAfter(
  source: HistorySource,
  threadId: string,
  afterSeq: number,
  limits: HistoryPageLimits = HISTORY_PAGE_LIMITS,
): Promise<HistoryEntry[] | undefined> {
  return readSteadily(source, threadId, async (pause) => {
    const before = source.lastSeq(threadId) + 1
    const entries: HistoryEntry[] = []
    let bytes = 0
    let rows = limits.rows
    for (let from = afterSeq + 1; from < before;) {
      const read = source.historyRowsFrom(
        'oldest',
        threadId,
        { from, before },
        { rows, characters: READ_CHARACTERS },
      )
      for (const row of read.rows) {
        const entry = shortened(row)
        entries.push(entry)
        bytes += bytesOf(entry.event)
        if (bytes > limits.bytes) return undefined
      }
      from = read.reached
      rows = Math.min(rows * 2, MAX_READ_ROWS)
      await pause()
    }
    return entries
  })
}

/** Whether a row of a chat passes a test, asked from the newest one back. */
export function historyHas(
  source: HistorySource,
  threadId: string,
  test: (entry: HistoryEntry) => boolean,
): Promise<boolean> {
  return readSteadily(source, threadId, async (pause) => {
    let rows = HISTORY_PAGE_LIMITS.rows
    for (let before = source.lastSeq(threadId) + 1; before > 0;) {
      const read = source.historyRowsFrom(
        'newest',
        threadId,
        { from: 0, before },
        { rows, characters: READ_CHARACTERS },
      )
      if (read.rows.some(test)) return true
      before = read.reached
      rows = Math.min(rows * 2, MAX_READ_ROWS)
      await pause()
    }
    return false
  })
}

/** One item of a chat whole, as its rows leave it. */
export function readHistoryItem(
  source: HistorySource,
  threadId: string,
  itemId: string,
): Promise<Item | undefined> {
  return readSteadily(source, threadId, async (pause) => {
    if (!source.historyRanges(threadId)) await orderOf(source, threadId)
    const first = source.historyKeyFirstSeqs(threadId, [`i:${itemId}`]).get(`i:${itemId}`)
    if (first === undefined) return undefined
    const rows = await rowsNaming(source, threadId, itemId, first, undefined, pause)
    const item = projectHistoryItems(rows).find(({ id }) => id === itemId)
    return item && shortenWholeItem(item)
  })
}

/** Runs a read in slices; one whose rows went meanwhile runs again, at last in one go. */
async function readSteadily<Result>(
  source: HistorySource,
  threadId: string,
  read: (pause: Pause) => Promise<Result>,
): Promise<Result> {
  for (let attempt = 0; ; attempt += 1) {
    const epoch = source.historyEpoch(threadId)
    let since = performance.now()
    const pause: Pause = () => {
      if (attempt >= 3 || performance.now() - since < SLICE_MS) return undefined
      return nextTurn().then(() => {
        if (source.historyEpoch(threadId) !== epoch) throw new HistoryMoved()
        since = performance.now()
      })
    }
    try {
      return await read(pause)
    } catch (error) {
      if (error instanceof HistoryUnordered) await source.indexHistory(threadId)
      else if (!(error instanceof HistoryMoved)) throw error
    }
  }
}

/** The row a page begins with, among those read, and whether that is inside a turn. */
type Cut = { row: number; inside: boolean }

type Order = { ranges: readonly HistoryRange[]; exact: boolean }

async function orderOf(source: HistorySource, threadId: string): Promise<Order> {
  let order = source.historyRanges(threadId)
  if (!order) {
    await source.indexHistory(threadId)
    order = source.historyRanges(threadId)
  }
  // Only a chat that was deleted meanwhile has none after that.
  if (!order) throw new Error('Thread not found')
  return order
}

async function rowsNaming(
  source: HistorySource,
  threadId: string,
  itemId: string,
  from: number,
  end: number | undefined,
  pause: Pause,
): Promise<HistoryEntry[]> {
  const before = end ?? source.lastSeq(threadId) + 1
  const rows: HistoryEntry[] = []
  let step = 256
  while (from < before) {
    const started = performance.now()
    const next = Math.min(before, from + step)
    for (const row of source.historyRowsNaming(threadId, itemId, from, next))
      if (historyItemId(row.event) === itemId) rows.push(row)
    // An imported item is one row, and the chat behind it can be hundreds of megabytes.
    const last = rows.at(-1)?.event
    if (last?.type === 'item.completed' && last.item.turnId.startsWith('import:')) break
    from = next
    const spent = performance.now() - started
    if (spent < SLICE_MS / 4) step *= 2
    else if (spent > SLICE_MS) step = Math.max(16, step >> 1)
    await pause()
  }
  return rows
}

class PageReader {
  /** Newest first, as they are read. */
  #rows: HistoryEntry[] = []
  /** The turn each row is shown in; for a chat shown as it was written, the one it names. */
  #turns: Array<string | undefined> = []
  #seen = new Set<string>()
  /** The turns on a page that begins with each row. */
  #counts: number[] = []
  /** The bytes of a page that begins with each row. */
  #bytes: number[] = []
  /** The first row of any item on that page, among the rows of the same turn. */
  #itemsBegan: number[] = []
  #weights = new Weights()
  /** The first row of anything read. Only for a chat shown as it was written. */
  #began = Number.MAX_SAFE_INTEGER
  /** A page may begin here, once an older turn turns out to come before it. */
  #boundary: number | undefined
  /** The oldest row a page is known to begin whole turns with. */
  #between: number | undefined
  #snapshotSeq: number
  #inOrder: boolean

  constructor(
    private readonly source: HistorySource,
    private readonly threadId: string,
    private readonly order: Order,
    private readonly limits: HistoryPageLimits,
    private readonly pause: Pause,
  ) {
    this.#snapshotSeq = source.lastSeq(threadId)
    this.#inOrder = order.ranges === WHOLE_LOG
  }

  /** Undefined when the row a cursor names is gone. */
  async read(
    turnLimit: number,
    cursor: HistoryPageCursor | undefined,
  ): Promise<HistoryPage | undefined> {
    const { ranges } = this.order
    let index = ranges.length - 1
    let end = this.#snapshotSeq + 1
    /** The turn the newer page begins with. Its rows end here where that is inside of it. */
    let continued: string | undefined
    if (cursor) {
      index = ranges.findIndex(({ from, to }) => from <= cursor.row && cursor.row < to)
      continued = index < 0 ? undefined : this.#turnAt(cursor.row, ranges[index]!)
      if (cursor.seq > this.#snapshotSeq || continued === undefined) return undefined
      if (shortHash(continued) !== cursor.turnHash) return undefined
      end = cursor.row
    }
    const cut = await this.#readBack(index, end, turnLimit)
    await this.pause()
    return cursor ? this.#older(cut, continued) : this.#newest(cut)
  }

  #turnAt(seq: number, range: HistoryRange): string | undefined {
    const { rows } = this.source.historyRowsFrom(
      'oldest',
      this.threadId,
      { from: seq, before: seq + 1 },
      { rows: 1, characters: 1 },
    )
    return rows[0] && this.#turnOf(rows[0].event, range)
  }

  /** Reads until the page is full. Undefined when it holds everything there is. */
  async #readBack(index: number, end: number, turnLimit: number): Promise<Cut | undefined> {
    const { ranges } = this.order
    let rows = this.limits.rows
    let before = end
    for (; index >= 0; index -= 1) {
      const range = ranges[index]!
      before = Math.min(before, range.to)
      while (before > range.from) {
        const read = this.source.historyRowsFrom(
          'newest',
          this.threadId,
          { from: range.from, before },
          { rows, characters: READ_CHARACTERS },
        )
        before = read.reached
        rows = Math.min(rows * 2, MAX_READ_ROWS)
        const firstSeqs = this.#firstSeqs(read.rows, range)
        for (const row of read.rows) {
          const between = this.#add(row, range, firstSeqs)
          if (between !== undefined && this.#counts[between]! >= turnLimit)
            return { row: between, inside: false }
          const full = this.#bytes.at(-1)! > this.limits.bytes ? this.#cut() : undefined
          if (full) return full
        }
        await this.pause()
      }
      before = this.#snapshotSeq + 1
    }
    return undefined
  }

  /** The first rows of what the rows name. An imported item is one row and needs no looking up. */
  #firstSeqs(rows: readonly HistoryEntry[], range: HistoryRange): Map<string, number> {
    if (range.turn?.startsWith('import:')) return new Map()
    const keys = new Set<string>()
    for (const { event } of rows) for (const key of historyIndexKeys(event)) keys.add(key)
    return this.source.historyKeyFirstSeqs(this.threadId, [...keys])
  }

  /** Takes in the next older row. Gives a newer one that begins whole turns, once it is known. */
  #add(
    row: HistoryEntry,
    range: HistoryRange,
    firstSeqs: ReadonlyMap<string, number>,
  ): number | undefined {
    const index = this.#rows.length
    const turn = this.#turnOf(row.event, range)
    const newer = this.#turns[index - 1]
    let between: number | undefined
    if (!this.#inOrder) {
      if (turn !== undefined && newer !== undefined && turn !== newer) between = index - 1
    } else if (turn !== undefined) {
      between = this.#boundary
      this.#boundary = undefined
    }
    this.#between = between ?? this.#between

    // A step run here has several rows: shortened before they are folded into one, it could
    // lose the word that it was. An imported one is one row, and need not be kept whole.
    const entry = shortened(row)
    this.#rows.push(range.turn?.startsWith('import:') ? entry : row)
    this.#turns.push(turn)
    if (turn !== undefined) this.#seen.add(turn)
    this.#counts.push(this.#seen.size)
    this.#bytes.push((this.#bytes[index - 1] ?? 0) + this.#weights.of(entry.event))

    // A check of a finished turn runs on beside later ones: it joins none of them on a page.
    const check = 'item' in row.event && row.event.item.subagent?.check === true
    const item = check ? undefined : historyItemId(row.event)
    const itemBegan = (item === undefined ? undefined : firstSeqs.get(`i:${item}`)) ?? row.seq
    const others = this.#inOrder || turn === newer ? this.#itemsBegan[index - 1] : undefined
    this.#itemsBegan.push(Math.min(others ?? itemBegan, itemBegan))
    if (this.#inOrder) {
      // A row the index never saw could name anything older.
      for (const key of check ? [] : historyIndexKeys(row.event))
        this.#began = Math.min(this.#began, firstSeqs.get(key) ?? 0)
      if (turn !== undefined && this.#began >= row.seq) this.#boundary = index
    }
    return between
  }

  #turnOf(event: DomainEvent, range: HistoryRange): string | undefined {
    if (this.#inOrder) return historyTurnKey(event)
    if (!this.order.exact) {
      const named = orderedTurnId(event)
      const misplaced = (event.type === 'thread.started') !== (range.turn === undefined)
      if (misplaced || (named !== undefined && named !== range.turn)) throw new HistoryUnordered()
    }
    return range.turn
  }

  /**
   * Where a page that grew too big begins: between two turns if that leaves it half full,
   * else inside one, before a row no item of the page began before if there is one. Undefined
   * while the rows read hold no step.
   */
  #cut(): Cut | undefined {
    const enough = this.limits.bytes * 0.4
    if (this.#between !== undefined && this.#bytes[this.#between]! >= enough)
      return { row: this.#between, inside: false }
    let fallback: Cut | undefined
    for (let row = this.#rows.length - 2; row >= 0; row -= 1) {
      const { seq, event } = this.#rows[row]!
      if (this.#turns[row] === undefined || !isStep(event)) continue
      const cut = { row, inside: true }
      if (this.#itemsBegan[row]! >= seq && this.#bytes[row]! >= enough) return cut
      fallback ??= cut
    }
    return fallback
  }

  async #newest(cut: Cut | undefined): Promise<HistoryPage> {
    let rows = this.#page(cut)
    let opening: HistoryEntry | undefined
    if (cut?.inside) {
      const turn = this.#turns[cut.row]!
      const seq = this.#rows[cut.row]!.seq
      const begun = await this.#begun(cut.row, turn)
      opening = begun.opening
      const plan = this.source.historyStateIn(this.threadId, 'plan.updated', begun.from, seq)
      const ofTurn = plan?.event.type === 'plan.updated' && plan.event.turnId === turn
      rows = [...begun.rows, ...(ofTurn ? [plan] : []), ...this.#earlierDiff(turn, seq), ...rows]
      await this.pause()
    }
    const events = compactOrderedReplay(rows).map(shortened)
    const newest = events.at(-1)
    // The page covers the log to its end, whatever its last row was folded into.
    if (newest) events[events.length - 1] = { ...newest, seq: this.#snapshotSeq }
    await this.pause()
    if (!cut) return this.#answer(cut, events, opening)
    const before = [...(await this.#tasksAtPrompt(cut.row, opening)), ...this.#carried(cut.row)]
    return this.#answer(cut, [...before, ...events], opening)
  }

  /** The tasks as the newest prompt found them, where that was before the page: the window leaves
      out of the list what was finished by then. Most chats have no tasks: nothing is read for them. */
  async #tasksAtPrompt(cut: number, opening: HistoryEntry | undefined): Promise<HistoryEntry[]> {
    const end = this.#snapshotSeq + 1
    if (!this.source.historyStateIn(this.threadId, 'plan.updated', 0, end)) return []
    const prompt = (await this.#newestPrompt()) ?? opening
    const plan = prompt && this.source.historyStateIn(this.threadId, 'plan.updated', 0, prompt.seq)
    const onPage = this.#rows.slice(0, cut + 1).some(({ seq }) => seq === plan?.seq)
    return plan && !onPage ? [plan] : []
  }

  /** The newest prompt, also some way before what was read: an agent can go on by itself for
      dozens of turns after it. */
  async #newestPrompt(): Promise<HistoryEntry | undefined> {
    let prompt = this.#rows.find(({ event }) => isPrompt(event))
    let before = this.#rows.at(-1)!.seq
    for (let reads = 0; !prompt && before > 0 && reads < PROMPT_READS; reads += 1) {
      await this.pause()
      const { rows, reached } = this.source.historyRowsFrom(
        'newest',
        this.threadId,
        { from: 0, before },
        { rows: MAX_READ_ROWS, characters: READ_CHARACTERS },
      )
      prompt = rows.find(({ event }) => isPrompt(event))
      before = reached
    }
    return prompt
  }

  async #older(cut: Cut | undefined, continued: string | undefined): Promise<HistoryPage> {
    let rows = this.#page(cut)
    let opening: HistoryEntry | undefined
    if (cut?.inside) {
      const turn = this.#turns[cut.row]!
      const begun = await this.#begun(cut.row, turn)
      opening = begun.opening
      // The newer page has the change of a turn that goes on there.
      const diff = turn === continued ? [] : this.#earlierDiff(turn, this.#rows[cut.row]!.seq)
      rows = [...begun.rows, ...diff, ...rows]
    }
    if (this.#inOrder) rows = this.#withLaterDiffs(rows, continued)
    await this.pause()
    const events = compactOrderedReplay(rows, { older: true }).map(shortened)
    await this.pause()
    return this.#answer(cut, events, opening)
  }

  /** The rows of the page, oldest first. */
  #page(cut: Cut | undefined): HistoryEntry[] {
    if (!cut) return this.#rows.slice().reverse()
    const rows = this.#rows.slice(0, cut.row + 1).reverse()
    if (!cut.inside || !this.#inOrder) return rows
    // A turn before the cut can have its change told after it; the page that turn is on has it.
    const turn = this.#turns[cut.row]
    const seq = this.#rows[cut.row]!.seq
    return rows.filter(
      ({ event }) =>
        event.type !== 'diff.updated' ||
        event.turnId === turn ||
        this.#beganBefore(`t:${event.turnId}`, seq) === undefined,
    )
  }

  #answer(
    cut: Cut | undefined,
    events: HistoryEntry[],
    opening: HistoryEntry | undefined,
  ): HistoryPage {
    const seq = this.#snapshotSeq
    const olderCursor =
      cut === undefined
        ? null
        : encodeHistoryCursor(this.threadId, {
            seq,
            turnHash: shortHash(this.#turns[cut.row]!),
            row: this.#rows[cut.row]!.seq,
          })
    const inside = cut?.inside && { opening: opening ? [shortened(opening)] : [] }
    return { events, page: { olderCursor, snapshotSeq: seq, ...inside } }
  }

  /**
   * What the rows of a turn before a cut leave to the page after it: the turn's start, and
   * the earlier rows of items that went on.
   */
  async #begun(
    cut: number,
    turn: string,
  ): Promise<{ rows: HistoryEntry[]; opening: HistoryEntry | undefined; from: number }> {
    const cutSeq = this.#rows[cut]!.seq
    const page = this.#rows.slice(0, cut + 1)
    const onPage = new Set(page.map(({ seq }) => seq))
    let from = cutSeq
    let started: HistoryEntry | undefined
    let opening: HistoryEntry | undefined
    for (const range of this.#rangesOf(turn)) {
      from = Math.min(from, range.from)
      const { rows } = this.source.historyRowsFrom(
        'oldest',
        this.threadId,
        { from: range.from, before: Math.min(range.to, this.#snapshotSeq + 1) },
        OPENING,
      )
      for (const row of rows) {
        const { event } = row
        if (event.type === 'turn.started' && event.turn.id === turn) started ??= row
        else if (isPrompt(event) && historyTurnKey(event) === turn) opening ??= row
      }
      if (started && opening) break
    }

    const rows: HistoryEntry[] = []
    if (this.#itemsBegan[cut]! < cutSeq) {
      const looked = new Set<string>()
      for (const [index, { event }] of page.entries()) {
        const item = historyItemId(event)
        if (item === undefined || looked.has(item)) continue
        looked.add(item)
        if (!this.#inOrder && this.#turns[index] !== turn) continue
        const began = this.#beganBefore(`i:${item}`, cutSeq)
        if (began === undefined) continue
        // Newest first: this is how the item ended, if it did. Its first row says where.
        const whole = event.type === 'item.completed' && !!event.item.text
        const before = whole ? began + 1 : cutSeq
        rows.push(
          ...(await rowsNaming(this.source, this.threadId, item, began, before, this.pause)),
        )
      }
      rows.sort((left, right) => left.seq - right.seq)
    }
    return {
      rows: started && !onPage.has(started.seq) ? [started, ...rows] : rows,
      opening: opening && !onPage.has(opening.seq) ? opening : undefined,
      from,
    }
  }

  /** The change a turn reported last, where that was before the cut. */
  #earlierDiff(turn: string, before: number): HistoryEntry[] {
    const diff = this.source.latestTurnDiff(this.threadId, turn, { from: 0, before })
    return diff ? [diff] : []
  }

  /** A turn's change can be told after newer turns began: it is shown with its turn. */
  #withLaterDiffs(rows: HistoryEntry[], continued: string | undefined): HistoryEntry[] {
    const from = rows.reduce((newest, { seq }) => Math.max(newest, seq), 0) + 1
    const later = { from, before: Number.MAX_SAFE_INTEGER }
    const lastRows = new Map<string, number>()
    for (const [index, { event }] of rows.entries()) {
      const turn = historyTurnKey(event)
      if (turn !== undefined && turn !== continued) lastRows.set(turn, index)
    }
    const diffs = new Map<number, HistoryEntry>()
    for (const [turn, index] of lastRows) {
      const diff = this.source.latestTurnDiff(this.threadId, turn, later)
      if (diff) diffs.set(index, diff)
    }
    if (diffs.size === 0) return rows
    return rows.flatMap((row, index) => (diffs.has(index) ? [row, diffs.get(index)!] : [row]))
  }

  #beganBefore(key: string, before: number): number | undefined {
    const first = this.source.historyKeyFirstSeqs(this.threadId, [key]).get(key)
    return first !== undefined && first < before ? first : undefined
  }

  /** Where the rows of a turn stand. */
  #rangesOf(turn: string): HistoryRange[] {
    if (!this.#inOrder) return this.order.ranges.filter((range) => range.turn === turn)
    const from = this.#beganBefore(`t:${turn}`, Number.MAX_SAFE_INTEGER)
    return from === undefined ? [] : [{ from, to: Number.MAX_SAFE_INTEGER, turn }]
  }

  /** What the rows before the page hold open. */
  #carried(cut: number): HistoryEntry[] {
    const prior = this.#prior()
    const reports = this.#rows.filter(({ event }) => event.type === 'usage.updated')
    const latest = reports[0]
    const latestContext = reports.find(({ event }) => carriesContextWindow(event))
    // Beside a later report only a turn's own counts stay.
    const superseded = latest && prior.usage && !countsTokens(prior.usage.event)
    const older = this.#rows
      .slice(cut + 1)
      .filter(
        (row) =>
          row.event.type !== 'usage.updated' ||
          row === latest ||
          row === latestContext ||
          countsTokens(row.event),
      )
    return carriedState(older.reverse(), {
      ...prior,
      ...(superseded ? { usage: undefined } : {}),
      ...(latestContext ? { contextUsage: undefined } : {}),
    })
  }

  /** What the rows that were not read hold open. */
  #prior(): HistoryCarry {
    const { ranges } = this.order
    const oldest = this.#rows.at(-1)!
    if (this.#inOrder) return this.source.historyCarryBefore(this.threadId, oldest.seq)

    const read = new Set(this.#rows.map(({ seq }) => seq))
    const unread = (requests: ReadonlyMap<string, HistoryEntry>) =>
      new Map([...requests].filter(([, { seq }]) => !read.has(seq)))
    // Only a turn run here asks for anything, and those are in the order of the log.
    const open = this.source.historyCarryBefore(this.threadId, this.#snapshotSeq + 1)
    let usage: HistoryEntry | undefined
    let contextUsage: HistoryEntry | undefined
    let index = ranges.findIndex(({ from, to }) => from <= oldest.seq && oldest.seq < to)
    let before = oldest.seq
    // Bounded: an agent may never report a window, and a chat can have thousands of turns.
    for (let looked = 0; index >= 0 && looked < 256 && !contextUsage; looked += 1) {
      const { from } = ranges[index]!
      const row = this.source.historyStateIn(this.threadId, 'usage.updated', from, before)
      if (row) {
        usage ??= row
        if (carriesContextWindow(row.event)) contextUsage = row
        before = row.seq
      } else {
        index -= 1
        before = Math.min(ranges[index]?.to ?? 0, this.#snapshotSeq + 1)
      }
    }
    return {
      usage,
      contextUsage,
      approvals: unread(open.approvals),
      userInputs: unread(open.userInputs),
    }
  }
}

/** What each row adds to a page: a row the page folds into a newer one adds nothing. */
class Weights {
  #whole = new Set<string>()
  #streamed = new Map<string, number>()

  of(event: DomainEvent): number {
    const key = foldedInto(event)
    if (event.type === 'item.delta') {
      if (this.#whole.has(key!)) return 0
      const before = this.#streamed.get(key!) ?? 0
      const after = Math.min(STREAMED_CHARACTERS, before + event.textDelta.length)
      this.#streamed.set(key!, after)
      return after - before
    }
    if (key !== undefined) {
      if (this.#whole.has(key)) return 0
      this.#whole.add(key)
    }
    return bytesOf(event)
  }
}

function foldedInto(event: DomainEvent): string | undefined {
  const item = historyItemId(event)
  if (item !== undefined) return `i:${item}`
  if (event.type === 'diff.updated') return `d:${event.turnId}`
  if (event.type === 'plan.updated') return 'plan'
  if (event.type === 'usage.updated' && !countsTokens(event)) return 'usage'
  return undefined
}

function bytesOf(event: DomainEvent): number {
  return Buffer.byteLength(JSON.stringify(event)) + ENTRY_BYTES
}

function shortened(entry: HistoryEntry): HistoryEntry {
  const event = shortenEvent(entry.event)
  return event === entry.event ? entry : { ...entry, event }
}

/** A row a page can begin at. Not a line of the chat: two of a kind may have to be one. */
function isStep(event: DomainEvent): boolean {
  return (
    (event.type === 'item.started' || event.type === 'item.completed') &&
    event.item.type !== 'notice'
  )
}
