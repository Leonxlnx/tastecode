/**
 * The light in New chat's bands, drawn with one material: square cells in an ordered dither, on one
 * grid across every band. A band's level part is a flat colour (Bands.tsx); this is what lies right
 * of the bend's centre: its quarter circle and its way down. Light falls on a band's inner edge and
 * thins out across it, equally thick all along the curve; it begins past the words' column along a
 * loose ray from the centre, is fullest in the bend and fades towards the page's foot. It never goes
 * below the flat colour, so an edge has no specks.
 *
 * Pure: geometry and colours in, one pixel per cell out. The page scales the picture up unsmoothed
 * and cuts it with the band's own path, so the cells and the edges are sharp on every screen and a
 * whole page of them is a few hundred kilobytes.
 */
import { besideOf } from './layout'
import { STEPS, type Rgb } from './palette'

export interface PaintBand {
  /** Its edges, as distances from the centre of the bend, in CSS pixels. */
  inner: number
  outer: number
  /** The most steps its light reaches (palette.ts, of STEPS). */
  peak: number
  /** Its colours by step (palette.ts, bandSteps); the first is its flat colour. */
  steps: readonly Rgb[]
  /** How far below the bend's centre it is drawn. */
  below: number
  /** A cell's side in CSS pixels. */
  cell: number
  /** A wallpaper leads on the page: the band comes apart into it, cell by cell. */
  open?: boolean
  /** The bend it turns around, where that is no circle (layout.ts, Bend). */
  hole?: number
  squeeze?: number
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

/** A number from 0 to 1 for a place on a grid, always the same one. */
function chance(x: number, y: number): number {
  let n = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1)
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d)
  n = Math.imul(n ^ (n >>> 12), 0x297a2d39)
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296
}

