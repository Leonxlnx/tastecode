// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { ditherPixels } from './BackdropEffect'

describe('the dither effect', () => {
  it('keeps each cell in the picture own colours, on a few steps per channel', () => {
    const cols = 4
    const pixels = new Uint8ClampedArray(cols * 4 * 4)
    for (let i = 0; i < 16; i++) pixels.set([200, 97, 172, 128], i * 4)
    ditherPixels(pixels, cols)
    const steps = new Set<number>()
    for (let i = 0; i < 16; i++) {
      for (let c = 0; c < 3; c++) steps.add(pixels[i * 4 + c]!)
      expect(pixels[i * 4 + 3]).toBe(255)
    }
    for (const v of steps)
      expect(
        Number.isInteger(v / (255 / 7)) || Math.abs(v - Math.round(v / (255 / 7)) * (255 / 7)) < 1,
      ).toBe(true)
    // On average the cells keep the colour (magenta stays magenta).
    const mean = [0, 1, 2].map(
      (c) => [...Array(16).keys()].reduce((s, i) => s + pixels[i * 4 + c]!, 0) / 16,
    )
    expect(Math.abs(mean[0]! - 200)).toBeLessThan(12)
    expect(Math.abs(mean[1]! - 97)).toBeLessThan(12)
    expect(Math.abs(mean[2]! - 172)).toBeLessThan(12)
  })

  it('keeps a dark navy ground dark, so text on it keeps its contrast', () => {
    const pixels = new Uint8ClampedArray(16 * 4)
    for (let i = 0; i < 16; i++) pixels.set([22, 29, 54, 255], i * 4)
    ditherPixels(pixels, 4)
    for (let i = 0; i < 16; i++)
      for (let c = 0; c < 3; c++) expect(pixels[i * 4 + c]).toBeLessThanOrEqual(73)
  })
})
