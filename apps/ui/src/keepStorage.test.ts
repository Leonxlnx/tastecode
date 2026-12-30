// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pageStorage } from './engine'
import { keepDraft } from './features/drafts/kept'

const flushed = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('harness', { keepStorage: flushed })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  flushed.mockClear()
  localStorage.clear()
})

it('has a draft on the disk soon after it is typed, not once for every letter', () => {
  for (const words of ['A', 'An', 'And']) keepDraft('c1', words)
  expect(flushed).not.toHaveBeenCalled()
  vi.advanceTimersByTime(2_000)
  expect(flushed).toHaveBeenCalledTimes(1)
  keepDraft('c1', 'And so')
  vi.advanceTimersByTime(2_000)
  expect(flushed).toHaveBeenCalledTimes(2)
})

it('does the same for what the engine keeps: which chats are side chats', () => {
  pageStorage().setItem('tastecode.ui.chatKinds', '[["th-1","side"]]')
  vi.advanceTimersByTime(2_000)
  expect(flushed).toHaveBeenCalledTimes(1)
})
