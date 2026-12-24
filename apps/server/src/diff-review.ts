import type { DiffDecision, DiffFile, DiffHunk, DiffLine, SessionDiff } from '@harness/contracts'
import { createHash, randomUUID } from 'node:crypto'
import { GitError, runGit, runGitBytes } from '@harness/proc/git'
import { staysOnThisComputer } from '@harness/proc/network-links'
import { realpathSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { snapshotBase, takeSnapshot } from './checkpoint.js'
import { indexTrustsWorkingTree } from './checkpoint-index.js'
import { canonicalCheckoutRoot } from './checkout-access.js'
import { decodePatch, encodePatch, shownPatch } from './patch-bytes.js'
import { patchedFile } from './restore-scope.js'
import { readFilePatch, readReviewPatches, readWorkingFilePatch } from './review-patches.js'
import type { Store } from './store.js'

type ParsedHunk = { value: DiffHunk; patch: string }
type ParsedFile = { value: DiffFile; patch: string; targetId: string; hunks: ParsedHunk[] }
type ParsedDiff = { value: SessionDiff; files: ParsedFile[] }
type DecisionReader = Pick<Store, 'diffDecisions'>

export class StaleDiffSnapshotError extends Error {
  constructor() {
    super('Refresh the diff and try again.')
    this.name = 'StaleDiffSnapshotError'
  }
}

export async function readSessionDiff(
  repoPath: string,
  threadId: string,
  store: Store,
): Promise<SessionDiff> {
  return (await parseDiff(repoPath, threadId, store)).value
}

/** Read the current checkout against HEAD without enabling destructive review actions. */
export async function readWorkspaceDiff(repoPath: string): Promise<SessionDiff> {
  return (await parseDiff(repoPath, `workspace-${digest(repoPath)}`)).value
}

export async function reviewDiffHunk(
  repoPath: string,
  threadId: string,
  version: string,
  filePath: string,
  hunkId: string,
  decision: DiffDecision,
  store: Store,
  onReject?: (rejected: RejectedFiles) => void,
): Promise<SessionDiff> {
  const quick = await quickReview(
    repoPath,
    threadId,
    version,
    filePath,
    hunkId,
    decision,
    store,
    onReject,
  )
  if (quick) return quick
  const diff = await currentDiff(repoPath, threadId, version, store, filePath)
  const file = diff.files.find((entry) => entry.value.path === filePath)
  const hunk = file?.hunks.find((entry) => entry.value.id === hunkId)
  if (!file || !hunk) throw new Error('diff hunk not found')

  const target = hunkTarget(hunkId)
  if (decision === 'reject')
    await reject(repoPath, threadId, file, hunk.patch, target, store, onReject)
  store.setDiffDecision(threadId, target, decision)
  return readSessionDiff(repoPath, threadId, store)
}

export async function reviewDiffFile(
  repoPath: string,
  threadId: string,
  version: string,
  filePath: string,
  decision: DiffDecision,
  store: Store,
  onReject?: (rejected: RejectedFiles) => void,
): Promise<SessionDiff> {
  const quick = await quickReview(
    repoPath,
    threadId,
    version,
    filePath,
    undefined,
    decision,
    store,
    onReject,
  )
  if (quick) return quick
  const diff = await currentDiff(repoPath, threadId, version, store, filePath)
  const file = diff.files.find((entry) => entry.value.path === filePath)
  if (!file) throw new Error('diff file not found')

  const target = fileTarget(file.targetId)
  if (decision === 'reject')
    await reject(repoPath, threadId, file, file.patch, target, store, onReject)
  store.setDiffDecision(threadId, target, decision)
  return readSessionDiff(repoPath, threadId, store)
}

/** Git refused to apply a patch: nothing was written. */
export class ApplyRefusedError extends Error {
  constructor(cause: Error) {
    super('Could not apply diff decision. Check the working tree and retry.', { cause })
    this.name = 'ApplyRefusedError'
  }
}

/** One file a reject wrote: its bytes before and after (null: there was no file). */
type FileBytes = { path: string; before: Buffer | null; after: Buffer | null }

/** What one reject took out: the files it wrote, as they were, and the decision it replaced. */
export type RejectedFiles = {
  target: string
  previous: DiffDecision | undefined
  files: FileBytes[]
}

/** Above this, a reject is not kept to be put back: it would sit in memory until the next turn. */
const UNDO_BYTES = 32 * 1024 * 1024

/** The files changed since a reject, so it can't be put back: nothing was written. */
export class StaleRejectError extends Error {
  constructor() {
    super('These lines changed since the undo, so it can’t be put back.')
    this.name = 'StaleRejectError'
  }
}

async function reject(
  repoPath: string,
  threadId: string,
  file: ParsedFile,
  patch: string,
  target: string,
  store: Store,
  onReject: ((rejected: RejectedFiles) => void) | undefined,
): Promise<void> {
  // A rename writes both names. Paths are from the repository's top, inside the chat's folder.
  const root = canonicalCheckoutRoot(repoPath)
  const paths = [file.value.path, ...(file.value.previousPath ? [file.value.previousPath] : [])]
  const absolute = paths.map((one) => path.join(root, ...one.split('/')))
  // A symbolic link is not kept to be put back: its bytes would be read and written through
  // the link, in a file that may lie outside the checkout. Such an undo can't be put back.
  const linked = async () =>
    (await Promise.all(absolute.map((one) => throughLink(root, one)))).some(Boolean)
  const keep = onReject !== undefined && !(await linked())
  const before = keep ? await Promise.all(absolute.map(readBytes)) : []
  await applyUnifiedDiff(repoPath, patch, { reverse: true, keepEndings: true })
  // Written. Nothing after this may throw: the change is on disk, so the decision is recorded and
  // the answer read from the disk. Only what puts it back can be lost (then there is no Put back).
  if (!onReject || !keep) return
  const after = await readAfterWrite(absolute, () => linked())
  if (!after) return
  const files = absolute.map((one, i) => ({ path: one, before: before[i]!, after: after[i]! }))
  const size = files.reduce(
    (sum, one) => sum + (one.before?.length ?? 0) + (one.after?.length ?? 0),
    0,
  )
  if (size <= UNDO_BYTES)
    onReject({ target, previous: store.diffDecision(threadId, target), files })
}

/**
 * Tries to read back what was written a few times (an editor or a scanner can hold a file).
 * The waits between tries are 50 and 100 ms: at most 150 ms of waiting, inside the chat's
 * review lock, before the undo is recorded without a Put back.
 */
const READ_BACK_TRIES = 3

/** The files as a reject left them, or undefined (through a link now, or unreadable). */
async function readAfterWrite(
  files: string[],
  linked: () => Promise<boolean>,
): Promise<Array<Buffer | null> | undefined> {
  for (let attempt = 1; attempt <= READ_BACK_TRIES; attempt++) {
    try {
      if (await linked()) return undefined
      return await Promise.all(files.map(readBytes))
    } catch {
      if (attempt < READ_BACK_TRIES) await new Promise((done) => setTimeout(done, 50 * attempt))
    }
  }
  return undefined
}

/** True when `file`, or a folder between `root` and it, is a symbolic link (or it is outside `root`). */
export async function throughLink(root: string, file: string): Promise<boolean> {
  const relative = path.relative(root, file)
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return true
  let at = root
  for (const part of relative.split(path.sep)) {
    at = path.join(at, part)
    try {
      if ((await lstat(at)).isSymbolicLink()) return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // Nothing more of the path exists: nothing further can be a link.
      if (code === 'ENOENT' || code === 'ENOTDIR') return false
      throw error
    }
  }
  return false
}

/** The nearest folder of `file` that exists resolves inside the checkout's own real folder. */
async function staysInside(root: string, file: string): Promise<boolean> {
  let folder = path.dirname(file)
  for (;;) {
    try {
      if (!(await staysOnThisComputer(folder, root))) return false
      const real = await realpath(folder)
      const relative = path.relative(await realpath(root), real)
      return !relative.startsWith('..') && !path.isAbsolute(relative)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const up = path.dirname(folder)
      if (up === folder) return false
      folder = up
    }
  }
}

async function readBytes(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/**
 * Puts back what one reject took out, byte for byte, as long as the lines it wrote (and
 * the lines around them) still stand exactly as the reject left it; otherwise writes
 * nothing. Other lines of the same file may have changed since, as another undo or its
 * putting back does, so undos can be put back in any order. Forgets that reject's decision
 * (the one before it comes back).
 */
export async function restoreRejectedFiles(
  repoPath: string,
  threadId: string,
  rejected: RejectedFiles,
  store: Store,
): Promise<SessionDiff> {
  // Nothing is read or written through a symbolic link: a path (or a folder on its way) that
  // became one since the undo, or one that would land outside the checkout, is not put back.
  const root = canonicalCheckoutRoot(repoPath)
  for (const one of rejected.files)
    if (await throughLink(root, one.path)) throw new StaleRejectError()
  const now = await Promise.all(rejected.files.map((one) => readBytes(one.path)))
  const restored = rejected.files.map((one, i) => putBackBytes(one, now[i]!))
  if (restored.some((bytes) => bytes === undefined)) throw new StaleRejectError()
  for (const one of rejected.files)
    if (!(await staysInside(root, one.path))) throw new StaleRejectError()
  for (const [i, one] of rejected.files.entries()) {
    const bytes = restored[i]!
    if (bytes === null) await rm(one.path, { force: true })
    else {
      await mkdir(path.dirname(one.path), { recursive: true })
      await writeFile(one.path, bytes)
    }
  }
  if (rejected.previous) store.setDiffDecision(threadId, rejected.target, rejected.previous)
  else store.clearDiffDecision(threadId, rejected.target)
  // One file changed in place: only it is read again (see LastRead).
  const one = rejected.files.length === 1 ? rejected.files[0]! : undefined
  const read = one?.before && one.after ? await lastRead(repoPath, threadId, undefined) : undefined
  const relative = one && path.relative(root, one.path).split(path.sep).join('/')
  const was = read?.diff.files.find((file) => file.value.path === relative)
  if (read && relative && !relative.startsWith('..') && (was === undefined || plain(was))) {
    const now = await readOneFile(read, threadId, store, relative)
    if (now !== undefined) return answerWith(threadId, read, relative, now)
  }
  return readSessionDiff(repoPath, threadId, store)
}

/** Unchanged lines on each side of a put-back region that must still match, as in Git's patches. */
const PUT_BACK_CONTEXT = 3

/**
 * The bytes that put one file's reject back into `now`: null deletes the file, undefined
 * means the lines the reject wrote (or the lines around them) changed since, so it can't.
 */
export function putBackBytes(file: FileBytes, now: Buffer | null): Buffer | null | undefined {
  const same = (a: Buffer | null, b: Buffer | null) =>
    a === null || b === null ? a === b : a.equals(b)
  if (same(file.after, now)) return file.before
  // A file the reject made or removed is put back only exactly as it left it.
  if (file.before === null || file.after === null || now === null) return undefined
  // Byte-exact text: latin1 maps every byte to one character and back.
  const lines = (bytes: Buffer) => bytes.toString('latin1').match(/[^\n]*\n|[^\n]+$/g) ?? []
  const before = lines(file.before)
  const after = lines(file.after)
  const current = lines(now)

  // What the reject changed: `after` lines [prefix, after.length - suffix) replaced the
  // `before` lines [prefix, before.length - suffix).
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix])
    prefix += 1
  let suffix = 0
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix += 1
  const leading = after.slice(Math.max(0, prefix - PUT_BACK_CONTEXT), prefix)
  const trailing = after.slice(after.length - suffix, after.length - suffix + PUT_BACK_CONTEXT)
  const needle = [...leading, ...after.slice(prefix, after.length - suffix), ...trailing]
  // Less context than asked for means the region touches the file's start or end.
  const atStart = prefix < PUT_BACK_CONTEXT
  const atEnd = suffix < PUT_BACK_CONTEXT
  const expected = prefix - leading.length

  // Where those lines stand now. The file's start and end that are as the undo left them carry
  // the region along exactly: within them it is where it was, counted from that end. Elsewhere
  // (both sides of it changed since) the lines must stand in one place only; if the file
  // repeats them, the one meant can't be told and nothing is written. Never "the nearest": with
  // lines added above, the nearest can be another copy of the same lines.
  let kept = 0
  while (kept < after.length && kept < current.length && after[kept] === current[kept]) kept += 1
  let keptEnd = 0
  while (
    keptEnd < after.length - kept &&
    keptEnd < current.length - kept &&
    after[after.length - 1 - keptEnd] === current[current.length - 1 - keptEnd]
  )
    keptEnd += 1
  const matches = (start: number) =>
    start >= 0 &&
    start + needle.length <= current.length &&
    needle.every((line, i) => current[start + i] === line)
  let found = -1
  if (expected + needle.length <= kept) found = expected
  else if (expected >= after.length - keptEnd) found = expected + current.length - after.length
  else {
    const places: number[] = []
    for (let start = 0; start + needle.length <= current.length; start++) {
      if (atStart && start !== 0) break
      if (atEnd && start + needle.length !== current.length) continue
      if (matches(start)) places.push(start)
    }
    if (places.length === 1) found = places[0]!
  }
  // A region that touched the file's start or end goes back only to the start or end: put back
  // after a line added there since, a last line without a newline would run into that line.
  if (found < 0 || !matches(found)) return undefined
  if (atStart && found !== 0) return undefined
  if (atEnd && found + needle.length !== current.length) return undefined
  const replaced = [
    ...current.slice(0, found + leading.length),
    ...before.slice(prefix, before.length - suffix),
    ...current.slice(found + needle.length - trailing.length),
  ]
  return Buffer.from(replaced.join(''), 'latin1')
}

