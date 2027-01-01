import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@yolren/contracts'
import {
  chatRowsKeeper,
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
/** What begins after it with no message of yours is a turn of its own (one-turn.ts). */
const stopped = (id: string) => ({ ...turn(id), state: 'stopped' }) as ChatItem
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
      stopped('turn2'),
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

  it('stays under it whatever the agent says and does next', () => {
    const thought = { id: 'th1', kind: 'thinking' } as unknown as ChatItem
    expect(place([user('u1'), text('x0', 'On it')])).toBe('u1')
    expect(place([user('u1'), thought, text('x0', 'On it'), tool('t1')])).toBe('u1')
    expect(place([user('u1'), text('x0', 'On it'), notice, tool('t1'), text('x1', 'b')])).toBe('u1')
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
    const before = [user('u0'), text('x0', 'a'), stopped('turn0')]
    expect(place([...before, tool('t1')])).toBe(TURN_TOP)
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
      'work[x0,steps:1,x1,steps:1,steps:1,x3,x5,steps:1]',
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
      stopped('turn1'),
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

  it('folds a compaction with the work once the agent has gone on after it', () => {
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
      'work[steps:1,c1,steps:1,r1,x0,steps:1,a1,c2,steps:1]',
      'r2',
      'x1',
      'turn1',
    ])
    // The same while the turn goes on.
    const going = [...work, text('x1', 'next'), tool('t5')]
    const { rows, starts } = chatRowsOf(going)
    const folded = foldEarlier(rows, starts.at(-1)!, sightOf(rows, starts.at(-1)!))
    expect(folded.map(name)).toEqual([
      'u1',
      'earlier[steps:1,c1,steps:1,r1,x0,steps:1,a1,c2,steps:1]',
      'r2',
      'x1',
      'steps:1',
    ])
  })

  it('has a compaction in sight while nothing came after it, and one that failed for good', () => {
    const line = (id: string, of: string) =>
      ({ id, kind: 'notice', text: 'x', of }) as unknown as ChatItem
    const sight = (list: ChatItem[]) => {
      const { rows, starts } = chatRowsOf(list)
      const start = starts.at(-1)!
      return foldEarlier(rows, start, sightOf(rows, start)).map(name)
    }
    const work = [user('u1'), text('x0', 'I look first'), tool('t1')]
    expect(sight([...work, line('c1', 'compaction')])).toEqual(['u1', 'x0', 'steps:1', 'c1'])
    // What the agent thinks without a word is nothing to see yet.
    const silent = { id: 'th1', kind: 'thinking', live: true } as unknown as ChatItem
    expect(sight([...work, line('c1', 'compaction'), silent])).toEqual([
      'u1',
      'x0',
      'steps:1',
      'c1',
      'steps:1',
    ])
    // Its next step is a new stretch, with a text before it or without one.
    expect(sight([...work, line('c1', 'compaction'), tool('t2')])).toEqual([
      'u1',
      'earlier[x0,steps:1,c1]',
      'steps:1',
    ])
    expect(sight([user('u1'), line('c1', 'compaction'), tool('t2')])).toEqual([
      'u1',
      'earlier[c1]',
      'steps:1',
    ])
    expect(sight([...work, line('f1', 'failed'), text('x1', 'Now the rest'), tool('t2')])).toEqual([
      'u1',
      'earlier[x0,steps:1]',
      'f1',
      'x1',
      'steps:1',
    ])
    // The turn ended with it.
    expect(chatRowsOf([...work, line('c1', 'compaction'), turn('turn1')]).rows.map(name)).toEqual([
      'u1',
      'work[steps:1]',
      'x0',
      'c1',
      'turn1',
    ])
    expect(
      chatRowsOf([...work, line('f1', 'failed'), text('x1', 'done'), turn('turn1')]).rows.map(name),
    ).toEqual(['u1', 'work[x0,steps:1]', 'f1', 'x1', 'turn1'])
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

  it('folds a turn that ended early the same way, over the last words it wrote', () => {
    const list = [user('u1'), text('x0', 'On it'), tool('t1'), text('x1', 'a'), tool('t2')]
    const folded = ['u1', 'work[x0,steps:1,steps:1]', 'x1', 'turn1']
    expect(early(list, { state: 'stopped' })).toEqual(folded)
    expect(early(list, { state: 'failed' })).toEqual(folded)
    // With no word of the agent's there is the line alone.
    expect(early([user('u1'), tool('t1')], { state: 'stopped' })).toEqual([
      'u1',
      'work[steps:1]',
      'turn1',
    ])
  })

  it('leaves a turn with a card of its own (the app closed, a limit) as it was, until more is said', () => {
    const list = [user('u1'), tool('t1'), text('x1', 'a')]
    const as = ['u1', 'steps:1', 'x1', 'turn1']
    for (const how of [
      { state: 'stopped', cut: true },
      { state: 'failed', limit: true },
    ]) {
      expect(early(list, how)).toEqual(as)
      const { rows, starts } = chatRowsOf([...list, ended(how), user('u2')])
      expect(rows.map(name)).toEqual(['u1', 'work[steps:1]', 'x1', 'turn1', 'u2'])
      expect(starts).toEqual([0, 4])
    }
  })

  it('keeps the last picture it showed over an answer that has none', () => {
    const shot = (id: string) => text(id, 'So it looks now: ![start](shots/start.png)')
    const chart = text('v1', '```visual\n{}\n```')
    const list = (...last: ChatItem[]) =>
      chatRowsOf([user('u1'), shot('s1'), tool('t1'), chart, tool('t2'), ...last, turn('turn1')])
        .rows.map(name)
        .slice(1)
    expect(list(text('x1', 'Done'))).toEqual(['work[s1,steps:1,steps:1]', 'v1', 'x1', 'turn1'])
    // An answer with a picture of its own stands alone.
    expect(list(shot('x1'))).toEqual(['work[s1,steps:1,v1,steps:1]', 'x1', 'turn1'])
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
      const line = ['u1', 'work[x0,steps:1,x1]', 'x2', 'turn1']
      expect(chat(untimed({ ms: 5000 }))).toEqual(line)
      expect(chat(untimed({ state: 'stopped' }))).toEqual(line)
      expect(chat(untimed({}), tool('t1'))).toEqual([
        'u1',
        'work[x0,steps:1,x1,steps:2]',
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

  it('is one line over the newest stretch, which stays', () => {
    // Nothing is folded before something else follows.
    expect(view(long.slice(0, 3)).map(name)).toEqual(['u1', 'x0', 'steps:1'])
    // Steps before any words are one line of their own already.
    expect(view([user('u1'), tool('t0'), text('x1', 'The rows')]).map(name)).toEqual([
      'u1',
      'steps:1',
      'x1',
    ])
    expect(view(long).map(name)).toEqual(['u1', 'earlier[x0,steps:1,x1,steps:2]', 'x2', 'steps:1'])
    const next = view([...long, text('x3', 'The footer')])
    expect(next.map(name)).toEqual(['u1', 'earlier[x0,steps:1,x1,steps:2,x2,steps:1]', 'x3'])
    expect(stepsIn(next)).toBe(4)
    // Where the working line stands does not change with it.
    expect(lineAfter(next, 0)).toBe('u1')
  })

  it('folds as well where something of the app’s stands over the turn, and no message', () => {
    const note = { id: 'n1', kind: 'notice', text: 'Sub-agents finished' } as unknown as ChatItem
    const on = [note, tool('t1'), text('x1', 'The rows'), tool('t2'), text('x2', 'The headers')]
    const before = [user('u1'), text('x0', 'On it'), stopped('e1')]
    const { rows, starts } = chatRowsOf([...before, ...on])
    const start = starts.at(-1)!
    const shown = foldEarlier(rows, start, sightOf(rows, start)).slice(start)
    expect(shown.map(name)).toEqual(['n1', 'earlier[steps:1,x1,steps:1]', 'x2'])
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
      'earlier[steps:1,x1,steps:1,steps:1,x3,steps:1]',
      'steps:1',
      'p1',
      'u2',
      'x2',
      'x4',
    ])
  })

  describe('in a turn the agent began by itself', () => {
    const before = [user('u1'), tool('t0'), stopped('turn0')]
    const woke = { id: 'n1', kind: 'notice', text: 'Sub-agents finished' } as ChatItem
    const parts = (count: number, from = 0) =>
      Array.from({ length: count }, (_, n) => [
        text(`x${from + n}`, `Part ${from + n}`),
        tool(`t${from + n + 1}`),
      ]).flat()

    it('folds as in any other, under the line that says why it began', () => {
      expect(view([...before, woke, ...parts(2)]).map(name)).not.toContain('earlier')
      const rows = view([...before, woke, tool('s1'), ...parts(300)])
      expect(rows.slice(3).map((row) => (row.kind === 'earlier' ? row.steps : name(row)))).toEqual([
        'n1',
        300,
        'x299',
        'steps:1',
      ])
      // One with nothing over it.
      expect(
        view([...before, ...parts(4)])
          .slice(3)
          .map(name),
      ).toEqual(['earlier[x0,steps:1,x1,steps:1,x2,steps:1]', 'x3', 'steps:1'])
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
        view([woke, ...parts(9 - from, from)]).find((row) => row.kind === 'earlier')!
      expect(lineOf(4).id).toBe(lineOf(0).id)
    })

    it('keeps the name of its line as pages come in before anything opens it', () => {
      const all = [woke, ...parts(20)]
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
    expect(after[1]).toBe(before[1])
    expect(after[1]!.kind).toBe('earlier')
  })

  it('leaves the next turn whole while the reader still has the sight of the last one', () => {
    const done = [...long, text('x3', 'The footer'), turn('e1')]
    for (const next of [[user('u2')], [user('u2'), text('x4', 'Yes')]]) {
      const { rows, starts } = chatRowsOf([...done, ...next])
      expect(foldEarlier(rows, starts.at(-1)!, 'x2')).toBe(rows)
    }
  })

  it('is part of the work once the turn has ended, however it did', () => {
    const list = [...long, text('x3', 'The footer'), tool('t5')]
    for (const state of ['done', 'stopped', 'failed']) {
      const end = { id: 'e1', kind: 'turn', state, files: [] } as unknown as ChatItem
      const folded = ['u1', 'work[x0,steps:1,x1,steps:2,x2,steps:1,steps:1]', 'x3', 'e1']
      expect(view([...list, end]).map(name)).toEqual(folded)
      const later = chatRowsOf([...list, end, user('u2'), text('x4', 'Yes')])
      expect(later.rows.map(name)).toEqual([...folded, 'u2', 'x4'])
      expect(later.starts).toEqual([0, 4])
    }
  })
})

describe('chatRowsKeeper', () => {
  const before = [user('u1'), tool('t1'), text('x1', 'All done.'), turn('turn1'), user('u2')]
  const step = tool('t2')

  it('changes only the row whose words arrive', () => {
    const now = chatRowsKeeper()
    const first = now([...before, step, text('x2', 'It')], true)
    const items = [...before, step, text('x2', 'It works')]
    const second = now(items, true)
    expect(second.rows).toEqual(chatRowsOf(items, true).rows)
    expect(second.rows.slice(0, -1).every((row, at) => row === first.rows[at])).toBe(true)
    expect(second.rows.at(-1)).toMatchObject({ item: { text: 'It works' } })
    // Handed back, not worked out again.
    expect(second.starts).toBe(first.starts)
  })

  it('works them out again for anything else', () => {
    const now = chatRowsKeeper()
    const same = (items: ChatItem[], working = true) =>
      expect(now(items, working)).toEqual(chatRowsOf(items, working))
    // The first words, a step that changed before them, another step, the end, no longer at work.
    same([...before, step, text('x2', '')])
    same([...before, step, text('x2', 'It')])
    same([...before, tool('t2', { state: 'failed' }), text('x2', 'It works')])
    same([...before, step, text('x2', 'It works'), tool('t3')])
    same([...before, step, text('x2', 'It works'), turn('turn2')])
    same([...before, step, text('x2', 'It works'), turn('turn2')], false)
    // Another answer in its place, and one that says that the chat was compacted.
    same([...before, step, text('x3', 'It works')])
    const asked = { id: 'c', kind: 'user', at: 1, parts: [{ text: '/compact' }] } as ChatItem
    same([...before, asked, text('x4', 'Comp')])
    same([...before, asked, text('x4', 'Compacted')])
  })
})
