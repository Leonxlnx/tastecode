import { execFile, spawn, type ChildProcess } from 'node:child_process'
import {
  access,
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join, parse } from 'node:path'
import { promisify } from 'node:util'
import type {
  Change,
  ChangesExtras,
  ChangeStatus,
  FileEntry,
  PatchExtras,
  SimAction,
  SimDevice,
  SimSettings,
} from '@yolren/contracts'
import { GitError, gitFile, runGit } from '@harness/proc/git'
import { systemProgram } from '@harness/proc/locate'
import { type LookedAt, staysOnThisComputer } from '@harness/proc/network-links'
import { decodeText, encodeText, type OldEncoding } from './text-encoding'

const execFileAsync = promisify(execFile)
/** Runs a program that comes with the system, by its full path. */
const run = (program: string, args: string[], options: { timeout: number; maxBuffer?: number }) =>
  execFileAsync(systemProgram(program), args, { ...options, windowsHide: true })

const GIT_TIMEOUT_MS = 6000
/** For what the window waits on: a large repository, or a busy computer, may take its time. */
const SLOW_GIT_TIMEOUT_MS = 60_000
const LIST_TIMEOUT_MS = 6000
/** tasklist alone takes seconds, and many on a busy computer. */
const TASKLIST_TIMEOUT_MS = 30_000
const HIDDEN = new Set(['.git', '.DS_Store', 'Thumbs.db', 'desktop.ini'])
const TEXT_CAP = 400_000
const IMAGE_CAP = 8_000_000
const PATCH_CAP = 600_000
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

const IMAGES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

/** What a program printed; not `whole` when it was ended before it was done. */
type Printed = { out: string; whole: boolean }

async function printed(
  program: string,
  args: string[],
  timeout = LIST_TIMEOUT_MS,
): Promise<Printed> {
  try {
    const { stdout } = await run(program, args, { timeout, maxBuffer: 32 * 1024 * 1024 })
    return { out: stdout, whole: true }
  } catch (error) {
    const { stdout, killed } = error as { stdout?: string; killed?: boolean }
    return { out: stdout ?? '', whole: !killed }
  }
}

const output = async (program: string, args: string[]) => (await printed(program, args)).out

/** git's output in a folder, even when it exits with an error; empty without git. */
async function gitOutput(args: string[], cwd: string, input?: string): Promise<string> {
  try {
    return (
      await runGit(args, {
        cwd,
        timeoutMs: GIT_TIMEOUT_MS,
        ...(input === undefined ? {} : { input }),
      })
    ).stdout
  } catch (error) {
    return (error as { stdout?: string }).stdout ?? ''
  }
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

async function ignoredIn(path: string, entries: { name: string; dir: boolean; link: boolean }[]) {
  if (!entries.length) return new Set<string>()
  // A link is one for git, wherever it leads: with a slash behind it git ends there and says
  // nothing of the names after it.
  const asked = entries.map((one) => (one.dir && !one.link ? `${one.name}/` : one.name))
  // Told and answered as they are: as words of the command a large folder's names don't fit on
  // Windows, and git answers a name with an umlaut in quotes and numbers.
  const out = await gitOutput(['check-ignore', '-z', '--stdin'], path, asked.join('\0'))
  return new Set(
    out
      .split('\0')
      .filter(Boolean)
      .map((name) => name.replace(/\/$/, '')),
  )
}

/**
 * Passes a path of the opened folder `root` that is on this computer. A repository can bring a
 * link that leads to another one, and only looking it up there would sign in with the user's
 * account. The opened folder itself may lie anywhere. `looked`: see `staysOnThisComputer`.
 */
async function onlyHere(path: string, root?: string, looked?: LookedAt): Promise<void> {
  if (!(await staysOnThisComputer(path, root, looked)))
    throw new Error('Network file paths are not allowed')
}

/** Whether a link leads to a folder; one that leads to another computer is shown as a file. */
async function leadsToFolder(link: string, root: string, looked: LookedAt): Promise<boolean> {
  try {
    await onlyHere(link, root, looked)
    return (await stat(link)).isDirectory()
  } catch {
    return false
  }
}

/** `root`: the opened folder that `path` is, or lies in. */
export async function listFolder(
  path: string,
  root = path,
): Promise<{ entries: FileEntry[]; error?: string }> {
  try {
    const looked: LookedAt = new Map()
    await onlyHere(path, root, looked)
    const found = await readdir(path, { withFileTypes: true })
    const shown = await Promise.all(
      found
        .filter((one) => !HIDDEN.has(one.name))
        .map(async (one) => {
          const link = one.isSymbolicLink()
          const dir = link
            ? await leadsToFolder(join(path, one.name), root, looked)
            : one.isDirectory()
          return { name: one.name, dir, link }
        }),
    )
    const ignored = await ignoredIn(path, shown)
    const entries = shown
      .map(({ name, dir }) => ({ name, dir, ignored: ignored.has(name) }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || byName.compare(a.name, b.name))
    return { entries }
  } catch (error) {
    return { entries: [], error: (error as Error).message }
  }
}

const FILES_CAP = 20_000
const SKIPPED = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  'Pods',
  'DerivedData',
  '__pycache__',
  'venv',
])

