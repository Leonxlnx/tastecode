import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { GitError, runGitBytes } from '@harness/proc/git'
import { isSecretWorkspaceName } from './api-workspace-paths.js'
import { ownershipRefusal } from './git-ownership.js'
import { gitSentence, KEEP_DROPPED_ENV } from './run-keep.js'
import { CHECKOUT_TIMEOUT_MS } from './workspace.js'

/**
 * The git work behind checking a change on another device: one commit both devices have, plus
 * the files the user chose, as a patch. The device that asks only reads its checkout. The one
 * that runs the check trusts nothing it receives and works in a throwaway repository of its own.
 *
 * Paths are relative to the repository's root, with forward slashes, on every device.
 */

export type DeviceSnapshot = {
  /** The commit the changes start from. */
  base: string
  /** The same on every device for the same commit with the same changes in it. */
  id: string
  /** The files that differ from `base`, sorted. */
  files: string[]
  /** Size of the patch itself, before base64. */
  bytes: number
  /** A binary git patch, as base64. */
  patch: string
}

const MAX_FILES = 500
const MAX_PATCH_BYTES = 8 * 1024 * 1024
/** The changed files in full: a small patch can unpack to far more than it weighs. */
const MAX_CONTENT_BYTES = 256 * 1024 * 1024
const GIT_TIMEOUT_MS = 60_000
const LIST_LIMIT = 256 * 1024 * 1024
const NAMES_SHOWN = 5
/** Marks a copy `prepareDeviceSnapshot` made, and what it started from, whatever is committed there. */
const BASE_REF = 'refs/harness/device-base'

const LINK = '120000'
const SUBMODULE = '160000'
const NONE = '000000'

/** One git process in one folder; resolves with its stdout. */
type Git = (
  args: readonly string[],
  options?: { input?: string | Buffer; timeoutMs?: number; maxBuffer?: number },
) => Promise<Buffer>

function gitIn(cwd: string, env: Record<string, string> = {}, signal?: AbortSignal): Git {
  return async (args, options = {}) => {
    const { stdout } = await runGitBytes(args, {
      cwd,
      env: {
        ...Object.fromEntries(KEEP_DROPPED_ENV.map((name) => [name, undefined])),
        // A replaced object would put other content behind the same commit.
        GIT_NO_REPLACE_OBJECTS: '1',
        // A partial clone would otherwise fetch what it lacks from its remote.
        GIT_NO_LAZY_FETCH: '1',
        ...env,
      },
      timeoutMs: options.timeoutMs ?? GIT_TIMEOUT_MS,
      maxBuffer: options.maxBuffer ?? LIST_LIMIT,
      stopAtExit: true,
      ...(options.input === undefined ? {} : { input: options.input }),
      ...(signal ? { signal } : {}),
    })
    return stdout
  }
}

const line = (output: Buffer) => output.toString('utf8').trim()
const records = (output: Buffer) => output.toString('utf8').split('\0').filter(Boolean)
const nulList = (entries: readonly string[]) => entries.map((entry) => `${entry}\0`).join('')
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

const namesOf = (names: readonly string[]) =>
  names.length > NAMES_SHOWN
    ? `${names.slice(0, NAMES_SHOWN).join(', ')} and ${names.length - NAMES_SHOWN} more`
    : names.join(', ')

/** Git's reason after ours; anything that isn't git's stays as it is. */
function because(message: string, error: unknown): Error {
  if (!(error instanceof GitError)) return error instanceof Error ? error : new Error(String(error))
  return new Error(
    error.timedOut ? `${message} Git took too long.` : `${message} ${gitSentence(error.stderr)}`,
    { cause: error },
  )
}

// ---------------------------------------------------------------------------------------------
// What may travel

const GIT_FOLDER = /^(?:\.git|git~\d+)$/i
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\.|$)/i
/** Not allowed in a Windows name; U+FFFD stands for bytes that were no text. */
const NOT_IN_NAMES = new Set('<>:"|?*\\\ufffd')
/** Characters macOS leaves out when it compares names, so that `.g<U+200C>it` opens `.git`. */
const INVISIBLE = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/

