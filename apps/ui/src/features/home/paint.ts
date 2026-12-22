/**
 * The light in New chat's bands, drawn with one material: square cells in an ordered dither, on one
 * grid across every band. A band's level part is a flat colour (Bands.tsx); this is what lies right
 * of the bend's centre: its quarter circle and its way down. Light falls on a band's inner edge and
 * thins out across it, equally thick all along the curve; it starts past the words' column, is
 * fullest in the bend and fades towards the page's foot. It never goes below the flat colour, so an
 * edge has no specks.
 *
 * Pure: geometry and colours in, one pixel per cell out. The page scales the picture up unsmoothed
 * and cuts it with the band's own path, so the cells and the edges are sharp on every screen and a
 * whole page of them is a few hundred kilobytes.
 */
import { STEPS, type Rgb } from './palette'

export interface PaintBand {
  /** Its edges, from the centre of the bend, in CSS pixels. */
  inner: number
  outer: number
  /** The step its flat part has, and the most its light reaches (palette.ts). */
  base: number
  peak: number
  /** Its colours by step (palette.ts, bandSteps). */
  steps: readonly Rgb[]
  /** How far below the bend's centre it is drawn. */
  below: number
  /** A cell's side in CSS pixels. */
  cell: number
}

export interface BandPicture {
  /** Its size in cells; its left edge is the bend's centre. */
  columns: number
  rows: number
  /** The rows over the bend's centre. */
  over: number
  pixels: Uint8ClampedArray<ArrayBuffer>
}

/** The 8 by 8 order in which cells turn to the next step. */
export const ORDER = (() => {
  let grid = [[0]]
  for (let n = 1; n < 8; n *= 2)
    grid = Array.from({ length: n * 2 }, (_, y) =>
      Array.from({ length: n * 2 }, (_, x) => {
        const quarter = y < n ? (x < n ? 0 : 2) : x < n ? 3 : 1
        return grid[y % n]![x % n]! * 4 + quarter
      }),
    )
  return Float64Array.from(grid.flat(), (v) => (v + 0.5) / 64)
})()

const smooth = (t: number) => {
  const u = t < 0 ? 0 : t > 1 ? 1 : t
  return u * u * (3 - 2 * u)
}

/**
 * The light's way along a band is counted from this far below the bend's centre, so that it sweeps
 * into the innermost bend, small as it is, as it does into the wide ones, and gathers in no corner.
 */
const PIVOT = 100
/** How far down the straight part counts as much as the quarter circle before it. */
const DOWN = 460

/** The way along a band at a place, from the bend's centre: 0 where it begins, 1 at its end. */
export const wayOf = (dx: number, dy: number) =>
  dy + PIVOT > 0 ? Math.atan2(dx, dy + PIVOT) / (Math.PI / 2) : 1 - (dy + PIVOT) / DOWN

/** How much of its light a band has along the way: 0 at the bend's start, 1 at its end, then on. */
export function along(p: number): number {
  if (p <= 0) return 0
  return smooth(p / 0.62) * (1 - 0.7 * smooth((p - 0.62) / 0.95))
}

/** How much of the light is left across a band, 0 at its inner edge to 1 at its outer one. */
export const across = (v: number) => (v <= 0 ? 1 : v >= 1 ? 0 : (1 - v) ** 1.1)

export function paintBand(band: PaintBand): BandPicture {
  const { inner, outer, base, peak, steps, below, cell } = band
  const columns = Math.ceil(outer / cell)
  const over = Math.ceil(outer / cell)
  const rows = over + Math.ceil(below / cell)
  const pixels = new Uint8ClampedArray(columns * rows * 4)
  const view = new Uint32Array(pixels.buffer)
  const colour = Uint32Array.from(steps, ([r, g, b]) => (255 << 24) | (b << 16) | (g << 8) | r)
  // A cell the edge runs through belongs to both of its bands: each is cut by its own path.
  const least = Math.max(0, inner - cell)
  const most = outer + cell
  for (let row = 0; row < rows; row++) {
    const dy = (over - row - 0.5) * cell
    for (let column = 0; column < columns; column++) {
      const dx = (column + 0.5) * cell
      const d = dy > 0 ? Math.sqrt(dx * dx + dy * dy) : dx
      if (d < least) continue
      if (d > most) break
      const light = along(wayOf(dx, dy)) * across((d - inner) / (outer - inner))
      // The grid is the same for every band: it is counted from the bend's centre.
      const order = ORDER[(((row - over) & 7) << 3) | (column & 7)]!
      const step = Math.floor(base + (peak - base) * light + order)
      view[row * columns + column] = colour[step > STEPS ? STEPS : step]!
    }
  }
  return { columns, rows, over, pixels }
}
