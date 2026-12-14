import type { ProviderCommand } from '@harness/contracts'

/**
 * ACP `available_commands_update` entries as the composer offers them.
 *
 * Written against grok 1.0.62 `agent stdio` (fixtures/available-commands-grok-1.0.62.json):
 * `{ name, description, input: { hint } | null, _meta? }`. Entries are read one
 * by one, so a malformed entry drops only itself, never the agent's whole list.
 */

const COMMAND_NAME = /^[^/\s]\S*$/
const MAX_NAME = 200
const MAX_HINT = 200

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** A skill is a command whose definition is a SKILL.md file. */
export function acpCommandSkillPath(entry: unknown): string | undefined {
  const path = record(record(entry)?._meta)?.path
  return typeof path === 'string' && /(?:^|[\\/])SKILL\.md$/i.test(path) ? path : undefined
}

/** The name the agent runs when a message starts with `/name`, or undefined when unusable. */
export function acpCommandName(entry: unknown): string | undefined {
  const raw = record(entry)?.name
  if (typeof raw !== 'string') return undefined
  // The spec names commands without the slash; tolerate an agent that sends one.
  const name = raw.trim().replace(/^\//, '')
  return name.length <= MAX_NAME && COMMAND_NAME.test(name) ? name : undefined
}

/**
 * Whether a prompt is a slash command: `/name`, then nothing, a space or a
 * newline. A path such as `/usr/bin` has a second slash in its first word.
 */
export function startsWithAcpCommand(text: string): boolean {
  return /^\/[^/\s]+(?:\s|$)/.test(text.trimStart())
}

/**
 * TasteCode's composer puts a picked skill in a message as `$name` (Codex reads that
 * itself). An agent whose skills are commands runs one only when the prompt starts with
 * `/name`, and reads `$name` as plain words. So the first `$name` that names one of the
 * session's skill commands goes to the front as `/name`, the rest of the message after it.
 * A message that already starts with a command, and `$` words naming no skill, stay as
 * they are.
 */
export function skillMentionAsCommand(text: string, commands: readonly ProviderCommand[]): string {
  if (startsWithAcpCommand(text)) return text
  const skills = new Set<string>()
  for (const command of commands) {
    if (command.kind !== 'skill') continue
    skills.add(command.name)
    for (const alias of command.aliases ?? []) skills.add(alias)
  }
  if (skills.size === 0) return text
  for (const match of text.matchAll(/(^|\s)\$(\S+)/g)) {
    const name = match[2]!
    if (!skills.has(name)) continue
    const start = match.index + match[1]!.length
    // The token goes with the space or line break after it, as the composer put it in.
    const after = text.slice(start + 1 + name.length).replace(/^\s/, '')
    const rest = `${text.slice(0, start)}${after}`.trim()
    return rest ? `/${name} ${rest}` : `/${name}`
  }
  return text
}

export function mapAcpCommands(entries: readonly unknown[]): ProviderCommand[] {
  const seen = new Set<string>()
  const commands: ProviderCommand[] = []
  for (const entry of entries) {
    const name = acpCommandName(entry)
    if (!name || seen.has(name)) continue
    seen.add(name)
    const fields = record(entry)!
    const input = record(fields.input)
    const hint = typeof input?.hint === 'string' ? input.hint.trim() : ''
    commands.push({
      name,
      description: typeof fields.description === 'string' ? fields.description : '',
      ...(hint
        ? { argumentHint: hint.length > MAX_HINT ? `${hint.slice(0, MAX_HINT - 1)}…` : hint }
        : {}),
      ...(acpCommandSkillPath(entry) ? { kind: 'skill' as const } : {}),
    })
  }
  return commands
}
