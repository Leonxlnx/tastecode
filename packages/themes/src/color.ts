/**
 * Colours as the theme engine works with them: read from what a person writes (hex, rgb(), hsl(),
 * oklch()), stepped in OKLCH so equal steps look equal, and measured by WCAG contrast. Pure: no
 * page, no Node.
 */

/** sRGB 0-1 and alpha 0-1. */
export type Rgb = { r: number; g: number; b: number; a: number }
/** Lightness 0-1, chroma 0 to about 0.37, hue in degrees. */
export type Lch = { l: number; c: number; h: number }

const clamp = (v: number, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v)

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`
const FUNCTION = new RegExp(
  String.raw`^(rgba?|hsla?|oklch)\(\s*(${NUMBER}%?)(?:deg)?\s*[\s,]\s*(${NUMBER}%?)\s*[\s,]\s*(${NUMBER}%?)(?:deg)?\s*(?:[,/]\s*(${NUMBER}%?)\s*)?\)$`,
  'i',
)

const part = (text: string, whole: number) =>
  text.endsWith('%') ? (Number(text.slice(0, -1)) / 100) * whole : Number(text)

/** A colour from its text, or undefined when it is none this engine takes. */
export function parseColour(text: unknown): Rgb | undefined {
  if (typeof text !== 'string' || text.length > 80) return undefined
  const value = text.trim()
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)?.[1]
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex
    const at = (from: number) => parseInt(full.slice(from, from + 2), 16) / 255
    return { r: at(0), g: at(2), b: at(4), a: full.length === 8 ? at(6) : 1 }
  }
  const match = FUNCTION.exec(value)
  if (!match) return undefined
  const [, name = '', first = '', second = '', third = '', alpha] = match
  // `1e999` is a number to read and none to draw with.
  if (![first, second, third, alpha ?? '1'].every((one) => Number.isFinite(part(one, 1))))
    return undefined
  const a = alpha === undefined ? 1 : clamp(part(alpha, 1))
  const kind = name.toLowerCase()
  if (kind.startsWith('rgb'))
    return {
      r: clamp(part(first, 255) / 255),
      g: clamp(part(second, 255) / 255),
      b: clamp(part(third, 255) / 255),
      a,
    }
  if (kind.startsWith('hsl')) {
    const h = (((Number(first.replace('%', '')) % 360) + 360) % 360) / 30
    const s = clamp(Number(second.replace('%', '')) / 100)
    const l = clamp(Number(third.replace('%', '')) / 100)
    const f = (n: number) => {
      const k = (n + h) % 12
      return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    }
    return { r: f(0), g: f(8), b: f(4), a }
  }
  return { ...fromLch({ l: clamp(part(first, 1)), c: part(second, 0.4), h: Number(third) }), a }
}

const byte = (v: number) => Math.round(clamp(v) * 255)
const pair = (v: number) => byte(v).toString(16).padStart(2, '0')

/** `#rrggbb`, or `#rrggbbaa` when it is see-through. */
export function hex({ r, g, b, a }: Rgb): string {
  return `#${pair(r)}${pair(g)}${pair(b)}${a < 1 ? pair(a) : ''}`
}

/** The three channels as CSS takes them inside `rgb(var(--x) / 5%)`. */
export const channels = ({ r, g, b }: Rgb) => `${byte(r)} ${byte(g)} ${byte(b)}`

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const toSrgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)

export function toLch({ r, g, b }: Rgb): Lch {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)]
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const c = Math.hypot(A, B)
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    c: c < 0.0005 ? 0 : c,
    h: c < 0.0005 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360,
  }
}

function lchToLinear({ l: L, c, h }: Lch): [number, number, number] {
  const A = c * Math.cos((h * Math.PI) / 180)
  const B = c * Math.sin((h * Math.PI) / 180)
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

const inGamut = (rgb: readonly number[]) => rgb.every((v) => v >= -0.0005 && v <= 1.0005)

/** The nearest colour a screen shows: too much colour loses chroma, never its hue or lightness. */
export function fromLch(lch: Lch): Rgb {
  const l = clamp(lch.l)
  let linear = lchToLinear({ ...lch, l })
  if (!inGamut(linear)) {
    let low = 0
    let high = lch.c
    for (let i = 0; i < 18; i += 1) {
      const c = (low + high) / 2
      if (inGamut(lchToLinear({ l, c, h: lch.h }))) low = c
      else high = c
    }
    linear = lchToLinear({ l, c: low, h: lch.h })
  }
  // On a screen's own steps, so what is measured here is what is shown.
  const [r, g, b] = linear.map((v) => byte(toSrgb(clamp(v))) / 255) as [number, number, number]
  return { r, g, b, a: 1 }
}

/** `top` as it shows over `under` (which is taken as solid). */
export function over(top: Rgb, under: Rgb): Rgb {
  const at = (t: number, u: number) => byte(t * top.a + u * (1 - top.a)) / 255
  return { r: at(top.r, under.r), g: at(top.g, under.g), b: at(top.b, under.b), a: 1 }
}

const luminance = ({ r, g, b }: Rgb) =>
  0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)

/** WCAG 2 contrast, 1 to 21, of a colour on a solid ground. */
export function contrast(front: Rgb, ground: Rgb): number {
  const a = luminance(over(front, ground))
  const b = luminance(ground)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/**
 * `colour` moved in lightness, only as far as needed, until it reads on every ground at `least`.
 * It goes the way it already leans (lighter on dark, darker on light) and turns round only when
 * that way ends before the contrast is there. Its hue stays.
 */
export function readable(colour: Rgb, grounds: readonly Rgb[], least: number): Rgb {
  // A hair above, so rounding to eight bits never lands under the line.
  const reaches = (one: Rgb) =>
    grounds.every((ground) => contrast(parseColour(hex(one))!, ground) >= least)
  if (reaches(colour)) return colour
  const start = toLch(colour)
  const mean = grounds.reduce((sum, ground) => sum + toLch(ground).l, 0) / grounds.length
  const step = 0.0025
  const walk = (up: boolean) => {
    for (let l = start.l; l >= 0 && l <= 1; l += up ? step : -step) {
      const next = { ...fromLch({ ...start, l }), a: 1 }
      if (reaches(next)) return next
    }
    const end = fromLch({ l: up ? 1 : 0, c: 0, h: 0 })
    return reaches(end) ? end : undefined
  }
  const up = start.l >= mean
  const found = walk(up) ?? walk(!up)
  if (found) return found
  const white = fromLch({ l: 1, c: 0, h: 0 })
  const black = fromLch({ l: 0, c: 0, h: 0 })
  const worst = (one: Rgb) => Math.min(...grounds.map((ground) => contrast(one, ground)))
  return worst(white) >= worst(black) ? white : black
}
