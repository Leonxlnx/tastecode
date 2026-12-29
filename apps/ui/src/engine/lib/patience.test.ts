import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAST_LOOK_MS, patience } from './patience.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('patience', () => {
  it('gives up after its time, and not once it was called off', () => {
    const giveUp = vi.fn()
    patience(12_000, giveUp)
    vi.advanceTimersByTime(11_999)
    expect(giveUp).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(giveUp).toHaveBeenCalledTimes(1)

    const other = vi.fn()
    const stop = patience(12_000, other)
    vi.advanceTimersByTime(6_000)
    stop()
    vi.advanceTimersByTime(60_000)
    expect(other).not.toHaveBeenCalled()
  })

  it('does not count the time in which the window stood still', () => {
    const real = performance.now.bind(performance)
    let slept = 0
    vi.spyOn(performance, 'now').mockImplementation(() => real() + slept)
    const giveUp = vi.fn()
    patience(20_000, giveUp)
    vi.advanceTimersByTime(4_000)
    // An hour of sleep: the timer runs out as the computer wakes.
    slept = 60 * 60_000
    vi.advanceTimersByTime(15_999)
    expect(giveUp).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(giveUp).toHaveBeenCalledTimes(1)
  })

  it('looks once more when its last stretch ends late, so that a waiting answer is read', () => {
    const real = performance.now.bind(performance)
    let late = 0
    vi.spyOn(performance, 'now').mockImplementation(() => real() + late)
    const giveUp = vi.fn()
    patience(3_000, giveUp)
    vi.advanceTimersByTime(2_000)
    late = 30_000
    vi.advanceTimersByTime(1_000)
    expect(giveUp).not.toHaveBeenCalled()
    vi.advanceTimersByTime(LAST_LOOK_MS)
    expect(giveUp).toHaveBeenCalledTimes(1)
  })
})
