/**
 * Where everything on New chat stands (Home.tsx): the chat box low on the left, and around it one
 * band per chat. A band runs level under its title, turns once past the box's corner and goes down
 * beside it, so its edges are quarter circles around one centre and its hit area is its shape.
 *
 * Pure: sizes in, geometry out, in CSS pixels of the page. One distance (`gap`) stands between the
 * page's edge and the box, the box and the first band, and the last band and the page's top.
 */

/** The most bands a page shows. */
export const MOST = 5
/** The radius the box's corner is taken as; the first band's edge keeps `gap` from it. */
const CORNER = 16
/** The titles' sizes at a full-size window: the first chat, the second, the others. */
const TITLES = [72, 48, 36] as const
/** A title's line, as a share of its size, the space under it and the small line there. */
export const TITLE_LINE = 1.14
export const metaGap = (title: number) => 2 + Math.round(title * 0.055)
export const META_LINE = 1.4
/** The smallest the last titles get before a band is left out instead. */
const LEAST_TITLE = 22
const LEAST_TITLE_NARROW = 19
/** Below this much room over the box no band is drawn: the box has the page to itself. */
const LEAST_ROOM = 84
/** How far a title's page may be scaled up on a large window. */
const MOST_SCALE = 1.2

export interface HomeSpace {
  /** The page's size. */
  width: number
  height: number
  /** The chat box's height at rest: empty, with nothing over it. */
  box: number
  /** How many chats (or first steps) there are to show. */
  count: number
  /** Device pixels per CSS pixel: edges land on whole ones. */
  scale?: number
}

export interface HomeBand {
  /** 0 is the band at the chat box. */
  index: number
  /** Its edges, from the centre of the bend. */
  inner: number
  outer: number
  /** Its level part: from the page's left edge to the bend. */
  top: number
  height: number
  /** Its title's size when it fits on one line. */
  title: number
  /** The size of the line under the title. */
  meta: number
}

export interface HomeLayout {
  gap: number
  /** The chat box's width; its left edge and bottom keep `gap` from the page's. */
  box: number
  /** The centre of the bend. */
  cx: number
  cy: number
  /** The words' column: as wide as the chat box. */
  column: number
  bands: HomeBand[]
}

const clamp = (v: number, least: number, most: number) => Math.min(most, Math.max(least, v))

/** Which of the three sizes a band's title has. */
const tierOf = (index: number) => TITLES[Math.min(index, TITLES.length - 1)]!

const metaFor = (scale: number) => (scale >= 0.9 ? 16 : scale >= 0.66 ? 15 : 14)

/** The height of a title of `title` with its line of `meta` under it. */
export const wordsHeight = (title: number, meta: number, lines = 1) =>
  title * TITLE_LINE * lines + metaGap(title) + meta * META_LINE

/**
 * The scale at which `n` bands fill `room`, with the words `fill` of each band's height; never so
 * large that the first two bends leave `reach` (the room right of the bend's centre, less the
 * hole around the box).
 */
function scaleFor(n: number, room: number, reach: number, fill: number, most: number): number {
  let scale = most
  // The small line's size steps with the scale, so the answer is found from the top down.
  for (const meta of [16, 15, 14]) {
    const under = 5 + meta * META_LINE
    const fit = (bands: number, space: number) => {
      let titles = 0
      for (let i = 0; i < bands; i++) titles += tierOf(i) * TITLE_LINE
      return (space * fill - bands * under) / titles
    }
    scale = Math.min(most, fit(n, room), fit(Math.min(n, 2), reach))
    if (metaFor(scale) === meta) return scale
  }
  return scale
}

