// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { ScheduledChat } from '@yolren/contracts'
import { clockWords } from '../../when'
import { inOrder, lastText, nameOf, whenText } from './schedules'

const now = new Date(2026, 11, 25, 8, 0).getTime()
const HOUR = 3_600_000
const NINE = clockWords(new Date(2026, 11, 18, 9, 0).getTime())

const schedule = (id: string, more: Partial<ScheduledChat> = {}) =>
  ({
    id,
    when: { kind: 'daily', time: '09:00' },
    paused: false,
    created: now,
    ...more,
  }) as ScheduledChat

it('puts what needs you and what runs next first', () => {
  const progress = { step: 1, of: 2, chat: 'c' }
  const list = [
    schedule('paused', { paused: true, created: 1 }),
    schedule('done', { created: 2 }),
    schedule('by-a-program', { when: { kind: 'webhook' }, created: 3 }),
    schedule('in-three-days', { next: now + 72 * HOUR, created: 4 }),
    schedule('tonight', { next: now + 12 * HOUR, created: 6 }),
    schedule('tonight-too', { next: now + 12 * HOUR, created: 5 }),
    schedule('works', { next: now + 90 * HOUR, progress: { ...progress, state: 'running' } }),
    schedule('asks', { next: now + 99 * HOUR, progress: { ...progress, state: 'asking' } }),
  ]
  const order = [
    'asks',
    'works',
    'tonight-too',
    'tonight',
    'in-three-days',
    'by-a-program',
    'paused',
    'done',
  ]
  expect(inOrder(list).map((one) => one.id)).toEqual(order)
  expect(inOrder(list.toReversed()).map((one) => one.id)).toEqual(order)
})

it('says a time as the computer has it, and what the last run did', () => {
  expect(whenText({ kind: 'once', date: '2026-12-18', time: '09:00' })).toBe(
    `Once, on Fri, Dec 18 2026 at ${NINE}`,
  )
  expect(whenText({ kind: 'daily', time: '09:00' })).toBe(`Every day at ${NINE}`)
  expect(whenText({ kind: 'weekdays', days: [1, 4], time: '09:00' })).toBe(`Mon, Thu at ${NINE}`)
  const at = new Date(2026, 11, 24, 9, 0).getTime()
  expect(lastText({ outcome: 'started', due: at, at, chat: 'c' }, now)).toBe(
    `Ran yesterday at ${NINE}`,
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
