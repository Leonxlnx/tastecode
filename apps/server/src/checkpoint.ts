import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
} from 'node:fs/promises'
import { createReadStream, createWriteStream, lstatSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { GitError, runGit, type GitOptions } from '@harness/proc/git'
import { type LookedAt, staysOnThisComputer } from '@harness/proc/network-links'
import { indexTrustsWorkingTree } from './checkpoint-index.js'
import { canonicalCheckoutRoot } from './checkout-access.js'
import { ownershipRefusal } from './git-ownership.js'

/** Path lists after an agent generated thousands of files run to many megabytes. */
const LIST_LIMIT = 256 * 1024 * 1024
/** For the runs that read or write file contents. */
const FILES_TIMEOUT_MS = 60_000
/** Untracked files larger than this are left out of snapshots so turns do not stall compressing them. */
export const MAX_UNTRACKED_SNAPSHOT_BYTES = 100 * 1024 * 1024
/** How long to pause snapshot attempts for a checkout after a timeout, growing until capped. */
const INITIAL_TIMEOUT_BACKOFF_MS = 60_000
const MAX_TIMEOUT_BACKOFF_MS = 10 * 60_000
/** Similarity floor for pairing moved files before filtering restore/undo paths. */
const RENAME_THRESHOLD = '50%'

/** Snapshot commits by (repo, head, tree), so identical state reuses one. */
const snapshotCommits = new Map<string, string>()

/** What differs from HEAD, by git's own list: its two status letters and the path. */
type Change = { state: string; file: string }

/**
 * The last whole snapshot of a folder and what it was taken from: HEAD, git's list of what
 * differs from it, and the stat data of the index and of every file on that list, which is
 * what git itself knows an unchanged file by. While all three are the same, so is the snapshot,
 * and a message goes out after three git runs, two of them side by side, instead of eight.
 */
type Taken = { head: string; status: string; stamps: string; snapshot: Snapshot }
const lastTaken = new Map<string, Taken>()
/**
 * The whole snapshots being built now, and from what: two chats that send at once in the same
 * folder, or a message behind one begun ahead of it, wait for the one build instead of running
 * eight git processes each side by side.
 */
type TakenFrom = Omit<Taken, 'snapshot'>
const building = new Map<string, TakenFrom & { over: Promise<void> }>()
type TimeoutBackoff = {
  until: number
  head: string | undefined
  status: string | undefined
  attempts: number
}
const timedOutSnapshots = new Map<string, TimeoutBackoff>()
/** Beyond this many changed files the whole snapshot is taken every time. */
const STAMPED_FILES = 2_000
/** A disk that counts whole seconds does not tell two writes within this time apart. */
const COARSE_NS = 60_000_000_000n

/**
 * A point a session can be returned to.
 *
 * An agent that has gone the wrong way for five turns leaves the user undoing
 * it by hand. A checkpoint is a snapshot of the working tree taken before the
 * agent writes, plus the point in the conversation it belongs to, so going back
 * puts both halves right rather than only one.
 *
 * Snapshots are real git commit objects protected by app-owned refs — they do not
 * appear in the log, on a branch, or in `git status`. Nothing here changes what
 * the user would see in their own terminal until they ask to restore.
 *
 * The rule that makes this safe: **restoring takes a snapshot first**. Whatever
 * state is being replaced becomes a checkpoint of its own, so no sequence of
 * restores can reach a state nobody can get back to.
 */

export type Snapshot = {
  /** A commit holding the tree, protected from Git garbage collection. */
  commit: string
  /** True when there was nothing to record — a clean tree at HEAD. */
  clean: boolean
  /** Untracked files skipped because they exceeded the snapshot size limit. */
  skippedUntracked?: string[]
}

export class NotARepositoryForCheckpoint extends Error {
  constructor(repoPath: string) {
    super(`${repoPath} is not a git repository, so there is nothing to snapshot`)
    this.name = 'NotARepositoryForCheckpoint'
  }
}

export class SnapshotTimedOutError extends Error {
  constructor(repoPath: string, cause?: unknown) {
    super(
      `Checkpoint snapshot timed out in ${repoPath}; paused until the working tree changes or backoff expires`,
      cause === undefined ? undefined : { cause },
    )
    this.name = 'SnapshotTimedOutError'
  }
}

export class RestoreSnapshotError extends AggregateError {
  constructor(
    readonly snapshot: Snapshot,
    errors: unknown[],
  ) {
    super(
      errors,
      `Restore and rollback failed. Original files are saved in checkpoint ${snapshot.commit}.`,
    )
    this.name = 'RestoreSnapshotError'
  }
}

/**
 * Capture the working tree, including files git is not tracking yet.
 *
 * Staging into a temporary index rather than the real one: `git add -A` would
 * otherwise stage the user's work as a side effect of us taking a backup, and
 * they would find their own staging area rearranged by something they did not
 * do.
 *
 * `retainIn` also keeps the snapshot as a checkpoint of that namespace (see
 * retainCheckpoint), written in the same git run as the reference that
 * protects it.
 *
 * `ignoredFiles` (relative to the checkout root) are captured although Git
 * ignores them, or leaves them to a repository of their own.
 */
export async function takeSnapshot(
  repoPath: string,
  options: {
    retainIn?: string
    ignoredFiles?: readonly string[]
    maxUntrackedBytes?: number
    timeoutMs?: number
    /** Calls off the runs that read and store files; the snapshot then fails. */
    signal?: AbortSignal
  } = {},
): Promise<Snapshot> {
  const retainIn = options.retainIn
  const ignoredFiles = options.ignoredFiles ?? []
  const maxUntrackedBytes = options.maxUntrackedBytes ?? MAX_UNTRACKED_SNAPSHOT_BYTES
  const timeoutMs = options.timeoutMs ?? FILES_TIMEOUT_MS
  if (retainIn !== undefined && !/^[a-zA-Z0-9-]+$/.test(retainIn))
    throw new Error('invalid checkpoint namespace')
  const root = canonicalCheckoutRoot(repoPath)
  const { scope, precompose } = await checkpointScope(repoPath, root)
  repoPath = root
  const place = `${repoPath}\0${scope}`
  // Every turn starts with a snapshot, and building one took about ten git
  // runs in a row (23 s on a busy Windows machine) before the agent got the
  // prompt. A checkout that matches HEAD needs only a status, and so does one that has not
  // changed since its last snapshot (Taken).
  const [base, status] = await Promise.all([snapshotBase(repoPath), cleanStatus(repoPath, scope)])
  options.signal?.throwIfAborted()
  // Before the first commit there is no HEAD; snapshots then start from the empty tree.
  const head = base.head
  const backoff = timedOutSnapshots.get(place)
  if (backoff) {
    if (Date.now() < backoff.until && backoff.head === head && backoff.status === status)
      throw new SnapshotTimedOutError(repoPath)
    if (backoff.head !== head || backoff.status !== status) timedOutSnapshots.delete(place)
  }
  const changes = status === undefined ? undefined : changesIn(status)
  // Read before the files are: one that changes from here on has other stat data next time.
  const stamps =
    head && base.index && changes && ignoredFiles.length === 0
      ? await stampsOf(repoPath, base.index, changes)
      : undefined
  const from: TakenFrom | undefined =
    head && status !== undefined && stamps !== undefined ? { head, status, stamps } : undefined
  const same = (one: TakenFrom | undefined): boolean =>
    one !== undefined &&
    one.head === from?.head &&
    one.status === from.status &&
    one.stamps === from.stamps
  const underWay = building.get(place)
  if (underWay && same(underWay)) await underWay.over
  const last = lastTaken.get(place)
  if (last && same(last)) {
    try {
      await protectSnapshot(repoPath, last.snapshot.commit, retainIn, base.objects)
      return copySnapshot(last.snapshot)
    } catch {
      // The repository lost it meanwhile: a whole one again.
      lastTaken.delete(place)
    }
  }

  if (
    head &&
    status === '' &&
    ignoredFiles.length === 0 &&
    (await indexTrustsWorkingTree(repoPath))
  ) {
    timedOutSnapshots.delete(place)
    await protectSnapshot(repoPath, head, retainIn, base.objects)
    const snapshot: Snapshot = { commit: head, clean: true }
    // What hides an edit from the status is in the index, whose stat data is in the stamps.
    if (from) remember(place, { ...from, snapshot })
    return snapshot
  }

  const built = from && !building.has(place) ? nowBuilding(place, from) : undefined
  const indexDir = await mkdtemp(path.join(os.tmpdir(), 'harness-index-')).catch(
    (error: unknown) => {
      built?.()
      throw error
    },
  )
  const indexFile = path.join(indexDir, 'index')
  const objectsDir = base.objects ?? (await gitObjectsDir(repoPath))
  const stagingObjectsDir = objectsDir ? path.join(indexDir, 'objects') : undefined

  try {
    const env: NodeJS.ProcessEnv = { GIT_INDEX_FILE: indexFile }
    if (stagingObjectsDir && objectsDir) {
      await mkdir(stagingObjectsDir)
      env.GIT_OBJECT_DIRECTORY = stagingObjectsDir
      env.GIT_ALTERNATE_OBJECT_DIRECTORIES = [
        gitAlternateDir(objectsDir),
        process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES,
      ]
        .filter(Boolean)
        .join(path.delimiter)
    }
    const temporary = {
      cwd: repoPath,
      env,
      timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
    } satisfies GitOptions
    // Seed from HEAD so the snapshot is a diff against it rather than a tree
    // built from nothing.
    const seeded =
      head && base.index
        ? await seedFromCheckoutIndex(base.index, head, indexFile, temporary)
        : undefined
    if (!seeded) await runGit(head ? ['read-tree', head] : ['read-tree', '--empty'], temporary)
    // Ignored paths can still be tracked by the real index after a force-add.
    // Seed just those entries so add -A captures their current working content too.
    // Those HEAD has are seeded already, and any other shows in the status as added.
    const indexedIgnored = changes?.every(({ state }) => !/[ARCU]|DD/.test(state))
      ? ''
      : await git(repoPath, [
          'ls-files',
          '--cached',
          '--stage',
          '--ignored',
          '--exclude-standard',
          '-z',
          '--',
          `:(literal)${scope}`,
        ])
    if (indexedIgnored === undefined) throw new Error('could not read tracked ignored files')
    if (indexedIgnored) {
      const input =
        indexedIgnored
          .split('\0')
          .filter(Boolean)
          .map((entry) => entry.replace(/^([0-7]+ [a-f0-9]+) [0-3]\t/, '$1 0\t'))
          .join('\0') + '\0'
      await runGit(['update-index', '-z', '--index-info'], { ...temporary, input })
      seeded?.push(...submodulePaths(input.split('\0')))
    }
    // A folder with its own `.git` (an agent ran `git init` or `git clone` in
    // it) is another repository. `add -A` would fail outright when it has no
    // commit yet, and otherwise record only a gitlink that cannot bring its
    // files back, so untracked nested repositories stay out of the snapshot.
    const untracked = changes
      ? changes.filter(({ state }) => state === UNTRACKED).map(({ file }) => file)
      : await untrackedFiles(repoPath, scope)
    const nested = untracked.filter((file) => file.endsWith('/')).map((file) => file.slice(0, -1))
    const oversized = await oversizedUntracked(
      repoPath,
      untracked.filter((file) => !file.endsWith('/')),
      maxUntrackedBytes,
    )
    const excluded = [...nested, ...oversized]
    const needsPrecompose =
      precompose || (await precomposeUnicode(repoPath, [scope, ...excluded, ...ignoredFiles]))
    const toSpec = (file: string) => toGitPath(file, needsPrecompose)
    const pathspecs = [
      `:(literal)${toSpec(scope)}`,
      ...excluded.map((file) => `:(exclude,literal)${toSpec(file)}`),
    ]
    // Through stdin: one pathspec per nested repository could outgrow the
    // Windows command line.
    const add = (flag: string, specs: readonly string[]) =>
      runGit(
        [
          // Otherwise git warns about the line endings of every new file, on Windows by default.
          '-c',
          'core.safecrlf=false',
          'add',
          '--verbose',
          flag,
          '--pathspec-from-file=-',
          '--pathspec-file-nul',
        ],
        {
          ...temporary,
          input: specs.join('\0') + '\0',
          maxBuffer: LIST_LIMIT,
          ...(seeded ? { submodules: seeded } : {}),
        },
      )
    const { stdout: added } = await add('-A', pathspecs)
    const inNested = await inNestedRepository(repoPath, ignoredFiles)
    const ignored = ignoredFiles.filter((file) => !inNested.includes(file))
    if (ignored.length > 0)
      await add(
        '--force',
        ignored.map((file) => `:(literal)${toSpec(file)}`),
      )
    // `git add` takes no file out of another repository, and says nothing about it.
    if (inNested.length > 0)
      await runGit(
        ['-c', 'core.safecrlf=false', 'update-index', '--add', '--replace', '-z', '--stdin'],
        { ...temporary, input: inNested.map(toSpec).join('\0') + '\0' },
      )
    const { stdout: tree } = await runGit(['write-tree'], temporary)
    const treeId = tree.trim()
    const clean = treeId === base.tree
    if (clean && changes !== undefined) {
      await assertNoMissedWorkingChanges(repoPath, scope, temporary, changes, excluded)
    }
    const skipped = oversized.length > 0 ? { skippedUntracked: oversized } : {}
    const keep = (snapshot: Snapshot): Snapshot => {
      timedOutSnapshots.delete(place)
      lastTaken.delete(place)
      // Not with marks in the index (`seeded`), which hide an edit from the status.
      if (from && status && seeded && changes && onlyThese(changes, added))
        remember(place, { ...from, snapshot: copySnapshot(snapshot) })
      return snapshot
    }

    if (clean && head) {
      await protectSnapshot(repoPath, head, retainIn, objectsDir)
      return keep({ commit: head, clean: true, ...skipped })
    }

    // Move newly written objects from the private staging dir into the real object database
    // only after add + write-tree succeeded. On failure or timeout, the private dir is deleted
    // without ever touching the repository's `.git/objects` or concurrent user git temp files.
    if (stagingObjectsDir && objectsDir) {
      await finalizeStagedObjects(stagingObjectsDir, objectsDir)
    }

    // Identical working state must reuse its snapshot commit: commit objects
    // embed a timestamp, so re-running commit-tree for the same tree litters
    // the object database with a fresh dangling commit per diff render.
    const cacheKey = `${repoPath}\0${head ?? ''}\0${treeId}`
    const cached = snapshotCommits.get(cacheKey)
    if (cached && (await git(repoPath, ['cat-file', '-e', `${cached}^{commit}`])) !== undefined) {
      await protectSnapshot(repoPath, cached, retainIn, objectsDir)
      return keep({ commit: cached, clean, ...skipped })
    }

    const { stdout: commit } = await runGit(
      ['commit-tree', treeId, ...(head ? ['-p', head] : []), '-m', 'harness checkpoint'],
      // Hidden snapshot objects must not depend on, or claim, the user's identity.
      { cwd: repoPath, env: SNAPSHOT_IDENTITY, timeoutMs },
    )
    snapshotCommits.set(cacheKey, commit.trim())
    await protectSnapshot(repoPath, commit.trim(), retainIn)
    if (snapshotCommits.size > 64) {
      const oldest = snapshotCommits.keys().next().value
      if (oldest !== undefined) snapshotCommits.delete(oldest)
    }
    return keep({ commit: commit.trim(), clean, ...skipped })
  } catch (error) {
    if (error instanceof GitError && error.timedOut) {
      recordSnapshotTimeout(place, head, status)
      throw new SnapshotTimedOutError(repoPath, error)
    }
    throw error
  } finally {
    built?.()
    await rm(indexDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Notes that a folder's snapshot is being built, until the function it gives is called. */
function nowBuilding(place: string, from: TakenFrom): () => void {
  let end: () => void = () => undefined
  const over = new Promise<void>((resolve) => {
    end = resolve
  })
  const entry = { ...from, over }
  building.set(place, entry)
  return () => {
    if (building.get(place) === entry) building.delete(place)
    end()
  }
}

function remember(place: string, taken: Taken): void {
  lastTaken.delete(place)
  lastTaken.set(place, taken)
  const oldest = lastTaken.size > 64 ? lastTaken.keys().next().value : undefined
  if (oldest !== undefined) lastTaken.delete(oldest)
}

function copySnapshot(snapshot: Snapshot): Snapshot {
  return {
    ...snapshot,
    ...(snapshot.skippedUntracked ? { skippedUntracked: [...snapshot.skippedUntracked] } : {}),
  }
}

function recordSnapshotTimeout(
  place: string,
  head: string | undefined,
  status: string | undefined,
): void {
  const attempts = (timedOutSnapshots.get(place)?.attempts ?? 0) + 1
  const delay = Math.min(MAX_TIMEOUT_BACKOFF_MS, INITIAL_TIMEOUT_BACKOFF_MS * 2 ** (attempts - 1))
  timedOutSnapshots.delete(place)
  timedOutSnapshots.set(place, { until: Date.now() + delay, head, status, attempts })
  if (timedOutSnapshots.size > 64) {
    const oldest = timedOutSnapshots.keys().next().value
    if (oldest !== undefined) timedOutSnapshots.delete(oldest)
  }
}

/** Untracked regular files strictly larger than `limit` bytes. */
async function oversizedUntracked(
  repoPath: string,
  files: readonly string[],
  limit: number,
): Promise<string[]> {
  if (files.length === 0 || !Number.isFinite(limit)) return []
  const large: string[] = []
  const batch = 64
  for (let offset = 0; offset < files.length; offset += batch) {
    const chunk = files.slice(offset, offset + batch)
    const checked = await Promise.all(
      chunk.map(async (file) => {
        const entry = await lstat(path.join(repoPath, file)).catch(() => undefined)
        return entry?.isFile() && entry.size > limit ? file : undefined
      }),
    )
    for (const file of checked) if (file !== undefined) large.push(file)
  }
  return large
}

/**
 * Guard against pathspec mismatches (such as NFD stdin on macOS with core.precomposeunicode)
 * silently yielding a clean snapshot when eligible working-tree changes exist. Compares the
 * snapshot's own temporary index against the working tree so staged-only real-index edits
 * whose working files match HEAD do not trigger false positives, and allows files excluded
 * by sparse-checkout rules.
 */
async function assertNoMissedWorkingChanges(
  repoPath: string,
  scope: string,
  temporary: GitOptions,
  changes: readonly Change[],
  excluded: readonly string[],
): Promise<void> {
  const skippedKeys = new Set(excluded.map(fileKey))
  const skipped = (file: string) => skippedKeys.has(fileKey(file))
  const eligible = changes.some(
    ({ state, file }) => state !== UNTRACKED || (!file.endsWith('/') && !skipped(file)),
  )
  if (!eligible) return

  const list = (args: string[]) =>
    runGit([...args, '-z', '--', `:(literal)${scope}`], {
      ...temporary,
      maxBuffer: LIST_LIMIT,
    }).then(
      ({ stdout }) => stdout.split('\0').filter((file) => file && !skipped(file)),
      () => [],
    )
  let trackedMissed = (await list(['diff', '--name-only'])).filter(
    (file) => !foldersAbove(file).some(skipped),
  )
  let untrackedMissed = (await list(['ls-files', '--others', '--exclude-standard'])).filter(
    (file) => !file.endsWith('/'),
  )
  if (trackedMissed.length === 0 && untrackedMissed.length === 0) return
  if (await sparseCheckout(repoPath)) {
    trackedMissed = await filterInSparseCheckout(repoPath, trackedMissed)
    untrackedMissed = await filterInSparseCheckout(repoPath, untrackedMissed)
  }
  if (trackedMissed.length > 0) throw new Error('Snapshot missed working tree changes')
  if (untrackedMissed.length > 0)
    throw new Error(`Snapshot missed untracked working tree change: ${untrackedMissed[0]}`)
}

async function filterInSparseCheckout(
  repoPath: string,
  files: readonly string[],
): Promise<string[]> {
  if (files.length === 0) return []
  try {
    const { stdout } = await runGit(['sparse-checkout', 'check-rules', '-z'], {
      cwd: repoPath,
      input: files.join('\0') + '\0',
      maxBuffer: LIST_LIMIT,
    })
    return stdout.split('\0').filter(Boolean)
  } catch {
    // Older Git without `sparse-checkout check-rules`: do not falsely reject clean snapshots.
    return []
  }
}

async function gitObjectsDir(repoPath: string): Promise<string | undefined> {
  const location = await git(repoPath, ['rev-parse', '--git-path', 'objects'])
  return location ? path.resolve(repoPath, location) : undefined
}

function gitAlternateDir(dir: string): string {
  return dir.includes(path.delimiter) || dir.includes('"')
    ? `"${dir.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
    : dir
}

/**
 * Atomically publish completed loose objects (and any completed packs) written to a private
 * staging `GIT_OBJECT_DIRECTORY` into the real repository's object database. Any `tmp_*`
 * files are ignored and deleted when the private directory is removed.
 */
async function finalizeStagedObjects(stagingDir: string, targetDir: string): Promise<void> {
  const entries = await readdir(stagingDir).catch(() => [])
  for (const name of entries) {
    if (name !== 'pack' && !/^[0-9a-f]{2}$/.test(name)) continue
    const source = path.join(stagingDir, name)
    const target = path.join(targetDir, name)
    const files: string[] = await readdir(source).catch(() => [])
    const ready =
      name === 'pack'
        ? files.filter((file) => /^pack-[0-9a-f]+\.idx$/.test(file))
        : files.filter((file) => /^[0-9a-f]{38,62}$/.test(file))
    if (ready.length === 0) continue
    await mkdir(target, { recursive: true })
    for (const file of ready) {
      if (name === 'pack') {
        // Publish a complete pack before making its index visible to Git.
        const pack = file.replace(/\.idx$/, '.pack')
        if (!files.includes(pack)) continue
        await moveGitObject(path.join(source, pack), path.join(target, pack))
      }
      await moveGitObject(path.join(source, file), path.join(target, file))
    }
  }
}

async function moveGitObject(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return
    if (code !== 'EXDEV') {
      if (await lstat(dest).catch(() => undefined)) return
      if (code !== 'EPERM' && code !== 'EACCES') throw error
    }
  }
  const tmpDest = `${dest}.harness-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    await copyFile(src, tmpDest)
    await rename(tmpDest, dest)
  } catch (error) {
    await rm(tmpDest, { force: true }).catch(() => undefined)
    if (!(await lstat(dest).catch(() => undefined))) throw error
  }
}

function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) if (value.charCodeAt(i) > 0x7f) return true
  return false
}

function toGitPath(value: string, precompose = false): string {
  const posix = value.split(path.sep).join('/')
  return precompose ? posix.normalize('NFC') : posix
}

async function precomposeUnicode(repoPath: string, files: readonly string[]): Promise<boolean> {
  if (process.platform !== 'darwin' || !files.some(hasNonAscii)) return false
  return (
    (await git(repoPath, ['config', '--type=bool', '--get', 'core.precomposeunicode'])) === 'true'
  )
}

/**
 * `repoPath` relative to its checkout root, using POSIX slashes and matching Git's configured
 * Unicode spelling on macOS so stdin pathspecs agree with argv and on-disk names.
 */
export async function checkpointScope(
  repoPath: string,
  root = canonicalCheckoutRoot(repoPath),
): Promise<{ scope: string; precompose: boolean }> {
  const raw = toGitPath(path.relative(root, realpathSync(repoPath)) || '.')
  const precompose = await precomposeUnicode(root, [raw])
  return { scope: precompose ? raw.normalize('NFC') : raw, precompose }
}

/** The entries of a `git status --porcelain=v1 -z`; a rename also names the file it came from. */
function changesIn(status: string): Change[] {
  const changes: Change[] = []
  const fields = status.split('\0')
  for (let at = 0; at < fields.length; at += 1) {
    const field = fields[at]!
    if (field === '') continue
    const state = field.slice(0, 2)
    changes.push({ state, file: field.slice(3) })
    const from = /[RC]/.test(state) ? fields[(at += 1)] : undefined
    if (from) changes.push({ state, file: from })
  }
  return changes
}

/**
 * The stat data of the index and of each changed file, as one text to compare. Undefined where
 * it would not show every change: a submodule, a name git could not give as text, a disk with
 * coarse times.
 */
async function stampsOf(
  root: string,
  index: string,
  changes: readonly Change[],
): Promise<string | undefined> {
  if (changes.length > STAMPED_FILES) return undefined
  // A nested repository is no part of the snapshot, whatever it holds.
  const files = changes.filter(({ state, file }) => state !== UNTRACKED || !file.endsWith('/'))
  if (files.some(({ file }) => file.includes('\uFFFD'))) return undefined
  const now = BigInt(Date.now()) * 1_000_000n
  const looked: LookedAt = new Map()
  const stamps = await Promise.all(
    [index, ...files.map(({ file }) => path.join(root, file))].map(async (file) => {
      try {
        // Git does not follow a link either: what it tracks behind one is gone.
        if (file !== index && !(await staysOnThisComputer(path.dirname(file), root, looked)))
          return 'gone'
        const entry = await lstat(file, { bigint: true })
        if (entry.isDirectory()) return undefined
        const { dev, ino, mode, size, mtimeNs, ctimeNs } = entry
        const coarse = [mtimeNs, ctimeNs].some(
          (time) => time % 1_000_000_000n === 0n && now - time < COARSE_NS,
        )
        return coarse ? undefined : [dev, ino, mode, size, mtimeNs, ctimeNs].join(' ')
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        return code === 'ENOENT' || code === 'ENOTDIR' ? 'gone' : undefined
      }
    }),
  )
  return stamps.includes(undefined) ? undefined : stamps.join('\n')
}

/**
 * Whether `git add --verbose` took only files that were on the list. Another one changed after
 * git had made it: put back since, neither the list nor the stat data would tell.
 */
function onlyThese(changes: readonly Change[], added: string): boolean {
  const listed = new Set(changes.map(({ file }) => file))
  return added.split(/\r?\n/).every((line) => {
    const file = /^(?:add|remove) '(.*)'$/.exec(line)?.[1]
    return line === '' || (file !== undefined && listed.has(file))
  })
}

/**
 * Seed the temporary index from a copy of the checkout's own index, reset to
 * HEAD. A plain `read-tree` records no stat data, so `add -A` read and hashed
 * every tracked file before each turn. Entries that still match HEAD keep the
 * stat data git last recorded for them, and only files whose stat changed are
 * read again; the tree written from the index is the same.
 *
 * Returns the submodules in the index. Undefined sends the caller back to a
 * plain `read-tree`: the checkout has no index,
 * the copy or merge failed, or an entry is marked assume-unchanged or
 * skip-worktree. `add -A` trusts those marks, so it would record HEAD's content
 * in place of the working file, and a restore would then overwrite that file.
 */
async function seedFromCheckoutIndex(
  source: string,
  head: string,
  indexFile: string,
  temporary: GitOptions,
): Promise<string[] | undefined> {
  try {
    // Git re-reads an entry written in the same tick as its index. The copy keeps
    // the source's time, read before copying and cut to milliseconds: an earlier
    // index time only re-reads more entries.
    const { atime, mtime } = await stat(source)
    // Streamed through libuv's shared open, so a concurrent git on Windows can
    // still replace the index. Not yet tried on Windows.
    await pipeline(createReadStream(source), createWriteStream(indexFile))
    await utimes(indexFile, atime, mtime)
    // --reset replaces unmerged entries instead of refusing; -i leaves the
    // working tree to `add -A`.
    await runGit(['read-tree', '--reset', '-i', head], temporary)
    const { stdout } = await runGit(['ls-files', '-v', '--stage', '-z'], {
      ...temporary,
      maxBuffer: LIST_LIMIT,
    })
    const entries = stdout.split('\0')
    if (entries.every((entry) => entry === '' || entry.startsWith('H ')))
      return submodulePaths(entries.map((entry) => entry.slice(2)))
  } catch {
    // The caller's plain read-tree starts over from HEAD.
  }
  await rm(indexFile, { force: true }).catch(() => undefined)
  await rm(`${indexFile}.lock`, { force: true }).catch(() => undefined)
  return undefined
}

/** The submodules among `<mode> <object> <stage>\\t<path>` entries. */
function submodulePaths(entries: readonly string[]): string[] {
  return entries
    .filter((entry) => entry.startsWith('160000 '))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
}

/**
 * Empty when nothing in `scope` differs from HEAD: no staged or working
 * change, no untracked file outside the ignore rules, and no submodule on
 * another commit. Ignored files and edits inside a submodule never enter a
 * snapshot, so they do not count. Undefined when git could not tell.
 */
async function cleanStatus(repoPath: string, scope: string): Promise<string | undefined> {
  return git(repoPath, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--',
    `:(literal)${scope}`,
  ])
}

