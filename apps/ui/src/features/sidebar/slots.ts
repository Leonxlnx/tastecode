/**
 * Where a held sidebar row (a chat, a project) would land among its neighbours, and how
 * far each neighbour slides to make room for it (ChatList.tsx). Measured once when the
 * row is picked up, from the held row's own top: that row never moves while it's held, so
 * scrolling or the list opening above it doesn't put the numbers out.
 */
export type Slots = {
  /** Each row's top and bottom, from the held row's top, in the order they're listed. */
  tops: number[]
  bottoms: number[]
  /** The held row's index. */
  source: number
}

/** Rows' boxes as slots, from the held row's box. */
export function slotsOf(boxes: { top: number; bottom: number }[], source: number): Slots {
  const top = boxes[source]!.top
  return {
    tops: boxes.map((one) => one.top - top),
    bottoms: boxes.map((one) => one.bottom - top),
    source,
  }
}

/** The place (an index among the rows without the held one) for a pointer `y` from the
    held row's top, or nothing when it's more than `slack` above or below them all. */
export function slotAt({ tops, bottoms, source }: Slots, y: number, slack: number): number | null {
  if (y < tops[0]! - slack || y > bottoms[bottoms.length - 1]! + slack) return null
  let at = 0
  for (let i = 0; i < tops.length; i++) {
    if (i !== source && y > (tops[i]! + bottoms[i]!) / 2) at++
  }
  return at
}

/** How far each row slides for the held one to land at `place` (nothing: none slide).
    The held row's own entry is 0. */
export function shiftsFor({ tops, bottoms, source }: Slots, place: number | null): number[] {
  const n = tops.length
  // The room the held row takes: its height and the gap that follows it.
  const gap =
    source + 1 < n
      ? tops[source + 1]! - bottoms[source]!
      : source > 0
        ? tops[source]! - bottoms[source - 1]!
        : 0
  const room = bottoms[source]! - tops[source]! + gap
  return tops.map((_, i) => {
    if (place === null || i === source) return 0
    const without = i < source ? i : i - 1
    const after = without >= place
    if (i < source && after) return room
    if (i > source && !after) return -room
    return 0
  })
}

/** Rows a held row moves among, with their ids, measured when it's picked up. */
export type Held = Slots & { rows: HTMLElement[]; ids: string[]; held: HTMLElement }

/** The rows as slots around the held one, or nothing when there's nowhere to move it. */
export function heldAmong(
  rows: HTMLElement[],
  held: HTMLElement,
  idOf: (row: HTMLElement) => string,
): Held | null {
  const source = rows.indexOf(held)
  if (source < 0 || rows.length < 2) return null
  return {
    ...slotsOf(
      rows.map((one) => one.getBoundingClientRect()),
      source,
    ),
    rows,
    ids: rows.map(idOf),
    held,
  }
}

/** Slides the rows to make room at `place` (`data-shift` gives them their glide) and
    marks the held row as standing for that room (`data-slot`). */
export function showShifts(held: Held, place: number | null) {
  held.held.toggleAttribute('data-slot', place !== null)
  const shifts = shiftsFor(held, place)
  for (const [i, one] of held.rows.entries()) {
    if (i === held.source) continue
    const shift = shifts[i]!
    if (shift) {
      one.dataset['shift'] = ''
      one.style.translate = `0 ${shift}px`
    } else if (one.style.translate) one.style.translate = '0 0'
  }
}

/** Every row back where it lies, at once. */
export function clearShifts(held: Held) {
  held.held.removeAttribute('data-slot')
  for (const one of held.rows) {
    delete one.dataset['shift']
    one.style.translate = ''
  }
}
