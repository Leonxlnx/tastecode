import { describe, expect, it } from 'vitest'
import { FieldEngine, groundSign, type DitherTexture, type Look } from './field'

/** A stand-in 2D canvas that keeps the last frame the dither renderer put. */
function surface() {
  let frame: ImageData | null = null
  const ctx = {
    createImageData: (w: number, h: number) =>
      ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) as ImageData,
    putImageData: (image: ImageData) => {
      frame = image
    },
  }
  const el = { width: 0, height: 0, getContext: () => ctx }
  return { el: el as unknown as OffscreenCanvas, frame: () => frame }
}

const LOOK: Look = {
  variant: 'streaks',
  palette: 'ember',
  focus: [0.5, 0.5],
  gain: 1.6,
  speed: 0.6,
  seed: 3.7,
  full: true,
  spot: [0.5, 0.5, 1],
}

/** One frame of `look` on a 64 x 40 field of 4 px cells, as [r, g, b] per cell. */
function drawOnce(look: Look, texture: DitherTexture = 'dither') {
  const s = surface()
  const engine = FieldEngine.create(s.el, texture, look, { frame: () => {} })
  expect(engine).not.toBeNull()
  engine!.resize({ width: 256, height: 160, dpr: 1, cell: 4 })
  engine!.dispose()
  const frame = s.frame()
  expect(frame).not.toBeNull()
  const cells: [number, number, number][] = []
  for (let o = 0; o < frame!.data.length; o += 4)
    cells.push([frame!.data[o]!, frame!.data[o + 1]!, frame!.data[o + 2]!])
  return cells
}

describe('the light field on TasteCode’s light card', () => {
  it('leaves unlit cells exactly the card’s white and draws the colour below it', () => {
    const cells = drawOnce({ ...LOOK, ground: 'light' })
    const white = cells.filter(([r, g, b]) => r === 255 && g === 255 && b === 255)
    const lit = cells.filter(([r, g, b]) => r !== 255 || g !== 255 || b !== 255)
    expect(white.length).toBeGreaterThan(0)
    expect(lit.length).toBeGreaterThan(0)
    // Ember on white: warm, red above green above blue, and never brighter than the card.
    for (const [r, g, b] of lit) {
      expect(r).toBeGreaterThanOrEqual(g)
      expect(g).toBeGreaterThanOrEqual(b)
    }
  })

  it('still draws Sable’s light above its dark stage without a ground', () => {
    const cells = drawOnce(LOOK)
    const ground = cells.filter(([r, g, b]) => r === 12 && g === 12 && b === 14)
    const lit = cells.filter(([r, g, b]) => r > 12 || g > 12 || b > 14)
    expect(ground.length).toBeGreaterThan(0)
    expect(lit.length).toBeGreaterThan(0)
  })

  it('keeps the mono palette in the interface’s greys', () => {
    for (const [r, g, b] of drawOnce({ ...LOOK, palette: 'mono', ground: 'light' })) {
      expect(Math.abs(r - g)).toBeLessThanOrEqual(2)
      expect(Math.abs(g - b)).toBeLessThanOrEqual(8)
    }
  })

  it('reads the direction from the ground: up from dark, down from light', () => {
    expect(groundSign(new Float32Array([0.05, 0.05, 0.05]))).toBe(1)
    expect(groundSign(new Float32Array([1, 1, 1]))).toBe(-1)
  })
})
