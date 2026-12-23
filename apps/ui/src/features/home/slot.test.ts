import { describe, expect, it } from 'vitest'
import { bandOf, keepBand } from './slot'

describe('the band a chat goes on with', () => {
  it('is the one it was opened from, counted from the chat box', () => {
    keepBand('from-the-third', 2)
    expect(bandOf('from-the-third')).toBe(3)
    keepBand('from-a-sixth', 5)
    expect(bandOf('from-a-sixth')).toBe(1)
  })

  it('is the same each time for a chat never opened from one, and not the same for all', () => {
    const names = Array.from({ length: 40 }, (_, i) => `chat-${i}`)
    const bands = names.map(bandOf)
    expect(names.map(bandOf)).toEqual(bands)
    expect(new Set(bands)).toEqual(new Set([1, 2, 3, 4, 5]))
  })
})