function portableName(name: string): boolean {
  return (
    name !== '' &&
    !/[. ]$/.test(name) &&
    !INVISIBLE.test(name) &&
    !WINDOWS_DEVICE.test(name) &&
    Buffer.byteLength(name) <= 255 &&
    [...name].every((char) => char >= ' ' && char !== '\u007f' && !NOT_IN_NAMES.has(char))
  )
}

/** Why a path may not travel, whatever the file holds. */
function pathProblem(file: string): string | undefined {
  const names = file.split('/')
  if (names.some((name) => GIT_FOLDER.test(name))) return 'it belongs to Git itself'
  if (file.length > 1024 || !names.every(portableName))
    return 'its name does not work on every computer'
  if (names.some(isSecretWorkspaceName)) return 'it may hold credentials'
  if (file.toLowerCase() === '.gitmodules') return 'submodules are not supported'
  return undefined
}

function modeProblem(modes: readonly string[]): string | undefined {
  if (modes.includes(SUBMODULE)) return 'submodules are not supported'
  if (modes.includes(LINK)) return 'symbolic links are not supported'
  return modes.every((mode) => mode === NONE || mode === '100644' || mode === '100755')
    ? undefined
    : 'it is not an ordinary file'
}

/** Files whose stored content is not what a checkout shows: Git LFS, git-crypt and the like. */
async function filteredFiles(
  git: Git,
  files: readonly string[],
  from: 'index' | 'folder',
): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  if (files.length === 0) return found
  const fields = (
    await git(
      ['check-attr', ...(from === 'index' ? ['--cached'] : []), '-z', '--stdin', 'filter'],
      {
        input: nulList(files),
      },
    )
  )
    .toString('utf8')
    .split('\0')
  for (let at = 0; at + 2 < fields.length; at += 3)
    if (fields[at + 2] !== 'unspecified' && fields[at + 2] !== 'unset')
      found.set(
        fields[at]!,
        fields[at + 2] === 'lfs'
          ? 'Git LFS files are not supported'
          : `the Git filter “${fields[at + 2]}” is not supported`,
      )
  return found
}

type Change = { file: string; before: string; after: string; blob: string }

async function changesBetween(git: Git, base: string, tree: string): Promise<Change[]> {
  const fields = records(
    await git(['diff-tree', '-r', '--raw', '-z', '--full-index', '--no-renames', base, tree]),
  )
  const changes: Change[] = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [before = '', after = '', , blob = ''] = fields[at]!.replace(/^:/, '').split(' ')
    changes.push({ file: fields[at + 1]!, before, after, blob })
  }
  return changes.sort((a, b) => byName(a.file, b.file))
}

/** The rules every set of changes keeps, both where it is made and where it arrives. */
async function assertAllowed(git: Git, changes: readonly Change[]): Promise<void> {
  if (changes.length > MAX_FILES) throw tooManyFiles(changes.length)
  for (const { file, before, after } of changes) {
    const problem = pathProblem(file) ?? modeProblem([before, after])
    if (problem) throw new Error(`${file} cannot be sent: ${problem}.`)
  }
  const blobs = changes.filter(({ after }) => after !== NONE).map(({ blob }) => blob)
  if (blobs.length === 0) return
  const sizes = await git(['cat-file', '--batch-check=%(objectsize)'], {
    input: blobs.map((blob) => `${blob}\n`).join(''),
  })
  const total = line(sizes)
    .split('\n')
    .reduce((sum, size) => sum + Number(size), 0)
  // Also where git could not say a size.
  if (!(total <= MAX_CONTENT_BYTES)) throw tooMuchContent()
}

const tooManyFiles = (count: number) =>
  new Error(`${count} files are too many to send. Choose ${MAX_FILES} or fewer.`)
const tooMuchContent = () => new Error('These files are larger than 256 MB together. Choose fewer.')

/**
 * Two names that are one file on Windows and macOS. With the changed files any such pair counts;
 * one that the commit itself has only where this disk cannot hold both.
 */
