import { pathsInPatch } from './restore-scope.js'

/**
 * The longest patch of one turn a chat keeps. Every window gets it, and it stays in the chat's
 * log; a generated file or a vendored folder can make one too large to send at all.
 */
export const MAX_TURN_DIFF_CHARS = 4 * 1024 * 1024

/**
 * In place of a file's lines, with how many it added and removed: the window's turn card counts
 * them (`parseDiff`). No patch has it by itself: a line of a file starts with a space or a sign.
 */
const LEFT_OUT = /^Lines left out: /m
const LEFT_OUT_LINE = /^Lines left out: \+(\d+) -(\d+)$/
/** The lines git writes before a file's first hunk; the names of its files are in them. */
const HEADER =
  /^(?:(?:diff --git|index|---|\+\+\+|old mode|new mode|new file mode|deleted file mode|similarity index|dissimilarity index|rename from|rename to|copy from|copy to) [^\n]*\n)*/
/** Inside a file every line starts with a space, a sign or a backslash. */
const FILE = /^(?=diff --git )/m

/**
 * A patch within that limit: files lose their lines, the largest first, and keep their names.
 * So the rest can still be shown, the turn still says every file it changed, and an Undo can
 * tell that it would not take all of it back (`filesLeftOut`).
 */
export function limitTurnDiff(diff: string, limit = MAX_TURN_DIFF_CHARS): string {
  if (diff.length <= limit) return diff
  const files = diff.split(FILE)
  const largestFirst = [...files.keys()].sort((a, b) => files[b]!.length - files[a]!.length)
  let length = diff.length
  for (const index of largestFirst) {
    if (length <= limit) break
    const file = files[index]!
    const header = HEADER.exec(file)![0]
    const [added, removed] = changedLines(file, header.length)
    const named = `${header}Lines left out: +${String(added)} -${String(removed)}\n`
    files[index] = named
    length += named.length - file.length
  }
  // So many files that their names alone are too long: one always stays, to say it was cut.
  while (length > limit && files.length > 1) length -= files.pop()!.length
  return files.join('')
}

/** The counts of a file whose lines were left out, from the line in their place. */
export function countsLeftOut(line: string): { added: number; removed: number } | undefined {
  const counts = LEFT_OUT_LINE.exec(line)
  return counts ? { added: Number(counts[1]), removed: Number(counts[2]) } : undefined
}

/** How many lines one file's hunks add and remove; they start at `from`. */
function changedLines(file: string, from: number): [added: number, removed: number] {
  let added = 0
  let removed = 0
  for (let at = from; at < file.length;) {
    const first = file.charCodeAt(at)
    if (first === 43) added++
    else if (first === 45) removed++
    const end = file.indexOf('\n', at)
    if (end < 0) break
    at = end + 1
  }
  return [added, removed]
}

/** The files of a stored patch whose lines were left out, each by its newest name. */
export function filesLeftOut(diff: string): string[] {
  if (!LEFT_OUT.test(diff)) return []
  return diff
    .split(FILE)
    .filter((file) => LEFT_OUT.test(file))
    .map((file) => pathsInPatch(file).at(-1) ?? '')
}

/** Why such a turn can't be undone, for the card's own words before it. */
export function tooLargeToUndo(files: readonly string[]): string {
  const named = files.filter(Boolean).slice(0, 3)
  const more = files.length - named.length
  const what =
    named.length === 0
      ? 'a file'
      : `${named.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`
  return `${what} changed too much to undo here. The files stay as they are.`
}
