import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadAhead } from './ahead'

let idle: (() => void)[] = []
const calm = async () => {
  for (const one of idle.splice(0)) one()
  await Promise.resolve()
  await Promise.resolve()
}
beforeEach(() => {
  idle = []
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', (one: () => void) => idle.push(one))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('loads one part after another, each only while nothing else is to do', async () => {
  const parts = [
    vi.fn(async () => {}),
    vi.fn(async () => {
      throw new Error('offline')
    }),
    vi.fn(async () => {}),
  ]
  loadAhead(parts, 100)
  expect(idle).toHaveLength(0)
  vi.advanceTimersByTime(100)
  expect(parts[0]).not.toHaveBeenCalled()
  await calm()
  expect(parts.map((one) => one.mock.calls.length)).toEqual([1, 0, 0])
  await calm()
  // One that fails doesn't keep the next from coming.
  await calm()
  expect(parts.map((one) => one.mock.calls.length)).toEqual([1, 1, 1])
  await calm()
  expect(idle).toHaveLength(0)
})

it('stops with its window', async () => {
  const part = vi.fn(async () => {})
  loadAhead([part], 100)()
  vi.advanceTimersByTime(100)
  await calm()
  const other = vi.fn(async () => {})
  const stop = loadAhead([other], 100)
  vi.advanceTimersByTime(100)
  stop()
  await calm()
  expect(part).not.toHaveBeenCalled()
  expect(other).not.toHaveBeenCalled()
})