export function homeLayout(space: HomeSpace): HomeLayout {
  const { width, height, box: tall, count } = space
  const dpr = space.scale ?? 1
  const snap = (v: number) => Math.round(v * dpr) / dpr
  const narrow = width < 760
  const gap = Math.min(
    narrow ? 20 : width < 1160 ? 36 : width < 2100 ? 56 : 64,
    Math.max(16, Math.round(height * 0.06)),
  )
  const cy = snap(height - gap - tall + CORNER)
  const hole = CORNER + gap
  const room = cy - gap - hole
  // The last band would end `gap` from the page's right edge; the box keeps a usable width.
  const box = Math.round(
    Math.min(
      width - gap * 2,
      clamp(width - cy + CORNER - gap, narrow ? 400 : Math.max(440, width * 0.42), 900),
    ),
  )
  const cx = snap(gap + box - CORNER)
  const layout: HomeLayout = { gap, box, cx, cy, column: box, bands: [] }
  if (room < LEAST_ROOM || count < 1) return layout

  const reach = Math.max(0, width - cx - gap / 2 - hole)
  const fill = narrow ? 0.6 : 0.54
  const least = width < 1000 ? LEAST_TITLE_NARROW : LEAST_TITLE
  let n = Math.min(count, MOST)
  let scale = 0
  const most = clamp(width / 1672, 1, MOST_SCALE)
  for (; n > 0; n--) {
    scale = scaleFor(n, room, reach, fill, most)
    if (Math.round(tierOf(n - 1) * scale) >= least) break
  }
  if (n === 0) {
    n = 1
    scale = clamp((room * 0.7 - 24) / (TITLES[0] * TITLE_LINE), 0.3, 1)
  }
  const meta = metaFor(scale)
  const own = Array.from(
    { length: n },
    (_, i) => wordsHeight(tierOf(i) * scale, meta) / Math.max(fill, 0.01),
  )
  // Room left over makes the bands higher, the first two only while both bends stay whole; the
  // others by a quarter more than those at most, and what then is left stays the page's ground.
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)
  const spare = room / sum(own)
  const near = sum(own.slice(0, 2))
  const first = Math.max(Math.min(spare, reach / near), Math.min(1, spare))
  const rest = own.length > 2 ? (room - near * first) / sum(own.slice(2)) : 1
  const heights = own.map((h, i) => h * (i < 2 ? first : clamp(rest, 0.5, first * 1.25)))

  let inner = hole
  let edge = hole
  layout.bands = heights.map((h, index) => {
    edge += h
    const outer = snap(edge)
    const band: HomeBand = {
      index,
      inner,
      outer,
      top: cy - outer,
      height: outer - inner,
      title: Math.round(tierOf(index) * scale),
      meta,
    }
    inner = outer
    return band
  })
  return layout
}

/** A band's shape as a path, down to `foot` (its straight part goes on below the page). */
export function bandPath({ cx, cy }: HomeLayout, band: HomeBand, foot: number): string {
  const { inner: a, outer: b } = band
  return `M0 ${cy - b}H${cx}A${b} ${b} 0 0 1 ${cx + b} ${cy}V${foot}H${cx + a}V${cy}A${a} ${a} 0 0 0 ${cx} ${cy - a}H0Z`
}

/** How much of its size the first title keeps at least, to stay the largest on one line. */
const NEAR = 0.8

export interface TitleFit {
  size: number
  lines: 1 | 2
}

/**
 * How a title stands on its band: at the band's size on one line; else at the next of the page's
 * sizes that holds it, on one line or, where the band is high enough, on two. Only the first title,
 * whose size no other has, takes one in between: a page still has three at most. `width` and
 * `word`: the title's width and its longest word's at a size of 1.
 */
export function fitTitle(
  layout: HomeLayout,
  band: HomeBand,
  width: number,
  word: number,
): TitleFit {
  const { column } = layout
  if (width * band.title <= column) return { size: band.title, lines: 1 }
  const near = Math.floor(column / width)
  if (band.index === 0 && near >= band.title * NEAR) return { size: near, lines: 1 }
  const smaller = [...new Set(layout.bands.map((one) => one.title))].filter(
    (size) => size < band.title,
  )
  // A page of one or two bands still has the sizes a full one would.
  const scale = band.title / tierOf(band.index)
  for (const title of TITLES) {
    const size = Math.round(title * scale)
    if (size < band.title && !smaller.includes(size)) smaller.push(size)
  }
  smaller.sort((a, b) => b - a)
  const high = (size: number) => wordsHeight(size, band.meta, 2) <= band.height * 0.84
  let last: TitleFit = { size: band.title, lines: 1 }
  for (const size of smaller) {
    if (width * size <= column) return { size, lines: 1 }
    if (!high(size)) continue
    // Two lines never break evenly: a little less than twice the column.
    last = { size, lines: 2 }
    if (width * size <= column * 1.8 && word * size <= column) return last
  }
  return last
}
