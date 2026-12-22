import { describe, expect, it } from 'vitest'
import { across, along, ORDER, paintBand, wayOf, type PaintBand } from './paint'
import {
  bandSteps,
  INK,
  LIT,
  RAISED,
  REST,
  STEPS,
  toLab,
  type HomeColours,
  type Rgb,
} from './palette'

const DARK: HomeColours = {
  ground: [16, 16, 17],
  bands: [
    [229, 87, 176],
    [168, 84, 220],
    [118, 96, 230],
    [90, 98, 220],
    [74, 92, 196],
  ],
  light: [255, 240, 250],
}
const LIGHT: HomeColours = {
  ground: [255, 255, 255],
  bands: [
    [221, 63, 156],
    [160, 68, 220],
    [106, 75, 224],
    [63, 102, 226],
    [47, 120, 216],
  ],
  light: [90, 20, 80],
}

const lightness = (colour: Rgb) => toLab(colour)[0]

/** WCAG's contrast of two colours. */
function contrast(a: Rgb, b: Rgb) {
  const y = (colour: Rgb) => {
    const [r, g, bl] = colour.map((v) => {
      const s = v / 255
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [high, low] = [y(a), y(b)].sort((m, n) => n - m)
  return (high! + 0.05) / (low! + 0.05)
}

const over = (ink: Rgb, share: number, ground: Rgb) =>
  ink.map((v, i) => v * share + ground[i]! * (1 - share)) as unknown as Rgb

describe('a band’s colours', () => {
  it('go one way: lighter on dark, deeper on light', () => {
    for (let index = 0; index < 5; index++) {
      const dark = bandSteps(DARK, index).map(lightness)
      const light = bandSteps(LIGHT, index).map(lightness)
      expect(dark).toHaveLength(STEPS + 1)
      for (let step = 1; step <= STEPS; step++) {
        expect(dark[step]!).toBeGreaterThan(dark[step - 1]! - 0.004)
        expect(light[step]!).toBeLessThan(light[step - 1]! + 0.004)
      }
    }
  })

  it('carry their words: 4.5 to 1 and more on every flat colour', () => {
    for (let index = 0; index < 5; index++) {
      for (const [colours, ink, how] of [
        [DARK, [255, 255, 255], INK.dark],
        [LIGHT, [22, 12, 32], INK.light],
      ] as const) {
        const steps = bandSteps(colours, index)
        const rest = steps[index ? REST : RAISED]!
        const small = how.title[index]! * how.small
        expect(contrast(over(ink, small, rest), rest)).toBeGreaterThan(4.5)
        // At full strength when it wants you, and lit under the pointer.
        const loud = steps[LIT - 1]!
        expect(contrast(over(ink, how.small, loud), loud)).toBeGreaterThan(4.5)
        expect(contrast(ink, steps[LIT]!)).toBeGreaterThan(4.5)
      }
    }
  })
})

describe('the light in a band', () => {
  const steps = bandSteps(DARK, 1)
  const band: PaintBand = {
    inner: 280,
    outer: 440,
    base: REST,
    peak: 9,
    steps,
    below: 300,
    cell: 4,
  }
  const picture = paintBand(band)
  const stepAt = (x: number, y: number): number | null => {
    const column = Math.floor(x / band.cell)
    const row = picture.over + Math.floor(-y / band.cell)
    const o = (row * picture.columns + column) * 4
    if (!picture.pixels[o + 3]) return null
    const rgb = [0, 1, 2].map((k) => picture.pixels[o + k]!)
    return steps.findIndex((one) => one.every((v, k) => v === rgb[k]))
  }
  /** The mean step around a place given by its way along the bend and across the band. */
  const mean = (p: number, v: number) => {
    const d = band.inner + v * (band.outer - band.inner)
    let sum = 0
    let count = 0
    for (let i = -4; i < 4; i++)
      for (let j = -4; j < 4; j++) {
        const angle = (p * Math.PI) / 2
        const step = stepAt(d * Math.sin(angle) + i * 4, d * Math.cos(angle) + j * 4)
        if (step !== null) {
          sum += step
          count++
        }
      }
    return sum / count
  }

  it('has every threshold of the dither once', () => {
    expect(new Set(ORDER).size).toBe(64)
    expect(Math.min(...ORDER)).toBeGreaterThan(0)
    expect(Math.max(...ORDER)).toBeLessThan(1)
  })

  it('covers the band and a cell around it, and nothing else', () => {
    expect(stepAt(20, 300)).not.toBeNull()
    expect(stepAt(20, 438)).not.toBeNull()
    expect(stepAt(20, 200)).toBeNull()
    expect(stepAt(360, -200)).not.toBeNull()
    expect(stepAt(100, -200)).toBeNull()
  })

  it('never goes below the flat colour, so an edge has no specks', () => {
    for (let o = 0; o < picture.pixels.length; o += 4) {
      if (!picture.pixels[o + 3]) continue
      const step = steps.findIndex((one) => one.every((v, k) => v === picture.pixels[o + k]))
      expect(step).toBeGreaterThanOrEqual(REST)
    }
  })

  it('begins with the flat colour where the words end', () => {
    for (let y = 284; y < 436; y += 4) expect(stepAt(2, y)).toBe(REST)
  })

  it('falls off across the band alike all along the bend', () => {
    for (const p of [0.5, 0.7, 0.9]) {
      const angle = (p * Math.PI) / 2
      const lit = (v: number) => {
        const d = band.inner + v * (band.outer - band.inner)
        const way = along(wayOf(d * Math.sin(angle), d * Math.cos(angle)))
        return (mean(p, v) - REST) / (band.peak - REST) / way
      }
      for (const v of [0.15, 0.4, 0.65, 0.9]) expect(Math.abs(lit(v) - across(v))).toBeLessThan(0.1)
    }
  })

  it('gathers in no corner: the smallest bend is still dim where it begins', () => {
    const corner = along(wayOf(51, 51))
    expect(corner).toBeLessThan(0.4)
    expect(along(wayOf(72, -80))).toBeGreaterThan(corner * 2)
  })

  it('fades towards the page’s foot', () => {
    expect(along(0)).toBe(0)
    expect(along(0.62)).toBeCloseTo(1, 5)
    expect(along(1.2)).toBeLessThan(0.7)
    expect(along(1.6)).toBeCloseTo(0.3, 5)
  })
})
