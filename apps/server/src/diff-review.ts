import type { DiffDecision, DiffFile, DiffHunk, DiffLine, SessionDiff } from '@harness/contracts'
import { createHash, randomUUID } from 'node:crypto'
import { GitError, runGit, runGitBytes } from '@harness/proc/git'
import { staysOnThisComputer } from '@harness/proc/network-links'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { checkpointScope, snapshotBase, takeSnapshot } from './checkpoint.js'
import { indexTrustsWorkingTree } from './checkpoint-index.js'
import { canonicalCheckoutRoot } from './checkout-access.js'
import { decodePatch, encodePatch, shownPatch } from './patch-bytes.js'
import { patchedFile, unquoteGitPath } from './restore-scope.js'
import { readFilePatch, readReviewPatches, readWorkingFilePatch } from './review-patches.js'
import type { Store } from './store.js'

type ParsedHunk = { value: DiffHunk; patch: string; raw: string }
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
    await reject(repoPath, threadId, file, hunk.patch, target, store, onReject, hunk)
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

/**
 * The changes of `parts`' files as a patch to stage, without the hunks left out of each.
 * Undefined when one of those hunks isn't there any more, or nothing of a file would be left.
 */
export async function patchWithout(
  repoPath: string,
  parts: readonly { path: string; hunks: readonly string[] }[],
): Promise<Buffer | undefined> {
  const diff = await parseDiff(repoPath, `workspace-${digest(repoPath)}`)
  let patch = ''
  for (const part of parts) {
    const file = diff.files.find((entry) => entry.value.path === part.path)
    if (!file || file.value.status !== 'modified' || file.value.binary) return undefined
    const left = new Set(part.hunks)
    // Git looks for a hunk's lines first where its header says they come to stand: each hunk
    // left out above it moves that place by the lines it would have added or removed.
    let shift = 0
    let taken = ''
    for (const { value, raw } of file.hunks) {
      if (left.delete(value.id)) shift += value.newLines - value.oldLines
      else taken += raw.replace(/^(@@ -\S+ \+)\d+/, (_all, to) => `${to}${value.newStart - shift}`)
    }
    if (left.size > 0 || !taken) return undefined
    const header = file.patch.slice(0, file.patch.indexOf('\n@@ ')).split('\n')
    // A change of its permissions stays with what was left out.
    patch += `${header.filter((line) => !/^(?:(?:old|new) mode|index) /.test(line)).join('\n')}\n${taken}`
  }
  return encodePatch(patch)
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

/** One index entry a reject changed: its mode/blob before and after (null: absent from index). */
type IndexBlob = { mode: string; oid: string }
type IndexBytes = { path: string; before: IndexBlob | null; after: IndexBlob | null }

/** What one reject took out: the files it wrote, as they were, and the decision it replaced. */
export type RejectedFiles = {
  target: string
  previous: DiffDecision | undefined
  files: FileBytes[]
  /** Exact index entries before/after reject when the index was also updated. */
  index?: IndexBytes[]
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
  rejectedHunk?: ParsedHunk,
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
  const [before, beforeIndex, head] = await Promise.all([
    keep ? Promise.all(absolute.map(readBytes)) : Promise.resolve([]),
    readIndexEntries(root, paths),
    headOf(root),
  ])
  const shouldSyncIndex =
    beforeIndex !== undefined && (await indexDiffersFromHead(root, head, paths, beforeIndex))
  const exactIndexMatch = shouldSyncIndex && (await indexMatchesWorking(root, paths))
  await reversePatch(repoPath, patch, { keepEndings: true })
  // Written. Nothing after this may throw: the change is on disk, so the decision is recorded and
  // the answer read from the disk. Only what puts it back can be lost (then there is no Put back).
  let indexChange: { index: IndexBytes[] } | undefined
  if (shouldSyncIndex) {
    indexChange = await syncRejectedIndex(
      repoPath,
      root,
      head,
      file,
      paths,
      beforeIndex,
      exactIndexMatch,
      rejectedHunk,
    )
  }
  if (!onReject || !keep) return
  const after = await readAfterWrite(absolute, () => linked())
  if (!after) return
  const files = absolute.map((one, i) => ({ path: one, before: before[i]!, after: after[i]! }))
  const size = files.reduce(
    (sum, one) => sum + (one.before?.length ?? 0) + (one.after?.length ?? 0),
    0,
  )
  if (size <= UNDO_BYTES)
    onReject({
      target,
      previous: store.diffDecision(threadId, target),
      files,
      ...indexChange,
    })
}

async function readIndexEntries(
  root: string,
  paths: readonly string[],
): Promise<Map<string, IndexBlob | null> | undefined> {
  if (paths.length === 0) return new Map()
  try {
    const { stdout } = await runGit(
      ['ls-files', '--stage', '-z', '--', ...paths.map((one) => `:(top,literal)${one}`)],
      { cwd: root },
    )
    const entries = new Map<string, IndexBlob | null>(paths.map((one) => [one, null]))
    for (const record of stdout.split('\0')) {
      if (!record) continue
      const tab = record.indexOf('\t')
      if (tab < 0) continue
      const [mode, oid, stage] = record.slice(0, tab).split(' ')
      const file = record.slice(tab + 1)
      if (stage !== '0') return undefined // Never change a conflicted index.
      if (mode && oid) entries.set(file, { mode, oid })
    }
    return entries
  } catch {
    return undefined
  }
}

async function indexDiffersFromHead(
  root: string,
  head: string | undefined,
  paths: readonly string[],
  entries: ReadonlyMap<string, IndexBlob | null>,
): Promise<boolean> {
  if (!head) return [...entries.values()].some((entry) => entry !== null)
  try {
    const { stdout } = await runGit(
      [
        'diff',
        '--cached',
        '--name-only',
        '-z',
        '--',
        ...paths.map((one) => `:(top,literal)${one}`),
      ],
      { cwd: root },
    )
    return stdout.split('\0').some(Boolean)
  } catch {
    return false
  }
}

/** True when the index entries for `paths` match the working tree with no assume-unchanged/skip-worktree flags. */
async function indexMatchesWorking(root: string, paths: readonly string[]): Promise<boolean> {
  if (paths.length === 0) return false
  try {
    const pathspecs = paths.flatMap((one) => [
      `:(top,literal)${one}`,
      `:(top,literal,exclude)${one}/`,
    ])
    const [diffResult, lsResult] = await Promise.all([
      runGit(['diff', '--no-ext-diff', '--no-textconv', '--raw', '-z', '--', ...pathspecs], {
        cwd: root,
      }),
      runGit(['ls-files', '-v', '-z', '--', ...pathspecs], { cwd: root }),
    ])
    if (diffResult.stdout !== '') return false
    for (const record of lsResult.stdout.split('\0')) {
      if (!record) continue
      if (!record.startsWith('H ')) return false
    }
    return true
  } catch {
    return false
  }
}

function sameIndexBlob(a: IndexBlob | null, b: IndexBlob | null): boolean {
  if (a === null || b === null) return a === b
  return a.mode === b.mode && a.oid === b.oid
}

type PatchEdit = {
  /** 1-based line position in the base (HEAD) file where this edit starts. */
  oldStart: number
  /** 1-based line position in the target (index/working) file where this edit starts. */
  newStart: number
  deleted: string[]
  added: string[]
}

/**
 * Extracts atomic HEAD-anchored edits from one or more unified diff hunks.
 * Each line string preserves its trailing `\n` unless marked with `\ No newline at end of file`,
 * and preserves non-UTF-8 bytes via `decodePatch` surrogate-escaping.
 */
function parsePatchEdits(text: string): PatchEdit[] {
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n')
  const edits: PatchEdit[] = []
  for (let i = 0; i < lines.length; i++) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]!)
    if (!header) continue
    let oldRemaining = Number(header[2] ?? 1)
    let newRemaining = Number(header[4] ?? 1)
    let oldLine = Number(header[1]) + (oldRemaining === 0 ? 1 : 0)
    let newLine = Number(header[3]) + (newRemaining === 0 ? 1 : 0)
    let current: PatchEdit | undefined
    while (i + 1 < lines.length && (oldRemaining > 0 || newRemaining > 0)) {
      const line = lines[i + 1]!
      const kind = line[0] ?? ' '
      if (kind !== ' ' && kind !== '+' && kind !== '-') {
        if (line !== '\\ No newline at end of file') break
        i++
        continue
      }
      i++
      if (kind === ' ') current = undefined
      else {
        if (!current) {
          current = { oldStart: oldLine, newStart: newLine, deleted: [], added: [] }
          edits.push(current)
        }
        const target = kind === '-' ? current.deleted : current.added
        const ending = lines[i + 1] === '\\ No newline at end of file' ? '' : '\n'
        target.push(line.slice(1) + ending)
      }
      if (kind !== '+') {
        oldLine++
        oldRemaining--
      }
      if (kind !== '-') {
        newLine++
        newRemaining--
      }
    }
  }
  return edits
}