async function currentDiff(
  repoPath: string,
  threadId: string,
  version: string,
  store: Store,
  onlyPath: string,
): Promise<ParsedDiff> {
  // The folder's changes as `version` saw them, for one action on `onlyPath`: only that file's
  // patch is read (a reject needs no other); the whole list is read once, after the write.
  const diff = await parseDiff(repoPath, threadId, store, onlyPath)
  if (diff.value.version !== version) {
    // A version a quick answer gave (see LastRead) is never a full read's: it still holds when
    // that file is now exactly as the window was last told.
    const read = lastReads.get(threadId)
    const told = read?.versions.includes(version)
      ? read.diff.files.find((file) => file.value.path === onlyPath)
      : undefined
    const now = diff.files.find((file) => file.value.path === onlyPath)
    if (!told || !now || told.targetId !== now.targetId) throw new StaleDiffSnapshotError()
  }
  return diff
}

async function parseDiff(
  repoPath: string,
  threadId: string,
  store?: DecisionReader,
  onlyPath?: string,
): Promise<ParsedDiff> {
  const root = canonicalCheckoutRoot(repoPath)
  // Git's top-level literal pathspecs use '/' even on Windows.
  const scope = path.relative(root, realpathSync(repoPath)).split(path.sep).join('/') || '.'
  // Before the first commit, changes are shown against the empty tree.
  // Both only read HEAD; one after the other they cost a read a few git runs more.
  const keeps = store !== undefined && onlyPath === undefined
  const at = generation
  const [snapshotFrom, snapshot, , indexTrusted] = await Promise.all([
    snapshotBase(root),
    takeSnapshot(repoPath),
    keeps ? findGitDirs(root) : undefined,
    keeps ? indexTrustsWorkingTree(root) : false,
  ])
  const base = snapshotFrom.head ?? snapshotFrom.tree
  repoPath = root
  const tree = (await git(repoPath, ['rev-parse', `${snapshot.commit}^{tree}`])).trim()
  const version = digest(`${base}\0${tree}`)
  const parsed = await parseReviewFiles(
    repoPath,
    threadId,
    store,
    base,
    snapshot.commit,
    scope,
    onlyPath,
  )
  const diff = {
    value: { threadId, version, files: parsed.map((file) => file.value) },
    files: parsed,
  }
  if (keeps)
    keepRead(threadId, { root, scope, head: snapshotFrom.head, base, indexTrusted, at, diff })
  return diff
}

