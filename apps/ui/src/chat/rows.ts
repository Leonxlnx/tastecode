import type { ChatHunk, ChatItem } from '@yolren/contracts'
import { joinedWaits } from '../engine/core/dev'
import { withCompactions, type Compaction } from './compaction'
import type { Tool } from './items'

type Step = Tool | Extract<ChatItem, { kind: 'thinking' }>
type Other = Exclude<ChatItem, Step> | Compaction

export type Row =
  | { kind: 'steps'; id: string; items: Step[]; turn: number }
  | { kind: 'item'; item: Other; turn: number }

type TurnEnd = Extract<ChatItem, { kind: 'turn' }>
type NoticeItem = Extract<ChatItem, { kind: 'notice' }>

/** An ended turn's work, folded into one row over its answer: the steps and the short
    texts the agent wrote on the way, in order (`rows`), under one "Worked for" line. */
export type WorkRow = {
  kind: 'work'
  id: string
  /** What it opens to (`from` without runs that draw nothing). */
  rows: Row[]
  turn: number
  end: TurnEnd
  /** How many steps it took. */
  steps: number
  /** Its steps stand under its line instead: a turn that ended early, with no last words, leaves
      off where you can see it. */
  open?: true
  /** The rows it replaces. */
  from: Row[]
  /** Of `from`, what the agent said to your message before it set to work: in sight over the
      line, under the message. */
  reply: Row[]
  /** What of `from` stays in sight under its line, in order (a plan, a notice, a question
      still open, a message sent meanwhile and what was said to it): drawn as before, between
      the work and the answer. */
  kept: Row[]
}

/** What a turn under way (or one that was cut off) did before its newest stretches, folded into
    one row over them: a turn of twenty minutes stays as short as one that has just begun. */
export type EarlierRow = {
  kind: 'earlier'
  id: string
  /** What it opens to. */
  rows: Row[]
  turn: number
  /** How many steps those took. */
  steps: number
  /** The rows it replaces. */
  from: Row[]
  /** What of `from` stays in sight under its line, in order. */
  kept: Row[]
}

/** A row of the chat's own column: a finished turn's work comes as one row (`chatRowsOf`). */
export type ChatRowOf = Row | WorkRow | EarlierRow

/*
 * Rows and changes worked out before, by the item they start with (a run of steps by its
 * first step, a turn's changes by the turn's own item). Items are never changed in place
 * (the store puts a new object in for one that changed), so a run whose steps are the same
 * objects as last time is handed back as the same row, and a turn whose changed steps are the
 * same gets the same map: what's drawn from them is then not worked out again each time a
 * piece of streamed text comes in under them.
 */
const runs = new WeakMap<ChatItem, Extract<Row, { kind: 'steps' }>>()
const items = new WeakMap<Other, Extract<Row, { kind: 'item' }>>()
const changes = new WeakMap<ChatItem, { from: Tool[]; changed: Map<string, ChatHunk[]> }>()

const same = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((one, i) => one === b[i])

function keptRun(run: Extract<Row, { kind: 'steps' }>) {
  const first = run.items[0]!
  const was = runs.get(first)
  if (was && was.turn === run.turn && same(was.items, run.items)) return was
  runs.set(first, run)
  return run
}

function keptItem(item: Other, turn: number) {
  const was = items.get(item)
  if (was && was.turn === turn) return was
  const row = { kind: 'item' as const, item, turn }
  items.set(item, row)
  return row
}

const isAnswer = (row: Row) => row.kind === 'item' && row.item.kind === 'text' && !row.item.plan
const isPlan = (row: Row) =>
  row.kind === 'item' && row.item.kind === 'text' && Boolean(row.item.plan)
const hasWords = (row: Row) =>
  row.kind === 'item' && row.item.kind === 'text' && row.item.text.trim() !== ''
const isAsking = (row: Row) =>
  row.kind === 'steps' && row.items.some((step) => step.kind === 'tool' && step.state === 'asking')
