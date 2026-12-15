import type { ChatHunk, ChatItem } from '@yolren/contracts'
import type { Tool } from './items'

type Step = Tool | Extract<ChatItem, { kind: 'thinking' }>
type Other = Exclude<ChatItem, Step>

export type Row =
  | { kind: 'steps'; id: string; items: Step[]; turn: number }
  | { kind: 'item'; item: Other; turn: number }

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
/** What a turn's agent wrote, by the turn's item, kept while its text items are the same
    objects: joining every turn's text on each render copied the whole chat's text per batch. */
const writing = new WeakMap<ChatItem, { from: ChatItem[]; said: string }>()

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

/** The items as rows, with each finished turn's changes by file (for its files card) and
    what the agent wrote in it (for its Copy), and where each turn's rows start (`starts`,
    the index of its first row: the column draws a long chat by turns, window.ts). */
export function rowsOf(list: ChatItem[]) {
  const rows: Row[] = []
  const patches = new Map<string, Map<string, ChatHunk[]>>()
  const said = new Map<string, string>()
  const starts: number[] = []
  let started = -1
  let run: Extract<Row, { kind: 'steps' }> | null = null
  let turn = 0
  let changed: Tool[] = []
  let texts: ChatItem[] = []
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
    rows.push(keptItem(item, turn))
    if (item.kind === 'text') texts.push(item)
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
      const wrote = writing.get(item)
      if (wrote && same(wrote.from, texts)) said.set(item.id, wrote.said)
      else {
        const words: string[] = []
        for (const text of texts)
          if (text.kind === 'text' && text.text.trim()) words.push(text.text.trim())
        const joined = words.join('\n\n')
        writing.set(item, { from: texts, said: joined })
        said.set(item.id, joined)
      }
      changed = []
      texts = []
      turn++
    }
  }
  endRun()
  return { rows, patches, said, turns: turn, starts }
}
