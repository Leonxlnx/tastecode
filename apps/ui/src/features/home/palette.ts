/**
 * New chat's colours: five for the bands, from the one at the chat box outwards, and the light that
 * falls on them (`--home-1` to `--home-5` and `--home-light`, styles/features/home.css; a theme
 * sets them there). Each band's flat colour and the steps of its light are mixed from these here,
 * in OKLab, so any five colours give a page of one material.
 */

export type Rgb = readonly [number, number, number]
type Lab = [number, number, number]

/** The steps a band's light has, from the page's ground (0) to its brightest (STEPS). */
export const STEPS = 10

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

export const isDark = (ground: Rgb) => toLab(ground)[0] < 0.5

/**
 * How strong the words on each band are, from the nearest outwards, and the small line under a
 * title as a share of that: further ones are quieter, and all of them hold 4.5 to 1.
 */
export const INK = {
  dark: { title: [1, 0.94, 0.82, 0.74, 0.68], small: 0.76 },
  light: { title: [1, 0.96, 0.9, 0.86, 0.82], small: 0.8 },
} as const

const mix = (a: number, b: number, t: number) => a + (b - a) * t

export interface HomeColours {
  /** The page's own ground (`--nd-main-bg`). */
  ground: Rgb
  /** From the band at the chat box outwards. */
  bands: readonly Rgb[]
  light: Rgb
}

/** The step a band's flat part has: at rest, raised (the first chat, or one with news), lit. */
export const REST = 2
export const RAISED = 3
export const LIT = 5

/**
 * A band's colours by step, 0 (the page's ground) to STEPS. Dark: from a deep tone of its hue
 * through its colour to a paler one. Light: from a clear tint of it to a deep, full tone, so the
 * light side is drawn with ink and never with white.
 */
export function bandSteps(colours: HomeColours, index: number): Rgb[] {
  const ground = toLab(colours.ground)
  const own = toLab(colours.bands[Math.min(index, colours.bands.length - 1)]!)
  const glow = toLab(colours.light)
  const L = own[0]
  const C = Math.hypot(own[1], own[2])
  const hue = Math.atan2(own[2], own[1])
  // Further bands sit a little deeper, so the page grows quiet outwards.
  const far = Math.min(index, 4)
  const stops: [at: number, L: number, C: number][] = isDark(colours.ground)
    ? [
        [REST, ground[0] + 0.09 - far * 0.012, C * (0.46 - far * 0.015)],
        [RAISED, ground[0] + 0.15 - far * 0.012, C * 0.62],
        [LIT, mix(ground[0], L, 0.68), C * 0.96],
        [7, L, C],
        [9, Math.min(0.84, L + 0.12), C * 0.84],
        [STEPS, Math.min(0.9, L + 0.2), C * 0.6],
      ]
    : [
        [REST, 0.918 + far * 0.008, C * (0.4 - far * 0.035)],
        [RAISED, 0.89, C * 0.5],
        [LIT, 0.8, C * 0.8],
        [7, mix(L, 0.74, 0.5), C],
        [9, L, C * 1.08],
        [STEPS, L - 0.06, C * 1.1],
      ]
  return Array.from({ length: STEPS + 1 }, (_, step): Rgb => {
    if (step === 0) return colours.ground
    if (step < REST) return bandAt(ground, stops[0]!, hue, step / REST)
    const next = Math.max(
      1,
      stops.findIndex(([at]) => at >= step),
    )
    const [from, La, Ca] = stops[next - 1]!
    const [to, Lb, Cb] = stops[next]!
    const t = (step - from) / (to - from)
    const at = toRgb(mix(La, Lb, t), mix(Ca, Cb, t), hue)
    if (step < STEPS - 1) return at
    // The brightest cells take some of the light's own colour.
    const lab = toLab(at)
    const share = step === STEPS ? 0.3 : 0.12
    const lit = lab.map((v, k) => mix(v, glow[k]!, share)) as Lab
    return toRgb(lit[0], Math.hypot(lit[1], lit[2]), Math.atan2(lit[2], lit[1]))
  })
}

function bandAt(ground: Lab, stop: [number, number, number], hue: number, t: number): Rgb {
  return toRgb(mix(ground[0], stop[1], t), stop[2] * t, hue)
}

export const css = ([r, g, b]: Rgb) => `rgb(${r} ${g} ${b})`
