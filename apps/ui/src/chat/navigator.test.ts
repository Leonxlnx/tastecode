// @vitest-environment happy-dom
import type { ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { firstLine, keysWelcome, marksOf, navKey, stepFrom } from './navigator'

const user = (id: string, text: string, queued = false): ChatItem => ({
  id,
  kind: 'user',
  at: 1,
  parts: [{ text }],
  ...(queued ? { queued } : {}),
})
const turn = (id: string, state: 'done' | 'stopped' | 'failed'): ChatItem => ({
  id,
  kind: 'turn',
  state,
  ms: 1,
  files: [],
})

describe('marksOf', () => {
  it('lists your messages with how their answers went, without queued ones', () => {
    const items: ChatItem[] = [
      user('a', 'one'),
      { id: 'x', kind: 'text', text: 'hi' },
      turn('ta', 'done'),
      user('b', '\n  two\nmore'),
      turn('tb', 'failed'),
      user('c', 'three'),
      turn('tc', 'stopped'),
      user('d', 'four'),
      user('e', 'later', true),
    ]
    expect(marksOf(items, false).map((m) => [m.id, m.words, m.answer])).toEqual([
      ['a', 'one', 'done'],
      ['b', 'two', 'failed'],
      ['c', 'three', 'stopped'],
      ['d', 'four', null],
    ])
    expect(marksOf(items, true).at(-1)?.answer).toBe('working')
    expect(marksOf([], true)).toEqual([])
  })

  it('cuts a long first line', () => {
    expect(firstLine('x'.repeat(400))).toHaveLength(160)
    expect(firstLine('   ')).toBe('')
  })
})

describe('stepFrom', () => {
  const order = ['a', 'b', 'c', 'd']
  const turns: Record<string, number> = { a: 0, b: 1, c: 1, d: 3 }
  const at = (turn: number, offsets: Record<string, number>) => ({
    turn,
    offset: (id: string) => offsets[id] ?? null,
  })
  const turnOf = (id: string) => turns[id]!

  it('goes to the message above or below the view top', () => {
    // Turn 1 at the top: b just above it, c below it.
    expect(stepFrom(order, turnOf, at(1, { b: -30, c: 200 }), -1)).toBe(1)
    expect(stepFrom(order, turnOf, at(1, { b: -30, c: 200 }), 1)).toBe(2)
    // b exactly at the top: up is a, down is c.
    expect(stepFrom(order, turnOf, at(1, { b: 0, c: 200 }), -1)).toBe(0)
    expect(stepFrom(order, turnOf, at(1, { b: 1, c: 200 }), 1)).toBe(2)
  })

  it('says past the first and past the last', () => {
    expect(stepFrom(order, turnOf, at(0, { a: 0 }), -1)).toBe(-1)
    expect(stepFrom(order, turnOf, at(3, { d: 0 }), 1)).toBe(4)
    expect(stepFrom([], turnOf, at(-1, {}), 1)).toBe(0)
  })
})

describe('the keys', () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)
  it('reads Alt with the arrows and Control with G', () => {
    expect(navKey(key({ key: 'ArrowUp', altKey: true }))).toBe(-1)
    expect(navKey(key({ key: 'ArrowDown', altKey: true }))).toBe(1)
    expect(navKey(key({ key: 'ArrowDown', altKey: true, shiftKey: true }))).toBeNull()
    expect(navKey(key({ key: 'ArrowDown' }))).toBeNull()
    expect(navKey(key({ key: 'g', code: 'KeyG', ctrlKey: true }))).toBe('index')
    expect(navKey(key({ key: 'g', code: 'KeyG', ctrlKey: true, shiftKey: true }))).toBeNull()
    expect(navKey(key({ key: 'g', code: 'KeyG', metaKey: true }))).toBeNull()
  })

  it('acts in the chat, in the chat box, and not in another box', () => {
    const main = document.createElement('div')
    main.className = 'nd-main'
    const box = document.createElement('textarea')
    box.className = 'yl-chat__field'
    const other = document.createElement('input')
    const side = document.createElement('button')
    main.append(box, other)
    document.body.append(main, side)
    expect(keysWelcome(document.body, true)).toBe(true)
    expect(keysWelcome(box, true, false)).toBe(true)
    expect(keysWelcome(other, true, false)).toBe(false)
    expect(keysWelcome(side, true, false)).toBe(false)
    // On a Mac ⌥↑/⌥↓ move the caret in a box with words in it.
    expect(keysWelcome(box, true, true)).toBe(true)
    box.value = 'words'
    expect(keysWelcome(box, true, true)).toBe(false)
    expect(keysWelcome(box, false, true)).toBe(true)
    main.remove()
    side.remove()
  })

  it('opens the index from a sidebar row, but steps only in the chat', () => {
    const aside = document.createElement('aside')
    const row = document.createElement('button')
    const rename = document.createElement('input')
    aside.append(row, rename)
    document.body.append(aside)
    // The row a click opened the chat from keeps the focus: Ctrl G still opens the index.
    expect(keysWelcome(row, false, false)).toBe(true)
    // Alt ↑/↓ there move the row (ChatList), not the view.
    expect(keysWelcome(row, true, false)).toBe(false)
    // A box you type in outside the chat keeps its keys.
    expect(keysWelcome(rename, false, false)).toBe(false)
    aside.remove()
  })
})