/**
 * The last read of a chat's changes the window was answered with. A Keep, Undo or Put back on a
 * plain changed file acts on it instead of taking two snapshots of the whole folder (seconds on
 * a busy Windows machine). The action finds its hunk here by id; that one file is read again
 * from the disk before anything is written, the patch written is cut from that read, and the
 * answer is this read with that file read once more after the write. The other files are as
 * the window last saw them; it reads the whole list again after the answer.
 */
type LastRead = {
  root: string
  /** The chat's folder inside the checkout, as Git's pathspec has it. */
  scope: string
  head: string | undefined
  base: string
  /**
   * No index entry hides a working-tree edit (assume-unchanged, skip-worktree, fsmonitor): only
   * then does `git diff <base> -- file` tell what is on disk, as the full read's snapshot does.
   */
  indexTrusted: boolean
  /** When it was taken (see generation): an older read never replaces a newer answer. */
  at: number
  diff: ParsedDiff
  /**
   * The versions the window was answered with for this chat lately, this one last. An action
   * taken on any of them finds its hunk in this read by the hunk's id, which is made of its
   * lines: a hunk found there is the one the window showed.
   */
  versions: string[]
}
const lastReads = new Map<string, LastRead>()
/** Chats whose last read is kept (each holds its patches). */
const LAST_READS = 4
/** Above this many characters of patches a read is not kept: its actions take the full way. */
const LAST_READ_CHARS = 32 * 1024 * 1024
/**
 * Versions an action may be taken on, per chat: the window acts on the last answer it got, and a
 * list it asked for before that answer can still arrive and be stored after it. Four covers an
 * answer, a read racing it and a click on either, with room for one more.
 */
