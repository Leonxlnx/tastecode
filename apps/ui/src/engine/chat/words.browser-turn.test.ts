import { describe, expect, it } from 'vitest'
import { coversBrowserTurn } from './words'

describe("the card's turn-wide yes", () => {
  it('is offered for the Browser steps the server lets one yes cover, in every naming', () => {
    for (const name of [
      'mcp__tastecode__browser_open',
      'tastecode.browser_click',
      'tastecode_browser_screenshot',
    ])
      expect(coversBrowserTurn(name)).toBe(true)
  })

  it('is not offered for typing, the computer or anything else', () => {
    for (const name of [
      'mcp__tastecode__browser_type',
      'mcp__tastecode__computer_click',
      'mcp__other__browser_open',
      'Bash',
    ])
      expect(coversBrowserTurn(name)).toBe(false)
  })
})
