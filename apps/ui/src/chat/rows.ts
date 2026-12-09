import type { ChatHunk, ChatItem } from '@yolren/contracts'
import type { Tool } from './items'

type Step = Tool | Extract<ChatItem, { kind: 'thinking' }>
type Other = Exclude<ChatItem, Step>

export type Row =
  | { kind: 'steps'; id: string; items: Step[]; turn: number }
  | { kind: 'item'; item: Other; turn: number }

export function rowsOf(items: ChatItem[]) {
  const rows: Row[] = []
  const patches = new Map<string, Map<string, ChatHunk[]>>()
  const said = new Map<string, string>()
  let run: Extract<Row, { kind: 'steps' }> | null = null
  let turn = 0
  let changed = new Map<string, ChatHunk[]>()
  let words: string[] = []
  for (const item of items) {
    if (item.kind === 'tool' || item.kind === 'thinking') {
      if (item.kind === 'tool' && item.file && item.hunks?.length && item.state === 'done')
        changed.set(item.file.path, [...(changed.get(item.file.path) ?? []), ...item.hunks])
      if (!run) rows.push((run = { kind: 'steps', id: item.id, items: [], turn }))
      run.items.push(item)
      continue
    }
    run = null
    rows.push({ kind: 'item', item, turn })
    if (item.kind === 'text' && item.text.trim()) words.push(item.text.trim())
    if (item.kind === 'turn') {
      patches.set(item.id, changed)
      said.set(item.id, words.join('\n\n'))
      changed = new Map()
      words = []
      turn++
    }
  }
  return { rows, patches, said, turns: turn }
}
