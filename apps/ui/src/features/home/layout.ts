/**
 * Where everything on New chat stands (Home.tsx): the chat box low on the left, and around it one
 * band per chat. A band runs level under its title, turns once past the box's corner and goes down
 * beside it, so its edges are quarters of an ellipse around one centre and its hit area is its
 * shape. In most windows the quarters are circles; in a narrow or a very wide one the bands get
 * thinner or thicker on their way down instead, so the last one always comes to the floor at the
 * same distance from the page's edge.
 *
 * Pure: sizes in, geometry out, in CSS pixels of the page. One distance (`gap`) stands between the
 * page's edge and the box, the box and the first band, and the last band and the page's edges.
 */

/** The most bands a page shows. */
export const MOST = 5
/** The radius the box's corner is taken as; the first band's edge keeps `gap` from it. */
const CORNER = 16
/** The titles' sizes at a full-size window: the first chat, the second, the others. */
const TITLES = [72, 48, 36] as const
/** A title's line, as a share of its size, and the space under it. */
export const TITLE_LINE = 1.14
export const metaGap = (title: number) => 4 + Math.round(title * 0.11)
export const META_LINE = 1.4
/** What a chat said last, on a line of its own under a large title: a step larger, with its space. */
export const sayFor = (meta: number) => meta + 1
export const SAY_GAP = 3
/** The smallest the last titles get before a band is left out instead. */
const LEAST_TITLE = 20
const LEAST_TITLE_NARROW = 19
/** How much of a band's height its words take: the rest is what makes them a poster. */
const FILL = 0.62
/** Below this much room over the box no band is drawn: the box has the page to itself. */
const LEAST_ROOM = 84
/** How far the titles may be scaled up on a large window, and on a page with few of them. */
const MOST_SCALE = 1.2
const FEW_SCALE = 1.2
/** A band's leg is never thinner than this: then there are fewer bands, or none of them turns. */
const LEAST_LEG = 24
/** Legs get this much thicker than their band is high; what is left then goes to the level part. */
const MOST_STRETCH = 1.35
/** How far a title may run on over the start of the bend, before the light on it disturbs it. */
const OVER_BEND = 0.21
const OVER_FROM = 100

export interface HomeSpace {
  /** The page's size. */
  width: number
  height: number
  /** The chat box's height at rest: empty, with nothing over it. */
  box: number
  /** How much higher it stands now, as far as the bands make room for it (`roomFor`). */
  grown?: number
  /** How many chats (or first steps) there are to show. */
  count: number
  /** Device pixels per CSS pixel: edges land on whole ones. */
  scale?: number
}

export interface HomeBand {
  /** 0 is the band at the chat box. */
  index: number
  /** Its edges, from the centre of the bend: over it, and beside it. */
  inner: number
  outer: number
  innerX: number
  outerX: number
  /** Its level part: from the page's left edge to the bend. */
  top: number
  height: number
  /** Its title's size when it fits on one line. */
  title: number
  /** The size of the line under the title. */
  meta: number
  /** Whether what the chat said last has a line of its own there. */
  say: boolean
  /** How wide its words may be: the higher a band, the later its curve comes down to them. */
  column: number
}

export interface HomeLayout {
  gap: number
  /** The chat box's width; its left edge and bottom keep `gap` from the page's. */
  box: number
  /** The centre of the bend. */
  cx: number
  cy: number
  bands: HomeBand[]
}

const clamp = (v: number, least: number, most: number) => Math.min(most, Math.max(least, v))
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0)

/** Which of the three sizes a band's title has. */
const tierOf = (index: number) => TITLES[Math.min(index, TITLES.length - 1)]!

const metaFor = (scale: number) => (scale >= 0.86 ? 16 : scale >= 0.6 ? 15 : 14)

/** The height of a title of `title` with what stands under it. */
export const wordsHeight = (title: number, meta: number, lines = 1, say = false) =>
  title * TITLE_LINE * lines +
  metaGap(title) +
  meta * META_LINE +
  (say ? sayFor(meta) * META_LINE + SAY_GAP : 0)