/** The status letters of a file git does not track. */
const UNTRACKED = '??'

/** Those of `files` in a folder of the checkout that is a Git repository of its own. */
async function inNestedRepository(root: string, files: readonly string[]): Promise<string[]> {
  const folders = new Set(files.flatMap(foldersAbove))
  const nested = new Set<string>()
  await Promise.all(
    [...folders].map((folder) =>
      lstat(path.join(root, folder, '.git')).then(
        () => nested.add(folder),
        () => undefined,
      ),
    ),
  )
  return files.filter((file) => foldersAbove(file).some((folder) => nested.has(folder)))
}

/** What git does not track inside `scope`, for when there is no status to read it from. */
async function untrackedFiles(repoPath: string, scope: string): Promise<string[]> {
  const { stdout } = await runGit(
    ['ls-files', '--others', '--exclude-standard', '-z', '--', `:(literal)${scope}`],
    { cwd: repoPath, timeoutMs: FILES_TIMEOUT_MS, maxBuffer: LIST_LIMIT },
  )
  return stdout.split('\0').filter(Boolean)
}

const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: 'TasteCode checkpoint',
  GIT_AUTHOR_EMAIL: 'checkpoint@tastecode.invalid',
  GIT_COMMITTER_NAME: 'TasteCode checkpoint',
  GIT_COMMITTER_EMAIL: 'checkpoint@tastecode.invalid',
}

