import { describe, expect, it } from 'vitest'
import type { Task } from '../tasks'
import { endedGroups, FIRST_ROWS, runningFirst } from './taskOrder'

const now = new Date(2026, 11, 30, 14, 0).getTime()
const HOUR = 3_600_000
const task = (id: string, chat: string, ended: number | undefined, started = 0): Task => ({
  id,
  chat,
  command: id,
  from: chat,
  started: started || (ended ?? now) - 1000,
  ...(ended === undefined ? {} : { ended }),
  status: ended === undefined ? 'running' : 'done',
  output: [],
})
const shape = (groups: ReturnType<typeof endedGroups>) =>
  groups.map((group) => [group.whose, group.day, group.tasks.map((one) => one.id)])

describe('the order of the Tasks tool', () => {
  it('has what runs newest first, however it came in', () => {
    const tasks = [task('a', 'x', undefined, 5), task('b', 'x', undefined, 9), task('c', 'x', now)]
    expect(runningFirst(tasks).map((one) => one.id)).toEqual(['b', 'a'])
  })

  it('has what ended by day, the open chat’s first', () => {
    const tasks = [
      task('older', 'x', now - 80 * HOUR),
      task('there', 'y', now - 2 * HOUR),
      task('yesterday', 'x', now - 20 * HOUR),
      task('early', 'x', now - 3 * HOUR),
      task('late', 'x', now - HOUR),
      task('runs', 'x', undefined),
    ]
    expect(shape(endedGroups(tasks, 'x', now))).toEqual([
      ['This chat', 'Today', ['late', 'early']],
      [undefined, 'Yesterday', ['yesterday']],
      [undefined, 'Sun, Dec 27', ['older']],
      ['Other chats', 'Today', ['there']],
    ])
    // With no chat open there is no other one.
    expect(shape(endedGroups(tasks, null, now))[0]).toEqual([
      undefined,
      'Today',
      ['late', 'there', 'early'],
    ])
  })

  it('shows the newest of many, and the rest when asked', () => {
    const tasks = Array.from({ length: 40 }, (_, n) => task(`t${n}`, 'x', now - n * 1000))
    const [group] = endedGroups(tasks, 'x', now)
    expect(group!.tasks).toHaveLength(FIRST_ROWS)
    expect(group!.more).toBe(40 - FIRST_ROWS)
    expect(endedGroups(tasks, 'x', now, new Set([group!.key]))[0]!.tasks).toHaveLength(40)
  })

  it('names a day of another year with its year', () => {
    const last = task('last', 'x', new Date(2025, 11, 18, 12).getTime())
    expect(endedGroups([last], 'x', now)[0]!.day).toBe('Thu, Dec 18 2025')
  })
})
