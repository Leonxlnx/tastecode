import { describe, expect, it } from 'vitest'
import { smooth, spaced, ticks } from './visualChart'

describe('ticks', () => {
  it('picks round steps that cover the values', () => {
    expect(ticks(212, 268)).toEqual([200, 220, 240, 260, 280])
    expect(ticks(0, 27)).toEqual([0, 10, 20, 30])
    expect(ticks(0, 1_280)).toEqual([0, 500, 1000, 1500])
  })

  it('makes an axis for a single value and for nothing usable', () => {
    expect(ticks(5, 5).length).toBeGreaterThan(1)
    expect(ticks(Number.NaN, 1)).toEqual([0, 1])
  })

  it('never makes more than twelve steps', () => {
    expect(ticks(0, 1e-12, 1000).length).toBeLessThanOrEqual(12)
  })
})

describe('spaced', () => {
  it('keeps every label when they fit', () => {
    expect([...spaced(['Mon', 'Tue', 'Wed'], 600)]).toEqual([0, 1, 2])
  })

  it('thins labels that would collide and always keeps the first and the last', () => {
    const labels = Array.from({ length: 60 }, (_, i) => `Day ${i + 1}`)
    const shown = spaced(labels, 400)
    expect(shown.has(0)).toBe(true)
    expect(shown.has(59)).toBe(true)
    expect(shown.size).toBeLessThan(10)
  })
})

describe('smooth', () => {
  it('passes through every point', () => {
    const d = smooth([
      [0, 10],
      [10, 0],
      [20, 5],
    ])
    expect(d.startsWith('M0,10')).toBe(true)
    expect(d).toContain(' 10,0 C')
    expect(d.endsWith(' 20,5')).toBe(true)
  })
})