const RECENT_VERSIONS = 4
/** Counts reads and answers, so a read taken before an answer is known as older than it. */
let generation = 0

function keepRead(threadId: string, next: Omit<LastRead, 'versions'>): void {
  const before = lastReads.get(threadId)
  if (before && before.at > next.at) return
  const chars = next.diff.files.reduce((sum, file) => sum + file.patch.length, 0)
  if (chars > LAST_READ_CHARS) {
    lastReads.delete(threadId)
    return
  }
  const same = before?.root === next.root && before.scope === next.scope
  const versions = [...(same ? before.versions : []), next.diff.value.version]
  const read = { ...next, versions: versions.slice(-RECENT_VERSIONS) }
  lastReads.delete(threadId)
  lastReads.set(threadId, read)
  for (const oldest of lastReads.keys()) {
    if (lastReads.size <= LAST_READS) break
    lastReads.delete(oldest)
  }
}

/** The last read, when it is the one the action was taken on and HEAD has not moved since. */
async function lastRead(
  repoPath: string,
  threadId: string,
  version: string | undefined,
): Promise<LastRead | undefined> {
  const read = lastReads.get(threadId)
  if (!read || (version !== undefined && !read.versions.includes(version))) return undefined
  if (!read.indexTrusted || canonicalCheckoutRoot(repoPath) !== read.root) return undefined
  const scope = path.relative(read.root, realpathSync(repoPath)).split(path.sep).join('/') || '.'
  if (scope !== read.scope) return undefined
  if ((await headOf(read.root)) !== read.head) return undefined
  return read
}

/** Each checkout's own Git folder and the shared one (they differ in a linked worktree). */
const gitDirs = new Map<string, { own: string; common: string }>()

async function findGitDirs(root: string): Promise<void> {
  if (gitDirs.has(root)) return
  try {
    const [own, common] = (
      await git(root, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])
    )
      .split(/\r?\n/)
      .filter(Boolean)
    if (own && common) gitDirs.set(root, { own, common })
  } catch {
    // HEAD is then asked of Git each time.
  }
}

/**
 * HEAD's commit, read from the Git folder's files (a click must not wait for a Git run): a
 * detached HEAD, or a branch in its own file or in packed-refs. Anything else asks Git.
 */
async function headOf(root: string): Promise<string | undefined> {
  const dirs = gitDirs.get(root)
  if (dirs) {
    try {
      const head = (await readFile(path.join(dirs.own, 'HEAD'), 'utf8')).trim()
      if (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head)) return head
      const ref = /^ref: (refs\/heads\/\S+)$/.exec(head)?.[1]
      if (ref && !ref.split('/').includes('..')) {
        const loose = await readFile(path.join(dirs.common, ...ref.split('/')), 'utf8').catch(
          () => undefined,
        )
        if (loose !== undefined) {
          const sha = loose.trim()
          if (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) return sha
        } else {
          const packed = await readFile(path.join(dirs.common, 'packed-refs'), 'utf8').catch(
            () => '',
          )
          const line = packed.split(/\r?\n/).find((one) => one.endsWith(` ${ref}`))
          const sha = line?.split(' ')[0]
          if (sha && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) return sha
        }
      }
    } catch {
      // Asked of Git below.
    }
  }
  return headFromGit(root)
}

async function headFromGit(root: string): Promise<string | undefined> {
  try {
    return (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).trim()
  } catch {
    return undefined
  }
}

/**
 * One plain changed file of `read` as it is on disk now: null when it no longer differs from the
 * base, undefined when it can't be told without a full read (it became something else than a
 * modified file Git tracks).
 */
async function readOneFile(
  read: LastRead,
  threadId: string,
  store: DecisionReader,
  filePath: string,
): Promise<ParsedFile | null | undefined> {
  const patch = await readWorkingFilePatch(gitPatch, read.root, read.base, filePath)
  if (patch === '') return null
  const header = patch.slice(0, Math.max(0, patch.indexOf('\n@@ ')) || patch.length)
  if (/^(new|deleted) file mode /m.test(header) || /^rename (from|to) /m.test(header))
    return undefined
  const file = parsedFile({ path: filePath, status: 'modified' }, patch)
  withDecisions([file], threadId, store)
  return file
}

/** The answer to an action on `filePath`: the last read with that file as it is now. */
function answerWith(threadId: string, read: LastRead, filePath: string, fresh: ParsedFile | null) {
  const latest = lastReads.get(threadId) ?? read
  const others = latest.diff.files.filter((file) => file.value.path !== filePath)
  const files = fresh
    ? [...others, fresh].sort((a, b) => byPath(a.value.path, b.value.path))
    : others
  // The version names what is on disk: a file whose lines are as they were keeps it (a Keep).
  // Otherwise it is never a version a full read gives (see currentDiff).
  const was = latest.diff.files.find((file) => file.value.path === filePath)
  const version =
    (was?.patch ?? null) === (fresh?.patch ?? null)
      ? latest.diff.value.version
      : digest(`answer\0${randomUUID()}`)
  const diff = { value: { threadId, version, files: files.map((file) => file.value) }, files }
  keepRead(threadId, { ...latest, at: ++generation, diff })
  return diff.value
}

/** Git's order of paths: by bytes. */
function byPath(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b))
}

/**
 * Whether each hunk's lines as they now are (its context and added lines) stand in `file`
 * exactly at the line its header names. Line endings aside: the patch has the repository's,
 * the file its own. A file Git re-encodes on checkout (a working-tree-encoding attribute, such
 * as UTF-16) never matches here, since the patch is in the repository's encoding: such files
 * always take the full way (slower, never wrong; there git apply refuses or applies whole).
 */
