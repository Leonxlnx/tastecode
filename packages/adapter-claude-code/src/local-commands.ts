import type { Dirent } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ProviderCommand, Skill, SkillScope } from '@harness/contracts'
import { staysOnThisComputer } from '@harness/proc/network-links'

/**
 * The skills and custom commands Claude Code reads from files, listed without
 * starting it. A project's full list (built-ins, MCP prompts) needs a running
 * agent, which takes 10-15 s on a cold start; until that answer lands these
 * are what the slash menu can offer at once. The agent's answer replaces them.
 *
 * Read from the folders Claude Code loads: `skills/<name>/SKILL.md` and
 * `commands/*.md` in the config folder (`CLAUDE_CONFIG_DIR`, else
 * `~/.claude`) and in the project's `.claude`, then the skills and commands of
 * the plugins `settings.json` turns on, named `plugin:name`.
 */
export type ClaudeLocalCommandOptions = {
  environment?: NodeJS.ProcessEnv
  home?: string
}

/** What Claude Code accepts after the slash (`commandName` in inventory.ts). */
const NAME = /^[^/\s:][^/\s]*$/
const MAX_DESCRIPTION = 400

export async function listClaudeLocalCommands(
  projectPath: string,
  options: ClaudeLocalCommandOptions = {},
): Promise<ProviderCommand[]> {
  const config = configFolder(options)
  const project = path.join(projectPath, '.claude')
  const found: ProviderCommand[][] = await Promise.all([
    readSkills(path.join(project, 'skills'), '', projectPath),
    readCommands(path.join(project, 'commands'), '', projectPath),
    readSkills(path.join(config, 'skills')),
    readCommands(path.join(config, 'commands')),
    readPlugins(config),
  ])
  // A project's own skill or command wins over the user's one of the same name.
  const commands = new Map<string, ProviderCommand>()
  for (const command of found.flat())
    if (!commands.has(command.name)) commands.set(command.name, command)
  return [...commands.values()]
}

/**
 * The skills Claude Code loads for a project, as a list to look at: the project's, the user's own,
 * those of their claude.ai account and those of the plugins that are on. One only Claude itself may start (`user-invocable: false`)
 * is a skill as well, though no slash command.
 */
export async function listClaudeSkills(
  projectPath: string,
  options: ClaudeLocalCommandOptions = {},
): Promise<Skill[]> {
  const config = configFolder(options)
  const listed = async (folder: string, scope: SkillScope, prefix = '', project?: string) =>
    (await skillFiles(folder, project)).map(({ directory, name, fields, markdown }) => ({
      id: path.join(directory, 'SKILL.md'),
      name: `${prefix}${name}`,
      description: (fields.description || firstLine(markdown)).slice(0, MAX_DESCRIPTION),
      source: { type: 'folder' as const, path: directory },
      scope,
      enabled: true,
      dependencyErrors: [],
    }))
  const synced = await syncedFolder(config, options)
  const lists = await Promise.all([
    listed(path.join(projectPath, '.claude', 'skills'), 'project', '', projectPath),
    listed(path.join(config, 'skills'), 'user'),
    ...(synced ? [listed(synced, 'user')] : []),
    ...(await enabledPlugins(config)).map(({ prefix, installPath }) =>
      listed(path.join(installPath, 'skills'), 'user', prefix),
    ),
  ])
  return lists.flat()
}

function configFolder({ environment = process.env, home }: ClaudeLocalCommandOptions): string {
  return environment.CLAUDE_CONFIG_DIR?.trim() || path.join(home ?? os.homedir(), '.claude')
}

/**
 * Where Claude Code keeps its copy of the skills of the claude.ai account that is signed in:
 * `skills/synced/<organization>_<account>`, beside those of every account that was before it.
 */
async function syncedFolder(
  config: string,
  { environment = process.env, home }: ClaudeLocalCommandOptions,
): Promise<string | undefined> {
  const settings = environment.CLAUDE_CONFIG_DIR?.trim() ? config : (home ?? os.homedir())
  const account = record(json(await text(path.join(settings, '.claude.json')))?.oauthAccount)
  const ids = [account?.organizationUuid, account?.accountUuid]
  // Two ids and nothing else: they name a folder.
  if (!ids.every((id) => typeof id === 'string' && /^[\w-]+$/.test(id))) return undefined
  return path.join(config, 'skills', 'synced', ids.join('_'))
}

type SkillFile = { directory: string; name: string; fields: SkillFields; markdown: string }

/** `project`: the opened folder these come with (see `followed`). */
async function skillFiles(folder: string, project?: string): Promise<SkillFile[]> {
  const found = await Promise.all(
    (await entries(folder, project)).map(async (entry): Promise<SkillFile | undefined> => {
      // A skill is often a link to a folder kept elsewhere; it is one if it has its file.
      if (!entry.isDirectory() && !entry.isSymbolicLink()) return undefined
      const directory = path.join(folder, entry.name)
      const markdown = await text(path.join(directory, 'SKILL.md'), project)
      if (markdown === undefined) return undefined
      const fields = frontmatter(markdown)
      return { directory, name: fields.name || entry.name, fields, markdown }
    }),
  )
  return found.filter((skill) => skill !== undefined)
}

async function readSkills(
  folder: string,
  prefix = '',
  project?: string,
): Promise<ProviderCommand[]> {
  return (await skillFiles(folder, project))
    .filter(
      ({ name, fields }) => fields.userInvocable?.toLowerCase() !== 'false' && NAME.test(name),
    )
    .map(({ name, fields, markdown }) =>
      command(`${prefix}${name}`, fields, markdown, prefix ? 'plugin' : 'custom'),
    )
}