/** What folds into a finished turn's work: its steps (except any still asking for an answer),
    the texts it wrote on the way (a plan stays out: it has its own card to build from) and a
    question it asked and got answered (one it stopped waiting for stays out: that it decided by
    itself is there to be seen). What doesn't fold stays in sight under the work's line. */
const folds = (row: Row) =>
  (row.kind === 'steps' && !isAsking(row)) ||
  isAnswer(row) ||
  (row.kind === 'item' &&
    row.item.kind === 'question' &&
    row.item.state !== 'open' &&
    row.item.letGo?.by !== 'wait')

const isUserRow = (row: Row) => row.kind === 'item' && row.item.kind === 'user'
const isCompaction = (row: ChatRowOf) => row.kind === 'item' && row.item.kind === 'compact'
/** A turn that was a compaction and nothing else, and kept its end: the row says how it went, so
    no line stands over it. */
function onlyCompacted(rows: ChatRowOf[], start: number) {
  let at = rows.length
  while (at > start && isCompaction(rows[at - 1]!)) at--
  return at === start && start < rows.length
}
/** What a helper asked for that no step of the chat shows (engine/chat/mirror.ts names its row). One
    that went on after its turn leaves such rows between that turn's end and your next message. */
const isHelpersAsk = (row: Row) =>
  row.kind === 'steps' && row.items.every((step) => step.id.startsWith('ask:'))
const isAside = (row: Row) =>
  row.kind === 'item' && (row.item.kind === 'notice' || row.item.kind === 'wrap')
const onlyThought = (row: Row) =>
  row.kind === 'steps' && row.items.every((step) => step.kind === 'thinking')
/** A run of nothing but thinking without words: Steps draws no row for it. */
const drawsNothing = (row: Row) =>
  row.kind === 'steps' && row.items.every((step) => step.kind === 'thinking' && !step.text)
const hasTool = (row: Row) => row.kind === 'steps' && row.items.some((step) => step.kind === 'tool')

/** Which of the lines a long turn can have many of a row is. */
const oneOfMany = (row: Row) =>
  row.kind === 'item' && row.item.kind === 'notice' ? row.item.of : undefined

const joins = new WeakMap<NoticeItem, { above: NoticeItem; line: NoticeItem }>()

/** Two such lines as one, or none when each says something of its own. */
function joined(above: Row, item: NoticeItem): NoticeItem | undefined {
  if (above.kind !== 'item' || above.item.kind !== 'notice' || !above.item.of) return undefined
  if (above.item.text === item.text && item.of === 'allowed') return item
  const text = joinedWaits(above.item.text, item.text)
  if (text === undefined || text === item.text) return text === undefined ? undefined : item
  const was = joins.get(item)
  if (was?.above === above.item) return was.line
  const line = { ...item, text }
  joins.set(item, { above: above.item, line })
  return line
}

/** What of a turn's rows stays in sight when they fold: what doesn't fold, and what the agent
    said to a message of yours sent meanwhile. Of the times the conversation was compacted only
    the last does: with the work between them folded away they would all stand in one place, and
    each has its own in what folds. So with the times it could not be, which a later one that
    worked does not hide, and the times the service was asked again; what the chosen mode allowed
    is said beside its step. */
function stays(rows: Row[]) {
  const kept: Row[] = []
  const last = new Map(rows.map((row) => [oneOfMany(row), row]))
  // A message sent meanwhile whose reply is still to come.
  let asked = false
  for (const row of rows) {
    if (isUserRow(row)) asked = true
    const of = oneOfMany(row)
    const stand = of ? of !== 'allowed' && last.get(of) === row : !folds(row)
    if (stand || (asked && isAnswer(row))) kept.push(row)
    if (isAnswer(row)) asked = false
  }
  return kept
}

/** Where a turn's own rows begin (`from`): after the message it answers (all of them, if more were
    sent before it began), which a notice may stand over, and what the helpers of the turn before
    asked for once that had ended; or after the compaction it goes on from (`asked`: it has either).
    A turn the agent began by itself has neither: after the lines that say so, or at `start`. */
