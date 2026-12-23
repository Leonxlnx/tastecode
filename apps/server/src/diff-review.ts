import type { DiffDecision, DiffFile, DiffHunk, DiffLine, SessionDiff } from '@harness/contracts'
import { createHash } from 'node:crypto'
import { GitError, runGit, runGitBytes } from '@harness/proc/git'
import { realpathSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { snapshotBase, takeSnapshot } from './checkpoint.js'
import { canonicalCheckoutRoot } from './checkout-access.js'
import { decodePatch, encodePatch, patchedFile, shownPatch } from './patch-bytes.js'
import type { Store } from './store.js'

type ParsedHunk = { value: DiffHunk; patch: string }
type ParsedFile = { value: DiffFile; patch: string; targetId: string; hunks: ParsedHunk[] }
type ParsedDiff = { value: SessionDiff; files: ParsedFile[] }
type DecisionReader = Pick<Store, 'diffDecision'>

const NO_DECISIONS: DecisionReader = { diffDecision: () => undefined }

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
  return (await parseDiff(repoPath, `workspace-${digest(repoPath)}`, NO_DECISIONS)).value
}

export async function reviewDiffHunk(
  repoPath: string,
  threadId: string,
  version: string,
  filePath: string,
  hunkId: string,
  decision: DiffDecision,
  store: Store,
): Promise<SessionDiff> {
  const diff = await currentDiff(repoPath, threadId, version, store)
  const file = diff.files.find((entry) => entry.value.path === filePath)
  const hunk = file?.hunks.find((entry) => entry.value.id === hunkId)
  if (!file || !hunk) throw new Error('diff hunk not found')

  if (decision === 'reject') await reversePatch(repoPath, hunk.patch)
  store.setDiffDecision(threadId, hunkTarget(hunkId), decision)
  return readSessionDiff(repoPath, threadId, store)
}

export async function reviewDiffFile(
  repoPath: string,
  threadId: string,
  version: string,
  filePath: string,
  decision: DiffDecision,
  store: Store,
): Promise<SessionDiff> {
  const diff = await currentDiff(repoPath, threadId, version, store)
  const file = diff.files.find((entry) => entry.value.path === filePath)
  if (!file) throw new Error('diff file not found')

  if (decision === 'reject') await reversePatch(repoPath, file.patch)
  store.setDiffDecision(threadId, fileTarget(file.targetId), decision)
  return readSessionDiff(repoPath, threadId, store)
}

async function currentDiff(
  repoPath: string,
  threadId: string,
  version: string,
  store: Store,
): Promise<ParsedDiff> {
  const diff = await parseDiff(repoPath, threadId, store)
  if (diff.value.version !== version) throw new StaleDiffSnapshotError()
  return diff
}

