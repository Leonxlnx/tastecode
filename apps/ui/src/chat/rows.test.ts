import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@yolren/contracts'
import {
  chatRowsOf,
  foldEarlier,
  lineAfter,
  TURN_TOP,
  turnKey,
  rowsOf,
  sightOf,
  stepsIn,
  type ChatRowOf,
} from './rows'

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

describe('lineAfter', () => {
  const place = (list: ChatItem[]) => {
    const { rows, starts } = chatRowsOf(list)
    return lineAfter(rows, starts.at(-1)!)
  }
  const notice = { id: 'n1', kind: 'notice', text: 'x' } as unknown as ChatItem

  it('is your message, also with a notice over it', () => {
    expect(place([user('u1')])).toBe('u1')
    expect(place([user('u1'), tool('t1')])).toBe('u1')
    expect(place([text('x0', 'a'), turn('turn0'), notice, user('u1'), tool('t1')])).toBe('u1')
  })

  it('is the reply to it once more than words follows the reply', () => {
    const thought = { id: 'th1', kind: 'thinking' } as unknown as ChatItem
    // Only words so far: they may be the whole answer, whose line stands over it.
    expect(place([user('u1'), text('x0', 'On it')])).toBe('u1')
    expect(place([user('u1'), thought, text('x0', 'On it'), text('x1', 'and')])).toBe('u1')
    expect(place([user('u1'), thought, text('x0', 'On it'), tool('t1')])).toBe('x0')
    expect(place([user('u1'), text('x0', 'On it'), notice, tool('t1'), text('x1', 'b')])).toBe('x0')
    // Work before the first words: they are no reply.
    expect(place([user('u1'), tool('t1'), text('x0', 'Found it'), tool('t2')])).toBe('u1')
  })

  it('is where the "Worked for" line stands when the turn ends', () => {
    const turns = [
      [user('u1'), text('x0', 'On it'), tool('t1'), text('x1', 'Done')],
      [user('u1'), user('u2'), tool('t1'), text('x1', 'Done')],
      [notice, user('u1'), text('x0', 'On it'), text('x1', 'and'), tool('t1')],
    ]
    for (const list of turns) {
      const { rows } = chatRowsOf([...list, turn('turn1')])
      const line = rows.findIndex((row) => row.kind === 'work')
      const over = rows[line - 1]!
      expect(over.kind === 'item' && over.item.id).toBe(place(list))
    }
  })

  it('is the top of a turn the agent began by itself, or the line that says why it began', () => {
    const before = [user('u0'), text('x0', 'a'), turn('turn0')]
    expect(place([...before, tool('t1')])).toBe(TURN_TOP)
    // Its first words answer nobody: they are not lifted over the line.
    expect(place([...before, text('x1', 'Going on'), tool('t1')])).toBe(TURN_TOP)
    expect(place([...before, notice])).toBe('n1')
    expect(place([...before, notice, text('x1', 'Going on'), tool('t1')])).toBe('n1')
    // A line that folds with the work it belongs to does not hold the running one.
    const allowed = { ...notice, id: 'n2', of: 'allowed' } as unknown as ChatItem
    expect(place([...before, notice, allowed, tool('t1')])).toBe('n1')
    // "Worked for" takes its place when the turn ends.
    const done = [...before, notice, tool('t1'), text('x1', 'Done'), turn('turn1')]
    expect(
      chatRowsOf(done)
        .rows.slice(-4)
        .map((row) => (row.kind === 'item' ? row.item.id : row.kind)),
    ).toEqual(['n1', 'work', 'x1', 'turn1'])
  })
})

const name = (row: ChatRowOf): string =>
  row.kind === 'steps'
    ? `steps:${row.items.length}`
    : row.kind === 'item'
      ? row.item.id
      : `${row.kind}[${row.rows.map(name).join(',')}]`