/** Each `*.md` directly in the folder runs as `/<file name>`. */
async function readCommands(
  folder: string,
  prefix = '',
  project?: string,
): Promise<ProviderCommand[]> {
  const commands = await Promise.all(
    (await entries(folder, project)).map(async (entry) => {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) return undefined
      const base = entry.name.slice(0, -'.md'.length)
      if (!NAME.test(base)) return undefined
      const markdown = await text(path.join(folder, entry.name), project)
      if (markdown === undefined) return undefined
      return command(
        `${prefix}${base}`,
        frontmatter(markdown),
        markdown,
        prefix ? 'plugin' : 'custom',
      )
    }),
  )
  return commands.filter((entry) => entry !== undefined)
}

async function readPlugins(config: string): Promise<ProviderCommand[]> {
  const lists = await Promise.all(
    (await enabledPlugins(config)).flatMap(({ prefix, installPath }) => [
      readSkills(path.join(installPath, 'skills'), prefix),
      readCommands(path.join(installPath, 'commands'), prefix),
    ]),
  )
  return lists.flat()
}

/** Installed plugins that `settings.json` turns on; one that is off adds nothing. */
async function enabledPlugins(config: string): Promise<{ prefix: string; installPath: string }[]> {
  const installed = json(await text(path.join(config, 'plugins', 'installed_plugins.json')))
  const plugins = record(installed?.plugins)
  if (!plugins) return []
  const enabled = record(json(await text(path.join(config, 'settings.json')))?.enabledPlugins)
  if (!enabled) return []
  return Object.entries(plugins).flatMap(([key, installs]) => {
    if (enabled[key] !== true || !Array.isArray(installs)) return []
    const name = key.split('@')[0]
    const installPath = record(installs[0])?.installPath
    if (!name || !NAME.test(name) || typeof installPath !== 'string') return []
    return [{ prefix: `${name}:`, installPath }]
  })
}

/**
 * A row shaped as the probe reports it, which marks no row as a skill (Claude
 * names its skills only once a prompt runs), so a row does not change its
 * group, icon or Enter behaviour when the probe's answer replaces it.
 */
function command(
  name: string,
  fields: SkillFields,
  markdown: string,
  source: 'custom' | 'plugin',
): ProviderCommand {
  const description = (fields.description || firstLine(markdown)).slice(0, MAX_DESCRIPTION)
  const hint = fields.argumentHint?.trim()
  return {
    name,
    description,
    ...(hint ? { argumentHint: hint.length > 200 ? `${hint.slice(0, 199)}…` : hint } : {}),
    source,
  }
}

/**
 * Top-level `key: value` lines of a leading `---` block. A block scalar
 * (`>-`, `|`) and plain continuation lines fold into one line, which is all a
 * menu row shows.
 */
function frontmatter(markdown: string): SkillFields {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)?.[1]
  const values = new Map<string, string>()
  let current: string | undefined
  for (const line of block?.split(/\r?\n/) ?? []) {
    const field = /^([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/.exec(line)
    if (field) {
      current = field[1]!
      const value = field[2]!
      values.set(current, /^[|>][1-9+-]*$/.test(value) ? '' : unquote(value))
      continue
    }
    if (current && /^\s+\S/.test(line)) {
      const previous = values.get(current)
      values.set(current, previous ? `${previous} ${line.trim()}` : line.trim())
    }
  }
  const fields: SkillFields = {}
  for (const [key, field] of FIELDS) {
    const value = values.get(key)
    if (value) fields[field] = value
  }
  return fields
}

/** The frontmatter keys a menu row uses. */
type SkillFields = {
  name?: string
  description?: string
  argumentHint?: string
  userInvocable?: string
}
const FIELDS = [
  ['name', 'name'],
  ['description', 'description'],
  ['argument-hint', 'argumentHint'],
  ['user-invocable', 'userInvocable'],
] as const satisfies ReadonlyArray<readonly [string, keyof SkillFields]>

function unquote(value: string): string {
  const quoted = /^(["'])(.*)\1$/.exec(value)
  return quoted ? quoted[2]! : value
}

/** The first heading or text line after the frontmatter. */
function firstLine(markdown: string): string {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.replace(/^#+\s*/, '').trim()
    if (trimmed) return trimmed
  }
  return ''
}

/**
 * A link that came with a project is only followed to a place on this computer; how the user's
 * own config folder is reached is the user's choice.
 */
async function followed(location: string, project: string | undefined): Promise<string> {
  if (project !== undefined && !(await staysOnThisComputer(location, project)))
    throw new Error('Network file paths are not allowed')
  return location
}

async function entries(folder: string, project?: string): Promise<Dirent[]> {
  try {
    const found = await readdir(await followed(folder, project), { withFileTypes: true })
    return found.sort((left, right) => left.name.localeCompare(right.name))
  } catch {
    return []
  }
}

async function text(file: string, project?: string): Promise<string | undefined> {
  try {
    // A byte order mark would hide the frontmatter, and JSON.parse rejects it.
    return (await readFile(await followed(file, project), 'utf8')).replace(/^\uFEFF/, '')
  } catch {
    return undefined
  }
}

function json(source: string | undefined): Record<string, unknown> | undefined {
  if (source === undefined) return undefined
  try {
    return record(JSON.parse(source))
  } catch {
    return undefined
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}
