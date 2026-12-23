/**
 * Where everything on New chat stands (Home.tsx): the chat box low on the left, and around it one
 * band per chat. A band runs level under its title, turns once past the box's corner and goes down
 * beside it, as wide there as it is high here: every edge is a quarter of a circle around one
 * centre, on every page. One too narrow for all of them shows the inner ones whole and has the
 * outer ones run out at its right edge; one with width to spare has a longer level part.
 *
 * Pure: sizes in, geometry out, in CSS pixels of the page. One distance (`gap`) stands between the
 * page's edge and the box, and the box and the first band.
 */

/** The titles' sizes in a full window, from the band at the chat box outwards: they are what the
    bands' heights are made of, whatever a chat's state is, so no band moves when one changes. */
const TITLES = [72, 48, 36, 36, 36] as const
/** The most bands a page shows, and the most in a window of little height. */
export const MOST = TITLES.length
const MOST_LOW = 4
/** Below this much room over the box a window has little height: about 850 px of it. */
const LOW_ROOM = 530
/** The radius the box's corner is taken as; the first band's edge keeps `gap` from it. */
const CORNER = 16
/** A title's line, as a share of its size, and the space under it. */
export const TITLE_LINE = 1.14
export const metaGap = (title: number) => 4 + Math.round(title * 0.11)
export const META_LINE = 1.4
/** What a chat said last may go on on a second line: its space over it. */
export const SAY_GAP = 0
/** The smallest the last titles get before a band is left out instead. */
const LEAST_TITLE = 19
/** How much of a band's height its words take: the rest is what makes them a poster. So much gives
    five chats in a full window the sizes of TITLES exactly. */
const FILL = 0.615
/** Below this much room over the box no band is drawn: the box has the page to itself. */
const LEAST_ROOM = 84
/** How far everything may be scaled up on a large window, and titles on a page with few of them. */
const MOST_SCALE = 1.25
const FEW_SCALE = 1.2
/** What stands between the end of a title and the light that begins past the bend's centre. */
const CLEAR = 24

export interface HomeSpace {
  /** The page's size. */
  width: number
  height: number
  /** The chat box's height at rest: empty, with nothing over it. */
  box: number
  /** How many chats there are to show. */
  count: number
  /** Device pixels per CSS pixel: edges land on whole ones. */
  scale?: number
  /** The cells the edges are cut on, if they are (palette.ts, stepOf): the bend's centre is on one. */
  step?: number | undefined
}

export interface HomeBand {
  /** 0 is the band at the chat box. */
  index: number
  /** Its edges, as distances from the centre of the bend. */
  inner: number
  outer: number
  /** Its level part: from the page's left edge to the bend. */
  top: number
  height: number
  /** Its title's largest size, when it fits on one line. */
  title: number
  /** The size of the line under the title. */
  meta: number
  /** Whether what the chat said last has a line of its own there. */
  say: boolean
  /** How wide its words may be. */
  column: number
}

/** The bend all edges turn around. */
export interface Bend {
  /** Its centre. */
  cx: number
  cy: number
  /** Its edges go in steps of so many pixels. */
  step?: number | undefined
}

export interface HomeLayout extends Bend {
  gap: number
  /** The chat box's width; its left edge and bottom keep `gap` from the page's. */
  box: number
  bands: HomeBand[]
}

const clamp = (v: number, least: number, most: number) => Math.min(most, Math.max(least, v))
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0)

/** The small line's size, which steps with the titles'. */
const metaFor = (scale: number) =>
  scale >= 1.15 ? 20 : scale >= 1.06 ? 18 : scale >= 0.86 ? 16 : scale >= 0.6 ? 15 : 14

/** The height of a title of `title` with what stands under it. */
export const wordsHeight = (title: number, meta: number, lines = 1, say = false) =>
  title * TITLE_LINE * lines +
  metaGap(title) +
  meta * META_LINE +
  (say ? meta * META_LINE + SAY_GAP : 0)

/**
 * How far the bands go up for a chat box that grew: not at all until it has used up the space over
 * it, then in steps of three lines, so they do not move with every line typed. They go as they are,
 * the outer ones out over the page's top: none is laid out or drawn again.
 */
export function roomFor(grown: number, over: number, gap: number): number {
  const STEP = 66
  const free = Math.max(0, gap - 16)
  // A note over the box is there at once and stays: it gets just the room it needs.
  const need = grown + over - free
  return need <= 0 ? 0 : grown > 0 ? Math.ceil(need / STEP) * STEP : Math.ceil(need)
}

