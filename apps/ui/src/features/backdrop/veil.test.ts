import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Look } from '../../theme'
import { contrastOf, laid, MOST, READABLE, toneOf, veilOf, type Paper, type Rgb } from './veil'

const PAPER: Record<Look, Paper> = {
  dark: { ground: [9, 9, 9], page: [19, 19, 19], text: [230, 230, 231], soft: [162, 162, 166] },
  light: { ground: [243, 244, 246], page: [255, 255, 255], text: [31, 31, 34], soft: [92, 92, 99] },
}
const LOOKS = ['dark', 'light'] as const

const WIDE = 64
/** A picture as its pixels, from what each place is. */
const picture = (at: (x: number, y: number) => Rgb, share = 255) => {
  const pixels = new Uint8ClampedArray(WIDE * WIDE * 4)
  for (let i = 0; i < WIDE * WIDE; i++)
    pixels.set([...at(i % WIDE, Math.floor(i / WIDE)), share], i * 4)
  return pixels
}
/** The same numbers every time. */
const noise = () => {
  let seed = 7
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}
const next = noise()
const any = () => Math.floor(next() * 256)
const PICTURES: Record<string, Uint8ClampedArray> = {
  white: picture(() => [255, 255, 255]),
  black: picture(() => [0, 0, 0]),
  print: picture((x, y) => ((x + y) % 2 ? [0, 0, 0] : [255, 255, 255])),
  confetti: picture(() => [any(), any(), any()]),
  red: picture(() => [255, 0, 0]),
  blue: picture(() => [0, 0, 255]),
  yellow: picture(() => [255, 255, 0]),
  dusk: picture((x, y) => [40 + y * 3, 30 + y, 60 + x / 2]),
}

/** The contrast of `ink` in the worst place but one in 200, through what lies over the picture. */
function worst(pixels: Uint8ClampedArray, ink: Rgb, through: (pixel: Rgb) => Rgb) {
  const all: number[] = []
  for (let i = 0; i < pixels.length; i += 4)
    all.push(contrastOf(ink, through([pixels[i]!, pixels[i + 1]!, pixels[i + 2]!])))
  return all.toSorted((a, b) => a - b)[Math.ceil(all.length * 0.005)]!
}