export async function listAllFiles(
  path: string,
): Promise<{ files: string[]; truncated?: boolean }> {
  const repo = (await gitOutput(['rev-parse', '--is-inside-work-tree'], path)).trim()
  if (repo === 'true') {
    // In one call git names the new files first, and a large folder nobody ignores would push the
    // project's own files out of the list.
    const lists = await Promise.all([
      gitOutput(['ls-files', '--cached', '-z'], path),
      gitOutput(['ls-files', '--others', '--exclude-standard', '-z'], path),
    ])
    const files = [...new Set(lists.flatMap((out) => out.split('\0')).filter(Boolean))]
    return files.length > FILES_CAP
      ? { files: files.slice(0, FILES_CAP), truncated: true }
      : { files }
  }
  const files: string[] = []
  const queue = ['']
  while (queue.length && files.length < FILES_CAP) {
    const folder = queue.shift()!
    let found
    try {
      found = await readdir(join(path, folder), { withFileTypes: true })
    } catch {
      continue
    }
    for (const one of found) {
      if (HIDDEN.has(one.name)) continue
      const at = folder ? `${folder}/${one.name}` : one.name
      if (one.isDirectory()) {
        if (!SKIPPED.has(one.name) && !one.name.startsWith('.')) queue.push(at)
      } else if (one.isFile()) files.push(at)
    }
  }
  return queue.length || files.length >= FILES_CAP
    ? { files: files.slice(0, FILES_CAP), truncated: true }
    : { files }
}

const BINARY_LOOK = 8000
const looksBinary = (buffer: Buffer) => buffer.subarray(0, BINARY_LOOK).includes(0)

/** A read may give fewer bytes than asked for with more to come (a network disk): a file that
    looked whole that way would be saved without its end. */
async function firstBytes(path: string, most: number): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const room = Buffer.alloc(most)
    let filled = 0
    while (filled < most) {
      const { bytesRead } = await handle.read(room, filled, most - filled, filled)
      if (bytesRead === 0) break
      filled += bytesRead
    }
    return room.subarray(0, filled)
  } finally {
    await handle.close()
  }
}

/** Why a file could not be read: it may well be there, open in another program for instance. */
function unread(error: unknown) {
  const code = (error as { code?: string }).code ?? ''
  const why = ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(code)
    ? undefined
    : ['EBUSY', 'ETXTBSY'].includes(code)
      ? ('locked' as const)
      : ['EACCES', 'EPERM'].includes(code)
        ? ('denied' as const)
        : ('failed' as const)
  return { kind: 'missing' as const, size: 0, ...(why ? { why } : {}) }
}

/** `since`: the time of the file the window has; it isn't read again while it still has that.
    `root`: the opened folder it lies in. */
export const readForView = (path: string, since?: number, root?: string) =>
  readView(path, since, root).catch(unread)

async function readView(path: string, since: number | undefined, root: string | undefined) {
  await onlyHere(path, root)
  const { size, mtimeMs: mtime } = await stat(path)
  if (mtime === since) return { kind: 'text' as const, size, mtime, unchanged: true as const }
  const mime = IMAGES[extname(path).toLowerCase()]
  if (mime && size <= IMAGE_CAP) {
    return { kind: 'image' as const, size, data: new Uint8Array(await readFile(path)), mime }
  }
  const buffer = await firstBytes(path, Math.min(size, TEXT_CAP))
  if (looksBinary(buffer)) return { kind: 'binary' as const, size }
  const truncated = size > TEXT_CAP
  return { kind: 'text' as const, size, ...decodeText(buffer, truncated), truncated, mtime }
}

type Done = { ok: boolean; error?: string; mtime?: number }

const failed = (error: unknown): Done => ({
  ok: false,
  error:
    (error as { code?: string }).code === 'EEXIST'
      ? 'exists'
      : String((error as Error).message ?? error),
})

const taken = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  )

