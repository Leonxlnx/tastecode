import { describe, expect, it } from 'vitest'
import { CLOCK, WORDS } from './locale'

describe('dates and numbers in the app', () => {
  it('are in English, like every other word', () => {
    const march = new Date(2026, 2, 4)
    expect(march.toLocaleDateString(WORDS, { weekday: 'short', month: 'short' })).toMatch(
      /Mar.*Wed|Wed.*Mar/,
    )
    expect(
      new Intl.NumberFormat(WORDS, { notation: 'compact', maximumFractionDigits: 1 }).format(
        1_200_000,
      ),
    ).toBe('1.2M')
  })

  it('keep the clock of the computer', () => {
    const system = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions()
    const ours = new Intl.DateTimeFormat(WORDS, CLOCK).resolvedOptions()
    expect(ours.hourCycle).toBe(system.hourCycle)
  })
})
