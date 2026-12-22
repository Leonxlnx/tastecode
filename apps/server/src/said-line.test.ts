import { describe, expect, it } from 'vitest'
import { SAID_LINE_MOST, saidLine } from './said-line.js'

describe('the line an agent said last', () => {
  it('is the last line of prose, without Markdown', () => {
    expect(
      saidLine(
        '1. **Your agents, one window.**\n2. **Ask once.**\n\nThe *first* is the [clearest](https://example.com) for `everyone`.',
      ),
    ).toBe('The first is the clearest for everyone.')
  })

  it('passes over code, tables, headings and rules', () => {
    expect(
      saidLine(
        'All tests pass.\n\n## Changes\n\n| a | b |\n| - | - |\n\n---\n\n```ts\nconst a = 1\n```',
      ),
    ).toBe('All tests pass.')
  })

  it('reads a list’s last point as a sentence', () => {
    expect(saidLine('Done:\n- [x] moved the bar\n- [ ] still open: snake_case_name stays')).toBe(
      'still open: snake_case_name stays',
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

  it('reads only the end of a very long answer', () => {
    expect(saidLine(`${'x'.repeat(200_000)}\nThe end.`)).toBe('The end.')
  })

  it('is nothing for an answer without words', () => {
    expect(saidLine('')).toBeUndefined()
    expect(saidLine('```\ncode\n```')).toBeUndefined()
  })
})