const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i
// eslint-disable-next-line no-control-regex
const REFUSED = /[<>:"|?*\u0000-\u001f]|[. ]$/

/**
 * A path Windows can't keep as it is typed. It says so only for some of them: with a colon it
 * makes an empty file of what stands before it and writes the text into a stream of that file,
 * which nothing shows; a dot or a space at the end it drops.
 */
const windowsRefuses = (path: string) =>
  process.platform === 'win32' &&
  path
    .slice(parse(path).root.length)
    .split(/[\\/]/)
    .some((name) => name !== '.' && name !== '..' && (REFUSED.test(name) || DEVICE.test(name)))

/** One file under two names, as a disk that ignores case has it. */
async function sameFile(one: string, other: string): Promise<boolean> {
  const [a, b] = await Promise.all([lstat(one, { bigint: true }), lstat(other, { bigint: true })])
  return a.dev === b.dev && a.ino === b.ino
}

/** `encoding`: the one the file was read in, unless UTF-8; `'letters'` when it can't hold the text.
    `root`, here and below: the opened folder the file lies in. */
export async function writeText(
  path: string,
  text: string,
  mtime?: number,
  encoding?: OldEncoding,
  root?: string,
): Promise<Done> {
  try {
    const bytes = encodeText(text, encoding)
    if (!bytes) return { ok: false, error: 'letters' }
    await onlyHere(path, root)
    if (mtime !== undefined) {
      const now = await stat(path).then(
        (info) => info.mtimeMs,
        () => null,
      )
      if (now !== null && Math.abs(now - mtime) > 1) return { ok: false, error: 'changed' }
    }
    await writeFile(path, bytes)
    return { ok: true, mtime: (await stat(path)).mtimeMs }
  } catch (error) {
    return failed(error)
  }
}

export async function createEntry(path: string, dir: boolean, root?: string): Promise<Done> {
  try {
    if (windowsRefuses(path)) return { ok: false, error: 'name' }
    await onlyHere(path, root)
    if (await taken(path)) return { ok: false, error: 'exists' }
    await mkdir(dir ? path : dirname(path), { recursive: true })
    if (!dir) await writeFile(path, '', { flag: 'wx' })
    return { ok: true }
  } catch (error) {
    return failed(error)
  }
}

export async function renameEntry(from: string, to: string, root?: string): Promise<Done> {
  try {
    if (windowsRefuses(to)) return { ok: false, error: 'name' }
    // A link itself can be renamed or moved, wherever it leads.
    for (const folder of new Set([dirname(from), dirname(to)])) await onlyHere(folder, root)
    // Another case of its own name is the same file on most disks, and another one on some.
    const recased = from.toLowerCase() === to.toLowerCase()
    if ((await taken(to)) && !(recased && (await sameFile(from, to))))
      return { ok: false, error: 'exists' }
    await mkdir(dirname(to), { recursive: true })
    await rename(from, to)
    return { ok: true }
  } catch (error) {
    return failed(error)
  }
}

export async function copyEntry(from: string, to: string, root?: string): Promise<Done> {
  try {
    if (windowsRefuses(to)) return { ok: false, error: 'name' }
    const looked: LookedAt = new Map()
    for (const path of [from, dirname(to)]) await onlyHere(path, root, looked)
    if (await taken(to)) return { ok: false, error: 'exists' }
    // Copying a link looks up what it leads to, so every link in the folder is asked about too.
    const filter = async (path: string) => {
      await onlyHere(path, root, looked)
      return true
    }
    await cp(from, to, { recursive: true, errorOnExist: true, force: false, filter })
    return { ok: true }
  } catch (error) {
    return failed(error)
  }
}

/** Lines are counted in new files up to this size, and in this many of them at one look: more of
    them (a dataset, a node_modules nobody ignores) are listed without a number. */
const COUNT_CAP = 1_000_000
const COUNT_FILES = 2000
/** The counts of files as they were last looked at: a file that is as it was is not read again. */
const counted = new Map<string, { size: number; mtime: number; lines: number | null }>()

/**
 * A new file's lines; null for a binary one, 0 for one that isn't counted. `folders`: the ones of
 * the opened folder `root` already known to be on this computer. In a long list each file is so
 * looked up once, as only a link needs more.
 */
async function linesIn(path: string, root: string, folders: Set<string>): Promise<number | null> {
  try {
    const folder = dirname(path)
    if (!folders.has(folder)) {
      await onlyHere(folder, root)
      folders.add(folder)
    }
    let info = await lstat(path)
    if (info.isSymbolicLink()) {
      await onlyHere(path, root)
      info = await stat(path)
    }
    const { size, mtimeMs: mtime } = info
    const known = counted.get(path)
    // Taken out and put back as the newest, so the ones no longer looked at go first.
    counted.delete(path)
    const lines =
      known?.size === size && known.mtime === mtime ? known.lines : await countLines(path, size)
    counted.set(path, { size, mtime, lines })
    if (counted.size > 2 * COUNT_FILES) counted.delete(counted.keys().next().value!)
    return lines
  } catch {
    return 0
  }
}

async function countLines(path: string, size: number): Promise<number | null> {
  const counts = size <= COUNT_CAP
  const buffer = await firstBytes(path, counts ? size : BINARY_LOOK)
  if (looksBinary(buffer)) return null
  if (!counts || !buffer.length) return 0
  let lines = 0
  for (let at = buffer.indexOf(10); at >= 0; at = buffer.indexOf(10, at + 1)) lines++
  return buffer[buffer.length - 1] === 10 ? lines : lines + 1
}

/** What the files are compared with: the last commit, or nothing where there is none yet. */
async function baseOf(root: string) {
  try {
    await runGit(['rev-parse', '--verify', '-q', 'HEAD'], {
      cwd: root,
      timeoutMs: SLOW_GIT_TIMEOUT_MS,
    })
    return 'HEAD'
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return EMPTY_TREE
    throw error
  }
}

/** The top folder of the repository `path` is in; undefined in none. Throws if git can't say. */
async function repositoryOf(path: string): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(['rev-parse', '--show-toplevel'], {
      cwd: path,
      env: { LC_ALL: 'C' },
      timeoutMs: SLOW_GIT_TIMEOUT_MS,
    })
    return stdout.trim() || undefined
  } catch (error) {
    if (
      error instanceof GitError &&
      error.code === 128 &&
      /not a git repository/i.test(error.stderr)
    )
      return undefined
    throw error
  }
}

