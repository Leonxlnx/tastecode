import type { ChatCheck, ChatFile, ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { asOneTurn, changesOf, newestChangesOf, partsBefore, turnName } from './one-turn'
import { chatRowsOf, foldEarlier, sightOf, turnKey } from './rows'
import { CONTINUE } from './resume'
import { chatMarkdown } from './copy-markdown'
import { marksOf } from './navigator'

const user = (id: string, text = id): ChatItem => ({ id, kind: 'user', at: 1, parts: [{ text }] })
const says = (id: string): ChatItem => ({ id, kind: 'text', text: id })
const ran = (id: string): ChatItem => ({
  id,
  kind: 'tool',
  tool: 'run',
  name: 'shell',
  title: 'Run',
  detail: id,
  state: 'done',
})
const end = (id: string, ms: number, more: object = {}): ChatItem => ({
  id: `turn:${id}`,
  kind: 'turn',
  state: 'done',
  ms,
  files: [],
  ...more,
})
const cut = (id: string, ms: number, more: object = {}) =>
  end(id, ms, { state: 'stopped', cut: true, ...more })
const went = (id: string): ChatItem => ({
  id: `went-on-${id}`,
  kind: 'notice',
  text: 'Went on after the app restarted',
})
const file = (path: string, added: number, removed = 0): ChatFile => ({ path, added, removed })

const M = 60_000

describe('a turn that went on after a restart', () => {
  it('is one turn: one time at work, its files together, and no word of the cut', () => {
    const list = [
      user('ask'),
      says('first'),
      ran('one'),
      cut('t1', 7 * M, { files: [file('a.ts', 3, 1), file('b.ts', 1)], tokens: 20 }),
      went('x'),
      says('second'),
      ran('two'),
      says('done'),
      end('t2', 2 * M, { files: [file('a.ts', 2)], tokens: 5, point: 'p' }),
    ]
    const { items, worked } = asOneTurn(list)
    expect(items.map((item) => item.id)).toEqual([
      'ask',
      'first',
      'one',
      'second',
      'two',
      'done',
      'turn:t2',
    ])
    const last = items.at(-1) as Extract<ChatItem, { kind: 'turn' }>
    expect(last).toMatchObject({
      state: 'done',
      ms: 9 * M,
      files: [file('a.ts', 5, 1), file('b.ts', 1)],
      tokens: 25,
      point: 'p',
    })
    expect(last).not.toHaveProperty('cut')
    expect(partsBefore(last)).toEqual(['turn:t1'])
    expect(worked).toBe(0)
    // And one row of work over its last words, that has all of it.
    const { rows, turns } = chatRowsOf(list)
    expect(turns).toBe(1)
    expect(rows.map((row) => row.kind)).toEqual(['item', 'work', 'item', 'item'])
    expect(rows[1]).toMatchObject({ kind: 'work', steps: 2 })
  })

  it('goes on with the time it had worked, however often it was cut', () => {
    const list = [
      user('ask'),
      ran('one'),
      cut('t1', 3 * M),
      went('x'),
      ran('two'),
      cut('t2', 2 * M),
      went('y'),
      ran('three'),
    ]
    const going = asOneTurn(list)
    expect(going.worked).toBe(5 * M)
    expect(going.items.map((item) => item.id)).toEqual(['ask', 'one', 'two', 'three'])
    const ended = asOneTurn([...list, end('t3', M)]).items.at(-1)!
    expect(ended).toMatchObject({ kind: 'turn', ms: 6 * M })
    expect(partsBefore(ended as Extract<ChatItem, { kind: 'turn' }>)).toEqual([
      'turn:t1',
      'turn:t2',
    ])
  })

  it('keeps the cut end, for its card, where it did not go on', () => {
    const list = [user('ask'), ran('one'), cut('t1', 3 * M), went('x'), ran('two'), cut('t2', M)]
    expect(asOneTurn(list).items.at(-1)).toMatchObject({ kind: 'turn', cut: true, ms: 4 * M })
  })

  it('keeps it too where the app was to go on and nothing came of it', () => {
    const list = [user('ask'), ran('one'), cut('t1', 3 * M), went('x')]
    expect(asOneTurn(list).items).toEqual(list.slice(0, 3))
    expect(asOneTurn(list).worked).toBe(0)
    // While it is at work it only has not done anything yet.
    expect(asOneTurn(list, true)).toMatchObject({ worked: 3 * M })
    expect(asOneTurn(list, true).items).toEqual(list.slice(0, 2))
    expect(chatRowsOf(list).rows.at(-1)).toMatchObject({ item: { kind: 'turn', cut: true } })
    expect(chatRowsOf(list, true).rows.map((row) => row.kind)).toEqual(['item', 'steps'])
  })

  it('is one under way again before anything says that it goes on', () => {
    const list = [user('ask'), ran('one'), cut('t1', 3 * M)]
    expect(asOneTurn(list, true)).toMatchObject({ worked: 3 * M })
    expect(asOneTurn(list, true).items.map((item) => item.id)).toEqual(['ask', 'one'])
    // Something else that was said is a turn of its own.
    const said = [...list, user('new')]
    expect(asOneTurn(said, true).items).toBe(said)
    const over = [user('ask'), says('ok'), end('t1', M)]
    expect(asOneTurn(over, true)).toEqual({ items: over, worked: 0 })
  })

  it('knows the part that made its changes, and that none did when several have', () => {
    const files = [file('a.ts', 1)]
    const part = (list: ChatItem[]) =>
      changesOf(asOneTurn(list).items.at(-1) as Extract<ChatItem, { kind: 'turn' }>)?.id
    expect(part([user('ask'), cut('t1', M, { files }), went('x'), end('t2', M)])).toBe('turn:t1')
    expect(part([user('ask'), cut('t1', M), went('x'), end('t2', M, { files })])).toBe('turn:t2')
    expect(part([user('ask'), end('t1', M, { files })])).toBe('turn:t1')
    const both = [user('ask'), cut('t1', M, { files }), went('x'), end('t2', M, { files })]
    expect(part(both)).toBeUndefined()
    // Undone in that part, they are for the turn.
    const undone = [user('ask'), cut('t1', M, { files, undone: true }), went('x'), end('t2', M)]
    expect(asOneTurn(undone).items.at(-1)).toMatchObject({ undone: true })
  })

  it('is one as well with a message of yours that waited as it was cut', () => {
    // It stands where it was sent until the turn ends: before the line that says that it went on.
    const waits: ChatItem = { ...user('later'), queued: true } as ChatItem
    const list = [user('ask'), ran('one'), cut('t1', 3 * M), waits]
    expect(asOneTurn(list, true)).toMatchObject({ worked: 3 * M })
    expect(asOneTurn(list, true).items.map((item) => item.id)).toEqual(['ask', 'one', 'later'])
    // Nothing came of going on: it has its card back.
    expect(asOneTurn([...list, went('x')]).items).toContain(list[2])
    const going = [...list, went('x'), ran('two')]
    expect(asOneTurn(going, true).worked).toBe(3 * M)
    const ended = asOneTurn([...going, end('t2', M)]).items
    expect(ended.map((item) => item.id)).toEqual(['ask', 'one', 'later', 'two', 'turn:t2'])
    expect(ended.at(-1)).toMatchObject({ ms: 4 * M })
  })

  it('keeps what another agent found in the changes of its first part', () => {
    const check: ChatCheck = { id: 'c1', agent: 'codex', state: 'done', at: 1, report: 'Two.' }
    const list = [
      user('ask'),
      cut('t1', M, { files: [file('a.ts', 1)], checks: [check] }),
      went('x'),
      end('t2', M),
    ]
    expect(asOneTurn(list).items.at(-1)).toMatchObject({ checks: [check] })
  })

  it('is the same where Continue was pressed: that is no message', () => {
    const list = [
      user('ask'),
      ran('one'),
      cut('t1', 3 * M),
      user('press', CONTINUE),
      says('done'),
      end('t2', M),
    ]
    const { items } = asOneTurn(list)
    expect(items.map((item) => item.id)).toEqual(['ask', 'one', 'done', 'turn:t2'])
    expect(items.at(-1)).toMatchObject({ ms: 4 * M })
    // Said after a turn that ended by itself, or something else after a cut one, it is a message.
    const said = [user('ask'), says('ok'), end('t1', M), user('more', CONTINUE), says('done')]
    expect(asOneTurn(said).items).toBe(said)
    const other = [user('ask'), cut('t1', M), user('new', 'Something else'), says('done')]
    expect(asOneTurn(other).items).toBe(other)
  })

  it('is one too where the turn before it had ended', () => {
    // It lost only background work with the app, and goes on with that.
    const list = [user('ask'), says('answer'), end('t1', M), went('x'), says('more'), end('t2', M)]
    const { items } = asOneTurn(list)
    expect(items.map((item) => item.id)).toEqual(['ask', 'answer', 'more', 'turn:t2'])
    expect(items.at(-1)).toMatchObject({ ms: 2 * M })
    // Until it does anything, only the line is left out.
    expect(asOneTurn(list.slice(0, 4), true).items).toEqual(list.slice(0, 3))
  })

  it('knows the line of a chat read from the agent’s own saved session by its words', () => {
    const line: ChatItem = { id: 'i7', kind: 'notice', text: 'Went on after the app restarted' }
    const list = [user('ask'), ran('one'), cut('t1', M), line, says('done'), end('t2', M)]
    expect(asOneTurn(list).items).toHaveLength(4)
  })

  it('hands back the same list, and the same end, while nothing about them changed', () => {
    const plain = [user('ask'), says('done'), end('t1', M)]
    expect(asOneTurn(plain).items).toBe(plain)
    const list = [user('ask'), ran('one'), cut('t1', M), went('x'), says('done'), end('t2', M)]
    expect(asOneTurn(list).items.at(-1)).toBe(asOneTurn([...list]).items.at(-1))
  })

  it('is copied as one turn, and has one mark at the side', () => {
    const list = [
      user('ask', 'Fix the login'),
      ran('pnpm test'),
      cut('t1', 3 * M),
      went('x'),
      says('It works.'),
      end('t2', M),
    ]
    const copied = chatMarkdown({ title: 'Login', agent: 'Codex', cwd: '' }, list)
    expect(copied).not.toMatch(/restarted|Stopped/)
    expect(copied).toContain('**Steps** (1, 4 min)')
    expect(marksOf(list, false)).toMatchObject([{ id: 'ask', answer: 'done' }])
  })
})

describe('a turn that the agent went on with by itself', () => {
  const wake = (id: string): ChatItem => ({
    id: `subagents-done-${id}`,
    kind: 'notice',
    text: 'A subagent finished',
  })
  const asked = (id: string): ChatItem => ({ ...ran(id), id: `ask:${id}` }) as ChatItem
  const long = (id: string): ChatItem => ({
    id,
    kind: 'text',
    text: 'All of it works. '.repeat(40),
  })
  const text = (id: string, words: string): ChatItem => ({ id, kind: 'text', text: words })
  const ids = (list: readonly ChatItem[]) => list.map((item) => item.id)
  /** What stands in the chat: each row by what it is, an item by its id. */
  const seen = (list: ChatItem[], working = false) =>
    chatRowsOf(list, working).rows.map((row) =>
      row.kind === 'item' ? row.item.id : row.kind === 'work' ? 'work' : row.kind,
    )

  it('is one turn: its last answer under one line for all of the work', () => {
    const list = [
      user('ask'),
      ran('one'),
      says('Started.'),
      end('t1', 3 * M, { tokens: 5 }),
      ran('two'),
      says('The first is done.'),
      end('t2', M),
      ran('three'),
      says('Both are done, and all tests pass.'),
      end('t3', 2 * M, { point: 'p' }),
      user('next'),
      says('ok'),
      end('t4', M),
    ]
    const { items } = asOneTurn(list)
    expect(items.filter((item) => item.kind === 'turn').map((item) => item.id)).toEqual([
      'turn:t3',
      'turn:t4',
    ])
    const whole = items.find((item) => item.id === 'turn:t3') as Extract<ChatItem, { kind: 'turn' }>
    expect(whole).toMatchObject({ ms: 6 * M, tokens: 5, point: 'p' })
    expect(partsBefore(whole)).toEqual(['turn:t1', 'turn:t2'])
    expect(seen(list)).toEqual([
      'ask',
      'work',
      'Both are done, and all tests pass.',
      'turn:t3',
      'next',
      'work',
      'ok',
      'turn:t4',
    ])
    const { rows, said } = chatRowsOf(list)
    expect(rows[1]).toMatchObject({ kind: 'work', steps: 3 })
    // Copy takes the last answer, as it did when each part had a line of its own.
    expect(said.get('turn:t3')).toBe('Both are done, and all tests pass.')
    expect(marksOf(list, false).map((mark) => mark.answer)).toEqual(['done', 'done'])
  })

  it('starts as the agent does something, not as the chat is at work again', () => {
    const over = [user('ask'), ran('one'), says('Started.'), end('t1', 3 * M)]
    expect(asOneTurn(over, true).items).toBe(over)
    const told = [...over, wake('x')]
    expect(asOneTurn(told, true).items).toBe(told)
    // What a helper that went on asks for is not the agent's work; a message that waits neither.
    const asks = [...over, asked('a'), { ...user('later'), queued: true } as ChatItem]
    expect(asOneTurn(asks, true).items).toBe(asks)
    const going = asOneTurn([...told, ran('two')], true)
    expect(ids(going.items)).toEqual(['ask', 'one', 'Started.', 'subagents-done-x', 'two'])
    expect(going.worked).toBe(3 * M)
  })

  it('is a new turn after anything the person said, and after one that did not end well', () => {
    const more = [says('more'), end('t2', M)]
    const said = [user('ask'), says('ok'), end('t1', M), user('new'), ...more]
    expect(asOneTurn(said).items).toBe(said)
    for (const how of [{ state: 'stopped' }, { state: 'failed' }, { limit: true }]) {
      const list = [user('ask'), says('ok'), end('t1', M, how), ...more]
      expect(asOneTurn(list).items).toBe(list)
    }
    // A compaction that was asked for is a line of its own, not the work's beginning.
    const compacted = [user('c', '/compact'), says('Compacted'), end('t1', M), ...more]
    expect(asOneTurn(compacted).items).toBe(compacted)
    // What the agent does by itself after it is a turn that goes on like any other.
    const after = asOneTurn([...compacted, says('and more'), end('t3', M)]).items
    expect(ids(after)).toEqual(['c', 'Compacted', 'turn:t1', 'more', 'and more', 'turn:t3'])
  })

  it('keeps the answer before the last in sight where the last only adds a remark', () => {
    const list = [
      user('ask'),
      ran('one'),
      long('report'),
      end('t1', M),
      ran('two'),
      text('remark', 'The page server has ended.'),
      end('t2', M),
    ]
    expect(seen(list)).toEqual(['ask', 'work', 'report', 'remark', 'turn:t2'])
    // Two remarks later it is still that one, and the newest.
    const later = [...list, ran('three'), text('again', 'Nothing runs any more.'), end('t3', M)]
    expect(seen(later)).toEqual(['ask', 'work', 'report', 'again', 'turn:t3'])
    // An answer that says as much takes its place.
    const anew = [...list, ran('three'), long('new'), end('t3', M)]
    expect(seen(anew)).toEqual(['ask', 'work', 'new', 'turn:t3'])
    // So does none where the agent said nothing more.
    const silent = [...list.slice(0, 4), ran('two'), end('t2', M)]
    expect(seen(silent)).toEqual(['ask', 'work', 'report', 'turn:t2'])
  })

  it('takes a short answer for one, too, where the last is only a remark', () => {
    const answer = text('answer', `The tests fail because of ${'the old date format, '.repeat(6)}`)
    const list = [
      user('ask'),
      answer,
      end('t1', M),
      text('note', 'The server ended.'),
      end('t2', M),
    ]
    expect(seen(list)).toEqual(['ask', 'work', 'answer', 'note', 'turn:t2'])
  })

  it('copies every answer that is in sight, each once', () => {
    const report = 'All of it works. '.repeat(40).trim()
    const list = [user('ask'), ran('one'), long('report'), end('t1', M)]
    const noted = [...list, ran('two'), says('The server has ended.'), end('t2', M)]
    expect(chatRowsOf(noted).said.get('turn:t2')).toBe(`${report}\n\nThe server has ended.`)
    // Nothing said since: the answer before is the turn's.
    const silent = [...noted, ran('three'), end('t3', M)]
    expect(chatRowsOf(silent).said.get('turn:t3')).toBe(`${report}\n\nThe server has ended.`)
    expect(chatRowsOf([...list, ran('two'), end('t2', M)]).said.get('turn:t2')).toBe(report)
    // One that a limit ended has its card first, and folds once the next begins.
    const limited = [...list, ran('two'), says('Now the'), end('t2', M, { limit: {} })]
    const next = [...limited, user('next'), ran('three')]
    expect(chatRowsOf(next).said.get('turn:t2')).toBe(`${report}\n\nNow the`)
  })

  it('keeps the answer where the work after it was broken off', () => {
    const list = [user('ask'), ran('one'), says('It is done.'), end('t1', M), ran('two')]
    for (const how of [{ state: 'stopped' }, { state: 'failed' }]) {
      const broken = [...list, says('Now I look at the other files and'), end('t2', M, how)]
      expect(seen(broken)).toEqual([
        'ask',
        'work',
        'It is done.',
        'Now I look at the other files and',
        'turn:t2',
      ])
    }
  })

  it('keeps the name it has as the rows before it come in', () => {
    const named = (list: ChatItem[]) => {
      const { rows, starts } = chatRowsOf(list)
      return starts.map((start) => turnKey(rows, start))
    }
    const part = [ran('two'), says('second'), end('t2', M)]
    expect(named(part)).toEqual(['two'])
    const more = [says('first'), end('t1', M), ...part]
    expect(named(more)).toEqual(['two'])
    expect(named([user('ask'), ran('one'), ...more, user('next')])).toEqual(['two', 'next'])
  })

  it('has one line for its work all along, which stays as the reader left it', () => {
    const line = (list: ChatItem[], working = false) => {
      const { rows, starts } = chatRowsOf(list, working)
      const start = starts.at(-1)!
      const folded = working ? foldEarlier(rows, start, sightOf(rows, start)) : rows
      return folded.findLast((row) => row.kind === 'work' || row.kind === 'earlier')
    }
    const first = [user('ask'), ran('one'), says('a'), ran('two'), says('b'), end('t1', M)]
    const on = [...first, ran('three'), says('c'), ran('four')]
    expect(line(first)).toMatchObject({ kind: 'work', id: 'work:turn:t1' })
    expect(line(on, true)).toMatchObject({ kind: 'earlier', id: 'work:turn:t1' })
    const ended = [...on, says('d'), end('t2', M)]
    expect(line(ended)).toMatchObject({ kind: 'work', id: 'work:turn:t1' })
    // Opened from its last part on, it keeps that name as the earlier ones come in.
    const [late, last] = [end('t8', M), end('t9', M)]
    const page = [ran('x'), says('y'), late, ran('z'), says('w'), last]
    expect(line(page)?.id).toBe('work:turn:t8')
    expect(line([user('q'), says('v'), end('t7', M), ...page])?.id).toBe('work:turn:t8')
    expect(turnName(asOneTurn(page).items.at(-1) as Extract<ChatItem, { kind: 'turn' }>)).toBe(
      'turn:t8',
    )
  })

  it('shows and undoes only what was not undone before it went on', () => {
    const edit = (id: string, path: string) =>
      ({ ...ran(id), tool: 'edit', file: file(path, 1), hunks: [{ id }] }) as unknown as ChatItem
    const first = [user('ask'), edit('one', 'a.ts'), says('ok')]
    const files = [file('a.ts', 1)]
    const both = (undone: object) => {
      const list = [
        ...first,
        end('t1', M, { files, ...undone }),
        edit('two', 'a.ts'),
        edit('three', 'b.ts'),
        says('done'),
        end('t2', M, { files: [...files, file('b.ts', 1)] }),
      ]
      const { rows, patches } = chatRowsOf(list)
      const last = rows.at(-1)
      if (last?.kind !== 'item' || last.item.kind !== 'turn') throw new Error('no end')
      return { end: last.item, hunks: patches.get('turn:t2')?.get('a.ts') }
    }
    const undone = both({ undone: true })
    expect(undone.end.files).toEqual([file('a.ts', 1), file('b.ts', 1)])
    expect(undone.end).not.toHaveProperty('undone')
    expect(changesOf(undone.end)?.id).toBe('turn:t2')
    expect(undone.hunks).toEqual([{ id: 'two' }])
    const kept = both({})
    expect(kept.end.files).toEqual([file('a.ts', 2), file('b.ts', 1)])
    expect(changesOf(kept.end)).toBeUndefined()
    expect(kept.hunks).toEqual([{ id: 'one' }, { id: 'two' }])
    // A check asked for again is of the newest part that changed files.
    expect(newestChangesOf(kept.end).id).toBe('turn:t2')
    const rested = [...first, end('t1', M, { files }), says('a remark'), end('t2', M)]
    const whole = asOneTurn(rested).items.at(-1) as Extract<ChatItem, { kind: 'turn' }>
    expect(newestChangesOf(whole).id).toBe('turn:t1')
  })

  it('keeps a question in sight until an answer asks again', () => {
    const question = text('question', 'Both work. Which one do you want, **A or B?**')
    const list = [user('ask'), question, end('t1', M), text('note', 'All tests pass now.')]
    expect(seen([...list, end('t2', M)])).toEqual(['ask', 'work', 'question', 'note', 'turn:t2'])
    const again = text('again', 'All tests pass. A or B?')
    expect(seen([...list, end('t2', M), again, end('t3', M)])).toEqual([
      'ask',
      'work',
      'again',
      'turn:t3',
    ])
    // Also with a longer report after it, and where more is said after the question.
    const report = [...list.slice(0, 3), long('report'), end('t2', M), ran('two'), says('x')]
    expect(seen([...report, end('t3', M)])).toEqual([
      'ask',
      'work',
      'question',
      'report',
      'x',
      'turn:t3',
    ])
    const asking = (words: string) =>
      seen([user('ask'), text('q', words), end('t1', M), says('Tests pass.'), end('t2', M)])
    expect(asking('Shall I go on? Until then I wait.')).toContain('q')
    expect(asking('Which one?\n\n1. This\n2. That')).toContain('q')
    expect(asking('Why did it fail? The date.\n\nIt is repaired.')).not.toContain('q')
    expect(asking('It is at http://127.0.0.1:80/?page=2 now.')).not.toContain('q')
  })

  it('leaves the answer it went on from in sight while it works', () => {
    const begun = [user('ask'), ran('one'), says('first'), ran('two'), long('report'), end('t1', M)]
    const fold = (list: ChatItem[]) => {
      const { rows, starts } = chatRowsOf(list, true)
      const start = starts.at(-1)!
      return foldEarlier(rows, start, sightOf(rows, start)).map((row) =>
        row.kind === 'item' ? row.item.id : row.kind,
      )
    }
    expect(fold([...begun, wake('x'), ran('three')])).toEqual([
      'ask',
      'earlier',
      'report',
      'subagents-done-x',
      'steps',
    ])
    // With words of its own, its steps after them are the newest stretch.
    expect(fold([...begun, wake('x'), ran('three'), says('looking'), ran('four')])).toEqual([
      'ask',
      'earlier',
      'report',
      'looking',
      'steps',
    ])
    expect(fold([...begun, wake('x'), says('looking'), ran('four')])).toEqual([
      'ask',
      'earlier',
      'report',
      'looking',
      'steps',
    ])
  })

  it('folds the line that says why it went on, and keeps a picture but no older figures', () => {
    const list = (shown: string) => [
      user('ask'),
      ran('one'),
      text('shown', shown),
      end('t1', M),
      wake('x'),
      ran('two'),
      says('It is done, and it works well now.'),
      end('t2', M),
    ]
    const last = ['It is done, and it works well now.', 'turn:t2']
    expect(seen(list('Here it is:\n![a](a.png)'))).toEqual(['ask', 'work', 'shown', ...last])
    // Also one from the work, before the answer that it went on from.
    const made = list('Here it is:\n![a](a.png)')
    made.splice(3, 0, ran('more'), says('So much for that.'))
    expect(seen(made)).toEqual(['ask', 'work', 'shown', ...last])
    const figures = '```visual\n{"type":"progress","items":[["Tests",3,9]]}\n```'
    expect(seen(list(figures))).toEqual(['ask', 'work', ...last])
  })

  it('hands back the same rows for the same items', () => {
    const list = [user('ask'), ran('one'), says('a'), end('t1', M), ran('two'), says('b')]
    const ended = [...list, end('t2', M)]
    expect(chatRowsOf(ended).rows[1]).toBe(chatRowsOf([...ended]).rows[1])
  })
})