function samePatchEdit(a: PatchEdit, b: PatchEdit): boolean {
  return (
    a.oldStart === b.oldStart &&
    a.deleted.length === b.deleted.length &&
    a.added.length === b.added.length &&
    a.deleted.every((line, i) => line === b.deleted[i]) &&
    a.added.every((line, i) => line === b.added[i])
  )
}

function parseModeChange(patch: string): { oldMode: string; newMode: string } | undefined {
  const headerEnd = patch.indexOf('\n@@ ')
  const header = headerEnd < 0 ? patch : patch.slice(0, headerEnd)
  const oldMode = /^old mode (\d+)$/m.exec(header)?.[1]
  const newMode = /^new mode (\d+)$/m.exec(header)?.[1]
  return oldMode && newMode ? { oldMode, newMode } : undefined
}

async function readBlobBytes(root: string, oid: string): Promise<Buffer | undefined> {
  try {
    return (await runGitBytes(['cat-file', 'blob', oid], { cwd: root })).stdout
  } catch {
    return undefined
  }
}

/**
 * Reverses only those staged edits in `:file.path` whose HEAD-anchored coordinates and exact
 * bytes match the rejected working-tree edit(s). Never uses fuzzy line-offset matching and
 * never overwrites staged-only content.
 */
async function reverseMatchedStagedEdits(
  root: string,
  head: string | undefined,
  file: ParsedFile,
  beforeBlob: IndexBlob,
  rejectedHunk: ParsedHunk | undefined,
): Promise<void> {
  const base = head ?? (await snapshotBase(root)).tree
  const patchPaths = file.value.previousPath
    ? [file.value.previousPath, file.value.path]
    : [file.value.path]
  const stagedPatch = await gitPatch(root, [
    'diff',
    '--cached',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--find-renames',
    '--unified=3',
    base,
    '--',
    ...patchPaths.flatMap((name) => [`:(top,literal)${name}`, `:(top,literal,exclude)${name}/`]),
  ])
  if (!stagedPatch || isBinaryPatch(stagedPatch)) return
  const headerEnd = stagedPatch.indexOf('\n@@ ')
  const stagedHeader = headerEnd < 0 ? stagedPatch : stagedPatch.slice(0, headerEnd)
  if (/^(?:new|deleted) file mode /m.test(stagedHeader)) return
  if (file.value.status === 'renamed') {
    const renameFrom = /^rename from (.+)$/m.exec(stagedHeader)?.[1]
    const renameTo = /^rename to (.+)$/m.exec(stagedHeader)?.[1]
    if (
      !renameFrom ||
      !renameTo ||
      unquoteGitPath(renameFrom) !== file.value.previousPath ||
      unquoteGitPath(renameTo) !== file.value.path
    )
      return
  } else if (/^rename (?:from|to) /m.test(stagedHeader)) {
    return
  }

  const stagedEdits = parsePatchEdits(stagedPatch)
  const rejectedEdits = parsePatchEdits(rejectedHunk ? rejectedHunk.raw : file.patch)
  const matched = stagedEdits.filter((sEdit) =>
    rejectedEdits.some((wEdit) => samePatchEdit(sEdit, wEdit)),
  )

  let nextMode = beforeBlob.mode
  if (!rejectedHunk && file.value.status === 'modified') {
    const stagedMode = parseModeChange(stagedPatch)
    const fileMode = parseModeChange(file.patch)
    if (
      stagedMode &&
      fileMode &&
      stagedMode.oldMode === fileMode.oldMode &&
      stagedMode.newMode === fileMode.newMode &&
      beforeBlob.mode === stagedMode.newMode
    ) {
      nextMode = stagedMode.oldMode
    }
  }
  if (!matched.length) {
    if (nextMode !== beforeBlob.mode)
      await setIndexEntry(root, file.value.path, nextMode, beforeBlob.oid)
    return
  }
  const beforeBytes = await readBlobBytes(root, beforeBlob.oid)
  if (!beforeBytes) return
  const indexLines = splitLines(beforeBytes, 'keep')
  // Verify every matched edit against exact index line coordinates before mutating anything.
  matched.sort((a, b) => a.newStart - b.newStart)
  let cursor = 0
  const nextParts: Buffer[] = []
  for (const edit of matched) {
    const start = edit.newStart - 1
    if (start < cursor || start + edit.added.length > indexLines.length) return
    for (let i = 0; i < edit.added.length; i += 1) {
      if (!indexLines[start + i]!.equals(encodePatch(edit.added[i]!))) return
    }
    for (let i = cursor; i < start; i += 1) nextParts.push(indexLines[i]!)
    for (const deletedLine of edit.deleted) nextParts.push(encodePatch(deletedLine))
    cursor = start + edit.added.length
  }
  for (let i = cursor; i < indexLines.length; i += 1) nextParts.push(indexLines[i]!)
  await writeIndexBlob(root, file.value.path, nextMode, Buffer.concat(nextParts))
}

