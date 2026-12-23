/**
 * The most lines, removed and added together, a line diff looks for. Its time and memory grow
 * with them, and a text that differs in more reads as rewritten anyway.
 */
const MAX_DIFFERENCES = 2000

/** A run of lines that differ: where it starts in each text, and how many lines each has there. */
export type ChangedRegion = { from: number; removed: number; to: number; added: number }

/**
 * Where two texts differ, line by line. Beyond MAX_DIFFERENCES it is one region, from the first
 * line that differs to the last.
 */
export function changedRegions(
  before: readonly string[],
  after: readonly string[],
): ChangedRegion[] {
  const shorter = Math.min(before.length, after.length)
  let start = 0
  while (start < shorter && before[start] === after[start]) start++
  let end = 0
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end++
  const removed = before.length - end - start
  const added = after.length - end - start
  if (removed === 0 && added === 0) return []
  const regions =
    removed > 0 && added > 0
      ? regionsWithin(before.slice(start, start + removed), after.slice(start, start + added))
      : undefined
  return (regions ?? [{ from: 0, removed, to: 0, added }]).map((region) => ({
    ...region,
    from: start + region.from,
    to: start + region.to,
  }))
}

/**
 * The fewest changed lines that turn one text into the other, or undefined when that takes more
 * than MAX_DIFFERENCES: the greedy algorithm of E. Myers, "An O(ND) Difference Algorithm" (1986).
 * `reach` holds, for each diagonal (old line minus new line), the old line the best path is at.
 */
function regionsWithin(
  before: readonly string[],
  after: readonly string[],
): ChangedRegion[] | undefined {
  const end = before.length - after.length
  const most = Math.min(before.length + after.length, MAX_DIFFERENCES)
  const middle = most + 1
  const reach = new Int32Array(2 * middle + 1)
  /** `reach` before each step, cut to the diagonals that step can read. */
  const steps: Int32Array[] = []
  for (let step = 0; step <= most; step++) {
    steps.push(reach.slice(middle - step - 1, middle + step + 2))
    for (let diagonal = -step; diagonal <= step; diagonal += 2) {
      let old = nextOld(reach, middle, step, diagonal)
      while (
        old < before.length &&
        old - diagonal < after.length &&
        before[old] === after[old - diagonal]
      )
        old++
      reach[middle + diagonal] = old
      if (diagonal === end && old >= before.length) return regionsOf(before, after, steps)
    }
  }
  return undefined
}

/** The old line a step starts at on a diagonal: after one more added line, or one more removed. */
function nextOld(reach: Int32Array, middle: number, step: number, diagonal: number): number {
  const above = reach[middle + diagonal + 1]!
  const beside = reach[middle + diagonal - 1]!
  return addsLine(above, beside, step, diagonal) ? above : beside + 1
}

function addsLine(above: number, beside: number, step: number, diagonal: number): boolean {
  if (step === 0 || diagonal === -step) return true
  return diagonal !== step && beside < above
}

/** Follows the steps back from the end and gathers the lines they removed and added. */
function regionsOf(
  before: readonly string[],
  after: readonly string[],
  steps: readonly Int32Array[],
): ChangedRegion[] {
  const removed = new Uint8Array(before.length)
  const added = new Uint8Array(after.length)
  let diagonal = before.length - after.length
  for (let step = steps.length - 1; step > 0; step--) {
    const reach = steps[step]!
    const middle = step + 1
    const above = reach[middle + diagonal + 1]!
    const beside = reach[middle + diagonal - 1]!
    if (addsLine(above, beside, step, diagonal)) {
      diagonal++
      added[above - diagonal] = 1
    } else {
      diagonal--
      removed[beside] = 1
    }
  }
  const regions: ChangedRegion[] = []
  let from = 0
  let to = 0
  while (from < before.length || to < after.length) {
    if (!removed[from] && !added[to]) {
      from++
      to++
      continue
    }
    const region = { from, removed: 0, to, added: 0 }
    while (removed[from + region.removed]) region.removed++
    while (added[to + region.added]) region.added++
    regions.push(region)
    from += region.removed
    to += region.added
  }
  return regions
}
