import type { ChangedFile, DomainEvent, Item } from '@harness/contracts'
import { countsLeftOut } from './turn-diff-limit.js'

/**
 * What a history page sends of a step. A row shows one line of it until it is opened, and
 * one turn can hold thousands of steps with whole files and logs in them: a page with all of
 * that was 93 MB. The first and last part travel with the page, and a client reads the
 * step whole (`thread.item`, `thread.turnDiff`) when its row is opened.
 */
const STEP_HEAD = 3_000
const STEP_TAIL = 1_000
/** The names of a patch's files whose lines are all left out: each file has a row of its own. */
const STEP_NAMES = 8_000
const COMMAND = 2_000
/** A thought is read as it is on a phone, and few are longer. */
const THOUGHT_HEAD = 12_000
const THOUGHT_TAIL = 4_000
/** What was said is read, not opened: only a message no page could carry is cut. */
const MESSAGE_HEAD = 150_000
const MESSAGE_TAIL = 50_000
/**
 * What a step that still runs was given travels whole up to this: it may be waiting to be
 * allowed. The ask finds its step by it, and nobody can allow what they cannot see.
 */
const GIVEN = MESSAGE_HEAD
/** A step read on its own is whole but for one no client could show. */
const WHOLE_HEAD = 1_500_000
const WHOLE_TAIL = 500_000

/** The event as a history page sends it: the same object when nothing in it is long. */
export function shortenEvent(event: DomainEvent): DomainEvent {
  if (event.type === 'item.started' || event.type === 'item.completed') {
    const { type, status, subagent } = event.item
    const given = status === 'started' && !subagent ? GIVEN : undefined
    const item =
      type === 'message' || type === 'plan'
        ? shortenItem(event.item, MESSAGE_HEAD, MESSAGE_TAIL)
        : type === 'reasoning'
          ? shortenItem(event.item, THOUGHT_HEAD, THOUGHT_TAIL)
          : type === 'file_change' && given
            ? shortenItem(event.item, MESSAGE_HEAD, MESSAGE_TAIL, given, given)
            : shortenItem(event.item, STEP_HEAD, STEP_TAIL, given, given)
    return item === event.item ? event : { ...event, item }
  }
  if (event.type === 'diff.updated' && !event.shortened) {
    if (event.diff.length <= STEP_HEAD + STEP_TAIL) return event
    const { text, files } = shortenDiff(event.diff, STEP_HEAD, STEP_TAIL)
    return { ...event, diff: text, shortened: { diff: event.diff.length, files } }
  }
  return event
}

/** A step as it is sent when its row is opened. */
export function shortenWholeItem(item: Item): Item {
  return shortenItem(item, WHOLE_HEAD, WHOLE_TAIL, WHOLE_HEAD + WHOLE_TAIL)
}

function shortenItem(
  item: Item,
  head: number,
  tail: number,
  others = COMMAND,
  args = head / 2,
): Item {
  if (item.shortened) return item
  const shortened: NonNullable<Item['shortened']> = {}
  let next = item
  const { text, command, subagent } = item
  if (text !== undefined && text.length > head + tail) {
    if (item.type === 'file_change') {
      shortened.text = text.length
      const change = shortenDiff(text, head, tail, STEP_NAMES)
      const total = (side: 'added' | 'removed') =>
        change.files.reduce((sum, file) => sum + file[side], 0)
      next = {
        ...next,
        text: change.text,
        // The counts are the whole change's, not those of the lines that are left.
        linesAdded: item.linesAdded ?? total('added'),
        linesRemoved: item.linesRemoved ?? total('removed'),
      }
    } else {
      const cut =
        item.type === 'tool_call'
          ? shortenToolText(text, head, tail, args)
          : cutText(text, head, tail)
      if (cut !== text) {
        shortened.text = text.length
        next = { ...next, text: cut }
      }
    }
  }
  if (command !== undefined && command.length > others) {
    shortened.command = command.length
    next = { ...next, command: cutText(command, (others / 4) * 3, others / 4) }
  }
  for (const field of ['description', 'summary'] as const) {
    // What a check found is read under its turn: no row opens to the rest of it.
    if (field === 'summary' && subagent?.check) continue
    const value = subagent?.[field]
    if (value === undefined || value.length <= others * 2) continue
    shortened[field] = value.length
    next = {
      ...next,
      subagent: { ...next.subagent!, [field]: cutText(value, (others / 2) * 3, others / 2) },
    }
  }
  return next === item ? item : { ...next, shortened }
}

