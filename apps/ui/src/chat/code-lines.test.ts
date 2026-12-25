import { describe, expect, it } from 'vitest'
import { mergePaint, recolourFrom, RECOLOUR_TAIL, splitLines, type Coloured } from './code-lines'
import type { Piece } from './highlight'

/** A painting of `text` from `from` on: every word a keyword, as a grammar might say. */
const paintOf = (text: string, from = 0, kind = 'k'): Piece[] =>
  text
    .slice(from)
    .split(/(\s+)/)
    .filter(Boolean)
    .map((part) => [part, /\s/.test(part) ? '' : kind] as const)

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')

describe('code lines', () => {
  it('splits pieces at their newlines', () => {
    expect(
      splitLines([
        ['a\nb', 'k'],
        ['c', ''],
        ['\n', ''],
      ]),
    ).toEqual([
      [['a', 'k']],
      [
        ['b', 'k'],
        ['c', ''],
      ],
      [],
    ])
  })

  it('colours the unfinished last line as far as it has come in', () => {
    const text = 'one\ntwo\nthr'
    const made = mergePaint(null, { lang: 'ts', text, pieces: paintOf(text) })!
    expect(made.lines).toHaveLength(3)
    expect(made.lines[2]).toEqual([['thr', 'k']])
    expect(made.text).toBe(text)
  })

  it('starts painting again a few lines before the end, never at the top', () => {
    const text = lines(50) + '\npart'
    const from = recolourFrom(text)
    expect(text.slice(0, from).split('\n')).toHaveLength(50 - RECOLOUR_TAIL + 1)
    expect(recolourFrom('a\nb')).toBe(0)
  })

  it('never changes a line shown in colour, except the last three', () => {
    let text = lines(40) + '\n'
    let shown: Coloured | null = mergePaint(null, { lang: 'ts', text, pieces: paintOf(text) })
    const first = shown!.lines
    // More lines; the grammar now reads everything differently (kind 'x').
    const from = recolourFrom(text)
    text += lines(10) + '\n'
    shown = mergePaint(shown, { lang: 'ts', text, pieces: paintOf(text, from, 'x'), from })
    // The fifty, and the empty one after the last newline.
    expect(shown!.lines).toHaveLength(51)
    for (let i = 0; i < 40 - RECOLOUR_TAIL; i++) expect(shown!.lines[i]).toBe(first[i])
    for (let i = 40 - RECOLOUR_TAIL; i < 50; i++) expect(shown!.lines[i]![0]![1]).toBe('x')
  })

  it('colours the last line once the block has closed', () => {
    const text = 'a\nb'
    const made = mergePaint(null, { lang: 'ts', text, pieces: paintOf(text), whole: true })!
    expect(made.lines).toHaveLength(2)
    expect(made.text).toBe(text)
  })
})