/**
 * What a working tree is compared against: HEAD and its tree, or only the empty
 * tree in a repository whose first commit does not exist yet. With HEAD, also
 * where the checkout's index and objects directories are.
 */
export async function snapshotBase(
  repoPath: string,
): Promise<{ head: string | undefined; tree: string; index?: string; objects?: string }> {
  // All four in one run: each run costs up to a second on a busy Windows machine.
  const read = await git(repoPath, [
    'rev-parse',
    'HEAD^{commit}',
    'HEAD^{tree}',
    '--git-path',
    'index',
    '--git-path',
    'objects',
  ])
  const lines = read?.split(/\r?\n/) ?? []
  if (lines.length === 4 && lines[0] && lines[1] && lines[2] && lines[3]) {
    return {
      head: lines[0],
      tree: lines[1],
      index: path.resolve(repoPath, lines[2]),
      objects: path.resolve(repoPath, lines[3]),
    }
  }
  const head = await git(repoPath, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  if (head) {
    const tree = await git(repoPath, ['rev-parse', `${head}^{tree}`])
    if (tree === undefined) throw new Error(`could not read the HEAD tree of ${repoPath}`)
    return { head, tree }
  }
  try {
    await runGit(['rev-parse', '--git-dir'], { cwd: repoPath })
  } catch (error) {
    // Another user's repository fails here too; only git's stderr tells it apart.
    throw ownershipRefusal(repoPath, error) ?? new NotARepositoryForCheckpoint(repoPath)
  }
  const { stdout } = await runGit(['hash-object', '-t', 'tree', '--stdin'], { cwd: repoPath })
  return { head: undefined, tree: stdout.trim() }
}

/** What a restore replaced, and with `only`, the files it put back. */
export type RestoredSnapshot = Snapshot & {
  /** Relative to the checkout's root, with `/`: the files of `only` that differed. */
  files?: string[]
}

/**
 * Put the working tree back to a snapshot.
 *
 * Returns a snapshot of what was replaced, so the caller can offer to undo the
 * undo. Files the agent created after the checkpoint are removed — that is what
 * "go back" means — but they are inside the returned snapshot, so nothing is
 * actually gone.
 *
 * `only` (relative to the checkout's root, with `/`) limits the restore to
 * those files: every other file stays as it is, whoever changed it. The
 * snapshot of what was replaced still holds the whole folder.
 */
export async function restoreSnapshot(
  repoPath: string,
  commit: string,
  namespace?: string,
  only?: readonly string[],
  options?: {
    maxUntrackedBytes?: number
    guardUnpairedMoves?: boolean
    expectedVersion?: string | undefined
  },
): Promise<RestoredSnapshot> {
  const folder = repoPath
  const snapshotOptions =
    options?.maxUntrackedBytes === undefined
      ? undefined
      : { maxUntrackedBytes: options.maxUntrackedBytes }
  let replaced = await takeSnapshot(folder, snapshotOptions)
  const root = canonicalCheckoutRoot(repoPath)
  const { scope, precompose } = await checkpointScope(repoPath, root)
  repoPath = root
  assertCommit(commit)
  const ownedKeys =
    only === undefined
      ? undefined
      : await restoreFileKeys(repoPath, commit, replaced.commit, scope, only)
  const listed = (file: string) => ownedKeys === undefined || matchesFileSet(file, ownedKeys)
  const skipped = replaced.skippedUntracked ?? []
  const skippedKeys = new Set(skipped.map(fileKey))
  const overwritten = await overwrittenSkippedFiles(repoPath, commit, skipped, listed)
  if (overwritten.length > 0)
    throw new Error(
      `Cannot restore: "${overwritten[0]}" is a large untracked file skipped by snapshots and would be overwritten without a backup. Move it aside, then restore again.`,
    )

  // `add -A` leaves out a file that became ignored after the checkpoint, yet
  // the restore below overwrites it with the checkpoint's version. The
  // snapshot of what the restore replaces has to hold it.
  const ignoredSince = await ignoredSinceCheckpoint(
    repoPath,
    commit,
    replaced.commit,
    scope,
    listed,
    skippedKeys,
  )
  if (ignoredSince.length > 0)
    replaced = await takeSnapshot(folder, {
      ...(namespace ? { retainIn: namespace } : {}),
      ignoredFiles: ignoredSince,
      ...snapshotOptions,
    })
  if (options?.expectedVersion !== undefined) {
    const actual = await previewVersion(root, commit, replaced.commit, scope, listed)
    if (actual !== options.expectedVersion)
      throw new Error('The files changed. Check the list again before restoring.')
  }
  if (namespace && !ignoredSince.length)
    await retainCheckpoint(repoPath, namespace, replaced.commit)

  // With `only`: those of its files that differ now, the only ones written.
  const files =
    ownedKeys && (await changedBetween(repoPath, commit, replaced.commit, scope)).filter(listed)

  // Compare snapshots so untracked files count. Rollback also needs all added names
  // to avoid traversing a link or file that was in the way before the restore.
  const added = await changedBetween(repoPath, commit, replaced.commit, scope, { filter: 'A' })
  const rollbackAdded = await changedBetween(repoPath, replaced.commit, commit, scope, {
    filter: 'A',
    error: 'could not list files for restore rollback',
  })
  const removing = added.filter(listed)
  if (options?.guardUnpairedMoves && ownedKeys && removing.length > 0) {
    // A heavily rewritten move can look like an unrelated deletion and addition.
    // Refuse to remove a potential sole copy. Rollback uses an already verified file set.
    const move = await possibleMove(
      repoPath,
      commit,
      rollbackAdded.filter((file) => !listed(file)),
      removing,
    )
    if (move) {
      throw new Error(
        `Restore stopped because "${move.from}" is missing and "${move.to}" may be its only copy. Check both files before trying again.`,
      )
    }
  }
  const blocking = await folderNoSnapshotHolds(
    repoPath,
    commit,
    replaced.commit,
    scope,
    listed,
    skippedKeys,
  )
  if (blocking !== undefined)
    throw new Error(
      `Cannot restore: "${blocking}" is a folder now and holds files or a repository that no checkpoint can bring back. Move the folder elsewhere, then restore again.`,
    )
  const needsPrecompose = precompose || (await precomposeUnicode(repoPath, files ?? []))
  try {
    await restoreTree(repoPath, commit, scope, removing, files, new Set(), needsPrecompose)
  } catch (error) {
    try {
      const replacedNames = new Set(added)
      await restoreTree(
        repoPath,
        replaced.commit,
        scope,
        rollbackAdded.filter(listed),
        files,
        replacedNames,
        needsPrecompose,
      )
    } catch (rollbackError) {
      throw new RestoreSnapshotError(replaced, [error, rollbackError])
    }
    throw error
  }

  return files === undefined ? replaced : { ...replaced, files }
}

/** One key per file, as the file system tells names apart. */
export function fileKey(file: string): string {
  if (process.platform === 'darwin') return file.normalize('NFC').toLowerCase()
  return process.platform === 'win32' ? file.toLowerCase() : file
}

/** Whether `file` is explicitly listed in `keys`. Exact file match only — never recursive directory prefix matching. */
export function matchesFileSet(file: string, keys: ReadonlySet<string>): boolean {
  return keys.has(fileKey(file))
}

function cleanFileNames(files: readonly string[]): string[] {
  return files
    .map((entry) => entry.replace(/\/+$/, ''))
    .filter((entry) => entry !== '' && entry !== '.')
}

/** Files recorded inside directory `dir/` of snapshot `commit` (empty if `dir` is absent or a file). */
async function treeFilesUnder(root: string, commit: string, dir: string): Promise<string[]> {
  const normalized = dir.replace(/\/+$/, '')
  if (!normalized || normalized === '.') return []
  const out = await git(root, [
    'ls-tree',
    '-r',
    '--name-only',
    '-z',
    commit,
    '--',
    `:(literal)${normalized}/`,
  ])
  if (out === undefined) throw new Error('Could not verify the files in the checkpoint folder.')
  return out.split('\0').filter(Boolean)
}

type Rename = { from: string; to: string }

/**
 * An added file that could be all that is left of a deleted one: moved and then rewritten until
 * git no longer sees it. The same name elsewhere counts when `commit` has it only once (many
 * folders have an index.ts), and the only file gone beside the only one added, of the same kind.
 * Any other deletion has nothing to do with the added files.
 */
async function possibleMove(
  root: string,
  commit: string,
  deleted: readonly string[],
  added: readonly string[],
): Promise<Rename | undefined> {
  const nameKey = (file: string) => fileKey(path.posix.basename(file))
  const named = new Map(deleted.map((file) => [nameKey(file), file]))
  const alike = added.flatMap((to) => {
    const from = named.get(nameKey(to))
    return from === undefined ? [] : [{ from, to }]
  })
  if (alike.length > 0) {
    const tree = await git(root, ['ls-tree', '-r', '--name-only', '-z', commit])
    if (tree === undefined) return alike[0]
    const times = new Map<string, number>()
    for (const file of tree.split('\0'))
      times.set(nameKey(file), (times.get(nameKey(file)) ?? 0) + 1)
    const move = alike.find(({ from }) => (times.get(nameKey(from)) ?? 0) <= 1)
    if (move) return move
  }
  const [from, to] = [deleted[0], added[0]]
  if (from === undefined || to === undefined || deleted.length > 1 || added.length > 1)
    return undefined
  const beside = fileKey(path.posix.dirname(from)) === fileKey(path.posix.dirname(to))
  return beside && path.posix.extname(from) === path.posix.extname(to) ? { from, to } : undefined
}

/** A same-name rename can identify a folder move only if both directories have a unique peer. */
async function movedFolders(root: string, from: string, to: string, renames: readonly Rename[]) {
  const sources = new Map<string, Set<string>>()
  const destinations = new Map<string, Set<string>>()
  const link = (peers: Map<string, Set<string>>, dir: string, peer: string) => {
    const matches = peers.get(dir) ?? new Set<string>()
    matches.add(peer)
    peers.set(dir, matches)
  }
  for (const pair of renames) {
    if (path.posix.basename(pair.from) !== path.posix.basename(pair.to)) continue
    const oldDir = path.posix.dirname(pair.from)
    const newDir = path.posix.dirname(pair.to)
    if (oldDir === newDir || oldDir === '.' || newDir === '.') continue
    link(sources, newDir, oldDir)
    link(destinations, oldDir, newDir)
  }

  const verified = new Map<string, string>()
  for (const [newDir, candidates] of sources) {
    if (candidates.size !== 1) continue
    const [oldDir] = candidates
    if (!oldDir || destinations.get(oldDir)?.size !== 1) continue
    // The destination must be new and the entire source must have disappeared.
    const [before, after] = await Promise.all([
      treeFilesUnder(root, from, newDir),
      treeFilesUnder(root, to, oldDir),
    ])
    if (before.length === 0 && after.length === 0) verified.set(newDir, oldDir)
  }
  return verified
}

async function renamePairsBetween(
  root: string,
  from: string,
  to: string,
  scope: string,
  options: readonly string[] = [],
) {
  const out = await git(root, [
    'diff',
    `--find-renames=${RENAME_THRESHOLD}`,
    ...options,
    '--name-status',
    '-z',
    from,
    to,
    '--',
    `:(literal)${scope}`,
  ])
  if (out === undefined) throw new Error('Could not verify moves since the checkpoint.')
  const fields = out.split('\0')
  const renames: Rename[] = []
  const deleted = new Map<string, string>()
  const added: string[] = []
  /** What `to` has that is not as it was in `from`. */
  const changed: string[] = []
  for (let at = 0; at < fields.length;) {
    const code = fields[at++]!
    if (!code) continue
    const file = fields[at++]
    if (code.startsWith('R') || code.startsWith('C')) {
      const target = fields[at++]
      if (target) changed.push(target)
      if (code.startsWith('R') && file && target) renames.push({ from: file, to: target })
      continue
    }
    if (!file) continue
    if (code.startsWith('D')) deleted.set(fileKey(file), file)
    else changed.push(file)
    if (code.startsWith('A')) added.push(file)
  }

  // Inside a verified folder move even a complete rewrite can be paired by relative path.
  if (renames.length && deleted.size && added.length) {
    const moved = await movedFolders(root, from, to, renames)
    for (const file of added) {
      for (const [newDir, oldDir] of moved) {
        if (!file.startsWith(`${newDir}/`)) continue
        const previous = path.posix.join(oldDir, file.slice(newDir.length + 1))
        const match = deleted.get(fileKey(previous))
        if (match) {
          renames.push({ from: match, to: file })
          break
        }
      }
    }
  }

  // Only ancestors of changed paths warrant extra Git calls to check for folder moves.
  const folders = new Set<string>()
  for (const file of fields) {
    if (!file.includes('/')) continue
    for (const folder of foldersAbove(file)) folders.add(fileKey(folder))
  }
  return { renames, folders, changed, deleted: [...deleted.values()] }
}

/** What is on the disk at `name` or in its way; undefined when there is nothing. */
function standsAt(root: string, name: string): 'folder' | 'file' | undefined {
  let at = root
  for (const part of name.split('/')) {
    at = path.join(at, part)
    const found = lstatSync(at, { throwIfNoEntry: false })
    if (!found) return undefined
    if (!found.isDirectory()) return 'file'
  }
  return 'folder'
}

/**
 * Exact file keys for restore, including the verified other side of a move. A name that ends in
 * `/` was removed with all that was in it: it stands for all the files `from` has there, or for
 * none when someone else wrote there again or moved one of them out. Brought back beside what
 * took its place, the folder would be half old and half new. What the names themselves cover
 * goes back too, and an ignored file that stayed (node_modules) is in nobody's way.
 */
async function restoreFileKeys(
  root: string,
  from: string,
  to: string,
  scope: string,
  files: readonly string[],
): Promise<ReadonlySet<string>> {
  const cleaned = cleanFileNames(files.filter((file) => !file.endsWith('/')))
  const keys = new Set(cleaned.map(fileKey))
  if (files.length === 0) return keys
  const between = await renamePairsBetween(root, from, to, scope)
  const gone = [...between.deleted, ...between.renames.map((pair) => pair.from)]
  await addNamedMoves(root, from, to, cleaned, { ...between, gone }, keys)

  for (const removed of cleanFileNames(files.filter((file) => file.endsWith('/')))) {
    const inside = (file: string) => fileKey(file).startsWith(`${fileKey(removed)}/`)
    const foreign = (file: string) => !matchesFileSet(file, keys)
    const held = gone.filter(inside)
    const there = standsAt(root, removed)
    const writtenAgain = between.changed.some((file) => inside(file) && foreign(file))
    if (held.length === 0) {
      // It was a file, which a folder of the chat's own can have replaced.
      const wasFile = gone.some((file) => fileKey(file) === fileKey(removed))
      if (there !== 'folder' || (wasFile && !writtenAgain)) keys.add(fileKey(removed))
      continue
    }
    const parentGone = foldersAbove(removed).some((folder) => standsAt(root, folder) === 'file')
    if (writtenAgain || parentGone || (there === 'file' && foreign(removed))) continue
    // Made again, but ignored since: the snapshot has it as gone.
    if (there === 'folder' && held.some((file) => foreign(file) && standsAt(root, file))) continue
    const movedOut = ({ renames }: { renames: readonly Rename[] }) =>
      renames.some(
        (pair) =>
          inside(pair.from) &&
          foreign(pair.to) &&
          // `cp it folder` names the folder only.
          foreign(path.posix.dirname(pair.to)) &&
          path.posix.basename(pair.from) === path.posix.basename(pair.to),
      )
    // To git any new empty file is the one that went away, an __init__.py for one.
    if (
      movedOut(between) &&
      movedOut(await renamePairsBetween(root, from, to, scope, ['--no-rename-empty']))
    )
      continue
    for (const file of held) keys.add(fileKey(file))
  }
  return keys
}

/** What moved when the names in `keys` say it: `mv it folder`, or the same of a folder it was in. */
function namedMove({ from, to }: Rename, keys: ReadonlySet<string>): Rename | undefined {
  for (const moved of [from, ...foldersAbove(from)]) {
    if (!matchesFileSet(moved, keys)) continue
    const rest = from.slice(moved.length)
    const target = `/${path.posix.basename(moved)}`
    if (!to.endsWith(target + rest)) continue
    if (matchesFileSet(to.slice(0, -(target + rest).length), keys))
      return { from: moved, to: to.slice(0, to.length - rest.length) }
  }
  return undefined
}

/** Adds the files that moved by a command that named where from and where to. */
async function addNamedMoves(
  root: string,
  from: string,
  to: string,
  cleaned: readonly string[],
  {
    renames,
    folders,
    gone,
  }: { renames: readonly Rename[]; folders: ReadonlySet<string>; gone: readonly string[] },
  keys: Set<string>,
): Promise<void> {
  const movedInto = new Map<string, Rename>()
  for (const pair of renames) {
    if (matchesFileSet(pair.to, keys)) {
      keys.add(fileKey(pair.from))
    } else {
      const moved = namedMove(pair, keys)
      if (!moved) continue
      keys.add(fileKey(pair.from))
      keys.add(fileKey(pair.to))
      if (moved.from !== pair.from) movedInto.set(`${moved.from}\0${moved.to}`, moved)
    }
  }
  // The rest of such a folder: Git pairs no file with one that was there before, and an empty
  // one with any other.
  for (const moved of movedInto.values()) {
    for (const file of gone) {
      if (!file.startsWith(`${moved.from}/`)) continue
      const target = moved.to + file.slice(moved.from.length)
      if (standsAt(root, target) !== 'file') continue
      keys.add(fileKey(file))
      keys.add(fileKey(target))
    }
  }

  // For `mv old-dir new-dir` require both names, a complete move and one matching destination.
  const namedFolders = cleaned.filter((entry) => folders.has(fileKey(entry)))
  if (namedFolders.length < 2) return
  const sources = new Map<string, string[]>()
  const destinations = new Map<string, Map<string, string>>()
  for (const dir of namedFolders) {
    const [before, after] = await Promise.all([
      treeFilesUnder(root, from, dir),
      treeFilesUnder(root, to, dir),
    ])
    if (before.length && !after.length) sources.set(dir, before)
    if (!before.length && after.length) {
      destinations.set(
        dir,
        new Map(after.map((file) => [fileKey(file.slice(dir.length + 1)), file])),
      )
    }
  }
  for (const [dir, originals] of sources) {
    const relative = originals.map((file) => fileKey(file.slice(dir.length + 1)))
    const matches = [...destinations.values()].filter((dest) =>
      relative.some((key) => dest.has(key)),
    )
    if (matches.length !== 1) continue
    const destination = matches[0]!
    for (const [index, original] of originals.entries()) {
      const moved = destination.get(relative[index]!)
      if (moved) {
        keys.add(fileKey(original))
        keys.add(fileKey(moved))
      }
    }
  }
}

async function overwrittenSkippedFiles(
  root: string,
  commit: string,
  skipped: readonly string[],
  matches: (file: string) => boolean,
): Promise<string[]> {
  if (skipped.length === 0) return []
  const hits = new Set<string>()

  // A file in the checkpoint would overwrite a skipped file at the same path.
  const directCandidates = skipped.filter(matches)
  if (directCandidates.length > 0) {
    const held = await git(root, [
      'ls-tree',
      '-r',
      '--name-only',
      '-z',
      commit,
      '--',
      ...directCandidates.map((file) => `:(literal)${file}`),
    ])
    for (const file of held?.split('\0') ?? []) {
      if (file) hits.add(file)
    }
  }

  // A file or link could replace a folder containing a skipped file.
  const ancestorToSkipped = new Map<string, string>()
  for (const file of skipped) {
    for (const above of foldersAbove(file)) {
      if (matches(above) && !ancestorToSkipped.has(above)) ancestorToSkipped.set(above, file)
    }
  }
  if (ancestorToSkipped.size > 0) {
    const ancestors = await git(root, [
      'ls-tree',
      '-z',
      commit,
      '--',
      ...[...ancestorToSkipped.keys()].map((dir) => `:(literal)${dir}`),
    ])
    for (const entry of ancestors?.split('\0') ?? []) {
      const tab = entry.indexOf('\t')
      if (tab === -1) continue
      const meta = entry.slice(0, tab)
      const name = entry.slice(tab + 1)
      // Only non-tree entries (blobs, symlinks, gitlinks) replace a directory on restore.
      if (!meta.includes(' tree ')) {
        const skippedChild = ancestorToSkipped.get(name)
        if (skippedChild) hits.add(skippedChild)
      }
    }
  }

  // A restored directory could also replace the skipped file itself.
  for (const file of skipped) {
    if (hits.has(file)) continue
    const under = await treeFilesUnder(root, commit, file)
    if (under.some(matches)) hits.add(file)
  }

  return [...hits]
}

/** Treat moves as deletion/addition. NUL separation keeps every filename literal. */
async function changedBetween(
  root: string,
  from: string,
  to: string,
  scope: string,
  options: { filter?: 'A' | 'D' | 'DT'; error?: string } = {},
): Promise<string[]> {
  const changed = await git(root, [
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    ...(options.filter ? [`--diff-filter=${options.filter}`] : []),
    from,
    to,
    '--',
    `:(literal)${scope}`,
  ])
  if (changed === undefined) throw new Error(options.error ?? 'could not list files to restore')
  return changed.split('\0').filter(Boolean)
}

/**
 * The files a restore of the whole folder to `restored` wrote or removed, when `replaced` is
 * the snapshot it took first: what taking the restore back has to put back, and nothing else.
 * A folder the restore left alone may not be ignored any more once an earlier .gitignore is back.
 */
export async function filesRestored(
  repoPath: string,
  restored: string,
  replaced: string,
): Promise<string[]> {
  assertCommit(restored)
  assertCommit(replaced)
  const root = canonicalCheckoutRoot(repoPath)
  const { scope } = await checkpointScope(repoPath, root)
  return changedBetween(root, restored, replaced, scope)
}

/**
 * Files a checkpoint holds that a later snapshot of the same checkout does
 * not, although they are on disk: Git ignores them now. A path below a
 * symbolic link stays out; `git add` refuses it and the restore would fail.
 * A file or link standing where the checkpoint has a folder is listed too:
 * the restore deletes it to make the folder, and when Git ignores it no
 * snapshot would hold it otherwise.
 */
async function ignoredSinceCheckpoint(
  root: string,
  checkpoint: string,
  snapshot: string,
  scope: string,
  listed: (file: string) => boolean,
  skippedKeys: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const missing = await changedBetween(root, checkpoint, snapshot, scope, { filter: 'D' })
  const folders = new Map<string, Promise<boolean>>()
  const realFolder = (folder: string): Promise<boolean> => {
    if (folder === '.') return Promise.resolve(true)
    let known = folders.get(folder)
    if (known === undefined) {
      // The one above first: behind a link, nothing is looked at.
      known = (async () => {
        if (!(await realFolder(path.posix.dirname(folder)))) return false
        const entry = await lstat(path.join(root, folder)).catch(() => undefined)
        return entry?.isDirectory() === true
      })()
      folders.set(folder, known)
    }
    return known
  }
  const files = new Set<string>()
  for (const file of missing.filter(listed)) {
    if (skippedKeys.has(fileKey(file))) continue
    if (!(await realFolder(path.posix.dirname(file)))) {
      const blocker = await blockingAncestor(root, file)
      if (blocker !== undefined && !skippedKeys.has(fileKey(blocker))) files.add(blocker)
      continue
    }
    const entry = await lstat(path.join(root, file)).catch(() => undefined)
    if (entry !== undefined && !entry.isDirectory()) files.add(file)
  }
  return [...files]
}

/** The first folder of `file`'s path that is a file or a link on disk now. */
async function blockingAncestor(root: string, file: string): Promise<string | undefined> {
  const parts = path.posix.dirname(file).split('/')
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const folder = parts.slice(0, depth).join('/')
    const entry = await lstat(path.join(root, folder)).catch(() => undefined)
    if (entry === undefined) return undefined
    if (!entry.isDirectory()) return folder
  }
  return undefined
}

