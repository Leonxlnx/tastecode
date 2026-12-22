import type { ChatHunk, ChatItem } from '@yolren/contracts'
import type { Tool } from './items'

type Step = Tool | Extract<ChatItem, { kind: 'thinking' }>
type Other = Exclude<ChatItem, Step>

export type Row =
  | { kind: 'steps'; id: string; items: Step[]; turn: number }
  | { kind: 'item'; item: Other; turn: number }

type TurnEnd = Extract<ChatItem, { kind: 'turn' }>

/** A finished turn's work, folded into one row over its answer: the steps and the short
    texts the agent wrote on the way, in order (`rows`), under one "Worked for" line. */
export type WorkRow = {
  kind: 'work'
  id: string
  /** What it opens to (`from` without runs that draw nothing). */
  rows: Row[]
  turn: number
  end: TurnEnd
  /** The rows it replaces. */
  from: Row[]
  /** What of `from` stays in sight under its line, in order (a plan, a notice, a question
      still open): drawn as before, between the work and the answer. */
  kept: Row[]
}

/** A row of the chat's own column: a finished turn's work comes as one row (`chatRowsOf`). */
export type ChatRowOf = Row | WorkRow

/*
 * Rows and changes worked out before, by the item they start with (a run of steps by its
 * first step, a turn's changes by the turn's own item). Items are never changed in place
 * (the store puts a new object in for one that changed), so a run whose steps are the same
 * objects as last time is handed back as the same row, and a turn whose changed steps are the
 * same gets the same map: what's drawn from them is then not worked out again each time a
 * piece of streamed text comes in under them.
 */
const runs = new WeakMap<ChatItem, Extract<Row, { kind: 'steps' }>>()
const items = new WeakMap<ChatItem, Extract<Row, { kind: 'item' }>>()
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

const works = new WeakMap<ChatItem, WorkRow>()

const isAnswer = (row: Row) => row.kind === 'item' && row.item.kind === 'text' && !row.item.plan
/** What folds into a finished turn's work: its steps, the texts it wrote on the way (a plan
    stays out: it has its own card to build from) and a question it asked and got answered.
    What doesn't fold stays in sight under the work's line. */
const folds = (row: Row) =>
  row.kind === 'steps' ||
  isAnswer(row) ||
  (row.kind === 'item' && row.item.kind === 'question' && row.item.state !== 'open')

const isUserRow = (row: Row) => row.kind === 'item' && row.item.kind === 'user'
const isAside = (row: Row) =>
  row.kind === 'item' && (row.item.kind === 'notice' || row.item.kind === 'wrap')

/** Where a turn's own rows begin: after the message it answers (all of them, if more were sent
    before it began), which a notice may stand over. A turn with no message of yours: `start`. */
function afterMessage(rows: ChatRowOf[], start: number) {
  let from = start
  for (let at = start; at < rows.length; at++) {
    const row = rows[at] as Row
    if (isUserRow(row)) from = at + 1
    else if (!isAside(row)) break
  }
  return from
}

/** The row the line of the turn under way stands under, `start` being the turn's first: your
    message. None for a turn that began with no message of yours. */
export function lineAfter(rows: ChatRowOf[], start: number) {
  const from = afterMessage(rows, start)
  const row = from > start ? rows[from - 1] : undefined
  return row?.kind === 'item' ? row.item.id : undefined
}

/**
 * A turn that ended well, from `start` (its first row) to the rows' end: what came between
 * your message and the agent's last words becomes one work row (with nothing between, an
 * empty one: its line still stands over the answer). What must stay in sight (a plan, a
 * notice, a question still open) is not folded: it follows the work's line, in its order,
 * over the answer. Only the
 * turn's tail moves (its answer), and a turn already folded is handed back as the same row
 * when its rows are the same objects (items are never changed in place): a settled turn costs
 * a comparison per row while an answer streams under it, no new arrays.
 */
function foldWork(rows: (Row | WorkRow)[], start: number, end: TurnEnd, turn: number) {
  const from = afterMessage(rows, start)
  let to = rows.length
  while (to > from && isAnswer(rows[to - 1] as Row)) to--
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
  const kept = inner.filter((one) => !folds(one))
  // What the work opens to: thinking alone draws no step (Steps shows tools), so a turn that
  // only thought has nothing to open.
  const shown = inner.filter(
    (one) => folds(one) && (one.kind !== 'steps' || one.items.some((step) => step.kind === 'tool')),
  )
  const row: WorkRow = {
    kind: 'work',
    id: `work:${end.id}`,
    rows: shown,
    turn,
    end,
    from: inner,
    kept,
  }
  works.set(end, row)
  rows.splice(from, to - from, row, ...kept)
}

/** The items as rows, with each finished turn's changes by file (for its files card) and
    what the agent wrote in it (for its Copy), and where each turn's rows start (`starts`,
    the index of its first row: the column draws a long chat by turns, window.ts). */
export function rowsOf(list: ChatItem[]) {
  return rowsWith(list, false) as Omit<ReturnType<typeof rowsWith>, 'rows'> & { rows: Row[] }
}

/** rowsOf for a chat's own column: each turn that ended well has its work folded into one
    row over its answer (a side chat and a helper's panel keep every row). */
export function chatRowsOf(list: ChatItem[]) {
  return rowsWith(list, true)
}

function rowsWith(list: ChatItem[], fold: boolean) {
  const rows: (Row | WorkRow)[] = []
  const patches = new Map<string, Map<string, ChatHunk[]>>()
  const said = new Map<string, string>()
  const starts: number[] = []
  let started = -1
  let run: Extract<Row, { kind: 'steps' }> | null = null
  let turn = 0
  let changed: Tool[] = []
  let words: string[] = []
  const endRun = () => {
    if (run) rows[rows.length - 1] = keptRun(run)
    run = null
  }
  for (const item of list) {
    if (item.kind === 'tool' || item.kind === 'thinking') {
      if (item.kind === 'tool' && item.file && item.hunks?.length && item.state === 'done')
        changed.push(item)
      if (!run) {
        if (turn !== started) starts.push(rows.length)
        started = turn
        rows.push((run = { kind: 'steps', id: item.id, items: [], turn }))
      }
      run.items.push(item)
      continue
    }
    endRun()
    if (turn !== started) starts.push(rows.length)
    started = turn
    if (fold && item.kind === 'turn' && item.state === 'done')
      foldWork(rows, starts[turn]!, item, turn)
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
