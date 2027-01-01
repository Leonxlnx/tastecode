import type { ChatHunk, ChatItem } from '@yolren/contracts'
import { joinedWaits } from '../engine/core/dev'
import { saysCompacted, withCompactions, type Compaction } from './compaction'
import { asOneTurn, endsAnswer, turnName, undoneSteps } from './one-turn'
import type { Tool } from './items'

type Step = Tool | Extract<ChatItem, { kind: 'thinking' }>
type Other = Exclude<ChatItem, Step> | Compaction

export type Row =
  | { kind: 'steps'; id: string; items: Step[]; turn: number }
  | { kind: 'item'; item: Other; turn: number }

type TurnEnd = Extract<ChatItem, { kind: 'turn' }>
type NoticeItem = Extract<ChatItem, { kind: 'notice' }>

/** An ended turn's work, folded into one row over its answer: everything the agent said and did
    on the way, in order (`rows`), under one "Worked for" line. */
export type WorkRow = {
  kind: 'work'
  id: string
  /** What it opens to (`from` without runs that draw nothing). */
  rows: Row[]
  turn: number
  end: TurnEnd
  /** How many steps it took. */
  steps: number
  /** The rows it replaces. */
  from: Row[]
  /** What Copy takes of `kept`, too. */
  over: Over
  /** What of `from` stays in sight under its line, in order (a plan, a notice, a question
      still open, a message sent meanwhile and what was said to it, a picture the answer has not
      got, the last words of a turn that ended without any): drawn as before, between the work
      and the answer. */
  kept: Row[]
  /** Those last words, where the turn ended without an answer: what came after them in `from` stood
      under them. */
  words: Row | undefined
}

/** The words that stay in sight over those the agent said since it last went on by itself (`last`),
    and over those before that (`before`), which its answer is where it then said nothing more. */
type Over = { last: string; before: string }

/** What a turn under way (or one that was cut off) did before its newest stretch, folded into
    one row over it: a turn of twenty minutes stays as short as one that has just begun. */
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

/** The steps that a run is named by: its first one, also after an older page of a long chat has
    brought more before it, or a run the reader opened would shut. */
const namesRun = new WeakSet<Step>()

