/**
 * The bands' pictures (paint.ts), kept by size and colours: a visit to New chat draws from here.
 * A picture has one pixel per cell, so the few kept ones are a few megabytes together.
 */
import { paintBand, type BandPicture, type PaintBand } from './paint'

/** Two whole pages: the shown one, and its lit bands or the one before it. */
const KEPT = 12
/** A picture of fewer cells than this across is not kept. */
const SMALL = 70
const kept = new Map<string, BandPicture>()

const keyOf = ({ inner, outer, innerX, outerX, peak, below, cell, steps }: PaintBand) =>
  [inner, outer, innerX, outerX, peak, below, cell, steps.join()].join('|')

/** `head`: where light stands that runs along the band, if it is one that works (paint.ts). */
export function pictureOf(band: PaintBand, head: number | null = null): BandPicture {
  // Settings' small pictures are quickly made, and would take the place of the page's own.
  if (band.outerX < SMALL * band.cell) return paintBand(band, head)
  const key = `${head}|${keyOf(band)}`
  const was = kept.get(key)
  if (was) {
    kept.delete(key)
    kept.set(key, was)
    return was
  }
  const picture = paintBand(band, head)
  kept.set(key, picture)
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
  return picture
}

/** Puts a band's picture on its canvas, which stands with its left edge on the bend's centre. */
export function drawBand(
  canvas: HTMLCanvasElement,
  picture: BandPicture,
  cell: number,
  cy: number,
) {
  const { columns, rows, over, pixels } = picture
  const ink = canvas.getContext('2d')
  if (!ink) return
  // Setting a canvas's size empties it, also to the size it has.
  if (canvas.width !== columns) canvas.width = columns
  if (canvas.height !== rows) canvas.height = rows
  ink.putImageData(new ImageData(pixels, columns, rows), 0, 0)
  const { style } = canvas
  style.width = `${columns * cell}px`
  style.height = `${rows * cell}px`
  style.top = `${cy - over * cell}px`
}

/** Fits the picture of the band as it was to the band as it is: near enough for a moment. */
export function stretchBand(
  { style }: HTMLCanvasElement,
  was: PaintBand,
  band: PaintBand,
  cy: number,
) {
  const { cell } = was
  const wide = band.outerX / was.outerX
  const high = band.outer / was.outer
  const over = Math.ceil(was.outer / cell) * cell
  style.width = `${Math.ceil(was.outerX / cell) * cell * wide}px`
  style.height = `${(over + Math.ceil(was.below / cell) * cell) * high}px`
  style.top = `${cy - over * high}px`
}

/** Runs `work` when the page has a moment, soon at the latest. Answers how to call it off. */
export function whenIdle(work: () => void, soon = 400): () => void {
  if (typeof requestIdleCallback !== 'function') {
    const timer = setTimeout(work, 1)
    return () => clearTimeout(timer)
  }
  const id = requestIdleCallback(work, { timeout: soon })
  return () => cancelIdleCallback(id)
}
