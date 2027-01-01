import type { McpServer, ProviderCommand, Skill } from '@harness/contracts'

/**
 * What the composer's `$` menu puts in a message: `$name` for a skill, `@server` for an MCP
 * server and `@server:tool` for one of its tools; `$"my skill"` and `@"Google Drive:search"`
 * where a name holds a space or the like.
 *
 * Only a few agents read `$name` themselves, and none reads `@server`: to the others they are
 * bare words. So the words stay as the user wrote them, and a note behind them says what each
 * name is and how to reach it. Behind, not in front, for the reason in creatify.ts.
 */
export type PickedName = { marker: '$' | '@'; name: string }

/** A bare name is all of the word it stands in: "@linear-app/x.ts" is a file, not "@linear". */
const NAMES =
  /(?<=^|[\s([{])[$@](?:"[^"\n]{1,200}"(?![\p{L}\p{N}_\\/])|[\p{L}\p{N}_][\p{L}\p{N}_.:-]*(?![\p{L}\p{N}_.:\-\\/]))/gu

/** An amount of money and no more ("$10.50", "$5k"): "$3d-scenes" is a name. */
const PRICE = /^\$\d[\d.:-]*(?:[kmb]n?[.:-]*)?$/i

/** Code between backticks; a block that is still open goes to the end. */
const CODE = /```[^]*?(?:```|$)|`[^`\n]+`/g
/** What follows a `$name` that is a variable: `->`, `[`, `(`, or a value it is given. */
const AS_VARIABLE = /^(?:\??->|[[(]|[ \t]*(?:[-+*/.%]|\?\?)?=(?!>))/

/**
 * What was found in a text, without what stands in code, where `$pdf` is a variable: between
 * backticks, or pasted as it is. There one use as a variable (`$pdf->Output()`) tells it, for
 * every line from the first such use to the last and for others that end as code does.
 * The chat box draws by the same rule (apps/ui `tokens.ts`).
 */
function outsideCode<T extends { token: string; at: number }>(text: string, found: T[]): T[] {
  if (found.length === 0) return found
  const nameOf = (token: string) => token.replace(/[.:-]+$/, '')
  const variables = new Map<string, { first: number; last: number }>()
  for (const { token, at } of found) {
    const name = nameOf(token)
    const behind = at + name.length
    if (token[0] !== '$' || !AS_VARIABLE.test(text.slice(behind, behind + 20))) continue
    variables.set(name, { first: variables.get(name)?.first ?? at, last: at })
  }
  const blocks = text.includes('`') ? [...text.matchAll(CODE)] : []
  let block = 0
  return found.filter(({ token, at }) => {
    while (block < blocks.length && blocks[block]!.index + blocks[block]![0].length <= at)
      block += 1
    if (block < blocks.length && blocks[block]!.index < at) return false
    const used = variables.get(nameOf(token))
    if (!used) return true
    if (at >= used.first && at <= used.last) return false
    const end = text.indexOf('\n', at)
    return !/[;{}]$/.test(text.slice(at, end === -1 ? undefined : end).trimEnd())
  })
}

/** The names a message may have picked, each once, in its order. */
export function pickedNames(text: string): PickedName[] {
  // Nearly every prompt has neither, and a pasted log can be long.
  if (!text.includes('$') && !text.includes('@')) return []
  const found = new Map<string, PickedName>()
  const hits = [...text.matchAll(NAMES)].map((one) => ({ token: one[0], at: one.index }))
  for (const { token } of outsideCode(text, hits)) {
    const marker = token[0] as '$' | '@'
    const name = token[1] === '"' ? token.slice(2, -1) : token.slice(1)
    if (PRICE.test(token)) continue
    found.set(`${marker}${name}`, { marker, name })
  }
  return [...found.values()]
}

/** A picked name as it stands in the message. */
const written = ({ marker, name }: PickedName) =>
  `${marker}${/^[\p{L}\p{N}_][\p{L}\p{N}_.:-]*$/u.test(name) ? name : `"${name}"`}`

/** The name as it is, and without the punctuation a sentence puts behind it ("use @linear."). */
const spellings = (name: string) => [...new Set([name, name.replace(/[.:-]+$/, '')])]

/** `waits`: why a server can't be used right now. */
type Waits = { waits?: string }
const USABLE: Waits = {}
const WAITS_FOR_SIGN_IN: Waits = { waits: 'it waits for a sign-in' }
const DID_NOT_START: Waits = { waits: 'it did not start' }

/** What a picked name turned out to be. */
export type Picked =
  | { as: PickedName; skill: string; file?: string }
  | ({ as: PickedName; server: string; tool?: string } & Waits)

/** The skill a `$name` means: the first of that name, as the menu lists them. */
export function pickedSkill(as: PickedName, skills: readonly Skill[]): Skill | undefined {
  for (const name of spellings(as.name)) {
    const found = skills.find((one) => one.enabled && one.name.replace(/^\$/, '') === name)
    if (found) return found
  }
  return undefined
}

/** The command a `$name` means: a skill only the agent lists, a plugin's or its account's. */
export function pickedCommand(
  as: PickedName,
  commands: readonly ProviderCommand[],
): ProviderCommand | undefined {
  const skills = commands.filter((one) => one.kind === 'skill')
  for (const name of spellings(as.name)) {
    const found = skills.find((one) => one.name === name || one.aliases?.includes(name))
    if (found) return found
  }
  return undefined
}

/** Whether an agent that looks for `$name` itself sees this one: Codex knows a name by plain
    letters, digits, `_`, `-` and `:`, and the quotes around any other are ours. */
export const readAsSkillName = ({ name }: PickedName): boolean =>
  /^[\w:-]+$/.test(name.replace(/[.:-]+$/, ''))

/** The skills of a message that an adapter may turn into a command (skillMentionAsCommand in
    adapter-acp): each a word by itself, in a message that isn't a command already. */
export function namesRunAsCommand(text: string, names: readonly PickedName[]): PickedName[] {
  if (/^\s*\/[^/\s]+(?:\s|$)/.test(text)) return []
  const words = new Set(text.split(/\s+/))
  return names.filter(({ name }) => !/[.:-]$/.test(name) && words.has(`$${name}`))
}

/** The server, or the tool of one, that an `@name` means. */
export function pickedServer(as: PickedName, servers: readonly McpServer[]): Picked | undefined {
  const on = servers.filter((one) => one.enabled)
  for (const name of spellings(as.name)) {
    const exact = on.find((one) => one.id === name)
    if (exact) return { as, server: exact.id, ...waiting(exact) }
    // An id can hold a colon itself ("plugin:docs:search"), so the longest one counts.
    const owner = on
      .filter((one) => name.startsWith(`${one.id}:`))
      .sort((a, b) => b.id.length - a.id.length)[0]
    if (!owner) continue
    const asked = name.slice(owner.id.length + 1)
    const tool = owner.tools.find((one) => one.name === asked)
    if (tool) return { as, server: owner.id, tool: tool.name, ...waiting(owner) }
  }
  return undefined
}

/** Why a server can't be used just now: it was ready when it was picked, or the message waited. */
function waiting(server: McpServer): Waits {
  if (server.auth?.status === 'sign_in_required') return WAITS_FOR_SIGN_IN
  if (server.startup?.state === 'failed') return DID_NOT_START
  return USABLE
}

/** Opens and closes the note. Provider history takes the note off by these exact texts: neither
    may change; write a new pair instead. */
export const PICKED_NOTE_OPEN =
  '\n\n<tastecode_picked>\nThe user picked these by name in the message above. Use each one for the part that names it.\n'
export const PICKED_NOTE_CLOSE = '\n</tastecode_picked>'

/** The note for what a message picked; '' when it picked nothing there is. */
export function pickedNote(picked: readonly Picked[]): string {
  if (picked.length === 0) return ''
  const lines = picked.map((one) => {
    const name = written(one.as)
    if ('skill' in one)
      return `- ${name}: the skill "${one.skill}". Load it with your skill tool${
        one.file ? `; without one, read ${one.file} in full and follow it` : ''
      }.`
    const what = one.tool
      ? `the tool "${one.tool}" of the MCP server "${one.server}"`
      : `the MCP server "${one.server}". Use its tools`
    return one.waits
      ? `- ${name}: ${what}. It can't be used right now: ${one.waits}. Say so if you can't do the work without it.`
      : `- ${name}: ${what}.`
  })
  return `${PICKED_NOTE_OPEN}${lines.join('\n')}${PICKED_NOTE_CLOSE}`
}

/** The user's words of a prompt that carried the note; any other text as it is. */
export function withoutPickedNote(text: string): string {
  const trimmed = text.trimEnd()
  if (!trimmed.endsWith(PICKED_NOTE_CLOSE)) return text
  const open = trimmed.lastIndexOf(PICKED_NOTE_OPEN)
  return open === -1 ? text : text.slice(0, open)
}
