import { afterAll, describe, expect, it, vi } from 'vitest'
import { backLong, backShort, snoozeTimes } from './snooze'

// A zone whose clocks change (29 March 2026 at 2:00, 25 October 2026 at 3:00), before the module
// makes its clock.
const zone = vi.hoisted(() => {
  const was = process.env['TZ']
  process.env['TZ'] = 'Europe/Berlin'
  return was
})
afterAll(() => {
  if (zone === undefined) delete process.env['TZ']
  else process.env['TZ'] = zone
})

const at = (year: number, month: number, day: number, hour: number, minute = 0) =>
  new Date(year, month - 1, day, hour, minute).getTime()
const offered = (now: number) => snoozeTimes(now).map((one) => [one.id, one.at])

describe('snoozeTimes', () => {
  it('offers later today, tomorrow morning and next Monday morning', () => {
    // A Wednesday.
    expect(offered(at(2026, 12, 23, 10, 10))).toEqual([
      ['later', at(2026, 12, 23, 13, 30)],
      ['tomorrow', at(2026, 12, 24, 9)],
      ['week', at(2026, 12, 28, 9)],
    ])
    expect(offered(at(2026, 12, 23, 10, 0))[0]).toEqual(['later', at(2026, 12, 23, 13)])
    expect(offered(at(2026, 12, 23, 10, 40))[0]).toEqual(['later', at(2026, 12, 23, 14)])
  })

  it('says when each is, at its end', () => {
    const [later, tomorrow, week] = snoozeTimes(at(2026, 12, 23, 10, 10))
    const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
    expect(later!.end).toBe(clock.format(at(2026, 12, 23, 13, 30)))
    expect(tomorrow!.end).toBe(clock.format(at(2026, 12, 24, 9)))
    expect(week!.end).toBe(`Mon ${clock.format(at(2026, 12, 28, 9))}`)
  })

  it('leaves later today out once that would be late in the evening', () => {
    expect(offered(at(2026, 12, 23, 18))[0]).toEqual(['later', at(2026, 12, 23, 21)])
    expect(snoozeTimes(at(2026, 12, 23, 18, 1)).map((one) => one.id)).toEqual(['tomorrow', 'week'])
    expect(snoozeTimes(at(2026, 12, 23, 23, 50)).map((one) => one.id)).toEqual(['tomorrow', 'week'])
  })

  it('offers this morning in the night', () => {
    expect(offered(at(2026, 12, 23, 1, 30))).toEqual([
      ['morning', at(2026, 12, 23, 9)],
      ['tomorrow', at(2026, 12, 24, 9)],
      ['week', at(2026, 12, 28, 9)],
    ])
    expect(offered(at(2026, 12, 23, 5))[0]).toEqual(['later', at(2026, 12, 23, 8)])
  })

  it('offers each moment once: on a Sunday next week begins tomorrow', () => {
    expect(snoozeTimes(at(2026, 12, 27, 10)).map((one) => one.id)).toEqual(['later', 'tomorrow'])
    // On a Monday it is the next one, on a Saturday the one after tomorrow.
    expect(offered(at(2026, 12, 28, 10)).at(-1)).toEqual(['week', at(2027, 1, 4, 9)])
    expect(offered(at(2026, 12, 26, 10)).at(-1)).toEqual(['week', at(2026, 12, 28, 9)])
  })

  it('means nine in the morning also when the clocks change in the night', () => {
    const spring = at(2026, 3, 28, 12)
    expect(snoozeTimes(spring)[1]!.at - spring).toBe(20 * 3_600_000)
    const autumn = at(2026, 10, 24, 12)
    expect(snoozeTimes(autumn)[1]!.at - autumn).toBe(22 * 3_600_000)
    for (const now of [spring, autumn])
      for (const time of snoozeTimes(now).slice(1)) expect(new Date(time.at).getHours()).toBe(9)
  })
})

describe('when a chat comes back', () => {
  const now = at(2026, 12, 23, 10)
  const clock = (time: number) =>
    new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(time)

  it('is short in its row', () => {
    const today = at(2026, 12, 23, 13)
    expect(backShort(today, now)).toBe(clock(today))
    expect(backShort(at(2026, 12, 24, 9), now)).toBe('Tomorrow')
    expect(backShort(at(2026, 12, 28, 9), now)).toBe('Mon')
    expect(backShort(at(2026, 12, 30, 9), now)).toBe('Dec 30')
    expect(backShort(now - 1, now)).toBe('Now')
  })

  it('is said with its hour in a sentence, by calendar days over a clock change', () => {
    const nine = clock(at(2026, 12, 24, 9))
    expect(backLong(at(2026, 12, 23, 13), now)).toBe(clock(at(2026, 12, 23, 13)))
    expect(backLong(at(2026, 12, 24, 9), now)).toBe(`tomorrow at ${nine}`)
    expect(backLong(at(2026, 12, 28, 9), now)).toBe(`Monday at ${nine}`)
    expect(backLong(at(2026, 12, 30, 9), now)).toBe(`Dec 30 at ${nine}`)
    expect(backShort(at(2026, 3, 29, 9), at(2026, 3, 28, 23, 30))).toBe('Tomorrow')
  })
})