async function linesStandAt(root: string, file: string, hunks: DiffHunk[]): Promise<boolean> {
  let text: string
  try {
    text = (await readNamed(root, file)).toString('utf8')
  } catch {
    return false
  }
  const plainLine = (line: string) => (line.endsWith('\r') ? line.slice(0, -1) : line)
  const lines = text.split('\n').map(plainLine)
  return hunks.every((hunk) => {
    const now = hunk.lines
      .filter((line) => line.kind !== 'deletion')
      .map((line) => plainLine(line.text))
    if (now.length !== hunk.newLines) return false
    const start = hunk.newLines === 0 ? hunk.newStart : hunk.newStart - 1
    return now.every((line, i) => lines[start + i] === line)
  })
}

/** A file a patch names in the checkout `root`; not one behind a link to another computer. */
async function readNamed(root: string, file: string): Promise<Buffer> {
  if (!(await staysOnThisComputer(file, root)))
    throw new Error('Network file paths are not allowed')
  return readFile(file)
}

/** A file the quick way can act on: modified in place, as Git tracks it. */
function plain(file: ParsedFile | undefined): file is ParsedFile {
  return file !== undefined && file.value.status === 'modified' && !file.value.previousPath
}

/**
 * Keeps or undoes one hunk, or a whole file, on the last read (see LastRead), or returns
 * undefined, having written nothing, for the full way to decide.
 */
async function quickReview(
  repoPath: string,
  threadId: string,
  version: string,
  filePath: string,
  hunkId: string | undefined,
  decision: DiffDecision,
  store: Store,
  onReject: ((rejected: RejectedFiles) => void) | undefined,
): Promise<SessionDiff | undefined> {
  const read = await lastRead(repoPath, threadId, version)
  const file = read?.diff.files.find((entry) => entry.value.path === filePath)
  if (!read || !plain(file)) return undefined
  const hunk = hunkId === undefined ? undefined : file.hunks.find((one) => one.value.id === hunkId)
  if (hunkId !== undefined && !hunk) return undefined
  const target = hunk ? hunkTarget(hunk.value.id) : fileTarget(file.targetId)

  if (decision === 'accept') {
    // Nothing is written: it counts only if those lines are on disk as the window shows them.
    const now = await readOneFile(read, threadId, store, filePath)
    const there = hunk
      ? now?.hunks.some((one) => one.value.id === hunk.value.id)
      : now?.targetId === file.targetId
    if (!now || !there) return undefined
    store.setDiffDecision(threadId, target, decision)
    withDecisions([now], threadId, store)
    return answerWith(threadId, read, filePath, now)
  }

  // The file as it is on disk now (the caller holds the chat's review lock): the patch written
  // is cut from this read, so its line numbers are where the lines are. One from the last read
  // could be off when lines above changed since, and git apply would then take the nearest
  // place where the same lines stand, which may be another copy of them.
  const now = await readOneFile(read, threadId, store, filePath)
  const fresh = hunk ? now?.hunks.find((one) => one.value.id === hunk.value.id) : undefined
  if (!now || (hunk ? !fresh : now.targetId !== file.targetId)) return undefined
  const absolute = path.join(read.root, ...filePath.split('/'))
  // git apply may still move a hunk if the file changed after that read: written only where
  // its lines stand exactly.
  if (!(await linesStandAt(read.root, absolute, fresh ? [fresh.value] : now.value.hunks)))
    return undefined
  try {
    await reject(repoPath, threadId, now, fresh?.patch ?? now.patch, target, store, onReject)
  } catch (error) {
    // Refused before anything was written: the full way reads afresh and says why.
    if (error instanceof ApplyRefusedError) return undefined
    throw error
  }
  store.setDiffDecision(threadId, target, decision)
  // Written: the answer says what is on disk now; when that one file can't be read, a full read.
  const after = await readOneFile(read, threadId, store, filePath).catch(() => undefined)
  if (after === undefined) return readSessionDiff(repoPath, threadId, store)
  return answerWith(threadId, read, filePath, after)
}

/** Parse the immutable trees captured for this refresh, including patches used by reject. */
export async function parseReviewFiles(
  repoPath: string,
  threadId: string,
  store: DecisionReader | undefined,
  base: string,
  commit: string,
  scope = '.',
  onlyPath?: string,
): Promise<ParsedFile[]> {
  const all = await changedFiles(repoPath, base, commit, scope)
  const files = onlyPath === undefined ? all : all.filter((file) => file.path === onlyPath)
  // Only a Review with decisions can reject a file and needs the payload that restores it.
  // The read-only workspace Review shows a binary change as a label, so Git summarizes it.
  const binary = store !== undefined
  const patches =
    files.length > 1
      ? await readReviewPatches(gitPatch, repoPath, base, commit, scope, binary)
      : new Map<string, string>()
  // Bound concurrent Git processes when several paths require the individual reader.
  const parsed: ParsedFile[] = []
  const batch = 8
  for (let offset = 0; offset < files.length; offset += batch) {
    parsed.push(...(await Promise.all(files.slice(offset, offset + batch).map(parseFile))))
  }

  async function parseFile(file: ChangedFile): Promise<ParsedFile> {
    const patch =
      patches.get(file.path) ??
      (await readFilePatch(gitPatch, repoPath, base, commit, file, binary))
    return parsedFile(file, patch)
  }

  if (store) withDecisions(parsed, threadId, store)
  return parsed
}

type ChangedFile = Awaited<ReturnType<typeof changedFiles>>[number]

/** One changed file of a read, from its patch. */
function parsedFile(file: ChangedFile, patch: string): ParsedFile {
  const hunks = parseHunks(file.path, patch, file.status === 'renamed')
  const targetId = digest(`file\0${file.path}\0${patch}`)
  const value: DiffFile = {
    path: file.path,
    ...(file.previousPath ? { previousPath: file.previousPath } : {}),
    status: file.status,
    binary: isBinaryPatch(patch),
    hunks: hunks.map((hunk) => hunk.value),
  }
  return { value, patch, targetId, hunks }
}