/** How much of a grown chat box's height the bands make room for: nothing until it has used up the
    space it has, then in steps of three lines, so they do not move with every line typed. */
export function roomFor(grown: number, over: number, gap: number): number {
  const STEP = 66
  const free = Math.max(0, gap - 16)
  // A note over the box is there at once and stays: it gets just the room it needs.
  const need = grown + over - free
  return need <= 0 ? 0 : grown > 0 ? Math.ceil(need / STEP) * STEP : Math.ceil(need)
}

/** The scale at which `n` bands with `says` own lines fill `room`. */
function scaleFor(n: number, room: number, says: number, most: number): number {
  let scale = most
  // The small line's size steps with the scale, so the answer is found from the top down.
  for (const meta of [16, 15, 14]) {
    const fixed = n * (4 + meta * META_LINE) + says * (sayFor(meta) * META_LINE + SAY_GAP)
    let titles = 0
    for (let i = 0; i < n; i++) titles += tierOf(i) * (TITLE_LINE + 0.11)
    scale = Math.min(most, (room * FILL - fixed) / titles)
    if (metaFor(scale) === meta) return scale
  }
  return scale
}

/** How far past the bend's centre a band's words may go: under its curve, before its light. */
function past(inner: number, outer: number, outerX: number, words: number): number {
  const top = (inner + outer + words) / 2 + 10
  const curve = top >= outer ? 0 : outerX * Math.sqrt(1 - (top / outer) ** 2)
  return Math.floor(Math.min(curve, OVER_BEND * ((inner + outer) / 2 + OVER_FROM)))
}

export function homeLayout(space: HomeSpace): HomeLayout {
  const { width, height, box: tall, count, grown = 0 } = space
  const dpr = space.scale ?? 1
  const snap = (v: number) => Math.round(v * dpr) / dpr
  const narrow = width < 760
  const gap = Math.min(
    narrow ? 20 : width < 1160 ? 36 : width < 2100 ? 56 : 64,
    Math.max(16, Math.round(height * 0.06)),
  )
  const rest = height - gap - tall + CORNER
  const hole = CORNER + gap
  // As wide as leaves the bands a round bend; the box keeps a usable width.
  const box = Math.round(
    Math.min(
      width - gap * 2,
      clamp(width - rest + CORNER - gap, narrow ? 400 : Math.max(440, width * 0.42), 900),
    ),
  )
  const cy = snap(rest - grown)
  const room = cy - gap - hole
  let cx = snap(gap + box - CORNER)
  const layout: HomeLayout = { gap, box, cx, cy, bands: [] }
  if (room < LEAST_ROOM || count < 1) return layout

  const least = width < 1000 ? LEAST_TITLE_NARROW : LEAST_TITLE
  const large = clamp(width / 1672, 1, MOST_SCALE)
  let n = Math.min(count, MOST)
  let scale = 0
  let says = 0
  for (; n > 0; n--) {
    const most = large * (n <= 3 ? FEW_SCALE : 1)
    scale = scaleFor(n, room, 0, most)
    if (Math.round(tierOf(n - 1) * scale) < least) continue
    // The two large ones say what was said last, where that costs their size next to nothing.
    says = 0
    for (const some of [Math.min(2, n), 1]) {
      const with_ = scaleFor(n, room, some, most)
      if (with_ < Math.min(0.94, scale)) continue
      says = some
      scale = with_
      break
    }
    break
  }
  if (n === 0) {
    n = 1
    scale = clamp((room * 0.72 - 24) / (TITLES[0] * TITLE_LINE), 0.3, 1)
  }
  const meta = metaFor(scale)
  // Room left over makes the bands higher.
  const words = Array.from({ length: n }, (_, i) =>
    wordsHeight(tierOf(i) * scale, meta, 1, i < says),
  )
  const spare = room / sum(words)

  // Beside the box the bands share what is left up to `gap` from the page's edge.
  const beside = width - cx - gap - hole
  // Judged with the box at rest, so that the bend stays where it is when the box grows.
  const extra = Math.max(0, beside - MOST_STRETCH * (rest - gap - hole))
  if (extra) layout.cx = cx = snap(cx + extra)
  let stretch = (beside - extra) / room
  // Legs too thin to be seen as bands: one band fewer, and the others take its room.
  if (n > 3 && words[n - 1]! * spare * stretch < LEAST_LEG)
    return homeLayout({ ...space, count: n - 1 })
  const turns = words[n - 1]! * spare * stretch >= LEAST_LEG
  // No room beside the box: the bands run on past the page's edge and turn out of sight.
  if (!turns) {
    layout.cx = cx = snap(width + 8)
    stretch = 1
  }

  let at = 0
  let inner = hole
  let innerX = hole
  layout.bands = words.map((own, index) => {
    at += own * spare
    const outer = snap(hole + at)
    const outerX = snap(hole + at * stretch)
    const height = outer - inner
    const title = Math.round(tierOf(index) * scale)
    const band: HomeBand = {
      index,
      inner,
      outer,
      innerX,
      outerX,
      top: cy - outer,
      height,
      title,
      meta,
      say: index < says,
      column: turns ? Math.max(box, cx - gap + past(inner, outer, outerX, own)) : width - 2 * gap,
    }
    inner = outer
    innerX = outerX
    return band
  })
  return layout
}

