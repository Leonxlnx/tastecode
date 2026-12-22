import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  across,
  along,
  ORDER,
  paintBand,
  runner,
  running,
  RUN_STILL,
  wayOf,
  type PaintBand,
} from './paint'
import { bandSteps, INK, STEPS, toLab, type HomeColours, type Rgb, type Tone } from './palette'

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

/** Every palette there is, dark and light, as the page's styles have them. */
const CSS = readFileSync(new URL('../../styles/features/home.css', import.meta.url), 'utf8')
const THEMES = [...CSS.matchAll(/([^{}]*\[data-home='(\w+)'\]) \{([^}]*--home-1[^}]*)\}/g)].map(
  ([, selector, name, body]) => {
    const [a, b, c, d, e, light] = [...body!.matchAll(/#[\da-f]{6}/g)].map(
      ([hex]) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb,
    )
    const pale = selector!.includes("data-theme='light'")
    const colours = {
      name: `${name} ${pale ? 'light' : 'dark'}`,
      ground: pale ? LIGHT.ground : DARK.ground,
      bands: [a!, b!, c!, d!, e!],
      light: light!,
    }
    return pale
      ? ([colours, [22, 12, 32] as Rgb, INK.light] as const)
      : ([colours, [255, 255, 255] as Rgb, INK.dark] as const)
  },
)
const TONES: readonly Tone[] = ['start', 'rest', 'running', 'news', 'waiting']

describe('a band’s colours', () => {
  it('are there for every palette, dark and light', () => {
    expect(THEMES).toHaveLength(14)
  })

  it('go one way: lighter on dark, deeper on light', () => {
    for (const tone of ['bare', ...TONES] as const)
      for (let index = 0; index < 5; index++) {
        const dark = bandSteps(DARK, index, tone).map(lightness)
        const light = bandSteps(LIGHT, index, tone).map(lightness)
        expect(dark).toHaveLength(STEPS + 1)
        for (let step = 1; step <= STEPS; step++) {
          expect(dark[step]!).toBeGreaterThan(dark[step - 1]! - 0.004)
          expect(light[step]!).toBeLessThan(light[step - 1]! + 0.004)
        }
      }
  })

  it('carry their words: 4.5 to 1 and more on every flat colour, also under the pointer', () => {
    for (const [colours, ink, how] of THEMES)
      for (const tone of TONES)
        for (let index = 0; index < 5; index++) {
          const rest = bandSteps(colours, index, tone)[0]!
          const wants = tone === 'news' || tone === 'waiting'
          const strength = wants ? 1 : how.title[index]!
          const small = tone === 'waiting' ? how.loud : how.small
          const name = `${colours.name} ${tone} ${index}`
          expect(contrast(over(ink, strength * small, rest), rest), name).toBeGreaterThan(4.5)
          const lit = bandSteps(colours, index, tone, true)[0]!
          expect(contrast(over(ink, small, lit), lit), name).toBeGreaterThan(4.5)
        }
  })

  it('are told apart where they are only flat, and from the page', () => {
    for (const [colours] of THEMES) {
      const flats = Array.from({ length: 5 }, (_, index) => bandSteps(colours, index)[0]!)
      flats
        .slice(1)
        .forEach((flat, i) =>
          expect(contrast(flats[i]!, flat), `${colours.name} ${i}`).toBeGreaterThan(1.08),
        )
      expect(contrast(flats.at(-1)!, colours.ground), colours.name).toBeGreaterThan(1.08)
    }
  })

  it('have one tone nothing else has: a chat that waits for you', () => {
    for (const [colours] of THEMES)
      for (let index = 0; index < 5; index++) {
        const [news, waiting] = (['news', 'waiting'] as const).map(
          (tone) => bandSteps(colours, index, tone)[0]!,
        )
        expect(contrast(news!, waiting!), `${colours.name} ${index}`).toBeGreaterThan(1.2)
      }
  })

  it('leave nothing of a colour on the page where an arc has none of its own', () => {
    for (const [colours] of THEMES)
      expect(contrast(bandSteps(colours, 1, 'bare')[0]!, colours.ground)).toBeLessThan(1.02)
  })
})

describe('the light in a band', () => {
  const steps = bandSteps(DARK, 1)
  const band: PaintBand = {
    inner: 280,
    outer: 440,
    innerX: 280,
    outerX: 440,
    peak: 8,
    steps,
    below: 300,
    cell: 4,
  }
  const picture = paintBand(band)
  const stepsOf = ({ pixels }: { pixels: Uint8ClampedArray }) =>
    Array.from({ length: pixels.length / 4 }, (_, i) =>
      pixels[i * 4 + 3]
        ? steps.findIndex((one) => one.every((v, k) => v === pixels[i * 4 + k]))
        : null,
    )
  const drawn = stepsOf(picture)
  const stepAt = (x: number, y: number): number | null => {
    const column = Math.floor(x / band.cell)
    const row = picture.over + Math.floor(-y / band.cell)
    return drawn[row * picture.columns + column] ?? null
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

  it('has only the band’s own colours, so an edge has no specks', () => {
    expect(drawn.every((step) => step === null || step >= 0)).toBe(true)
  })

  it('begins with the flat colour where the words end', () => {
    for (let y = 284; y < 436; y += 4) expect(stepAt(2, y)).toBe(0)
  })

  it('falls off across the band alike all along the bend', () => {
    for (const p of [0.5, 0.7, 0.9]) {
      const angle = (p * Math.PI) / 2
      const lit = (v: number) => {
        const d = band.inner + v * (band.outer - band.inner)
        const way = along(wayOf(d * Math.sin(angle), d * Math.cos(angle)))
        return mean(p, v) / band.peak / way
      }
      for (const v of [0.15, 0.4, 0.65, 0.9]) expect(Math.abs(lit(v) - across(v))).toBeLessThan(0.1)
    }
  })

  it('keeps to a band that is thinner beside the box than over it', () => {
    const thin = paintBand({ ...band, innerX: 100, outerX: 140 })
    expect(thin.columns).toBe(35)
    expect(thin.over).toBe(110)
    const at = (x: number, y: number) =>
      thin.pixels[((thin.over + Math.floor(-y / 4)) * thin.columns + Math.floor(x / 4)) * 4 + 3]
    expect(at(120, -100)).toBe(255)
    expect(at(60, -100)).toBe(0)
    expect(at(2, 360)).toBe(255)
  })

  it('gathers in no corner: the smallest bend is still dim where it begins', () => {
    const corner = along(wayOf(51, 51))
    expect(corner).toBeLessThan(0.4)
    expect(along(wayOf(72, -80))).toBeGreaterThan(corner * 2)
  })

  it('fades towards the page’s foot', () => {
    expect(along(0)).toBe(0)
    expect(along(0.62)).toBeCloseTo(1, 5)
    expect(along(1.2)).toBeLessThan(0.9)
    expect(along(1.8)).toBeLessThan(along(1.2))
  })

  it('runs along a working band with a sharp front and a tail behind it', () => {
    expect(running(0.6, 0.6)).toBe(1)
    expect(running(0.7, 0.6)).toBe(0)
    expect(running(0.4, 0.6)).toBeGreaterThan(0.2)
    expect(running(0.1, 0.6)).toBe(0)
  })

  it('comes up out of the flat colour, wherever its head is', () => {
    for (let head = -0.1; head < 1; head += 0.05) {
      expect(running(0, head)).toBe(0)
      expect(running(0.03, head)).toBeLessThan(0.05)
    }
  })

  it('draws a moment of it the same way, all at once or one after the other', () => {
    const pictureAt = runner(band)
    const first = pictureAt(0.2)
    const still = pictureAt(RUN_STILL)
    expect(still.pixels).toEqual(paintBand(band, RUN_STILL).pixels)
    expect(first.pixels).not.toEqual(still.pixels)
    // Its light is brighter than any a band at rest has.
    const top = Math.max(...stepsOf(still).map((step) => step ?? 0))
    expect(top).toBeGreaterThan(Math.max(...drawn.map((step) => step ?? 0)))
  })
})