/**
 * `files` (with `only`) limits the write to those files; the ones `commit`
 * does not hold are among `added` and were removed already.
 *
 * Git prints nothing here, so `quietMs` is its time limit, and one that also waits until a Git
 * cut off has really ended: what puts the files back must not run beside one that still writes.
 *
 * To take a restore back, `replacedNames` are the files and links that had to
 * make way. A link that still stands was not replaced by its folder, and a file
 * behind it is another one, which the restore did not write.
 */
async function restoreTree(
  repoPath: string,
  commit: string,
  scope: string,
  added: readonly string[],
  files?: readonly string[],
  replacedNames: ReadonlySet<string> = new Set(),
  precompose = false,
): Promise<void> {
  const removed = new Set<string>()
  for (const file of added) {
    removed.add(file)
    if (
      foldersAbove(file).some((folder) => replacedNames.has(folder)) &&
      (await blockingAncestor(repoPath, file)) !== undefined
    )
      continue
    const target = path.join(repoPath, file)
    // A directory here is a nested repository recorded as a gitlink. The
    // snapshot holds only its commit id, not its files or history, so removing
    // it could never be undone.
    if ((await lstat(target).catch(() => undefined))?.isDirectory()) continue
    await rm(target, { force: true })
  }
  if (files !== undefined) {
    const written = files.filter((file) => !removed.has(file))
    if (written.length === 0) return
    // The flag and the sparse case as for the whole folder, below.
    const sparse = await sparseCheckout(repoPath)
    // Through stdin: a long list could outgrow the Windows command line.
    await runGit(
      [
        'restore',
        '--source',
        commit,
        '--worktree',
        ...(sparse ? [] : ['--ignore-skip-worktree-bits']),
        '--pathspec-from-file=-',
        '--pathspec-file-nul',
      ],
      {
        cwd: repoPath,
        quietMs: FILES_TIMEOUT_MS,
        input: written.map((file) => `:(literal)${toGitPath(file, precompose)}\0`).join(''),
      },
    )
    return
  }
  // A checkpoint taken before the folder held any file has nothing to write back,
  // and git refuses a pathspec that matches nothing in the source. Removing what
  // was added since is then the whole restore.
  const held = await git(repoPath, [
    'ls-tree',
    '-r',
    '--name-only',
    commit,
    '--',
    `:(literal)${scope}`,
  ])
  if (held === undefined) throw new Error('could not read the checkpoint to restore')
  if (held === '') return
  // `restore --worktree` rather than `checkout`: checkout writes the index as
  // well, so a rollback would stage everything it touched and hand the user a
  // staging area they did not arrange. Nothing here moves HEAD or the branch
  // either — a rollback restores files, it is not a commit.
  // --ignore-skip-worktree-bits: a file marked skip-worktree is in the snapshot
  // with its working content, and without it git would leave the file as it is.
  // Not in a sparse checkout: its snapshot still holds every file the checkout
  // leaves out, and the flag would write all of them to disk.
  const sparse = await sparseCheckout(repoPath)
  await runGit(
    [
      'restore',
      '--source',
      commit,
      '--worktree',
      ...(sparse ? [] : ['--ignore-skip-worktree-bits']),
      '--',
      `:(literal)${scope}`,
    ],
    { cwd: repoPath, quietMs: FILES_TIMEOUT_MS },
  )
}