async function writeIndexBlob(root: string, file: string, mode: string, input: Buffer) {
  const { stdout } = await runGit(['hash-object', '-w', '--stdin'], { cwd: root, input })
  const oid = stdout.trim()
  if (oid) await setIndexEntry(root, file, mode, oid)
}

async function setIndexEntry(root: string, file: string, mode: string, oid: string) {
  await runGit(['update-index', '-z', '--index-info'], {
    cwd: root,
    input: `${mode} ${oid} 0\t${file}\0`,
  })
}

/**
 * Reverse the rejected lines in the Git index too when those paths have staged changes,
 * without blindly staging unrelated unstaged edits or destroying staged-only content.
 */
async function syncRejectedIndex(
  repoPath: string,
  root: string,
  head: string | undefined,
  file: ParsedFile,
  paths: readonly string[],
  beforeEntries: ReadonlyMap<string, IndexBlob | null>,
  exactIndexMatch: boolean,
  rejectedHunk: ParsedHunk | undefined,
): Promise<{ index: IndexBytes[] } | undefined> {
  try {
    if (
      exactIndexMatch &&
      (!rejectedHunk || file.value.status === 'added' || file.value.status === 'deleted')
    ) {
      // Index matches the pre-reject working tree exactly: reversing the full file patch
      // in the index cannot lose staged-only data or hit a mismatched hunk.
      await reversePatch(repoPath, file.patch, {
        keepEndings: true,
        cached: true,
      })
    } else if (
      !file.value.binary &&
      (file.value.status === 'modified' ||
        (file.value.status === 'renamed' && rejectedHunk !== undefined))
    ) {
      const beforeBlob = beforeEntries.get(file.value.path) ?? null
      if (beforeBlob) {
        await reverseMatchedStagedEdits(root, head, file, beforeBlob, rejectedHunk)
      }
    }
    // For added/deleted/renamed/binary files where the index differs from the pre-reject working
    // tree, the index holds staged-only state that differs from what was rejected: leave it intact.
  } catch {
    // Never fail a completed working-tree reject over an index sync error.
  }
  const afterIndex = await readIndexEntries(root, paths)
  if (!afterIndex) return undefined
  const index = paths.map((path) => ({
    path,
    before: beforeEntries.get(path) ?? null,
    after: afterIndex.get(path) ?? null,
  }))
  return index.some(({ before, after }) => !sameIndexBlob(before, after)) ? { index } : undefined
}

