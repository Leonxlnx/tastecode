import { contrast, parseColour, toLch } from '@harness/themes'
import { describe, expect, it } from 'vitest'
import { coloursOf } from './picture-colours'

/** So many dots of each colour, 0-255. */
const dots = (...parts: [count: number, r: number, g: number, b: number][]) =>
  new Uint8ClampedArray(
    parts.flatMap(([count, r, g, b]) => Array.from({ length: count }, () => [r, g, b, 255]).flat()),
  )
const hueOf = (colour: string) => toLch(parseColour(colour)!).h

describe('three colours out of a picture', () => {
  it('are its page from what there is most of, and its accent from what is seen first', () => {
    const lake = dots([1800, 40, 80, 120], [120, 250, 140, 40])
    const { base, text, accent } = coloursOf(lake, 'dark')
    expect(hueOf(base)).toBeGreaterThan(200)
    expect(hueOf(base)).toBeLessThan(280)
    expect(hueOf(accent)).toBeGreaterThan(40)
    expect(hueOf(accent)).toBeLessThan(85)
    expect(contrast(parseColour(text)!, parseColour(base)!)).toBeGreaterThan(10)
  })

  it('read by day as well', () => {
    const { base, text, accent } = coloursOf(dots([900, 60, 120, 70], [200, 210, 60, 90]), 'light')
    expect(contrast(parseColour(text)!, parseColour(base)!)).toBeGreaterThan(10)
    expect(contrast(parseColour(accent)!, parseColour(base)!)).toBeGreaterThan(3)
  })

  it('are greys for a picture without a colour', () => {
    const { base, accent } = coloursOf(dots([500, 30, 30, 30], [500, 200, 200, 200]), 'dark')
    for (const colour of [base, accent]) expect(toLch(parseColour(colour)!).c).toBeLessThan(0.01)
  })
})
