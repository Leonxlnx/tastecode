/**
 * The lines that differ between two texts, as the hunks of a unified diff (from the first
 * `@@`). For texts Git doesn't hold: what a file was when the user last looked at it.
 */

/** Unchanged lines around a change, as Git shows them. */
const CONTEXT = 3
/** Past this many changed lines in one place, the place is shown as replaced as a whole. */
const MOST_EDITS = 1500
const NO_NEWLINE = '\\ No newline at end of file'

/** Lines `[from, to)` of the old text that became lines `[start, end)` of the new one. */
type Edit = { from: number; to: number; start: number; end: number }

/** Its lines, and whether the last one ends like the others. */
function linesOf(text: string) {
  if (text === '') return { lines: [], closed: true }
  const lines = text.split('\n')
  const closed = lines.at(-1) === ''
  if (closed) lines.pop()
  return { lines, closed }
}

/** The shortest way from one list to the other (Myers), as places that changed, in order. */
function edits(old: readonly number[], now: readonly number[]): Edit[] {
  let head = 0
  const shorter = Math.min(old.length, now.length)
  while (head < shorter && old[head] === now[head]) head++
  let tail = 0
  while (tail < shorter - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++
  const olds = old.length - head - tail
  const news = now.length - head - tail
  const whole = [{ from: head, to: head + olds, start: head, end: head + news }]
  if (olds === 0 && news === 0) return []
  if (olds === 0 || news === 0) return whole

  // `reach[k]`: how far into the old lines the diagonal `k` (old − new) has come; one copy per
  // step, to walk back along.
  const most = Math.min(olds + news, MOST_EDITS)
  const reach = new Int32Array(2 * most + 3)
  const mid = most + 1
  const steps: Int32Array[] = []
  let found = false
  for (let step = 0; step <= most && !found; step++) {
    steps.push(reach.slice(mid - step - 1, mid + step + 2))
    for (let k = -step; k <= step; k += 2) {
      const down = k === -step || (k !== step && reach[mid + k - 1]! < reach[mid + k + 1]!)
      let x = down ? reach[mid + k + 1]! : reach[mid + k - 1]! + 1
      while (x < olds && x - k < news && old[head + x] === now[head + x - k]) x++
      reach[mid + k] = x
      if (x >= olds && x - k >= news) {
        found = true
        break
      }
    }
  }
  if (!found) return whole

  const out: Edit[] = []
  let x = olds
  let y = news
  for (let step = steps.length - 1; step > 0; step--) {
    const before = steps[step]!
    const at = (k: number) => before[k + step + 1]!
    const k = x - y
    const down = k === -step || (k !== step && at(k - 1) < at(k + 1))
    const px = down ? at(k + 1) : at(k - 1)
    const py = px - (down ? k + 1 : k - 1)
    // One line in or out, right before the unchanged ones that led here.
    const edit = down
      ? { from: head + px, to: head + px, start: head + py, end: head + py + 1 }
      : { from: head + px, to: head + px + 1, start: head + py, end: head + py }
    const last = out.at(-1)
    if (last && last.from === edit.to && last.start === edit.end) {
      last.from = edit.from
      last.start = edit.start
    } else out.push(edit)
    x = px
    y = py
  }
  return out.reverse()
}

export function linePatch(old: string, now: string): string {
  if (old === now) return ''
  const was = linesOf(old)
  const is = linesOf(now)
  // Lines are compared as numbers; a last line without its newline is another line.
  const numbers = new Map<string, number>()
  const numbered = (side: { lines: string[]; closed: boolean }) =>
    side.lines.map((line, at) => {
      const key = !side.closed && at === side.lines.length - 1 ? `${line}\n` : line
      const known = numbers.get(key)
      if (known !== undefined) return known
      numbers.set(key, numbers.size)
      return numbers.size - 1
    })
  const changed = edits(numbered(was), numbered(is))

  const out: string[] = []
  const put = (sign: string, side: { lines: string[]; closed: boolean }, at: number) => {
    out.push(sign + side.lines[at]!)
    if (!side.closed && at === side.lines.length - 1) out.push(NO_NEWLINE)
  }
  for (let at = 0; at < changed.length;) {
    // Changes closer together than their context share a hunk.
    let last = at
    while (last + 1 < changed.length && changed[last + 1]!.from - changed[last]!.to <= 2 * CONTEXT)
      last++
    const lead = Math.min(CONTEXT, changed[at]!.from)
    const from = changed[at]!.from - lead
    const start = changed[at]!.start - lead
    const to = Math.min(was.lines.length, changed[last]!.to + CONTEXT)
    const end = changed[last]!.end + (to - changed[last]!.to)
    const span = (first: number, count: number) => `${count === 0 ? first : first + 1},${count}`
    out.push(`@@ -${span(from, to - from)} +${span(start, end - start)} @@`)
    let line = from
    for (const edit of changed.slice(at, last + 1)) {
      for (; line < edit.from; line++) put(' ', was, line)
      for (; line < edit.to; line++) put('-', was, line)
      for (let added = edit.start; added < edit.end; added++) put('+', is, added)
    }
    for (; line < to; line++) put(' ', was, line)
    at = last + 1
  }
  return out.length ? `${out.join('\n')}\n` : ''
}
