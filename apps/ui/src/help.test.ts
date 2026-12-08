import { describe, expect, it } from 'vitest'
import { HELP_LINKS, helpLinkOf } from './help'

describe('help links', () => {
  it('gives every Help row a real https page', () => {
    for (const [at, link] of HELP_LINKS.entries()) {
      expect(link.url).toMatch(/^https:\/\/github\.com\/Leonxlnx\/tastecode[#/]/)
      expect(helpLinkOf(`help-${at}`)).toBe(link.url)
    }
  })

  it('has no link for the menu’s other rows', () => {
    expect(helpLinkOf('shortcuts')).toBeUndefined()
    expect(helpLinkOf('help')).toBeUndefined()
    expect(helpLinkOf(`help-${HELP_LINKS.length}`)).toBeUndefined()
    expect(helpLinkOf(null)).toBeUndefined()
  })
})