function opening(rows: ChatRowOf[], start: number) {
  let from = start
  for (let at = start; at < rows.length; at++) {
    const row = rows[at] as Row
    if (isUserRow(row) || isCompaction(row)) from = at + 1
    else if (!isAside(row) && !(from === start && isHelpersAsk(row))) break
  }
  const asked = from > start
  while (
    !asked &&
    from < rows.length &&
    isAside(rows[from] as Row) &&
    !oneOfMany(rows[from] as Row)
  )
    from++
  return { from, asked }
}

/** The agent's first words to your message, said before it set to work (it may have thought
    first): their place among the rows, or -1. */
function replyAt(rows: ChatRowOf[], from: number, to = rows.length) {
  for (let at = from; at < to; at++) {
    const row = rows[at] as Row
    if (isAnswer(row)) return at
    if (!onlyThought(row) && !isAside(row)) return -1
  }
  return -1
}

/** The line's place in a turn that has no row to stand under: over all of it. */
export const TURN_TOP = 'top'

/**
 * The row the line of the turn under way stands under, `start` being the turn's first: your
 * message, and from the moment more than words follows the agent's reply to it, that reply (the
 * same place the turn's "Worked for" line takes when it ends). A turn the agent began by itself:
 * the line that says so, or `TURN_TOP`. Looks at the turn's first rows only.
 */
export function lineAfter(rows: ChatRowOf[], start: number) {
  const { from, asked } = opening(rows, start)
  if (from === start) return start < rows.length ? TURN_TOP : undefined
  const reply = asked ? replyAt(rows, from) : -1
  let next = reply + 1
  while (reply >= 0 && next < rows.length && isAnswer(rows[next] as Row)) next++
  const row = rows[reply >= 0 && next < rows.length ? reply : from - 1] as Row
  return row.kind === 'item' ? row.item.id : undefined
}

/** How many steps the agent took from `start` on (a helper's own are the helper's). */
export function stepsIn(rows: ChatRowOf[], start = 0) {
  let steps = 0
  for (let at = start; at < rows.length; at++) {
    const row = rows[at]!
    if (row.kind === 'earlier') steps += row.steps
    if (row.kind !== 'steps') continue
    for (const step of row.items) if (step.kind === 'tool' && !step.parent) steps++
  }
  return steps
}

/** How many steps the turn that begins at the row `start` took: those after its message. */
export const stepsOfTurn = (rows: ChatRowOf[], start: number) =>
  stepsIn(rows, opening(rows, start).from)

/** How many of a turn's newest stretches stay in sight while it goes on. */
const IN_SIGHT = 2

/** Where the part of a turn begins that may fold while it goes on: after your message and the
    agent's reply to it, or after the line that says why it began by itself. */
function earlierFrom(rows: ChatRowOf[], start: number) {
  const { from, asked } = opening(rows, start)
  const at = asked ? Math.max(from, replyAt(rows, from) + 1) : from
  // Under the line of a turn that ended early.
  const line = rows[at]
  return line?.kind === 'work' && line.open ? at + 1 : at
}

/**
 * Where the newest stretches of a turn begin (`start`: its first row), as the item there; none:
 * all of it is new. A stretch is what the agent says and the steps it takes after that. Looks at
 * the turn's newest rows only.
 */
export function sightOf(rows: ChatRowOf[], start: number) {
  const first = earlierFrom(rows, start)
  let stretches = 0
  for (let at = rows.length - 1; at > first; at--) {
    const row = rows[at] as Row
    if (row.kind !== 'item' || !isAnswer(row) || isAnswer(rows[at - 1] as Row)) continue
    if (++stretches === IN_SIGHT) return row.item.id
  }
  return undefined
}

const earlier = new WeakMap<Row, EarlierRow>()

/** What the line over a turn that nothing opens yet is called, by each item under it. */
const lineNames = new WeakMap<Step | Other, string>()

