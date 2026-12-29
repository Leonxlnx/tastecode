import { describe, expect, it } from 'vitest'
import { fromText, originTag } from './features/mcp/origin'
import { possessive } from './possessive'

describe('possessive', () => {
  it('reads right for a name that ends in s and one that does not', () => {
    expect(possessive('Codex')).toBe('Codex’s')
    expect(possessive('Claude Code')).toBe('Claude Code’s')
    expect(possessive('ACP agents')).toBe('ACP agents’')
  })

  it('is what Settings › Connections says for an agent', () => {
    expect(originTag(undefined, 'ACP agents')).toBe('ACP agents’ own')
    expect(fromText(undefined, 'ACP agents')).toContain('From ACP agents’ own settings')
    expect(fromText(undefined, 'Codex')).toContain('From Codex’s own settings')
  })
})
