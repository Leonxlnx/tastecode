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
  /** As `bright`, of the part New chat's own words stand on, where that is known to be calmer than the
      rest: the page is open then, and only the sidebar has all of the veil. */
  open?: number
  /** How restless it is behind words, 0 a clear sky to 1 a chessboard. */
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

/** Colours are counted in steps of four, which no eye tells apart; so each is worked out only once. */
const STEP = 2
const BITS = 8 - STEP
const COLOURS = 1 << (BITS * 3)
const spotOf = (c: number) => Math.min(255, Math.round(c)) >> STEP
const middleOf = (spot: number) => (spot << STEP) + (1 << (STEP - 1))

/** The grey all but one in 200 of the counted colours are on the easy side of, under `look`'s veil. */
function furthest(look: Look, counted: Uint32Array, count: number): number {
  const greys = new Uint32Array(256)
  const mask = (1 << BITS) - 1
  for (let at = 0; at < COLOURS; at++) {
    const there = counted[at]!
    if (!there) continue
    const pixel: Rgb = [
      middleOf(at >> (BITS * 2)),
      middleOf((at >> BITS) & mask),
      middleOf(at & mask),
    ]
    greys[Math.round(greyUnder(look, pixel))]! += there
  }
  const allowed = count * LEFT_OUT
  let grey = look === 'dark' ? 255 : 0
  const [step, last] = look === 'dark' ? [-1, 0] : [1, 255]
  for (let left = greys[grey]!; left <= allowed && grey !== last; left += greys[grey]!) grey += step
  return grey
}

/**
 * How bright the brightest places of a picture (RGBA) are and how dark its darkest. Asked of its own
 * pixels, never of a smoothed copy: in one, the black and the white of a fine pattern are both grey.
 * See-through places show `REFERENCE`.
 */
export function endsOf(pixels: ArrayLike<number>): Pick<Tone, 'bright' | 'dark'> {
  const bright = new Uint32Array(COLOURS)
  const dark = new Uint32Array(COLOURS)
  const count = Math.floor(pixels.length / 4)
  for (let at = 0; at < count * 4; at += 4) {
    const share = pixels[at + 3]! / 255
    const spot = (under: number) =>
      (spotOf(pixels[at]! * share + under) << (BITS * 2)) |
      (spotOf(pixels[at + 1]! * share + under) << BITS) |
      spotOf(pixels[at + 2]! * share + under)
    bright[spot(REFERENCE.dark[0] * (1 - share))]!++
    dark[spot(REFERENCE.light[0] * (1 - share))]!++
  }
  return { bright: furthest('dark', bright, count), dark: furthest('light', dark, count) }
}

/** A place about as large as two letters, and the unrest there is at most: every other pixel black. */
const PLACE = 8
const MOST_UNREST = 128
/** A quarter of the places may be more restless than what is counted. */
const RESTLESS = 0.25

/**
 * How restless a picture (RGBA, row by row) is behind words: how far the greys of one small place are
 * from each other. A sky is still however bright it is; print is not, and words are lost in it even
 * where each of them has contrast enough. And the picture's colour from far away.
 */
export function moodOf(pixels: ArrayLike<number>, width: number): Pick<Tone, 'busy' | 'mean'> {
  const total = [0, 0, 0]
  const height = Math.floor(pixels.length / 4 / width)
  const unrest = new Uint32Array(MOST_UNREST + 1)
  let places = 0
  for (let top = 0; top < height; top += PLACE)
    for (let left = 0; left < width; left += PLACE) {
      let sum = 0
      let squares = 0
      let count = 0
      for (let y = top; y < Math.min(top + PLACE, height); y++)
        for (let x = left; x < Math.min(left + PLACE, width); x++) {
          const at = (y * width + x) * 4
          const share = pixels[at + 3]! / 255
          const under = 128 * (1 - share)
          const r = pixels[at]! * share + under
          const g = pixels[at + 1]! * share + under
          const b = pixels[at + 2]! * share + under
          total[0]! += r
          total[1]! += g
          total[2]! += b
          const grey = 0.3 * r + 0.59 * g + 0.11 * b
          sum += grey
          squares += grey * grey
          count++
        }
      const spread = Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2))
      unrest[Math.min(MOST_UNREST, Math.round(spread))]!++
      places++
    }
  let busy = MOST_UNREST
  for (let left = unrest[busy]!; left <= places * RESTLESS && busy > 0; left += unrest[busy]!)
    busy--
  const mean = (c: number) => Math.round(total[c]! / Math.max(1, width * height))
  return {
    busy: Math.round((busy / MOST_UNREST) * 100) / 100,
    mean: [mean(0), mean(1), mean(2)],
  }
}

/** All of it: a copy of the picture's own pixels, about as many as the screen has points. */
export const toneOf = (pixels: ArrayLike<number>, width: number): Tone => ({
  ...endsOf(pixels),
  ...moodOf(pixels, width),
})

/** Small words are read at this (WCAG AA). */
export const READABLE = 4.5
/** What is aimed at: a colour is rounded twice on its way to the screen. */
const AIM = 4.62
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
  /** Once more under the sidebar alone, whose words go down to where the picture is brightest. */
  rail: number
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
  if (contrastOf(ink, under(0)) >= AIM) return 0
  let [low, high] = [0, 1]
  for (let i = 0; i < 12; i++) {
    const half = (low + high) / 2
    if (contrastOf(ink, under(half)) >= AIM) high = half
    else low = half
  }
  return high
}

/** What somebody sees of the picture at the very least: under this the page looks unfinished. */
const FLOOR: Record<Look, { ground: number; home: number; chat: number }> = {
  dark: { ground: 0.28, home: 0.08, chat: 0.5 },
  light: { ground: 0.34, home: 0.12, chat: 0.55 },
}
/** What may be left of a picture's unrest behind words, in grey levels: seen, but not read. */
const LEFT_OF_IT = 12

const up = (value: number) => Math.min(MOST, Math.ceil(value * 100) / 100)

/** The veil of one look. `dim`: 0 the least that can be read, 100 nearly the plain page. */
export function veilOf(look: Look, tone: Tone, paper: Paper, dim: number): Veil {
  const grey = look === 'dark' ? tone.bright : tone.dark
  const worst: Rgb = [grey, grey, grey]
  const soft = laid(paper.text, 0.75, paper.soft)
  const faint = laid(paper.text, 0.5, paper.soft)
  const further = Math.min(100, Math.max(0, dim)) / 100
  const more = (value: number) => value + (MOST - value) * further

  const calm = look === 'dark' ? (tone.open ?? grey) : grey
  const open: Rgb = [calm, calm, calm]
  const quiet = 1 - LEFT_OF_IT / Math.max(LEFT_OF_IT, tone.busy * MOST_UNREST)
  const over = (under: Rgb) => {
    const needed = least(faint, paper.ground, (share) => laid(paper.ground, share, under))
    return up(more(Math.max(needed, FLOOR[look].ground, quiet)))
  }
  const ground = over(open)
  const onPage = (floor: number, under: Rgb) => {
    const seen = laid(paper.ground, ground, under)
    const needed = least(faint, paper.page, (share) => laid(paper.page, share, seen))
    return up(more(Math.max(needed, floor)))
  }
  return {
    ground,
    rail: up(1 - (1 - over(worst)) / (1 - ground)),
    home: onPage(FLOOR[look].home, open),
    chat: onPage(FLOOR[look].chat, worst),
    soft,
    faint,
  }
}
