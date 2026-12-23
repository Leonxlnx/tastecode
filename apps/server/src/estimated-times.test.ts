import { describe, expect, it } from 'vitest'
import { settleTimes } from './estimated-times.js'

const chat = { createdAt: 1000, updatedAt: 5000 }

describe('dating a saved chat whose provider keeps no times', () => {
  it('spreads a chat read for the first time over its life', () => {
    expect(settleTimes([{}, {}, {}, {}], chat)).toEqual([1000, 2000, 3000, 4000])
  })

  it('keeps every time given before and dates what is new at the last write', () => {
    const stored = [1000, 2000, 3000].map((time) => ({ stored: time }))
    expect(settleTimes([...stored, {}, {}], { createdAt: 1000, updatedAt: 90_000 })).toEqual([
      1000, 2000, 3000, 90_000, 90_000,
    ])
  })

  it('places a turn taken elsewhere between the two of our own around it', () => {
    expect(settleTimes([{ own: 1000 }, {}, {}, { own: 4000 }], chat)).toEqual([
      1000, 2000, 3000, 4000,
    ])
    // Also when they follow each other closely: before the second, never at its time.
    expect(settleTimes([{ own: 1000 }, {}, { own: 1001 }], chat)).toEqual([1000, 1000, 1001])
  })

  it('drops a stored time that contradicts the order of the chat', () => {
    // An earlier reader put this turn, taken before 2000, at the end of the chat's life.
    expect(settleTimes([{ own: 1000 }, { stored: 4900 }, { own: 2000 }], chat)).toEqual([
      1000, 1500, 2000,
    ])
    expect(settleTimes([{ stored: 3000 }, { stored: 1200 }], chat)).toEqual([3000, 5000])
  })
})