async function sparseCheckout(repoPath: string): Promise<boolean> {
  return (await git(repoPath, ['config', '--type=bool', '--get', 'core.sparseCheckout'])) === 'true'
}

/**
 * The first file of a checkpoint whose path is a folder now, holding something
 * the snapshot of the current state leaves out: ignored files, a nested
 * repository or a submodule. To write the file, `git restore` deletes the
 * whole folder, and nothing could bring those back.
 */
async function folderNoSnapshotHolds(
  root: string,
  checkpoint: string,
  snapshot: string,
  scope: string,
  listed: (file: string) => boolean,
  skippedKeys: ReadonlySet<string> = new Set(),
): Promise<string | undefined> {
  // Deleted, or changed type: a file the snapshot holds as a submodule's gitlink.
  const replaced = await changedBetween(root, checkpoint, snapshot, scope, { filter: 'DT' })
  const looked: LookedAt = new Map()
  for (const file of replaced.filter(listed)) {
    const at = path.join(root, file)
    if (!(await staysOnThisComputer(path.dirname(at), root, looked).catch(() => false))) continue
    if (!(await lstat(at).catch(() => undefined))?.isDirectory()) continue
    const inside = `:(literal)${file}/`
    const ignored = await git(root, [
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '-z',
      '--',
      inside,
    ])
    // Untracked nested repositories are listed as folders, ending in "/".
    const untracked = await git(root, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      inside,
    ])
    const tracked = await git(root, ['ls-files', '--stage', '-z', '--', inside])
    if (ignored === undefined || untracked === undefined || tracked === undefined)
      throw new Error('could not list files to restore')
    if (
      ignored !== '' ||
      untracked
        .split('\0')
        .some(
          (entry) => entry !== '' && (entry.endsWith('/') || skippedKeys.has(fileKey(entry))),
        ) ||
      tracked.split('\0').some((entry) => entry.startsWith('160000 '))
    )
      return file
  }
  return undefined
}

