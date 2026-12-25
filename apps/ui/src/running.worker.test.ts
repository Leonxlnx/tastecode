// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RunningMessage } from './running.worker'

let pictures = 0
const canvas = {
  width: 16,
  height: 16,
  getContext: () => ({
    setTransform: () => {},
    clearRect: () => pictures++,
    beginPath: () => {},
    arc: () => {},
    fill: () => {},
  }),
} as unknown as OffscreenCanvas

const tell = (data: RunningMessage) => dispatchEvent(new MessageEvent('message', { data }))
const inASecond = () => {
  pictures = 0
  vi.advanceTimersByTime(1000)
  return pictures
}

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'performance'],
  })
  await import('./running.worker')
})
afterEach(() => void vi.useRealTimers())

it('draws a working mark far less often while the window is not in use', () => {
  tell({ type: 'add', id: 1, canvas, color: 'red', kind: 'loop', phase: 0, pace: 1 })
  tell({ type: 'set', id: 1, shown: true })
  expect(inASecond()).toBeGreaterThan(50)

  tell({ type: 'away', away: true })
  vi.advanceTimersByTime(100)
  const slow = inASecond()
  expect(slow).toBeGreaterThan(10)
  expect(slow).toBeLessThanOrEqual(20)

  tell({ type: 'away', away: false })
  expect(inASecond()).toBeGreaterThan(50)

  tell({ type: 'park', id: 1 })
  vi.advanceTimersByTime(100)
  expect(inASecond()).toBe(0)
})