/** What git itself said about a failure, in one line; nothing for one that ran out of time. */
function gitSaid(error: unknown): string | undefined {
  if (!(error instanceof GitError) || error.timedOut) return undefined
  return (
    error.stderr
      .trim()
      .split(/\r?\n/, 1)[0]
      ?.replace(/^(?:fatal|error): /, '') || undefined
  )
}

/** Git can't start in a folder that isn't there, and then says nothing: that is no slow answer. */
async function folderGone(path: string, error: unknown): Promise<string | undefined> {
  if (error instanceof GitError && error.timedOut) return undefined
  const there = await stat(path).then(
    (at) => at.isDirectory(),
    (why: NodeJS.ErrnoException) => why.code !== 'ENOENT' && why.code !== 'ENOTDIR',
  )
  return there ? undefined : 'The folder was moved or deleted.'
}

/** A folder's local branches, by the names `git switch` takes, and the one it is on. */
export async function readBranches(
  path: string,
): Promise<{ branch: string | null; branches: string[] }> {
  const read = async (...args: string[]) =>
    (await runGit(args, { cwd: path, timeoutMs: SLOW_GIT_TIMEOUT_MS })).stdout.trim()
  // The short form writes `heads/<name>` for a branch a tag shares its name with, and
  // `git branch` lists "(no branch)" while a commit is checked out instead of a branch.
  const short = (ref: string) => ref.replace(/^refs\/heads\//, '')
  try {
    const listed = await read('for-each-ref', '--format=%(refname)', 'refs/heads')
    const branches = listed.split(/\r?\n/).filter(Boolean).map(short)
    const branch = short(await read('symbolic-ref', '-q', 'HEAD').catch(() => ''))
    if (branch && !branches.includes(branch)) branches.unshift(branch)
    return { branch: branch || null, branches }
  } catch {
    return { branch: null, branches: [] }
  }
}

type Listed = { repo: boolean; root: string; branch: string | null; files: Change[] }

/**
 * What isn't committed in a folder. In a project opened inside a larger repository that is
 * the folder's own files, as a commit from here takes those alone; their names still start
 * at the repository's top folder (`root`).
 */
export async function readChanges(path: string): Promise<Listed & ChangesExtras> {
  const none: Listed = { repo: false, root: path, branch: null, files: [] }
  try {
    const root = await repositoryOf(path)
    return root === undefined ? none : await listChanges(path, root)
  } catch (error) {
    if ((await gitFile()) === undefined) return { ...none, git: 'missing' }
    const said = gitSaid(error) ?? (await folderGone(path, error))
    return { ...none, git: 'failed', ...(said ? { error: said } : {}) }
  }
}

async function listChanges(path: string, root: string): Promise<Listed> {
  // Submodules as in a terminal: one the repository says to ignore would stay in the list for
  // good, because a commit takes nothing of it.
  const read = async (...args: string[]) =>
    (await runGit(args, { cwd: path, timeoutMs: SLOW_GIT_TIMEOUT_MS, submodules: 'configured' }))
      .stdout
  const [base, branch, status] = await Promise.all([
    baseOf(root),
    gitOutput(['symbolic-ref', '--short', '-q', 'HEAD'], root),
    read('status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'),
  ])
  // The same names as status prints, also for someone whose own diffs are relative.
  const numstat = await read(
    '-c',
    'diff.relative=false',
    'diff',
    '--numstat',
    '-z',
    base,
    '--',
    '.',
  )
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>()
  const stats = numstat.split('\0')
  for (let i = 0; i < stats.length; i++) {
    const head = stats[i]
    if (!head) continue
    const [added = '0', removed = '0', name = ''] = head.split('\t')
    const file = name || ((i += 2), stats[i] ?? '')
    counts.set(file, {
      added: Number(added) || 0,
      removed: Number(removed) || 0,
      binary: added === '-',
    })
  }
  const files: Change[] = []
  let looked = 0
  const folders = new Set<string>()
  const items = status.split('\0')
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!item || item.length < 4) continue
    const x = item[0]
    const y = item[1]
    const file = item.slice(3)
    if (x === '!') continue
    let from: string | undefined
    if (x === 'R' || x === 'C') from = items[++i]
    const kind: ChangeStatus =
      x === '?'
        ? 'untracked'
        : x === 'D' || y === 'D'
          ? 'deleted'
          : x === 'R'
            ? 'renamed'
            : x === 'A' || x === 'C'
              ? 'added'
              : 'modified'
    const change: Change = { file, status: kind, added: 0, removed: 0, ...(from ? { from } : {}) }
    const count = counts.get(file)
    if (count) {
      change.added = count.added
      change.removed = count.removed
      if (count.binary) change.binary = true
    } else if (kind === 'untracked' && looked++ < COUNT_FILES) {
      const lines = await linesIn(join(root, file), root, folders)
      if (lines === null) change.binary = true
      else change.added = lines
    }
    files.push(change)
  }
  files.sort((a, b) => byName.compare(a.file, b.file))
  return { repo: true, root, branch: branch.trim() || null, files }
}

