// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { usedTokens } from './Info'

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