function assertNoCollisions(
  files: readonly string[],
  changed: ReadonlySet<string>,
  ignoresCase: boolean,
): void {
  const known = new Map<string, { name: string; file: boolean; changed: boolean }>()
  for (const file of files) {
    const own = changed.has(file)
    for (let end = file.indexOf('/'); ; end = file.indexOf('/', end + 1)) {
      const whole = end < 0
      const name = whole ? file : file.slice(0, end)
      const key = name.normalize('NFC').toLowerCase()
      const other = known.get(key)
      if (!other) known.set(key, { name, file: whole, changed: own })
      else if (other.name === name) other.changed ||= own
      else if (own || other.changed || (ignoresCase && (whole || other.file)))
        throw new Error(
          `${other.name} and ${name} are the same name on Windows and macOS. Rename one, or choose both files if one replaced the other.`,
        )
      if (whole) break
    }
  }
}

const idOf = (base: string, tree: string) =>
  createHash('sha256').update(`syntax-device-snapshot-1\0${base}\0${tree}`).digest('hex')

// ---------------------------------------------------------------------------------------------
// Reading a checkout

type Checkout = {
  top: string
  /** The opened folder inside it, with forward slashes; empty for the root itself. */
  prefix: string
  objects: string
}

async function openCheckout(root: string, signal?: AbortSignal): Promise<Checkout> {
  try {
    const said = await gitIn(
      root,
      {},
      signal,
    )(['rev-parse', '--show-toplevel', '--show-prefix', '--git-path', 'objects'])
    const [top = '', prefix = '', objects = ''] = said.toString('utf8').split(/\r?\n/)
    return {
      top: path.resolve(top),
      prefix: prefix.replace(/\/$/, ''),
      objects: path.resolve(root, objects),
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (!(error instanceof GitError) || typeof error.code !== 'number')
      throw because('Git could not read this folder.', error)
    throw (
      ownershipRefusal(root, error.stderr) ??
      new Error(`${root} is not a Git checkout, so it cannot be checked on another device.`, {
        cause: error,
      })
    )
  }
}

const commitAt = (git: Git, name: string): Promise<string | undefined> =>
  git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`]).then(
    line,
    (error: unknown) => {
      if (error instanceof GitError && error.code === 1) return undefined
      throw because('Git could not read the current commit.', error)
    },
  )

/** Only the commit and tree identity leave the host. Uncommitted files stay there. */
export async function deviceHead(root: string) {
  const { top } = await openCheckout(root)
  const git = gitIn(top)
  const base = await commitAt(git, 'HEAD')
  if (!base) throw new Error('The project needs a Git commit before it can host work.')
  const tree = line(await git(['rev-parse', '--verify', base + '^{tree}']))
  return { base, id: idOf(base, tree) }
}

type FileState = {
  /** In the index or in a commit, or only in the folder. */
  tracked: boolean
  present: boolean
  /** Its entry in the user's index: the staged executable bit counts where the disk has none. */
  staged?: string
  problem?: string
  /** Everything git said of it, to notice a change while it is read. */
  said: string
}

type Scan = { checkout: Checkout; base: string; copy: boolean; files: Map<string, FileState> }

/** Every file that differs from the base commit, with the reason one cannot be sent. */
async function scanCheckout(root: string): Promise<Scan> {
  const checkout = await openCheckout(root)
  const git = gitIn(checkout.top)
  const [head, start] = await Promise.all([commitAt(git, 'HEAD'), commitAt(git, BASE_REF)])
  const base = start ?? head
  if (!base || !head)
    throw new Error('This project has no commit yet. Commit once, then check it on another device.')

  const files = new Map<string, FileState>()
  // An agent may have committed in its copy.
  if (head !== base)
    for (const { file, before, after, blob } of await changesBetween(git, base, head))
      files.set(file, {
        tracked: true,
        present: after !== NONE,
        ...problemOf(pathProblem(file) ?? modeProblem([before, after])),
        said: `${after} ${blob}`,
      })

  const status = await git([
    'status',
    '--porcelain=v2',
    '-z',
    '--no-renames',
    '--untracked-files=all',
  ]).catch((error: unknown) => {
    throw because('Git could not list the changes.', error)
  })
  for (const said of records(status)) {
    const words = said.split(' ')
    if (words[0] === '1') {
      const [, , , inHead = '', inIndex = '', onDisk = '', , blob = ''] = words
      const file = words.slice(8).join(' ')
      files.set(file, {
        tracked: true,
        present: onDisk !== NONE,
        ...(inIndex === NONE ? {} : { staged: `${inIndex} ${blob}` }),
        ...problemOf(pathProblem(file) ?? modeProblem([inHead, inIndex, onDisk])),
        said,
      })
    } else if (words[0] === 'u') {
      files.set(words.slice(10).join(' '), {
        tracked: true,
        present: true,
        problem: 'it has a merge conflict',
        said,
      })
    } else if (words[0] === '?') {
      const name = said.slice(2)
      const file = name.replace(/\/$/, '')
      const known = files.get(file)
      // Taken out of the index and still in the folder: git lists it twice.
      files.set(file, {
        tracked: known?.tracked ?? false,
        present: true,
        ...problemOf(
          known?.problem ??
            pathProblem(file) ??
            (name === file ? undefined : 'it is a repository of its own'),
        ),
        said: `${known?.said ?? ''}${said}`,
      })
    }
  }

  await Promise.all(
    [...files].map(async ([file, state]) => {
      if (state.problem || state.tracked) return
      const entry = await lstat(path.join(checkout.top, file)).catch(() => undefined)
      if (entry?.isSymbolicLink()) state.problem = 'symbolic links are not supported'
      else if (entry && !entry.isFile()) state.problem = 'it is not an ordinary file'
    }),
  )
  const open = [...files].filter(([, state]) => !state.problem).map(([file]) => file)
  for (const [file, problem] of await filteredFiles(git, open, 'folder'))
    files.get(file)!.problem = problem
  return { checkout, base, copy: start !== undefined, files }
}

const problemOf = (problem: string | undefined) => (problem === undefined ? {} : { problem })

/** The files that differ from the last commit: what can be sent, and what never is. */
export async function listDeviceFiles(root: string): Promise<{
  base: string
  tracked: string[]
  untracked: string[]
  excluded: string[]
}> {
  const { base, files } = await scanCheckout(root)
  const names = (wanted: (state: FileState) => boolean) =>
    [...files]
      .filter(([, state]) => wanted(state))
      .map(([file]) => file)
      .sort(byName)
  return {
    base,
    tracked: names((state) => !state.problem && state.tracked),
    untracked: names((state) => !state.problem && !state.tracked),
    excluded: names((state) => state.problem !== undefined),
  }
}

/**
 * The chosen files as they are in the folder now, staged or not, on top of the last commit. No
 * files means the commit alone. A file that cannot be sent fails the whole call.
 */
export async function captureDeviceSnapshot(
  root: string,
  files: string[],
): Promise<DeviceSnapshot> {
  const chosen = [...new Set(files)].sort(byName)
  if (chosen.length > MAX_FILES) throw tooManyFiles(chosen.length)
  const scan = await scanCheckout(root)
  for (const file of chosen) {
    const state = scan.files.get(file)
    if (!state) throw new Error(`${file} has no changes any more. Refresh the list and try again.`)
    if (state.problem) throw new Error(`${file} cannot be sent: ${state.problem}.`)
  }
  return snapshotOf(root, scan, chosen)
}

/**
 * Everything that differs from the base commit in a copy `prepareDeviceSnapshot` made: the changes
 * that came in and all that was edited, added, deleted or committed there since.
 *
 * New files that are never sent (credentials, links, repositories of their own) stay out;
 * `listDeviceFiles` on the same folder names them. A change of that kind to a file the project
 * has already fails the call, so an incomplete result never passes for a whole one.
 */
export async function deviceResultPatch(root: string): Promise<DeviceSnapshot> {
  const scan = await scanCheckout(root)
  if (!scan.copy) throw new Error(`${root} is not a copy made for a check from another device.`)
  const files = [...scan.files]
  const lost = files.filter(([, state]) => state.problem && state.tracked)
  if (lost.length > 0)
    throw new Error(
      `These changes cannot be sent back: ${namesOf(lost.map(([file, state]) => `${file} (${state.problem})`))}.`,
    )
  const chosen = files.filter(([, state]) => !state.problem).map(([file]) => file)
  if (chosen.length > MAX_FILES) throw tooManyFiles(chosen.length)
  return snapshotOf(root, scan, chosen.sort(byName))
}

async function snapshotOf(
  root: string,
  { checkout, base, files }: Scan,
  chosen: readonly string[],
): Promise<DeviceSnapshot> {
  if (chosen.length === 0) {
    const tree = line(await gitIn(checkout.top)(['rev-parse', '--verify', `${base}^{tree}`]))
    return { base, id: idOf(base, tree), files: [], bytes: 0, patch: '' }
  }
  const present = chosen.filter((file) => files.get(file)!.present)
  const sizes = await Promise.all(
    present.map((file) =>
      lstat(path.join(checkout.top, file)).then(
        ({ size }) => size,
        () => 0,
      ),
    ),
  )
  if (sizes.reduce((sum, size) => sum + size, 0) > MAX_CONTENT_BYTES) throw tooMuchContent()

  // An index and an object folder of its own: the user's repository is only read.
  const folder = await mkdtemp(path.join(os.tmpdir(), 'syntax-device-index-'))
  try {
    const objects = path.join(folder, 'objects')
    await mkdir(objects)
    const git = gitIn(checkout.top, {
      GIT_INDEX_FILE: path.join(folder, 'index'),
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate(checkout.objects),
    })
    await git(['read-tree', base])
    // A deletion by name: a disk that ignores case still finds `Name` after a rename to `name`.
    const entries = [
      ...chosen
        .filter((file) => !files.get(file)!.present)
        .map((file) => `0 ${'0'.repeat(base.length)}\t${file}`),
      ...present.flatMap((file) => {
        const { staged } = files.get(file)!
        return staged ? [`${staged}\t${file}`] : []
      }),
    ]
    if (entries.length > 0)
      await git(['update-index', '--add', '--replace', '-z', '--index-info'], {
        input: nulList(entries),
      })
    const read = async () => {
      if (present.length > 0)
        await git(
          [
            '-c',
            'core.safecrlf=false',
            'update-index',
            '--add',
            '--remove',
            '--replace',
            '-z',
            '--stdin',
          ],
          { input: nulList(present) },
        )
      return line(await git(['write-tree']))
    }
    const tree = await read()
    const changes = await changesBetween(git, base, tree)
    await assertAllowed(git, changes)
    const changed = new Set(changes.map(({ file }) => file))
    const extra = [...changed].filter((file) => !chosen.includes(file))
    if (extra.length > 0)
      throw new Error(`Also choose ${namesOf(extra)}: a chosen file takes its place.`)
    assertNoCollisions(records(await git(['ls-files', '-z'])), changed, false)

    const patch = await git(
      [
        'diff-tree',
        '-r',
        '-p',
        '--binary',
        '--full-index',
        '--unified=3',
        '--no-renames',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        base,
        tree,
      ],
      { maxBuffer: MAX_PATCH_BYTES },
    ).catch((error: unknown) => {
      if (error instanceof GitError && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        throw new Error('These changes are larger than 8 MB. Choose fewer files.')
      throw error
    })

    const now = await scanCheckout(root)
    const moved =
      now.base !== base ||
      chosen.some((file) => now.files.get(file)?.said !== files.get(file)!.said)
    if (moved || (await read()) !== tree)
      throw new Error('The files changed while they were read. Try again.')
    return {
      base,
      id: idOf(base, tree),
      files: [...changed],
      bytes: patch.length,
      patch: patch.toString('base64'),
    }
  } catch (error) {
    throw because('Git could not read the chosen files.', error)
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => undefined,
    )
  }
}

/** Git splits the variable like PATH; a quoted entry may hold the separator. */
const alternate = (folder: string) =>
  folder.includes(path.delimiter) || folder.includes('"')
    ? `"${folder.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
    : folder

// ---------------------------------------------------------------------------------------------
// Using a snapshot from another device

const unusable = (reason: string) =>
  new Error(`The changes from the other device cannot be used: ${reason} Nothing was run.`)

type Received = Pick<DeviceSnapshot, 'base' | 'id' | 'files'> & { patch: Buffer }

/** The parts of a snapshot after a look at each; what arrives may be anything. */
function receivedSnapshot(value: unknown): Received {
  if (typeof value !== 'object' || value === null) throw unusable('they are malformed.')
  const { base, id, files, bytes, patch } = value as Record<string, unknown>
  if (typeof base !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base))
    throw unusable('they name no exact commit.')
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw unusable('their ID is malformed.')
  if (!Array.isArray(files) || !files.every((file) => typeof file === 'string'))
    throw unusable('their file list is malformed.')
  if (files.length > MAX_FILES) throw unusable(`they hold more than ${MAX_FILES} files.`)
  for (const [at, file] of files.entries()) {
    const problem = pathProblem(file)
    if (problem) throw unusable(`${JSON.stringify(file.slice(0, 200))} is not allowed, ${problem}.`)
    if (at > 0 && files[at - 1]! >= file) throw unusable('their file list is out of order.')
  }
  if (typeof patch !== 'string' || patch.length > Math.ceil(MAX_PATCH_BYTES / 3) * 4)
    throw unusable('they are larger than 8 MB.')
  const decoded = Buffer.from(patch, 'base64')
  if (decoded.toString('base64') !== patch || decoded.length !== bytes)
    throw unusable('they did not arrive whole.')
  if (decoded.length > MAX_PATCH_BYTES) throw unusable('they are larger than 8 MB.')
  if ((decoded.length === 0) !== (files.length === 0))
    throw unusable('their file list does not match their content.')
  return { base, id, files: [...files], patch: decoded }
}