/** What the line over a turn's earlier work (`from`, from the row `at`) is called: after the row it
    stands under, for its own first one changes as a long chat's earlier rows come in. A turn the
    agent began by itself has none until all of it is here: its line keeps the name it had with
    the rows that were here first, or the reader's open line would shut with each page. */
function lineName(rows: ChatRowOf[], start: number, at: number, from: Row[]): string {
  const under = from.flatMap<Step | Other>((row) => (row.kind === 'steps' ? row.items : [row.item]))
  const above = opening(rows, start).from - 1
  const had = under.find((item) => lineNames.has(item))
  if (!had && above >= start) return `work:${turnKey(rows, above)}`
  const name = had ? lineNames.get(had)! : `work:${turnKey(rows, at)}`
  for (const item of under) lineNames.set(item, name)
  return name
}
const works = new WeakMap<ChatItem, WorkRow>()

/** A step that still runs or asks stays in sight, wherever it began. */
const underWay = (row: Row) =>
  row.kind === 'steps' &&
  row.items.some(
    (step) => step.kind === 'tool' && (step.state === 'running' || step.state === 'asking'),
  )

/**
 * What of a turn folds while it goes on: its rows before the item `sight`, which is where its
 * newest stretches begin, and where among the rows they start. The same row as last time when
 * they are the same objects, as for a finished turn (foldWork). None when there is nothing but
 * steps: a run of those has its own line already.
 */
function earlierOf(rows: ChatRowOf[], start: number, sight = sightOf(rows, start)) {
  if (sight === undefined) return undefined
  const at = earlierFrom(rows, start)
  // A turn that has only its message yet has no row there (`sight` is then the last turn's).
  if (at >= rows.length || rows[at]!.kind === 'work') return undefined
  const begins = (row: ChatRowOf) => row.kind === 'item' && row.item.id === sight
  let to = at + 1
  while (to < rows.length && !begins(rows[to]!)) to++
  if (to === rows.length) return undefined
  const first = rows[at] as Row
  const was = earlier.get(first)
  if (
    was &&
    was.turn === first.turn &&
    was.from.length === to - at &&
    was.from.every((row, i) => row === rows[at + i])
  )
    return { at, row: was }
  const from = rows.slice(at, to) as Row[]
  const out = stays(from)
  const kept = from.filter((one) => out.includes(one) || underWay(one))
  const shown = from.filter((one) => !kept.includes(one) && !drawsNothing(one))
  const steps = stepsIn(shown)
  if (steps === 0 || !shown.some(isAnswer)) return undefined
  const row: EarlierRow = {
    kind: 'earlier',
    id: lineName(rows, start, at, from),
    rows: shown,
    turn: first.turn,
    steps,
    from,
    kept,
  }
  earlier.set(first, row)
  return { at, row }
}

/** A chat's rows with the newest turn (from `start`) folded up to the item `sight`: which one
    that is waits for the reader (Earlier.tsx), so `chatRowsOf` leaves it to the view. */
export function foldEarlier(rows: ChatRowOf[], start: number, sight: string | undefined) {
  const found = sight === undefined ? undefined : earlierOf(rows, start, sight)
  if (!found) return rows
  const { at, row } = found
  return [...rows.slice(0, at), row, ...row.kept, ...rows.slice(at + row.from.length)]
}

/** The line a turn's rows (from `start`) have folded into: its earlier work while it goes on, its
    whole work once it has ended well; none: every row of it stands. */
export function lineOver(rows: ChatRowOf[], start: number) {
  for (let at = start; at < rows.length; at++) {
    const row = rows[at]!
    if (row.kind === 'work' || row.kind === 'earlier') return row
  }
  return undefined
}

/** What names the turn that begins at the row `start`: the first thing in it, folded or not, so
    that what of it stays in sight is not drawn anew as the rest folds. */
