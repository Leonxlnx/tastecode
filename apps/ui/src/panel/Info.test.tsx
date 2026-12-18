// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { modelShown, usedTokens } from './Info'

describe('the model Chat info names', () => {
  const listed: Record<string, string> = { 'claude-code:claude-opus-5-5': 'Opus 5.5' }
  const pick = (agent: string, model: string) =>
    model === 'claude-opus-5-5' || model === '' ? `${agent}:claude-opus-5-5` : null
  const name = (key: string) => listed[key] ?? key
  const setup = { agent: 'claude-code', model: '' }

  // F4 of the 18 Dec test: "claude-opus-5-5" while a turn ran, "Opus 5.5" otherwise.
  it('names the model the agent says it runs on, as when it rests', () => {
    expect(modelShown(setup, undefined, pick, name)).toBe('Opus 5.5')
    expect(modelShown(setup, 'claude-opus-5-5', pick, name)).toBe('Opus 5.5')
  })

  it('keeps an id no agent lists as it is', () => {
    expect(modelShown(setup, 'claude-next-1', pick, name)).toBe('claude-next-1')
  })
})

describe('the tokens Chat info shows', () => {
  // D3 of the first real-agent run: a stopped or steered Claude Code turn reports its cost and
  // no token counts, and Used read "Tokens in 0, Tokens out 0" beside the cost.
  it('shows a dash, not 0, while no turn has reported a count', () => {
    expect(usedTokens({ in: 0, out: 0, cached: 0 })).toEqual({ in: '—', out: '—' })
  })

  it('shows the counts once there are any', () => {
    expect(usedTokens({ in: 4, out: 141, cached: 55_463 })).not.toEqual({ in: '—', out: '—' })
    expect(usedTokens({ in: 4, out: 141, cached: 55_463 }).out).toBe('141')
  })
})
