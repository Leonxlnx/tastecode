import { describe, expect, it } from 'vitest'
import { changedWords, type Span } from './word-diff'

const said = (line: string, spans: readonly Span[]) =>
  spans.map(([from, to]) => line.slice(from, to))
const between = (old: string, now: string) => {
  const found = changedWords(old, now)
  return found && { old: said(old, found.old), now: said(now, found.now) }
}

describe('the words that changed in a line', () => {
  it('finds one word in a long line', () => {
    expect(
      between(
        '  const answer = await readFile(path, { encoding: "utf8", flag: "r" }) // kept',
        '  const answer = await readFile(path, { encoding: "latin1", flag: "r" }) // kept',
      ),
    ).toEqual({ old: ['utf8'], now: ['latin1'] })
  })

  it('finds words only added, or only taken away', () => {
    expect(between('send(message, done)', 'send(message, later, done)')).toEqual({
      old: [],
      now: ['later,'],
    })
    expect(between('return a + b + c', 'return a + b')).toEqual({ old: ['+ c'], now: [] })
  })

  it('marks two changed words apart from each other', () => {
    expect(
      between('margin: 4px 8px; padding: 2px 6px;', 'margin: 5px 8px; padding: 3px 6px;'),
    ).toEqual({ old: ['4px', '2px'], now: ['5px', '3px'] })
  })

  it('takes the space between two changed words into one mark', () => {
    expect(
      between('keep this line as it was before', 'keep this line as we had left before'),
    ).toEqual({ old: ['it was'], now: ['we had left'] })
  })

  it('marks one change once, with no crumbs of what stayed between its words', () => {
    expect(
      between(
        "expect(rows).toEqual(['a', 'b']) // once",
        "expect(rows).toHaveLength(2, 'c') // once",
      ),
    ).toEqual({ old: ["toEqual(['a', 'b'])"], now: ["toHaveLength(2, 'c')"] })
  })

  it('never ends inside a pair of brackets', () => {
    expect(
      between(
        'const kept = await store.open(path) as Store',
        'const kept = await cache.read(path) as Store',
      ),
    ).toEqual({ old: ['store.open'], now: ['cache.read'] })
    expect(
      between('run(first, second) // twice a day', 'run(all(first), second) // twice a day'),
    ).toEqual({ old: [], now: ['all(first)'] })
  })

  it('reads letters outside ASCII as part of their word', () => {
    expect(between('Zeige die Größe des Fensters an', 'Zeige die Höhe des Fensters an')).toEqual({
      old: ['Größe'],
      now: ['Höhe'],
    })
  })

  it('says nothing when only the spacing changed, or the whole line did', () => {
    expect(between('  return value', '      return value')).toBeNull()
    expect(between('return value', 'return value')).toBeNull()
    expect(between('import fs from "node:fs"', 'export const LIMIT = 40_000')).toBeNull()
    expect(between('', 'anything')).toBeNull()
  })

  it('leaves very long lines alone, and stays quick on lines that share nothing', () => {
    expect(changedWords(`${'a '.repeat(400)}b`, `${'a '.repeat(400)}c`)).toBeNull()
    const many = (word: string) => Array.from({ length: 160 }, (_, i) => `${word}${i}`).join(' ')
    const before = performance.now()
    for (let i = 0; i < 200; i++) changedWords(many('a').slice(0, 480), many('b').slice(0, 480))
    expect(performance.now() - before).toBeLessThan(3000)
  })
})
