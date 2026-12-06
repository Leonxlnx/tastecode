import { describe, expect, it } from 'vitest'
import { nextCronFire, parseCron } from './cron.js'

/** A local time on Friday 4 December 2026. */
const at = (hours: number, minutes: number, day = 4) => new Date(2026, 11, day, hours, minutes)

describe('cron expressions of scheduled tasks', () => {
  it('reads steps, ranges and lists in local time', () => {
    const everyFive = parseCron('*/5 * * * *')!
    expect(everyFive(at(12, 5))).toBe(true)
    expect(everyFive(at(12, 3))).toBe(false)

    const officeHours = parseCron('0,30 9-17 * * 1-5')!
    expect(officeHours(at(9, 30))).toBe(true)
    expect(officeHours(at(18, 0))).toBe(false)
    // Saturday.
    expect(officeHours(at(9, 30, 5))).toBe(false)

    const fromTen = parseCron('10/20 * * * *')!
    expect([10, 30, 50].every((minute) => fromTen(at(12, minute)))).toBe(true)
    expect(fromTen(at(12, 0))).toBe(false)
  })

  it('takes 7 as Sunday and either day field when both are restricted', () => {
    expect(parseCron('0 9 * * 7')!(at(9, 0, 6))).toBe(true)
    // The 1st of the month, or any Friday.
    const either = parseCron('0 9 1 * 5')!
    expect(either(at(9, 0))).toBe(true)
    expect(either(new Date(2026, 11, 1, 9, 0))).toBe(true)
    expect(either(at(9, 0, 2))).toBe(false)
  })

  it.each(['@hourly', '* * * *', '0 9 * * MON', '60 * * * *', '*/0 * * * *', '5-1 * * * *', ''])(
    'does not read %j',
    (expression) => {
      expect(parseCron(expression)).toBeUndefined()
    },
  )

  it('finds the next match after a time and before a limit', () => {
    const everyFive = parseCron('*/5 * * * *')!
    const created = at(12, 3).getTime()
    expect(nextCronFire(everyFive, created, created + 60 * 60_000)).toBe(at(12, 5).getTime())
    // Strictly later: a fire at 12:05 is followed by 12:10.
    const fired = at(12, 5).getTime()
    expect(nextCronFire(everyFive, fired, fired + 60 * 60_000)).toBe(at(12, 10).getTime())
    // With the CLI's offset of 30 s past each match.
    expect(nextCronFire(everyFive, created, created + 60 * 60_000, 30_000)).toBe(
      at(12, 5).getTime() + 30_000,
    )
    expect(nextCronFire(parseCron('0 9 1 1 *')!, created, created + 7 * 24 * 60 * 60_000)).toBe(
      undefined,
    )
  })
})