/** Slow, soft unevenness, -1 to 1: `chance` at whole places, smooth between them. */
export function drift(x: number, y: number): number {
  const [left, top] = [Math.floor(x), Math.floor(y)]
  const [across, down] = [smooth(x - left), smooth(y - top)]
  const row = (at: number) => chance(left, at) * (1 - across) + chance(left + 1, at) * across
  return (row(top) * (1 - down) + row(top + 1) * down) * 2 - 1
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

/** Where the first cells of the light are: past the end of the words, on every band. */
const START = 0.09
/** How far apart the first cells of two rows may be, so no edge of dots stands there. */
const LOOSE = 0.09

/** How much of its light a band has along the way: 0 at the bend's start, 1 past its middle, and
    most of it still on the way down, so the light has the band's shape and is no spot in it. */
export function along(p: number): number {
  if (p <= START) return 0
  return smooth((p - START) / 0.52) * (1 - 0.55 * smooth((p - 0.7) / 1.1))
}

/** How much of the light is left across a band, 0 at its inner edge to 1 at its outer one. */
export const across = (v: number) => (v <= 0 ? 1 : v >= 1 ? 0 : (1 - v) ** 1.1)

/** How far the light of a working band reaches before and behind its brightest place, and how
    strong it is there. */
const RUN_AHEAD = 0.36
const RUN_BEHIND = 0.5
const RUN_SHARE = 0.55
/** Where that light is, from just before a band's first cells to past the floor. */
const RUN_FROM = START - RUN_AHEAD
const RUN_TO = 2
/** Where it stands while the agent works: in the bend, where it is seen best. */
export const RUN_STILL = 0.62

/** Where it is after a share of its way: it `comes` to rest where it stands, and later goes on from
    there. Its tail leaves the band too. */
export const headAt = (share: number, comes: boolean) =>
  comes
    ? RUN_STILL - (RUN_STILL - RUN_FROM) * (1 - share) ** 3
    : RUN_STILL + (RUN_TO + RUN_BEHIND - RUN_STILL) * share ** 2

/** The light that runs along a band while its agent works, at `head`: a slow swell that comes and
    goes in the same cells as the rest. It rises out of the flat colour, which has none. */
export function running(p: number, head: number): number {
  const behind = head - p
  const lit = behind < 0 ? 1 + behind / RUN_AHEAD : 1 - behind / RUN_BEHIND
  return smooth(lit) * smooth((p - START) / 0.3)
}

/** How uneven the light is across a band and along it, so no tone ends on one straight line. */
const UNEVEN = 0.045
/** How many steps the dither mixes where the light is full: its cells are seen in every tone, and
    no tone has an edge. At the light's end it is one step, so the flat colour stays clean. */
const SPREAD = 4
/** The size of its patches, in cells. */
const PATCH = 13
/** From here on along an open band no cell is cut by its edge: each is there or it is not. */
const WHOLE_FROM = 0.34

/** Where an open band begins to come apart, and over how much of its way it is gone. */
const OPEN_FROM = 0.02
const OPEN_OVER = 0.56
/** How much further its inner edge reaches than its outer one: the last of a band is a thin arc. */
const OPEN_EDGE = 0.4

/** How much of an open band is left at a place along it (`p`) and across it (`v`), 1 to 0. */
export const remains = (p: number, v: number) =>
  1 - smooth((p - OPEN_FROM - OPEN_EDGE * across(v) ** 3) / OPEN_OVER)

/** Fewer cells than this are left out, and as few holes are closed: a band comes apart in a pattern,
    and never in crumbs. */
const CRUMBS = 0.14
const whole = (left: number) => (left < CRUMBS ? 0 : left > 1 - CRUMBS ? 1 : left)

/** How much of an open band the light that runs brings back where it passes: it goes out where the
    band's last cells are, so none of it stands alone on the wallpaper. */
export const wakes = (p: number) => 0.8 * (1 - smooth((p - 0.7) / 0.4))

/** What a picture is made of, cell by cell: what stays the same while light runs along a band. */
interface Cells {
  columns: number
  rows: number
  over: number
  /** The cells of the band, and for each its place along it, across it, and its turn to step up. */
  at: Uint32Array
  way: Float32Array
  side: Float32Array
  order: Float32Array
}

/** The radius of the edge that goes through a place, in a bend that is no circle. */
function radiusAt(dx: number, dy: number, hole: number, squeeze: number): number {
  if (dy <= 0) return dx <= hole ? dx : hole + (dx - hole) / squeeze
  let low = Math.hypot(dx, dy)
  let high = Math.hypot(dx / squeeze, dy) + hole
  for (let i = 0; i < 12; i++) {
    const radius = (low + high) / 2
    const across = dx / besideOf({ hole, squeeze }, radius)
    const up = dy / radius
    if (across * across + up * up > 1) low = radius
    else high = radius
  }
  return (low + high) / 2
}

function cellsOf(band: PaintBand): Cells {
  const { inner, outer, below, cell, open = false, hole = 0, squeeze = 1 } = band
  const round = squeeze >= 1
  const columns = Math.ceil(besideOf({ hole, squeeze }, outer) / cell)
  const over = Math.ceil(outer / cell)
  const rows = over + Math.ceil(below / cell)
  const most = columns * rows
  const at = new Uint32Array(most)
  const way = new Float32Array(most)
  const side = new Float32Array(most)
  const order = new Float32Array(most)
  let count = 0
  // A cell the edge runs through belongs to both of its bands: each is cut by its own path.
  const slack = cell / Math.max(1, outer - inner)
  /** Nearer to an edge than this a cell is cut by it. */
  const cutOff = 0.5 * slack
  for (let row = 0; row < rows; row++) {
    const dy = (over - row - 0.5) * cell
    for (let column = 0; column < columns; column++) {
      const dx = (column + 0.5) * cell
      const radius = round ? (dy <= 0 ? dx : Math.hypot(dx, dy)) : radiusAt(dx, dy, hole, squeeze)
      const v = (radius - inner) / (outer - inner)
      if (v < -slack) continue
      if (v > 1 + slack) break
      // The grid is the same for every band: it is counted from the bend's centre.
      const down = row - over
      const uneven = drift(column / PATCH, down / PATCH)
      at[count] = row * columns + column
      const p = wayOf(round ? dx : (dx * radius) / besideOf({ hole, squeeze }, radius), dy)
      if (open && p > WHOLE_FROM && (v < cutOff || v > 1 - cutOff)) continue
      way[count] = p - LOOSE * (1 - smooth(p / 0.4)) * chance(column, down)
      side[count] = v <= 0 || v >= 1 ? v : Math.min(1, Math.max(0, v + UNEVEN * uneven))
      order[count] = ORDER[((down & 7) << 3) | (column & 7)]!
      count++
    }
  }
  return { columns, rows, over, at: at.subarray(0, count), way, side, order }
}

const packed = (steps: readonly Rgb[]) =>
  Uint32Array.from(steps, ([r, g, b]) => (255 << 24) | (b << 16) | (g << 8) | r)

function light(cells: Cells, band: PaintBand, colour: Uint32Array, head: number | null) {
  const { columns, rows, over, at, way, side, order } = cells
  const pixels = new Uint8ClampedArray(columns * rows * 4)
  const view = new Uint32Array(pixels.buffer)
  const { peak, open = false } = band
  for (let i = 0; i < at.length; i++) {
    const p = way[i]!
    const v = side[i]!
    let reach = along(p) * across(v) * peak
    let left = open ? whole(remains(p, v)) : 1
    if (head !== null) {
      // At rest it is a little darker than the others, so the light that runs is seen on it.
      reach *= 0.8
      const run = running(p, head) * (v <= 0 ? 1 : v >= 1 ? 0 : (1 - v) ** 0.55)
      reach += (STEPS - 1 - reach) * run * RUN_SHARE
      if (open) left = whole(Math.max(left, run * wakes(p)))
    }
    // The cells whose turn comes first stay longest: they are the brighter ones.
    if (left < 1 && 1 - order[i]! >= left) continue
    const spread = 1 + (SPREAD - 1) * smooth(reach / 5)
    const step = Math.floor(reach + order[i]! * spread - (spread - 1) / 2)
    view[at[i]!] = colour[step > STEPS ? STEPS : step < 0 ? 0 : step]!
  }
  return { columns, rows, over, pixels }
}

/** A band's picture; with `head`, light stands there on its way along the band. */
export const paintBand = (band: PaintBand, head: number | null = null): BandPicture =>
  light(cellsOf(band), band, packed(band.steps), head)

/** The pictures of a band light runs along: what stays the same is worked out once. */
export function runner(band: PaintBand): (head: number) => BandPicture {
  const cells = cellsOf(band)
  const colour = packed(band.steps)
  return (head) => light(cells, band, colour, head)
}
