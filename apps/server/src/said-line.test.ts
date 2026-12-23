import { describe, expect, it } from 'vitest'
import { SAID_LINE_MOST, saidLine } from './said-line.js'

describe('the one line an agent said', () => {
  it('is the first sentence, where the outcome is, without Markdown', () => {
    expect(
      saidLine(
        'The *ring* is [softer](https://example.com) now, and `focus.test.ts` passes.\n\nIt mixes the accent at **55%**.',
      ),
    ).toBe('The ring is softer now, and focus.test.ts passes.')
  })

  it('is a question at the end, since that is what you are asked', () => {
    expect(saidLine('All tests pass.\n\n- one\n- two\n\nShall I push the branch?')).toBe(
      'Shall I push the branch?',
    )
    expect(saidLine(`Moved it.\n${'x'.repeat(200_000)}\nShall I go on?`)).toBe('Shall I go on?')
  })

  it('passes over a line that announces, and one that says next to nothing', () => {
    expect(saidLine('Three headlines:\n\n1. **Your agents, one window.**\n2. **Ask once.**')).toBe(
      'Your agents, one window.',
    )
    expect(saidLine('Done.\n\nThe three rules are on the grid.')).toBe(
      'The three rules are on the grid.',
    )
    expect(saidLine('Done.')).toBe('Done.')
    expect(saidLine('Here it is:\n\n```\ncode\n```')).toBe('Here it is:')
  })

  it('passes over code, tables, headings and rules', () => {
    expect(
      saidLine(
        '## Changes\n\n| a | b |\n| - | - |\n\n---\n\n```ts\nconst a = 1\n```\n\nAll tests pass.',
      ),
    ).toBe('All tests pass.')
  })

  it('reads a list’s point as a sentence', () => {
    expect(saidLine('Done:\n- [x] moved the bar and kept snake_case_name\n- [ ] the rest')).toBe(
      'moved the bar and kept snake_case_name',
    )
  })

  it('is short, ends at a word and never splits a character', () => {
    const long = saidLine(`${'word '.repeat(80)}`)!
    expect(long.length).toBeLessThanOrEqual(SAID_LINE_MOST)
    expect(long.endsWith('word…')).toBe(true)
    const emoji = saidLine('\u{1F600}'.repeat(200))
    expect(emoji).toBeUndefined()
    const joined = saidLine(`a${'\u{1F600}'.repeat(200)}`)!
    expect(joined.length).toBeLessThanOrEqual(SAID_LINE_MOST)
    expect(joined.isWellFormed()).toBe(true)
  })

  it('reads only the beginning and the end of a very long answer', () => {
    expect(saidLine(`It is done now.\n${'x '.repeat(200_000)}\nThe end.`)).toBe('It is done now.')
  })

  it('is nothing for an answer without words', () => {
    expect(saidLine('')).toBeUndefined()
    expect(saidLine('```\ncode\n```')).toBeUndefined()
  })
})