/** Quiet's list over the chat box: its first chat, large, and each of the others, in px. */
export const QUIET_FIRST = 72
export const QUIET_ROW = 36
/** What stands between it and the box. */
export const QUIET_GAP = 10

export interface QuietLayout extends HomeLayout {
  /** How many chats have room over the box. */
  rows: number
}

/**
 * Quiet: the same figure turned down. The box stands where it always does, its list is right over
 * it, and two arcs without a colour of their own go around both. They begin where the list ends and
 * have no level part, so nothing is under the words.
 */
export function quietLayout(space: Omit<HomeSpace, 'grown'>): QuietLayout {
  const { width, count } = space
  const dpr = space.scale ?? 1
  const snap = (v: number) => Math.round(v * dpr) / dpr
  const base = homeLayout({ ...space, count: 0 })
  const { gap, cx, cy } = base
  const room = cy - CORNER - gap - QUIET_GAP
  const rows = Math.max(0, Math.min(count, 1 + Math.floor((room - QUIET_FIRST) / QUIET_ROW)))
  if (room < QUIET_FIRST || rows < 1) return { ...base, rows: 0 }
  const list = QUIET_FIRST + (Math.max(rows, 3) - 1) * QUIET_ROW
  const up = cy - gap
  const beside = width - gap - cx
  const thick = Math.min(150, Math.max(44, (up - list - gap) * 0.36))
  // Around the list, or as far out as the page lets them; the last one lands where it does with
  // the bands, at `gap` from the page's edge.
  const inner = snap(Math.max(CORNER + gap, Math.min(list + gap * 1.1, up - thick * 1.72)))
  const outer = inner + thick * 1.72
  const k = Math.min(MOST_STRETCH, beside / outer)
  // Not enough room beside the box for an arc that is seen as one.
  if (inner * k < CORNER + 12 || thick * k < LEAST_LEG) return { ...base, rows }
  const edges = [inner, snap(inner + thick), snap(outer)]
  const bands = [0, 1].map((index): HomeBand => ({
    index,
    inner: edges[index]!,
    outer: edges[index + 1]!,
    innerX: snap(edges[index]! * k),
    outerX: snap(edges[index + 1]! * k),
    top: cy - edges[index + 1]!,
    height: edges[index + 1]! - edges[index]!,
    title: 0,
    meta: 0,
    say: false,
    column: 0,
  }))
  return { ...base, cx: snap(cx + Math.max(0, beside - k * outer)), bands, rows }
}