/** The scale at which bands with these titles, `says` of them with two lines, fill `room`. */
function scaleFor(titles: readonly number[], room: number, says: number, most: number): number {
  let scale = most
  // The small line's size steps with the scale, so the answer is found from the top down.
  for (const meta of [20, 18, 16, 15, 14]) {
    const fixed = titles.length * (4 + meta * META_LINE) + says * (meta * META_LINE + SAY_GAP)
    scale = Math.min(most, (room * FILL - fixed) / (sum(titles) * (TITLE_LINE + 0.11)))
    if (metaFor(scale) >= meta) return scale
  }
  return scale
}

export function homeLayout(space: HomeSpace): HomeLayout {
  const { width, height, box: tall } = space
  const dpr = space.scale ?? 1
  const snap = (v: number) => Math.round(v * dpr) / dpr
  const narrow = width < 760
  const gap = Math.min(
    narrow ? 20 : width < 1160 ? 36 : width < 2100 ? 56 : 64,
    Math.max(16, Math.round(height * 0.06)),
  )
  const step = space.step ?? 0
  const onGrid = (v: number) => (step ? Math.round(v / step) * step : v)
  // Steps are counted from the page's lower left corner, as a wallpaper's are.
  const cy = height - onGrid(height - snap(height - gap - tall + CORNER))
  const hole = CORNER + gap
  // As wide as leaves room beside it for whole quarters of a circle; it keeps a usable width.
  const box = Math.round(
    Math.min(
      width - gap * 2,
      clamp(width - cy + CORNER - gap, narrow ? 400 : Math.max(440, width * 0.42), 900),
    ),
  )
  const room = cy - gap - hole
  let cx = snap(gap + box - CORNER)
  const layout: HomeLayout = { gap, box, cx, cy, step: space.step, bands: [] }
  if (room < LEAST_ROOM || space.count < 1) return layout

  const large = clamp(width / 1672, 1, MOST_SCALE)
  let titles: readonly number[] = TITLES.slice(
    0,
    Math.min(space.count, room < LOW_ROOM ? MOST_LOW : MOST),
  )
  let scale = 0
  let says = 0
  for (; titles.length > 0; titles = titles.slice(0, -1)) {
    const n = titles.length
    const most = large * (n <= 3 ? FEW_SCALE : 1)
    scale = scaleFor(titles, room, 0, most)
    if (Math.round(titles.at(-1)! * scale) < LEAST_TITLE) continue
    // The two large ones say what was said last, where that costs their size next to nothing.
    says = 0
    for (const some of [Math.min(2, n), 1]) {
      const with_ = scaleFor(titles, room, some, most)
      if (with_ < Math.min(0.94, scale)) continue
      says = some
      scale = with_
      break
    }
    break
  }
  if (!titles.length) {
    titles = TITLES.slice(0, 1)
    scale = clamp((room * 0.72 - 24) / (titles[0]! * TITLE_LINE), 0.3, 1)
  }
  const meta = metaFor(scale)
  // Room left over makes the bands higher.
  const words = titles.map((title, i) => wordsHeight(title * scale, meta, 1, i < says))
  const spare = room / sum(words)

  // Width to spare goes to the level part, so the last band ends at `gap` from the page's edge.
  cx = onGrid(snap(cx + Math.max(0, width - cx - hole - gap - room)))
  layout.cx = cx
  const column = Math.max(box, cx - gap - CLEAR)

  let at = 0
  let inner = hole
  layout.bands = words.map((own, index) => {
    at += own * spare
    const outer = snap(hole + at)
    const band: HomeBand = {
      index,
      inner,
      outer,
      top: cy - outer,
      height: outer - inner,
      title: Math.round(titles[index]! * scale),
      meta,
      say: index < says,
      column,
    }
    inner = outer
    return band
  })
  return layout
}

/** Quiet's sizes in a full window: its first chat's title, and the others'. */
const QUIET_TITLE = 32
const QUIET_NAME = 16
/** Its first title shares its line with a project and a time: it is no larger than this many of it
    in the box's width, so that a name of three words fits. */
const QUIET_ACROSS = 17.5
/** How high they stand: the first chat with its line, and each of the others. */
const QUIET_FIRST = 104
const QUIET_ROW = 46
/** The most chats it has. */
export const QUIET_MOST = 7

/** How high Quiet's lines are, as shares of their size, and the space between its first chat's name
    and its small line. */
export const QUIET_LINE = 1.2
export const QUIET_SMALL = 1.5
export const QUIET_GAP = 5

export interface QuietLayout extends HomeLayout {
  /** The first chat's title and its small line, and the others' names, in px. */
  first: number
  name: number
  /** The first chat's title when it needs two lines. */
  two: number
}

/**
 * Quiet: the same figure turned down. The list is right over the chat box, and each of its chats
 * has an arc as thin as its row, which begins as a line where the row ends (`arcPath`), goes to the
 * page's other side and turns there, the last one `gap` from its edge.
 */