/** Marks the files and hunks of a read with the decisions the chat holds for them. */
function withDecisions(parsed: ParsedFile[], threadId: string, store: DecisionReader): void {
  const targets = parsed.flatMap((file) => [
    fileTarget(file.targetId),
    ...file.hunks.map((hunk) => hunkTarget(hunk.value.id)),
  ])
  const decisions = store.diffDecisions(threadId, targets)
  for (const file of parsed) {
    const decision = decisions.get(fileTarget(file.targetId))
    if (decision) file.value.decision = decision
    for (const hunk of file.value.hunks) {
      const decision = decisions.get(hunkTarget(hunk.id))
      if (decision) hunk.decision = decision
    }
  }
}

/** Only the header can say a file is binary; its own text may quote these markers. */
function isBinaryPatch(patch: string): boolean {
  const firstHunk = patch.indexOf('\n@@ ')
  return (firstHunk < 0 ? patch : patch.slice(0, firstHunk))
    .split('\n')
    .some((line) => line === 'GIT binary patch' || line.startsWith('Binary files '))
}

async function changedFiles(
  repoPath: string,
  base: string,
  commit: string,
  scope = '.',
): Promise<
  Array<{
    path: string
    previousPath?: string | undefined
    status: DiffFile['status']
  }>
> {
  const fields = (
    await git(repoPath, [
      'diff',
      '--name-status',
      '-z',
      '--find-renames',
      base,
      commit,
      '--',
      ...(scope === '.' ? [] : [`:(top,literal)${scope}`]),
    ])
  )
    .split('\0')
    .filter(Boolean)
  const files: Array<{
    path: string
    previousPath?: string | undefined
    status: DiffFile['status']
  }> = []

  for (let index = 0; index < fields.length;) {
    const code = fields[index++] ?? ''
    if (code.startsWith('R')) {
      const previousPath = fields[index++]
      const path = fields[index++]
      if (previousPath && path) files.push({ path, previousPath, status: 'renamed' })
      continue
    }
    const path = fields[index++]
    if (!path) continue
    const status = code.startsWith('A') ? 'added' : code.startsWith('D') ? 'deleted' : 'modified'
    files.push({ path, status })
  }
  return files
}

function parseHunks(filePath: string, patch: string, renamed: boolean): ParsedHunk[] {
  const lines = patch.split('\n')
  const starts = lines
    .map((line, index) => (line.startsWith('@@ ') ? index : -1))
    .filter((index) => index >= 0)
  const oldHeader = lines.find((line) => line.startsWith('--- '))
  const newHeader = lines.find((line) => line.startsWith('+++ '))
  if (!oldHeader || !newHeader) return []

  return starts.map((start, index) => {
    const end = starts[index + 1] ?? lines.length
    const rawLines = lines.slice(start, end)
    while (rawLines.at(-1) === '') rawLines.pop()
    const raw = `${rawLines.join('\n')}\n`
    const header = shownPatch(rawLines[0] ?? '')
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header)
    if (!match) throw new Error(`could not parse diff hunk: ${header}`)

    let oldLine = Number(match[1])
    let newLine = Number(match[3])
    const values: DiffLine[] = []
    for (const line of rawLines.slice(1)) {
      if (line === '\\ No newline at end of file') {
        const previous = values.at(-1)
        if (previous) previous.noNewlineAtEnd = true
      } else if (line.startsWith(' ')) {
        values.push({
          kind: 'context',
          oldLine: oldLine++,
          newLine: newLine++,
          text: shownPatch(line.slice(1)),
        })
      } else if (line.startsWith('+')) {
        values.push({ kind: 'addition', newLine: newLine++, text: shownPatch(line.slice(1)) })
      } else if (line.startsWith('-')) {
        values.push({ kind: 'deletion', oldLine: oldLine++, text: shownPatch(line.slice(1)) })
      }
    }

    const body = `${rawLines.slice(1).join('\n')}\n`
    const id = digest(`hunk\0${filePath}\0${match[1]}\0${body}`)
    const applyOldHeader = renamed ? `--- ${newHeader.slice(4)}` : oldHeader
    // This patch only ever undoes this one hunk. Reversing, git apply starts looking for the
    // lines at the header's OLD line (the base's): off when other hunks above changed the line
    // count, and it then takes the nearest place where the same lines stand, which can be
    // another copy of them. Its old line is set to where the lines are now, so the first place
    // tried is theirs.
    const applyRaw = raw.replace(/^@@ -\d+/, `@@ -${match[3]}`)
    return {
      value: {
        id,
        header,
        oldStart: Number(match[1]),
        oldLines: Number(match[2] ?? 1),
        newStart: Number(match[3]),
        newLines: Number(match[4] ?? 1),
        lines: values,
      },
      patch: `${applyOldHeader}\n${newHeader}\n${applyRaw}`,
    }
  })
}

/** Lines a patch would bring back hold letters it only has as U+FFFD: nothing was written. */
export class LostLettersError extends Error {
  constructor() {
    super('Some letters in these files can’t be put back as they were, so nothing was changed.')
    this.name = 'LostLettersError'
  }
}

/**
 * Reverse one provider or Git-generated patch without touching unrelated work. A turn's patch is
 * kept as text, in which a letter of a file that is not UTF-8 is lost: those lines are taken
 * from `before`, the commit that holds the files as they were before the turn.
 */
export async function reverseUnifiedDiff(
  repoPath: string,
  patch: string,
  before?: string,
): Promise<void> {
  return applyUnifiedDiff(repoPath, patch, { reverse: true, before: { commit: before } })
}

