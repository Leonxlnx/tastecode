import { describe, expect, it } from 'vitest'
import { originTag, setText } from './features/mcp/origin'
import { possessive } from './possessive'

describe('possessive', () => {
  it('reads right for a name that ends in s and one that does not', () => {
    expect(possessive('Codex')).toBe('Codex’s')
    expect(possessive('Claude Code')).toBe('Claude Code’s')
    expect(possessive('ACP agents')).toBe('ACP agents’')
  })

  it('is what Settings › Connections says for an agent', () => {
    expect(originTag(undefined, 'ACP agents')).toBe('ACP agents’ own')
    expect(setText(undefined, 'ACP agents')).toBe('Set in ACP agents’ own settings.')
    expect(setText(undefined, 'Codex')).toBe('Set in Codex’s own settings.')
  })
})