export function quietLayout(space: HomeSpace): QuietLayout {
  const { width } = space
  const dpr = space.scale ?? 1
  const snap = (v: number) => Math.round(v * dpr) / dpr
  const base = homeLayout({ ...space, count: 0 })
  const { gap, cx, cy, box } = base
  const large = clamp(width / 1672, width < 760 ? 0.86 : 0.92, MOST_SCALE)
  const first = snap(QUIET_FIRST * large)
  const row = snap(QUIET_ROW * large)
  const hole = CORNER + gap
  const room = cy - gap - hole
  const sizes = {
    first: Math.round(Math.min(QUIET_TITLE * large, box / QUIET_ACROSS)),
    name: Math.round(QUIET_NAME * large),
  }
  // Two lines keep a little air to the row over them and to the box.
  const two = Math.min(
    sizes.first,
    Math.floor((first - 8 - QUIET_GAP - QUIET_SMALL * sizes.name) / (2 * QUIET_LINE)),
  )
  const count = Math.min(
    space.count,
    QUIET_MOST,
    room < first ? 0 : 1 + Math.floor((room - first) / row),
  )
  let inner = hole
  const bands = Array.from({ length: count }, (_, index): HomeBand => {
    const height = index ? row : first
    const band: HomeBand = {
      index,
      inner,
      outer: inner + height,
      top: cy - inner - height,
      height,
      title: index ? sizes.name : sizes.first,
      meta: sizes.name - 1,
      say: false,
      column: box,
    }
    inner += height
    return band
  })
  const spare = width - cx - inner - gap
  return { ...base, cx: snap(cx + Math.max(0, spare)), bands, ...sizes, two }
}

/** How thick an arc of Quiet's is where it begins, and by which angle it is as wide as its row. */
const LINE = 2
const GROWN = 1.15
/** The edges of an arc that begins as a line at the radius `line`, at an angle from the top. */
export function arcAt(
  { inner, outer }: Pick<HomeBand, 'inner' | 'outer'>,
  line: number,
  angle: number,
): { inner: number; outer: number; grown: number } {
  const t = clamp(angle / GROWN, 0, 1)
  const grown = t * t * (3 - 2 * t)
  const to = (from: number, end: number) => from + (end - from) * grown
  return { inner: to(line - LINE / 2, inner), outer: to(line + LINE / 2, outer), grown }
}

/** Such an arc as a path: level from `from` to the bend, then opening, down to `foot`. */
export function arcPath(
  { cx, cy }: Bend,
  band: Pick<HomeBand, 'inner' | 'outer'>,
  line: number,
  from: number,
  foot: number,
): string {
  const angles = Array.from({ length: 41 }, (_, i) => (i / 40) * (Math.PI / 2))
  const edge = (side: 'inner' | 'outer') =>
    angles.map((angle) => {
      const radius = arcAt(band, line, angle)[side]
      return `${(cx + radius * Math.sin(angle)).toFixed(1)} ${(cy - radius * Math.cos(angle)).toFixed(1)}`
    })
  const at = Math.min(from, cx)
  return `M${at} ${cy - line - LINE / 2}L${edge('outer').join('L')}V${foot}H${cx + band.inner}L${edge('inner').reverse().join('L')}L${at} ${cy - line + LINE / 2}Z`
}

/** The outline of a band `inset` pixels inside it, down to `foot`: where the focus is. */
export function ringPath(
  bend: Bend,
  { inner, outer }: Pick<HomeBand, 'inner' | 'outer'>,
  foot: number,
  inset: number,
): string {
  const { cx, cy } = bend
  const [r, R] = [inner + inset, outer - inset]
  return `M${inset} ${cy - R}H${cx}A${R} ${R} 0 0 1 ${cx + R} ${cy}V${foot}M${cx + r} ${foot}V${cy}A${r} ${r} 0 0 0 ${cx} ${cy - r}H${inset}V${cy - R}`
}

/** An edge cut on cells of `step`, each of them in or out as a whole: how far right of the bend's
    centre it is in every row of them, from the centre up. */
export const stairOf = (radius: number, step: number): number[] =>
  Array.from({ length: Math.round(radius / step) }, (_, row) => {
    const up = Math.min(1, ((row + 0.5) * step) / radius)
    return Math.round((radius * Math.sqrt(1 - up * up)) / step) * step
  })

