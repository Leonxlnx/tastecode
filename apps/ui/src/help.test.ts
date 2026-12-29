import { describe, expect, it } from 'vitest'
import { FEEDBACK_ROW, helpLinkOf, helpRows } from './help'

describe('help links', () => {
  it('keeps the public links on their own keys with or without the feedback sheet', () => {
    expect(helpRows(false).map((row) => row.key)).toEqual(['help-0', 'help-2'])
    expect(helpRows(true).map((row) => row.key)).toEqual(['help-0', FEEDBACK_ROW, 'help-2'])
    expect(helpLinkOf('help-0')).toBe('https://github.com/Leonxlnx/tastecode#readme')
    expect(helpLinkOf(FEEDBACK_ROW)).toBeUndefined()
    expect(helpLinkOf('help-2')).toBe('https://github.com/Leonxlnx/tastecode/releases')
  })

  it('has no link for the menu’s other rows', () => {
    expect(helpLinkOf('shortcuts')).toBeUndefined()
    expect(helpLinkOf('help')).toBeUndefined()
    expect(helpLinkOf('help-3')).toBeUndefined()
    expect(helpLinkOf(null)).toBeUndefined()
  })
})
