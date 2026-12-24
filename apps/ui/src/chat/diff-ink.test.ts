import { describe, expect, it } from 'vitest'
import { inkOf, languageOf, marksOf, partsOf, sidesOf, type DiffRow } from './diff-ink'

const rows = (...lines: string[]): DiffRow[] =>
  lines.map((line) =>
    line.startsWith('@@')
      ? { kind: 'hunk', text: line }
      : line.startsWith('+')
        ? { kind: 'add', text: line.slice(1) }
        : line.startsWith('-')
          ? { kind: 'del', text: line.slice(1) }
          : line.startsWith('\\')
            ? { kind: 'note', text: line.slice(2) }
            : { kind: 'ctx', text: line.slice(1) },
  )

describe('the language of a changed file', () => {
  it('is read from its name, wherever it is and however it is written', () => {
    expect(languageOf('src/chat/items.tsx')).toBe('tsx')
    expect(languageOf('C:\\work\\Main.PY')).toBe('py')
    expect(languageOf('deploy/Dockerfile')).toBe('dockerfile')
    expect(languageOf('CMakeLists.txt')).toBe('cmake')
    expect(languageOf('LICENSE')).toBe('')
    expect(languageOf('.gitignore')).toBe('')
  })
})

describe('what of a diff is read for its colours', () => {
  it('reads each hunk on its own, as it was and as it is', () => {
    const sides = sidesOf(
      rows('@@ -1,2 +1,2 @@', ' a', '-b', '+c', '@@ -9 +9,2 @@', ' d', '+e', '\\ No newline'),
    )
    expect(sides).toEqual([
      { text: 'a\nc', rows: [1, 3] },
      { text: 'a\nb', rows: [-1, 2] },
      { text: 'd\ne', rows: [5, 6] },
    ])
  })

  it('reads a hunk that only removes once, its lines around with it', () => {
    expect(sidesOf(rows('@@ -1,2 +1 @@', ' a', '-b'))).toEqual([{ text: 'a\nb', rows: [1, 2] }])
  })

  it('leaves what is past the limit plain', () => {
    const long = rows(...Array.from({ length: 5000 }, (_, i) => `+line ${i}`))
    expect(sidesOf(long)[0]!.rows).toHaveLength(2000)
    expect(sidesOf(rows(`+${'x'.repeat(130_000)}`))).toEqual([])
  })

  it('gives every row its own line of the colours', () => {
    const all = rows('@@ -1,2 +1,2 @@', ' a', '-b', '+c')
    const ink = inkOf('k', sidesOf(all), [
      [
        ['a', 'f-code-k'],
        ['\nc', ''],
      ],
      [
        ['a\n', ''],
        ['b', 'f-code-n'],
      ],
    ])
    expect(ink.rows[1]).toEqual([['a', 'f-code-k']])
    expect(ink.rows[2]).toEqual([['b', 'f-code-n']])
    expect(ink.rows[3]).toEqual([['c', '']])
  })
})

describe('the changed words of a diff', () => {
  it('pairs the removed lines of a block with the added ones after them', () => {
    const all = rows(
      '@@ -1,4 +1,4 @@',
      '-const a = one()',
      '-const b = two()',
      '+const a = uno()',
      '+const b = due()',
      ' kept',
      '-gone for good',
      ' kept too',
      '+new here',
    )
    const marks = marksOf(all)
    expect(marks[1]).toEqual([[10, 13]])
    expect(marks[3]).toEqual([[10, 13]])
    expect(marks[2]).toEqual([[10, 13]])
    expect(marks[4]).toEqual([[10, 13]])
    expect(marks[6]).toBeUndefined()
    expect(marks[8]).toBeUndefined()
  })

  it('cuts a line at its colours and its changed words, losing no character', () => {
    const line = 'const name = "old one"'
    const parts = partsOf(
      line,
      [
        ['const', 'f-code-k'],
        [' name = ', ''],
        ['"old one"', 'f-code-s'],
      ],
      [[14, 17]],
    )
    expect(parts).toEqual([
      {
        marked: false,
        pieces: [
          ['const', 'f-code-k'],
          [' name = ', ''],
          ['"', 'f-code-s'],
        ],
      },
      { marked: true, pieces: [['old', 'f-code-s']] },
      { marked: false, pieces: [[' one"', 'f-code-s']] },
    ])
  })

  it('draws a line plain when the colours at hand are for other words', () => {
    expect(partsOf('new', [['old', 'f-code-k']], undefined)).toEqual([
      { marked: false, pieces: [['new', '']] },
    ])
  })
})
