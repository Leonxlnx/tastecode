import { open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { locateCommand } from './cli.js'
import { checkoutsFolder } from './data-folder.js'
import { nativeOnly } from './locate.js'
import { existsOnThisComputer, type LookedAt, staysOnThisComputer } from './network-links.js'

/**
 * Which settings of an opened repository name a program git would start, and what they are
 * put back to when the app itself runs git (git.ts).
 *
 * The list follows git's own documentation of its settings. Left out, because no command the
 * app runs by itself reaches them: editors, pagers (output is a pipe), aliases, merge drivers,
 * diff and merge tools, `submodule.<name>.update`, `trailer.*`, and the diff settings, which
 * `--no-ext-diff` and `--no-textconv` turn off.
 *
 * A repository's own config is trusted only as far as git needs it to read the files:
 * git-lfs and git-crypt write their filter there, and a snapshot without them would store
 * whole binaries or decrypted text. They are kept by name when they are the ones on PATH.
 */

/**
 * The `.git` of a folder leads to another computer, by a link or by the name in it. It came with
 * the folder, so nobody chose to go there: such a folder counts as one without a repository.
 */
export class RepositoryElsewhere extends Error {
  constructor() {
    super('its .git leads to another computer')
    this.name = 'RepositoryElsewhere'
  }
}

/** One setting; `trusted` when it is not the repository's own. */
export type ConfigEntry = { key: string; value: string; trusted: boolean }

/** Which submodules a command still runs `git status` in: none, the direct ones, or all below. */
export type SubmoduleScan = 'none' | 'direct' | 'all'

type RunGit = (args: readonly string[], cwd: string) => Promise<{ stdout: Buffer }>

/** Words a config holds when it can name such a program; without one git is not asked. */
const SUSPICIOUS =
  /\b(?:clean|smudge|process|sshcommand|askpass|gitproxy|alternaterefscommand|helper|showsignature|allow|uploadpack|receivepack|vcs|recurse|lfs|recentobjectshook|hook|include|includeif)\b/i

/** Stands for text that could not be read here: git is asked, each time anew. */
const ASK_GIT = '[include]'

/** The same settings as git's `--get-regexp` wants them. */
const PATTERN =
  '^(filter\\..*\\.(clean|smudge|process|required)|core\\.(sshcommand|askpass|gitproxy|alternaterefscommand)|credential\\.(.*\\.)?helper|log\\.showsignature|protocol\\.(.*\\.)?allow|remote\\..*\\.(uploadpack|receivepack|vcs)|submodule\\.recurse|lfs\\.(.*\\.)?(standalonetransferagent|clean|smudge|path)|gc\\.recentobjectshook|hook\\..*)$'

/** A filter command: its program, in quotes or a plain word, and its arguments. */
const FILTER_COMMAND = /^(?:"((?:[^"\\$`]|\\\\)+)"|([\w./:-]+)) (.+)$/
/** The arguments git-lfs and git-crypt write themselves. */
const KNOWN_ARGUMENTS =
  /^(?:clean|smudge|filter-process)(?: --skip| --key-name=[\w.-]+| --| "?%f"?)*$/

/**
 * The settings to put on top of the config of the repository at `cwd`. Asks git only when the
 * config files hold a word that matters, so an ordinary repository costs a few file reads.
 */
export async function repositoryOverrides(options: {
  /** The folder git runs in, without links in its path. */
  cwd: string
  /** GIT_DIR, when the command names its repository that way. */
  gitDir?: string | undefined
  /** GIT_INDEX_FILE, when the command reads another index than the repository's. */
  indexFile?: string | undefined
  submodules: SubmoduleScan | readonly string[]
  /** Another checkout of the repository git goes on in. */
  checkout?: string | undefined
  /** Runs git with the fixed guards only. */
  git: RunGit
}): Promise<Array<[string, string]>> {
  const { cwd, git } = options
  const entries = await configEntries(cwd, git, options.gitDir)
  if (options.checkout !== undefined) {
    const checkout = await realpath(options.checkout).catch(() => undefined)
    // One that is gone holds nothing git could start in.
    if (checkout !== undefined) entries.push(...(await configEntries(checkout, git, undefined)))
  }
  const scan = options.submodules
  if (scan !== 'none')
    entries.push(
      ...(await submoduleEntries(
        cwd,
        git,
        typeof scan === 'string'
          ? await submodulesIn(cwd, git, {
              gitDir: options.gitDir,
              kept: options.gitDir === undefined && options.indexFile === undefined,
            })
          : scan,
        scan === 'all',
      )),
    )
  return overridesFor(entries, (name) =>
    locateCommand(name, nativeOnly(process.env), cwd).catch(() => undefined),
  )
}

/** The settings that undo what the untrusted `entries` name. */
export async function overridesFor(
  entries: readonly ConfigEntry[],
  locate: (name: string) => Promise<string | undefined>,
): Promise<Array<[string, string]>> {
  const own = entries.filter((entry) => !entry.trusted)
  if (own.length === 0) return []
  const trusted = (key: string) =>
    entries.findLast((entry) => entry.trusted && entry.key === key)?.value
  const overrides = new Map<string, string>()
  const putBack = (key: string, fallback: string) => overrides.set(key, trusted(key) ?? fallback)
  const filters = new Set<string>()
  let credentials = false
  let namesRemoteProgram = false

  for (const { key, value } of own) {
    const filter = /^filter\.(.+)\.(clean|smudge|process|required)$/s.exec(key)
    if (filter) {
      const kept =
        filter[2] === 'required' || value === trusted(key) || (await knownFilter(value, locate))
      if (!kept) filters.add(filter[1]!)
    } else if (
      /^lfs\.(?:.*\.)?standalonetransferagent$|^lfs\.(?:extension|customtransfer)\./i.test(key)
    )
      // git-lfs starts these itself, whoever configured the filter.
      filters.add('lfs')
    else if (key === 'core.sshcommand') putBack(key, 'ssh')
    else if (key === 'core.askpass' || key === 'core.alternaterefscommand') putBack(key, '')
    // The first proxy that matches wins, so a later setting cannot undo it.
    else if (key === 'core.gitproxy') overrides.set('protocol.git.allow', 'never')
    else if (/^credential\.(?:.*\.)?helper$/s.test(key)) credentials = true
    else if (key === 'log.showsignature' || key === 'submodule.recurse') putBack(key, 'false')
    else if (/^protocol\.(?:.*\.)?allow$/s.test(key)) {
      putBack(key, /^protocol\.(?:https?|ssh|git)\./.test(key) ? 'always' : 'user')
      putBack('protocol.ext.allow', 'never')
    } else if (/^remote\..*\.(?:uploadpack|receivepack)$/s.test(key)) {
      if (!/^git-(?:upload|receive)-pack$/.test(value) && trusted(key) === undefined)
        namesRemoteProgram = true
    } else if (/^remote\..*\.vcs$/s.test(key)) putBack(key, '')
    else if (key === 'gc.recentobjectshook') {
      overrides.set('gc.auto', '0')
      overrides.set('maintenance.auto', 'false')
    } else {
      const hook = /^hook\.(.+)\.[^.]+$/s.exec(key)
      if (hook) overrides.set(`hook.${hook[1]}.enabled`, 'false')
    }
  }

  for (const name of filters) {
    const key = (part: 'clean' | 'smudge' | 'process' | 'required') => `filter.${name}.${part}`
    const distrusted = name === 'lfs' && own.some((entry) => entry.key.startsWith('lfs.'))
    const set = (part: 'clean' | 'smudge' | 'process') => {
      const back = distrusted ? undefined : trusted(key(part))
      const named = own.some((entry) => entry.key === key(part))
      // An empty `process` also turns `clean` and `smudge` off, so only one that is set.
      if (named || distrusted) overrides.set(key(part), back ?? '')
      return back
    }
    const kept = [set('clean'), set('smudge'), set('process')].some(Boolean)
    // A required filter without a command would fail the whole git command.
    const works = kept && overrides.get(key('process')) !== ''
    overrides.set(key('required'), works ? (trusted(key('required')) ?? 'false') : 'false')
  }

  // Git keeps the first of these programs it reads, so no later setting can undo one. Not even
  // a read is safe: in a partial clone it fetches what is missing. Over http it is not used.
  if (namesRemoteProgram)
    for (const transport of ['file', 'ssh']) overrides.set(`protocol.${transport}.allow`, 'never')

  const list = [...overrides]
  // Helpers add up in order, and an empty one forgets those before it.
  if (credentials) {
    list.push(['credential.helper', ''])
    for (const entry of entries)
      if (entry.trusted && /^credential\.(?:.*\.)?helper$/s.test(entry.key))
        list.push([entry.key, entry.value])
  }
  return list
}

/** Whether a filter command is git-lfs's or git-crypt's own, and starts the one on PATH. */
async function knownFilter(
  command: string,
  locate: (name: string) => Promise<string | undefined>,
): Promise<boolean> {
  const match = FILTER_COMMAND.exec(command)
  const program = match?.[1]?.replaceAll('\\\\', '\\') ?? match?.[2]
  if (!program || !KNOWN_ARGUMENTS.test(match![3]!)) return false
  const name = /(?:^|[\\/])(git-lfs|git-crypt)(?:\.exe)?$/i.exec(program)?.[1]
  if (!name) return false
  if (!/[\\/]/.test(program)) return true
  const file = await locate(name)
  const plain = (value: string) => {
    const normal = path.normalize(value)
    return process.platform === 'win32' ? normal.replace(/\.exe$/i, '').toLowerCase() : normal
  }
  return file !== undefined && plain(file) === plain(program)
}

const CACHE_MS = 30_000
const CACHE_LIMIT = 64
const cache = new Map<string, { at: number; entries: ConfigEntry[] }>()

/** Bytes that are no UTF-8 were lost in reading, so a setting put back would miss its target. */
const UNREADABLE = /\uFFFD/

/** The option that names the repository, for a command that must not look for it itself. */
const inFolder = (gitDir: string | undefined) =>
  gitDir === undefined ? [] : [`--git-dir=${gitDir}`]

/** What git reads for the repository at `cwd`; empty when its files name no program. */
async function configEntries(
  cwd: string,
  git: RunGit,
  gitDir: string | undefined,
): Promise<ConfigEntry[]> {
  const texts = await configTexts(cwd, gitDir)
  if (!texts.some((text) => SUSPICIOUS.test(text))) return []
  // An included file can change without the config changing.
  const included = texts.some((text) => /\binclude(?:if)?\b/i.test(text))
  const key = [cwd, gitDir ?? '', ...texts].join('\0')
  const known = included ? undefined : cache.get(key)
  if (known && Date.now() - known.at < CACHE_MS) return [...known.entries]
  const listed = await git(
    [...inFolder(gitDir), 'config', '--includes', '--show-scope', '-z', '--get-regexp', PATTERN],
    cwd,
  ).then(
    ({ stdout }) => stdout.toString('utf8'),
    (error: { code?: unknown }) => {
      // 1: nothing matched. After any other failure nobody knows which programs git would
      // start: the repository made the list too long or too slow, git cannot read the config
      // either, or it is too old to say whose setting it is (before 2.26).
      if (error.code !== 1) throw error
      return ''
    },
  )
  const entries = parseScopedConfig(listed)
  if (entries.some((entry) => !entry.trusted && UNREADABLE.test(entry.key)))
    throw new Error('A setting of this repository has a name that is not UTF-8 text.')
  cache.delete(key)
  cache.set(key, { at: Date.now(), entries })
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
  return [...entries]
}

/** `scope NUL key LF value NUL …`; a setting without a value has no LF and means true. */
export function parseScopedConfig(listed: string): ConfigEntry[] {
  const fields = listed.split('\0')
  const entries: ConfigEntry[] = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const field = fields[at + 1]!
    const end = field.indexOf('\n')
    entries.push({
      key: end < 0 ? field : field.slice(0, end),
      value: end < 0 ? 'true' : field.slice(end + 1),
      trusted: !/^(?:local|worktree)$/.test(fields[at]!),
    })
  }
  return entries
}

/** Rejects with a `RepositoryElsewhere` when git started in `cwd` would use such a repository. */
export async function refuseRepositoryElsewhere(
  cwd: string,
  gitDir: string | undefined,
): Promise<void> {
  await configTexts(cwd, gitDir)
}

/**
 * The text of every config git could take for `cwd`: each `.git` on the way up, because git
 * goes on past one it cannot use. Included files are not read here.
 */
async function configTexts(cwd: string, gitDir: string | undefined): Promise<string[]> {
  const folders: string[] = []
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    folders.push(at)
    if (path.dirname(at) === at) break
  }
  const found = await Promise.all(
    folders.map((folder) => repositoryFolder(folder).then(repositoryTexts).catch(orElsewhere)),
  )
  const away = found.findIndex((texts) => texts instanceof RepositoryElsewhere)
  // Git looks no further up than the first repository that works.
  if (away >= 0 && !(await anyWorks(folders.slice(0, away)))) throw new RepositoryElsewhere()
  const texts = found.flatMap((one) => (one instanceof RepositoryElsewhere ? [] : one))
  if (gitDir) {
    const named = path.resolve(cwd, gitDir)
    texts.push(
      ...(await repositoryTexts({ path: named, opened: cwd, named: true, doubtful: false })),
    )
  }
  return texts
}

/** Takes a repository on another computer for an answer; any other failure stays one. */
function orElsewhere(error: unknown): RepositoryElsewhere {
  if (error instanceof RepositoryElsewhere) return error
  throw error
}

/** Whether git would use the repository of one of these folders, by what it asks of one itself. */
async function anyWorks(folders: readonly string[]): Promise<boolean> {
  for (const folder of folders) {
    const gitDir = await repositoryFolder(folder)
    if (gitDir === undefined) continue
    const { shared } = await sharedFolder(gitDir)
    const head = await readText(path.join(gitDir.path, 'HEAD'), gitDir.opened)
    if (
      typeof head === 'string' &&
      /^(?:ref:\s*refs\/|[0-9a-f]{40})/.test(head) &&
      ['objects', 'refs'].every((name) =>
        existsOnThisComputer(path.join(shared.path, name), gitDir.opened),
      )
    )
      return true
  }
  return false
}

/**
 * A repository's folder; `named` when a path written in a file or a variable led there, and
 * `doubtful` when git may take that path for another folder. `opened`: the folder it was found
 * from, on whose computer it may lie too.
 */
type GitFolder = { path: string; opened: string; named: boolean; doubtful: boolean }

/** Windows drops the dots and spaces that end a name for git, and Node opens it as written. */
const SHORTENED = /(?:^|[\\/])(?!\.{1,2}(?:[\\/]|$))[^\\/]*[. ](?:[\\/]|$)/

/** Where the `.git` in `folder` keeps the repository: itself, or the folder its file names. */
async function repositoryFolder(folder: string): Promise<GitFolder | undefined> {
  const dotGit = path.join(folder, '.git')
  const file = await readText(dotGit, folder, 4096)
  if (file === undefined) return undefined
  if (file === null) return { path: dotGit, opened: folder, named: false, doubtful: false }
  const named = /^gitdir: ([\s\S]+)/.exec(file)?.[1]
  if (!named) return undefined
  const { name, at } = writtenFolder(folder, named)
  if (await staysHere(at, folder)) return namedFolder(name, at, folder)
  const project = await projectOfCheckout(folder)
  if (project !== undefined && (await staysHere(at, project))) return namedFolder(name, at, project)
  throw new RepositoryElsewhere()
}

/**
 * For a folder in a checkout the app made for a chat, where the repository of its project is. The
 * user opened that project, which may lie on a network share.
 */
async function projectOfCheckout(folder: string): Promise<string | undefined> {
  const checkouts = await realpath(checkoutsFolder()).catch(() => undefined)
  if (checkouts === undefined) return undefined
  const inside = path.relative(checkouts, folder)
  const [checkout = ''] = inside.split(path.sep)
  if (checkout === '' || checkout === '..' || path.isAbsolute(inside)) return undefined
  const file = await readText(path.join(checkouts, checkout, '.git'), checkouts, 4096)
  const named = /^gitdir: ([\s\S]+)/.exec(file ?? '')?.[1]
  return named && writtenFolder(path.join(checkouts, checkout), named).at
}

/** Whether git can look there without asking another computer than that of `opened`. */
function staysHere(at: string, opened: string, looked?: LookedAt): Promise<boolean> {
  // What cannot be looked at here cannot lead anywhere either.
  return staysOnThisComputer(at, opened, looked).catch(() => true)
}

/**
 * The folder a `.git` file or a `commondir` names, read as git reads it: only line ends at
 * the end are dropped, a NUL ends the name, and links are followed before a `..` after them.
 */
function writtenFolder(from: string, text: string): { name: string; at: string } {
  const name = text.replace(/[\r\n]+$/, '').split('\0')[0]!
  return { name, at: path.isAbsolute(name) ? name : `${from}${path.sep}${name}` }
}

async function namedFolder(name: string, at: string, opened: string): Promise<GitFolder> {
  return {
    path: await realpath(at).catch(() => at),
    opened,
    named: true,
    doubtful: UNREADABLE.test(name) || (process.platform === 'win32' && SHORTENED.test(name)),
  }
}

/** Where a repository keeps what its checkouts share: in itself, or in the folder `commondir` names. */
async function sharedFolder(gitDir: GitFolder, looked?: LookedAt) {
  const common = await readText(path.join(gitDir.path, 'commondir'), gitDir.opened, 4096, looked)
  if (typeof common !== 'string') return { common, shared: gitDir }
  const { name, at } = writtenFolder(gitDir.path, common)
  if (!(await staysHere(at, gitDir.opened, looked))) throw new RepositoryElsewhere()
  return { common, shared: await namedFolder(name, at, gitDir.opened) }
}

async function repositoryTexts(gitDir: GitFolder | undefined): Promise<string[]> {
  if (gitDir === undefined) return []
  const looked: LookedAt = new Map()
  const { common, shared } = await sharedFolder(gitDir, looked)
  const [config, own] = await Promise.all([
    readText(path.join(shared.path, 'config'), gitDir.opened, undefined, looked),
    readText(path.join(gitDir.path, 'config.worktree'), gitDir.opened, undefined, looked),
  ])
  // Git may find a config behind a written path that leads nowhere here, or to another one.
  const named = gitDir.named || common !== undefined
  const missed =
    config === null ||
    own === null ||
    gitDir.doubtful ||
    shared.doubtful ||
    (named && config === undefined)
  return [config, own, missed ? ASK_GIT : undefined].filter((text) => typeof text === 'string')
}

/** A file's text; null for a folder, undefined when there is nothing to read. */
async function readText(
  file: string,
  opened: string,
  limit = 4 * 1024 * 1024,
  looked?: LookedAt,
): Promise<string | null | undefined> {
  if (!(await staysHere(file, opened, looked))) throw new RepositoryElsewhere()
  try {
    const handle = await open(file, 'r')
    try {
      const info = await handle.stat()
      if (info.isDirectory()) return null
      if (!info.isFile()) return undefined
      const buffer = Buffer.alloc(Math.min(info.size, limit))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const text = buffer.toString('utf8', 0, bytesRead)
      // The rest was not looked at, so git has to say what is in it.
      return info.size > limit ? `${text}\n${ASK_GIT}` : text
    } finally {
      await handle.close()
    }
  } catch (error) {
    // Windows opens no folder as a file, and says EISDIR or EPERM.
    const code = (error as NodeJS.ErrnoException).code
    return code === 'EISDIR' || code === 'EPERM' || code === 'EACCES' ? null : undefined
  }
}

/**
 * What the submodules' own configs set. `git status` runs once more inside a submodule and
 * obeys that config, while the settings given here reach it too. That git is told where the
 * repository is, and so is the one asked here: left to look for it, git refuses one that
 * belongs to another user and answers that it sets nothing.
 */
async function submoduleEntries(
  cwd: string,
  git: RunGit,
  folders: readonly string[],
  all: boolean,
): Promise<ConfigEntry[]> {
  const found = await Promise.all(
    folders.map(async (name) => {
      if (UNREADABLE.test(name))
        throw new Error('A submodule of this repository has a name that is not UTF-8 text.')
      const folder = path.resolve(cwd, name)
      if ((await repositoryFolder(folder)) === undefined) return []
      const gitDir = '.git'
      const entries = await configEntries(folder, git, gitDir)
      // Without a .gitmodules of its own, a nested submodule is skipped like a clean one.
      const modules = readText(path.join(folder, '.gitmodules'), folder, 1).catch(orElsewhere)
      if (all || (await modules) !== undefined)
        entries.push(
          ...(await submoduleEntries(
            folder,
            git,
            await submodulesIn(folder, git, { gitDir, kept: true }),
            all,
          )),
        )
      return entries
    }),
  )
  return found.flat()
}

const submoduleCache = new Map<string, string[]>()

/**
 * Submodule folders in the index. They are below the top folder of the working tree, which
 * `core.worktree` can put anywhere. A panel asks for the status every few seconds, and listing
 * a large index each time would cost more than the status itself, so the answer is `kept`
 * until the index file or the config changes. Never for a command with an index of its own,
 * which says nothing about that file.
 */
async function submodulesIn(
  cwd: string,
  git: RunGit,
  options: { gitDir: string | undefined; kept: boolean },
): Promise<string[]> {
  const index = options.kept ? await indexState(cwd) : undefined
  const key = index && [cwd, index, ...(await configTexts(cwd, options.gitDir))].join('\0')
  const known = key ? submoduleCache.get(key) : undefined
  if (known) return known
  const at = inFolder(options.gitDir)
  const { stdout } = await git([...at, 'ls-files', '--full-name', '--stage', '-z', '--', ':/'], cwd)
  const names = stdout
    .toString('utf8')
    .split('\0')
    .filter((entry) => entry.startsWith('160000 '))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
  let folders: string[] = []
  if (names.length > 0) {
    const top = await git([...at, 'rev-parse', '--show-toplevel'], cwd)
    const folder = top.stdout.toString('utf8').replace(/\n$/, '')
    folders = names.map((name) => path.resolve(folder, name))
  }
  if (key) {
    submoduleCache.set(key, folders)
    if (submoduleCache.size > CACHE_LIMIT)
      submoduleCache.delete(submoduleCache.keys().next().value!)
  }
  return folders
}

/**
 * What tells one state of the index from the next: that of every repository `cwd` could be
 * in, because git goes on past a `.git` it cannot use. Undefined when none has an index, or
 * when git may read another one.
 */
async function indexState(cwd: string): Promise<string | undefined> {
  const states: string[] = []
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    // One further up may lead to another computer: git found its repository before it.
    const gitDir = await repositoryFolder(at).catch(orElsewhere)
    if (gitDir instanceof RepositoryElsewhere) return states.join('\0') || undefined
    if (gitDir?.doubtful) return undefined
    if (gitDir !== undefined) {
      const index = path.join(gitDir.path, 'index')
      const info = await stat(index, { bigint: true }).catch(() => undefined)
      if (info) states.push([index, info.ino, info.mtimeNs, info.size].join('\0'))
    }
    if (path.dirname(at) === at) return states.join('\0') || undefined
  }
}