function keptRun(run: Extract<Row, { kind: 'steps' }>) {
  const first = run.items[0]!
  const named = run.items.find((step) => namesRun.has(step)) ?? first
  namesRun.add(named)
  run.id = named.id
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
/** Words it said, and no plan. */
const isSaid = (row: Row) => isAnswer(row) && hasWords(row)
const PICTURE = /!\[[^\]]*\]\(/
const isPicture = (row: Row) =>
  row.kind === 'item' && row.item.kind === 'text' && PICTURE.test(row.item.text)
/** Words with a picture or a visual in them: something to look at, that no summary replaces. */
const isShowing = (row: Row) =>
  isPicture(row) ||
  (row.kind === 'item' && row.item.kind === 'text' && row.item.text.includes('```visual'))
const isAsking = (row: Row) =>
  row.kind === 'steps' && row.items.some((step) => step.kind === 'tool' && step.state === 'asking')
/** What the agent's words, its steps and its questions are: something it did itself. */
const isDoing = (row: Row) =>
  (row.kind === 'steps' && !drawsNothing(row)) ||
  isAnswer(row) ||
  (row.kind === 'item' && row.item.kind === 'question')
/** The line that says why the agent went on by itself (WAKE_PREFIX in the server's orchestrator.ts). */
const isWakeLine = (row: Row) =>
  row.kind === 'item' && row.item.kind === 'notice' && row.item.id.startsWith('subagents-done-')
/** What folds into a finished turn's work: its steps (except any still asking for an answer),
    the texts it wrote on the way (a plan stays out: it has its own card to build from), the line
    that says why it went on by itself, and a question it asked and got answered (one it stopped
    waiting for stays out: that it decided by itself is there to be seen). What doesn't fold stays
    in sight under the work's line. */
const folds = (row: Row) =>
  (row.kind === 'steps' && !isAsking(row)) ||
  isAnswer(row) ||
  isWakeLine(row) ||
  isCompacted(row) ||
  (row.kind === 'item' &&
    row.item.kind === 'question' &&
    row.item.state !== 'open' &&
    row.item.letGo?.by !== 'wait')

const isUserRow = (row: Row) => row.kind === 'item' && row.item.kind === 'user'
const isCompaction = (row: ChatRowOf) => row.kind === 'item' && row.item.kind === 'compact'
/** One you sent (`/compact`): a line of its own between two turns, which work can go on from. */
const isSentCompaction = (row: ChatRowOf) =>
  row.kind === 'item' && row.item.kind === 'compact' && !row.item.self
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
/** A run of nothing but thinking without words: Steps draws no row for it. */
const drawsNothing = (row: Row) =>
  row.kind === 'steps' && row.items.every((step) => step.kind === 'thinking' && !step.text)
const hasTool = (row: Row) => row.kind === 'steps' && row.items.some((step) => step.kind === 'tool')

/** Which of the lines a long turn can have many of a row is. */
const oneOfMany = (row: Row) => {
  if (row.kind !== 'item') return undefined
  // Read from a saved chat, in other words than the server's.
  if (row.item.kind === 'compact' && row.item.self)
    return row.item.state === 'failed' ? 'failed' : 'compaction'
  return row.item.kind === 'notice' ? row.item.of : undefined
}

/** One that worked and that the agent did by itself: part of its work, like a step. */
const isCompacted = (row: Row) => oneOfMany(row) === 'compaction'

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
    said to a message of yours sent meanwhile. That the conversation was compacted is part of the
    work as soon as the agent has gone on after it (`more`: with what comes after these rows); only
    one that nothing came after yet does. Of the times it could not be, which one that worked does
    not hide, the last does: with the work between them folded away they would all stand in one
    place, and each has its own in what folds. So with the times the service was asked again; what
    the chosen mode allowed is said beside its step. */
function stays(rows: Row[], more: boolean) {
  const kept: Row[] = []
  const last = new Map(rows.map((row) => [oneOfMany(row), row]))
  const compacted = last.get('compaction')
  if (compacted && (more || rows.slice(rows.indexOf(compacted) + 1).some(isDoing)))
    last.delete('compaction')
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

/** The last row of an answer after which the agent went on by itself (one-turn.ts). */
const endsOne = (row: Row) => row.kind === 'item' && endsAnswer(row.item)

const wordsOf = (rows: Row[]) =>
  rows
    .map((row) => (row.kind === 'item' && row.item.kind === 'text' ? row.item.text.trim() : ''))
    .filter(Boolean)
    .join('\n\n')

/** A shorter answer than this says nothing that a later one has to leave in sight. */
const LONG_ANSWER = 120

/** What one can choose from, or what goes with it: a list (also with letters), a table, or what is
    set in under one of these. Code is taken for one, too (`asks`). */
const CHOICES = /^(?:\s{2,}|\t|\s*(?:[-*+]|[*_(]*(?:\d+|[A-Za-z])[.)][*_)]*)\s|\s*\|)/
const CODE = /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1.*$|(?![\s\S]))/gm
/** A question mark that ends something, not one inside an address. In scripts that set no space
    after it, each one does. */
const QUESTION = /\?[*_)\]"'”’»]*(?:\s|$|\p{Extended_Pictographic})|[？؟]/u

/** Whether the person is asked something: a question in the last thing it says (with what to choose
    from under it, and a short word on that), or choices or a form to answer with (Visual.tsx). */
