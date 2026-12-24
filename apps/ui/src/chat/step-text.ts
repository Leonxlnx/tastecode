/**
 * What a step's row says after its verb, kept short, and what an opened Read shows.
 *
 * A row reads as the verb and its object: a file by its name, a command by its first words,
 * a search by the start of what it looks for. The whole command, path or query is inside the
 * opened row (ToolRow), so nothing is lost by cutting the row.
 */

/** How long a command's start on its row may be, in characters. */
export const COMMAND_SHORT = 40
/** How long anything else after the verb may be (a query, a pattern, an address). */
export const DETAIL_SHORT = 56

/** `text` cut at a word boundary before `most` characters, with an ellipsis when cut. */
export function firstWords(text: string, most: number): string {
  const line = text.trim().replace(/\s+/g, ' ')
  if (line.length <= most) return line
  const cut = line.slice(0, most)
  const space = cut.lastIndexOf(' ')
  // A first word longer than the room (a long path) is cut inside it.
  return `${(space > most / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:|&]+$/, '')}…`
}

/** What a row takes at most: its column's width ends it before that (chat.css). */
const ROW_MOST = 160
/** A command longer than this has its paths by their ends. */
const PATHS_FROM = 64

/** The paths of a command by their first folder and their file, as its end says the most:
    "apps/…/items.test.tsx". An address keeps every part of it. */
export function shortPaths(command: string): string {
  return command.replace(/[^\s"'=]+/g, (word) => {
    if (word.includes('://')) return word
    const parts = word.split(/[\\/]/)
    if (parts.length < 4 || parts.slice(1).some((part) => !part)) return word
    const mark = word.includes('/') ? '/' : '\\'
    // A path from the disk's root names the disk and the first folder.
    const first = parts[0] === '' || parts[0]!.endsWith(':') ? parts.slice(0, 2) : parts.slice(0, 1)
    return [...first, '…', parts.at(-1)].join(mark)
  })
}

/** A row's words after its verb: they have the whole column, whose width cuts them. */
export function rowDetail(tool: string, detail: string, file?: string): string {
  if (file && (tool === 'read' || tool === 'edit')) return shortDetail(tool, detail, file)
  const line = firstWords(detail, ROW_MOST)
  return tool === 'run' && line.length > PATHS_FROM ? shortPaths(line) : line
}

/** The words after the verb where there is little room: a file's name, a command's first words, a
    short query. */
export function shortDetail(tool: string, detail: string, file?: string): string {
  if (file && (tool === 'read' || tool === 'edit')) return file.split(/[\\/]/).pop() || file
  return firstWords(detail, tool === 'run' ? COMMAND_SHORT : DETAIL_SHORT)
}

/** Commands that are a check by themselves, and what runs one by its name. */
const CHECKS = 'vitest|jest|pytest|playwright|mocha|tsc|eslint|oxlint|biome|ruff|mypy|clippy'
const CHECK = new RegExp(
  String.raw`(?:^|[;&|]\s*)(?:(?:${CHECKS})(?=\s|$)|(?:npx|npm|pnpm|yarn|bun|deno|cargo|go|make|just|uv|dotnet|gradle|mvn|swift|python3?)\s[^;&|]*?(?:^|[\s:/-])(?:${CHECKS}|tests?|lint|typecheck|check)(?=[\s:]|$))`,
  'i',
)

/** Whether a command is one that passes or fails (tests, a lint, a type check): only such a step says
    that it passed; that a listing worked is nothing to say. */
export const isCheck = (command: string) => CHECK.test(command.slice(0, 400))

export type ReadLine = { n: string; text: string }

/**
 * A file as an agent's Read tool printed it, one line per entry with its number apart
 * (Claude Code prints `     1\tline` or `     1→line`). Undefined when the text is not such a
 * listing (most of its lines must carry a number), so it shows as it came.
 */
export function readLines(output: string): ReadLine[] | undefined {
  const raw = output.split('\n')
  if (raw.length === 0) return undefined
  const lines: ReadLine[] = []
  let numbered = 0
  for (const one of raw) {
    const found = /^\s*(\d+)(?:\t|→)(.*)$/.exec(one)
    if (found) {
      numbered++
      lines.push({ n: found[1]!, text: found[2]!.replace(/\r$/, '') })
    } else lines.push({ n: '', text: one.replace(/\r$/, '') })
  }
  return numbered >= Math.max(1, Math.ceil(raw.length * 0.6)) ? lines : undefined
}

/**
 * A row's verb and its object. Some tools name both in their title ("Web search: tide tables")
 * and give no detail: the title is split at its colon. A title that ends in a colon with nothing
 * after it reads as the bare verb, never "Web search:".
 */
export function verbAndObject(title: string, detail?: string): { verb: string; object: string } {
  const said = title.trim()
  if (detail) return { verb: said.replace(/\s*:\s*$/, ''), object: detail }
  const found = /^([^:]{1,32}):\s*([\s\S]*)$/.exec(said)
  if (found) return { verb: found[1]!.trim(), object: found[2]!.trim() }
  return { verb: said, object: '' }
}
