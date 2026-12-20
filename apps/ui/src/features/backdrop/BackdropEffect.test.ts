// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { ditherPixels } from './BackdropEffect'

/** A 16 x 16 picture: the left half deep navy, the right half magenta. */
function picture() {
  const cols = 16
  const pixels = new Uint8ClampedArray(cols * cols * 4)
  for (let y = 0; y < cols; y++)
    for (let x = 0; x < cols; x++)
      pixels.set(x < 8 ? [22, 29, 54, 255] : [200, 97, 172, 255], (y * cols + x) * 4)
  return { pixels, cols }
}

describe('the dither effect', () => {
  it('leaves the darkest part of the picture exactly as it is', () => {
    const { pixels, cols } = picture()
    ditherPixels(pixels, cols)
    for (let y = 0; y < cols; y++)
      for (let x = 0; x < 8; x++)
        expect(Array.from(pixels.subarray((y * cols + x) * 4, (y * cols + x) * 4 + 3))).toEqual([
          22, 29, 54,
        ])
  })

  it('keeps the light part on average and in its own hue, adding no saturation', () => {
    const { pixels, cols } = picture()
    ditherPixels(pixels, cols)
    const sum = [0, 0, 0]
    let n = 0
    for (let y = 0; y < cols; y++)
      for (let x = 8; x < cols; x++) {
        const o = (y * cols + x) * 4
        // Each cell lies on the line from the ground to the colour: the same hue, never more saturated.
        const t = (pixels[o]! - 22) / (200 - 22)
        expect(Math.abs(pixels[o + 1]! - (29 + (97 - 29) * t))).toBeLessThan(2)
        expect(Math.abs(pixels[o + 2]! - (54 + (172 - 54) * t))).toBeLessThan(2)
        for (let c = 0; c < 3; c++) sum[c]! += pixels[o + c]!
        n += 1
      }
    expect(Math.abs(sum[0]! / n - 200)).toBeLessThan(16)
    expect(Math.abs(sum[2]! / n - 172)).toBeLessThan(16)
  })
})
