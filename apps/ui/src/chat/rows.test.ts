import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@yolren/contracts'
import { chatRowsOf, rowsOf, type ChatRowOf } from './rows'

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
    expect(
      rows.map((row) => (row.kind === 'steps' ? `steps:${row.items.length}` : row.item.id)),
    ).toEqual(['u1', 'steps:2', 'x1', 'turn1'])
    expect([...patches.get('turn1')!.keys()]).toEqual(['a.ts'])
    expect(said.get('turn1')).toBe('done')
    expect(turns).toBe(1)
  })

  it('says where each turn starts, a run of steps included', () => {
    const notice = { id: 'n1', kind: 'notice', text: 'x' } as unknown as ChatItem
    const { rows, starts } = rowsOf([
      ...chat,
      notice,
      user('u2'),
      tool('t3'),
      turn('turn2'),
      tool('t4'),
      text('x3', 'still going'),
    ])
    expect(starts).toEqual([0, 4, 8])
    expect(starts.map((at) => rows[at]!.turn)).toEqual([0, 1, 2])
    expect(rows.slice(4, 8).every((row) => row.turn === 1)).toBe(true)
    expect(rowsOf([]).starts).toEqual([])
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

describe('chatRowsOf', () => {
  const name = (row: ChatRowOf): string =>
    row.kind === 'steps'
      ? `steps:${row.items.length}`
      : row.kind === 'work'
        ? `work[${row.rows.map(name).join(',')}]`
        : row.item.id

  it("folds a finished turn's work into one row over its answer", () => {
    const { rows, starts } = chatRowsOf([
      user('u1'),
      text('x0', 'Let me look'),
      tool('t1'),
      text('x1', 'Found it'),
      edit('t2', 'a.ts'),
      text('x2', 'Done: the answer'),
      turn('turn1'),
      user('u2'),
      tool('t3'),
      text('x3', 'still going'),
    ])
    expect(rows.map(name)).toEqual([
      'u1',
      'work[x0,steps:1,x1,steps:1]',
      'x2',
      'turn1',
      'u2',
      'steps:1',
      'x3',
    ])
    expect(starts).toEqual([0, 4])
    // A side chat keeps every row.
    expect(rowsOf([user('u1'), tool('t1'), text('x1', 'a'), turn('turn1')]).rows).toHaveLength(4)
  })

  it('hands back the same work row while text streams under it', () => {
    const done = [user('u1'), tool('t1'), text('x1', 'answer'), turn('turn1'), user('u2')]
    const before = chatRowsOf([...done, text('x2', 'wri')])
    const after = chatRowsOf([...done, text('x2', 'writing')])
    expect(after.rows[1]).toBe(before.rows[1])
    expect(after.rows[1]!.kind).toBe('work')
  })

  const plan = (id: string) =>
    ({ id, kind: 'text', text: '# Plan', plan: 'plans/todo.md' }) as unknown as ChatItem
  const question = (id: string, state: 'open' | 'answered' | 'skipped') =>
    ({ id, kind: 'question', questions: [], state }) as unknown as ChatItem

  it('folds a plan turn: its work over the plan card, the card and the closing text in sight', () => {
    const { rows, starts } = chatRowsOf([
      user('u1'),
      text('x0', 'I will plan it'),
      tool('t1'),
      edit('t2', 'plans/todo.md'),
      plan('p1'),
      text('x1', 'Ready to build?'),
      turn('turn1'),
      user('u2'),
    ])
    expect(rows.map(name)).toEqual(['u1', 'work[x0,steps:2]', 'p1', 'x1', 'turn1', 'u2'])
    // The plan card once, never inside the work.
    expect(rows.filter((row) => row.kind === 'item' && row.item.id === 'p1')).toHaveLength(1)
    expect(starts).toEqual([0, 5])
    // A plan as the turn's last words: still the work over it.
    expect(chatRowsOf([user('u1'), tool('t1'), plan('p1'), turn('turn1')]).rows.map(name)).toEqual([
      'u1',
      'work[steps:1]',
      'p1',
      'turn1',
    ])
  })

  it('hands back the same work row and plan row for a settled plan turn', () => {
    const done = [user('u1'), tool('t1'), plan('p1'), text('x1', 'ok'), turn('turn1'), user('u2')]
    const before = chatRowsOf([...done, text('x2', 'wri')])
    const after = chatRowsOf([...done, text('x2', 'writing')])
    expect(after.rows[1]).toBe(before.rows[1])
    expect(after.rows[2]).toBe(before.rows[2])
    expect(after.rows.map(name)).toEqual(['u1', 'work[steps:1]', 'p1', 'x1', 'turn1', 'u2', 'x2'])
  })

  it('folds a turn around a card that stays: a question still open, a notice, a wrap-up', () => {
    const notice = { id: 'n1', kind: 'notice', text: 'x' } as unknown as ChatItem
    const wrap = { id: 'w1', kind: 'wrap', recap: 'r' } as unknown as ChatItem
    expect(
      chatRowsOf([
        user('u1'),
        tool('t1'),
        question('q1', 'open'),
        text('x0', 'meanwhile'),
        notice,
        tool('t2'),
        wrap,
        text('x1', 'a'),
        turn('turn1'),
      ]).rows.map(name),
    ).toEqual(['u1', 'work[steps:1,x0,steps:1]', 'q1', 'n1', 'w1', 'x1', 'turn1'])
  })

  it('folds an answered choice, an answered approval, a helper and a browser step', () => {
    const approved = tool('t1', { state: 'done', always: 'Bash' })
    const denied = tool('t2', { state: 'denied' })
    const helper = tool('t3', { tool: 'agent', helper: { id: 'h1', name: 'scout' } })
    const browser = tool('t4', { tool: 'browser', name: 'browser_open' })
    expect(
      chatRowsOf([
        user('u1'),
        approved,
        question('q1', 'answered'),
        denied,
        question('q2', 'skipped'),
        helper,
        browser,
        edit('t5', 'a.ts'),
        text('x1', 'done'),
        turn('turn1'),
      ]).rows.map(name),
    ).toEqual(['u1', 'work[steps:1,q1,steps:1,q2,steps:3]', 'x1', 'turn1'])
  })

  it('leaves a turn that stopped as it was', () => {
    const stopped = {
      id: 'turn1',
      kind: 'turn',
      state: 'stopped',
      files: [],
    } as unknown as ChatItem
    expect(chatRowsOf([user('u1'), tool('t1'), text('x1', 'a'), stopped]).rows.map(name)).toEqual([
      'u1',
      'steps:1',
      'x1',
      'turn1',
    ])
  })

  describe('a turn read from the saved chat of another app', () => {
    const ended = (state: string) =>
      ({ id: 'turn1', kind: 'turn', state, files: [], elsewhere: true }) as unknown as ChatItem

    it('is folded however it ended: a message, one line, the answer', () => {
      for (const state of ['done', 'stopped', 'failed']) {
        const list = [user('u1'), tool('t1'), text('x1', 'a'), tool('t2'), text('x2', 'b')]
        expect(chatRowsOf([...list, ended(state)]).rows.map(name)).toEqual([
          'u1',
          'work[steps:1,x1,steps:1]',
          'x2',
          'turn1',
        ])
      }
    })

    it('keeps its last words in sight when more steps came after them', () => {
      const list = [user('u1'), text('x1', 'a'), tool('t1'), text('x2', 'b'), tool('t2')]
      const before = chatRowsOf([...list, ended('stopped')])
      expect(before.rows.map(name)).toEqual(['u1', 'work[x1,steps:1,steps:1]', 'x2', 'turn1'])
    })

    it('keeps every text in sight where no line could say what is folded', () => {
      const thought = { id: 'th1', kind: 'thinking', text: 'Hm' } as unknown as ChatItem
      const untimed = (over: object) =>
        ({ ...turn('turn1'), ms: 0, elsewhere: true, ...over }) as ChatItem
      const chat = (end: ChatItem, ...more: ChatItem[]) =>
        chatRowsOf([
          user('u1'),
          text('x0', 'First, the important warning.'),
          thought,
          ...more,
          text('x1', 'Done.'),
          end,
        ]).rows.map(name)
      expect(chat(untimed({}))).toEqual(['u1', 'work[]', 'x0', 'x1', 'turn1'])
      // Its steps, its time or that it was stopped is something to say.
      expect(chat(untimed({}), tool('t1'))).toEqual(['u1', 'work[x0,steps:2]', 'x1', 'turn1'])
      expect(chat(untimed({ ms: 5000 }))).toEqual(['u1', 'work[x0]', 'x1', 'turn1'])
      expect(chat(untimed({ state: 'stopped' }))).toEqual(['u1', 'work[x0]', 'x1', 'turn1'])
    })

    it('shows only the line of its work where it wrote nothing', () => {
      expect(
        chatRowsOf([user('u1'), tool('t1'), text('x1', ' '), ended('stopped')]).rows.map(name),
      ).toEqual(['u1', 'work[steps:1]', 'x1', 'turn1'])
    })
  })

  it('keeps the last words of a finished turn in sight when it tidied up after them', () => {
    const list = [user('u1'), tool('t1'), text('x1', 'All done.'), tool('t2'), turn('turn1')]
    const before = chatRowsOf(list)
    expect(before.rows.map(name)).toEqual(['u1', 'work[steps:1,steps:1]', 'x1', 'turn1'])
    expect(chatRowsOf([...list, user('u2')]).rows[1]).toBe(before.rows[1])
  })

  it('gives a turn with nothing to open an empty work row (its line over the answer)', () => {
    const thought = { id: 'th1', kind: 'thinking', text: 'hm' } as unknown as ChatItem
    expect(
      chatRowsOf([user('u1'), thought, text('x1', 'a'), turn('turn1')]).rows.map(name),
    ).toEqual(['u1', 'work[]', 'x1', 'turn1'])
  })
})
