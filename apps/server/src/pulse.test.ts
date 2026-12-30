import { afterEach, describe, expect, it, vi } from 'vitest'
import { PULSE_MESSAGE, startPulse, type Pulse } from './pulse.js'

afterEach(() => vi.useRealTimers())

describe('the pulse the desktop keeps for its crash log', () => {
  it('says at once and every ten seconds how the server is doing, until stopped', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const told: Pulse[] = []
    let work = ['usage history']
    const stop = startPulse(
      () => ({ work, asked: 'thread.open', chats: 3 }),
      (pulse) => told.push(pulse),
    )
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({
      type: PULSE_MESSAGE,
      work: 'usage history',
      asked: 'thread.open',
      chats: 3,
    })
    expect(told[0]!.heapMb).toBeGreaterThan(0)
    expect(told[0]!.heapLimitMb).toBeGreaterThan(told[0]!.heapMb)
    work = Array.from({ length: 50 }, (_, n) => `background work ${n}`)
    vi.advanceTimersByTime(10_000)
    expect(told).toHaveLength(2)
    expect(told[1]!.work.length).toBeLessThanOrEqual(200)
    stop()
    vi.advanceTimersByTime(60_000)
    expect(told).toHaveLength(2)
  })

  it('outlives a channel that is closed', () => {
    const stop = startPulse(
      () => ({ work: [], asked: '', chats: 0 }),
      () => {
        throw new Error('channel closed')
      },
    )
    stop()
  })
})