/**
 * Starts a repository on branch main in a folder that is in none, for Changes' "Start a
 * repository here". A git older than 2.28 has no `-b`: it starts on its own default branch.
 */
export async function startRepository(path: string): Promise<Done> {
  try {
    if (!(await stat(path)).isDirectory()) return { ok: false, error: 'That isn’t a folder.' }
  } catch {
    return { ok: false, error: 'That folder isn’t there any more.' }
  }
  if (!(await gitFile())) return { ok: false, error: 'Git isn’t installed.' }
  try {
    if ((await repositoryOf(path)) !== undefined)
      return { ok: false, error: 'This folder is already in a repository.' }
  } catch (error) {
    return { ok: false, error: gitSaid(error) ?? 'Git didn’t answer. Try again.' }
  }
  try {
    await runGit(['init', '-b', 'main'], { cwd: path, timeoutMs: GIT_TIMEOUT_MS })
    return { ok: true }
  } catch {
    try {
      await runGit(['init'], { cwd: path, timeoutMs: GIT_TIMEOUT_MS })
      return { ok: true }
    } catch (error) {
      const said = (error as { stderr?: string }).stderr?.trim()
      return { ok: false, error: said || 'git couldn’t start a repository here.' }
    }
  }
}

function capped(patch: string) {
  if (patch.length <= PATCH_CAP) return { patch }
  return { patch: patch.slice(0, patch.lastIndexOf('\n', PATCH_CAP)), truncated: true }
}

type FilePatch = { patch: string | null; truncated?: boolean } & PatchExtras

export async function readPatch(root: string, change: Change): Promise<FilePatch> {
  if (change.status === 'untracked') {
    try {
      const path = join(root, change.file)
      await onlyHere(path, root)
      const { size } = await stat(path)
      const buffer = await firstBytes(path, Math.min(size, PATCH_CAP))
      if (looksBinary(buffer)) return { patch: null }
      if (!buffer.length) return { patch: '', nothing: 'empty' as const }
      const truncated = size > PATCH_CAP
      const text = decodeText(buffer, truncated).text
      const lines = text.replace(/\n$/, '').split('\n')
      // Cut inside a line: only whole ones show.
      if (truncated && lines.length > 1 && !text.endsWith('\n')) lines.pop()
      const patch = `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}`
      return truncated ? { ...capped(patch), truncated } : capped(patch)
    } catch {
      return { patch: '', nothing: 'unread' as const }
    }
  }
  const base = await baseOf(root).catch(() => undefined)
  if (base === undefined) return { patch: '', nothing: 'unread' as const }
  const paths = change.from ? [change.from, change.file] : [change.file]
  let out: string
  try {
    // Its lines are read here and its hunks are found again by their headers (features/review):
    // never coloured, joined or widened by the person's own git settings.
    const args = [
      'diff',
      '--no-color',
      '--unified=3',
      '--inter-hunk-context=0',
      '-M',
      base,
      '--',
      ...paths,
    ]
    out = (await runGit(args, { cwd: root, timeoutMs: SLOW_GIT_TIMEOUT_MS })).stdout
  } catch {
    return { patch: '', nothing: 'unread' as const }
  }
  const start = out.indexOf('\n@@')
  if (/^Binary files /m.test(start < 0 ? out : out.slice(0, start))) return { patch: null }
  if (start < 0) return { patch: '', nothing: withoutLines(out) }
  return capped(out.slice(start + 1))
}

/** What a patch with no lines in it is about. */
function withoutLines(header: string): NonNullable<PatchExtras['nothing']> {
  if (/^rename from /m.test(header)) return 'renamed'
  if (/^(?:new|deleted) file mode /m.test(header)) return 'empty'
  return /^new mode /m.test(header) ? 'mode' : 'same'
}

const DEV_SERVER =
  /^(node|bun|deno|python[\d.]*|ruby|php|java|go|dotnet|rails|uvicorn|gunicorn|hugo|caddy|nginx|httpd|vite|next-server.*|com\.docker.*|docker.*|wslrelay)$/i
