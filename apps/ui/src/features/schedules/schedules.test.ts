// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { nameOf, runTime, whenText } from './schedules'

const now = new Date(2026, 11, 25, 8, 0).getTime()

it('says a run near today by its day, and one further off by its date', () => {
  expect(runTime(new Date(2026, 11, 25, 9, 5).getTime(), now)).toMatch(/^today, 0?9:05/)
  expect(runTime(new Date(2026, 11, 26, 0, 1).getTime(), now)).toMatch(/^tomorrow, /)
  expect(runTime(new Date(2026, 11, 24, 23, 59).getTime(), now)).toMatch(/^yesterday, /)
  expect(runTime(new Date(2026, 11, 28, 9, 0).getTime(), now)).toMatch(/^Mon, Dec 28, /)
})

it('says the day of a run that happens once with one comma', () => {
  expect(whenText({ kind: 'once', date: '2026-12-18', time: '09:00' })).toBe(
    'Once, on Fri, Dec 18 2026 at 09:00',
  )
})

describe('a name for a prompt', () => {
  it('takes its first sentence, cut at a word where it is long', () => {
    expect(nameOf('Run the tests.')).toBe('Run the tests')
    expect(nameOf('  Update the packages. Then run the tests.\nAnd tell me.')).toBe(
      'Update the packages',
    )
    expect(nameOf('Look at everything that changed yesterday and list what needs a fix')).toBe(
      'Look at everything that changed yesterday and…',
    )
    expect(nameOf('a'.repeat(60))).toBe(`${'a'.repeat(48)}…`)
  })
})