/** `patch` with the files' own bytes in the lines that lost some (see decodePatch). */
async function withOwnLetters(
  root: string,
  scope: string,
  patch: string,
  commit: string | undefined,
): Promise<string> {
  if (!patch.includes('\ufffd')) return patch
  const read = new Map<string, Promise<Buffer[]>>()
  const linesOf = (from: string, load: () => Promise<Buffer>) => {
    const lines =
      read.get(from) ??
      load().then(
        (bytes) => splitLines(bytes),
        () => [],
      )
    read.set(from, lines)
    return lines
  }
  /** The file's own line `at`, when it is the one the patch shows; the patch's line ending. */
  const own = async (file: string | undefined, old: boolean, at: number, line: string) => {
    if (file === undefined || (old && commit === undefined)) return undefined
    const plainLine = line.replace(/\r$/, '')
    // A path from the project folder or from the repository's top (see applyUnifiedDiff).
    for (const name of new Set([scope === '' ? file : `${scope}/${file}`, file])) {
      const lines = await linesOf(`${old}\0${name}`, () =>
        old
          ? runGitBytes(['cat-file', 'blob', `${commit}:${name}`], { cwd: root }).then(
              ({ stdout }) => stdout,
            )
          : readNamed(root, path.join(root, ...name.split('/'))),
      )
      const bytes = lines[at - 1]
      if (bytes && bytes.toString('utf8') === plainLine)
        return decodePatch(bytes) + line.slice(plainLine.length)
    }
    return undefined
  }

  const lines = patch.split('\n')
  let oldName: string | undefined
  let newName: string | undefined
  let oldAt = 0
  let newAt = 0
  let oldLeft = 0
  let newLeft = 0
  for (const [index, line] of lines.entries()) {
    const inHunk = oldLeft > 0 || newLeft > 0
    if (!inHunk) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (hunk) {
        oldAt = Number(hunk[1])
        newAt = Number(hunk[3])
        oldLeft = Number(hunk[2] ?? 1)
        newLeft = Number(hunk[4] ?? 1)
        continue
      }
      if (line.startsWith('--- ')) {
        oldName = patchedFile(line.slice(4))
        newName = undefined
      } else if (line.startsWith('+++ ')) newName = patchedFile(line.slice(4))
      // A header that counts too few lines: the rest of them can't be placed.
      else if (line.startsWith('-') && line.includes('\ufffd')) throw new LostLettersError()
      continue
    }
    const sign = line[0] ?? ' '
    if (line.includes('\ufffd')) {
      const text = line.slice(1)
      const exact =
        (sign === '+' ? undefined : await own(oldName, true, oldAt, text)) ??
        (sign === '-' ? undefined : await own(newName ?? oldName, false, newAt, text))
      if (exact !== undefined) lines[index] = `${sign}${exact}`
      // Every other line must stand in the file as it is, or git refuses the patch.
      else if (sign === '-') throw new LostLettersError()
    }
    if (sign !== '+' && sign !== '\\') {
      oldAt += 1
      oldLeft -= 1
    }
    if (sign !== '-' && sign !== '\\') {
      newAt += 1
      newLeft -= 1
    }
  }
  return lines.join('\n')
}

/** A file's lines, without their line endings. */
function splitLines(bytes: Buffer): Buffer[] {
  const lines: Buffer[] = []
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(10, start)
    const end = newline < 0 ? bytes.length : newline
    lines.push(bytes.subarray(start, end > start && bytes[end - 1] === 13 ? end - 1 : end))
    start = end + 1
  }
  return lines
}

/** Apply one provider or Git-generated patch, or reverse it, without touching unrelated work. */
async function applyUnifiedDiff(
  repoPath: string,
  patch: string,
  {
    reverse,
    keepEndings = false,
    before,
  }: {
    reverse: boolean
    keepEndings?: boolean
    /** The patch is text from the chat's log, not Git's own bytes (see withOwnLetters). */
    before?: { commit: string | undefined }
  },
): Promise<void> {
  const roots = new Set([gitPath(path.resolve(repoPath)), gitPath(await realpath(repoPath))])
  let insideContent = false
  let binary = false
  let missingMode = false
  // Lines the current hunk's header still counts.
  let oldLeft = 0
  let newLeft = 0
  const lines = patch.split('\n')
  // How many file paths the patch names, and how many of them were absolute
  // paths inside the project folder.
  const named = { paths: 0, inProject: 0 }
  const relative = lines
    .flatMap((line, index) => {
      if (line.startsWith('diff --git ')) {
        insideContent = false
        binary = false
        missingMode = true
        oldLeft = newLeft = 0
        return relativePatchPath(line, roots, named)
      }
      // Older imported Codex turns joined files with a blank line, which
      // `--recount` would read as one more context line of the previous hunk.
      // A blank line the hunk still counts is an empty context line, and a
      // binary patch needs its blank line.
      if (
        line === '' &&
        !binary &&
        oldLeft <= 0 &&
        newLeft <= 0 &&
        lines[index + 1]?.startsWith('diff --git ')
      )
        return []
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
      if (hunk) {
        insideContent = true
        oldLeft = Number(hunk[1] ?? 1)
        newLeft = Number(hunk[2] ?? 1)
      } else if (insideContent && !binary) {
        if (line === '' || line.startsWith(' ')) {
          oldLeft -= 1
          newLeft -= 1
        } else if (line.startsWith('-')) oldLeft -= 1
        else if (line.startsWith('+')) newLeft -= 1
      }
      if (line === 'GIT binary patch') insideContent = binary = true
      if (insideContent) return line
      if (line.startsWith('new file mode ') || line.startsWith('deleted file mode '))
        missingMode = false
      // Older imported Codex turns also left out a created or deleted file's
      // mode line, so Git read `/dev/null` as a path and moved the file there.
      if (missingMode && (line === '--- /dev/null' || line === '+++ /dev/null')) {
        missingMode = false
        return [line.startsWith('-') ? 'new file mode 100644' : 'deleted file mode 100644', line]
      }
      if (
        line.startsWith('--- ') ||
        line.startsWith('+++ ') ||
        line.startsWith('rename from ') ||
        line.startsWith('rename to ') ||
        line.startsWith('copy from ') ||
        line.startsWith('copy to ') ||
        line.startsWith('Binary files ')
      ) {
        return relativePatchPath(line, roots, named)
      }
      return line
    })
    .join('\n')

  // Git's own line-ending settings first turn the file into the repository's form and then write
  // it out in the checkout's: with Git for Windows' default (core.autocrlf true) every line of
  // a file an agent wrote with LF came back as CRLF. Tried first without that conversion, so
  // what was not undone stays byte for byte; a checkout that needs it (CRLF on disk, LF in the
  // repository) does not apply that way and is tried again as Git would by default.
  const root = canonicalCheckoutRoot(repoPath)
  const scope = gitPath(path.relative(root, realpathSync(repoPath)))
  const input = encodePatch(
    before ? await withOwnLetters(root, scope, relative, before.commit) : relative,
  )
  let config: string[] = []
  const apply = (extra: readonly string[]) =>
    runGit(
      [
        ...config,
        'apply',
        ...(reverse ? ['--reverse'] : []),
        '--binary',
        '--recount',
        '--whitespace=nowarn',
        ...extra,
        '-',
      ],
      // Untranslated, so the checks below can read Git's verbose lines.
      { cwd: repoPath, env: { LC_ALL: 'C' }, timeoutMs: 30_000, input },
    ).then(
      ({ stderr }) => ({ code: 0, stderr }),
      (error: unknown) => {
        if (error instanceof GitError && typeof error.code === 'number')
          return { code: error.code, stderr: error.stderr }
        throw error
      },
    )
  // Git's own reason stays out of the message the user sees, but goes along as the
  // cause, so a log or a failed test says which file and line did not apply.
  const failure = (result: { code: number | null; stderr: string }) =>
    new ApplyRefusedError(new Error(result.stderr.trim() || `git apply exited with ${result.code}`))

  // In a subfolder, Git reads a Git patch's paths from the repository root and
  // skips, without failing, every file outside the folder. Checkpoint diffs and
  // imported Codex turns name files from the project folder instead, so check
  // which reading applies before changing anything.
  let extra: string[] = []
  // Absolute paths in the project folder say which reading is meant; relative ones
  // can match files from either, so they are checked first.
  if (scope !== '' && named.paths > 0 && named.inProject === named.paths)
    extra = [`--directory=${scope}`]
  else if (scope !== '') {
    const applies = (result: { code: number | null; stderr: string }) =>
      result.code === 0 && !/^Skipped patch /m.test(result.stderr)
    const fromRoot = await apply(['--check', '--verbose'])
    if (!applies(fromRoot)) {
      const fromFolder = [`--directory=${scope}`]
      if (applies(await apply(['--check', '--verbose', ...fromFolder]))) extra = fromFolder
      // A patch that also edited files outside the folder still reverses the
      // ones inside it, as before.
      else if (fromRoot.code !== 0 || !/^Checking patch /m.test(fromRoot.stderr))
        throw failure(fromRoot)
    }
  }
  if (keepEndings) {
    config = ['-c', 'core.autocrlf=false']
    const kept = await apply(extra)
    config = []
    if (kept.code === 0) return
  }
  const result = await apply(extra)
  if (result.code !== 0) throw failure(result)
}

