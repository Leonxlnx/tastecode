// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { runTime } from './schedules'

const now = new Date(2026, 11, 25, 8, 0).getTime()

it('says a run near today by its day, and one further off by its date', () => {
  expect(runTime(new Date(2026, 11, 25, 9, 5).getTime(), now)).toMatch(/^today, 0?9:05/)
  expect(runTime(new Date(2026, 11, 26, 0, 1).getTime(), now)).toMatch(/^tomorrow, /)
  expect(runTime(new Date(2026, 11, 24, 23, 59).getTime(), now)).toMatch(/^yesterday, /)
  expect(runTime(new Date(2026, 11, 28, 9, 0).getTime(), now)).toMatch(/^Mon, Dec 28, /)
})