/** Files that differ between a snapshot and the working tree right now. */
export async function changedSince(repoPath: string, commit: string): Promise<string[]> {
  const now = await takeSnapshot(repoPath)
  const root = canonicalCheckoutRoot(repoPath)
  const { scope } = await checkpointScope(repoPath, root)
  return changedBetween(root, commit, now.commit, scope, {
    error: 'could not read checkpoint changes',
  })
}

/**
 * Files that differ between `commit` and the working tree right now, scoped to `own` (when
 * given) plus any rename sources paired with moved files in `own`.
 */
export async function changedSinceFor(
  repoPath: string,
  commit: string,
  own?: readonly string[],
): Promise<string[]> {
  return (await restorePreview(repoPath, commit, own)).files
}

// Hash full object ids and modes, not snapshot commit times or unrelated files.
async function previewVersion(
  root: string,
  commit: string,
  now: string,
  scope: string,
  listed: (file: string) => boolean,
) {
  const raw = await git(root, [
    'diff',
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '-z',
    commit,
    now,
    '--',
    ':(literal)' + scope,
  ])
  if (raw === undefined) throw new Error('Could not check the files to restore.')
  const entries = raw.split('\0')
  const hash = createHash('sha256').update(commit)
  for (let n = 0; n + 1 < entries.length; n += 2) {
    const file = entries[n + 1]!
    if (listed(file)) hash.update(entries[n]!).update('\0').update(file).update('\0')
  }
  return hash.digest('hex')
}

