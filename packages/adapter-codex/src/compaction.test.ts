import type { Usage } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { CODEX_CAPABILITIES } from './capabilities.js'
import { CodexCompactions } from './compaction.js'

const reading = (totalTokens: number): Usage => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  totalTokens,
  contextWindow: 258_400,
})

describe('Codex compactions', () => {
  it('can be asked for: /compact is thread/compact/start', () => {
    expect(CODEX_CAPABILITIES.context?.compactNow).toBe(true)
  })

  it('give the reading after one the size before it', () => {
    const compactions = new CodexCompactions()
    compactions.reading('t', reading(231_000))
    compactions.compacted('t')
    // The summarizing request itself still read the whole conversation.
    expect(compactions.reading('t', reading(233_000))).not.toHaveProperty('compactedFrom')
    expect(compactions.reading('t', reading(18_500)).compactedFrom).toBe(231_000)
    // Only once.
    expect(compactions.reading('t', reading(19_000))).not.toHaveProperty('compactedFrom')
  })

  it('stop waiting after the turn that follows the compaction', () => {
    const compactions = new CodexCompactions()
    compactions.reading('t', reading(231_000))
    compactions.compacted('t')
    compactions.turnEnded('t')
    compactions.turnEnded('t')
    expect(compactions.reading('t', reading(18_500))).not.toHaveProperty('compactedFrom')
  })

  it('say nothing without a reading before, or for another thread', () => {
    const compactions = new CodexCompactions()
    compactions.compacted('t')
    expect(compactions.reading('t', reading(18_500))).not.toHaveProperty('compactedFrom')
    compactions.reading('a', reading(200_000))
    compactions.compacted('a')
    expect(compactions.reading('b', reading(10_000))).not.toHaveProperty('compactedFrom')
  })
})