export function turnKey(rows: ChatRowOf[], start: number): string {
  for (let at = start; ; at++) {
    const row = rows[at]!
    const first = row.kind === 'work' || row.kind === 'earlier' ? row.from[0] : row
    if (first) return first.kind === 'item' ? first.item.id : first.id
  }
}

/** Whether another app's saved chat had no times for the turn. */
export const isUntimed = (end: TurnEnd) => end.elsewhere === true && end.ms <= 0

/**
 * A turn that ended with words, from `start` (its first row) to the rows' end: what came between
 * your message and the agent's last words becomes one work row (with nothing between, an
 * empty one: its line still stands over the answer). What must stay in sight (a plan, a
 * notice, a question still open) is not folded: it follows the work's line, in its order,
 * over the answer. So are the agent's words to you: its reply to your message stays right
 * under it, over the line, and its reply to one sent meanwhile right under that one. A turn
 * whose last words had more steps after them (it was cut off, or it tidied up last) keeps those
 * words in sight the same way: they are all the answer there is. Where the line would have
 * nothing to say (no times and no steps), all it wrote and thought stays in sight, in its
 * order: no reply is lifted over a thought that came before it. Only the turn's tail moves
 * (its answer), and a turn already folded is handed back as the same row when its rows are the
 * same objects (items are never changed in place): a settled turn costs a comparison per row
 * while an answer streams under it, no new arrays.
 */
function foldWork(rows: ChatRowOf[], start: number, end: TurnEnd, turn: number) {
  const { from, asked } = opening(rows, start)
  let to = rows.length
  while (to > from && isAnswer(rows[to - 1] as Row)) to--
  const was = works.get(end)
  if (
    was &&
    was.turn === turn &&
    was.from.length === to - from &&
    was.from.every((row, i) => row === rows[from + i])
  ) {
    rows.splice(from, to - from, ...was.reply, was, ...was.kept)
    return
  }
  const inner = rows.slice(from, to) as Row[]
  // Its line is then not drawn (headOf in items.tsx), so nothing folded could be opened.
  const wordless = isUntimed(end) && end.state !== 'stopped' && !inner.some(hasTool)
  const first = !wordless && asked ? replyAt(rows, from, to) : -1
  const reply = first < 0 ? [] : [rows[first] as Row]
  const rest = inner.filter((one) => !reply.includes(one))
  const answered = (rows.slice(to) as Row[]).some(hasWords) || inner.some(isPlan)
  const words = answered ? undefined : rest.findLast(hasWords)
  const staying = stays(rest)
  // A turn that only thought, and didn't say what, has nothing to open.
  const drawn = rest.filter((one) => !drawsNothing(one))
  const kept = drawn.filter((one) => wordless || one === words || staying.includes(one))
  const shown = drawn.filter((one) => !kept.includes(one))
  const row: WorkRow = {
    kind: 'work',
    id: `work:${end.id}`,
    rows: shown,
    turn,
    end,
    steps: stepsIn(inner),
    from: inner,
    reply,
    kept,
  }
  works.set(end, row)
  rows.splice(from, to - from, ...reply, row, ...kept)
}

/** The line of a turn that ended early (stopped, or on an error) and left no last words: over what it
    did, in the place a finished turn's line has, and says how it ended. */
function lineEarly(rows: ChatRowOf[], start: number, end: TurnEnd, turn: number) {
  const { from, asked } = opening(rows, start)
  const at = Math.max(from, (asked ? replyAt(rows, from) : -1) + 1)
  const was = works.get(end)
  const row: WorkRow =
    was?.turn === turn && was.open
      ? was
      : {
          kind: 'work',
          id: `work:${end.id}`,
          rows: [],
          turn,
          end,
          steps: stepsIn(rows, from),
          open: true,
          from: [],
          reply: [],
          kept: [],
        }
  works.set(end, row)
  rows.splice(at, 0, row)
}

/** The items as rows, with each finished turn's changes by file (for its files card) and
    what the agent wrote in it (for its Copy), and where each turn's rows start (`starts`,
    the index of its first row: the column draws a long chat by turns, window.ts). */
