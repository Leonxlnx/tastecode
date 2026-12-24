import { lstat, mkdtemp, rm, stat, utimes } from 'node:fs/promises'
import { createReadStream, createWriteStream, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { runGit, type GitOptions } from '@harness/proc/git'
import { type LookedAt, staysOnThisComputer } from '@harness/proc/network-links'
import { indexTrustsWorkingTree } from './checkpoint-index.js'
import { canonicalCheckoutRoot } from './checkout-access.js'
import { ownershipRefusal } from './git-ownership.js'

/** Path lists after an agent generated thousands of files run to many megabytes. */
const LIST_LIMIT = 256 * 1024 * 1024
/** For the runs that read or write file contents. */
const FILES_TIMEOUT_MS = 60_000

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
}

export class NotARepositoryForCheckpoint extends Error {
  constructor(repoPath: string) {
    super(`${repoPath} is not a git repository, so there is nothing to snapshot`)
    this.name = 'NotARepositoryForCheckpoint'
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
  options: { retainIn?: string; ignoredFiles?: readonly string[] } = {},
): Promise<Snapshot> {
  const retainIn = options.retainIn
  const ignoredFiles = options.ignoredFiles ?? []
  if (retainIn !== undefined && !/^[a-zA-Z0-9-]+$/.test(retainIn))
    throw new Error('invalid checkpoint namespace')
  const scope = path.relative(canonicalCheckoutRoot(repoPath), realpathSync(repoPath)) || '.'
  repoPath = canonicalCheckoutRoot(repoPath)
  // Every turn starts with a snapshot, and building one took about ten git
  // runs in a row (23 s on a busy Windows machine) before the agent got the
  // prompt. A checkout that matches HEAD needs only a status, and so does one that has not
  // changed since its last snapshot (Taken).
  const [base, status] = await Promise.all([snapshotBase(repoPath), cleanStatus(repoPath, scope)])
  // Before the first commit there is no HEAD; snapshots then start from the empty tree.
  const head = base.head
  if (
    head &&
    status === '' &&
    ignoredFiles.length === 0 &&
    (await indexTrustsWorkingTree(repoPath))
  ) {
    await protectSnapshot(repoPath, head, retainIn)
    return { commit: head, clean: true }
  }

  const changes = status === undefined ? undefined : changesIn(status)
  const place = `${repoPath}\0${scope}`
  // Read before the files are: one that changes from here on has other stat data next time.
  const stamps =
    head && base.index && changes && ignoredFiles.length === 0
      ? await stampsOf(repoPath, base.index, changes)
      : undefined
  const last = stamps === undefined ? undefined : lastTaken.get(place)
  if (last && last.head === head && last.status === status && last.stamps === stamps) {
    try {
      await protectSnapshot(repoPath, last.snapshot.commit, retainIn)
      return { ...last.snapshot }
    } catch {
      // The repository lost it meanwhile: a whole one again.
      lastTaken.delete(place)
    }
  }

  const indexDir = await mkdtemp(path.join(os.tmpdir(), 'harness-index-'))
  const indexFile = path.join(indexDir, 'index')

  try {
    const temporary = {
      cwd: repoPath,
      env: { GIT_INDEX_FILE: indexFile },
      timeoutMs: FILES_TIMEOUT_MS,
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
    const nested = changes
      ? nestedIn(changes)
      : nestedIn(
          (await untrackedFiles(repoPath, scope)).map((file) => ({ state: UNTRACKED, file })),
        )
    const pathspecs = [`:(literal)${scope}`, ...nested.map((dir) => `:(exclude,literal)${dir}`)]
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
        ignored.map((file) => `:(literal)${file}`),
      )
    // `git add` takes no file out of another repository, and says nothing about it.
    if (inNested.length > 0)
      await runGit(
        ['-c', 'core.safecrlf=false', 'update-index', '--add', '--replace', '-z', '--stdin'],
        { ...temporary, input: inNested.join('\0') + '\0' },
      )
    const { stdout: tree } = await runGit(['write-tree'], temporary)
    const keep = (snapshot: Snapshot): Snapshot => {
      lastTaken.delete(place)
      // Not with marks in the index (`seeded`), which hide an edit from the status.
      if (head && status && seeded && changes && stamps !== undefined && onlyThese(changes, added))
        lastTaken.set(place, { head, status, stamps, snapshot: { ...snapshot } })
      const oldest = lastTaken.size > 64 ? lastTaken.keys().next().value : undefined
      if (oldest !== undefined) lastTaken.delete(oldest)
      return snapshot
    }

    const clean = tree.trim() === base.tree
    if (clean && head) {
      await protectSnapshot(repoPath, head, retainIn)
      return keep({ commit: head, clean: true })
    }

    // Identical working state must reuse its snapshot commit: commit objects
    // embed a timestamp, so re-running commit-tree for the same tree litters
    // the object database with a fresh dangling commit per diff render.
    const cacheKey = `${repoPath}\0${head ?? ''}\0${tree.trim()}`
    const cached = snapshotCommits.get(cacheKey)
    if (cached && (await git(repoPath, ['cat-file', '-e', `${cached}^{commit}`])) !== undefined) {
      await protectSnapshot(repoPath, cached, retainIn)
      return keep({ commit: cached, clean })
    }

    const { stdout: commit } = await runGit(
      ['commit-tree', tree.trim(), ...(head ? ['-p', head] : []), '-m', 'harness checkpoint'],
      // Hidden snapshot objects must not depend on, or claim, the user's identity.
      { cwd: repoPath, env: SNAPSHOT_IDENTITY, timeoutMs: FILES_TIMEOUT_MS },
    )
    snapshotCommits.set(cacheKey, commit.trim())
    await protectSnapshot(repoPath, commit.trim(), retainIn)
    if (snapshotCommits.size > 64) {
      const oldest = snapshotCommits.keys().next().value
      if (oldest !== undefined) snapshotCommits.delete(oldest)
    }
    return keep({ commit: commit.trim(), clean })
  } finally {
    await rm(indexDir, { recursive: true, force: true }).catch(() => undefined)
  }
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

/**
 * Untracked folders that are Git repositories of their own: git does not descend
 * into them and lists each with a trailing slash.
 */
function nestedIn(changes: readonly Change[]): string[] {
  return changes
    .filter(({ state, file }) => state === UNTRACKED && file.endsWith('/'))
    .map(({ file }) => file.slice(0, -1))
}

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
 * where the checkout's index is.
 */
export async function snapshotBase(
  repoPath: string,
): Promise<{ head: string | undefined; tree: string; index?: string }> {
  // All three in one run: each run costs up to a second on a busy Windows machine.
  const read = await git(repoPath, [
    'rev-parse',
    'HEAD^{commit}',
    'HEAD^{tree}',
    '--git-path',
    'index',
  ])
  const [commit, root, ...location] = read?.split(/\r?\n/) ?? []
  if (commit && root && location.length > 0)
    return { head: commit, tree: root, index: path.resolve(repoPath, location.join('\n')) }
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
): Promise<RestoredSnapshot> {
  const folder = repoPath
  let replaced = await takeSnapshot(folder)
  const scope = path.relative(canonicalCheckoutRoot(repoPath), realpathSync(repoPath)) || '.'
  repoPath = canonicalCheckoutRoot(repoPath)
  assertCommit(commit)
  const listed = among(only)

  // `add -A` leaves out a file that became ignored after the checkpoint, yet
  // the restore below overwrites it with the checkpoint's version. The
  // snapshot of what the restore replaces has to hold it.
  const ignoredSince = await ignoredSinceCheckpoint(
    repoPath,
    commit,
    replaced.commit,
    scope,
    listed,
  )
  if (ignoredSince.length > 0)
    replaced = await takeSnapshot(folder, {
      ...(namespace ? { retainIn: namespace } : {}),
      ignoredFiles: ignoredSince,
    })
  else if (namespace) await retainCheckpoint(repoPath, namespace, replaced.commit)

  // With `only`: those of its files that differ now, the only ones written.
  const files =
    only &&
    listed(await changedBetween(repoPath, commit, replaced.commit, scope))
      .split('\0')
      .filter(Boolean)

  // Anything that exists now and did not exist at the checkpoint. Computed
  // against the snapshot we just took rather than the live tree, so untracked
  // files are included. Treat renames as delete/add so their new paths are removed too.
  // `-z`: with git's default quotePath, a non-ASCII filename comes out
  // escape-quoted, the rm below silently no-ops, and the restore is partial
  // without any error. NUL-delimited output is always the literal path.
  const added = await git(repoPath, [
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    '--diff-filter=A',
    commit,
    replaced.commit,
    '--',
    `:(literal)${scope}`,
  ])
  if (added === undefined) throw new Error('could not list files to restore')
  const rollbackAdded = await git(repoPath, [
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    '--diff-filter=A',
    replaced.commit,
    commit,
    '--',
    `:(literal)${scope}`,
  ])
  if (rollbackAdded === undefined) throw new Error('could not list files for restore rollback')
  const blocking = await folderNoSnapshotHolds(repoPath, commit, replaced.commit, scope, listed)
  if (blocking !== undefined)
    throw new Error(
      `Cannot restore: "${blocking}" is a folder now and holds files or a repository that no checkpoint can bring back. Move the folder elsewhere, then restore again.`,
    )
  try {
    await restoreTree(repoPath, commit, scope, listed(added), files)
  } catch (error) {
    try {
      const replacedNames = new Set(added.split('\0'))
      await restoreTree(
        repoPath,
        replaced.commit,
        scope,
        listed(rollbackAdded),
        files,
        replacedNames,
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
  return process.platform === 'win32' || process.platform === 'darwin' ? file.toLowerCase() : file
}

/** Cuts one of git's `-z` lists down to the files in `only`; without it the list stays whole. */
function among(only: readonly string[] | undefined): (files: string) => string {
  if (only === undefined) return (files) => files
  const keys = new Set(only.map(fileKey))
  return (files) =>
    files
      .split('\0')
      .filter((file) => file !== '' && keys.has(fileKey(file)))
      .map((file) => `${file}\0`)
      .join('')
}

/** The files that differ between two snapshots, as git's `-z` list. */
async function changedBetween(
  root: string,
  from: string,
  to: string,
  scope: string,
): Promise<string> {
  const changed = await git(root, [
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    from,
    to,
    '--',
    `:(literal)${scope}`,
  ])
  if (changed === undefined) throw new Error('could not list files to restore')
  return changed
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
  const scope = path.relative(root, realpathSync(repoPath)) || '.'
  return (await changedBetween(root, restored, replaced, scope)).split('\0').filter(Boolean)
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
  listed: (files: string) => string,
): Promise<string[]> {
  const missing = await git(root, [
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    '--diff-filter=D',
    checkpoint,
    snapshot,
    '--',
    `:(literal)${scope}`,
  ])
  if (missing === undefined) throw new Error('could not list files to restore')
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
  for (const file of listed(missing).split('\0').filter(Boolean)) {
    if (!(await realFolder(path.posix.dirname(file)))) {
      const blocker = await blockingAncestor(root, file)
      if (blocker !== undefined) files.add(blocker)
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
 * To take a restore back, `replacedNames` are the files and links that had to
 * make way. A link that still stands was not replaced by its folder, and a file
 * behind it is another one, which the restore did not write.
 */
async function restoreTree(
  repoPath: string,
  commit: string,
  scope: string,
  added: string,
  files?: readonly string[],
  replacedNames: ReadonlySet<string> = new Set(),
): Promise<void> {
  const removed = new Set<string>()
  for (const file of added.split('\0').filter(Boolean)) {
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
        timeoutMs: FILES_TIMEOUT_MS,
        input: written.map((file) => `:(literal)${file}\0`).join(''),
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
    { cwd: repoPath, timeoutMs: FILES_TIMEOUT_MS },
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
  listed: (files: string) => string,
): Promise<string | undefined> {
  // Deleted, or changed type: a file the snapshot holds as a submodule's gitlink.
  const replaced = await git(root, [
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    '--diff-filter=DT',
    checkpoint,
    snapshot,
    '--',
    `:(literal)${scope}`,
  ])
  if (replaced === undefined) throw new Error('could not list files to restore')
  const looked: LookedAt = new Map()
  for (const file of listed(replaced).split('\0').filter(Boolean)) {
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
      untracked.split('\0').some((entry) => entry.endsWith('/')) ||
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
  const scope = path.relative(root, realpathSync(repoPath)) || '.'
  const out = await git(root, [
    'diff',
    '--name-only',
    '-z',
    commit,
    now.commit,
    '--',
    `:(literal)${scope}`,
  ])
  if (out === undefined) throw new Error('could not read checkpoint changes')
  return out.split('\0').filter(Boolean)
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
  const scope = path.relative(root, realpathSync(repoPath)) || '.'
  const listed = among(files)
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
  const scope = path.relative(root, realpathSync(repoPath))
  const posix = (value: string) => value.split(path.sep).join('/')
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
      ...(scope === ''
        ? ['--src-prefix=a/', '--dst-prefix=b/']
        : [
            `--src-prefix=a/${posix(realpathSync(repoPath))}/`,
            `--dst-prefix=b/${posix(realpathSync(repoPath))}/`,
            `--relative=${posix(scope)}`,
          ]),
      commit,
      now.commit,
      '--',
      ...files.map((file) => `:(literal)${posix(path.join(scope, file))}`),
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
async function protectSnapshot(repoPath: string, commit: string, retainIn?: string): Promise<void> {
  assertCommit(commit)
  const refs = [`refs/harness/snapshots/${commit}`]
  if (retainIn !== undefined) refs.push(`refs/harness/checkpoints/${retainIn}/${commit}`)
  // One transaction for both: a turn's checkpoint wrote them in two git runs
  // in a row, each costing seconds on a busy Windows machine.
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
  protectedSnapshots.clear()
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