const asks = (words: string) => {
  if (/"type"\s*:\s*"(?:choices|form)"|"do"\s*:\s*[["]/.test(words)) return true
  const parts = words
    .replace(CODE, '\n\n- code\n\n')
    .trim()
    .split(/\n\s*\n/)
  let from = parts.length - 1
  const last = parts[from]!
  if (from > 0 && last.length <= LONG_ANSWER && CHOICES.test(parts[from - 1]!)) from--
  while (from > 0 && CHOICES.test(parts[from]!)) from--
  return QUESTION.test(parts.slice(from).join('\n'))
}

/** Whether an answer stays in sight over the one that came after it: it says far more (the agent
    reported, and then only remarked that a command had ended), or it has a picture, which no words
    replace. */
const outweighs = (was: string, now: string) =>
  (was.length > LONG_ANSWER && was.length > now.length * 2) ||
  (PICTURE.test(was) && !PICTURE.test(now))

/**
 * What of the answers a turn gave before its last one stays in sight (`rows`: what comes before
 * that, `last`: its rows; none yet, or none at all: the newest of those before is the last). Each
 * says where the work stood then, so a newer one replaces it, but for one that outweighs all that
 * stand after it, for the question that is still to be answered, and for the last one before a
 * message of yours: what the agent says after that answers that one.
 */
function answersBefore(rows: Row[], last: Row[]): Row[] {
  const kept: Row[][] = []
  // What stands after the one looked at, and whether it, or a message of yours, closes what was asked.
  const after = last.some(hasWords) ? [wordsOf(last)] : []
  let closed = after.some(asks)
  let yours = false
  for (let at = rows.length - 1; at >= 0; at--) {
    if (isUserRow(rows[at]!)) yours = closed = true
    if (!endsOne(rows[at]!)) continue
    const to = at + 1
    while (at > 0 && isAnswer(rows[at - 1]!) && !endsOne(rows[at - 1]!)) at--
    const answer = rows.slice(at, to)
    const words = wordsOf(answer)
    const open = !closed && asks(words)
    if (after.length === 0 || yours || open || after.every((one) => outweighs(words, one))) {
      kept.unshift(answer)
      after.push(words)
    }
    closed ||= open
    yours = false
  }
  return kept.flat()
}

/** What Copy takes of the rows that stay in sight (`kept`, of a turn's `from`): see `Over`. */
function wordsOver(from: Row[], kept: Row[]): Over {
  const last = from.findLastIndex(endsOne)
  if (last < 0) return { last: '', before: '' }
  const before = from.slice(0, last).findLastIndex(endsOne)
  const upTo = (end: number) => wordsOf(kept.filter((row) => from.indexOf(row) <= end))
  return { last: upTo(last), before: upTo(before) }
}

/** Where a turn's own rows begin (`from`): after the message it answers (all of them, if more were
    sent before it began), which a notice may stand over, and what the helpers of the turn before
    asked for once that had ended; or after the compaction it goes on from.
    A turn the agent began by itself has neither: after the lines that say so, or at `start`. */
function opening(rows: ChatRowOf[], start: number) {
  let from = start
  for (let at = start; at < rows.length; at++) {
    const row = rows[at] as Row
    if (isUserRow(row) || isSentCompaction(row)) from = at + 1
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
  return from
}

/** The line's place in a turn that has no row to stand under: over all of it. */
export const TURN_TOP = 'top'

/**
 * The row the line of the turn under way stands under, `start` being the turn's first: your
 * message, the same place the turn's "Worked for" line takes when it ends. A turn the agent began
 * by itself: the line that says so, or `TURN_TOP`. Looks at the turn's first rows only.
 */
export function lineAfter(rows: ChatRowOf[], start: number) {
  const from = opening(rows, start)
  if (from === start) return start < rows.length ? TURN_TOP : undefined
  const row = rows[from - 1] as Row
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

/** What names a row of the column: its item, or the first step of a run. */
const idOf = (row: Row) => (row.kind === 'item' ? row.item.id : row.id)

/**
 * Where the newest stretch of a turn begins (`start`: its first row), as the item there; none: all
 * of it is new. A stretch is what the agent says and the steps it takes after that, and one begins
 * where it goes on after the conversation was compacted: while it goes on, that one is in sight,
 * and what came before is behind the turn's line. Looks at the turn's newest rows only.
 */
export function sightOf(rows: ChatRowOf[], start: number) {
  const from = opening(rows, start)
  let wentOn = false
  for (let at = rows.length - 1; at > from; at--) {
    const row = rows[at] as Row
    const above = rows[at - 1] as Row
    wentOn ||= isDoing(row)
    if (wentOn && isCompacted(above)) return idOf(row)
    if (isAnswer(row) && (!isAnswer(above) || endsOne(above))) return idOf(row)
  }
  return undefined
}

const earlier = new WeakMap<Row, EarlierRow>()
const wentOnFrom = new WeakMap<EarlierRow, boolean>()

const itemsOf = (row: Row): (Step | Other)[] => (row.kind === 'steps' ? row.items : [row.item])

/** What the line over a turn that nothing opens yet is called, by each item under it. */
const lineNames = new WeakMap<Step | Other, string>()

/** What the line over a turn's earlier work (`from`, from the row `at`) is called: after the row it
    stands under, for its own first one changes as a long chat's earlier rows come in. A turn the
    agent began by itself has none until all of it is here: its line keeps the name it had with
    the rows that were here first, or the reader's open line would shut with each page. */
function lineName(rows: ChatRowOf[], start: number, at: number, from: Row[]): string {
  const under = from.flatMap(itemsOf)
  const above = opening(rows, start) - 1
  const had = under.find((item) => lineNames.has(item))
  const name = had ? lineNames.get(had)! : `work:${turnKey(rows, above >= start ? above : at)}`
  for (const item of under) lineNames.set(item, name)
  return name
}
const works = new WeakMap<ChatItem, WorkRow>()
const nameHad = (rows: Row[]) => {
  for (const row of rows)
    for (const item of itemsOf(row)) if (lineNames.has(item)) return lineNames.get(item)
  return undefined
}

/** A step that still runs or asks stays in sight, wherever it began. */
const underWay = (row: Row) =>
  row.kind === 'steps' &&
  row.items.some(
    (step) => step.kind === 'tool' && (step.state === 'running' || step.state === 'asking'),
  )

/**
 * What of a turn folds while it goes on: its rows before the item `sight`, which is where its
 * newest stretch begins, and where among the rows they start. The same row as last time when
 * they are the same objects, as for a finished turn (foldWork). None when there is nothing but
 * steps: a run of those has its own line already. Nor for words alone, with no step to count.
 */
function earlierOf(rows: ChatRowOf[], start: number, sight = sightOf(rows, start)) {
  if (sight === undefined) return undefined
  const at = opening(rows, start)
  // A turn that has only its message yet has no row there (`sight` is then the last turn's).
  if (at >= rows.length || rows[at]!.kind === 'work') return undefined
  let to = at + 1
  while (to < rows.length && idOf(rows[to] as Row) !== sight) to++
  if (to === rows.length) return undefined
  const first = rows[at] as Row
  let end = to
  while (end < rows.length && isAnswer(rows[end] as Row) && !endsOne(rows[end] as Row)) end++
  const ended = end < rows.length && endsOne(rows[end] as Row)
  const was = earlier.get(first)
  if (
    was &&
    wentOnFrom.get(was) === ended &&
    was.turn === first.turn &&
    was.from.length === to - at &&
    was.from.every((row, i) => row === rows[at + i])
  )
    return { at, row: was }
  const from = rows.slice(at, to) as Row[]
  const out = stays(from, true)
  const answers = answersBefore(from, ended ? (rows.slice(to, end + 1) as Row[]) : [])
  const kept = from.filter((one) => out.includes(one) || underWay(one) || answers.includes(one))
  const shown = from.filter((one) => !kept.includes(one) && !drawsNothing(one))
  const steps = stepsIn(shown)
  const compacted = shown.some(isCompacted)
  if (!compacted && (steps === 0 || !shown.some(isAnswer))) return undefined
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
  wentOnFrom.set(row, ended)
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
    if (!first) continue
    const item = first.kind === 'item' ? first.item : first.items[0]!
    const had = turnNames.get(item)
    if (had !== undefined) return had
    const name = namedIn(rows, at) ?? item.id
    turnNames.set(item, name)
    return name
  }
}

/** What each turn is called, by the thing in it that was its first. */
const turnNames = new WeakMap<Step | Other, string>()

/** The name that the turn with the row `from` has already: a long chat's earlier rows come in
    above its first ones, and with a new name all of it would be drawn anew. Looked for once for
    each thing that a turn begins with. */
function namedIn(rows: ChatRowOf[], from: number): string | undefined {
  const turn = rows[from]!.turn
  for (let at = from; at < rows.length && rows[at]!.turn === turn; at++) {
    const row = rows[at]!
    for (const one of row.kind === 'work' || row.kind === 'earlier' ? row.from : [row])
      for (const item of itemsOf(one)) {
        const name = turnNames.get(item)
        if (name !== undefined) return name
      }
  }
  return undefined
}

/** Whether another app's saved chat had no times for the turn. */
export const isUntimed = (end: TurnEnd) => end.elsewhere === true && end.ms <= 0

/**
 * An ended turn, from `start` (its first row) to the rows' end: what came between your message and
 * the agent's last words becomes one work row (with nothing between, an empty one: its line still
 * stands over the answer). All that was said on the way is in it, the first words to your message
 * too: the line and the answer are what is left. What must stay in sight (a plan, a notice, a
 * question still open) is not folded: it follows the work's line, in its order, over the answer. So
 * does the agent's reply to a message sent meanwhile, right under that one, and the last picture it
 * showed, where the answer shows none. An answer it had given before it went on by itself folds as
 * well, unless it outweighs the last (`answersBefore`) or the work after it was broken off: what it
 * said then is no answer. A turn whose last words had more steps after
 * them (it was stopped, it failed, or it tidied up last) keeps those words in sight the same way:
 * they are all the answer there is. Where the line would have nothing to say (no times and no
 * steps), all it wrote and thought stays in sight, in its order. Only the turn's tail moves (its
 * answer), and a turn already folded is handed back as the same row when its rows are the same
 * objects (items are never changed in place): a settled turn costs a comparison per row while an
 * answer streams under it, no new arrays.
 */
function foldWork(rows: ChatRowOf[], start: number, end: TurnEnd, turn: number) {
  const from = opening(rows, start)
  let to = rows.length
  while (to > from && isAnswer(rows[to - 1] as Row) && !endsOne(rows[to - 1] as Row)) to--
  const was = works.get(end)
  if (
    was &&
    was.turn === turn &&
    was.from.length === to - from &&
    was.from.every((row, i) => row === rows[from + i])
  ) {
    rows.splice(from, to - from, was, ...was.kept)
    return
  }
  const inner = rows.slice(from, to) as Row[]
  const answer = rows.slice(to) as Row[]
  // Its line is then not drawn (headOf in items.tsx), so nothing folded could be opened.
  const wordless = isUntimed(end) && end.state !== 'stopped' && !inner.some(hasTool)
  // A plan is the answer where nothing was said after it.
  const plan = inner.findLastIndex(isPlan)
  const answered = answer.some(hasWords) || plan > inner.findLastIndex(isSaid)
  const words = answered ? undefined : inner.findLast(isSaid)
  const newest = words && !endsOne(words) ? [words] : answer
  const answers = answersBefore(inner, end.state === 'done' && !end.limit ? newest : [])
  // Figures that an answer before the last showed go with that answer; a picture is worth seeing.
  const shows = answer.some(isShowing)
    ? undefined
    : (inner.slice(inner.findLastIndex(endsOne) + 1).findLast(isShowing) ??
      inner.findLast(isPicture))
  const staying = [...stays(inner, answer.some(hasWords)), ...answers]
  // A turn that only thought, and didn't say what, has nothing to open.
  const drawn = inner.filter((one) => !drawsNothing(one))
  const kept = drawn.filter(
    (one) => wordless || one === words || one === shows || staying.includes(one),
  )
  const shown = drawn.filter((one) => !kept.includes(one))
  const row: WorkRow = {
    kind: 'work',
    id: nameHad(inner) ?? `work:${turnName(end)}`,
    rows: shown,
    turn,
    end,
    steps: stepsIn(inner),
    from: inner,
    over: wordsOver(inner, kept),
    kept,
    words,
  }
  works.set(end, row)
  // Should the agent go on by itself, the line over this work then is the same one.
  for (const item of inner.flatMap(itemsOf)) lineNames.set(item, row.id)
  rows.splice(from, to - from, row, ...kept)
}

/** What Copy takes of a turn (from the row `start`): what the agent said since it last went on by
    itself (`now`), or else before that (`before`), under what is still in sight over it. `carded`:
    the turn has its card, and its work has not folded yet. */
function copied(
  rows: ChatRowOf[],
  start: number,
  now: string[],
  before: string[],
  carded: boolean,
) {
  const line = lineOver(rows, start)
  let over: Over | undefined
  if (line?.kind === 'work') over = line.over
  else if (carded) {
    const from = rows.slice(opening(rows, start)) as Row[]
    const kept = new Set([...stays(from, true), ...answersBefore(from, [])])
    over = wordsOver(
      from,
      from.filter((row) => kept.has(row)),
    )
  }
  const said = now.length > 0 ? [over?.last, ...now] : [over?.before, ...before]
  return said.filter(Boolean).join('\n\n')
}

/** The items as rows, with each finished turn's changes by file (for its files card) and
    what the agent wrote in it (for its Copy), and where each turn's rows start (`starts`,
    the index of its first row: the column draws a long chat by turns, window.ts). */
export function rowsOf(list: readonly ChatItem[], working = false) {
  return rowsWith(list, false, working) as Omit<ReturnType<typeof rowsWith>, 'rows'> & {
    rows: Row[]
  }
}

/** Whether the turn's end has a card of its own while nothing came after it: the app closed, or an
    account's limit was reached. It says all of it, so no line stands over such a turn yet, and
    what it did last stays in sight over the card. One read from another app's saved chat has none:
    nobody here watched it, and it can be thousands of steps. */
const hasCard = (end: TurnEnd) => Boolean(end.cut || end.limit) && end.elsewhere !== true

/** rowsOf for a chat's own column: each ended turn is one line for its work and its last words. The
    chat's newest turn, while it goes on or has its card, is folded up to its newest stretch
    (`foldEarlier`). A side chat and a helper's panel keep every row. `working`: the agent is at
    work, for a compaction under way (compaction.ts). */
export function chatRowsOf(list: readonly ChatItem[], working = false) {
  return rowsWith(list, true, working)
}

type ChatRows = ReturnType<typeof rowsWith>

/** Whether `now` is `was` with more words in its last item, and nothing else: every other item is
    the same object. */
function onlyMoreWords(was: readonly ChatItem[], now: readonly ChatItem[]) {
  const at = now.length - 1
  const from = was[at]
  const to = now[at]
  if (was.length !== now.length || from?.kind !== 'text' || to?.kind !== 'text') return false
  if (from.id !== to.id || from.plan || to.plan || !from.text.trim() || !to.text.trim())
    return false
  for (let i = 0; i < at; i++) if (was[i] !== now[i]) return false
  return !saysCompacted(to)
}

/** `chatRowsOf` for a column drawn again and again: the piece of an answer that arrives changes
    its own row and no other, so the rest is handed back as it was. After thousands of steps,
    working all of it out anew was most of what a streamed word cost. */
export function chatRowsKeeper() {
  let was: { list: readonly ChatItem[]; working: boolean; made: ChatRows } | undefined
  return (list: readonly ChatItem[], working = false): ChatRows => {
    let made: ChatRows | undefined
    if (was && was.working === working && onlyMoreWords(was.list, list)) {
      const rows = was.made.rows.slice()
      const last = rows.at(-1)
      const item = list.at(-1) as Other
      if (last?.kind === 'item' && last.item.id === item.id) {
        rows[rows.length - 1] = keptItem(item, last.turn)
        made = { ...was.made, rows }
      }
    }
    made ??= chatRowsOf(list, working)
    was = { list, working, made }
    return made
  }
}

function rowsWith(list: readonly ChatItem[], fold: boolean, working: boolean) {
  const rows: ChatRowOf[] = []
  const patches = new Map<string, Map<string, ChatHunk[]>>()
  const said = new Map<string, string>()
  const starts: number[] = []
  let started = -1
  // The newest turn, which ended with a card: its work folds once the next one begins.
  let carded: { start: number; end: TurnEnd; turn: number; copy: () => void } | undefined
  let run: Extract<Row, { kind: 'steps' }> | null = null
  let turn = 0
  let changed: Tool[] = []
  let words: string[] = []
  // Those of the part before, in a turn that went on by itself after an answer: Copy takes what
  // was said since, as long as anything was.
  let wordsBefore: string[] = []
  const begin = () => {
    if (turn === started) return
    if (carded) {
      const end = rows.pop()!
      foldWork(rows, carded.start, carded.end, carded.turn)
      carded.copy()
      rows.push(end)
      carded = undefined
    }
    starts.push(rows.length)
    started = turn
  }
  const endRun = () => {
    if (run) rows[rows.length - 1] = keptRun(run)
    run = null
  }
  for (const item of withCompactions(asOneTurn(list, working).items, working)) {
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
      const start = starts[turn]!
      const [now, before] = [words, wordsBefore]
      const copy = () => void said.set(item.id, copied(rows, start, now, before, false))
      if (hasCard(item)) carded = { start, end: item, turn, copy }
      else foldWork(rows, start, item, turn)
    }
    rows.push(keptItem(item, turn))
    if (item.kind === 'text' && item.text.trim()) words.push(item.text.trim())
    if (endsAnswer(item)) {
      wordsBefore = words
      words = []
    }
    if (item.kind === 'turn') {
      const undone = undoneSteps(item)
      if (undone) changed = changed.filter((tool) => !undone.has(tool.id))
      const was = changes.get(item)
      if (was && same(was.from, changed)) patches.set(item.id, was.changed)
      else {
        const byFile = new Map<string, ChatHunk[]>()
        for (const tool of changed)
          byFile.set(tool.file!.path, [...(byFile.get(tool.file!.path) ?? []), ...tool.hunks!])
        changes.set(item, { from: changed, changed: byFile })
        patches.set(item.id, byFile)
      }
      said.set(item.id, copied(rows, starts[turn]!, words, wordsBefore, carded?.end === item))
      changed = []
      words = []
      wordsBefore = []
      turn++
    }
  }
  endRun()
  return { rows, patches, said, turns: turn, starts }
}