/** A band's shape as a path, down to `foot` (its straight part goes on below the page). */
export function bandPath(
  bend: Bend,
  { inner, outer }: Pick<HomeBand, 'inner' | 'outer'>,
  foot: number,
): string {
  const { cx, cy, step } = bend
  if (!step)
    return `M0 ${cy - outer}H${cx}A${outer} ${outer} 0 0 1 ${cx + outer} ${cy}V${foot}H${cx + inner}V${cy}A${inner} ${inner} 0 0 0 ${cx} ${cy - inner}H0Z`
  const [out, back] = [stairOf(outer, step), stairOf(inner, step)]
  const down = out.map((right, row) => `H${cx + right}V${cy - row * step}`).reverse()
  const up = back.map((right, row) => `H${cx + right}V${cy - (row + 1) * step}`)
  return `M0 ${cy - out.length * step}${down.join('')}V${foot}${up.join('')}H0Z`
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
  /** It does not fit even so: it ends in dots after a whole word, its hint says all of it. */
  cut: boolean
}

/** A band as high as this may have its title on two lines. */
const TWO_FROM = 140
/** How much of a band's height two lines and what is under them may take. */
const FULL = 0.86
/** The same for what a chat says on a line of its own, where the facts' line has room for it too: a
    low band with three lines has no air. */
export const AIRY = 0.79
/** Two lines are not set smaller than this share of the band's size. */
const LEAST_STEP = 0.7

/** Whether a band holds a title so, with what stands under it and some air. */
export const hasRoom = (
  { height, meta }: HomeBand,
  { size, lines }: Pick<TitleFit, 'size' | 'lines'>,
  say: boolean,
  full = FULL,
) => wordsHeight(size, meta, lines, say) <= height * full

/** The size two lines have on a band, whatever they say; none where it is not high enough. */
function sizeOfTwo(band: HomeBand, say: boolean): number | null {
  if (band.height < TWO_FROM) return null
  for (let size = band.title; size >= band.title * LEAST_STEP; size--)
    if (hasRoom(band, { size, lines: 2 }, say)) return size
  return null
}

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
 * How a title stands on its band: at the band's size on one line; else, on a high band, on two at
 * the one size two lines have there; else cut. So a page has few sizes, and they never depend on
 * how long a name is.
 */
export function fitTitle(band: HomeBand, title: TitleWidths): TitleFit {
  const { column } = band
  const one = { size: band.title, lines: 1, say: band.say } as const
  if (widthAt(title, band.title) <= column) return { ...one, cut: false }
  for (const say of band.say ? [true, false] : [false]) {
    const size = sizeOfTwo(band, say)
    if (size === null) continue
    // At that size it may need only one of them: then the other is no gap under it.
    const lines = linesIn(title, size, column)
    return lines === 1
      ? { size, lines, say: band.say, cut: false }
      : { size, lines: 2, say, cut: lines > 2 }
  }
  return { ...one, cut: true }
}

/** What a chat that waits asks for, in larger letters than small print: its line. */
export const ASK_LINE = 1.4
/** How much of its band a chat that waits may take: its white is the whole band's. */
const ASK_FULL = 0.88
/** The space over the buttons, and how high they are: on a band with room, and on a lower one. */
const ACTS_WIDE = { over: 24, act: 44, above: 10 } as const
const ACTS_CLOSE = { over: 14, act: 38, above: 6 } as const

export interface AskFit {
  /** The name's size, and the size of what is asked. */
  title: number
  ask: number
  /** The space between the small line and what is asked. */
  above: number
  /** The space over the answers, and their height. */
  over: number
  act: number
  /** The height of all of it. */
  height: number
}

/** How a chat that waits stands on its band: its name, its small line, what it asks for, and under
    that the answers. None where the band is too low for all of it. */
export function fitAsk({ height, title, meta }: HomeBand): AskFit | null {
  for (const [times, room] of [
    [3, ACTS_WIDE],
    [2.6, ACTS_WIDE],
    [2.6, ACTS_CLOSE],
    [2.1, ACTS_CLOSE],
  ] as const) {
    const size = Math.round(Math.min(title, meta * times))
    const ask = Math.round(Math.min(size * 0.56, meta * 1.65))
    const { over, act, above } = room
    const all =
      size * TITLE_LINE + metaGap(size) + meta * META_LINE + above + ask * ASK_LINE + over + act
    if (all <= height * ASK_FULL) return { title: size, ask, above, over, act, height: all }
  }
  return null
}

/**
 * The same for a chat that wants you and has something to say. That is worth more than a large
 * name: where two lines leave no room for it, a name that fits on one at the size `near` has it.
 * `full`: how much of the band all of it may take.
 */
export function fitSaying(band: HomeBand, title: TitleWidths, near: number, full = FULL): TitleFit {
  const fit = fitTitle(band, title)
  if (fit.say || hasRoom(band, fit, true, full)) return { ...fit, say: true }
  const small = { size: near, lines: 1 } as const
  return widthAt(title, near) <= band.column && hasRoom(band, small, true, full)
    ? { ...small, say: true, cut: false }
    : fit
}