const LOCAL = new Set(['*', '127.0.0.1', 'localhost', '[::1]', '[::]', '0.0.0.0'])

export type Listening = { address: string; command: string }

async function listeningLsof(): Promise<Listening[]> {
  const out = await output('lsof', ['+c', '0', '-nP', '-iTCP', '-sTCP:LISTEN', '-Fcn'])
  const found: Listening[] = []
  let command = ''
  for (const line of out.split('\n')) {
    if (line[0] === 'c') command = line.slice(1)
    else if (line[0] === 'n') found.push({ address: line.slice(1), command })
  }
  return found
}

/** How long process names from one tasklist are trusted for PIDs that still listen. */
const PROCESS_NAMES_MAX_AGE_MS = 60_000

/**
 * Listening TCP sockets with their process names, from netstat. tasklist takes seconds on a
 * machine with many processes (2.5 s for ~1,000 here, against ~50 ms for netstat) and the
 * Browser's start page asks every few seconds, so its names are kept and tasklist runs again
 * only for a listening PID it has not named yet, or once they are a minute old. On a busy
 * computer either can be ended before it is done: what is missing then has not gone.
 */
export function createListeningNetstat(
  read: (file: string, args: string[], timeout?: number) => Promise<Printed> = printed,
  now: () => number = Date.now,
): () => Promise<Listening[]> {
  let names = new Map<string, string>()
  let namedAt = -Infinity
  /** PIDs the last tasklist could not name (gone meanwhile): not a reason to run it again. */
  let unnamed = new Set<string>()
  /** The tasklist that runs; the page asks again before a slow one is done. */
  let naming: Promise<void> | undefined
  let last: Listening[] | undefined

  const nameAll = async (pids: string[]) => {
    const tasks = await read('tasklist', ['/fo', 'csv', '/nh'], TASKLIST_TIMEOUT_MS)
    const next = new Map<string, string>()
    for (const line of tasks.out.split(/\r?\n/)) {
      const [image, pid] = line.split('","').map((cell) => cell.replaceAll('"', ''))
      if (image && pid) next.set(pid, image.replace(/\.exe$/i, ''))
    }
    if (!tasks.whole) {
      // The names known before stay, and the next ask looks again.
      names = new Map([...names, ...next])
      return
    }
    names = next
    namedAt = now()
    unnamed = new Set(pids.filter((pid) => !names.has(pid)))
  }

  return async () => {
    const [v4, v6] = await Promise.all([
      read('netstat', ['-a', '-n', '-o', '-p', 'TCP']),
      read('netstat', ['-a', '-n', '-o', '-p', 'TCPv6']),
    ])
    if (last && !(v4.whole && v6.whole)) return last
    const sockets: { address: string; pid: string }[] = []
    for (const line of `${v4.out}\n${v6.out}`.split(/\r?\n/)) {
      const [proto, address, foreign, , pid] = line.trim().split(/\s+/)
      if (!proto?.startsWith('TCP') || !address || !pid) continue
      if (foreign !== '0.0.0.0:0' && foreign !== '[::]:0') continue
      sockets.push({ address, pid })
    }
    const stale =
      now() - namedAt > PROCESS_NAMES_MAX_AGE_MS ||
      sockets.some(({ pid }) => !names.has(pid) && !unnamed.has(pid))
    if (stale) {
      naming ??= nameAll(sockets.map(({ pid }) => pid)).finally(() => (naming = undefined))
      await naming
    }
    last = sockets.map(({ address, pid }) => ({ address, command: names.get(pid) ?? '' }))
    return last
  }
}

const listeningNetstat = createListeningNetstat()

export async function listPorts() {
  const listening = process.platform === 'win32' ? await listeningNetstat() : await listeningLsof()
  const ports = new Map<number, string>()
  for (const { address, command } of listening) {
    const at = address.lastIndexOf(':')
    const port = Number(address.slice(at + 1))
    const host = address.slice(0, at)
    if (LOCAL.has(host) && port >= 1024 && DEV_SERVER.test(command) && !ports.has(port)) {
      ports.set(port, command)
    }
  }
  return [...ports].sort((a, b) => a[0] - b[0]).map(([port, name]) => ({ port, command: name }))
}

const runtimeName = (key: string) =>
  key
    .replace(/.*SimRuntime\./, '')
    .replace(/-(\d+)-(\d+)$/, ' $1.$2')
    .replace(/-/g, ' ')

const OFFERED = /\bDuo\b|\bFold\b/i
let xcode: string | undefined

