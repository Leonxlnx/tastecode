// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { perChat } from './per-chat'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('asks what is typed onto the disk within a second, not with every key', () => {
  vi.useFakeTimers()
  const keepStorage = vi.fn<() => void>()
  vi.stubGlobal('harness', { keepStorage })
  const { write } = perChat<{ at: number }>('test.drafts', () => null, 10)
  write({ one: { at: 1 } })
  vi.advanceTimersByTime(600)
  write({ one: { at: 2 } })
  expect(keepStorage).not.toHaveBeenCalled()
  vi.advanceTimersByTime(400)
  expect(keepStorage).toHaveBeenCalledOnce()
  // An emptied one too: the words of a sent message would be back in the box.
  write({})
  vi.advanceTimersByTime(1_000)
  expect(keepStorage).toHaveBeenCalledTimes(2)
})