export async function checkoutVersion(repoPath: string) {
  const now = await takeSnapshot(repoPath)
  const tree = await git(repoPath, ['rev-parse', now.commit + '^{tree}'])
  if (!tree) throw new Error('Could not check the files to undo.')
  return tree
}

export async function restorePreview(repoPath: string, commit: string, own?: readonly string[]) {
  let now = await takeSnapshot(repoPath)
  const root = canonicalCheckoutRoot(repoPath)
  const { scope } = await checkpointScope(repoPath, root)
  const keys =
    own === undefined ? undefined : await restoreFileKeys(root, commit, now.commit, scope, own)
  const listed = (file: string) => keys === undefined || matchesFileSet(file, keys)
  const ignored = await ignoredSinceCheckpoint(
    root,
    commit,
    now.commit,
    scope,
    listed,
    new Set(now.skippedUntracked?.map(fileKey)),
  )
  if (ignored.length) now = await takeSnapshot(repoPath, { ignoredFiles: ignored })
  const files = (await changedBetween(root, commit, now.commit, scope)).filter(listed)
  return { files, version: await previewVersion(root, commit, now.commit, scope, listed) }
}

/**
 * What was edited since a restore that undoing it would write over: of `files`, the ones the
 * undo writes, and what now stands in the place of one. `restored` is the state the restore put
 * back and `undone` the one its Undo brings back. A file either of them holds counts although
 * Git ignores it now.
 */
export async function changedSinceRestore(
  repoPath: string,
  restored: string,
  undone: string,
  files: readonly string[],
): Promise<string[]> {
  assertCommit(restored)
  assertCommit(undone)
  if (files.length === 0) return []
  const root = canonicalCheckoutRoot(repoPath)
  const { scope } = await checkpointScope(repoPath, root)
  const keys = new Set(cleanFileNames(files).map(fileKey))
  const listed = (file: string) => matchesFileSet(file, keys)
  let now = await takeSnapshot(repoPath)
  const ignored = new Set([
    ...(await ignoredSinceCheckpoint(root, restored, now.commit, scope, listed)),
    ...(await ignoredSinceCheckpoint(root, undone, now.commit, scope, listed)),
  ])
  if (ignored.size > 0) now = await takeSnapshot(repoPath, { ignoredFiles: [...ignored] })
  const edited = await contentsBetween(root, restored, now.commit, scope)
  if (edited.size === 0) return []
  const unlikeUndone = await contentsBetween(root, undone, now.commit, scope)
  // A file made where the undo needs a folder is in its way, and so is everything in a
  // folder made where it writes a file.
  const written = new Set(files.map(fileKey))
  const folders = new Set([...written].flatMap(foldersAbove))
  return [...edited]
    .filter(
      ([key]) =>
        // One that already is what the undo brings back is not written at all.
        unlikeUndone.has(key) &&
        (written.has(key) ||
          folders.has(key) ||
          foldersAbove(key).some((above) => written.has(above))),
    )
    .map(([, file]) => file)
}

/**
 * The files whose content or kind differs between two snapshots, by their key (see fileKey).
 * A name that only changed between Foo.txt and foo.txt is one file where the system says so:
 * git goes on calling it what HEAD calls it, whatever a restore wrote.
 */
async function contentsBetween(
  root: string,
  from: string,
  to: string,
  scope: string,
): Promise<Map<string, string>> {
  const out = await git(root, [
    'diff',
    '--no-renames',
    '--raw',
    '--no-abbrev',
    '-z',
    // A restore leaves submodules as they are, and so does its Undo.
    '--ignore-submodules=all',
    from,
    to,
    '--',
    `:(literal)${scope}`,
  ])
  if (out === undefined) throw new Error('could not read what changed since the restore')
  const changed = new Map<string, { file: string; from: string[]; to: string[] }>()
  // ":<mode> <mode> <object> <object> <status>", then the path; mode 000000 is no file.
  const fields = out.split('\0')
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [oldMode = '', newMode = '', oldObject = '', newObject = ''] = fields[at]!.split(' ')
    const file = fields[at + 1]!
    const entry = changed.get(fileKey(file)) ?? { file, from: [], to: [] }
    changed.set(fileKey(file), entry)
    if (oldMode !== ':000000') entry.from.push(`${oldMode.slice(1)} ${oldObject}`)
    if (newMode !== '000000') entry.to.push(`${newMode} ${newObject}`)
  }
  return new Map(
    [...changed]
      .filter(([, entry]) => entry.from.join() !== entry.to.join())
      .map(([key, entry]) => [key, entry.file]),
  )
}

/** Every folder on the way to `file`, the nearest first. */
function foldersAbove(file: string): string[] {
  const folders: string[] = []
  for (let above = path.posix.dirname(file); above !== '.'; above = path.posix.dirname(above))
    folders.push(above)
  return folders
}

/**
 * How `files` (relative to `repoPath`) changed since a snapshot, as one patch.
 * Empty when they did not change; undefined when git cannot say. In a project
 * that is a subfolder of its repository, paths are absolute, as Codex writes
 * them: relative to the folder, a path such as `pkg/a.txt` can also name a file
 * from the repository root, and Undo could not tell which one it meant.
 */
export async function patchSince(
  repoPath: string,
  commit: string,
  files: readonly string[],
): Promise<string | undefined> {
  assertCommit(commit)
  if (files.length === 0) return ''
  const now = await takeSnapshot(repoPath)
  if (now.commit === commit) return ''
  const root = canonicalCheckoutRoot(repoPath)
  const { scope: rawScope, precompose } = await checkpointScope(repoPath, root)
  const scope = rawScope === '.' ? '' : rawScope
  const rootFiles = files.map((file) =>
    scope === '' ? toGitPath(file) : path.posix.join(scope, toGitPath(file)),
  )
  const expandedKeys = await restoreFileKeys(root, commit, now.commit, rawScope, rootFiles)
  // Resolve to exact changed files only so a directory name in `files` never widens `git diff`.
  const statusRaw = await git(root, [
    'diff',
    '--no-renames',
    '--name-status',
    '-z',
    commit,
    now.commit,
    '--',
    `:(literal)${rawScope}`,
  ])
  if (statusRaw === undefined) return undefined
  const changes: string[] = []
  const exactChanged: string[] = []
  const addedOwned: string[] = []
  const unpairedDeleted: string[] = []
  const statusFields = statusRaw.split('\0')
  for (let at = 0; at + 1 < statusFields.length; at += 2) {
    const code = statusFields[at]!
    const file = statusFields[at + 1]!
    if (!code || !file) continue
    changes.push(file)
    if (matchesFileSet(file, expandedKeys)) {
      exactChanged.push(file)
      if (code.startsWith('A')) addedOwned.push(file)
    } else if (code.startsWith('D')) {
      unpairedDeleted.push(file)
    }
  }
  if (exactChanged.length === 0) return ''
  // An unmatched deletion could make this new file the only surviving copy.
  const move = await possibleMove(root, commit, unpairedDeleted, addedOwned)
  if (move) {
    throw new Error(
      `Refusing to build an undo patch that deletes added file "${move.to}" while "${move.from}" was deleted since the checkpoint without a verified rename match. Original files are preserved in snapshot ${now.commit}.`,
    )
  }
  // A removed folder goes by its own name: its files' names may not fit on a command line.
  let named = exactChanged
  for (const removed of cleanFileNames(rootFiles.filter((file) => file.endsWith('/')))) {
    const inside = `${fileKey(removed)}/`
    const under = changes.filter((file) => fileKey(file).startsWith(inside))
    if (!under[0] || !under.every((file) => matchesFileSet(file, expandedKeys))) continue
    // As git writes it, which a command may not have.
    const folder = under[0].split('/').slice(0, removed.split('/').length).join('/')
    named = [...named.filter((file) => !fileKey(file).startsWith(inside)), folder]
  }
  const needsPrecompose = precompose || (await precomposeUnicode(root, exactChanged))
  const folderPrefix = toGitPath(realpathSync(repoPath), needsPrecompose)
  const out = await git(
    root,
    [
      // A nested project's headers carry its absolute path. Quoted, git escapes the bytes of
      // a folder such as C:\Users\Jörg together with the prefix, and the turn diff card
      // could no longer shorten the path by the project folder.
      ...(scope === '' ? [] : ['-c', 'core.quotePath=false']),
      'diff',
      '--binary',
      '--no-color',
      '--no-ext-diff',
      // Undo applies this patch in reverse: the user's diff.noprefix or a textconv
      // driver would give it headers or contents git apply cannot read back.
      '--no-textconv',
      `--find-renames=${RENAME_THRESHOLD}`,
      ...(scope === ''
        ? ['--src-prefix=a/', '--dst-prefix=b/']
        : [
            `--src-prefix=a/${folderPrefix}/`,
            `--dst-prefix=b/${folderPrefix}/`,
            `--relative=${scope}`,
          ]),
      commit,
      now.commit,
      '--',
      ...named.map((file) => `:(literal)${toGitPath(file, needsPrecompose)}`),
    ],
    // A binary hunk ends in an empty line; trimmed, git apply calls the patch corrupt.
    { untrimmed: true },
  )
  if (out === undefined) return undefined
  return out.trim() === '' ? '' : out
}

const protectedSnapshots = new Map<string, { repoPath: string; commit: string }>()
const SNAPSHOT_CACHE_LIMIT = 64

function assertCommit(commit: string): void {
  if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error('invalid checkpoint commit')
}