export async function listSimulators(): Promise<{
  available: boolean
  devices: SimDevice[]
  addable?: { id: string; name: string }[]
  xcode?: string
}> {
  if (process.platform !== 'darwin') return { available: false, devices: [] }
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    const listed = JSON.parse(stdout) as {
      devices: Record<string, { udid: string; name: string; state: string }[]>
    }
    const devices = Object.entries(listed.devices)
      .filter(([runtime]) => runtime.includes('.iOS-'))
      .sort(([a], [b]) => byName.compare(b, a))
      .flatMap(([runtime, list]) =>
        list.map(({ udid, name, state }) => ({ udid, name, state, runtime: runtimeName(runtime) })),
      )
    const types = await run('xcrun', ['simctl', 'list', 'devicetypes', '--json'], {
      timeout: 10_000,
    }).then(
      ({ stdout }) =>
        (JSON.parse(stdout) as { devicetypes: { identifier: string; name: string }[] }).devicetypes,
      () => [],
    )
    const made = new Set(devices.map((one) => one.name))
    const addable = types
      .filter((one) => OFFERED.test(one.name) && !made.has(one.name))
      .map((one) => ({ id: one.identifier, name: one.name }))
    xcode ??= await run('xcodebuild', ['-version'], { timeout: 10_000 }).then(
      ({ stdout }) => stdout.split('\n')[0]?.trim() || undefined,
      () => undefined,
    )
    return {
      available: true,
      devices,
      ...(addable.length ? { addable } : {}),
      ...(xcode ? { xcode } : {}),
    }
  } catch {
    return { available: false, devices: [] }
  }
}

export async function createSimulator(deviceType: string, name: string) {
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'runtimes', '--json'], {
      timeout: 10_000,
    })
    const runtimes = (
      JSON.parse(stdout) as {
        runtimes: {
          identifier: string
          version: string
          isAvailable: boolean
          supportedDeviceTypes?: { identifier: string }[]
        }[]
      }
    ).runtimes
      .filter(
        (one) =>
          one.isAvailable &&
          one.identifier.includes('.iOS-') &&
          (one.supportedDeviceTypes?.some((type) => type.identifier === deviceType) ?? true),
      )
      .sort((a, b) => byName.compare(b.version, a.version))
    const runtime = runtimes[0]
    if (!runtime) return { ok: false, error: 'No iOS runtime in Xcode runs it.' }
    const made = await run('xcrun', ['simctl', 'create', name, deviceType, runtime.identifier], {
      timeout: 60_000,
    })
    return { ok: true, udid: made.stdout.trim() }
  } catch (error) {
    const message = (error as { stderr?: string }).stderr ?? (error as Error).message
    return { ok: false, error: message.trim().split('\n').pop() ?? 'Failed' }
  }
}

export async function powerSimulator(udid: string, on: boolean) {
  try {
    await run('xcrun', ['simctl', on ? 'boot' : 'shutdown', udid], { timeout: 120_000 })
    return { ok: true }
  } catch (error) {
    const message = (error as { stderr?: string }).stderr ?? (error as Error).message
    if (/current state: (Booted|Shutdown)/i.test(message)) return { ok: true }
    return { ok: false, error: message.trim().split('\n').pop() ?? 'Failed' }
  }
}

export function openSimulator(udid: string) {
  execFile(
    systemProgram('open'),
    ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', udid],
    () => {},
  )
}

const FRAME_MS = 200
const TOUCHED_FRAME_MS = 40
const TOUCHED_FOR_MS = 1500
const touched = new Map<string, number>()

export function simulatorTouched(udid: string) {
  touched.set(udid, Date.now())
}

export function watchSimulator(udid: string, send: (data: Uint8Array) => void): () => void {
  let stopped = false
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
  const file = join(tmpdir(), `yolren-sim-${udid}-${process.pid}.jpg`)
  void (async () => {
    while (!stopped) {
      const started = Date.now()
      try {
        await run('xcrun', ['simctl', 'io', udid, 'screenshot', '--type=jpeg', file], {
          timeout: 10_000,
        })
        const data = await readFile(file)
        if (!stopped && data.length) send(new Uint8Array(data))
      } catch {
        await sleep(800)
      }
      while (!stopped) {
        const busy = Date.now() - (touched.get(udid) ?? 0) < TOUCHED_FOR_MS
        const left = (busy ? TOUCHED_FRAME_MS : FRAME_MS) - (Date.now() - started)
        if (left <= 0) break
        await sleep(Math.min(left, 30))
      }
    }
  })()
  return () => {
    stopped = true
    touched.delete(udid)
    void rm(file, { force: true })
  }
}

const captureDir = () => process.env['YOLREN_CAPTURE_DIR'] ?? join(homedir(), 'Desktop')

