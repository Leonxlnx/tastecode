import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  across,
  along,
  drift,
  ORDER,
  paintBand,
  runner,
  running,
  RUN_STILL,
  wayOf,
  type PaintBand,
} from './paint'
import {
  bandSteps,
  INK,
  inkOf,
  rampOf,
  spreadOf,
  STEPS,
  toLab,
  type HomeColours,
  type Rgb,
  type Tone,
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
const chroma = (colour: Rgb) => Math.hypot(toLab(colour)[1], toLab(colour)[2])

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
    return [colours, inkOf(colours), pale ? INK.light : INK.dark] as const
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

  it('can still be read while the page steps back for what is typed', () => {
    const shares = (name: string) =>
      [...CSS.matchAll(new RegExp(`${name}: ([\\d.]+);`, 'g'))].map(([, share]) => Number(share))
    const [veil] = shares('--f-veil')
    const [dark, light] = shares('--f-back')
    for (const [colours, ink, how] of THEMES)
      for (const tone of ['rest', 'news', 'running', 'start'] as const)
        for (let index = 0; index < 5; index++) {
          const band = over(colours.ground, veil!, bandSteps(colours, index, tone)[0]!)
          const strength =
            (tone === 'news' ? 1 : how.title[index]!) * (how === INK.dark ? dark! : light!)
          const name = `${colours.name} ${tone} ${index}`
          expect(contrast(over(ink, strength, band), band), name).toBeGreaterThan(4.5)
          expect(contrast(over(ink, strength * how.small, band), band), name).toBeGreaterThan(3.9)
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

  it('keep their colour where they are lighter or stand back: none looks dusty', () => {
    for (const [colours] of THEMES)
      for (let index = 0; index < 5; index++) {
        const flat = (tone: Tone, lit = false) => chroma(bandSteps(colours, index, tone, lit)[0]!)
        const name = `${colours.name} ${index}`
        // Near white there is less colour to be had.
        const least = name.includes('light') ? 0.45 : 0.72
        expect(flat('start'), name).toBeGreaterThan(flat('rest') * least)
        for (const tone of ['running', 'news'] as const)
          expect(flat(tone), `${name} ${tone}`).toBeGreaterThan(flat('rest') * 0.98)
        expect(flat('rest', true), name).toBeGreaterThan(flat('rest') * 0.98)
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

  it('write with white on dark, and on light with a near black of their own', () => {
    for (const [{ name }, ink] of THEMES)
      if (name.endsWith('dark')) expect(ink, name).toEqual([255, 255, 255])
      else expect(lightness(ink), name).toBeLessThan(0.24)
  })

  it('never darken a light page: its deepest cell is a colour, not a stain', () => {
    for (const [colours] of THEMES.filter(([{ name }]) => name.endsWith('light')))
      for (let index = 0; index < 5; index++)
        expect(
          lightness(bandSteps(colours, index, 'news').at(-1)!),
          `${colours.name} ${index}`,
        ).toBeGreaterThan(0.45)
  })

  it('begin a level part a little nearer to the page than it ends', () => {
    const flat: Rgb = [110, 20, 160]
    expect(rampOf(flat, [0, 0, 0], 800)).toBe(
      'linear-gradient(90deg, rgb(100 18 146), rgb(110 20 160) 800px)',
    )
  })

  it('are spread over more arcs than there are colours, the ends staying as they are', () => {
    expect(spreadOf(DARK, 4)).toBe(DARK)
    const { bands } = spreadOf(DARK, 7)
    expect(bands).toHaveLength(7)
    for (const [from, to] of [
      [0, 0],
      [6, 4],
    ] as const)
      bands[from]!.forEach((v, k) =>
        expect(Math.abs(v - DARK.bands[to]![k]!)).toBeLessThanOrEqual(1),
      )
    expect(new Set(bands.map(String)).size).toBe(7)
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
    peak: 12,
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
  const stepAt = (x: number, y: number, from = drawn): number | null => {
    const column = Math.floor(x / band.cell)
    const row = picture.over + Math.floor(-y / band.cell)
    return from[row * picture.columns + column] ?? null
  }
  /** The mean step around a place given by its way along the bend and across the band. */
  const mean = (p: number, v: number, from = drawn) => {
    const d = band.inner + v * (band.outer - band.inner)
    let sum = 0
    let count = 0
    for (let i = -4; i < 4; i++)
      for (let j = -4; j < 4; j++) {
        const angle = (p * Math.PI) / 2
        const step = stepAt(d * Math.sin(angle) + i * 4, d * Math.cos(angle) + j * 4, from)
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

  it('begins with the flat colour where the words end, along no straight line', () => {
    for (let y = 284; y < 436; y += 4) expect(stepAt(2, y)).toBe(0)
    // Where the first lit cell of each row is: they are not one under the other.
    const firsts = []
    for (let y = 290; y < 400; y += 4)
      for (let x = 2; x < 300; x += 4)
        if ((stepAt(x, y) ?? 0) > 0) {
          firsts.push(x)
          break
        }
    expect(new Set(firsts).size).toBeGreaterThan(firsts.length / 3)
  })

  it('falls off across the band alike all along the bend', () => {
    for (const p of [0.5, 0.7, 0.9]) {
      const angle = (p * Math.PI) / 2
      const lit = (v: number) => {
        const d = band.inner + v * (band.outer - band.inner)
        const way = along(wayOf(d * Math.sin(angle), d * Math.cos(angle)))
        return mean(p, v) / band.peak / way
      }
      for (const v of [0.15, 0.4, 0.65, 0.9])
        expect(Math.abs(lit(v) - across(v))).toBeLessThan(0.14)
    }
  })

  it('mixes more than two steps where it is full, so its cells are seen in every tone', () => {
    const angle = 0.6 * (Math.PI / 2)
    const seen = new Set<number | null>()
    for (let i = -4; i < 4; i++)
      for (let j = -4; j < 4; j++)
        seen.add(stepAt(310 * Math.sin(angle) + i * 4, 310 * Math.cos(angle) + j * 4))
    expect(seen.size).toBeGreaterThanOrEqual(4)
  })

  it('has no pattern in its unevenness that could be seen as a stripe', () => {
    const line = Array.from({ length: 200 }, (_, i) => drift(i / 7.3, 0.4))
    expect(Math.max(...line)).toBeLessThanOrEqual(1)
    expect(Math.min(...line)).toBeGreaterThanOrEqual(-1)
    line.slice(1).forEach((v, i) => expect(Math.abs(v - line[i]!)).toBeLessThan(0.45))
    expect(drift(3.2, 5.1)).toBe(drift(3.2, 5.1))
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

  it('runs along a working band as a soft swell, that has no front', () => {
    expect(running(0.6, 0.6)).toBe(1)
    let last = running(0.05, 0.6)
    for (let p = 0.05; p < 1.4; p += 0.01) {
      const now = running(p, 0.6)
      expect(Math.abs(now - last)).toBeLessThan(0.08)
      last = now
    }
    expect(running(1.3, 0.6)).toBe(0)
  })

  it('comes up out of the flat colour, wherever its head is', () => {
    for (let head = -0.1; head < 1; head += 0.05) {
      expect(running(0, head)).toBe(0)
      expect(running(0.09, head)).toBeLessThan(0.05)
    }
  })

  it('draws a moment of it the same way, all at once or one after the other', () => {
    const pictureAt = runner(band)
    const first = pictureAt(1.1)
    const still = pictureAt(RUN_STILL)
    expect(still.pixels).toEqual(paintBand(band, RUN_STILL).pixels)
    expect(first.pixels).not.toEqual(still.pixels)
  })

  it('is seen where it is: brighter there than a band at rest, darker away from it', () => {
    const moment = stepsOf(paintBand(band, RUN_STILL))
    for (const v of [0.3, 0.5, 0.7])
      expect(mean(RUN_STILL, v, moment)).toBeGreaterThan(mean(RUN_STILL, v) + 1.5)
    const gone = stepsOf(paintBand(band, 1.6))
    expect(mean(RUN_STILL, 0.3, gone)).toBeLessThan(mean(RUN_STILL, 0.3))
  })
})
