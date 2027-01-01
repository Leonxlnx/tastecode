/**
 * What the chat box's `$` menu (ResourceMenu.tsx) works out from the box's text and the lists:
 * the trigger at the caret, the rows it lists in their groups and what the sheet says under them.
 */
import type { ResourceItem, ResourceList } from '@yolren/contracts'
import { toolsOf, type Pick } from './picks'

/** The most it shows; the rest come as you type (as the slash menu). */
const SHOWN = 60
/** As many of those used last stand first. */
const LATELY = 3
/** With servers under them, as many skills stand first (`few`: after those used last). */
const FIRST = { many: 4, few: 3 }
/** As many tools of a server found by its own name. */
const ITS_TOOLS = 6
const NAME = /[\p{L}\p{N}_.:-]/u

/** A `$` being typed at the caret, and the name typed after it so far. */
export type Trigger = { query: string; node: Text; start: number; end: number }

/** The trigger at a caret in a piece of the box's text: the `$` at a word's start (the text's
    start, or after a space or an opening bracket), then name characters to the caret. `end`:
    where the name the caret is in ends. */
export function triggerAt(node: Node, offset: number): Trigger | null {
  if (node.nodeType !== Node.TEXT_NODE) return null
  const text = node as Text
  const found = /(^|[\s([{])\$([\p{L}\p{N}_.:-]*)$/u.exec(text.data.slice(0, offset))
  if (!found) return null
  const query = found[2]!
  // A price ("$10"), not a name: Enter has to send it, not pick a skill whose description
  // happens to hold the digits.
  if (/^\d/.test(query)) return null
  const start = offset - query.length - 1
  // Nor is the sign behind an amount ("5 $"): a letter after it makes it a name.
  if (!query && /\d[ \u00a0\u202f]$/.test(text.data.slice(0, start))) return null
  // At its text's start, the text before it (another piece) has to end a word.
  const previous = text.previousSibling
  if (
    start === 0 &&
    previous?.nodeType === Node.TEXT_NODE &&
    /\S$/.test(previous.textContent ?? '')
  )
    return null
  let end = offset
  while (end < text.data.length && NAME.test(text.data[end]!)) end += 1
  return { query, node: text, start, end }
}

/* ---------- The rows ---------- */

/** One the menu lists: `group` its heading, `where` what tells it from another of its name. */
export type Row = Pick & { group: string; where?: string }

export const GROUPS = { skill: 'Skills', server: 'MCP servers', tool: 'Tools' } as const
export const RECENT = 'Recent'
export const BY_WHAT = 'In the description'

const words = (name: string) => name.toLowerCase().split(/[-:_. /]+/)

/** How well a name fits what's typed, 0 best; -1 not at all. */
function rankOf(names: readonly string[], query: string): number {
  const all = names.map((name) => name.toLowerCase())
  if (all.includes(query)) return 0
  if (all.some((name) => name.startsWith(query))) return 1
  if (all.some((name) => words(name).some((word) => word.startsWith(query)))) return 2
  // Two letters stand in the middle of nearly every name.
  if (query.length > 2 && all.some((name) => name.includes(query))) return 3
  return -1
}

/** Whether a word of a description begins with what's typed. */
export function inWords(description: string, query: string): boolean {
  const text = description.toLowerCase()
  for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + 1))
    if (at === 0 || !/[\p{L}\p{N}_]/u.test(text[at - 1]!)) return true
  return false
}

/** The name in a token, without what marks and holds it together. */
const bare = (token: string) => token.slice(1).replace(/^"|"$/g, '')

/**
 * The rows, in their groups. Nothing typed: the few used last, then the skills, then the
 * servers, those that can't be used now last. Typing narrows over all of them: the group with
 * the best match comes first and the best one first in it; the tools of a server join in, and
 * what only its description says stands at the end. One already in the message, or listed twice,
 * is listed once at most.
 */
export function pickRows(
  skills: readonly ResourceItem[],
  servers: readonly ResourceItem[],
  typed: string,
  taken: ReadonlySet<string>,
  lately: readonly string[] = [],
): Row[] {
  const query = typed.toLowerCase()
  const seen = new Set(taken)
  const once = (pick: Pick) => !seen.has(pick.token) && Boolean(seen.add(pick.token))
  const all: Pick[] = [
    ...skills.map((item) => ({ ...item, kind: 'skill' as const })),
    ...servers.map((item) => ({ ...item, kind: 'server' as const })),
  ].filter(once)
  const rows = query ? narrowed(all, servers, query, once) : atRest(all, lately)
  return apart(rows.slice(0, SHOWN))
}

function atRest(all: readonly Pick[], lately: readonly string[]): Row[] {
  const recent = lately
    .flatMap((token) => all.find((one) => one.token === token && !one.off) ?? [])
    .slice(0, LATELY)
  // With a handful of things in all, "recent" would only say the same again in another order.
  const first = all.length > LATELY + 2 ? recent : []
  const rest = all.filter((one) => !first.includes(one))
  const group = (kind: 'skill' | 'server') => {
    const own = rest.filter((one) => one.kind === kind)
    return [...own.filter((one) => !one.off), ...own.filter((one) => one.off)]
  }
  return [
    ...first.map((one) => ({ ...one, group: RECENT })),
    ...[...group('skill'), ...group('server')].map((one) => ({ ...one, group: GROUPS[one.kind] })),
  ]
}

/** With nothing typed, a long list of skills would hide that there are servers too: where its
    rest is folded into one row, and how many that are. `rest`: the line under the rows, which
    says what is to be known of the servers. null: all of them fit, or nothing follows them. */
export function foldOf(rows: readonly Row[], rest = ''): { at: number; count: number } | null {
  const from = rows.findIndex((row) => row.group === GROUPS.skill)
  const skills = rows.filter((row) => row.group === GROUPS.skill).length
  const first = rows[0]?.group === RECENT ? FIRST.few : FIRST.many
  // One more row is as well that skill itself.
  const follows = rest !== '' || rows.some((row) => row.group === GROUPS.server)
  if (skills <= first + 1 || !follows) return null
  return { at: from + first, count: skills - first }
}

function narrowed(
  all: readonly Pick[],
  servers: readonly ResourceItem[],
  query: string,
  once: (pick: Pick) => boolean,
): Row[] {
  const found: { pick: Pick; rank: number }[] = []
  const about: Pick[] = []
  for (const pick of all) {
    const rank = rankOf([bare(pick.token), pick.name], query)
    if (rank >= 0) found.push({ pick, rank })
    else if (query.length > 1 && inWords(pick.description, query)) about.push(pick)
  }
  // One letter would bring every tool there is.
  if (query.length > 1)
    for (const server of servers) {
      const byServer = rankOf([bare(server.token), server.name], query)
      let its = 0
      for (const tool of toolsOf(server)) {
        const rank = rankOf(
          [tool.name, bare(tool.token).slice(bare(server.token).length + 1)],
          query,
        )
        const joins = byServer >= 0 && byServer < 2 && its < ITS_TOOLS
        if (rank < 0 && !joins) continue
        if (!once(tool)) continue
        if (rank < 0) its += 1
        // Found by its server only, it comes after every name that fits.
        found.push({ pick: tool, rank: rank < 0 ? 4 : rank })
      }
    }
  const sorted = found.toSorted((a, b) => a.rank - b.rank)
  const kinds = [...new Set(sorted.map(({ pick }) => pick.kind))]
  return [
    ...kinds.flatMap((kind) =>
      sorted
        .filter(({ pick }) => pick.kind === kind)
        .map(({ pick }) => ({ ...pick, group: GROUPS[kind] })),
    ),
    ...about.map((one) => ({ ...one, group: BY_WHAT })),
  ]
}

/** Says where a row comes from only when that tells two of a name apart; a tool always says
    whose it is. */
function apart(rows: readonly Row[]): Row[] {
  const names = new Map<string, number>()
  const key = (row: Row) => `${row.kind} ${row.name.toLowerCase()}`
  for (const row of rows) names.set(key(row), (names.get(key(row)) ?? 0) + 1)
  return rows.map((row) =>
    row.of
      ? { ...row, where: row.of }
      : names.get(key(row))! > 1 && row.scope
        ? { ...row, where: row.scope }
        : row,
  )
}

/** A list that never came, or is still coming with nothing in it yet. */
const coming = (list: ResourceList | null) => !list || (list.loading && list.items.length === 0)
const failed = (list: ResourceList | null) => Boolean(list?.failed && list.items.length === 0)

/** The quiet line under the rows: what is still missing from them, and why. '' for nothing. */
export function restText(
  query: string,
  cwd: string | null,
  skills: ResourceList | null,
  servers: ResourceList | null,
  rows: number,
): string {
  const late = coming(skills) ? 'skills' : ''
  if (cwd && coming(servers))
    return late ? 'Looking for skills and MCP servers…' : 'Looking for MCP servers…'
  if (late) return 'Looking for skills…'
  if (failed(skills)) return 'The skills couldn’t be read'
  if (cwd && failed(servers)) return 'The MCP servers couldn’t be read'
  if (query) return rows ? '' : 'No skill or MCP server by that name'
  if (!cwd) return 'Pick a project to use its MCP servers'
  return ''
}
