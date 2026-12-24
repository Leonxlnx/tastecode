/**
 * New chat's colours: five for the bands, from the one at the chat box outwards, and the light that
 * falls on them (`--home-1` to `--home-5` and `--home-light`, styles/features/home.css; a theme
 * sets them over those). Each band's flat colour and the steps of its light are mixed from these here,
 * in OKLab, so any five colours give a page of one material.
 */

import { parseColour, type ThemeColours } from '@harness/themes'

export type Rgb = readonly [number, number, number]
type Lab = [number, number, number]

/** The steps a band's light has, from its flat colour (0) to its brightest (STEPS). */
export const STEPS = 16

const linear = (v: number) => {
  const s = v / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
const encoded = (v: number) =>
  Math.round(
    Math.min(255, Math.max(0, 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))),
  )

export function toLab([red, green, blue]: Rgb): Lab {
  const r = linear(red)
  const g = linear(green)
  const b = linear(blue)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function toLinear([L, a, b]: Lab): Lab {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

/** A colour by lightness, chroma and hue; its chroma comes down until a screen can show it. */
function toRgb(L: number, chroma: number, hue: number): Rgb {
  let c = chroma
  let rgb = toLinear([L, c * Math.cos(hue), c * Math.sin(hue)])
  for (let i = 0; i < 48 && rgb.some((v) => v < -0.0015 || v > 1.0015); i++) {
    c *= 0.96
    rgb = toLinear([L, c * Math.cos(hue), c * Math.sin(hue)])
  }
  return rgb.map((v) => encoded(Math.max(0, v))) as unknown as Rgb
}

/** WCAG's relative luminance, 0 to 1. */
export const luminance = ([r, g, b]: Rgb) =>
  0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)

export const isDark = (ground: Rgb) => toLab(ground)[0] < 0.5

/**
 * How strong the words on each band are, from the nearest outwards, and the small line under a
 * title as a share of that: further ones are quieter, and all of them hold 4.5 to 1. On a chat that
 * waits the title has its full strength, and the small line (`loud`) nearly so.
 */
const INK = {
  dark: { title: [1, 0.96, 0.9, 0.84, 0.78], small: 0.82, loud: 0.96 },
  light: { title: [1, 0.97, 0.92, 0.88, 0.84], small: 0.82, loud: 0.9 },
  // In a theme of black and white everything holds 7 to 1 (`firm`).
  firm: { title: [1, 1, 0.98, 0.97, 0.96], small: 0.95, loud: 1 },
  // A band whose words are the other way round than the page's (`isTurned`).
  turned: { title: [1, 1, 1, 1, 1], small: 0.88, loud: 0.92 },
} as const
/** The furthest a band's flat colour may go in luminance, so that its words are read: light on it,
    or dark. */
const LIMIT = {
  dark: { flat: 0.1, lit: 0.126 },
  light: { flat: 0.38, lit: 0.32 },
  darkFirm: { flat: 0.065, lit: 0.076 },
  lightFirm: { flat: 0.47, lit: 0.43 },
} as const

const mix = (a: number, b: number, t: number) => a + (b - a) * t

export interface HomeColours {
  /** The page's own ground (`--nd-main-bg`). */
  ground: Rgb
  /** From the band at the chat box outwards. */
  bands: readonly Rgb[]
  light: Rgb
  /** How large the cells of the dither are against the app's own; 1 by itself. */
  grain?: number
  /** The theme is as good as black and white: its words hold 7 to 1 here too. */
  firm?: boolean
}

/** Whether a theme's own words are as strong as words can be. */
export const isFirm = (text: Rgb, ground: Rgb) => {
  const [a, b] = [luminance(text) + 0.05, luminance(ground) + 0.05]
  return Math.max(a / b, b / a) >= 20
}

const rgbOf = (colour: string): Rgb => {
  const { r, g, b } = parseColour(colour)!
  return [r * 255, g * 255, b * 255].map(Math.round) as unknown as Rgb
}
/** What the page is drawn with in a theme, also in one that is not on it. */
export const homeColoursOf = (colours: ThemeColours, grain = 1): HomeColours => ({
  ground: rgbOf(colours.base),
  bands: (['band-1', 'band-2', 'band-3', 'band-4', 'band-5'] as const).map((one) =>
    rgbOf(colours[one]),
  ),
  light: rgbOf(colours['band-light']),
  grain,
  firm: isFirm(rgbOf(colours.text), rgbOf(colours.base)),
})

/** The side of a cell on a page of this width, in whole pixels of the screen. */
export const cellOf = (width: number, scale: number, grain = 1) =>
  Math.max(1, Math.round((width < 760 ? 3 : width < 2100 ? 4 : 5) * grain * scale)) / scale

/**
 * What a band says with its colour: a way to begin beside real chats, a chat of another day, one at
 * rest, one that runs, one with news, and one that waits for you. Only the last is a band of the other kind (white
 * on a dark page, as good as black on a light one), so it is never mistaken for another. `bare` has
 * no colour of its own, only its light, on the page's ground: Quiet's arcs.
 */
export type Tone = 'bare' | 'start' | 'old' | 'rest' | 'running' | 'news' | 'waiting'

/**
 * The flat colours are a stair: each band is clearly lighter (on a light page: deeper) than the
 * next one out, at least 1.08 to 1, so the page reads as bands also where they are only flat.
 */
const STAIR = {
  dark: { light: [0.24, 0.2, 0.16, 0.12, 0.08], chroma: [0.84, 0.8, 0.76, 0.74, 0.72] },
  light: { light: [0.172, 0.142, 0.11, 0.078, 0.045], chroma: [0.72, 0.56, 0.44, 0.32, 0.2] },
  // Black and white: the first band has the theme's one colour, and the greys stand well apart.
  darkFirm: { light: [0.235, 0.235, 0.16, 0.085, 0.01], chroma: [1, 1, 1, 1, 1] },
  lightFirm: { light: [0.22, 0.22, 0.165, 0.11, 0.055], chroma: [1, 1, 1, 1, 1] },
} as const
/** How much further from the page's ground a band is with a state, and under the pointer. */
const RAISE: Record<Tone, number> = {
  bare: 0,
  start: 0,
  old: 0,
  rest: 0,
  running: 0.022,
  news: 0.045,
  waiting: 0,
}
const LIT = 0.04
/** On a page as dark as black the stair begins here: below it no two steps are told apart. */
const DARK_FOOT = 0.17
/** On a paler one the stair is lower, so that its top is still dark enough for white words. */
const DARK_TOP = { firm: 0.41, other: 0.462 } as const
/** How light a page has to be for its stair to go down from it. */
const LIGHT_FOOT = 0.9
/** The least room for a stair, dark; and how deep and how light one may go that has none. */
const DARK_ROOM = 0.145
const ENDS = { dark: 0.003, deep: 0.385, white: 0.985 } as const
/** How much of its colour a band has with a state, and more of it under the pointer: a lighter band
    with no more colour than before looks dusty. */
const COLOUR: Partial<Record<Tone, number>> = { start: 0.8, old: 0.88, running: 1.07, news: 1.1 }
const LIT_COLOUR = 1.08
/** The same stair closer to the page's ground: a good deal for ways to begin beside real chats, a
    little for a chat nothing has happened in for a day. */
const BACK = {
  start: { dark: [0.62, 0.56, 0.48, 0.47, 0.47], light: [0.7, 0.6, 0.5, 0.51, 0.58] },
  old: { dark: [0.86, 0.82, 0.78, 0.74, 0.7], light: [0.86, 0.82, 0.78, 0.76, 0.76] },
} as const
/** On light, no light is deeper than this: it is colour that shines there, never a stain. */
const PURE = 0.62

/**
 * A first colour as light as `least` is worn as it is, bright and with dark words on it, on a dark
 * page and on a light one: made as deep as the other bands (or as pale) nothing would be left of it.
 * On a dark page so is one of the hues that are brown and olive when they are dark: from orange over
 * yellow to green.
 */
const BRIGHT = { least: 0.74, most: 0.9 } as const
const WARM = { from: 0.59, to: 2.75 } as const
/** The least contrast of two bands beside each other. */
const APART = 1.085
/** How much of that light it leaves out without news. */
const DIMMER: Partial<Record<Tone, number>> = { rest: 0.035, running: 0.018 }

const partsOf = (colour: Rgb) => {
  const [L, a, b] = toLab(colour)
  return { L, C: Math.hypot(a, b), hue: Math.atan2(b, a) }
}
const ownOf = ({ bands }: HomeColours, index: number) =>
  partsOf(bands[Math.min(index, bands.length - 1)]!)
const isWarm = ({ C, hue }: { C: number; hue: number }) =>
  C > 0.05 && hue > WARM.from && hue < WARM.to

const isBright = (colours: HomeColours) => {
  const own = ownOf(colours, 0)
  return own.L >= BRIGHT.least || (isDark(colours.ground) && isWarm(own))
}
/** The first band in its own colour, whatever the stair says: a bright one, and the one colour of a
    theme of black and white. */
const isSolid = (colours: HomeColours, index: number, tone: Tone) =>
  index === 0 &&
  (tone === 'rest' || tone === 'running' || tone === 'news') &&
  (colours.firm === true || isBright(colours))

/** Whether a band's words are the other way round than the page's: dark on a dark page's bright
    band, light on a light page's deep one. */
export const isTurned = (colours: HomeColours, index: number, tone: Tone) =>
  tone === 'waiting' ||
  (isSolid(colours, index, tone) && (isDark(colours.ground) || colours.firm === true))

export interface BandInk {
  /** What its words are written with, and what is written on a button filled with that. */
  ink: Rgb
  on: Rgb
  /** How strong they are: its title, the small line as a share of that, and on a chat that waits. */
  title: number
  small: number
  loud: number
}

/** The words on a band: white where it is dark; elsewhere a near black of the palette's own. */
export function inkOn(colours: HomeColours, index: number, tone: Tone): BandInk {
  const dark = isDark(colours.ground)
  const turned = isTurned(colours, index, tone)
  const how = INK[colours.firm ? 'firm' : turned ? 'turned' : dark ? 'dark' : 'light']
  const own = dark ? ownOf(colours, index) : partsOf(colours.light)
  const black = toRgb(dark ? 0.17 : 0.2, Math.min(dark ? 0.035 : 0.045, own.C), own.hue)
  const white: Rgb = [255, 255, 255]
  const [ink, on] = dark === turned ? [black, white] : [white, black]
  return {
    ink,
    on,
    title: tone === 'news' || tone === 'waiting' ? 1 : how.title[Math.min(index, 4)]!,
    small: how.small,
    loud: how.loud,
  }
}

/** The lightness a colour has at a luminance. */
function lightnessAt(target: number, chroma: number, hue: number): number {
  let [low, high] = [0, 1]
  for (let i = 0; i < 22; i++) {
    const middle = (low + high) / 2
    if (luminance(toRgb(middle, chroma, hue)) < target) low = middle
    else high = middle
  }
  return (low + high) / 2
}

/**
 * How light a band at rest is, by the stair; and where that begins. On a page too grey for one (too
 * pale for white words over it, or too dark for black ones under it) the bands go as far as there is
 * room, in even steps: down into the dark, or up to white.
 */
function levelOf(
  colours: HomeColours,
  at: number,
  chroma: number,
  hue: number,
): { foot: number; rest: number } {
  const [ground] = toLab(colours.ground)
  const dark = isDark(colours.ground)
  const firm = colours.firm ? 'Firm' : ''
  const { light } = STAIR[`${dark ? 'dark' : 'light'}${firm}`]
  const page = luminance(colours.ground) + 0.05
  const even = (end: number) => {
    // Lightness is where luminance is `page` over so many equal steps to `end`.
    const share = (5 - at) / 5
    return {
      foot: ground,
      rest: lightnessAt(page * ((end + 0.05) / page) ** share - 0.05, chroma, hue),
    }
  }
  if (!dark) {
    if (ground >= LIGHT_FOOT) return { foot: ground, rest: ground - light[at]! }
    return even(page / (ENDS.deep + 0.05) > 1.5 ? ENDS.deep : ENDS.white)
  }
  const foot = Math.max(ground, DARK_FOOT)
  const room = DARK_TOP[colours.firm ? 'firm' : 'other'] - foot
  if (room < DARK_ROOM) return even(ENDS.dark)
  return { foot, rest: foot + Math.min(1, room / light[0]) * light[at]! }
}

/** From light to deep, from a dark page's side and from a light one's. */
type Stop = readonly [at: number, L: number, C: number]
/** Light on a deep colour: from there to its own colour and past it to a paler one. */
const lights = (flat: number, chroma: number, L: number, C: number): Stop[] => [
  [0, flat, chroma],
  [0.56, Math.max(flat + 0.05, L), C],
  [0.84, Math.max(flat + 0.1, Math.min(0.84, L + 0.12)), C * 0.86],
  [1, Math.max(flat + 0.14, Math.min(0.9, L + 0.2)), C * 0.6],
]
/** Light on a tint: from there to its purest colour, so it is drawn with ink and never with white. */
const inks = (flat: number, chroma: number, L: number, C: number): Stop[] => {
  const pure = Math.min(flat - 0.03, Math.max(PURE, L))
  return [
    [0, flat, chroma],
    [0.5, mix(flat, pure, 0.6), mix(chroma, C * 1.25, 0.62)],
    [1, pure, C * 1.25],
  ]
}

/** A chat that waits: a white band on a dark page, with its colour in it as light; on a light page
    one of the deepest tone of its colour. */
function waitingStops(colours: HomeColours, index: number, lit: boolean): Stop[] {
  const { L, C, hue } = ownOf(colours, index)
  const { firm = false } = colours
  if (isDark(colours.ground))
    return inks(
      (firm ? 0.985 : 0.955) + (lit ? 0.015 : 0),
      firm ? 0 : Math.min(0.02, C * 0.12),
      L,
      C,
    )
  const chroma = firm ? 0 : isWarm({ C, hue }) ? 0.03 : Math.min(0.12, C * 0.6)
  return lights((firm ? 0.13 : 0.27) + (lit ? 0.045 : 0), chroma, L, C)
}

/** The first band in its own colour (`isSolid`). */
function solidStops(colours: HomeColours, tone: Tone, lit: boolean): Stop[] {
  const { L, C, hue } = ownOf(colours, 0)
  if (isDark(colours.ground)) {
    const own = Math.min(BRIGHT.most, Math.max(BRIGHT.least, L))
    const flat = own - (DIMMER[tone] ?? 0) + (lit ? 0.02 : 0)
    return [
      [0, flat, C],
      [0.56, Math.min(0.94, flat + 0.07), C * 0.86],
      [1, 0.97, C * 0.4],
    ]
  }
  if (!colours.firm) {
    // On light its own colour, and light on it that is deeper and purer. Where the band beside it is
    // as light as that, it goes deeper until the two are told apart as any others are.
    const rest = (DIMMER.rest ?? 0) * 0.5
    const [[, nextL, nextC]] = stairStops(colours, 1, 'rest', false) as [Stop]
    const beside = luminance(toRgb(nextL, nextC, ownOf(colours, 1).hue)) + 0.05
    let own = Math.min(BRIGHT.most, Math.max(BRIGHT.least, L))
    for (; own > PURE; own -= 0.004) {
      const at = luminance(toRgb(own + rest, C, hue)) + 0.05
      if (Math.max(at / beside, beside / at) >= APART) break
    }
    const flat = own + (DIMMER[tone] ?? 0) * 0.5 - (lit ? 0.02 : 0)
    return [
      [0, flat, C],
      [0.56, flat - 0.06, C * 1.14],
      [1, flat - 0.13, C * 1.2],
    ]
  }
  let flat = L + (DIMMER[tone] ?? 0) + (lit ? 0.03 : 0)
  while (luminance(toRgb(flat, C, hue)) > LIMIT.darkFirm[lit ? 'lit' : 'flat']) flat -= 0.005
  return lights(flat, C, Math.max(L, flat + 0.12), C)
}

/** Every other band: its place on the stair, its state, and what its words allow. */
function stairStops(colours: HomeColours, index: number, tone: Tone, lit: boolean): Stop[] {
  const { L, C, hue } = ownOf(colours, index)
  const dark = isDark(colours.ground)
  const way = dark ? 1 : -1
  const sort = dark ? 'dark' : 'light'
  const sorted = `${sort}${colours.firm ? 'Firm' : ''}` as const
  const at = Math.min(index, 4)
  if (tone === 'bare') {
    const page = partsOf(colours.ground)
    return (dark ? lights : inks)(page.L, Math.min(C, page.C), L, C)
  }
  const chroma = C * STAIR[sorted].chroma[at]! * (COLOUR[tone] ?? 1) * (lit ? LIT_COLOUR : 1)
  const { foot, rest } = levelOf(colours, at, chroma, hue)
  let flat =
    (tone === 'start' || tone === 'old' ? mix(foot, rest, BACK[tone][sort][at]!) : rest) +
    way * (RAISE[tone] + (lit ? LIT : 0))
  const limit = LIMIT[sorted][lit ? 'lit' : 'flat']
  while ((luminance(toRgb(flat, chroma, hue)) - limit) * way > 0) flat -= way * 0.005
  return (dark ? lights : inks)(flat, chroma, L, C)
}

/**
 * A band's colours by step: its flat colour (0), up to its own colour and past it (STEPS). Where
 * its words are white it goes from a deep tone of its hue to a paler one, where they are dark from
 * a clear tint to its purest; a bright band goes on to where it is nearly white.
 */
export function bandSteps(
  colours: HomeColours,
  index: number,
  tone: Tone = 'rest',
  lit = false,
): Rgb[] {
  const { hue } = ownOf(colours, index)
  const glow = toLab(colours.light)
  const dark = isDark(colours.ground)
  const solid = isSolid(colours, index, tone)
  const stops =
    tone === 'waiting'
      ? waitingStops(colours, index, lit)
      : solid
        ? solidStops(colours, tone, lit)
        : stairStops(colours, index, tone, lit)
  const shines = dark && tone !== 'waiting'
  return Array.from({ length: STEPS + 1 }, (_, step): Rgb => {
    if (tone === 'bare' && !step) return colours.ground
    const t = step / STEPS
    const next = Math.max(
      1,
      stops.findIndex(([end]) => end >= t),
    )
    const [from, La, Ca] = stops[next - 1]!
    const [to, Lb, Cb] = stops[next]!
    const share = (t - from) / (to - from)
    const rgb = toRgb(mix(La, Lb, share), mix(Ca, Cb, share), hue)
    if (!shines || t < 0.88) return rgb
    // The brightest cells take some of the light's own colour.
    const lab = toLab(rgb)
    const some = mix(0.08, 0.3, (t - 0.88) / 0.12)
    const shone = lab.map((v, k) => mix(v, glow[k]!, some)) as Lab
    return toRgb(shone[0], Math.hypot(shone[1], shone[2]), Math.atan2(shone[2], shone[1]))
  })
}

/** As many colours as there are arcs, over the same way: more than five have their share of it. */
export function spreadOf(colours: HomeColours, count: number): HomeColours {
  const { bands } = colours
  if (count <= bands.length) return colours
  const labs = bands.map(toLab)
  return {
    ...colours,
    bands: Array.from({ length: count }, (_, i) => {
      const at = (i / (count - 1)) * (bands.length - 1)
      const from = Math.min(bands.length - 2, Math.floor(at))
      const [L, a, b] = labs[from]!.map((v, k) => mix(v, labs[from + 1]![k]!, at - from)) as Lab
      return toRgb(L, Math.hypot(a, b), Math.atan2(b, a))
    }),
  }
}

export const css = ([r, g, b]: Rgb) => `rgb(${r} ${g} ${b})`

/** The cells a band's edges are cut on: a theme of large cells is made of them altogether, its
    curves too. None where they are fine. */
export const stepOf = ({ grain = 1 }: Pick<HomeColours, 'grain'>, cell: number) =>
  grain >= 1.5 ? cell : undefined

/** A band's level part, one colour under all of its words. `open`: it ends where the light begins,
    and its cells go on alone. */
export const levelPart = (flat: Rgb, to: number, open = false): string =>
  open ? `linear-gradient(90deg, ${css(flat)} ${to}px, transparent ${to}px)` : css(flat)
