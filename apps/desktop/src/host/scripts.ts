/**
 * A project's own scripts (`scripts.list`), read from the package.json, Makefile and
 * pyproject.toml of its folder, and the way a terminal runs one. The files are read again only
 * when they changed. Nothing in them is run here: a script starts when the user picks it.
 */
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ProjectScript } from '@yolren/contracts'
import { staysOnThisComputer } from '@harness/proc/network-links'

/** A name that is one plain word to every shell. Any other is left out: it would need quotes
    that cmd, PowerShell and a POSIX shell each read differently. */
const PLAIN = /^[\w@][\w.:@/+-]*$/
/** The most a file may hold to be read, and the most scripts offered. */
const FILE_LIMIT = 512 * 1024
const MOST = 80
const DOES_CHARACTERS = 200
/** How many folders are remembered, and how far up a workspace's lock file is looked for. */
const KEEP = 40
const LEVELS = 6

/** What a package manager runs by itself around its own commands. */
const LIFECYCLE = new Set(
  (
    'preinstall install postinstall prepublish prepublishOnly publish postpublish prepare ' +
    'prepack postpack preversion version postversion dependencies'
  ).split(' '),
)

const LOCKS = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
] as const

const MAKEFILES = ['GNUmakefile', 'makefile', 'Makefile'] as const

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** What stands there; undefined for nothing, or for a link that leads from `folder`, the opened
    one, to another computer: that is not looked up. */
const look = async (path: string, folder: string) =>
  (await staysOnThisComputer(path, folder).catch(() => false))
    ? await stat(path).catch(() => undefined)
    : undefined

/** A file's state in one word; undefined where there is no such file. */
async function stamp(path: string, folder: string): Promise<string | undefined> {
  const found = await look(path, folder)
  return found?.isFile() && found.size <= FILE_LIMIT ? `${found.mtimeMs}:${found.size}` : undefined
}

const there = async (path: string, folder: string) => !!(await look(path, folder))?.isFile()

/** The scripts of a package.json, in its own order, run by `manager`. */
export function packageScripts(text: string, manager: string): ProjectScript[] {
  const scripts = record(record(JSON.parse(text.replace(/^\uFEFF/, '')))['scripts'])
  return Object.entries(scripts).flatMap(([name, does]) => {
    if (typeof does !== 'string' || !PLAIN.test(name) || LIFECYCLE.has(name)) return []
    // `pretest` and `posttest` run with `test`.
    const around = /^(?:pre|post)(.+)$/.exec(name)?.[1]
    if (around && around in scripts) return []
    return [{ name, run: `${manager} run ${name}`, ...describe(does) }]
  })
}

/** What starts a line of a Makefile that is no rule, though a colon may follow. */
const DIRECTIVE =
  /^(?:ifn?eq|ifn?def|else|include|-include|sinclude|define|export|unexport|override|vpath)\s+[^\s:]/

/**
 * The targets of a Makefile that are things to do: those it calls .PHONY, or in one that
 * names none, those that don't look like a file. A `## comment` after one says what it does.
 */
