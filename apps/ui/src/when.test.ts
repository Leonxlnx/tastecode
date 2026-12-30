import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  age,
  ageInDay,
  ago,
  clockWords,
  dateWords,
  dayAndTime,
  dayHead,
  daysSince,
  shortAge,
  spanOf,
} from './when'

// A zone whose clocks change, before the module makes its clock.
const zone = vi.hoisted(() => {
  const was = process.env['TZ']
  process.env['TZ'] = 'Europe/Berlin'
  return was
})
afterAll(() => {
  if (zone === undefined) delete process.env['TZ']
  else process.env['TZ'] = zone
})

const M = 60_000
const H = 60 * M
const D = 24 * H
const at = (year: number, month: number, day: number, hour = 12, minute = 0) =>
  new Date(year, month - 1, day, hour, minute).getTime()

describe('shortAge', () => {
  // A Wednesday.
  const now = at(2026, 12, 30, 14, 20)

  it('is a number and a letter or two, whatever the day', () => {
    const said = [0, 59_999, M, 95 * M, 23.9 * H].map((past) => shortAge(now - past, now))
    expect(said).toEqual(['now', 'now', '1m', '1h', '23h'])
    expect(shortAge(at(2026, 12, 29, 14), now)).toBe('1d')
    // Two calendar days ago, though not yet 48 hours.
    expect(shortAge(at(2026, 12, 28, 20), now)).toBe('2d')
    expect(shortAge(at(2026, 12, 24), now)).toBe('6d')
    expect(shortAge(at(2026, 12, 23), now)).toBe('1w')
    expect(shortAge(at(2026, 12, 2), now)).toBe('4w')
    expect(shortAge(at(2026, 11, 30), now)).toBe('1mo')
    expect(shortAge(at(2026, 1, 2), now)).toBe('11mo')
    expect(shortAge(at(2025, 11, 27), now)).toBe('1y')
    // A clock that was set back, another device's.
    expect(shortAge(now + H, now)).toBe('now')
  })
})

describe('age', () => {
  // A Wednesday.
  const now = at(2026, 12, 30, 14, 20)

  it('counts what has passed, never more', () => {
    expect(age(now, now)).toBe('now')
    expect(age(now - 59_999, now)).toBe('now')
    expect(age(now - M, now)).toBe('1m')
    expect(age(now - 95 * M, now)).toBe('1h')
    expect(age(now - 59.9 * M, now)).toBe('59m')
    expect(age(now - 14 * H, now)).toBe('14h')
  })

  it('names the day by the calendar, then the date', () => {
    expect(age(now - 15 * H, now)).toBe('Yesterday')
    expect(age(at(2026, 12, 29, 0, 5), now)).toBe('Yesterday')
    expect(age(at(2026, 12, 28, 23, 55), now)).toBe('Mon')
    expect(age(at(2026, 12, 24), now)).toBe('Thu')
    // A week ago has today's name, so it says its date.
    expect(age(at(2026, 12, 23), now)).toBe('Dec 23')
  })

  it('tells the evening before in hours just after midnight', () => {
    const night = at(2027, 1, 1, 0, 20)
    expect(age(at(2026, 12, 31, 23, 50), night)).toBe('30m')
    expect(age(at(2026, 12, 31, 22), night)).toBe('2h')
    expect(age(at(2026, 12, 31, 15), night)).toBe('Yesterday')
  })

  it('leaves the year out over New Year, and says it once it would be open', () => {
    const january = at(2027, 1, 5)
    expect(age(at(2026, 12, 12), january)).toBe('Dec 12')
    expect(age(at(2026, 2, 3), january)).toBe('Feb 3 2026')
    expect(dateWords(at(2027, 1, 4), now)).toBe('Jan 4')
  })

  it('says the hour under a heading that names the day', () => {
    expect(ageInDay(at(2026, 12, 29, 23, 10), now)).toBe(clockWords(at(2026, 12, 29, 23, 10)))
    expect(ageInDay(now - 3 * H, now)).toBe('3h')
    expect(ageInDay(at(2026, 12, 12), now)).toBe('Dec 12')
  })

  it('never says a time below nothing: one ahead is now, one days ahead its date', () => {
    expect(age(now + H, now)).toBe('now')
    expect(age(now + 23 * H, now)).toBe('now')
    expect(age(now + 3 * D, now)).toBe('Jan 2')
  })

  it('knows the days the clocks change', () => {
    // 29 March 2026 has 23 hours, 25 October 25.
    expect(age(at(2026, 3, 28, 0, 30), at(2026, 3, 29, 23, 30))).toBe('Yesterday')
    expect(age(at(2026, 10, 24, 23, 30), at(2026, 10, 25, 23, 30))).toBe('Yesterday')
    expect(daysSince(at(2026, 3, 1), at(2026, 4, 1))).toBe(31)
  })
})

it('says the same in a sentence', () => {
  const now = at(2026, 12, 30, 14, 20)
  expect(ago(now, now)).toBe('just now')
  expect(ago(now - 5 * M, now)).toBe('5m ago')
  expect(ago(now - 3 * H, now)).toBe('3h ago')
  expect(ago(now - D, now)).toBe('yesterday')
  expect(ago(at(2026, 12, 27), now)).toBe('on Sun')
  expect(ago(at(2026, 12, 12), now)).toBe('on Dec 12')
})

it('has no words for a time that was left out, and takes no page down with it', () => {
  const now = at(2026, 12, 30, 14, 20)
  for (const none of [NaN, now * 1e6]) {
    for (const words of [age, ageInDay, shortAge, ago, dayAndTime, dayHead, dateWords])
      expect(words(none, now)).toBe('')
    expect(clockWords(none)).toBe('')
  }
})

it('says a day and its time, both ways', () => {
  const now = at(2026, 12, 30, 14, 20)
  const said = (time: number) => dayAndTime(time, now)
  expect(said(at(2026, 12, 30, 9))).toBe(`today at ${clockWords(at(2026, 12, 30, 9))}`)
  expect(said(at(2026, 12, 31, 0, 5))).toMatch(/^tomorrow at /)
  expect(said(at(2026, 12, 29, 23, 55))).toMatch(/^yesterday at /)
  expect(said(at(2027, 1, 4, 9))).toMatch(/^Mon at /)
  expect(said(at(2027, 1, 6, 9))).toMatch(/^Jan 6 at /)
  expect(said(at(2026, 12, 18, 9))).toMatch(/^Dec 18 at /)
})

it('heads a day’s rows, and the parts of a long list', () => {
  const now = at(2027, 1, 1, 0, 20)
  expect(dayHead(now, now)).toBe('Today')
  expect(dayHead(at(2026, 12, 31, 23, 59), now)).toBe('Yesterday')
  expect(dayHead(at(2026, 12, 22), now)).toBe('Tue, Dec 22')
  expect(spanOf(at(2026, 12, 31, 23, 59), now)).toBe('Yesterday')
  expect(spanOf(at(2026, 12, 25, 0, 0), now)).toBe('Previous 7 days')
  expect(spanOf(at(2026, 12, 24, 23, 59), now)).toBe('Earlier')
  // Set back since: still today's.
  expect(spanOf(now + 3 * D, now)).toBe('Today')
})