/**
 * The snapshot's commit with its changes, in a new repository of its own: one commit deep, with no
 * remote, hooks or sign-in, and nothing shared with the checkout at `root`, which is only read.
 * The changes are staged there. `path` is the same folder in it that `root` is in its repository.
 *
 * Everything is put together and compared in the new index first. Files are written only once
 * the result is exactly what the snapshot's ID names, so a refused one leaves nothing behind.
 * The caller calls `cleanup` when done; calling it again does no harm.
 */
export async function prepareDeviceSnapshot(
  root: string,
  snapshot: DeviceSnapshot,
  signal?: AbortSignal,
): Promise<{ path: string; cleanup: () => Promise<void> }> {
  signal?.throwIfAborted()
  const { base, id, files, patch } = receivedSnapshot(snapshot)
  const source = await openCheckout(root, signal)
  const inSource = gitIn(source.top, {}, signal)
  const type = await inSource(['cat-file', '-t', base]).then(line, () => undefined)
  signal?.throwIfAborted()
  if (type !== 'commit')
    throw new Error(
      `This computer does not have commit ${base.slice(0, 10)}. Fetch it here first, then try again. Nothing was run.`,
    )

  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), 'syntax-device-')))
  const cleanup = () =>
    rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  try {
    const copy = path.join(folder, 'repo')
    await mkdir(copy)
    // One allocation of a crafted patch stays inside the limit for all of its files.
    const git = gitIn(copy, { GIT_ALLOC_LIMIT: String(MAX_CONTENT_BYTES) }, signal)
    await git([
      'init',
      '--quiet',
      '--template=',
      ...(base.length === 64 ? ['--object-format=sha256'] : []),
    ])
    await appendFile(path.join(copy, '.git', 'config'), await copyConfig(inSource))
    await fetchCommit(git, source.top, base)
    await git(['update-ref', '--no-deref', 'HEAD', base])
    await git(['read-tree', base])

    if (patch.length > 0)
      await git(
        [
          '-c',
          'apply.ignoreWhitespace=no',
          'apply',
          '--cached',
          '--binary',
          '--whitespace=nowarn',
          '-p1',
          '-',
        ],
        { input: patch },
      ).catch((error: unknown) => {
        throw error instanceof GitError && !signal?.aborted
          ? unusable(`they do not fit the commit. ${gitSentence(error.stderr)}`)
          : error
      })
    const tree = line(await git(['write-tree']))
    const changes = await changesBetween(git, base, tree)
    if (changes.length !== files.length || changes.some(({ file }, at) => file !== files[at]))
      throw unusable('their file list does not match their content.')
    await assertAllowed(git, changes)
    if (idOf(base, tree) !== id) throw unusable('their content does not match their ID.')
    await assertCheckable(git, new Set(files))

    await git(['checkout-index', '--all', '--force', '--index'], {
      timeoutMs: CHECKOUT_TIMEOUT_MS,
    })
    const nested = path.join(copy, ...source.prefix.split('/').filter(Boolean))
    const found = await stat(nested).catch(() => undefined)
    signal?.throwIfAborted()
    return { path: found?.isDirectory() ? nested : copy, cleanup }
  } catch (error) {
    await cleanup().catch(() => undefined)
    signal?.throwIfAborted()
    throw because('Git could not make a separate copy for the check.', error)
  }
}

