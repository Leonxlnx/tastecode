/**
 * The bands' pictures (paint.ts), kept by size and colours: a visit to New chat draws from here.
 * A picture has one pixel per cell, so the few kept ones are a few megabytes together.
 */
import { paintBand, type BandPicture, type PaintBand } from './paint'

/** Two whole pages: the shown one, and its lit bands or the one before it. */
const KEPT = 12
const kept = new Map<string, BandPicture>()

const keyOf = (band: PaintBand) =>
  [band.inner, band.outer, band.base, band.peak, band.below, band.cell, band.steps.join()].join('|')

export function pictureOf(band: PaintBand): BandPicture {
  const key = keyOf(band)
  const was = kept.get(key)
  if (was) {
    kept.delete(key)
    kept.set(key, was)
    return was
  }
  const picture = paintBand(band)
  kept.set(key, picture)
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
  return picture
}

/** Puts a band's picture on its canvas, which stands with its left edge on the bend's centre. */
export function drawBand(canvas: HTMLCanvasElement, band: PaintBand, cy: number) {
  const { columns, rows, over, pixels } = pictureOf(band)
  const ink = canvas.getContext('2d')
  if (!ink) return
  canvas.width = columns
  canvas.height = rows
  ink.putImageData(new ImageData(pixels, columns, rows), 0, 0)
  const { style } = canvas
  style.width = `${columns * band.cell}px`
  style.height = `${rows * band.cell}px`
  style.top = `${cy - over * band.cell}px`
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