describe('chatRowsOf', () => {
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
      'x0',
      'work[steps:1,x1,steps:1]',
      'x2',
      'turn1',
      'u2',
      'steps:1',
      'x3',
    ])
    expect(starts).toEqual([0, 5])
    // A side chat keeps every row.
    expect(rowsOf([user('u1'), tool('t1'), text('x1', 'a'), turn('turn1')]).rows).toHaveLength(4)
  })

  it('keeps the reply to a message sent meanwhile right under it', () => {
    const list = [
      user('u1'),
      text('x0', 'I will look at it'),
      tool('t1'),
      text('x1', 'Found it'),
      user('u2'),
      tool('t2'),
      text('x2', 'Yes, on the Mac too'),
      tool('t3'),
      text('x3', 'Now the tests'),
      user('u3'),
      text('x4', 'Will do'),
      text('x5', 'One more look'),
      tool('t4'),
      text('x6', 'Done'),
      turn('turn1'),
    ]
    expect(chatRowsOf(list).rows.map(name)).toEqual([
      'u1',
      'x0',
      'work[steps:1,x1,steps:1,steps:1,x3,x5,steps:1]',
      'u2',
      'x2',
      'u3',
      'x4',
      'x6',
      'turn1',
    ])
    // The answer itself is the reply to one nothing was said to before.
    expect(
      chatRowsOf([
        user('u1'),
        tool('t1'),
        user('u2'),
        tool('t2'),
        text('x1', 'a'),
        turn('turn1'),
      ]).rows.map(name),
    ).toEqual(['u1', 'work[steps:1,steps:1]', 'u2', 'x1', 'turn1'])
  })

  it('folds the first words of a turn that began with no message of yours', () => {
    const { rows, starts } = chatRowsOf([
      user('u1'),
      turn('turn1'),
      text('x0', 'Going on'),
      tool('t1'),
      text('x1', 'Done'),
      turn('turn2'),
    ])
    expect(rows.slice(starts[1]).map(name)).toEqual(['work[x0,steps:1]', 'x1', 'turn2'])
  })

  it('puts the work under your message when a notice stands over it', () => {
    const notice = { id: 'n1', kind: 'notice', text: 'Switched to Codex' } as unknown as ChatItem
    const { rows, starts } = chatRowsOf([
      user('u1'),
      text('x1', 'a'),
      turn('turn1'),
      notice,
      user('u2'),
      tool('t1'),
      text('x2', 'b'),
      turn('turn2'),
    ])
    expect(rows.slice(starts[1]).map(name)).toEqual(['n1', 'u2', 'work[steps:1]', 'x2', 'turn2'])
  })

  it('puts the work under your message when helpers of the turn before asked for more', () => {
    const asked = (id: string) => tool(`ask:${id}`, { tool: 'run' })
    const before = [
      user('u1'),
      text('x1', 'They are on it'),
      turn('turn1'),
      asked('a1'),
      asked('a2'),
    ]
    const under = [...before, user('u2'), tool('t1')]
    const { rows, starts } = chatRowsOf([...under, text('x2', 'b'), turn('turn2')])
    expect(rows.slice(starts[1]).map(name)).toEqual([
      'steps:2',
      'u2',
      'work[steps:1]',
      'x2',
      'turn2',
    ])
    // Stopped with no words of its own: the line says what this turn did, not the helpers.
    const early = { ...turn('turn2'), state: 'stopped' } as ChatItem
    const stopped = chatRowsOf([...under, early])
    const line = stopped.rows[stopped.starts[1]! + 2]!
    expect(stopped.rows.slice(stopped.starts[1]).map((row) => row.kind)).toEqual([
      'steps',
      'item',
      'work',
      'steps',
      'item',
    ])
    expect(line.kind === 'work' && line.steps).toBe(1)
    // The same place while the turn goes on.
    const live = chatRowsOf(under)
    expect(lineAfter(live.rows, live.starts[1]!)).toBe('u2')
  })

  it('hands back the same work row while text streams under it', () => {
    const done = [user('u1'), tool('t1'), text('x1', 'answer'), turn('turn1'), user('u2')]
    const before = chatRowsOf([...done, text('x2', 'wri')])
    const after = chatRowsOf([...done, text('x2', 'writing')])
    expect(after.rows[1]).toBe(before.rows[1])
    expect(after.rows[1]!.kind).toBe('work')
  })

  it('hands back the same rows of a turn with replies while text streams under it', () => {
    const done = [
      user('u1'),
      text('x0', 'On it'),
      tool('t1'),
      user('u2'),
      text('x1', 'Sure'),
      tool('t2'),
      text('x2', 'Done'),
      turn('turn1'),
      user('u3'),
    ]
    const before = chatRowsOf([...done, text('x3', 'wri')]).rows
    const after = chatRowsOf([...done, text('x3', 'writing')]).rows
    expect(after).toHaveLength(before.length)
    for (const at of before.keys()) if (at < before.length - 1) expect(after[at]).toBe(before[at])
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
    expect(rows.map(name)).toEqual(['u1', 'x0', 'work[steps:2]', 'p1', 'x1', 'turn1', 'u2'])
    // The plan card once, never inside the work.
    expect(rows.filter((row) => row.kind === 'item' && row.item.id === 'p1')).toHaveLength(1)
    expect(starts).toEqual([0, 6])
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

  it('keeps the last of the compactions in sight, the others where they happened', () => {
    const line = (id: string, of: string) =>
      ({ id, kind: 'notice', text: 'x', of }) as unknown as ChatItem
    const work = [
      user('u1'),
      tool('t1'),
      line('c1', 'compaction'),
      tool('t2'),
      line('r1', 'retry'),
      text('x0', 'on it'),
      tool('t3'),
      line('a1', 'allowed'),
      line('c2', 'compaction'),
      tool('t4'),
      line('r2', 'retry'),
    ]
    expect(chatRowsOf([...work, text('x1', 'done'), turn('turn1')]).rows.map(name)).toEqual([
      'u1',
      'work[steps:1,c1,steps:1,r1,x0,steps:1,a1,steps:1]',
      'c2',
      'r2',
      'x1',
      'turn1',
    ])
    // The same while the turn goes on.
    const going = [...work, text('x1', 'next'), tool('t5'), text('x2', 'and'), tool('t6')]
    const { rows, starts } = chatRowsOf(going)
    const folded = foldEarlier(rows, starts.at(-1)!, sightOf(rows, starts.at(-1)!))
    expect(folded.map(name)).toEqual([
      'u1',
      'earlier[steps:1,c1,steps:1,r1,x0,steps:1,a1,steps:1]',
      'c2',
      'r2',
      'x1',
      'steps:1',
      'x2',
      'steps:1',
    ])
  })

  it('draws two lines with nothing drawn between them as one that says what both say', () => {
    const line = (id: string, of: string, text: string) =>
      ({ id, kind: 'notice', text, of }) as unknown as ChatItem
    const drawn = (...lines: ChatItem[]) =>
      chatRowsOf([user('u1'), ...lines, tool('t1')])
        .rows.slice(1, -1)
        .map((row) => row.kind === 'item' && row.item.kind === 'notice' && row.item.text)
    const why = 'The conversation could not be compacted'
    // As when what the agent thought between them is hidden.
    expect(
      drawn(
        line('c1', 'compaction', 'Compacted the conversation: 168k tokens are now 90k'),
        line('f1', 'failed', `${why}: Overloaded`),
        line('f2', 'failed', `${why}: Too long`),
        line('c2', 'compaction', 'Compacted the conversation: 90k tokens are now 21k'),
      ),
    ).toEqual(['Compacted the conversation 2 times in 4 tries: 168k tokens are now 21k'])
    // One that failed after another worked is no part of it.
    expect(
      drawn(
        line('c1', 'compaction', 'Compacted the conversation'),
        line('f1', 'failed', `${why}: Too long`),
      ),
    ).toEqual(['Compacted the conversation', `${why}: Too long`])
    // Two asks open at once, each allowed by another mode.
    const [auto, full] = ['Allowed by Auto-approve', 'Allowed by Full access']
    expect(
      drawn(line('a1', 'allowed', auto), line('a2', 'allowed', full), line('a3', 'allowed', full)),
    ).toEqual([auto, full])
  })

  it('hands such a line back as the same row while the lines it is made of are the same', () => {
    const line = (id: string) =>
      ({ id, kind: 'notice', text: 'Compacted the conversation', of: 'compaction' }) as ChatItem
    const done = [user('u1'), line('c1'), line('c2'), tool('t1')]
    const before = chatRowsOf([...done, text('x2', 'wri')])
    const after = chatRowsOf([...done, text('x2', 'writing')])
    expect(after.rows.map(name)).toEqual(['u1', 'c2', 'steps:1', 'x2'])
    expect(after.rows[1]).toBe(before.rows[1])
  })

  it('keeps a question in sight that the agent stopped waiting for', () => {
    const letGo = (id: string, how: object) =>
      ({ ...question(id, 'answered'), letGo: how }) as unknown as ChatItem
    expect(
      chatRowsOf([
        user('u1'),
        tool('t1'),
        letGo('q1', { by: 'wait', minutes: 5 }),
        tool('t2'),
        // Turned away because you said so: nothing to notice.
        letGo('q2', { by: 'off' }),
        text('x1', 'done'),
        turn('turn1'),
      ]).rows.map(name),
    ).toEqual(['u1', 'work[steps:1,steps:1,q2]', 'q1', 'x1', 'turn1'])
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

  const ended = (over: object) =>
    ({ id: 'turn1', kind: 'turn', files: [], ...over }) as unknown as ChatItem
  const early = (list: ChatItem[], over: object) =>
    chatRowsOf([...list, ended(over)]).rows.map(name)

  it('folds the work of a turn that was stopped once it had its say', () => {
    expect(early([user('u1'), tool('t1'), text('x1', 'a')], { state: 'stopped' })).toEqual([
      'u1',
      'work[steps:1]',
      'x1',
      'turn1',
    ])
  })

  it('has the line of a turn that ended early over its steps, which stay in sight', () => {
    const list = [user('u1'), text('x0', 'On it'), tool('t1'), text('x1', 'a'), tool('t2')]
    const open = ['u1', 'x0', 'work[]', 'steps:1', 'x1', 'steps:1', 'turn1']
    expect(early(list, { state: 'stopped' })).toEqual(open)
    expect(early(list, { state: 'failed' })).toEqual(open)
    expect(early([user('u1'), tool('t1'), text('x1', 'a')], { state: 'failed' })).toEqual([
      'u1',
      'work[]',
      'steps:1',
      'x1',
      'turn1',
    ])
  })

  it('leaves a turn with a card of its own (the app closed, a limit) as it was', () => {
    const list = [user('u1'), tool('t1'), text('x1', 'a')]
    const as = ['u1', 'steps:1', 'x1', 'turn1']
    expect(early(list, { state: 'stopped', cut: true })).toEqual(as)
    expect(early(list, { state: 'failed', limit: true })).toEqual(as)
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
      expect(before.rows.map(name)).toEqual(['u1', 'x1', 'work[steps:1,steps:1]', 'x2', 'turn1'])
    })

    it('keeps all it wrote and thought in sight where no line could say what is folded', () => {
      const thought = (id: string, more: object) =>
        ({ id, kind: 'thinking', ...more }) as unknown as ChatItem
      const untimed = (over: object) =>
        ({ ...turn('turn1'), ms: 0, elsewhere: true, ...over }) as ChatItem
      const chat = (end: ChatItem, ...more: ChatItem[]) =>
        chatRowsOf([
          user('u1'),
          text('x0', 'On it.'),
          thought('th1', { text: 'Hm' }),
          text('x1', 'First, the important warning.'),
          thought('th2', {}),
          ...more,
          text('x2', 'Done.'),
          end,
        ]).rows.map(name)
      expect(chat(untimed({}))).toEqual(['u1', 'work[]', 'x0', 'steps:1', 'x1', 'x2', 'turn1'])
      // Its steps, its time or that it was stopped is something to say.
      const line = ['u1', 'x0', 'work[steps:1,x1]', 'x2', 'turn1']
      expect(chat(untimed({ ms: 5000 }))).toEqual(line)
      expect(chat(untimed({ state: 'stopped' }))).toEqual(line)
      expect(chat(untimed({}), tool('t1'))).toEqual([
        'u1',
        'x0',
        'work[steps:1,x1,steps:2]',
        'x2',
        'turn1',
      ])
      // A thought from before its first words stays over them.
      const thoughtFirst = [
        user('u1'),
        thought('th1', { text: 'Hm' }),
        text('x1', 'On it.'),
        thought('th2', { text: 'So' }),
        text('x2', 'Done.'),
        untimed({}),
      ]
      const { rows } = chatRowsOf(thoughtFirst)
      const drawn = rows.flatMap((row) => (row.kind === 'work' ? row.rows : [row]))
      expect(
        drawn.map((row) => (row.kind === 'item' ? row.item.id : row.kind === 'steps' && row.id)),
      ).toEqual(['u1', 'th1', 'x1', 'th2', 'x2', 'turn1'])
      // Folded before, the same rows come back.
      expect(chatRowsOf([...thoughtFirst, user('u2')]).rows.slice(0, -1)).toEqual(rows)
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
    const thought = { id: 'th1', kind: 'thinking', ms: 900 } as unknown as ChatItem
    expect(
      chatRowsOf([user('u1'), thought, text('x1', 'a'), turn('turn1')]).rows.map(name),
    ).toEqual(['u1', 'work[]', 'x1', 'turn1'])
  })

  it('opens the work of a turn that only thought to what it thought, when that can be read', () => {
    const thought = { id: 'th1', kind: 'thinking', text: 'Yes or no?' } as unknown as ChatItem
    expect(
      chatRowsOf([user('u1'), thought, text('x1', 'a'), turn('turn1')]).rows.map(name),
    ).toEqual(['u1', 'work[steps:1]', 'x1', 'turn1'])
  })
})

describe('the earlier work of a turn that goes on', () => {
  const view = (list: ChatItem[]) => {
    const { rows, starts } = chatRowsOf(list)
    const start = starts.at(-1)!
    return foldEarlier(rows, start, sightOf(rows, start))
  }
  const long = [
    user('u1'),
    text('x0', 'I will bring it over'),
    tool('t1'),
    text('x1', 'The rows'),
    tool('t2'),
    tool('t3'),
    text('x2', 'The headers'),
    tool('t4'),
  ]

  it('is one line over the newest two stretches, which stay', () => {
    // Two stretches after its first steps: those are one line of their own already.
    expect(view(long).map(name)).toEqual(['u1', 'x0', 'steps:1', 'x1', 'steps:2', 'x2', 'steps:1'])
    const more = view([...long, text('x3', 'The footer')])
    expect(more.map(name)).toEqual([
      'u1',
      'x0',
      'earlier[steps:1,x1,steps:2]',
      'x2',
      'steps:1',
      'x3',
    ])
    const next = view([...long, text('x3', 'The footer'), tool('t5'), text('x4', 'The tests')])
    expect(next.map(name)).toEqual([
      'u1',
      'x0',
      'earlier[steps:1,x1,steps:2,x2,steps:1]',
      'x3',
      'steps:1',
      'x4',
    ])
    expect(stepsIn(next)).toBe(5)
    // Where the working line stands does not change with it.
    expect(lineAfter(next, 0)).toBe('x0')
  })

  it('folds as well where the turn went on by itself, with no message over it', () => {
    const note = { id: 'n1', kind: 'notice', text: 'Went on' } as unknown as ChatItem
    const on = [note, tool('t1'), text('x1', 'The rows'), tool('t2'), text('x2', 'The headers')]
    const before = [user('u1'), text('x0', 'On it'), turn('e1')]
    const { rows, starts } = chatRowsOf([...before, ...on, tool('t3'), text('x3', 'The footer')])
    const start = starts.at(-1)!
    const shown = foldEarlier(rows, start, sightOf(rows, start)).slice(start)
    expect(shown.map(name)).toEqual(['n1', 'earlier[steps:1,x1,steps:1]', 'x2', 'steps:1', 'x3'])
    // Its line stands on top, under what says that it went on.
    expect(lineAfter(rows, start)).toBe('n1')
  })

  it('leaves in sight what does not fold, and what still runs', () => {
    const runs = { ...tool('t2'), state: 'running' } as ChatItem
    const list = [
      user('u1'),
      tool('t1'),
      text('x1', 'The rows'),
      runs,
      { id: 'p1', kind: 'text', text: 'The plan', plan: 'native' } as ChatItem,
      tool('t3'),
      user('u2'),
      text('x2', 'Yes, on the Mac too'),
      tool('t4'),
      text('x3', 'The footer'),
      tool('t5'),
      text('x4', 'The tests'),
    ]
    expect(view(list).map(name)).toEqual([
      'u1',
      'earlier[steps:1,x1,steps:1,steps:1]',
      'steps:1',
      'p1',
      'u2',
      'x2',
      'x3',
      'steps:1',
      'x4',
    ])
  })

  describe('in a turn the agent began by itself', () => {
    const before = [user('u1'), tool('t0'), turn('turn0')]
    const went = { id: 'n1', kind: 'notice', text: 'Went on after the app restarted' } as ChatItem
    const parts = (count: number, from = 0) =>
      Array.from({ length: count }, (_, n) => [
        text(`x${from + n}`, `Part ${from + n}`),
        tool(`t${from + n + 1}`),
      ]).flat()

    it('folds as in any other, under the line that says why it began', () => {
      expect(view([...before, went, ...parts(2)]).map(name)).not.toContain('earlier')
      const rows = view([...before, went, tool('s1'), ...parts(300)])
      expect(rows.slice(3).map((row) => (row.kind === 'earlier' ? row.steps : name(row)))).toEqual([
        'n1',
        299,
        'x298',
        'steps:1',
        'x299',
        'steps:1',
      ])
      // One with nothing over it.
      expect(
        view([...before, ...parts(4)])
          .slice(3)
          .map(name),
      ).toEqual(['earlier[x0,steps:1,x1,steps:1]', 'x2', 'steps:1', 'x3', 'steps:1'])
    })

    it('stays folded once that turn was cut off as well', () => {
      const cut = { id: 'e1', kind: 'turn', state: 'stopped', cut: true, files: [] }
      const list = [...before, went, ...parts(3), cut as unknown as ChatItem]
      const { rows } = chatRowsOf([...list, { ...went, id: 'n2' } as ChatItem, tool('s1')])
      expect(rows.slice(3).map(name)).toEqual([
        'n1',
        'earlier[x0,steps:1]',
        'x1',
        'steps:1',
        'x2',
        'steps:1',
        'e1',
        'n2',
        'steps:1',
      ])
    })

    it('keeps its name as it folds, as it ends and as earlier rows of it come in', () => {
      const keyOf = (list: ChatItem[]) => {
        const { rows, starts } = chatRowsOf(list)
        const start = starts.at(-1)!
        return turnKey(foldEarlier(rows, start, sightOf(rows, start)), start)
      }
      const list = [...before, ...parts(1)]
      expect(keyOf(list)).toBe('x0')
      expect(keyOf([...before, ...parts(5)])).toBe('x0')
      expect(keyOf([...before, ...parts(5), text('x9', 'Done'), turn('e1')])).toBe('x0')
      expect(keyOf([...before, text('x9', 'Done'), turn('e1')])).toBe('x9')
      const lineOf = (from: number) =>
        view([went, ...parts(9 - from, from)]).find((row) => row.kind === 'earlier')!
      expect(lineOf(4).id).toBe(lineOf(0).id)
    })

    it('keeps the name of its line as pages come in before anything opens it', () => {
      const all = [went, ...parts(20)]
      const lineOf = (list: ChatItem[]) => view(list).find((row) => row.kind === 'earlier')!
      const { id } = lineOf(all.slice(-20))
      // A run of steps can begin on the page before.
      expect(lineOf(all.slice(-29)).id).toBe(id)
      expect(lineOf(all.slice(1)).id).toBe(id)
      expect(lineOf(all).id).toBe(id)
    })
  })

  it('is the same row while nothing in it changed', () => {
    const before = view([...long, text('x3', 'The')])
    const after = view([...long, text('x3', 'The footer')])
    expect(after[2]).toBe(before[2])
    expect(after[2]!.kind).toBe('earlier')
  })

  it('leaves the next turn whole while the reader still has the sight of the last one', () => {
    const done = [...long, text('x3', 'The footer'), turn('e1')]
    for (const next of [[user('u2')], [user('u2'), text('x4', 'Yes')]]) {
      const { rows, starts } = chatRowsOf([...done, ...next])
      expect(foldEarlier(rows, starts.at(-1)!, 'x2')).toBe(rows)
    }
  })

  it('stays folded in a turn that was cut off, and does not come back when a turn ends well', () => {
    const stopped = { id: 'e1', kind: 'turn', state: 'stopped', files: [] } as unknown as ChatItem
    const list = [...long, text('x3', 'The footer')]
    const cut = [...list, tool('t5')]
    const folded = [
      'u1',
      'x0',
      'work[]',
      'earlier[steps:1,x1,steps:2]',
      'x2',
      'steps:1',
      'x3',
      'steps:1',
      'e1',
    ]
    expect(view([...cut, stopped]).map(name)).toEqual(folded)
    const later = chatRowsOf([...cut, stopped, user('u2'), text('x4', 'Yes')])
    expect(later.rows.map(name)).toEqual([...folded, 'u2', 'x4'])
    expect(later.starts).toEqual([0, 9])

    const done = chatRowsOf([...list, turn('e1')]).rows[2]!
    expect(name(done)).toBe('work[steps:1,x1,steps:2,x2,steps:1]')
  })
})
