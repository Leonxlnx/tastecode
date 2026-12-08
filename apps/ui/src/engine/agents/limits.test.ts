import { describe, expect, it } from 'vitest'
import { limitsOf, rowsOf, standingOf, type ProviderLimit } from './limits'

const HOUR = 60
const NOW = 1_000_000

describe('limits', () => {
  it('tells windows apart by their length, a second of one length being a model’s own', () => {
    const rows: ProviderLimit[] = [
      { id: 'five_hour', label: '5-hour limit', usedPercent: 38.4, windowMinutes: 5 * HOUR },
      { id: 'week', label: 'Weekly limit', usedPercent: 22, windowMinutes: 7 * 24 * HOUR },
      { id: 'week_opus', label: 'Opus weekly', usedPercent: 90, windowMinutes: 7 * 24 * HOUR },
      { label: 'Monthly', usedPercent: 5, windowMinutes: 30 * 24 * HOUR },
      { label: 'No length', usedPercent: 1 },
      { label: 'Credits', usedPercent: 0, valueLabel: '$12 left' },
    ]
    expect(limitsOf(rows)).toEqual([
      { id: 'five_hour', label: '5-hour limit', percent: 38, kind: 'session' },
      { id: 'week', label: 'Weekly limit', percent: 22, kind: 'week' },
      { id: 'week_opus', label: 'Opus weekly', percent: 90, kind: 'model' },
      { id: 'Monthly:3', label: 'Monthly', percent: 5, kind: 'other' },
      { id: 'No length:4', label: 'No length', percent: 1, kind: 'other' },
    ])
  })

  it('shows rows only from a source that read them', () => {
    const limits = [{ label: 'Session', usedPercent: 5 }]
    expect(rowsOf({ provider: 'codex', status: 'ready', limits })).toBe(limits)
    expect(rowsOf({ provider: 'codex', status: 'unavailable', reason: 'unsupported' })).toEqual([])
    expect(rowsOf(undefined)).toEqual([])
  })

  it('puts an account where its limits leave it', () => {
    const at = (percent: number, kind: 'session' | 'week' | 'model', resetsAt?: number) => ({
      id: kind,
      label: kind,
      percent,
      kind,
      ...(resetsAt ? { resetsAt } : {}),
    })
    expect(standingOf({ signedIn: false, limits: [] }, NOW)).toEqual({ standing: 'off' })
    expect(standingOf({ signedIn: null, limits: [] }, NOW)).toEqual({ standing: 'unknown' })
    expect(standingOf({ signedIn: true, metered: true, limits: [] }, NOW)).toEqual({
      standing: 'ready',
    })
    // No limits read: nothing is known, nothing is made up.
    expect(standingOf({ signedIn: true, limits: [] }, NOW)).toEqual({ standing: 'unknown' })
    expect(standingOf({ signedIn: true, limits: [at(40, 'session')] }, NOW)).toEqual({
      standing: 'ready',
    })
    expect(standingOf({ signedIn: true, limits: [at(100, 'session', NOW + 5000)] }, NOW)).toEqual({
      standing: 'held',
      until: NOW + 5000,
    })
    expect(standingOf({ signedIn: true, limits: [at(100, 'week', NOW + 9000)] }, NOW)).toEqual({
      standing: 'spent',
      until: NOW + 9000,
    })
    // A model's own window holds only that model back.
    expect(standingOf({ signedIn: true, limits: [at(100, 'model')] }, NOW)).toEqual({
      standing: 'unknown',
    })
    // A window whose reset has passed has started over.
    expect(standingOf({ signedIn: true, limits: [at(100, 'session', NOW - 1)] }, NOW)).toEqual({
      standing: 'ready',
    })
  })
})
