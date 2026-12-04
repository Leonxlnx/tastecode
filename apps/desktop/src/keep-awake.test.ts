import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createKeepAwake,
  KEEP_AWAKE_MAX_UNCHANGED_MS,
  KEEP_AWAKE_RELEASE_GRACE_MS,
} from './keep-awake.js'

function fakeBlocker() {
  let next = 1
  const started = new Set<number>()
  return {
    started,
    start: vi.fn((_type: 'prevent-app-suspension' | 'prevent-display-sleep') => {
      const id = next++
      started.add(id)
      return id
    }),
    stop: vi.fn((id: number) => started.delete(id)),
    isStarted: vi.fn((id: number) => started.has(id)),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('keep awake', () => {
  it('takes one app-suspension block for any number of running chats', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(0)
    expect(blocker.start).not.toHaveBeenCalled()
    keepAwake.update(1)
    keepAwake.update(2)
    expect(blocker.start).toHaveBeenCalledOnce()
    expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension')
    expect(blocker.started.size).toBe(1)
  })

  it('releases the block only after the grace once no chat runs', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS - 1)
    expect(blocker.stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(1)
    expect(blocker.started.size).toBe(0)
  })

  it('keeps the same block when a chat starts again inside the grace', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS - 1_000)
    keepAwake.update(1)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS)
    expect(blocker.stop).not.toHaveBeenCalled()
    expect(blocker.start).toHaveBeenCalledOnce()

    // The grace starts over from the next time nothing runs.
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS - 1)
    expect(blocker.stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(blocker.stop).toHaveBeenCalledOnce()
  })

  it('does not extend the grace when an idle count repeats', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS / 2)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS / 2)
    expect(blocker.stop).toHaveBeenCalledOnce()
  })

  it('stops counting a page that is gone unless a new page reports running chats', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(2)
    keepAwake.pageGone()
    // A reloaded page reports the chats the server still runs.
    vi.advanceTimersByTime(5_000)
    keepAwake.update(2)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS)
    expect(blocker.stop).not.toHaveBeenCalled()

    keepAwake.pageGone()
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS)
    expect(blocker.stop).toHaveBeenCalledOnce()
    expect(blocker.start).toHaveBeenCalledOnce()
  })

  it('releases a count stuck above zero after two hours and takes it again on the next change', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    vi.advanceTimersByTime(KEEP_AWAKE_MAX_UNCHANGED_MS - 60_000)
    // Any status change starts the two hours over.
    keepAwake.update(2)
    vi.advanceTimersByTime(KEEP_AWAKE_MAX_UNCHANGED_MS - 1)
    expect(blocker.stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(1)
    expect(blocker.started.size).toBe(0)

    keepAwake.update(1)
    expect(blocker.start).toHaveBeenCalledTimes(2)
    expect(blocker.started.size).toBe(1)
    keepAwake.update(0)
    vi.advanceTimersByTime(KEEP_AWAKE_RELEASE_GRACE_MS)
    expect(blocker.started.size).toBe(0)
    // Nothing left that could stop or start a block later.
    vi.advanceTimersByTime(KEEP_AWAKE_MAX_UNCHANGED_MS * 2)
    expect(blocker.stop).toHaveBeenCalledTimes(2)
    expect(blocker.start).toHaveBeenCalledTimes(2)
  })

  it('releases at once on quit, also inside the grace, and ignores later reports', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    keepAwake.update(0)
    keepAwake.dispose()
    expect(blocker.stop).toHaveBeenCalledOnce()
    keepAwake.update(3)
    vi.advanceTimersByTime(KEEP_AWAKE_MAX_UNCHANGED_MS)
    expect(blocker.start).toHaveBeenCalledOnce()
    expect(blocker.stop).toHaveBeenCalledOnce()
  })

  it('does not stop a block the system no longer holds', () => {
    const blocker = fakeBlocker()
    const keepAwake = createKeepAwake(blocker)
    keepAwake.update(1)
    blocker.started.clear()
    keepAwake.dispose()
    expect(blocker.stop).not.toHaveBeenCalled()
    createKeepAwake(blocker).dispose()
    expect(blocker.isStarted).toHaveBeenCalledOnce()
  })
})
