import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { McpScope, McpServer, Skill } from '@yolren/contracts'
import { staysOnThisComputer } from '@harness/proc/network-links'
import { JsonLines, oneAtATime, runTool, within, type Tool } from './tools'

export type Seat = { tool: Tool; dir?: string; key: string }

const fields = (value: unknown) =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const str = (value: unknown) => (typeof value === 'string' ? value : '')

const CONNECT_MS = 9_000
const POLL_MS = 600

function detailOf(config: Record<string, unknown>) {
  const url = str(config['url'])
  if (url) {
    try {
      return new URL(url).host
    } catch {
      return ''
    }
  }
  const command = str(config['command'])
  return command ? basename(command.split(/\s+/)[0] ?? '') : ''
}

const SCOPES: Record<string, McpServer['scope']> = {
  user: 'user',
  project: 'project',
  local: 'local',
  dynamic: 'other',
  enterprise: 'managed',
  managed: 'managed',
  claudeai: 'claude.ai',
  'claude.ai': 'claude.ai',
}

function serverOf(raw: unknown): McpServer | null {
  const row = fields(raw)
  const name = str(row['name'])
  if (!name) return null
  const config = fields(row['config'])
  const scope = str(row['scope']) || str(config['scope'])
  const status = str(row['status'])
  const type = str(config['type'])
  const tools = Array.isArray(row['tools']) ? row['tools'].length : Number(row['toolCount'])
  const error = str(row['error']).split('\n')[0]?.slice(0, 200)
  const detail = detailOf(config)
  return {
    name: name.slice(0, 80),
    scope:
      SCOPES[scope] ??
      (scope.startsWith('plugin') || name.startsWith('plugin:') ? 'plugin' : 'other'),
    status:
      status === 'connected' ||
      status === 'failed' ||
      status === 'needs-auth' ||
      status === 'pending' ||
      status === 'disabled'
        ? status
        : 'failed',
    ...(type === 'stdio' || type === 'http' || type === 'sse'
      ? { transport: type }
      : type
        ? { transport: 'other' as const }
        : {}),
    ...(detail ? { detail } : {}),
    ...(error ? { error } : {}),
    ...(Number.isFinite(tools) && tools >= 0 ? { tools } : {}),
  }
}

export async function listServers(seat: Seat, cwd: string): Promise<McpServer[]> {
  return oneAtATime(seat.key, async () => {
    const lines = new JsonLines(
      seat.tool,
      ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      { cwd: cwd || homedir(), ...(seat.dir ? { env: { CLAUDE_CONFIG_DIR: seat.dir } } : {}) },
    )
    const waiting = new Map<string, (answer: Record<string, unknown>) => void>()
    let serial = 0
    lines.onMessage = (message) => {
      if (message['type'] !== 'control_response') return
      const response = fields(message['response'])
      const done = waiting.get(str(response['request_id']))
      if (done) {
        waiting.delete(str(response['request_id']))
        done(fields(response['response']))
      }
    }
    const ask = (request: Record<string, unknown>) =>
      within(
        Promise.race([
          new Promise<Record<string, unknown>>((done) => {
            const id = `yolren-${++serial}`
            waiting.set(id, done)
            lines.write({ type: 'control_request', request_id: id, request })
          }),
          lines.exited.then(() => {
            throw new Error('Claude Code stopped')
          }),
        ]),
        20_000,
        'Asking Claude Code',
      )
    try {
      await ask({ subtype: 'initialize' })
      const until = Date.now() + CONNECT_MS
      let servers: McpServer[] = []
      for (;;) {
        const answer = await ask({ subtype: 'mcp_status' })
        const rows = Array.isArray(answer['mcpServers']) ? answer['mcpServers'] : []
        servers = rows.flatMap((row) => serverOf(row) ?? [])
        if (!servers.some((one) => one.status === 'pending') || Date.now() > until) break
        await new Promise((done) => setTimeout(done, POLL_MS))
      }
      return servers
    } finally {
      await lines.close()
    }
  })
}

function wordsOf(line: string): string[] {
  const words: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  for (let match = pattern.exec(line); match; match = pattern.exec(line))
    words.push(match[1] ?? match[2] ?? match[3] ?? '')
  return words
}

const validName = (name: string) => /^[\w.-]{1,64}$/.test(name)

export async function addServer(
  seat: Seat,
  cwd: string,
  name: string,
  scope: McpScope,
  transport: 'stdio' | 'http',
  target: string,
): Promise<string | null> {
  if (!validName(name)) return 'A name is letters, numbers, dots, dashes and underscores.'
  if (scope !== 'user' && !cwd) return 'Open a folder to add a server to it.'
  const args = ['mcp', 'add', '--scope', scope]
  if (transport === 'http') {
    const url = target.trim()
    if (!/^https?:\/\/\S+$/i.test(url)) return 'An address starts with https:// or http://.'
    args.push('--transport', 'http', name, url)
  } else {
    const words = wordsOf(target.trim())
    if (!words.length) return 'Say the command that starts the server.'
    args.push(name, '--', ...words)
  }
  const done = await oneAtATime(seat.key, () =>
    runTool(seat.tool, args, {
      cwd: cwd || homedir(),
      ...(seat.dir ? { env: { CLAUDE_CONFIG_DIR: seat.dir } } : {}),
      timeout: 20_000,
    }),
  )
  return done.code === 0
    ? null
    : lastLine(done.stderr || done.stdout) || 'Claude Code couldn’t add it.'
}