describe('the veil over a background picture', () => {
  for (const look of LOOKS)
    for (const [name, pixels] of Object.entries(PICTURES))
      it(`keeps the quietest words readable on ${name}, ${look}`, () => {
        const paper = PAPER[look]
        const veil = veilOf(look, toneOf(pixels, WIDE), paper, 0)
        const ground = (pixel: Rgb) => laid(paper.ground, veil.ground, pixel)
        for (const ink of [veil.faint, veil.soft, paper.text]) {
          expect(worst(pixels, ink, ground)).toBeGreaterThanOrEqual(READABLE)
          for (const page of [veil.home, veil.chat])
            expect(
              worst(pixels, ink, (pixel) => laid(paper.page, page, ground(pixel))),
            ).toBeGreaterThanOrEqual(READABLE)
        }
      })

  it('keeps the counts of added and removed lines readable in a chat', () => {
    const css = (name: string) =>
      readFileSync(
        path.join(path.dirname(fileURLToPath(import.meta.url)), '../../styles', name),
        'utf8',
      )
    for (const kind of ['add', 'del']) {
      const share =
        Number(
          css('features/backdrop.css').match(
            new RegExp(
              `--yl-${kind}: color-mix\\(in srgb, rgb\\(var\\(--yl-${kind}-rgb\\)\\) (\\d+)%`,
            ),
          )?.[1] ?? 100,
        ) / 100
      const [light, dark] = [
        ...css('desktop.css').matchAll(new RegExp(`--yl-${kind}-rgb: (\\d+) (\\d+) (\\d+);`, 'g')),
      ].map((found) => found.slice(1).map(Number) as unknown as Rgb)
      for (const look of LOOKS)
        for (const [name, pixels] of Object.entries(PICTURES)) {
          const paper = PAPER[look]
          const veil = veilOf(look, toneOf(pixels, WIDE), paper, 0)
          const ink = laid((look === 'dark' ? dark : light)!, share, paper.text)
          expect(
            worst(pixels, ink, (pixel) =>
              laid(paper.page, veil.chat, laid(paper.ground, veil.ground, pixel)),
            ),
            `${kind} on ${name}, ${look}`,
          ).toBeGreaterThanOrEqual(READABLE)
        }
    }
  })

  it('lets more of a picture through that helps the words than of one that fights them', () => {
    const of = (look: Look, name: string) =>
      veilOf(look, toneOf(PICTURES[name]!, WIDE), PAPER[look], 0).ground
    expect(of('dark', 'black')).toBeLessThan(0.4)
    expect(of('dark', 'white')).toBeGreaterThan(0.6)
    expect(of('light', 'white')).toBeLessThan(0.4)
    expect(of('light', 'black')).toBeGreaterThan(0.6)
    // Dark places of a mostly dark picture may be few: a lamp in the night still counts.
    const lamp = picture((x, y) => (x < 8 && y < 8 ? [255, 255, 255] : [0, 0, 0]))
    expect(veilOf('dark', toneOf(lamp, WIDE), PAPER.dark, 0).ground).toBeGreaterThan(0.6)
  })

  it('goes only further with the person’s own dim, and never closes', () => {
    for (const look of LOOKS)
      for (const pixels of Object.values(PICTURES)) {
        const tone = toneOf(pixels, WIDE)
        let before = veilOf(look, tone, PAPER[look], 0)
        for (const dim of [20, 40, 60, 80, 100]) {
          const veil = veilOf(look, tone, PAPER[look], dim)
          for (const place of ['ground', 'home', 'chat'] as const) {
            expect(veil[place]).toBeGreaterThanOrEqual(before[place])
            expect(veil[place]).toBeLessThanOrEqual(MOST)
          }
          before = veil
        }
        expect(before.ground).toBe(MOST)
      }
  })

  it('is quieter behind words in a chat than on New chat', () => {
    for (const look of LOOKS) {
      const veil = veilOf(look, toneOf(PICTURES['dusk']!, WIDE), PAPER[look], 0)
      expect(veil.chat).toBeGreaterThan(veil.home)
    }
  })

  it('leaves little of a picture’s own print to be read behind words, whatever its light is', () => {
    // Dark grey words on black: light enough for a dark page, and no place to read on.
    const lines = picture((x, y) =>
      y % 8 < 5 && (x * 7 + y * 3) % 5 < 2 ? [150, 150, 150] : [0, 0, 0],
    )
    const still = picture((x, y) => (x + y < WIDE ? [150, 150, 150] : [0, 0, 0]))
    const veil = (pixels: Uint8ClampedArray) =>
      veilOf('dark', toneOf(pixels, WIDE), PAPER.dark, 0).ground
    expect(veil(lines)).toBeGreaterThan(veil(still) + 0.15)
    for (const look of LOOKS)
      expect(
        (1 - veilOf(look, toneOf(PICTURES['print']!, WIDE), PAPER[look], 0).ground) * 255,
      ).toBeLessThan(26)
    // A few leaves in a corner take nothing from all the rest.
    const corner = picture((x, y) =>
      x < 16 && y < 16 && (x + y) % 2 ? [90, 90, 90] : [40, 40, 40],
    )
    expect(toneOf(corner, WIDE).busy).toBe(0)
  })

  it('counts a see-through place as the page it lets through', () => {
    const clear = toneOf(
      picture(() => [255, 255, 255], 0),
      WIDE,
    )
    expect(clear.bright).toBeLessThan(30)
    expect(clear.dark).toBeGreaterThan(225)
  })
})
