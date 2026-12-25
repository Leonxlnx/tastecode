/**
 * A unified diff, as the server's adapters write an edit (`Item.text` of a file change) and
 * a turn's whole change (`diff.updated`), read into what the chat shows: per file its path,
 * how many lines went in and out, and the hunks.
 */
import type { ChatFile, ChatHunk } from '@yolren/contracts'

/** The most lines of a change kept on a row (the host's limit, host/chat/describe.ts). */
const LINES_MAX = 600

export type FileDiff = ChatFile & { hunks: ChatHunk[] }

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/
/** What the server keeps of a file too large for a turn's patch (turn-diff-limit.ts there). */
const LEFT_OUT = /^Lines left out: \+(\d+) -(\d+)$/

/** The C escapes git writes in a quoted name, besides octal bytes. */
const ESCAPED = new Map([
  ['n', 10],
  ['t', 9],
  ['r', 13],
  ['a', 7],
  ['b', 8],
  ['f', 12],
  ['v', 11],
])

/** A name as it is: git quotes one with letters outside ASCII, tabs, quotes or backslashes, and
    writes those letters as the octal bytes of their UTF-8. */
function unquoted(name: string): string {
  if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return name
  const bytes: number[] = []
  for (const [, escape, plain] of name.slice(1, -1).matchAll(/\\([0-7]{3}|.)|([^\\]+)/gsu)) {
    if (escape !== undefined && /^[0-7]{3}$/.test(escape)) bytes.push(Number.parseInt(escape, 8))
    else {
      const code = escape === undefined ? undefined : ESCAPED.get(escape)
      bytes.push(...(code === undefined ? new TextEncoder().encode(escape ?? plain ?? '') : [code]))
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

/** A path from a `+++ b/x` or `--- a/x` line; null for /dev/null. */
function pathOf(line: string): string | null {
  let path = line.slice(4)
  const tab = path.indexOf('\t')
  if (tab >= 0) path = path.slice(0, tab)
  path = path.trim()
  if (path === '/dev/null') return null
  path = unquoted(path)
  return /^[ab]\//.test(path) ? path.slice(2) : path
}

/** Every name in the headers of a diff's files, both sides: a moved file has two, and one that
    moves or is empty has no hunk to be known by. */
export function headerPaths(diff: string): string[] {
  const paths: string[] = []
  let inHeader = false
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('diff ')) inHeader = true
    else if (line.startsWith('@@')) inHeader = false
    const path = inHeader && /^(?:---|\+\+\+) /.test(line) ? pathOf(line) : null
    if (path) paths.push(path)
  }
  return paths
}

/**
 * Every file of a diff with its hunks. `keep` false leaves the hunks' lines out (only the
 * counts are wanted: a turn's summary). A file whose lines the server left out has its counts and
 * no hunks; else a text with no hunk in it gives nothing.
 */
export function parseDiff(diff: string, keep = true): FileDiff[] {
  const files: FileDiff[] = []
  let file: FileDiff | undefined
  let hunk: ChatHunk | undefined
  const leftOut = new Set<FileDiff>()
  /** The old side's path, until the new side says the file's name. */
  let from: string | null | undefined
  const open = (path: string, created: boolean) => {
    file = { path, added: 0, removed: 0, ...(created ? { created: true } : {}), hunks: [] }
    files.push(file)
    hunk = undefined
  }
  let at = 0
  while (at <= diff.length) {
    let end = diff.indexOf('\n', at)
    if (end < 0) end = diff.length
    const line = diff.charCodeAt(end - 1) === 13 ? diff.slice(at, end - 1) : diff.slice(at, end)
    at = end + 1
    const first = line.charCodeAt(0)
    if (hunk && file && (first === 43 || first === 45 || first === 32)) {
      // Inside a hunk a line is kept, added or removed; a file header never comes mid-hunk
      // without a `diff ` or `@@` line before it, except right at a new file's `--- `/`+++ `.
      if (!(first === 45 && line.startsWith('--- ') && diff.startsWith('+++ ', at))) {
        if (first === 43) file.added++
        else if (first === 45) file.removed++
        if (keep) hunk.lines.push(line)
        continue
      }
    }
    if (line.startsWith('@@')) {
      const found = HUNK.exec(line)
      if (!file) open('', false)
      hunk = { oldStart: Number(found?.[1] ?? 0), newStart: Number(found?.[2] ?? 0), lines: [] }
      file!.hunks.push(hunk)
    } else if (line.startsWith('--- ')) {
      from = pathOf(line)
      hunk = undefined
    } else if (line.startsWith('+++ ')) {
      const to = pathOf(line)
      open(to ?? from ?? '', from === null)
      from = undefined
    } else if (line.startsWith('diff ')) {
      hunk = undefined
      file = undefined
      from = undefined
    } else if (hunk && line === '') {
      // A kept empty line whose leading space an editor took.
      if (at <= diff.length && keep) hunk.lines.push(' ')
    } else if (line.startsWith('\\')) {
      // "\ No newline at end of file"
    } else {
      const counts = file && !hunk ? LEFT_OUT.exec(line) : null
      if (file && counts) {
        file.added = Number(counts[1])
        file.removed = Number(counts[2])
        leftOut.add(file)
      }
      hunk = undefined
    }
  }
  return files.filter((one) => one.hunks.length > 0 || leftOut.has(one))
}

/** A change's hunks kept to `LINES_MAX` lines in all (the counts are taken before). */
export function capped(hunks: ChatHunk[]): ChatHunk[] {
  let room = LINES_MAX
  const kept: ChatHunk[] = []
  for (const hunk of hunks) {
    if (room <= 0) break
    kept.push(hunk.lines.length > room ? { ...hunk, lines: hunk.lines.slice(0, room) } : hunk)
    room -= hunk.lines.length
  }
  return kept
}

/** The files a diff changes, with their counts and no lines. */
export function filesOf(diff: string): ChatFile[] {
  return parseDiff(diff, false).map(({ hunks: _hunks, ...file }) => file)
}

/** A list of changed files without what `gone` added to it (`mergeFiles` taken back). */
export function dropFiles(total: ChatFile[], gone: ChatFile[]): ChatFile[] {
  if (gone.length === 0) return total
  const byPath = new Map(total.map((file) => [file.path, file]))
  for (const file of gone) {
    const was = byPath.get(file.path)
    if (!was) continue
    const added = was.added - file.added
    const removed = was.removed - file.removed
    if (added <= 0 && removed <= 0) byPath.delete(file.path)
    else
      byPath.set(file.path, {
        path: file.path,
        added: Math.max(0, added),
        removed: Math.max(0, removed),
        ...(was.created && !file.created ? { created: true } : {}),
      })
  }
  return [...byPath.values()]
}

/** Two lists of changed files as one: a file in both has its counts added up. */
export function mergeFiles(before: ChatFile[], more: ChatFile[]): ChatFile[] {
  if (more.length === 0) return before
  const byPath = new Map(before.map((file) => [file.path, file]))
  for (const file of more) {
    const was = byPath.get(file.path)
    byPath.set(file.path, {
      path: file.path,
      added: (was?.added ?? 0) + file.added,
      removed: (was?.removed ?? 0) + file.removed,
      ...(was?.created || file.created ? { created: true } : {}),
    })
  }
  return [...byPath.values()]
}
