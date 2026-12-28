/** The face's letters measured without laying them out: how large it may be follows from it. */
export const FAMILY = '"Mona Sans Variable"'

export type Letters = { width: number; weight: number }
export type DrawnLetters = Letters & { family: string }

/** The canvas's names for the letters' widths; what is between two of them is stretched. */
const STRETCH = [
  ['condensed', 75],
  ['semi-condensed', 87.5],
  ['normal', 100],
  ['semi-expanded', 112.5],
  ['expanded', 125],
] as const

/** Sets the letters on a canvas; what comes back is how far they still have to be stretched. */
export function lettersOn(ctx: CanvasRenderingContext2D, px: number, letters: DrawnLetters) {
  const [name, own] = STRETCH.reduce((best, one) =>
    Math.abs(one[1] - letters.width) < Math.abs(best[1] - letters.width) ? one : best,
  )
  ctx.font = `${Math.round(letters.weight)} ${px}px ${letters.family}`
  ctx.fontStretch = name
  ctx.letterSpacing = `${-0.02 * px}px`
  return letters.width / own
}

let ruler: CanvasRenderingContext2D | null | undefined

/** How wide the widest of some texts is, in em. */
export function widestOf(texts: readonly string[], letters: DrawnLetters): number {
  ruler ??= document.createElement('canvas').getContext('2d')
  if (!ruler) return Math.max(...texts.map((one) => one.length * 0.6))
  const by = lettersOn(ruler, 100, letters)
  return Math.max(...texts.map((one) => (ruler!.measureText(one).width * by) / 100))
}

/** Whether one text is the other with a letter or two more, fewer or changed: written, not said. */
export function edited(was: string, now: string) {
  const short = Math.min(was.length, now.length)
  let start = 0
  while (start < short && was[start] === now[start]) start++
  let end = 0
  while (end < short - start && was.at(-1 - end) === now.at(-1 - end)) end++
  return short - start - end <= 1 && Math.abs(was.length - now.length) <= 2
}
