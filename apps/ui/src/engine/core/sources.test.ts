import { describe, expect, it } from 'vitest'
import { isLegacySource, parseSourceId, sameSource, sourceId } from './sources'

describe('source ids', () => {
  it('names a provider, one of its agents, and an API connection', () => {
    expect(sourceId({ provider: 'codex' })).toBe('codex')
    expect(sourceId({ provider: 'acp', agent: 'gemini' })).toBe('acp:gemini')
    expect(sourceId({ provider: 'pi', agent: 'my-harness' })).toBe('pi:my-harness')
    expect(sourceId({ provider: 'api', connectionId: 'c1' })).toBe('api:c1')
  })

  it('reads back what it made', () => {
    for (const ref of [
      { provider: 'claude-code' as const },
      { provider: 'acp' as const, agent: 'gemini' },
      { provider: 'api' as const, connectionId: 'conn:with:colons' },
    ]) {
      expect(parseSourceId(sourceId(ref))).toEqual(ref)
    }
  })

  it("takes the desktop host's claude as Claude Code, and nothing on the prototype", () => {
    expect(parseSourceId('claude')).toEqual({ provider: 'claude-code' })
    expect(isLegacySource('claude')).toBe(true)
    expect(isLegacySource('claude-code')).toBe(false)
    expect(isLegacySource('constructor')).toBe(false)
    expect(isLegacySource('toString')).toBe(false)
    expect(parseSourceId('constructor')).toEqual({ provider: 'constructor' })
  })

  it("refuses what isn't a source id", () => {
    expect(parseSourceId('')).toBeUndefined()
    expect(parseSourceId('acp:')).toBeUndefined()
    expect(parseSourceId(':gemini')).toBeUndefined()
    // The classic client's account-qualified key is a source and an account, not a source.
    expect(parseSourceId('codex@acc-2')).toBeUndefined()
  })

  it('compares one source named two ways as the same', () => {
    expect(sameSource('claude', 'claude-code')).toBe(true)
    expect(sameSource('codex', 'codex')).toBe(true)
    expect(sameSource('codex', 'claude-code')).toBe(false)
    expect(sameSource('', '')).toBe(false)
  })
})
