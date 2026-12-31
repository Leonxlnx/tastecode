import type { ChatCheck, ChatFile, ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { asOneTurn, changedBefore, partsBefore } from './one-turn'
import { chatRowsOf } from './rows'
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

  it('knows whether an earlier part changed files, which the last part alone cannot take back', () => {
    const files = [file('a.ts', 1)]
    const last = (list: ChatItem[]) =>
      changedBefore(asOneTurn(list).items.at(-1) as Extract<ChatItem, { kind: 'turn' }>)
    expect(last([user('ask'), cut('t1', M, { files }), went('x'), end('t2', M)])).toBe(true)
    expect(last([user('ask'), cut('t1', M), went('x'), end('t2', M, { files })])).toBe(false)
    expect(last([user('ask'), end('t1', M, { files })])).toBe(false)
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

  it('leaves out the line alone where the turn before it had ended', () => {
    // It lost only background work with the app, and goes on with that.
    const list = [user('ask'), says('answer'), end('t1', M), went('x'), says('more'), end('t2', M)]
    const { items } = asOneTurn(list)
    expect(items.map((item) => item.id)).toEqual(['ask', 'answer', 'turn:t1', 'more', 'turn:t2'])
    expect(items.at(-1)).toMatchObject({ ms: M })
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