async function parseDiff(
  repoPath: string,
  threadId: string,
  store: DecisionReader,
): Promise<ParsedDiff> {
  const root = canonicalCheckoutRoot(repoPath)
  const scope = path.relative(root, realpathSync(repoPath)) || '.'
  // Before the first commit, changes are shown against the empty tree.
  const snapshotFrom = await snapshotBase(root)
  const base = snapshotFrom.head ?? snapshotFrom.tree
  const snapshot = await takeSnapshot(repoPath)
  repoPath = root
  const tree = (await git(repoPath, ['rev-parse', `${snapshot.commit}^{tree}`])).trim()
  const version = digest(`${base}\0${tree}`)
  const files = await changedFiles(repoPath, base, snapshot.commit, scope)
  // Bounded fan-out: a formatter sweep can touch thousands of files, and one
  // git process per file all at once hits Windows process-creation limits.
  const parsed: ParsedFile[] = []
  const batch = 8
  for (let offset = 0; offset < files.length; offset += batch) {
    parsed.push(...(await Promise.all(files.slice(offset, offset + batch).map(parseFile))))
  }

  async function parseFile(
    file: Awaited<ReturnType<typeof changedFiles>>[number],
  ): Promise<ParsedFile> {
    const paths = file.previousPath ? [file.previousPath, file.path] : [file.path]
    const patch = await gitPatch(repoPath, [
      'diff',
      '--binary',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '--find-renames',
      '--unified=3',
      base,
      snapshot.commit,
      '--',
      // A pathspec also matches everything below a folder of the same name,
      // such as foo/bar.ts added where the file foo was deleted.
      ...paths.flatMap((file) => [`:(top,literal)${file}`, `:(top,literal,exclude)${file}/`]),
    ])
    const hunks = parseHunks(file.path, patch, file.status === 'renamed')
    const targetId = digest(`file\0${file.path}\0${patch}`)
    const fileDecision = store.diffDecision(threadId, fileTarget(targetId))
    const value: DiffFile = {
      path: file.path,
      ...(file.previousPath ? { previousPath: file.previousPath } : {}),
      status: file.status,
      binary: isBinaryPatch(patch),
      hunks: hunks.map((hunk) => {
        const decision = store.diffDecision(threadId, hunkTarget(hunk.value.id))
        return { ...hunk.value, ...(decision ? { decision } : {}) }
      }),
      ...(fileDecision ? { decision: fileDecision } : {}),
    }
    return { value, patch, targetId, hunks }
  }

  return {
    value: { threadId, version, files: parsed.map((file) => file.value) },
    files: parsed,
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
      patch: `${applyOldHeader}\n${newHeader}\n${raw}`,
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
 * Reverse a turn's patch without touching unrelated work. It is kept as text, in which a letter
 * of a file that is not UTF-8 is lost: those lines are taken from `before`, the commit that
 * holds the files as they were before the turn.
 */
export async function reverseUnifiedDiff(
  repoPath: string,
  patch: string,
  before?: string,
): Promise<void> {
  return reversePatch(repoPath, patch, { commit: before })
}

/** `patch` with the files' own bytes in the lines that lost some (see decodePatch). */
async function withOwnLetters(
  repoPath: string,
  patch: string,
  commit: string | undefined,
): Promise<string> {
  if (!patch.includes('\ufffd')) return patch
  const root = canonicalCheckoutRoot(repoPath)
  const scope = gitPath(path.relative(root, realpathSync(repoPath)))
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
    // Paths from the project folder and from the repository's top both occur.
    for (const name of new Set([scope === '' ? file : `${scope}/${file}`, file])) {
      const lines = await linesOf(`${old}\0${name}`, () =>
        old
          ? runGitBytes(['cat-file', 'blob', `${commit}:${name}`], { cwd: root }).then(
              ({ stdout }) => stdout,
            )
          : readFile(path.join(root, ...name.split('/'))),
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

/**
 * Reverse one patch without touching unrelated work. With `before` it is text from the chat's
 * log rather than Git's own bytes (see withOwnLetters).
 */
async function reversePatch(
  repoPath: string,
  patch: string,
  before?: { commit: string | undefined },
): Promise<void> {
  const roots = new Set([gitPath(path.resolve(repoPath)), gitPath(await realpath(repoPath))])
  let insideContent = false
  let binary = false
  let missingMode = false
  // Lines the current hunk's header still counts.
  let oldLeft = 0
  let newLeft = 0
  const lines = patch.split('\n')
  const relative = lines
    .flatMap((line, index) => {
      if (line.startsWith('diff --git ')) {
        insideContent = false
        binary = false
        missingMode = true
        oldLeft = newLeft = 0
        return relativePatchPath(line, roots)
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
        return relativePatchPath(line, roots)
      }
      return line
    })
    .join('\n')
  const input = encodePatch(
    before ? await withOwnLetters(repoPath, relative, before.commit) : relative,
  )

  try {
    await runGit(['apply', '--reverse', '--binary', '--recount', '--whitespace=nowarn', '-'], {
      cwd: repoPath,
      timeoutMs: 30_000,
      input,
    })
  } catch (error) {
    if (!(error instanceof GitError) || typeof error.code !== 'number') throw error
    // Git's own reason stays out of the message the user sees, but goes along as the
    // cause, so a log or a failed test says which file and line did not apply.
    throw new Error('Could not apply diff decision. Check the working tree and retry.', {
      cause: new Error(error.stderr.trim() || `git apply exited with ${error.code}`),
    })
  }
}

function gitPath(value: string): string {
  const normalized = value.replaceAll('\\', '/')
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

function relativePatchPath(line: string, roots: ReadonlySet<string>): string {
  const relative = (value: string): string => {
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
          if (value.startsWith(absolute)) return `${start}${prefix}${value.slice(absolute.length)}`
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
