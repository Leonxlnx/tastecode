/**
 * What changed inside a line: the words of a removed line that its new version no longer has,
 * and the words the new version has instead. A one-word change in a long line is then found by
 * eye, not by reading both lines (DiffLine.tsx marks them).
 *
 * Pure, and cheap by its limits: long lines and lines with little in common say nothing.
 */

/** A run of characters in a line, its end not included. */
export type Span = readonly [from: number, to: number]

/** Longer than this, a line is data or minified code: no words are looked for in it. */
const MAX_LINE = 500
/** The most comparisons for one pair of lines (words against words, past what both share at
    their ends): over it, everything between the shared ends counts as changed. */
const MAX_WORK = 12_000
/** When more of both lines changed than this, the line's own colour already says it all. */
const MOSTLY = 0.6

/** An unchanged piece this short between two marks belongs to them: read apart, it tore one change
    into crumbs. */
const CRUMB = 4
/** From the first mark to the last, this much changed: it is one change. */
const HALF = 0.5
/** How far a mark reaches for the other half of a bracket pair. */
const REACH = 40

const WORDS = /[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu

const isSpace = (word: string) => word.trim() === ''

/** Which words of `a` and `b` stand in both, in order (their longest common sequence). */
function shared(a: readonly string[], b: readonly string[]): [boolean[], boolean[]] {
  const inA = a.map(() => false)
  const inB = b.map(() => false)
  if (a.length === 0 || b.length === 0 || a.length * b.length > MAX_WORK) return [inA, inB]
  const width = b.length + 1
  // best[i][j]: the most words a from i on and b from j on have in common.
  const best = new Uint16Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      best[i * width + j] =
        a[i] === b[j]
          ? best[(i + 1) * width + j + 1]! + 1
          : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!)
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      inA[i++] = true
      inB[j++] = true
    } else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++
    else j++
  }
  return [inA, inB]
}

/** The changed words as runs of characters: the space between two of them belongs to the run,
    the space at its ends doesn't. `share`: how much of the line's ink changed. */
function runsOf(words: readonly string[], kept: (at: number) => boolean) {
  const runs: [number, number][] = []
  let at = 0
  let ink = 0
  let changed = 0
  let open = false
  words.forEach((word, i) => {
    const end = at + word.length
    if (!isSpace(word)) {
      ink += word.length
      if (kept(i)) open = false
      else {
        changed += word.length
        if (open) runs[runs.length - 1]![1] = end
        else runs.push([at, end])
        open = true
      }
    }
    at = end
  })
  return { runs: runs as Span[], ink, changed }
}

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
const CLOSERS = new Set(Object.values(PAIRS))

/** `span`, grown until every bracket it opens is closed in it and the other way round, where the
    other half is near. */
function balanced(line: string, [from, to]: Span): Span {
  const open: string[] = []
  let start = from
  for (let at = from; at < to; at++) {
    const one = line[at]!
    if (PAIRS[one]) open.push(PAIRS[one])
    else if (open.at(-1) === one) open.pop()
    else if (CLOSERS.has(one)) {
      let deep = 1
      let back = start - 1
      while (back >= 0 && start - back <= REACH) {
        if (line[back] === one) deep++
        else if (PAIRS[line[back]!] === one && --deep === 0) break
        back--
      }
      if (deep === 0) start = back
    }
  }
  let end = to
  for (let at = to; open.length > 0 && at < line.length && at - to < REACH; at++) {
    const one = line[at]!
    if (PAIRS[one]) open.push(PAIRS[one])
    else if (open.at(-1) === one) {
      open.pop()
      if (open.length === 0) end = at + 1
    }
  }
  return [start, end]
}

/** The marks of a line as it is read: one change is one mark, and none ends inside a pair of
    brackets. */
function joined(line: string, spans: readonly Span[]): Span[] {
  if (spans.length === 0) return []
  const first = spans[0]![0]
  const last = spans.at(-1)![1]
  const marked = spans.reduce((sum, [from, to]) => sum + to - from, 0)
  const whole: readonly Span[] = marked > HALF * (last - first) ? [[first, last]] : spans
  const out: [number, number][] = []
  for (const span of whole) {
    const [from, to] = balanced(line, span)
    const before = out.at(-1)
    if (before && from - before[1] <= CRUMB) {
      before[0] = Math.min(before[0], from)
      before[1] = Math.max(before[1], to)
    } else out.push([from, to])
  }
  return out
}

/**
 * The words that differ between a removed line and the line that took its place; null when
 * marking them would say nothing: the same words (only the spacing changed), or hardly any
 * word in common.
 */
export function changedWords(old: string, now: string): { old: Span[]; now: Span[] } | null {
  if (old === now || old.length > MAX_LINE || now.length > MAX_LINE) return null
  const a = old.match(WORDS) ?? []
  const b = now.match(WORDS) ?? []
  const least = Math.min(a.length, b.length)
  let head = 0
  while (head < least && a[head] === b[head]) head++
  let tail = 0
  while (tail < least - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const [inA, inB] = shared(a.slice(head, a.length - tail), b.slice(head, b.length - tail))
  const ends = (words: readonly string[], inside: readonly boolean[]) => (at: number) =>
    at < head || at >= words.length - tail || inside[at - head]!
  const before = runsOf(a, ends(a, inA))
  const after = runsOf(b, ends(b, inB))
  const changed = before.changed + after.changed
  if (changed === 0 || changed > MOSTLY * (before.ink + after.ink)) return null
  return { old: joined(old, before.runs), now: joined(now, after.runs) }
}
