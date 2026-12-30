import type { UsageSlot } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import {
  ago,
  axisTicks,
  dayText,
  formatTokens,
  formatValue,
  listText,
  niceTop,
  rangeText,
} from './format'

const slot = (start: string, end = start): UsageSlot => ({ start, end, tokens: 0, value: 0 })

describe('the usage page’s words', () => {
  it('counts tokens in three figures at most', () => {
    expect(formatTokens(950)).toBe('950')
    expect(formatTokens(12_345)).toBe('12.3K')
    expect(formatTokens(123_456)).toBe('123K')
    expect(formatTokens(1_230_000)).toBe('1.23M')
    expect(formatTokens(51_400_000_000)).toBe('51.4B')
    expect(formatTokens(2_000_000)).toBe('2M')
  })

  it('values in dollars, and a tiny value as under a cent', () => {
    expect(formatValue(1234.5)).toBe('$1,234.50')
    expect(formatValue(0.004)).toBe('under $0.01')
    expect(formatValue(0)).toBe('$0.00')
  })

  it('ends an axis on a round number that holds the tallest bar', () => {
    expect(niceTop(0)).toBe(0)
    expect(niceTop(737)).toBe(800)
    expect(niceTop(41)).toBe(50)
    expect(niceTop(900)).toBe(1000)
    expect(niceTop(2_000_000)).toBe(2_000_000)
  })

  it('names days and weeks, with the year only when it isn’t the reference year', () => {
    expect(dayText('2026-10-03', 2026)).toBe('Oct 3')
    expect(dayText('2026-10-03', 2026, true)).toBe('Sat, Oct 3')
    expect(dayText('2025-10-03', 2026)).toBe('Oct 3 2025')
    expect(rangeText('2026-10-06', '2026-10-12', 2026)).toBe('Oct 6 – 12')
    expect(rangeText('2025-10-06', '2025-10-12', 2026)).toBe('Oct 6 – 12 2025')
    expect(rangeText('2026-09-29', '2026-10-05', 2026)).toBe('Sep 29 – Oct 5')
  })

  it('labels a week by weekday, a month by Mondays, and a long period by month', () => {
    const week = [
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
      '2026-12-08',
    ].map((day) => slot(day))
    expect(axisTicks(week, 1).map((tick) => tick.label)).toEqual([
      'Thu',
      'Fri',
      'Sat',
      'Sun',
      'Mon',
    ])
    const month = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(2026, 10, 9 + i, 12)
      return slot(
        `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
      )
    })
    expect(axisTicks(month, 1).map((tick) => tick.label)).toEqual([
      'Nov 16',
      'Nov 23',
      'Nov 30',
      'Dec 7',
    ])
    const weeks = [
      slot('2026-11-23', '2026-11-29'),
      slot('2026-11-30', '2026-12-06'),
      slot('2026-12-07', '2026-12-13'),
      slot('2026-12-14', '2026-12-20'),
    ]
    expect(axisTicks(weeks, 7)).toEqual([{ index: 1, label: 'Dec' }])
  })

  it('says how long ago, and lists names as a sentence does', () => {
    const now = 1_800_000_000_000
    expect(ago(now - 20_000, now)).toBe('just now')
    expect(ago(now - 5 * 60_000, now)).toBe('5 min ago')
    expect(ago(now - 3 * 3_600_000, now)).toBe('3 h ago')
    expect(ago(now - 2 * 86_400_000, now)).toBe('2 days ago')
    expect(listText(['Codex'])).toBe('Codex')
    expect(listText(['Claude Code', 'Codex', 'Grok'])).toBe('Claude Code, Codex and Grok')
  })
})