async function restoreRejectedIndex(root: string, rejected: RejectedFiles): Promise<void> {
  if (!rejected.index || rejected.index.length === 0) return
  const paths = rejected.index.map((entry) => entry.path)
  const current = await readIndexEntries(root, paths)
  if (!current) return
  const matchesAfter = rejected.index.every((entry) =>
    sameIndexBlob(current.get(entry.path) ?? null, entry.after),
  )
  if (matchesAfter) {
    const toRemove: string[] = []
    const toRestore: string[] = []
    for (const entry of rejected.index) {
      if (entry.before === null) toRemove.push(entry.path)
      else {
        const exists = await runGit(['cat-file', '-e', entry.before.oid], { cwd: root }).then(
          () => true,
          () => false,
        )
        if (!exists) return
        toRestore.push(`${entry.before.mode} ${entry.before.oid} 0\t${entry.path}`)
      }
    }
    if (toRemove.length > 0) {
      await runGit(['update-index', '--force-remove', '-z', '--stdin'], {
        cwd: root,
        input: `${toRemove.join('\0')}\0`,
      })
    }
    if (toRestore.length > 0) {
      await runGit(['update-index', '-z', '--index-info'], {
        cwd: root,
        input: `${toRestore.join('\0')}\0`,
      })
    }
    return
  }
  // Out-of-order Put back for a single modified file whose index blob changed elsewhere:
  // use exact context-verified putBackBytes rather than fuzzy git apply --cached.
  if (rejected.index.length !== 1) return
  const { path: file, before, after } = rejected.index[0]!
  const now = current.get(file)
  if (!before || !after || !now || now.mode !== after.mode) return
  const [beforeBytes, afterBytes, nowBytes] = await Promise.all([
    readBlobBytes(root, before.oid),
    readBlobBytes(root, after.oid),
    readBlobBytes(root, now.oid),
  ])
  if (!beforeBytes || !afterBytes || !nowBytes) return
  const restored = putBackBytes({ path: file, before: beforeBytes, after: afterBytes }, nowBytes)
  if (restored) await writeIndexBlob(root, file, before.mode, restored)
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
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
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
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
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
  await restoreRejectedIndex(root, rejected).catch(() => undefined)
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
  // Git's top-level literal pathspecs use '/' even on Windows, and match Git's Unicode form on macOS.
  const { scope } = await checkpointScope(repoPath, root)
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
  const { scope } = await checkpointScope(repoPath, read.root)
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

  // The file as it is on disk now (the caller holds the chat's review lock): the patch written
  // is cut from this read, so its line numbers are where the lines are. One from the last read
  // could be off when lines above changed since, and git apply would then take the nearest
  // place where the same lines stand, which may be another copy of them.
  const now = await readOneFile(read, threadId, store, filePath)
  const fresh = hunk ? now?.hunks.find((one) => one.value.id === hunk.value.id) : undefined
  if (!now || (hunk ? !fresh : now.targetId !== file.targetId)) return undefined
  if (decision === 'accept') {
    store.setDiffDecision(threadId, target, decision)
    withDecisions([now], threadId, store)
    return answerWith(threadId, read, filePath, now)
  }
  const absolute = path.join(read.root, ...filePath.split('/'))
  // git apply may still move a hunk if the file changed after that read: written only where
  // its lines stand exactly.
  if (!(await linesStandAt(read.root, absolute, fresh ? [fresh.value] : now.value.hunks)))
    return undefined
  try {
    await reject(repoPath, threadId, now, fresh?.patch ?? now.patch, target, store, onReject, fresh)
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
      raw,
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

/** An Undo that could not write a file, such as one another program has open. */
export class UndoStoppedError extends Error {
  /** `left`: the files that could not be put back as they were before the Undo either. */
  constructor(left: readonly string[], cause: unknown) {
    super(
      left.length === 0
        ? cause instanceof GitError && cause.timedOut
          ? 'This took too long, so nothing was changed. Try again.'
          : 'A file could not be written, so nothing was changed. Close it in other programs and try again.'
        : `Undo stopped part-way and could not put these files back: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ', …' : ''}.`,
      { cause },
    )
    this.name = 'UndoStoppedError'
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
): Promise<ReversedFile[] | undefined> {
  let watched: WatchedFiles | undefined
  await reversePatch(repoPath, patch, {
    before: { commit: before },
    beforeWrite: async (...named) => {
      watched = await watchFiles(...named)
    },
  })
  return watched && whatChanged(watched)
}

/** A file an Undo of a turn's patch wrote: as it was before and as the Undo left it. */
export type ReversedFile = {
  /** From the repository's top. */
  path: string
  before: StagedFile | null
  after: StagedFile | null
}
type WatchedFiles = { root: string; files: { path: string; before: StagedFile | null }[] }

/**
 * The files a patch names, as they stand before it is reversed. Undefined where putting them
 * back exactly can't be promised: then the Undo has no way back, and says so by offering none.
 */
async function watchFiles(
  root: string,
  scope: string,
  sections: readonly ParsedPatchSection[],
): Promise<WatchedFiles | undefined> {
  const named = sections.map(sectionPaths)
  if (named.length === 0 || named.some((paths) => paths.length === 0)) return undefined
  // Paths from the project folder or from the repository's top (see reversePatch): both are
  // looked at, and only the files that really changed are kept.
  const paths = [
    ...new Set(named.flat().flatMap((one) => (scope === '' ? [one] : [one, `${scope}/${one}`]))),
  ]
  if (!paths.every(isSafeRelativePath)) return undefined
  // A rename that only changes the case names one file twice where the disk ignores case.
  if (new Set(paths.map((one) => one.normalize('NFC').toLowerCase())).size < paths.length)
    return undefined
  const files: WatchedFiles['files'] = []
  let size = 0
  for (const one of paths) {
    const before = await readPlainFile(root, one)
    if (before === undefined) return undefined
    size += before?.bytes.length ?? 0
    if (size > UNDO_BYTES) return undefined
    files.push({ path: one, before })
  }
  return { root, files }
}

/** A file of the checkout, null when there is none; undefined for a link, a folder or no answer. */
async function readPlainFile(root: string, rel: string): Promise<StagedFile | null | undefined> {
  const file = path.join(root, ...rel.split('/'))
  try {
    if ((await throughLink(root, file)) || !(await staysInside(root, file))) return undefined
    const entry = await readStagedEntry(file)
    return entry === null || (entry !== 'unsupported' && entry.kind === 'file') ? entry : undefined
  } catch {
    return undefined
  }
}

/** What an Undo changed of the files watched, or undefined when it can't be put back. */
async function whatChanged({ root, files }: WatchedFiles): Promise<ReversedFile[] | undefined> {
  const changed: ReversedFile[] = []
  let size = 0
  for (const { path: rel, before } of files) {
    const after = await readPlainFile(root, rel)
    if (after === undefined) return undefined
    size += (before?.bytes.length ?? 0) + (after?.bytes.length ?? 0)
    if (size > UNDO_BYTES) return undefined
    if (!sameStagedEntry(before, after)) changed.push({ path: rel, before, after })
  }
  return changed.length > 0 ? changed : undefined
}

/** Files an Undo wrote changed since, so it can't be put back: nothing was written. */
export class StaleUndoError extends Error {
  constructor() {
    super('These files changed since the undo, so nothing was put back.')
    this.name = 'StaleUndoError'
  }
}

/**
 * Puts back what the Undo of a turn's patch took out, as long as the lines it wrote still stand
 * as it left them (other lines may have changed, see putBackBytes); otherwise writes nothing.
 */
export async function restoreReversedFiles(
  repoPath: string,
  reversed: readonly ReversedFile[],
): Promise<void> {
  const root = canonicalCheckoutRoot(repoPath)
  const original = new Map<string, StagedEntry>()
  const final = new Map<string, StagedEntry>()
  for (const { path: rel, before, after } of reversed) {
    const now = await readPlainFile(root, rel)
    if (now === undefined) throw new StaleUndoError()
    const bytes = putBackBytes(
      { path: rel, before: before?.bytes ?? null, after: after?.bytes ?? null },
      now?.bytes ?? null,
    )
    if (bytes === undefined) throw new StaleUndoError()
    const mode = (before?.mode === after?.mode ? now?.mode : before?.mode) ?? 0o644
    original.set(rel, now)
    final.set(rel, bytes === null ? null : { kind: 'file', bytes, mode })
  }
  const paths = [...original.keys()]
  const deleting = new Set(paths.filter((rel) => final.get(rel) === null && original.get(rel)))
  const begun = new Set<string>()
  try {
    await writeReversed(root, paths, deleting, { original, final }, begun)
  } catch (error) {
    const left = await putBackOriginals(root, paths, { original, final }, begun)
    throw new UndoStoppedError(left, error)
  }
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

/** Index comparisons need exact line endings. Recovering a patch's lost letters only needs the text. */
function splitLines(bytes: Buffer, endings: 'strip' | 'keep' = 'strip'): Buffer[] {
  const lines: Buffer[] = []
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(10, start)
    const next = newline < 0 ? bytes.length : newline + 1
    let end = next
    if (endings === 'strip') {
      if (newline >= 0) end--
      if (end > start && bytes[end - 1] === 13) end--
    }
    lines.push(bytes.subarray(start, end))
    start = next
  }
  return lines
}

type ApplyResult = { code: number; stderr: string }

/** Use the same Git options in the checkout, the index and the temporary folder. */
async function runReverse(
  cwd: string,
  input: Buffer,
  extra: readonly string[],
  autocrlf?: string,
  ceiling?: string,
): Promise<ApplyResult> {
  const args = [
    ...(autocrlf === undefined ? [] : ['-c', `core.autocrlf=${autocrlf}`]),
    'apply',
    '--reverse',
    '--binary',
    '--recount',
    '--whitespace=nowarn',
    ...extra,
    '-',
  ]
  // Keep the messages in English so the subfolder check can read Git's verbose output.
  const env = { LC_ALL: 'C', ...(ceiling && { GIT_CEILING_DIRECTORIES: ceiling }) }
  try {
    // Cut off by its silence: only then has Git ended for sure, and writes nothing more.
    const { stderr } = await runGit(args, { cwd, env, quietMs: 30_000, input })
    return { code: 0, stderr }
  } catch (error) {
    if (error instanceof GitError && typeof error.code === 'number')
      return { code: error.code, stderr: error.stderr }
    throw error
  }
}

// Keep Git's message in the cause for logs without exposing it in the UI.
function applyFailure({ code, stderr }: ApplyResult) {
  return new ApplyRefusedError(new Error(stderr.trim() || `git apply exited with ${code}`))
}

/** Reverse one provider or Git-generated patch without touching unrelated work. */
async function reversePatch(
  repoPath: string,
  patch: string,
  {
    keepEndings = false,
    cached = false,
    before,
    beforeWrite,
  }: {
    keepEndings?: boolean
    cached?: boolean
    /** The patch is text from the chat's log, not Git's own bytes (see withOwnLetters). */
    before?: { commit: string | undefined }
    /** Called with the files the patch names before any of them is written. */
    beforeWrite?: (
      root: string,
      scope: string,
      sections: readonly ParsedPatchSection[],
    ) => Promise<void>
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
  const { scope: rawScope } = await checkpointScope(repoPath, root)
  const scope = rawScope === '.' ? '' : rawScope
  const resolvedPatch = before
    ? await withOwnLetters(root, scope, relative, before.commit)
    : relative

  // `git apply --reverse` applies multi-section patches with overlapping paths (such as a rename
  // followed by an edit, an empty create followed by a fill, or a create followed by a rename) in
  // forward order, exiting 0 while corrupting files. Preflight and reverse overlapping sections
  // newest-first in an isolated staging folder before writing anything to the checkout.
  const sections = splitPatchSections(resolvedPatch)
  await beforeWrite?.(root, scope, sections)
  if (needsSequentialReverse(sections)) {
    if (cached)
      refuse('Refusing to reverse a patch with multiple overlapping sections in the index.')
    await reverseSectionsAtomically(root, scope, named, sections, keepEndings)
    return
  }

  const input = encodePatch(resolvedPatch)
  const apply = (extra: readonly string[], autocrlf?: string) =>
    runReverse(repoPath, input, cached ? ['--cached', ...extra] : extra, autocrlf)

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
    const applies = (result: ApplyResult) =>
      result.code === 0 && !/^Skipped patch /m.test(result.stderr)
    const fromRoot = await apply(['--check', '--verbose'])
    if (!applies(fromRoot)) {
      const fromFolder = [`--directory=${scope}`]
      if (applies(await apply(['--check', '--verbose', ...fromFolder]))) extra = fromFolder
      // A patch that also edited files outside the folder still reverses the
      // ones inside it, as before.
      else if (fromRoot.code !== 0 || !/^Checking patch /m.test(fromRoot.stderr))
        throw applyFailure(fromRoot)
    }
  }
  const write = async () => {
    if (keepEndings && (await apply(extra, 'false')).code === 0) return
    const result = await apply(extra)
    if (result.code !== 0) throw applyFailure(result)
  }
  if (cached) return write()
  const prefix = extra.length > 0 ? scope : ''
  await refuseFilledFolders(root, prefix, sections)
  // Git takes away every file of the patch before it writes the first one. Cut off, or stopped by
  // a file it cannot write, it leaves the rest gone, or all of it done and nobody told so.
  const original = await readOriginals(root, scope, prefix, sections)
  try {
    await write()
  } catch (error) {
    if (error instanceof ApplyRefusedError && (await standsAsRead(root, original))) throw error
    // Git may have touched any of them, and what it left is what stands there now.
    const paths = [...original.keys()]
    const final = new Map<string, StagedEntry>()
    for (const rel of paths) {
      const now = await readStagedEntry(path.join(root, ...rel.split('/')))
      if (now !== 'unsupported') final.set(rel, now)
    }
    const left = await putBackOriginals(root, paths, { original, final }, new Set(paths))
    throw new UndoStoppedError(left, error)
  }
}

/** The files a patch names, as they are now. Git itself refuses those left out here. */
async function readOriginals(
  root: string,
  scope: string,
  prefix: string,
  sections: readonly ParsedPatchSection[],
): Promise<Map<string, StagedEntry>> {
  const original = new Map<string, StagedEntry>()
  for (const file of sections.flatMap(sectionPaths)) {
    const rel = prefix ? `${prefix}/${file}` : file
    if (original.has(rel) || !isSafeRelativePath(rel)) continue
    if (scope && rel !== scope && !isParentPath(scope, rel)) continue
    const abs = path.join(root, ...rel.split('/'))
    if ((await throughLink(root, abs)) || !(await staysInside(root, abs))) continue
    const entry = await readStagedEntry(abs)
    if (entry !== 'unsupported') original.set(rel, entry)
  }
  return original
}

/** Whether files are still as they were read. */
async function standsAsRead(
  root: string,
  original: ReadonlyMap<string, StagedEntry>,
): Promise<boolean> {
  for (const [rel, before] of original) {
    const now = await readStagedEntry(path.join(root, ...rel.split('/')))
    if (now === 'unsupported' || !sameStagedEntry(now, before)) return false
  }
  return true
}

type ParsedPatchSection = {
  raw: string
  created: boolean
  deleted: boolean
  symlink: boolean
  from: string | undefined
  to: string | undefined
}

function parseDiffGitHeader(line: string): { from: string; to: string } | undefined {
  if (!line.startsWith('diff --git ')) return undefined
  const rest = line.slice('diff --git '.length)
  if (rest.startsWith('"') || rest.endsWith('"')) {
    const match = rest.startsWith('"')
      ? /^("(?:\\.|[^"\\])*") ("(?:\\.|[^"\\])*"|b\/.*)$/.exec(rest)
      : /^(a\/.*?) ("(?:\\.|[^"\\])*")$/.exec(rest)
    if (!match) return undefined
    const from = patchedFile(match[1]!)
    const to = patchedFile(match[2]!)
    return from !== undefined && to !== undefined ? { from, to } : undefined
  }
  // Identical unquoted paths (supports spaces in filenames).
  if (rest.startsWith('a/') && rest.length >= 5 && (rest.length - 5) % 2 === 0) {
    const half = (rest.length - 5) / 2
    if (rest.slice(2 + half, 5 + half) === ' b/') {
      const left = rest.slice(2, 2 + half)
      const right = rest.slice(5 + half)
      if (left === right) return { from: left, to: right }
    }
  }
  const match = /^a\/(\S+) b\/(\S+)$/.exec(rest)
  return match ? { from: match[1]!, to: match[2]! } : undefined
}

function splitPatchSections(patch: string): ParsedPatchSection[] {
  const allLines = patch.endsWith('\n') ? patch.slice(0, -1).split('\n') : patch.split('\n')
  const rawSections: string[][] = []
  let current: string[] | undefined
  let insideContent = false
  let binary = false
  let oldLeft = 0
  let newLeft = 0
  for (const line of allLines) {
    if (line.startsWith('diff --git ') && (!insideContent || (oldLeft <= 0 && newLeft <= 0))) {
      current = [line]
      rawSections.push(current)
      insideContent = false
      binary = false
      oldLeft = newLeft = 0
      continue
    }
    if (!current) continue
    current.push(line)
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
  }

  return rawSections.map((sectionLines) => {
    let created = false
    let deleted = false
    let symlink = false
    let renameFrom: string | undefined
    let renameTo: string | undefined
    let copyFrom: string | undefined
    let copyTo: string | undefined
    let minusPath: string | undefined
    let plusPath: string | undefined
    for (let i = 1; i < sectionLines.length; i += 1) {
      const line = sectionLines[i]!
      if (line.startsWith('@@') || line.startsWith('Binary files ') || line === 'GIT binary patch')
        break
      if (line.startsWith('new file mode ')) {
        created = true
        if (line.endsWith(' 120000')) symlink = true
      } else if (line.startsWith('deleted file mode ')) {
        deleted = true
        if (line.endsWith(' 120000')) symlink = true
      } else if (line.startsWith('old mode ') || line.startsWith('new mode ')) {
        if (line.endsWith(' 120000')) symlink = true
      } else if (line === '--- /dev/null') {
        created = true
      } else if (line === '+++ /dev/null') {
        deleted = true
      } else if (line.startsWith('rename from ')) {
        renameFrom = unquoteGitPath(line.slice('rename from '.length))
      } else if (line.startsWith('rename to ')) {
        renameTo = unquoteGitPath(line.slice('rename to '.length))
      } else if (line.startsWith('copy from ')) {
        copyFrom = unquoteGitPath(line.slice('copy from '.length))
      } else if (line.startsWith('copy to ')) {
        copyTo = unquoteGitPath(line.slice('copy to '.length))
      } else if (line.startsWith('--- ') && !minusPath) {
        minusPath = patchedFile(line.slice(4))
      } else if (line.startsWith('+++ ') && !plusPath) {
        plusPath = patchedFile(line.slice(4))
      }
    }
    const headerPaths = parseDiffGitHeader(sectionLines[0]!)
    const from = created ? undefined : (renameFrom ?? copyFrom ?? minusPath ?? headerPaths?.from)
    const to = deleted ? undefined : (renameTo ?? copyTo ?? plusPath ?? headerPaths?.to)
    return {
      raw: `${sectionLines.join('\n')}\n`,
      created,
      deleted,
      symlink,
      from,
      to,
    }
  })
}

function sectionPaths(section: ParsedPatchSection): string[] {
  const out: string[] = []
  if (section.from) out.push(section.from)
  if (section.to && section.to !== section.from) out.push(section.to)
  return out
}

function isParentPath(parent: string, child: string): boolean {
  return child.length > parent.length && child.startsWith(`${parent}/`)
}

/**
 * True when a multi-section patch touches the same path across more than one section, except for
 * a lone Git symlink typechange pair (delete + create of mode 120000). A file in place of a folder
 * (or the other way round) is not such a patch: Git reverses it whole, while section by section
 * the folder's files have nowhere to go as long as the file is there.
 */
function needsSequentialReverse(sections: readonly ParsedPatchSection[]): boolean {
  if (sections.length < 2) return false
  const touches = new Map<string, ParsedPatchSection[]>()
  for (const section of sections) {
    for (const file of sectionPaths(section)) {
      const previous = touches.get(file)
      if (previous) previous.push(section)
      else touches.set(file, [section])
    }
  }
  for (const hits of touches.values()) {
    if (hits.length === 1) continue
    const [first, second] = hits
    if (hits.length === 2 && first?.deleted && second?.created && (first.symlink || second.symlink))
      continue
    return true
  }
  return false
}

function isSafeRelativePath(value: string): boolean {
  if (!value || value.startsWith('/') || value.includes('\0') || value.includes('\\')) return false
  const parts = value.split('/')
  return parts.every((part) => part !== '' && part !== '.' && part !== '..' && part !== '.git')
}

type StagedFile = { kind: 'file'; bytes: Buffer; mode: number }
type StagedEntry = StagedFile | { kind: 'dir' } | null

async function readStagedEntry(absPath: string): Promise<StagedEntry | 'unsupported'> {
  try {
    const st = await lstat(absPath)
    if (st.isFile()) return { kind: 'file', bytes: await readFile(absPath), mode: st.mode & 0o777 }
    if (st.isDirectory()) return { kind: 'dir' }
    return 'unsupported'
  } catch (error) {
    // Where a file stands in the place of a folder above it, macOS and Linux say ENOTDIR.
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

function sameStagedEntry(a: StagedEntry, b: StagedEntry): boolean {
  if (a === null || b === null) return a === b
  if (a.kind !== b.kind) return false
  if (a.kind === 'dir' && b.kind === 'dir') return true
  if (a.kind === 'file' && b.kind === 'file') return a.bytes.equals(b.bytes) && a.mode === b.mode
  return false
}

async function directoryOnlyContainsPaths(
  root: string,
  dirRel: string,
  allowed: ReadonlySet<string>,
  top = true,
): Promise<boolean> {
  const dirAbs = path.join(root, ...dirRel.split('/'))
  const entries = await readdir(dirAbs, { withFileTypes: true })
  // An empty folder in it goes with no file, so the one around it stays.
  if (!top && entries.length === 0) return false
  for (const entry of entries) {
    const childRel = `${dirRel}/${entry.name}`
    if (entry.isDirectory()) {
      if (!(await directoryOnlyContainsPaths(root, childRel, allowed, false))) return false
    } else if (!allowed.has(childRel)) {
      return false
    }
  }
  return true
}

/**
 * Refuses a patch that would bring a file back where a folder now holds something else too. Git
 * finds out only after it has removed every file of the patch, and stops there: those after it
 * would be gone.
 */
async function refuseFilledFolders(
  root: string,
  prefix: string,
  sections: readonly ParsedPatchSection[],
): Promise<void> {
  const inCheckout = (file: string) => (prefix ? `${prefix}/${file}` : file)
  const going = new Set(
    sections.flatMap(({ from, to }) => (to && to !== from ? [inCheckout(to)] : [])),
  )
  for (const { from, to } of sections) {
    if (!from || from === to || !isSafeRelativePath(from)) continue
    const rel = inCheckout(from)
    const entry = await lstat(path.join(root, ...rel.split('/'))).catch(() => undefined)
    if (entry?.isDirectory() && !(await directoryOnlyContainsPaths(root, rel, going)))
      refuse(`Directory contains unrelated files and cannot be replaced: ${rel}`)
  }
}

async function pruneEmptyDirs(root: string, fileAbs: string): Promise<void> {
  const realRoot = await realpath(root)
  let dir = path.dirname(fileAbs)
  for (;;) {
    const realDir = await realpath(dir).catch(() => undefined)
    if (!realDir || realDir === realRoot) return
    const rel = path.relative(realRoot, realDir)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return
    try {
      await rmdir(dir)
    } catch {
      return
    }
    const up = path.dirname(dir)
    if (up === dir) return
    dir = up
  }
}

/**
 * Preflights and reverses a multi-section overlapping patch newest-first in an isolated temp
 * staging folder, committing to the checkout only after every section succeeds cleanly.
 */
async function reverseSectionsAtomically(
  root: string,
  scope: string,
  named: { paths: number; inProject: number },
  sections: readonly ParsedPatchSection[],
  keepEndings: boolean,
): Promise<void> {
  const prepare = (prefix: string) => prepareReverse(root, scope, prefix, sections, keepEndings)
  const prefix = named.paths > 0 && named.inProject === named.paths ? scope : ''
  const { original, final } = await prepare(prefix).catch((error: unknown) => {
    // Retry ambiguous paths only while all writes are still in the temporary folder.
    if (!(error instanceof ApplyRefusedError) || prefix === scope) throw error
    return prepare(scope)
  })
  const touchedPaths = [...original.keys()]

  // Re-verify disk state and directory-replacement safety before mutating the real checkout.
  const deleting = new Set(
    touchedPaths.filter((rel) => final.get(rel) === null && original.get(rel)?.kind === 'file'),
  )
  for (const rel of touchedPaths) {
    const abs = path.join(root, ...rel.split('/'))
    if ((await throughLink(root, abs)) || !(await staysInside(root, abs))) {
      refuse(`Checkout path became unsafe during reverse: ${rel}`)
    }
    const now = await readStagedEntry(abs)
    if (now === 'unsupported' || !sameStagedEntry(now, original.get(rel) ?? null)) {
      refuse(`File changed during reverse: ${rel}`)
    }
    if (
      original.get(rel)?.kind === 'dir' &&
      final.get(rel)?.kind === 'file' &&
      !(await directoryOnlyContainsPaths(root, rel, deleting))
    ) {
      refuse(`Directory contains unrelated files and cannot be replaced: ${rel}`)
    }
  }

  const begun = new Set<string>()
  try {
    await writeReversed(root, touchedPaths, deleting, { original, final }, begun)
  } catch (error) {
    // Part of it is on disk by now, and what was deleted is only in memory.
    const left = await putBackOriginals(root, touchedPaths, { original, final }, begun)
    throw new UndoStoppedError(left, error)
  }
}

/** Whether the Undo left this there, also when its write stopped part-way. */
function leftByUndo(now: StagedEntry | 'unsupported', next: StagedEntry): boolean {
  if (now === null) return true
  if (now === 'unsupported' || now.kind !== 'file' || next?.kind !== 'file') return false
  return next.bytes.subarray(0, now.bytes.length).equals(now.bytes)
}

/**
 * Puts files back as they were read before the first write. Returns those it could not. What
 * another program saved meanwhile is in no other place, so it stays as it is.
 */
async function putBackOriginals(
  root: string,
  touchedPaths: readonly string[],
  { original, final }: PreparedReverse,
  begun: ReadonlySet<string>,
): Promise<string[]> {
  const left: string[] = []
  const was = (rel: string) => original.get(rel) ?? null
  // What was not there goes first: a file can stand where a folder was.
  const order = [
    ...touchedPaths.filter((rel) => was(rel) === null),
    ...touchedPaths.filter((rel) => was(rel)?.kind === 'dir'),
    ...touchedPaths.filter((rel) => was(rel)?.kind === 'file'),
  ]
  for (const rel of order) {
    const abs = path.join(root, ...rel.split('/'))
    const before = was(rel)
    try {
      // A folder goes with the last file deleted from it, not by its own name.
      if (!begun.has(rel) && before?.kind !== 'dir') continue
      const now = await readStagedEntry(abs)
      if (now !== 'unsupported' && sameStagedEntry(now, before)) continue
      if (!leftByUndo(now, final.get(rel) ?? null)) {
        left.push(rel)
        continue
      }
      if (now !== null && before?.kind !== 'file') await rm(abs, { force: true })
      if (before === null) await pruneEmptyDirs(root, abs)
      else if (before.kind === 'dir') await mkdir(abs, { recursive: true })
      else {
        await mkdir(path.dirname(abs), { recursive: true })
        await writeFile(abs, before.bytes)
        if (process.platform !== 'win32') await chmod(abs, before.mode)
      }
    } catch {
      left.push(rel)
    }
  }
  return left
}

async function writeReversed(
  root: string,
  touchedPaths: readonly string[],
  deleting: ReadonlySet<string>,
  { original, final }: PreparedReverse,
  /** Filled with each path before it is touched. */
  begun: Set<string>,
): Promise<void> {
  // Phase 1: remove deleted files and prune empty parent directories inside root.
  for (const rel of deleting) {
    const abs = path.join(root, ...rel.split('/'))
    begun.add(rel)
    await rm(abs, { force: true })
    await pruneEmptyDirs(root, abs)
  }
  // Phase 2: write created or updated files.
  for (const rel of touchedPaths) {
    const next = final.get(rel) ?? null
    if (next?.kind !== 'file') continue
    const prev = original.get(rel) ?? null
    if (sameStagedEntry(prev, next)) continue
    const abs = path.join(root, ...rel.split('/'))
    begun.add(rel)
    await mkdir(path.dirname(abs), { recursive: true })
    await writeFile(abs, next.bytes)
    if (process.platform !== 'win32') {
      const prevMode = prev?.kind === 'file' ? prev.mode : undefined
      if (prevMode !== next.mode && (prevMode !== undefined || (next.mode & 0o111) !== 0)) {
        await chmod(abs, next.mode)
      }
    }
  }
}

type PreparedReverse = { original: Map<string, StagedEntry>; final: Map<string, StagedEntry> }

function refuse(reason: string): never {
  throw new ApplyRefusedError(new Error(reason))
}

/** Check scope and replay sections newest-first. This function never writes to the checkout. */
async function prepareReverse(
  root: string,
  scope: string,
  prefix: string,
  sections: readonly ParsedPatchSection[],
  keepEndings: boolean,
): Promise<PreparedReverse> {
  const patches: { raw: string; restores: string | undefined }[] = []
  const touched = new Set<string>()
  for (const section of sections) {
    if (section.symlink)
      refuse('Refusing to reverse overlapping sections containing symbolic links.')
    const paths = sectionPaths(section).map((file) => (prefix ? `${prefix}/${file}` : file))
    if (!paths.length) refuse('Could not determine file paths in patch.')
    if (!paths.every(isSafeRelativePath)) refuse('Refusing unsafe path in patch.')
    if (scope) {
      const inside = paths.filter((file) => file === scope || isParentPath(scope, file))
      if (!inside.length) continue
      if (inside.length !== paths.length)
        refuse('Refusing patch section that crosses project folder boundary.')
    }
    for (const file of paths) touched.add(file)
    patches.push({
      raw: section.raw,
      restores:
        section.from && section.from !== section.to
          ? path.join(...(prefix ? [prefix] : []), ...section.from.split('/'))
          : undefined,
    })
  }
  if (!patches.length) refuse('Patch does not touch any file in this project.')

  const files = [...touched]
  const original = new Map<string, StagedEntry>()
  const final = new Map<string, StagedEntry>()
  const stage = await mkdtemp(path.join(os.tmpdir(), 'harness-reverse-stage-'))
  try {
    for (const rel of files) {
      const abs = path.join(root, ...rel.split('/'))
      if ((await throughLink(root, abs)) || !(await staysInside(root, abs)))
        refuse(`Refusing to reverse patch through symlink or outside checkout: ${rel}`)
      const entry = await readStagedEntry(abs)
      if (entry === 'unsupported') refuse(`Unsupported file type: ${rel}`)
      if (entry?.kind === 'dir' && !files.some((other) => isParentPath(rel, other)))
        refuse(`Path is a directory: ${rel}`)
      original.set(rel, entry)
      if (entry?.kind !== 'file') continue
      const copy = path.join(stage, ...rel.split('/'))
      await mkdir(path.dirname(copy), { recursive: true })
      await writeFile(copy, entry.bytes)
      if (process.platform !== 'win32') await chmod(copy, entry.mode)
    }

    const ceiling = await realpath(path.dirname(stage)).catch(() => path.dirname(stage))
    const extra = prefix ? [`--directory=${prefix}`] : []
    let autocrlf: string | undefined
    // Git says a file came back that it could not create under another file: looked at, or the
    // checkout would lose the one and never get the other.
    const cameBack = async (restores: string | undefined) => {
      if (restores === undefined) return
      const entry = await lstat(path.join(stage, restores)).catch(() => undefined)
      if (!entry) refuse(`The patch did not bring back ${restores}.`)
    }
    for (const { raw, restores } of patches.reverse()) {
      const input = encodePatch(raw)
      let result = await runReverse(stage, input, extra, 'false', ceiling)
      if (result.code === 0) {
        await cameBack(restores)
        continue
      }
      // Only read the checkout's setting if a patch actually needs the fallback.
      if (!keepEndings)
        autocrlf ??= await runGit(['config', '--get', 'core.autocrlf'], { cwd: root }).then(
          ({ stdout }) => stdout.trim(),
          () => '',
        )
      if (keepEndings || (autocrlf && autocrlf !== 'false'))
        result = await runReverse(stage, input, extra, autocrlf, ceiling)
      if (result.code !== 0) throw applyFailure(result)
      await cameBack(restores)
    }

    for (const rel of files) {
      const entry = await readStagedEntry(path.join(stage, ...rel.split('/')))
      if (entry === 'unsupported')
        refuse(`Refusing unsupported file type produced by patch: ${rel}`)
      final.set(rel, entry)
    }
    return { original, final }
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined)
  }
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