const leftOut = (characters: number) => `… ${characters.toLocaleString('en-US')} more characters …`

/** The first and last part of a text, with a line between them that says how much is not there. */
export function cutText(text: string, head: number, tail: number): string {
  if (text.length <= head + tail) return text
  let headEnd = head
  if (isHighSurrogate(text.charCodeAt(headEnd - 1))) headEnd -= 1
  let tailStart = text.length - tail
  if (isHighSurrogate(text.charCodeAt(tailStart - 1))) tailStart += 1
  return `${text.slice(0, headEnd)}\n${leftOut(tailStart - headEnd)}\n${text.slice(tailStart)}`
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/**
 * A tool call's text: its name, its arguments as one JSON value, then what it returned
 * (every adapter writes it so). A cut through the arguments would leave a row that cannot
 * say what the call was about, so long values are cut inside the JSON, which stays readable.
 */
function shortenToolText(text: string, head: number, tail: number, most: number): string {
  const newline = text.indexOf('\n')
  if (newline === -1) return cutText(text, head, tail)
  const start = text.slice(newline + 1).search(/\S/)
  if (start === -1) return cutText(text, head, tail)
  const from = newline + 1 + start
  const end = jsonEnd(text, from)
  const args = end === undefined ? undefined : shortenJson(text.slice(from, end), most)
  if (end === undefined || args === undefined) {
    return `${text.slice(0, from)}${shortenOutput(text.slice(from), head, tail)}`
  }
  return `${text.slice(0, from)}${args}${shortenOutput(text.slice(end), head / 2, tail)}`
}

/** An output that is one JSON value stays one, so a client still reads the text inside it. */
function shortenOutput(output: string, head: number, tail: number): string {
  if (output.length <= head + tail) return output
  const from = output.search(/\S/)
  const end = from === -1 ? undefined : jsonEnd(output, from)
  const whole = end !== undefined && output.slice(end).trim() === ''
  const json = whole ? shortenJson(output.slice(from, end), head + tail) : undefined
  return json === undefined ? cutText(output, head, tail) : `${output.slice(0, from)}${json}`
}

/** Where the JSON object or array that begins at `from` ends; undefined when none does. */
function jsonEnd(text: string, from: number): number | undefined {
  const open = text.charCodeAt(from)
  if (open !== 0x7b && open !== 0x5b) return undefined
  let depth = 0
  let inString = false
  for (let index = from; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (inString) {
      if (code === 0x5c) index += 1
      else if (code === 0x22) inString = false
    } else if (code === 0x22) inString = true
    else if (code === 0x7b || code === 0x5b) depth += 1
    else if (code === 0x7d || code === 0x5d) {
      depth -= 1
      if (depth === 0) return index + 1
    }
  }
  return undefined
}

/** The same JSON with its long strings cut and its long lists ended early, within `limit`. */
function shortenJson(json: string, limit: number): string | undefined {
  if (json.length <= limit) return json
  let value: Json
  try {
    value = JSON.parse(json) as Json
  } catch {
    return undefined
  }
  for (const [characters, entries] of [
    [limit / 2, 50],
    [400, 20],
    [120, 5],
  ] as const) {
    const cut = JSON.stringify(cutJson(value, characters, entries, 0))
    if (cut.length <= limit) return cut
  }
  return undefined
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

function cutJson(value: Json, characters: number, entries: number, depth: number): Json {
  if (typeof value === 'string') {
    const tail = Math.floor(characters / 4)
    return cutText(value, characters - tail, tail)
  }
  if (value === null || typeof value !== 'object') return value
  if (depth > 8) return null
  if (Array.isArray(value)) {
    return value.slice(0, entries).map((entry) => cutJson(entry, characters, entries, depth + 1))
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      cutJson(entry, characters, entries, depth + 1),
    ]),
  )
}

export type ShortenedDiff = { text: string; files: ChangedFile[] }

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/**
 * A unified diff's first and last part, still a diff: the last part gets the header of the
 * file and the hunk it begins in, with the right line numbers. `files` counts the whole of it.
 * `named`: how much may be spent on naming the files between the two parts, with their counts.
 */