function gitPath(value: string): string {
  const normalized = value.replaceAll('\\', '/')
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

function relativePatchPath(
  line: string,
  roots: ReadonlySet<string>,
  named: { paths: number; inProject: number },
): string {
  const relative = (value: string): string => {
    if (/^"?(?:[ab]\/)?\/dev\/null"?$/.test(value)) return value
    named.paths += 1
    const quoted = value.startsWith('"')
    const start = quoted ? '"' : ''
    for (const root of roots) {
      if (root === '/' || /^[A-Za-z]:$/.test(root)) continue
      const spellings = quoted
        ? [quoteGitPathContent(root), quoteGitPathContent(root, false)]
        : [root]
      for (const spelling of spellings) {
        for (const prefix of ['a/', 'b/', '']) {
          const absolute = `${start}${prefix}${spelling}/`
          if (value.startsWith(absolute)) {
            named.inProject += 1
            return `${start}${prefix}${value.slice(absolute.length)}`
          }
        }
      }
    }
    return value
  }
  const diff = /^diff --git ("(?:\\.|[^"\\])*"|a\/.*?) ("(?:\\.|[^"\\])*"|b\/.*)$/.exec(line)
  if (diff) return `diff --git ${relative(diff[1]!)} ${relative(diff[2]!)}`
  const binary = /^Binary files (.+) and (.+) differ$/.exec(line)
  if (binary) return `Binary files ${relative(binary[1]!)} and ${relative(binary[2]!)} differ`
  const header = /^(--- |\+\+\+ |rename from |rename to |copy from |copy to )(.*)$/.exec(line)
  if (header) return `${header[1]}${relative(header[2]!)}`
  return line
}

function quoteGitPathContent(value: string, quoteUnicode = true): string {
  const codes = new Map([
    ['\\', '\\\\'],
    ['"', '\\"'],
    ['\t', '\\t'],
    ['\n', '\\n'],
    ['\r', '\\r'],
    ['\b', '\\b'],
    ['\f', '\\f'],
    ['\v', '\\v'],
  ])
  const escaped = value.replace(/[\\"\t\n\r\b\f\v]/g, (character) => codes.get(character)!)
  if (!quoteUnicode) return escaped
  return escaped.replace(/[^\x20-\x7e]/gu, (character) =>
    [...Buffer.from(character)].map((byte) => `\\${byte.toString(8).padStart(3, '0')}`).join(''),
  )
}

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    return (await runGit(args, { cwd })).stdout
  } catch (error) {
    throw gitFailure(error)
  }
}

/** `git` for a patch: the files' own bytes stay in it (see decodePatch). */
async function gitPatch(cwd: string, args: string[]): Promise<string> {
  try {
    return decodePatch((await runGitBytes(args, { cwd })).stdout)
  } catch (error) {
    throw gitFailure(error)
  }
}

function gitFailure(error: unknown): Error {
  const said = error instanceof GitError ? error.stderr.trim() : ''
  return new Error(said || (error instanceof Error ? error.message : String(error)))
}

function digest(value: string): string {
  return createHash('sha256').update(encodePatch(value)).digest('base64url').slice(0, 22)
}

function hunkTarget(id: string): string {
  return `hunk:${id}`
}

function fileTarget(id: string): string {
  return `file:${id}`
}
