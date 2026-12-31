/**
 * How much of the page's own colour lies over the background picture, so that every word on it can
 * be read whatever the picture is. The picture is measured once: how bright its brightest places
 * are and how dark its darkest. From that the least veil follows for each look and each theme; the
 * person can only add to it.
 */
import type { Look } from '../../theme'

export type Rgb = readonly [number, number, number]

/** What a picture is like, for the veil (grey levels 0-255). */
export interface Tone {
  /** The grey its brightest places count as under a dark veil; all but one in 200 are darker. */
  bright: number
  /** The grey its darkest places count as under a light veil; all but one in 200 are lighter. */
  dark: number
  /** How restless it is, 0 a clear sky to 1 a page of print. */
  busy: number
  /** What it looks like from far away. */
  mean: Rgb
}

const linear = (v: number) => (v <= 10.31475 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4)
const level = (l: number) => 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055)

export const lightOf = ([r, g, b]: Rgb) =>
  0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)

export function contrastOf(one: Rgb, other: Rgb) {
  const a = lightOf(one)
  const b = lightOf(other)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** `veil` laid over `under`, as the browser mixes them. */
export const laid = (veil: Rgb, share: number, under: Rgb): Rgb => [
  veil[0] * share + under[0] * (1 - share),
  veil[1] * share + under[1] * (1 - share),
  veil[2] * share + under[2] * (1 - share),
]

/** The grounds the greys are worked out for; every theme's are close enough to one of them. */
const REFERENCE: Record<Look, Rgb> = { dark: [15, 15, 15], light: [250, 250, 250] }
/**
 * The thinnest and the thickest veil there is, about. A colour counts as another grey under each: red
 * is a mid grey to the eye, but the more black lies over it the darker a red it is next to that grey.
 */
const SHARES = [0.3, 0.9] as const
/** One in 200 places may be brighter or darker than what is counted. */
const LEFT_OUT = 0.005

/** The grey that is never easier on words than `pixel` is, whatever veil of `look` lies over both. */
export function greyUnder(look: Look, pixel: Rgb): number {
  const veil = REFERENCE[look]
  const greys = SHARES.map(
    (share) => (level(lightOf(laid(veil, share, pixel))) - veil[0] * share) / (1 - share),
  )
  const worst = look === 'dark' ? Math.max(...greys) : Math.min(...greys)
  return Math.min(255, Math.max(0, worst))
}

/** Measures a small copy of the picture (RGBA, row by row). See-through places show `REFERENCE`. */
export function toneOf(pixels: ArrayLike<number>, width: number): Tone {
  const bright = new Uint32Array(256)
  const dark = new Uint32Array(256)
  const sum = [0, 0, 0]
  const count = Math.floor(pixels.length / 4)
  let steps = 0
  let compared = 0
  let before = 0
  for (let i = 0; i < count; i++) {
    const at = i * 4
    const share = pixels[at + 3]! / 255
    const own: Rgb = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!]
    bright[Math.round(greyUnder('dark', laid(own, share, REFERENCE.dark)))]!++
    dark[Math.round(greyUnder('light', laid(own, share, REFERENCE.light)))]!++
    for (const c of [0, 1, 2] as const) sum[c]! += own[c] * share + 128 * (1 - share)
    const grey = (own[0] + own[1] + own[2]) / 3
    if (i % width > 0) {
      steps += Math.abs(grey - before)
      compared++
    }
    before = grey
  }
  const allowed = count * LEFT_OUT
  let high = 255
  for (let left = bright[high]!; left <= allowed && high > 0; left += bright[high]!) high--
  let low = 0
  for (let left = dark[low]!; left <= allowed && low < 255; left += dark[low]!) low++
  const mean = (c: number) => Math.round(sum[c]! / Math.max(1, count))
  return {
    bright: high,
    dark: low,
    // A photo of leaves has steps of about 20 at this size, print of 60 and more.
    busy: Math.min(1, Math.round((steps / Math.max(1, compared) / 40) * 100) / 100),
    mean: [mean(0), mean(1), mean(2)],
  }
}

/** Small words are read at this (WCAG AA). */
export const READABLE = 4.5
/** Never fully closed: a picture somebody chose can be seen, if only just. */
export const MOST = 0.96

/** The colours a look is drawn with, as far as the picture changes them. */
export interface Paper {
  /** Around the page, and the page itself. */
  ground: Rgb
  page: Rgb
  text: Rgb
  soft: Rgb
}

export interface Veil {
  /** Over the whole window: what the sidebar and the tabs stand on. */
  ground: number
  /** The page's own colour on top of that, on New chat and in a chat. */
  home: number
  chat: number
  /** Quiet words are stronger over a picture, so that less has to lie over it: the second and the
      third ink. */
  soft: Rgb
  faint: Rgb
}

/** The least share of `veil` that lets `ink` be read on `under`, whatever lies `below` it. */
function least(ink: Rgb, veil: Rgb, under: (share: number) => Rgb): number {
  if (contrastOf(ink, under(0)) >= READABLE) return 0
  let [low, high] = [0, 1]
  for (let i = 0; i < 12; i++) {
    const half = (low + high) / 2
    if (contrastOf(ink, under(half)) >= READABLE) high = half
    else low = half
  }
  return high
}

/** What somebody sees of the picture at the very least: under this the page looks unfinished. */
const FLOOR: Record<Look, { ground: number; home: number; chat: number }> = {
  dark: { ground: 0.28, home: 0.08, chat: 0.5 },
  light: { ground: 0.34, home: 0.12, chat: 0.55 },
}
/** A restless picture is quieter behind words than its light alone asks for. */
const QUIETER = 0.16

const up = (value: number) => Math.min(MOST, Math.ceil(value * 100) / 100)

/** The veil of one look. `dim`: 0 the least that can be read, 100 nearly the plain page. */
export function veilOf(look: Look, tone: Tone, paper: Paper, dim: number): Veil {
  const grey = look === 'dark' ? tone.bright : tone.dark
  const worst: Rgb = [grey, grey, grey]
  const soft = laid(paper.text, 0.75, paper.soft)
  const faint = laid(paper.text, 0.5, paper.soft)
  const further = Math.min(100, Math.max(0, dim)) / 100
  const more = (value: number) => value + (MOST - value) * further

  const over = (share: number) => laid(paper.ground, share, worst)
  const ground = up(
    more(Math.max(least(faint, paper.ground, over), FLOOR[look].ground + tone.busy * QUIETER)),
  )
  const seen = laid(paper.ground, ground, worst)
  const onPage = (share: number) => laid(paper.page, share, seen)
  const needed = least(faint, paper.page, onPage)
  const page = (floor: number) =>
    up(more(Math.max(needed, Math.min(0.9, floor + tone.busy * QUIETER))))
  return {
    ground,
    home: page(FLOOR[look].home),
    chat: page(FLOOR[look].chat),
    soft,
    faint,
  }
}
