import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LatestWrite } from './latest-write.js'

const full = () => Object.assign(new Error('database or disk is full'), { errcode: 13 })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup() {
  const saved: string[] = []
  const logs: string[] = []
  const state = { problem: undefined as (() => Error) | undefined }
  const latest = new LatestWrite<string>({
    name: 'the list',
    write: (value) => {
      if (state.problem) throw state.problem()
      saved.push(value)
    },
    onLog: (message) => logs.push(message),
  })
  return { latest, saved, logs, state }
}

it('writes the newest value once there is space, and says once that it waits', () => {
  const { latest, saved, logs, state } = setup()
  state.problem = full
  latest.write('one')
  latest.write('two')
  vi.advanceTimersByTime(3_000)
  expect(saved).toEqual([])
  expect(logs).toHaveLength(1)
  state.problem = undefined
  vi.advanceTimersByTime(1_000)
  expect(saved).toEqual(['two'])
  expect(vi.getTimerCount()).toBe(0)
})

it('lets a later value take the place of one that waits', () => {
  const { latest, saved, state } = setup()
  state.problem = full
  latest.write('one')
  state.problem = undefined
  latest.write('two')
  vi.advanceTimersByTime(3_000)
  expect(saved).toEqual(['two'])
})

it('hands on any other failure, but never out of a later try', () => {
  const { latest, logs, state } = setup()
  state.problem = () => new Error('constraint failed')
  expect(() => latest.write('one')).toThrow('constraint failed')
  state.problem = full
  latest.write('two')
  state.problem = () => new Error('constraint failed')
  vi.advanceTimersByTime(1_000)
  expect(logs.at(-1)).toContain('constraint failed')
  expect(vi.getTimerCount()).toBe(0)
})

it('tries once more as it closes, and never after', () => {
  const { latest, saved, state } = setup()
  state.problem = full
  latest.write('one')
  state.problem = undefined
  latest.close()
  expect(saved).toEqual(['one'])
  state.problem = full
  latest.write('two')
  expect(vi.getTimerCount()).toBe(0)
})