export function rowsOf(list: ChatItem[], working = false) {
  return rowsWith(list, false, working) as Omit<ReturnType<typeof rowsWith>, 'rows'> & {
    rows: Row[]
  }
}

/** A turn whose work is folded: one that ended well, and one read from another app's saved chat
    however it ended (nobody here watched it, and it can be thousands of steps). */
const foldsWork = (end: TurnEnd) => end.state === 'done' || end.elsewhere === true

/** rowsOf for a chat's own column: each turn that ended with an answer has its work folded into one
    row over that, each earlier one that was cut off all but its newest stretches (the
    chat's newest turn: `foldEarlier`). A side chat and a helper's panel keep every row.
    `working`: the agent is at work, for a compaction under way (compaction.ts). */
export function chatRowsOf(list: ChatItem[], working = false) {
  return rowsWith(list, true, working)
}

function rowsWith(list: ChatItem[], fold: boolean, working: boolean) {
  const rows: ChatRowOf[] = []
  const patches = new Map<string, Map<string, ChatHunk[]>>()
  const said = new Map<string, string>()
  const starts: number[] = []
  let started = -1
  // The first row of a turn that was cut off, until the next one begins.
  let cutOff = -1
  let run: Extract<Row, { kind: 'steps' }> | null = null
  let turn = 0
  let changed: Tool[] = []
  let words: string[] = []
  const begin = () => {
    if (turn === started) return
    const found = cutOff < 0 ? undefined : earlierOf(rows, cutOff)
    if (found) rows.splice(found.at, found.row.from.length, found.row, ...found.row.kept)
    cutOff = -1
    starts.push(rows.length)
    started = turn
  }
  const endRun = () => {
    if (run) rows[rows.length - 1] = keptRun(run)
    run = null
  }
  for (const item of withCompactions(list, working)) {
    if (item.kind === 'tool' || item.kind === 'thinking') {
      if (item.kind === 'tool' && item.file && item.hunks?.length && item.state === 'done')
        changed.push(item)
      if (!run) {
        begin()
        rows.push((run = { kind: 'steps', id: item.id, items: [], turn }))
      }
      run.items.push(item)
      continue
    }
    endRun()
    begin()
    // Two that nothing drawn stands between any more (what it thought is hidden) can be one line,
    // too. The server and the mirror join the others.
    if (item.kind === 'notice' && item.of) {
      let line: NoticeItem = item
      for (let above = rows.at(-1); above?.turn === turn; above = rows.at(-1)) {
        const both = joined(above as Row, line)
        if (!both) break
        line = both
        rows.pop()
      }
      rows.push(keptItem(line, turn))
      continue
    }
    if (fold && item.kind === 'turn' && !onlyCompacted(rows, starts[turn]!)) {
      const last = rows.at(-1)
      const cut = item.cut || item.limit
      const answered = item.state === 'stopped' && !cut && last?.kind === 'item' && isAnswer(last)
      if (foldsWork(item) || answered) foldWork(rows, starts[turn]!, item, turn)
      else {
        // The app closing and an account's limit have cards of their own, which say all of it.
        if (!cut) lineEarly(rows, starts[turn]!, item, turn)
        cutOff = starts[turn]!
      }
    }
    rows.push(keptItem(item, turn))
    if (item.kind === 'text' && item.text.trim()) words.push(item.text.trim())
    if (item.kind === 'turn') {
      const was = changes.get(item)
      if (was && same(was.from, changed)) patches.set(item.id, was.changed)
      else {
        const byFile = new Map<string, ChatHunk[]>()
        for (const tool of changed)
          byFile.set(tool.file!.path, [...(byFile.get(tool.file!.path) ?? []), ...tool.hunks!])
        changes.set(item, { from: changed, changed: byFile })
        patches.set(item.id, byFile)
      }
      said.set(item.id, words.join('\n\n'))
      changed = []
      words = []
      turn++
    }
  }
  endRun()
  return { rows, patches, said, turns: turn, starts }
}
