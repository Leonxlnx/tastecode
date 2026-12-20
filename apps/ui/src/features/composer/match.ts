/**
 * What the chat box's `$` and `@` menu (ResourceMenu.tsx) works out from the box's text and the
 * lists: the trigger at the caret, what matches it and in what order, what the sheet says with
 * nothing to list. As the classic client's composer did (apps/web `Composer.tsx`
 * `composerResourceTriggerAt`, `ComposerResourcePicker.tsx` `rankedRows`).
 */
import type { ResourceItem, ResourceKind, ResourceList } from '@yolren/contracts'

export type Marker = '$' | '@'

export const KINDS: Record<Marker, ResourceKind> = { $: 'skills', '@': 'servers' }
const NOUNS: Record<Marker, { one: string; many: string }> = {
  $: { one: 'skill', many: 'skills' },
  '@': { one: 'MCP server', many: 'MCP servers' },
}

/** The most it shows; the rest come as you type (as the slash menu). */
const SHOWN = 60
const NAME = /[\w.:-]/

/** A `$` or `@` being typed at the caret, and the name typed after it so far. */
export type Trigger = { marker: Marker; query: string; node: Text; start: number; end: number }

/** The trigger at a caret in a piece of the box's text: the marker at a word's start (the
    text's start, or after a space or an opening bracket), then name characters to the caret.
    `end`: where the name the caret is in ends. */
export function triggerAt(node: Node, offset: number): Trigger | null {
  if (node.nodeType !== Node.TEXT_NODE) return null
  const text = node as Text
  const found = /(^|[\s([{])([$@])([\w.:-]*)$/.exec(text.data.slice(0, offset))
  if (!found) return null
  const query = found[3]!
  // A price or an amount ("$10", "@2x"), not a name: Enter has to send it, not pick a skill
  // whose description happens to hold the digits.
  if (/^\d/.test(query)) return null
  const start = offset - query.length - 1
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
  return { marker: found[2] as Marker, query, node: text, start, end }
}

/** The box's text on either side of a trigger, without it: what's in the message already. */
export function textBeside(box: Node, trigger: Trigger): string {
  const before = document.createRange()
  before.selectNodeContents(box)
  before.setEnd(trigger.node, trigger.start)
  const after = document.createRange()
  after.selectNodeContents(box)
  after.setStart(trigger.node, trigger.end)
  return `${before.toString()} ${after.toString()}`
}

/** The skills' and servers' tokens already in the message. */
export function tokensIn(text: string): Set<string> {
  return new Set(text.match(/(?<=^|[\s([{])[$@][\w.:-]+/g) ?? [])
}

/**
 * What matches what's typed, best first: the name exactly, then its start, then a word's
 * start in it (or in its shown name), then anywhere in it, then in what it does; one already
 * in the message, or listed twice, once at most.
 */
export function ranked(
  items: readonly ResourceItem[],
  typed: string,
  taken: ReadonlySet<string>,
): ResourceItem[] {
  const query = typed.toLowerCase()
  const seen = new Set<string>()
  const rows: { item: ResourceItem; rank: number }[] = []
  for (const item of items) {
    if (taken.has(item.token) || seen.has(item.token)) continue
    seen.add(item.token)
    const names = [item.token.slice(1).toLowerCase(), item.name.toLowerCase()]
    let rank = -1
    if (!query || names.includes(query)) rank = 0
    else if (names[0]!.startsWith(query)) rank = 1
    else if (names.some((name) => name.split(/[-:_. ]/).some((word) => word.startsWith(query))))
      rank = 2
    else if (names.some((name) => name.includes(query))) rank = 3
    else if (query.length > 1 && item.description.toLowerCase().includes(query)) rank = 4
    if (rank >= 0) rows.push({ item, rank })
  }
  return rows
    .sort((a, b) => a.rank - b.rank)
    .slice(0, SHOWN)
    .map((row) => row.item)
}

/** What the sheet says with nothing to list. */
export function noneText(
  marker: Marker,
  query: string,
  cwd: string | null,
  list: ResourceList | null,
): string {
  const noun = NOUNS[marker]
  if (!cwd && marker !== '$') return `Pick a project to see its ${noun.many}`
  if (!list || (list.loading && list.items.length === 0)) return `Looking for ${noun.many}…`
  if (list.failed && list.items.length === 0) return `Couldn’t read the ${noun.many}`
  if (query) return `No ${noun.one} by that name`
  return `No ${noun.many} for this project yet`
}
