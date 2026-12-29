import { it, expect } from 'vitest'
import { localTime } from './local-time'
it('uses calendar days, including across a year boundary', () => {
  const now = new Date(2026, 11, 31, 23, 59)
  const at = (day: number, hour: number, minute: number) =>
    localTime(new Date(2026, 11, day, hour, minute).getTime(), now)
  expect(at(31, 22, 56)).toBe('22:56')
  expect(at(32, 9, 0)).toBe('tomorrow 09:00')
  expect(at(30, 9, 0)).toBe('yesterday 09:00')
  expect(at(33, 9, 0)).toBe('Saturday')
  expect(at(11, 11, 30)).toBe('11 Dec 11:30')
})