export function shortenDiff(diff: string, head: number, tail: number, named = 0): ShortenedDiff {
  const files: ChangedFile[] = []
  /** Each file's header, where its first hunk's lines begin and where the file ends. */
  const sections: { file: ChangedFile; names: string[]; lines: number; end: number }[] = []
  const withoutLines = new Set<ChangedFile>()
  let file: ChangedFile | undefined
  /** The next line of each side, while inside a hunk. */
  let hunk: { before: number; after: number } | undefined
  let from: string | null | undefined
  let names: string[] = []
  let headEnd = 0
  let tailStart: number | undefined
  let tailHeader = ''
  const wantedTail = diff.length - tail
  const endSection = (at: number) => {
    const section = sections.at(-1)
    if (section?.end === diff.length) section.end = at
  }
  for (let at = 0; at < diff.length;) {
    let end = diff.indexOf('\n', at)
    if (end === -1) end = diff.length
    const next = Math.min(end + 1, diff.length)
    if (next <= head) headEnd = next
    const first = diff.charCodeAt(at)
    if (tailStart === undefined && at >= wantedTail) {
      tailStart = at
      if (hunk) {
        tailHeader = [...names, `@@ -${hunk.before} +${hunk.after} @@`, ''].join('\n')
      } else if (first === 64 || first === 43) {
        // Between a file's name and its first line: what is above belongs to it.
        tailHeader = names.map((name) => `${name}\n`).join('')
      }
    }
    const line = () => diff.slice(at, diff.charCodeAt(end - 1) === 13 ? end - 1 : end)
    const newFile = first === 45 && diff.startsWith('--- ', at) && diff.startsWith('+++ ', next)
    if (hunk && file && !newFile && (first === 43 || first === 45 || first === 32)) {
      if (first === 43) file.added += 1
      else if (first === 45) file.removed += 1
      if (first !== 43) hunk.before += 1
      if (first !== 45) hunk.after += 1
    } else if (first === 64 && diff.startsWith('@@', at)) {
      const found = HUNK.exec(line())
      hunk = { before: Number(found?.[1] ?? 1), after: Number(found?.[2] ?? 1) }
      const section = sections.at(-1)
      if (section && section.lines === diff.length) section.lines = next
      if (!file) files.push((file = { path: '', added: 0, removed: 0 }))
    } else if (first === 45 && diff.startsWith('--- ', at)) {
      const text = line()
      endSection(at)
      from = pathOf(text)
      names = [text]
      hunk = undefined
    } else if (first === 43 && diff.startsWith('+++ ', at)) {
      const text = line()
      const to = pathOf(text)
      file = {
        path: to ?? from ?? '',
        added: 0,
        removed: 0,
        ...(from === null ? { created: true as const } : {}),
      }
      files.push(file)
      names.push(text)
      sections.push({ file, names, lines: diff.length, end: diff.length })
      hunk = undefined
      from = undefined
    } else if (first === 100 && diff.startsWith('diff ', at)) {
      endSection(at)
      hunk = undefined
      file = undefined
      from = undefined
    } else if (hunk && at === end) {
      // A kept empty line whose leading space an editor took.
      hunk.before += 1
      hunk.after += 1
    } else if (first !== 92) {
      const counts = file && !hunk && first === 76 ? countsLeftOut(line()) : undefined
      if (file && counts) {
        Object.assign(file, counts)
        withoutLines.add(file)
      }
      hunk = undefined
    }
    at = next
    if (end === diff.length) break
  }
  const changed = files.filter((one) => one.added > 0 || one.removed > 0 || withoutLines.has(one))
  // One line longer than a whole part (a minified file): there is no line to cut at.
  if (headEnd === 0 || tailStart === undefined || tailStart <= headEnd) {
    const cut = cutText(diff, head, tail)
    return { text: cut.replace(/\n(… [\d,]+ more characters …)\n/, '\n\\ $1\n'), files: changed }
  }
  let between = ''
  for (const { file: one, names: header, lines, end } of sections) {
    if (lines <= headEnd || end > tailStart) continue
    const name = [...header, `Lines left out: +${one.added} -${one.removed}`, ''].join('\n')
    if (between.length + name.length > named) break
    between += name
  }
  return {
    // A reader of diffs passes over a line that begins with a backslash.
    text: `${diff.slice(0, headEnd)}\\ ${leftOut(tailStart - headEnd)}\n${between}${tailHeader}${diff.slice(tailStart)}`,
    files: changed,
  }
}

/** A path from a `+++ b/x` or `--- a/x` line; null for /dev/null. */
function pathOf(line: string): string | null {
  let path = line.slice(4)
  const tab = path.indexOf('\t')
  if (tab >= 0) path = path.slice(0, tab)
  path = path.trim()
  if (path === '/dev/null') return null
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
  return /^[ab]\//.test(path) ? path.slice(2) : path
}