/** A band's shape as a path, down to `foot` (its straight part goes on below the page). */
export function bandPath(
  { cx, cy }: Pick<HomeLayout, 'cx' | 'cy'>,
  band: Pick<HomeBand, 'inner' | 'outer' | 'innerX' | 'outerX'>,
  foot: number,
): string {
  const { inner: a, outer: b, innerX: ax, outerX: bx } = band
  return `M0 ${cy - b}H${cx}A${bx} ${b} 0 0 1 ${cx + bx} ${cy}V${foot}H${cx + ax}V${cy}A${ax} ${a} 0 0 0 ${cx} ${cy - a}H0Z`
}

/** How wide some letters are at a size of 1 without tracking, which comes per letter. */
export interface Letters {
  width: number
  letters: number
}

/** A title's width and those of its pieces (words.ts, measureTitle). */
export interface TitleWidths extends Letters {
  /** The pieces a line can break between, and the space after each: none after a hyphen. */
  words: readonly Letters[]
  spaces: readonly number[]
}

/** The titles' tracking in em: large letters stand close, small ones need their air. */
export const trackingOf = (size: number) =>
  -0.018 - 0.028 * Math.min(1, Math.max(0, (size - 18) / 30))

/** How wide letters are in px at a size. */
export const widthAt = ({ width, letters }: Letters, size: number) =>
  Math.max(0, width + letters * trackingOf(size)) * size

export interface TitleFit {
  size: number
  lines: 1 | 2
  /** What the chat said last keeps its own line. */
  say: boolean
  /** It does not fit even so: it goes out at the end of its last line, its hint says all of it. */
  cut: boolean
}

/** One step down: a title too long for its size gets this, on one line or on two. */
const STEP = 0.86
/** How much of a band's height two lines and what is under them may take. */
const FULL = 0.85
/** Two lines are not set smaller than this share of the band's size: then the title is cut. */
const LEAST_STEP = 0.6
/** The smallest title there is, in px. */
const LEAST_SIZE = 17

/** Whether a band holds a title so, with what stands under it and some air. */
export const hasRoom = (
  { height, meta }: HomeBand,
  { size, lines }: Pick<TitleFit, 'size' | 'lines'>,
  say: boolean,
) => wordsHeight(size, meta, lines, say) <= height * FULL

/** How many lines a title takes, broken the way a browser breaks it. */
export function linesIn({ words, spaces }: TitleWidths, size: number, column: number): number {
  // A little air: kerning across a break is not in the pieces' widths.
  const room = column * 0.99
  let lines = 1
  let at = 0
  words.forEach((piece, i) => {
    const word = widthAt(piece, size)
    if (at > 0 && at + word > room) {
      lines += 1
      at = 0
    }
    // A word longer than a line is broken anywhere.
    const more = at === 0 ? Math.max(0, Math.ceil(word / room) - 1) : 0
    lines += more
    at += word - more * room + (spaces[i] ?? 0) * size
  })
  return lines
}

/**
 * How a title stands on its band: at the band's size on one line; else one step smaller, on one
 * line or, where the band is high enough, on two. So a page has few sizes, and which chat comes
 * first never depends on how long its name is.
 */
export function fitTitle(band: HomeBand, title: TitleWidths): TitleFit {
  const { column } = band
  if (widthAt(title, band.title) <= column)
    return { size: band.title, lines: 1, say: band.say, cut: false }
  const step = Math.round(band.title * STEP)
  if (widthAt(title, step) <= column) return { size: step, lines: 1, say: band.say, cut: false }
  const high = (size: number, say: boolean) => hasRoom(band, { size, lines: 2 }, say)
  for (const say of band.say ? [true, false] : [false]) {
    // Its own line is worth a little of the title's size, not more.
    const least = Math.max(LEAST_SIZE, Math.ceil(band.title * (say ? 0.72 : LEAST_STEP)))
    for (let size = step; size >= least; size--)
      if (high(size, say) && linesIn(title, size, column) <= 2)
        return { size, lines: 2, say, cut: false }
  }
  const size = Math.round(band.title * 0.72)
  return size >= LEAST_SIZE && high(size, false)
    ? { size, lines: 2, say: false, cut: true }
    : { size: step, lines: 1, say: band.say, cut: true }
}