/** The new repository's own settings, on top of the user's. */
async function copyConfig(source: Git): Promise<string> {
  const setting = async (key: string, allowed: RegExp) => {
    const value = await source(['config', '--get', key]).then(line, () => '')
    return allowed.test(value) ? [`\t${key.slice('core.'.length)} = ${value}`] : []
  }
  return [
    '[core]',
    `\thooksPath = ${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
    ...(process.platform === 'win32' ? ['\tlongPaths = true'] : []),
    // The files get the line ends they have in the checkout beside it.
    ...(await setting('core.autocrlf', /^(?:true|false|input)$/i)),
    ...(await setting('core.eol', /^(?:lf|crlf|native)$/i)),
    // An empty helper clears those the user's own config lists.
    '[credential]',
    '\thelper =',
    // Nothing of git's own runs on in a folder that is about to go.
    '[gc]',
    '\tauto = 0',
    '[maintenance]',
    '\tauto = false',
    '',
  ].join('\n')
}

/** The one commit, copied object by object: no history, no links into the other repository. */
async function fetchCommit(git: Git, from: string, base: string): Promise<void> {
  await git(
    [
      // Only protocol 2 gives out a commit that no branch ends at.
      '-c',
      'protocol.version=2',
      '-c',
      'protocol.file.allow=always',
      'fetch',
      '--quiet',
      '--depth=1',
      '--no-tags',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--end-of-options',
      from,
      `${base}:${BASE_REF}`,
    ],
    { timeoutMs: CHECKOUT_TIMEOUT_MS },
  ).catch((error: unknown) => {
    throw because(`Git could not copy commit ${base.slice(0, 10)}.`, error)
  })
}

/** Refuses a project whose files would not all be there, before the check runs without them. */
async function assertCheckable(git: Git, changed: ReadonlySet<string>): Promise<void> {
  const entries = records(await git(['ls-files', '--stage', '-z'])).map((entry) => ({
    mode: entry.slice(0, 6),
    file: entry.slice(entry.indexOf('\t') + 1),
  }))
  const submodules = entries.filter(({ mode }) => mode === SUBMODULE).map(({ file }) => file)
  if (submodules.length > 0)
    throw new Error(
      `This project has submodules (${namesOf(submodules)}), which cannot be checked on another device yet. Nothing was run.`,
    )
  const files = entries.map(({ file }) => file)
  const filtered = await filteredFiles(git, files, 'index')
  if (filtered.size > 0)
    throw new Error(
      `This project cannot be checked on another device yet: ${[...filtered.values()][0]} (${namesOf([...filtered.keys()])}). Nothing was run.`,
    )
  const ignoresCase = await git(['config', '--type=bool', '--get', 'core.ignorecase']).then(
    line,
    () => 'false',
  )
  assertNoCollisions(files, changed, ignoresCase === 'true')
}
