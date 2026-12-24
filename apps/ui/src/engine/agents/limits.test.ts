import { describe, expect, it } from 'vitest'
import type { Agent, AgentAccount } from '@yolren/contracts'
import {
  accountUnread,
  isElapsed,
  limitsOf,
  live,
  rowsOf,
  standingOf,
  windowFull,
  type ProviderLimit,
} from './limits'

const HOUR = 60
const NOW = 1_000_000

describe('limits', () => {
  it('keeps the account usable until a shared window actually reaches 100 percent', () => {
    const row = { label: 'Session', usedPercent: 99.6, windowMinutes: 300, overall: true }
    const limits = limitsOf([row])
    expect(limits[0]?.percent).toBe(99)
    expect(standingOf({ signedIn: true, limits }, NOW)).toEqual({ standing: 'ready' })
    expect(windowFull([row], NOW)).toBe(false)
    expect(
      standingOf({ signedIn: true, limits: limitsOf([{ ...row, usedPercent: 100 }]) }, NOW),
    ).toEqual({ standing: 'held' })
  })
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

  it('keeps model-scoped buckets like Spark and overage like extra_usage out of account standing and reset eligibility (S089)', () => {
    // Weekly-only Codex Pro plan + full 5-hour Spark bucket (both explicit overall flag and unflagged fallback).
    for (const flagged of [true, false]) {
      const codexRows: ProviderLimit[] = [
        {
          id: 'codex:primary',
          label: 'Weekly',
          usedPercent: 20,
          windowMinutes: 7 * 24 * HOUR,
          resetsAt: NOW + 60_000,
          ...(flagged ? { overall: true } : {}),
        },
        {
          id: 'codex_spark:primary',
          label: 'GPT-5.3-Codex-Spark 5 hours',
          usedPercent: 100,
          windowMinutes: 5 * HOUR,
          resetsAt: NOW + 30_000,
          ...(flagged ? { overall: false } : {}),
        },
      ]
      const mapped = limitsOf(codexRows)
      expect(mapped.map((l) => [l.id, l.kind])).toEqual([
        ['codex:primary', 'week'],
        ['codex_spark:primary', 'model'],
      ])
      expect(standingOf({ signedIn: true, limits: mapped }, NOW)).toEqual({ standing: 'ready' })
      expect(windowFull(codexRows, NOW)).toBe(false)
    }

    // Claude with extra_usage at 100% while shared 5-hour and weekly windows are low.
    for (const flagged of [true, false]) {
      const claudeRows: ProviderLimit[] = [
        {
          id: 'five_hour',
          label: 'Session',
          usedPercent: 3,
          windowMinutes: 5 * HOUR,
          ...(flagged ? { overall: true } : {}),
        },
        {
          id: 'seven_day',
          label: 'Weekly',
          usedPercent: 10,
          windowMinutes: 7 * 24 * HOUR,
          ...(flagged ? { overall: true } : {}),
        },
        {
          id: 'extra_usage',
          label: 'Extra usage',
          usedPercent: 100,
          ...(flagged ? { overall: false } : {}),
        },
      ]
      const mapped = limitsOf(claudeRows)
      expect(mapped.find((l) => l.id === 'extra_usage')?.kind).toBe('model')
      expect(standingOf({ signedIn: true, limits: mapped }, NOW)).toEqual({ standing: 'ready' })
      expect(windowFull(claudeRows, NOW)).toBe(false)
    }

    // Monthly shared plan still holds the account when full.
    const monthlyRows: ProviderLimit[] = [
      {
        id: 'monthly',
        label: 'Monthly',
        usedPercent: 100,
        windowMinutes: 30 * 24 * HOUR,
        resetsAt: NOW + 90_000,
        overall: true,
      },
    ]
    const monthly = limitsOf(monthlyRows)
    expect(monthly[0]?.kind).toBe('other')
    expect(standingOf({ signedIn: true, limits: monthly }, NOW)).toEqual({
      standing: 'held',
      until: NOW + 90_000,
    })
    expect(windowFull(monthlyRows, NOW)).toBe(true)
  })

  it('shows rows only from a source that read them', () => {
    const limits = [{ label: 'Session', usedPercent: 5 }]
    expect(rowsOf({ provider: 'codex', status: 'ready', limits })).toBe(limits)
    expect(rowsOf({ provider: 'codex', status: 'unavailable', reason: 'unsupported' })).toEqual([])
    expect(rowsOf(undefined)).toEqual([])
  })

  it('puts an account where its limits leave it and marks elapsed resets stale instead of 0% (S089)', () => {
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
    // A window whose reset has passed is stale/unknown rather than fabricated as 0% ready.
    const elapsed = at(100, 'session', NOW - 1)
    expect(isElapsed(elapsed, NOW)).toBe(true)
    expect(live(elapsed, NOW)).toEqual(elapsed)
    expect(standingOf({ signedIn: true, limits: [elapsed] }, NOW)).toEqual({
      standing: 'unknown',
    })
    // If another shared window is still current, standing reflects that current window.
    expect(
      standingOf({ signedIn: true, limits: [elapsed, at(20, 'week', NOW + 9000)] }, NOW),
    ).toEqual({ standing: 'ready' })
    // An elapsed limit marks the account as needing a read again.
    const agent = { id: 'claude-code', name: 'Claude Code', accounts: [] } as unknown as Agent
    const account = {
      id: 'default',
      builtIn: true,
      signedIn: true,
      limits: [elapsed],
      standing: 'unknown',
    } as AgentAccount
    expect(accountUnread(agent, account, NOW)).toBe(true)
  })
})