/** A short cache protects diff-only snapshots; durable metadata uses its own namespace. */
async function protectSnapshot(
  repoPath: string,
  commit: string,
  retainIn?: string,
  objects?: string,
): Promise<void> {
  assertCommit(commit)
  const refs = [`refs/harness/snapshots/${commit}`]
  if (retainIn !== undefined) refs.push(`refs/harness/checkpoints/${retainIn}/${commit}`)
  // One transaction for both: a turn's checkpoint wrote them in two git runs
  // in a row, each costing seconds on a busy Windows machine.
  if (!(await holdsRefs(objects, refs, commit)))
    await runGit(['update-ref', '--stdin'], {
      cwd: repoPath,
      input: refs.map((ref) => `update ${ref} ${commit}\n`).join(''),
    })
  const key = `${repoPath}\0${commit}`
  protectedSnapshots.delete(key)
  protectedSnapshots.set(key, { repoPath, commit })
  while (protectedSnapshots.size > SNAPSHOT_CACHE_LIMIT) {
    const oldest = protectedSnapshots.entries().next().value!
    protectedSnapshots.delete(oldest[0])
    await git(oldest[1].repoPath, [
      'update-ref',
      '-d',
      `refs/harness/snapshots/${oldest[1].commit}`,
    ])
  }
}

/**
 * Whether the repository has these refs already, each in a file of its own that names the commit.
 * Every message in a folder that has not changed keeps the same commit, and git was started to
 * write what was there. Anything else (packed, another ref format, a file cut short) says no, and
 * git writes them.
 */
async function holdsRefs(
  objects: string | undefined,
  refs: readonly string[],
  commit: string,
): Promise<boolean> {
  // A checkout beside the main one shares its objects and its refs.
  if (objects === undefined || path.basename(objects) !== 'objects') return false
  const read = refs.map((ref) => readFile(path.join(path.dirname(objects), ref), 'utf8'))
  const said = await Promise.all(read).catch(() => [])
  return said.length === refs.length && said.every((text) => text === `${commit}\n`)
}

export async function retainCheckpoint(
  repoPath: string,
  namespace: string,
  commit: string,
): Promise<void> {
  assertCommit(commit)
  if (!/^[a-zA-Z0-9-]+$/.test(namespace)) throw new Error('invalid checkpoint namespace')
  await runGit(['update-ref', `refs/harness/checkpoints/${namespace}/${commit}`, commit], {
    cwd: repoPath,
  })
}

/** Worktrees share refs and objects even though their writable checkouts are separate. */
export async function checkpointRepository(repoPath: string): Promise<string> {
  const common = await git(repoPath, ['rev-parse', '--git-common-dir'])
  if (common === undefined) throw new Error(`could not locate checkpoint storage for ${repoPath}`)
  // Windows long paths and 8.3 aliases must share one checkpoint-ref namespace.
  return realpathSync.native(path.resolve(repoPath, common))
}

const SNAPSHOT_PREFIX = 'refs/harness/snapshots/'
/** Older ones cannot belong to a change another running copy of the app shows. */
const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000

/**
 * At start: writes the refs that are missing, in bounded Git transactions, and drops the
 * diff-only snapshots of earlier runs, which nothing else would, and refs that point at
 * nothing. Returns how many of the commits the repository no longer has, as after a new clone
 * in the same place or a disk error. One of those must not cost the others anything, so git
 * is asked which are there before any command that fails over the first one that is not.
 */
export async function retainCheckpoints(
  repoPath: string,
  namespace: string,
  commits: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<number> {
  if (!/^[a-zA-Z0-9-]+$/.test(namespace)) throw new Error('invalid checkpoint namespace')
  for (const commit of commits) assertCommit(commit)
  const prefix = `refs/harness/checkpoints/${namespace}/`
  // Only what the refs themselves say: for a date git would have to open every commit.
  const listed = await runGit(
    ['for-each-ref', '--format=%(refname) %(objectname)', prefix, SNAPSHOT_PREFIX],
    { cwd: repoPath },
  )
  const refs = listed.stdout.split('\n').flatMap((line) => {
    const [ref, commit] = line.trim().split(' ')
    return ref && commit ? [{ ref, commit }] : []
  })
  const existing = await existingCommits(
    repoPath,
    new Set([...refs.map(({ commit }) => commit), ...commits]),
  )
  const right = new Set(refs.flatMap(({ ref, commit }) => (ref === prefix + commit ? [ref] : [])))
  const missing = [...commits]
    .filter((commit) => existing.has(commit) && !right.has(prefix + commit))
    // A ref file the disk lost the content of: git names it in a warning and refuses to write it.
    .filter((commit) => !listed.stderr.includes(prefix + commit))
  await updateRefs(
    repoPath,
    missing.map((commit) => `update ${prefix}${commit} ${commit}`),
    signal,
  )

  // After the new refs: a checkpoint of an older version may have only its snapshot ref.
  const ours = new Set(Array.from(protectedSnapshots.values(), (snapshot) => snapshot.commit))
  const rewritten = new Set(missing.map((commit) => prefix + commit))
  const gone = refs.filter(({ ref, commit }) => !existing.has(commit) && !rewritten.has(ref))
  const snapshots = refs.filter(
    ({ ref, commit }) =>
      ref.startsWith(SNAPSHOT_PREFIX) && existing.has(commit) && !ours.has(commit),
  )
  const expired = signal?.aborted ? [] : await olderThanADay(repoPath, snapshots)
  await updateRefs(
    repoPath,
    [...gone, ...expired].map(({ ref, commit }) => `delete ${ref} ${commit}`),
    signal,
  )
  return [...commits].filter((commit) => !existing.has(commit)).length
}

async function updateRefs(
  repoPath: string,
  commands: readonly string[],
  signal: AbortSignal | undefined,
): Promise<void> {
  for (let at = 0; at < commands.length && !signal?.aborted; at += 256)
    await runGit(['update-ref', '--stdin'], {
      cwd: repoPath,
      input: commands.slice(at, at + 256).join('\n') + '\n',
    })
}

async function existingCommits(
  repoPath: string,
  commits: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  if (commits.size === 0) return commits
  const { stdout } = await runGit(['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    cwd: repoPath,
    // A partial clone would ask its server for each one that is missing.
    env: { GIT_NO_LAZY_FETCH: '1' },
    input: [...commits].join('\n') + '\n',
  })
  return new Set(
    stdout.split('\n').flatMap((line) => {
      const [commit, type] = line.trim().split(' ')
      return commit && type === 'commit' ? [commit] : []
    }),
  )
}

type SnapshotRef = { ref: string; commit: string }

/** Those of `refs`, whose commits exist, that are too old for a change still shown somewhere. */
async function olderThanADay(
  repoPath: string,
  refs: readonly SnapshotRef[],
): Promise<SnapshotRef[]> {
  if (refs.length === 0) return []
  const { stdout } = await runGit(['rev-list', '--no-walk=unsorted', '--stdin', '--format=%ct'], {
    cwd: repoPath,
    input: refs.map(({ commit }) => commit).join('\n') + '\n',
  })
  const dates = new Map(
    Array.from(stdout.matchAll(/^commit (\w+)\r?\n(\d+)$/gm), (match) => [
      match[1]!,
      Number(match[2]) * 1000,
    ]),
  )
  const limit = Date.now() - SNAPSHOT_MAX_AGE_MS
  return refs.filter(({ commit }) => (dates.get(commit) ?? limit) < limit)
}

/** Lets git drop saved states that no chat has any more, whichever ref kept them. */
export async function releaseCheckpoints(
  repoPath: string,
  namespace: string,
  commits: ReadonlySet<string>,
): Promise<void> {
  if (!/^[a-zA-Z0-9-]+$/.test(namespace)) throw new Error('invalid checkpoint namespace')
  if (commits.size === 0) return
  const prefixes = [`refs/harness/checkpoints/${namespace}/`, SNAPSHOT_PREFIX]
  const { stdout } = await runGit(['for-each-ref', '--format=%(refname)', ...prefixes], {
    cwd: repoPath,
  })
  const commands = stdout
    .split('\n')
    .map((ref) => ref.trim())
    .filter((ref) => commits.has(ref.slice(ref.lastIndexOf('/') + 1)))
    .map((ref) => `delete ${ref}\n`)
  if (commands.length > 0)
    await runGit(['update-ref', '--stdin'], { cwd: repoPath, input: commands.join('') })
}

/** Explicit offline maintenance can discard diff caches after durable refs are protected. */
export async function clearSnapshotRefs(repoPath: string): Promise<void> {
  const refs = await git(repoPath, [
    'for-each-ref',
    '--format=%(refname)',
    'refs/harness/snapshots/',
  ])
  if (refs === undefined) throw new Error('could not list snapshot cache references')
  for (const ref of refs.split('\n').filter(Boolean)) {
    await runGit(['update-ref', '-d', ref], { cwd: repoPath })
  }
  snapshotCommits.clear()
  lastTaken.clear()
  timedOutSnapshots.clear()
  protectedSnapshots.clear()
}

/** Clear timeout backoff state (used by tests or after explicit recovery). */
export function resetSnapshotBackoff(): void {
  timedOutSnapshots.clear()
}

/** Called after explicit history cleanup. Other databases' references stay intact. */
export async function syncCheckpointRefs(
  repoPath: string,
  namespace: string,
  commits: ReadonlySet<string>,
): Promise<void> {
  if (!/^[a-zA-Z0-9-]+$/.test(namespace)) throw new Error('invalid checkpoint namespace')
  for (const commit of commits) await retainCheckpoint(repoPath, namespace, commit)
  const prefix = `refs/harness/checkpoints/${namespace}/`
  const refs = await git(repoPath, ['for-each-ref', '--format=%(refname)', prefix])
  if (refs === undefined) throw new Error('could not list checkpoint references')
  for (const ref of refs.split('\n').filter(Boolean)) {
    if (!commits.has(ref.slice(prefix.length)))
      await runGit(['update-ref', '-d', ref], { cwd: repoPath })
  }
}

async function git(
  cwd: string,
  args: string[],
  { untrimmed = false }: { untrimmed?: boolean } = {},
): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(args, { cwd, maxBuffer: LIST_LIMIT })
    return untrimmed || args.includes('-z') ? stdout : stdout.trim()
  } catch {
    return undefined
  }
}
