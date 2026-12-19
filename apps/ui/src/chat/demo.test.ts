// @vitest-environment happy-dom
import type { ClientMessage } from '@yolren/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { startDemo, stopDemos } from './demo'

afterEach(() => {
  vi.useRealTimers()
})

it('leaves no timer behind and tells nothing more once the demos are stopped', () => {
  vi.useFakeTimers()
  const heard = vi.fn()
  const send = startDemo(heard)
  send({
    type: 'chat.send',
    chat: 'demo-test',
    parts: [{ text: 'Fix the footer' }],
    setup: {},
  } as unknown as ClientMessage)
  vi.advanceTimersByTime(250)
  expect(heard).toHaveBeenCalled()
  // A turn is playing: its steps and the save wait on timers.
  expect(vi.getTimerCount()).toBeGreaterThan(0)

  stopDemos()
  heard.mockClear()
  vi.runAllTimers()

  expect(vi.getTimerCount()).toBe(0)
  expect(heard).not.toHaveBeenCalled()
  // A demo started after the end (a late import of the chat store) starts nothing.
  startDemo(heard)
  expect(vi.getTimerCount()).toBe(0)
})
