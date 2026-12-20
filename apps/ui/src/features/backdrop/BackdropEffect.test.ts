// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { ditherPixels } from './BackdropEffect'

/** A 32 x 32 picture: the left half deep navy, the right half magenta. */
function picture() {
  const cols = 32
  const pixels = new Uint8ClampedArray(cols * cols * 4)
  for (let y = 0; y < cols; y++)
    for (let x = 0; x < cols; x++)
      pixels.set(x < 16 ? [22, 29, 54, 255] : [200, 97, 172, 255], (y * cols + x) * 4)
  return { pixels, cols }
}
const at = (p: Uint8ClampedArray, cols: number, x: number, y: number) =>
  Array.from(p.subarray((y * cols + x) * 4, (y * cols + x) * 4 + 3))

describe('the dither effect', () => {
  it('keeps flat areas flat and the darks dark, with no dots in them', () => {
    const { pixels, cols } = picture()
    ditherPixels(pixels, cols)
    const dark = at(pixels, cols, 2, 2)
    for (let y = 0; y < cols; y++)
      for (let x = 0; x < 10; x++) expect(at(pixels, cols, x, y)).toEqual(dark)
    expect(Math.max(...dark)).toBeLessThan(40)
  })

  it('gives a flat light area one colour of its own hue, capped below white', () => {
    const { pixels, cols } = picture()
    ditherPixels(pixels, cols, 0.72)
    const light = at(pixels, cols, 28, 28)
    for (let y = 0; y < cols; y++)
      for (let x = 22; x < cols; x++) expect(at(pixels, cols, x, y)).toEqual(light)
    // Magenta stays magenta: red and blue over green.
    expect(light[0]!).toBeGreaterThan(light[1]!)
    expect(light[2]!).toBeGreaterThan(light[1]!)
    expect(Math.max(...light)).toBeLessThan(250)
  })
})
