import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@yolren/contracts'
import { rowsOf } from './rows'

const tool = (id: string, more: Record<string, unknown> = {}) =>
  ({ id, kind: 'tool', name: 'Edit', state: 'done', ...more }) as unknown as ChatItem
const user = (id: string) => ({ id, kind: 'user', at: 1, parts: [{ text: 'go' }] }) as ChatItem
const text = (id: string, words: string) => ({ id, kind: 'text', text: words }) as ChatItem
const turn = (id: string) => ({ id, kind: 'turn', state: 'done', files: [] }) as unknown as ChatItem
const edit = (id: string, path: string) =>
  tool(id, { file: { path, added: 1, removed: 0 }, hunks: [{ header: '@@', lines: ['+a'] }] })

describe('rowsOf', () => {
  const chat = [user('u1'), tool('t1'), edit('t2', 'a.ts'), text('x1', 'done'), turn('turn1')]

  it('draws the same rows as before', () => {
    const { rows, patches, said, turns } = rowsOf(chat)
    expect(rows.map((row) => (row.kind === 'steps' ? `steps:${row.items.length}` : row.item.id))).toEqual([
      'u1',
      'steps:2',
      'x1',
      'turn1',
    ])
    expect([...patches.get('turn1')!.keys()]).toEqual(['a.ts'])
    expect(said.get('turn1')).toBe('done')
    expect(turns).toBe(1)
  })

  it('hands back the same rows and changes when only streamed text below them changed', () => {
    const before = rowsOf([...chat, user('u2'), text('x2', 'wri')])
    const after = rowsOf([...chat, user('u2'), text('x2', 'writing')])
    expect(after.rows[1]).toBe(before.rows[1])
    expect(after.rows[0]).toBe(before.rows[0])
    expect(after.patches.get('turn1')).toBe(before.patches.get('turn1'))
    expect(after.rows.at(-1)).not.toBe(before.rows.at(-1))
  })

  it('makes a new row when a step in the run changed', () => {
    const before = rowsOf(chat)
    const changed = chat.map((item) => (item.id === 't2' ? edit('t2', 'b.ts') : item))
    const after = rowsOf(changed)
    expect(after.rows[1]).not.toBe(before.rows[1])
    expect(after.rows[1]!.kind === 'steps' && after.rows[1]!.items[1]).toBe(changed[2])
    expect([...after.patches.get('turn1')!.keys()]).toEqual(['b.ts'])
  })

  it('makes a new row when a step joins the run', () => {
    const asked = user('u1')
    const first = tool('t1')
    const before = rowsOf([asked, first])
    const after = rowsOf([asked, first, tool('t3')])
    expect(after.rows[0]).toBe(before.rows[0])
    expect(after.rows[1]).not.toBe(before.rows[1])
    expect(after.rows[1]!.kind === 'steps' && after.rows[1]!.items.length).toBe(2)
  })
})