function stamp() {
  const now = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} at ` +
    `${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`
  )
}

async function freePath(base: string, ext: string) {
  const dir = captureDir()
  await mkdir(dir, { recursive: true })
  const clean = base.replace(/[/:]/g, '-')
  for (let n = 1; ; n++) {
    const path = join(dir, `${clean}${n > 1 ? ` ${n}` : ''}.${ext}`)
    const taken = await access(path).then(
      () => true,
      () => false,
    )
    if (!taken) return path
  }
}

const failure = (error: unknown) =>
  (((error as { stderr?: string }).stderr || (error as Error).message) ?? '')
    .trim()
    .split('\n')
    .pop() || 'It didn’t respond.'

const simctl = (args: string[], timeout = 20_000) => run('xcrun', ['simctl', ...args], { timeout })

const recordings = new Map<string, { child: ChildProcess; path: string; ended: Promise<void> }>()

async function record(udid: string, name: string, on: boolean) {
  const going = recordings.get(udid)
  if (on) {
    if (going) return { ok: true }
    const path = await freePath(`Simulator Screen Recording - ${name} - ${stamp()}`, 'mov')
    const child = spawn(systemProgram('xcrun'), [
      'simctl',
      'io',
      udid,
      'recordVideo',
      '--codec=h264',
      path,
    ])
    const ended = new Promise<void>((done) => child.once('exit', () => done()))
    const started = await new Promise<string | null>((done) => {
      let said = ''
      const timer = setTimeout(() => done('It didn’t start recording.'), 15_000)
      child.stderr.on('data', (chunk: Buffer) => {
        said += chunk.toString()
        if (/Recording started/i.test(said)) {
          clearTimeout(timer)
          done(null)
        }
      })
      child.once('exit', () => {
        clearTimeout(timer)
        done(said.trim().split('\n').pop() || 'It didn’t start recording.')
      })
    })
    if (started) {
      child.kill('SIGINT')
      return { ok: false, error: started }
    }
    recordings.set(udid, { child, path, ended })
    return { ok: true }
  }
  if (!going) return { ok: true }
  recordings.delete(udid)
  going.child.kill('SIGINT')
  await Promise.race([going.ended, new Promise((done) => setTimeout(done, 20_000))])
  return { ok: true, path: going.path }
}

export function stopRecording(udid: string) {
  void record(udid, '', false)
}

const STATUS_BAR = ['--time', '9:41', '--dataNetwork', 'wifi', '--wifiMode', 'active']
  .concat(['--wifiBars', '3', '--cellularMode', 'active', '--cellularBars', '4'])
  .concat(['--operatorName', '', '--batteryState', 'charged', '--batteryLevel', '100'])

export async function simulatorDo(
  udid: string,
  name: string,
  action: SimAction,
): Promise<{ ok: boolean; error?: string; path?: string; data?: Uint8Array }> {
  try {
    switch (action.kind) {
      case 'screenshot': {
        const path = await freePath(`Simulator Screenshot - ${name} - ${stamp()}`, 'png')
        await simctl(['io', udid, 'screenshot', '--type=png', path])
        return { ok: true, path, data: new Uint8Array(await readFile(path)) }
      }
      case 'record':
        return await record(udid, name, action.on)
      case 'appearance':
        await simctl(['ui', udid, 'appearance', action.value])
        break
      case 'contrast':
        await simctl(['ui', udid, 'increase_contrast', action.on ? 'enabled' : 'disabled'])
        break
      case 'textSize':
        await simctl(['ui', udid, 'content_size', action.value])
        break
      case 'statusBar':
        await simctl(
          action.clean
            ? ['status_bar', udid, 'override', ...STATUS_BAR]
            : ['status_bar', udid, 'clear'],
        )
        break
      case 'location':
        await simctl(
          action.at
            ? ['location', udid, 'set', `${action.at.lat},${action.at.lon}`]
            : ['location', udid, 'clear'],
        )
        break
      case 'openUrl':
        await simctl(['openurl', udid, action.url])
        break
      case 'addMedia':
        await simctl(['addmedia', udid, ...action.paths], 120_000)
        break
      case 'erase': {
        const listed = await listSimulators()
        const was = listed.devices.find((one) => one.udid === udid)?.state === 'Booted'
        if (was) {
          stopRecording(udid)
          await powerSimulator(udid, false)
        }
        await simctl(['erase', udid], 120_000)
        if (was) await powerSimulator(udid, true)
        break
      }
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: failure(error) }
  }
}

export async function simulatorSettings(udid: string): Promise<SimSettings> {
  const ask = (args: string[]) =>
    simctl(args, 10_000).then(
      ({ stdout }) => stdout.trim(),
      () => '',
    )
  const [appearance, contrast, textSize, overrides] = await Promise.all([
    ask(['ui', udid, 'appearance']),
    ask(['ui', udid, 'increase_contrast']),
    ask(['ui', udid, 'content_size']),
    ask(['status_bar', udid, 'list']),
  ])
  return {
    appearance: appearance === 'light' || appearance === 'dark' ? appearance : null,
    contrast: contrast === 'enabled' ? true : contrast === 'disabled' ? false : null,
    textSize: /^[a-z-]+$/.test(textSize) && !/unknown|unsupported/.test(textSize) ? textSize : null,
    cleanStatusBar: /time/i.test(overrides),
    recording: recordings.has(udid),
  }
}