export async function removeServer(
  seat: Seat,
  cwd: string,
  name: string,
  scope: McpScope,
): Promise<string | null> {
  if (!validName(name.replace(/^plugin:/, ''))) return 'That server can’t be removed here.'
  const done = await oneAtATime(seat.key, () =>
    runTool(seat.tool, ['mcp', 'remove', name, '--scope', scope], {
      cwd: cwd || homedir(),
      ...(seat.dir ? { env: { CLAUDE_CONFIG_DIR: seat.dir } } : {}),
      timeout: 20_000,
    }),
  )
  return done.code === 0
    ? null
    : lastLine(done.stderr || done.stdout) || 'Claude Code couldn’t remove it.'
}

const lastLine = (text: string) =>
  text
    .trim()
    .split('\n')
    .filter((line) => line.trim())
    .pop()
    ?.slice(0, 200) ?? ''

const configDir = (seat: Seat | null) => seat?.dir ?? join(homedir(), '.claude')

function frontOf(text: string): { name?: string; description?: string } {
  const top = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
  const read = (key: string) => {
    const line = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(top)?.[1]?.trim() ?? ''
    return line.replace(/^["']|["']$/g, '')
  }
  const name = read('name')
  const description = read('description')
  return { ...(name ? { name } : {}), ...(description ? { description } : {}) }
}

async function entries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true })
  } catch {
    return []
  }
}

/** A link that came with a project (`cwd`) is only followed to a place on this computer; how the
    user's own config folder is reached is the user's choice. */
const onlyHere = (path: string, cwd: string) => staysOnThisComputer(path, cwd).catch(() => false)

/** `cwd`: the project, for its own skills. */
async function skillsIn(base: string, where: Skill['where'], cwd?: string): Promise<Skill[]> {
  const here = async (path: string) => cwd === undefined || (await onlyHere(path, cwd))
  const found: Skill[] = []
  const skills = join(base, 'skills')
  for (const entry of (await here(skills)) ? await entries(skills) : []) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const folder = join(skills, entry.name)
    const file = join(folder, 'SKILL.md')
    const text = (await here(file)) ? await readFile(file, 'utf8').catch(() => null) : null
    if (text === null) continue
    const front = frontOf(text.slice(0, 8000))
    found.push({
      name: (front.name ?? entry.name).slice(0, 80),
      description: (front.description ?? '').slice(0, 400),
      path: folder,
      where,
      kind: 'skill',
    })
  }
  const commands = join(base, 'commands')
  for (const entry of (await here(commands)) ? await entries(commands) : []) {
    const files = entry.isDirectory()
      ? (await entries(join(commands, entry.name))).map((one) => ({
          file: join(commands, entry.name, one.name),
          name: `${entry.name}:${one.name}`,
          ok: one.isFile(),
        }))
      : [{ file: join(commands, entry.name), name: entry.name, ok: entry.isFile() }]
    for (const { file, name, ok } of files) {
      if (!ok || !name.endsWith('.md')) continue
      const text = await readFile(file, 'utf8').catch(() => null)
      if (text === null) continue
      const front = frontOf(text.slice(0, 8000))
      const first = text
        .replace(/^---[\s\S]*?---/, '')
        .split('\n')
        .find((line) => line.trim())
      found.push({
        name: name.slice(0, -3).slice(0, 80),
        description: (front.description ?? first?.replace(/^#+\s*/, '') ?? '').slice(0, 400),
        path: file,
        where,
        kind: 'command',
      })
    }
  }
  return found
}

export async function listSkills(seat: Seat | null, cwd: string): Promise<Skill[]> {
  const mine = await skillsIn(configDir(seat), 'user')
  const theirs = cwd ? await skillsIn(join(cwd, '.claude'), 'project', cwd) : []
  const byName = new Intl.Collator(undefined, { sensitivity: 'base' })
  const sorted = (list: Skill[]) => list.sort((a, b) => byName.compare(a.name, b.name))
  return [...sorted(theirs), ...sorted(mine)]
}

export async function createSkill(
  seat: Seat | null,
  cwd: string,
  where: Skill['where'],
  name: string,
  description: string,
): Promise<{ path?: string; error?: string }> {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  if (!slug) return { error: 'Give it a name.' }
  if (where === 'project' && !cwd) return { error: 'Open a folder to add a skill to it.' }
  const base = where === 'user' ? configDir(seat) : join(cwd, '.claude')
  const folder = join(base, 'skills', slug)
  if (where !== 'user' && !(await onlyHere(folder, cwd)))
    return { error: 'Network file paths are not allowed.' }
  try {
    await mkdir(join(base, 'skills'), { recursive: true })
    await mkdir(folder)
  } catch {
    return { error: `There's already a skill called ${slug}.` }
  }
  const about =
    description.trim().replace(/\s+/g, ' ').slice(0, 300) ||
    `What ${slug} does, and when to use it.`
  const file = join(folder, 'SKILL.md')
  await writeFile(
    file,
    `---\nname: ${slug}\ndescription: ${about}\n---\n\n# ${name.trim()}\n\nWrite the steps the agent should follow here.\n`,
    { flag: 'wx' },
  )
  return { path: file }
}