export function makeTargets(text: string): ProjectScript[] {
  const lines = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/)
  const phony = new Set<string>()
  const targets = new Map<string, string>()
  for (const line of lines) {
    // `name:` and `name::`, never an assignment (`name := value`, `name ::= value`).
    const rule = DIRECTIVE.test(line) ? null : /^([^\s:#=][^:#=]*?)\s*::?(?![:=])(.*)$/.exec(line)
    if (!rule) continue
    const names = rule[1]!.split(/\s+/)
    const [needs = '', says = ''] = rule[2]!.split('##')
    if (names[0] === '.PHONY') for (const name of needs.split(/\s+/)) phony.add(name)
    else for (const name of names) targets.set(name, targets.get(name) || says.trim())
  }
  return [...targets].flatMap(([name, says]) => {
    if (!PLAIN.test(name)) return []
    if (phony.size > 0 ? !phony.has(name) : /[./]/.test(name)) return []
    return [{ name, run: `make ${name}`, ...describe(says) }]
  })
}

/** The commands a pyproject.toml declares, run by the tool that keeps its environment. */
export function pythonScripts(text: string, runner: string): ProjectScript[] {
  let inside = false
  return text.split(/\r?\n/).flatMap((line) => {
    const table = /^\s*\[\s*([^\]]+?)\s*\]/.exec(line)?.[1]
    if (table !== undefined) {
      inside = /^(?:project|tool\.(?:poetry|pdm))\.scripts$/.test(table.replace(/\s*\.\s*/g, '.'))
      return []
    }
    const name = inside ? /^\s*(["']?)([^"'=\s]+)\1\s*=/.exec(line)?.[2] : undefined
    // pdm keeps settings for all of them under names of its own that start with _.
    if (!name || name.startsWith('_') || !PLAIN.test(name)) return []
    return [{ name, run: `${runner} run ${name}` }]
  })
}

const describe = (does: string) => {
  const line = does.trim().split(/\r?\n/, 1)[0]!
  return line ? { does: line.slice(0, DOES_CHARACTERS) } : {}
}

/** The package manager of a folder: the one its package.json names, or the one whose lock
    file is nearest, here or further up in the workspace it is part of. */
async function managerOf(folder: string, manifest: string): Promise<string> {
  const named = record(JSON.parse(manifest.replace(/^\uFEFF/, '')))['packageManager']
  const own = typeof named === 'string' ? /^(npm|pnpm|yarn|bun)@/.exec(named)?.[1] : undefined
  if (own) return own
  let at = folder
  for (let level = 0; level < LEVELS; level++) {
    for (const [lock, manager] of LOCKS) if (await there(join(at, lock), folder)) return manager
    const up = dirname(at)
    // A repository's folder is as far as its workspace goes.
    if (up === at || (await look(join(at, '.git'), folder))) break
    at = up
  }
  return 'npm'
}

async function pythonRunner(folder: string, text: string): Promise<string | undefined> {
  const has = (lock: string) => there(join(folder, lock), folder)
  if (await has('uv.lock')) return 'uv'
  if ((await has('poetry.lock')) || /^\s*\[tool\.poetry[\].]/m.test(text)) return 'poetry'
  if ((await has('pdm.lock')) || /^\s*\[tool\.pdm[\].]/m.test(text)) return 'pdm'
  // Without one the commands exist only inside an environment nobody here knows.
  return undefined
}

/** What one file has, or nothing where it can't be read as what it should be. */
const attempt = (read: () => Promise<ProjectScript[]>) => read().catch((): ProjectScript[] => [])

async function read(folder: string, makefile: string | undefined): Promise<ProjectScript[]> {
  const text = async (name: string) => {
    if (!(await staysOnThisComputer(join(folder, name), folder)))
      throw new Error('Network file paths are not allowed')
    return readFile(join(folder, name), 'utf8')
  }
  const lists = await Promise.all([
    attempt(async () => {
      const manifest = await text('package.json')
      return packageScripts(manifest, await managerOf(folder, manifest))
    }),
    attempt(async () => (makefile ? makeTargets(await text(makefile)) : [])),
    attempt(async () => {
      const project = await text('pyproject.toml')
      const runner = await pythonRunner(folder, project)
      return runner ? pythonScripts(project, runner) : []
    }),
  ])
  return lists.flat().slice(0, MOST)
}

const known = new Map<string, { stamp: string; scripts: ProjectScript[] }>()

/** The scripts of a folder, read again only once one of the files they come from changed. */
export async function projectScripts(folder: string): Promise<ProjectScript[]> {
  const names = ['package.json', 'pyproject.toml', ...MAKEFILES]
  // Another package manager changes how each one runs, so which there are counts too.
  const locks = [...LOCKS.map(([lock]) => lock), 'uv.lock', 'poetry.lock', 'pdm.lock']
  const [stamps, locked] = await Promise.all([
    Promise.all(names.map((name) => stamp(join(folder, name), folder))),
    Promise.all(locks.map((lock) => there(join(folder, lock), folder))),
  ])
  const now = [...stamps, ...locked].join('|')
  const before = known.get(folder)
  if (before?.stamp === now) return before.scripts
  // A file that is missing, or too big to be one, is not read.
  const has = (name: string) => stamps[names.indexOf(name)] !== undefined
  const makefile = MAKEFILES.find(has)
  const scripts =
    has('package.json') || has('pyproject.toml') || makefile ? await read(folder, makefile) : []
  known.delete(folder)
  known.set(folder, { stamp: now, scripts })
  for (const [oldest] of known) {
    if (known.size <= KEEP) break
    known.delete(oldest)
  }
  return scripts
}

/**
 * The program and arguments of a terminal that runs one command line. On Windows through cmd:
 * PowerShell takes a package manager's `.ps1` first and refuses it under its default policy.
 * Elsewhere through the user's own shell as a terminal has it, whose files say where the
 * programs are (nvm, for one).
 */
export function terminalCommand(
  run: string,
  shell: string,
  platform = process.platform,
): [file: string, args: string[] | string] {
  return platform === 'win32'
    ? [process.env['ComSpec'] ?? 'cmd.exe', `/d /s /v:off /c "${run}"`]
    : [shell, ['-l', '-i', '-c', run]]
}
