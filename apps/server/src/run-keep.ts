import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  rmdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PRODUCT_NAME } from '@harness/contracts'
import { existsOnThisComputer, staysOnThisComputerSync } from '@harness/proc/network-links'
import type { GitCommand } from './workspace-git.js'

/**
 * The git work behind keeping one run of a group: save a run's working tree as a
 * commit on its own branch, make the kept run's patch as bytes in a file, and
 * apply that patch to the person's folder all or nothing, with a byte-exact
 * backup of every path it touches so a failure part-way (or a crash) can put the
 * folder back.
 */

/** Long enough for a big change on a slow disk with a virus scanner; a write never gets the read limit. */
export const KEEP_GIT_TIMEOUT_MS = 10 * 60_000

const SAVE_NAME = PRODUCT_NAME
const SAVE_EMAIL = `runs@${PRODUCT_NAME.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.invalid`

/**
 * Settings of the person's git that would change the patch. `-c` on the command
 * line outranks every config file. Each is also overridden by a flag in
 * DIFF_ARGS where git has one; both are given so neither a config key nor an old
 * git that lacks a flag can change the bytes.
 */
const DIFF_CONFIG = [
  ['diff.noprefix', 'false'],
  ['diff.mnemonicPrefix', 'false'],
  ['diff.relative', 'false'],
  ['diff.suppressBlankEmpty', 'false'],
  ['diff.context', '3'],
  ['diff.interHunkContext', '0'],
  ['diff.renames', 'false'],
  ['diff.ignoreSubmodules', 'none'],
  ['diff.submodule', 'short'],
  ['color.diff', 'false'],
  ['color.ui', 'false'],
  ['core.quotePath', 'true'],
].flatMap(([key, value]) => ['-c', `${key}=${value}`])

const DIFF_ARGS = [
  'diff',
  '--binary',
  '--full-index',
  '--no-color',
  // diff.external, GIT_EXTERNAL_DIFF and a diff driver's command.
  '--no-ext-diff',
  // A textconv attribute would put a text dump in place of the file.
  '--no-textconv',
  // diff.noprefix and diff.mnemonicPrefix.
  '--src-prefix=a/',
  '--dst-prefix=b/',
  // diff.relative.
  '--no-relative',
  // A delete and an add apply wherever a rename does, and copies never appear.
  '--no-renames',
  '--unified=3',
  '--ignore-submodules=none',
  '--submodule=short',
]

/** apply.whitespace=fix would rewrite the run's lines; apply.ignoreWhitespace would loosen the check. */
const APPLY_CONFIG = ['-c', 'apply.whitespace=nowarn', '-c', 'apply.ignoreWhitespace=no']
const APPLY_ARGS = ['apply', '-p1', '--whitespace=nowarn', '--binary']

const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0] ?? ''

/** Git's first line as a sentence, so the words after it do not run on. */
export function gitSentence(text: string): string {
  const line = firstLine(text).trim()
  if (!line) return 'Git gave no reason.'
  return /[.!?]$/.test(line) ? line : `${line}.`
}

export type SavedWork = { branch: string; commit: string }

/**
 * Environment variables that change what git writes or where it looks, whatever
 * the command line says: GIT_DIFF_OPTS outranks --unified, GIT_EXTERNAL_DIFF and
 * GIT_DIFF_PATH_* belong to an external diff, and the GIT_DIR family would point
 * git at another repository, index or object store. Keep's git runs without them
 * (the server may have been started from a git hook or a shell that set them).
 */
export const KEEP_DROPPED_ENV = [
  'GIT_DIFF_OPTS',
  'GIT_EXTERNAL_DIFF',
  'GIT_DIFF_PATH_COUNTER',
  'GIT_DIFF_PATH_TOTAL',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CONFIG_PARAMETERS',
] as const

/** `git` with the variables above removed; what a call sets itself still applies. */
export function keepGit(git: GitCommand): GitCommand {
  const cleared = Object.fromEntries(KEEP_DROPPED_ENV.map((name) => [name, undefined]))
  return (cwd, args, options = {}) =>
    git(cwd, args, { ...options, env: { ...cleared, ...options.env } })
}

/** A merge, rebase, cherry-pick or revert that stopped half-way in a checkout, or undefined. */
export async function unfinishedOperation(
  git: GitCommand,
  checkout: string,
): Promise<string | undefined> {
  const dir = await keepGit(git)(checkout, ['rev-parse', '--absolute-git-dir'])
  const gitDir = dir.stdout.trim()
  if (dir.code !== 0 || !gitDir) return undefined
  const found: Array<[string, string]> = [
    ['MERGE_HEAD', 'a merge'],
    ['rebase-merge', 'a rebase'],
    ['rebase-apply', 'a rebase'],
    ['CHERRY_PICK_HEAD', 'a cherry-pick'],
    ['REVERT_HEAD', 'a revert'],
  ]
  return found.find(([name]) => existsSync(path.join(gitDir, name)))?.[1]
}

const ZERO = '0'.repeat(40)

/**
 * Save everything in a checkout that is not committed (staged changes, tracked
 * edits, deletions, untracked files; not ignored ones) as commits on its run
 * branch, then make its index match so `git worktree remove` without force
 * accepts it. The temporary index starts as a copy of the checkout's own, so
 * staged-only facts (a mode change with core.filemode=false, a case-only rename)
 * are kept and unchanged files are not hashed again; a staged version that
 * differs from the file on disk is saved as its own commit first.
 *
 * The save only ever lands on a `harness/` branch: when the checkout is on any
 * other branch (an agent switched it to one of the person's), a new
 * `<ownBranch>-saved` branch is made for it and the checkout is moved onto it;
 * the other branch is never written. Undefined when there was nothing to save.
 * Throws, changing nothing, when the checkout is not on a branch, is in the
 * middle of a merge or rebase, or git cannot do it. No hook runs and nothing is
 * signed: the commits are made with plumbing.
 */
export async function saveWork(
  gitIn: GitCommand,
  checkout: string,
  message: string,
  ownBranch?: string,
): Promise<SavedWork | undefined> {
  const git = keepGit(gitIn)
  const unfinished = await unfinishedOperation(git, checkout)
  if (unfinished) throw new Error(`its checkout is in the middle of ${unfinished}`)
  const symbolic = await git(checkout, ['symbolic-ref', '-q', 'HEAD'])
  const current = symbolic.stdout.trim()
  if (symbolic.code !== 0 || !current.startsWith('refs/heads/'))
    throw new Error('its checkout is not on a branch')
  const head = await git(checkout, ['rev-parse', '--verify', 'HEAD'])
  const parent = head.stdout.trim()
  if (head.code !== 0 || !parent) throw new Error(firstLine(head.stderr) || 'git cannot read it')

  const indexDir = await mkdtemp(path.join(os.tmpdir(), 'harness-run-save-'))
  const env = { GIT_INDEX_FILE: path.join(indexDir, 'index') }
  try {
    const step = async (args: string[]) => {
      const result = await git(checkout, args, { env, timeoutMs: KEEP_GIT_TIMEOUT_MS })
      if (result.code !== 0) throw new Error(firstLine(result.stderr) || `git ${args[0]} failed`)
      return result.stdout.trim()
    }
    const own = await git(checkout, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])
    const realIndex = own.stdout.trim()
    let staged: string | undefined
    if (own.code === 0 && realIndex && existsSync(realIndex)) {
      // With the time it had: git reads a file again that was written in the same second as its
      // index. A copy dated now looks later than that, and an edit of the same length is missed.
      const { atime, mtime } = statSync(realIndex)
      copyFileSync(realIndex, env.GIT_INDEX_FILE)
      utimesSync(env.GIT_INDEX_FILE, atime, mtime)
      staged = await step(['write-tree']).catch(() => undefined)
    }
    if (staged === undefined) {
      rmSync(env.GIT_INDEX_FILE, { force: true })
      await step(['read-tree', parent])
    }
    await step(['add', '-A', '--', ':/'])
    const tree = await step(['write-tree'])
    const before = await step(['rev-parse', `${parent}^{tree}`])
    if (tree === before && (staged === undefined || staged === before)) return undefined

    const ownRef = ownBranch ? `refs/heads/${ownBranch}` : current
    const onOwn = current === ownRef && ownRef.startsWith('refs/heads/harness/')
    const ref = onOwn ? current : await freeBranch(git, checkout, `${ownRef}-saved`)
    let base = parent
    if (staged !== undefined && staged !== before && staged !== tree) {
      base = await makeCommit(git, checkout, staged, base, `${message.split('\n')[0]} (staged)`)
    }
    // Here the tree differs from both HEAD's and the staged commit's.
    const commit = await makeCommit(git, checkout, tree, base, message)
    // Only if the branch did not move meanwhile; a new branch only if it does not exist.
    const moved = await git(checkout, [
      'update-ref',
      '-m',
      message.split('\n')[0]!,
      ref,
      commit,
      onOwn ? parent : ZERO,
    ])
    if (moved.code !== 0) throw new Error(firstLine(moved.stderr) || 'its branch moved meanwhile')
    if (!onOwn) {
      const switched = await git(checkout, ['symbolic-ref', 'HEAD', ref])
      if (switched.code !== 0)
        throw new Error(firstLine(switched.stderr) || 'git symbolic-ref failed')
    }
    // The real index now matches the saved commit, so the checkout reads as clean.
    const reset = await git(checkout, ['read-tree', commit], { timeoutMs: KEEP_GIT_TIMEOUT_MS })
    if (reset.code !== 0) throw new Error(firstLine(reset.stderr) || 'git read-tree failed')
    await git(checkout, ['update-index', '-q', '--refresh'], { timeoutMs: KEEP_GIT_TIMEOUT_MS })
    return { branch: ref.slice('refs/heads/'.length), commit }
  } finally {
    rmSync(indexDir, { recursive: true, force: true })
  }
}

/** `wanted`, or `wanted-2`, `-3`… : the first branch name that does not exist yet. */
async function freeBranch(git: GitCommand, checkout: string, wanted: string): Promise<string> {
  const name = wanted.startsWith('refs/heads/harness/')
    ? wanted
    : `refs/heads/harness/${wanted.slice('refs/heads/'.length).replace(/^harness\//, '')}`
  for (let n = 1; n < 100; n += 1) {
    const candidate = n === 1 ? name : `${name}-${n}`
    const seen = await git(checkout, ['rev-parse', '--verify', '-q', candidate])
    if (seen.code !== 0) return candidate
  }
  throw new Error('no free branch name to save it on')
}

async function makeCommit(
  git: GitCommand,
  checkout: string,
  tree: string,
  parent: string,
  message: string,
): Promise<string> {
  // The message travels on stdin.
  const made = await git(checkout, ['commit-tree', tree, '-p', parent, '-F', '-'], {
    stdin: message,
    env: {
      GIT_AUTHOR_NAME: SAVE_NAME,
      GIT_AUTHOR_EMAIL: SAVE_EMAIL,
      GIT_COMMITTER_NAME: SAVE_NAME,
      GIT_COMMITTER_EMAIL: SAVE_EMAIL,
    },
    timeoutMs: KEEP_GIT_TIMEOUT_MS,
  })
  const commit = made.stdout.trim()
  if (made.code !== 0 || !commit)
    throw new Error(firstLine(made.stderr) || 'git commit-tree failed')
  return commit
}
/** Submodules whose pointer differs between two commits. */
export async function changedSubmodules(
  git: GitCommand,
  repo: string,
  base: string,
  tip: string,
): Promise<string[]> {
  git = keepGit(git)
  const raw = await git(
    repo,
    ['diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', base, tip],
    { timeoutMs: KEEP_GIT_TIMEOUT_MS },
  )
  if (raw.code !== 0) throw new Error(firstLine(raw.stderr) || 'git diff failed')
  const fields = raw.stdout.split('\0')
  const found: string[] = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [srcMode, dstMode] = fields[at]!.replace(/^:/, '').split(' ')
    if (srcMode === '160000' || dstMode === '160000') found.push(fields[at + 1]!)
  }
  return found
}

/** Submodules in a checkout with changes of their own (new commits, edits, untracked files). */
export async function dirtySubmodules(git: GitCommand, checkout: string): Promise<string[]> {
  git = keepGit(git)
  const status = await git(
    checkout,
    ['status', '--porcelain=v2', '-z', '--ignore-submodules=none', '--untracked-files=no'],
    { timeoutMs: KEEP_GIT_TIMEOUT_MS },
  )
  if (status.code !== 0) throw new Error(firstLine(status.stderr) || 'git status failed')
  const entries = status.stdout.split('\0')
  const found: string[] = []
  for (let at = 0; at < entries.length; at += 1) {
    const entry = entries[at]!
    const parts = entry.split(' ')
    const kind = parts[0]
    const pathAt = kind === '1' ? 8 : kind === '2' ? 9 : kind === 'u' ? 10 : -1
    if (kind === '2') at += 1
    if (pathAt < 0) continue
    const sub = parts[2] ?? 'N...'
    if (sub.startsWith('S') && sub !== 'S...') found.push(parts.slice(pathAt).join(' '))
  }
  return found
}

/** Write the change from `base` to `tip` as a binary patch into `file`, bytes untouched by JavaScript. */
export async function writePatch(
  git: GitCommand,
  repo: string,
  base: string,
  tip: string,
  file: string,
): Promise<number> {
  git = keepGit(git)
  const diff = await git(
    repo,
    [...DIFF_CONFIG, ...DIFF_ARGS, `--output=${file}`, base, tip, '--'],
    {
      timeoutMs: KEEP_GIT_TIMEOUT_MS,
    },
  )
  if (diff.code !== 0) throw new Error(firstLine(diff.stderr) || 'git diff failed')
  return existsSync(file) ? lstatSync(file).size : 0
}

type BackupEntry = {
  /** Relative to the root, with forward slashes, as git names it. */
  path: string
  existed: boolean
  /** The saved copy inside the backup folder. */
  copy?: string
  link?: string
  mode?: number
  /**
   * What the apply will leave at this path, worked out before it runs: the
   * SHA-256 of the bytes, or `gone`. Put-back only touches a path that still
   * holds this (or nothing): anything else was changed by someone meanwhile.
   */
  after?: string
}

/** What putting a backup back did. */
export type RestoreResult = {
  /** Paths that should have been put back but could not be written. */
  left: string[]
  /** Paths left as they are because they changed after the apply wrote them. */
  changed: string[]
}

type BackupManifest = { root: string; entries: BackupEntry[]; createdDirs: string[] }

const MANIFEST = 'manifest.json'
/** Names the copies of files somebody changed since: those stay for the person to look at. */
const LEFT_ALONE = 'left-alone.json'

/** Thrown when the folder was touched and could not be put back completely. */
export class KeepRestoreError extends Error {}

/**
 * Apply a patch file at a repository root, all of it or none of it. `git apply
 * --check` with the same options proves it fits first. Before anything is
 * written, every path the patch touches is copied byte for byte into
 * `backupDir` with a manifest, so a failure part-way (a timeout, a file locked
 * by an editor) puts those paths back exactly, deletes what the apply created,
 * and says so. The manifest outlives a crash: `restoreBackup` uses it at the
 * next start. Ignored and untouched files are never read or written.
 */
export async function applyPatch(
  git: GitCommand,
  root: string,
  patchFile: string,
  backupDir: string,
): Promise<void> {
  const kept = keepGit(git)
  // The person asked for these files in their folder, so the repository's own filters write them.
  git = (cwd, args, options) => kept(cwd, args, { ...options, userAction: true })
  const check = await git(root, [...APPLY_CONFIG, ...APPLY_ARGS, '--check', patchFile], {
    timeoutMs: KEEP_GIT_TIMEOUT_MS,
  })
  if (check.code !== 0)
    throw new Error(
      `These changes do not fit the folder as it is now: ${gitSentence(check.stderr)} Nothing was changed.`,
    )
  const listed = await git(root, [...APPLY_CONFIG, 'apply', '-p1', '--numstat', '-z', patchFile], {
    timeoutMs: KEEP_GIT_TIMEOUT_MS,
  })
  if (listed.code !== 0)
    throw new Error(
      `These changes could not be read: ${gitSentence(listed.stderr)} Nothing was changed.`,
    )
  const paths = [
    ...new Set(
      listed.stdout
        .split('\0')
        .filter(Boolean)
        .map((line) => line.split('\t').slice(2).join('\t'))
        .filter(Boolean),
    ),
  ]
  const manifest = writeBackup(root, paths, backupDir)
  await predictAfter(git, root, patchFile, backupDir, manifest)

  const apply = await git(root, [...APPLY_CONFIG, ...APPLY_ARGS, patchFile], {
    timeoutMs: KEEP_GIT_TIMEOUT_MS,
  })
  if (apply.code === 0) return
  const result = restoreBackup(backupDir)
  const trouble = restoreTrouble(result, backupDir)
  if (trouble)
    throw new KeepRestoreError(
      `These changes could not be applied: ${gitSentence(apply.stderr)} ${trouble}`,
    )
  throw new Error(
    `These changes could not be applied: ${gitSentence(apply.stderr)} The folder was put back as it was.`,
  )
}

/** The sentences for a put-back that was not complete, or undefined when it was. */
export function restoreTrouble(result: RestoreResult, backupDir: string): string | undefined {
  const parts: string[] = []
  const list = (paths: string[]) => paths.slice(0, 5).join(', ') + (paths.length > 5 ? ', …' : '')
  if (result.changed.length > 0)
    parts.push(
      `${list(result.changed)} changed after the apply wrote ${result.changed.length === 1 ? 'it' : 'them'}, so ${result.changed.length === 1 ? 'it was' : 'they were'} left as ${result.changed.length === 1 ? 'it is' : 'they are'}.`,
    )
  if (result.left.length > 0) parts.push(`${list(result.left)} could not be put back.`)
  if (parts.length === 0) return undefined
  return `${parts.join(' ')} The earlier copies are in ${backupDir}.`
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/**
 * Work out what the apply will leave at every path: the same patch applied with
 * the person's repository (its config, filters and line-ending settings) to a
 * scratch work tree holding the backed-up files and the tracked .gitattributes.
 * Recorded in the manifest before the real apply. If it cannot be worked out,
 * nothing is recorded and put-back leaves every path that differs from its copy.
 */
async function predictAfter(
  git: GitCommand,
  root: string,
  patchFile: string,
  backupDir: string,
  manifest: BackupManifest,
): Promise<void> {
  const scratch = path.join(backupDir, 'after')
  try {
    const gitDir = (await git(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim()
    if (!gitDir) return
    mkdirSync(scratch, { recursive: true })
    const attributes = await git(root, ['ls-files', '-z', '--', ':(glob)**/.gitattributes'])
    for (const relative of attributes.stdout.split('\0').filter(Boolean)) {
      const from = path.join(root, ...relative.split('/'))
      if (!existsOnThisComputer(from, root)) continue
      const to = path.join(scratch, ...relative.split('/'))
      mkdirSync(path.dirname(to), { recursive: true })
      copyFileSync(from, to)
    }
    for (const entry of manifest.entries) {
      if (!entry.copy) continue
      const to = path.join(scratch, ...entry.path.split('/'))
      mkdirSync(path.dirname(to), { recursive: true })
      copyFileSync(path.join(backupDir, entry.copy), to)
    }
    const dry = await git(scratch, [...APPLY_CONFIG, ...APPLY_ARGS, patchFile], {
      env: {
        GIT_DIR: gitDir,
        GIT_WORK_TREE: scratch,
        GIT_INDEX_FILE: path.join(backupDir, 'after.index'),
      },
      timeoutMs: KEEP_GIT_TIMEOUT_MS,
    })
    if (dry.code !== 0) return
    for (const entry of manifest.entries) {
      if (entry.link !== undefined) continue
      const out = path.join(scratch, ...entry.path.split('/'))
      entry.after = existsSync(out) ? sha256(readFileSync(out)) : 'gone'
    }
    writeFileSync(path.join(backupDir, MANIFEST), JSON.stringify(manifest))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
    rmSync(path.join(backupDir, 'after.index'), { force: true })
  }
}

function inside(root: string, relative: string): string {
  const full = path.resolve(root, ...relative.split('/'))
  const rel = path.relative(root, full)
  if (
    !rel ||
    rel.startsWith('..') ||
    path.isAbsolute(rel) ||
    // Its folders may be links; the path itself is only read as one (`lstat`, `readlink`).
    !staysOnThisComputerSync(path.dirname(full), root)
  )
    throw new Error(`The change names a path outside the folder: ${relative}. Nothing was changed.`)
  return full
}

function writeBackup(root: string, paths: string[], backupDir: string): BackupManifest {
  mkdirSync(backupDir, { recursive: true })
  const entries: BackupEntry[] = []
  const createdDirs = new Set<string>()
  paths.forEach((relative, at) => {
    const full = inside(root, relative)
    let stat: ReturnType<typeof lstatSync> | undefined
    try {
      stat = lstatSync(full)
    } catch {
      stat = undefined
    }
    if (!stat) {
      entries.push({ path: relative, existed: false })
      // Folders the apply will create for it, deepest last.
      let dir = path.dirname(full)
      while (dir !== root && dir.startsWith(root) && !existsSync(dir)) {
        createdDirs.add(dir)
        dir = path.dirname(dir)
      }
      return
    }
    if (stat.isSymbolicLink()) {
      entries.push({ path: relative, existed: true, link: readlinkSync(full), mode: stat.mode })
      return
    }
    if (!stat.isFile())
      throw new Error(`The change would replace the folder ${relative}. Nothing was changed.`)
    const copy = `${at}.bin`
    copyFileSync(full, path.join(backupDir, copy))
    entries.push({ path: relative, existed: true, copy, mode: stat.mode })
  })
  const manifest: BackupManifest = {
    root,
    entries,
    createdDirs: [...createdDirs].sort((a, b) => b.length - a.length),
  }
  writeFileSync(path.join(backupDir, MANIFEST), JSON.stringify(manifest))
  return manifest
}

/** Whether a backup folder holds a manifest, which means its folder may have been touched. */
export function hasBackup(backupDir: string): boolean {
  return existsSync(path.join(backupDir, MANIFEST))
}

/** Whether a backup folder holds copies the person was told about. They are never replayed. */
export function holdsLeftCopies(backupDir: string): boolean {
  return existsSync(path.join(backupDir, LEFT_ALONE))
}

type PathState =
  { kind: 'absent' } | { kind: 'link' } | { kind: 'file'; bytes: Buffer; mode: number }

function stateOf(full: string): PathState {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(full)
  } catch {
    return { kind: 'absent' }
  }
  if (!stat.isFile()) return { kind: 'link' }
  return { kind: 'file', bytes: readFileSync(full), mode: stat.mode }
}

function setMode(full: string, mode: number | undefined, current: number | undefined): void {
  if (mode === undefined || (current !== undefined && (current & 0o7777) === (mode & 0o7777)))
    return
  try {
    chmodSync(full, mode & 0o7777)
  } catch {
    // Modes are advisory on Windows.
  }
}

/**
 * Put the paths of a backup back as they were, but only where nobody changed
 * them after the apply: a path is written back (or deleted, if it did not exist)
 * only when it still holds exactly what the apply left there (`after`) or holds
 * nothing. A path that already holds its saved bytes only gets its mode back. Any
 * other path was changed by someone since, an edit saved during the apply or
 * after a crash, and is left as it is and named. Folders the apply created are
 * removed when empty. Synchronous, so it can run before the server answers
 * anyone after a restart. Afterwards the manifest names only what is still to be put
 * back: the person goes on with the other files, and a later try must not touch them.
 */
export function restoreBackup(backupDir: string): RestoreResult {
  const manifest = JSON.parse(
    readFileSync(path.join(backupDir, MANIFEST), 'utf8'),
  ) as BackupManifest
  const result: RestoreResult = { left: [], changed: [] }
  for (const entry of manifest.entries) {
    try {
      const full = inside(manifest.root, entry.path)
      const now = stateOf(full)
      const wroteIt =
        entry.after !== undefined &&
        (entry.after === 'gone'
          ? now.kind === 'absent'
          : now.kind === 'file' && sha256(now.bytes) === entry.after)
      if (!entry.existed) {
        if (now.kind === 'absent') continue
        if (!wroteIt) {
          result.changed.push(entry.path)
          continue
        }
        try {
          rmSync(full, { force: true })
        } catch {
          result.left.push(entry.path)
        }
        continue
      }
      if (entry.link !== undefined) {
        // Links carry no bytes to compare; they are put back as before.
        mkdirSync(path.dirname(full), { recursive: true })
        rmSync(full, { force: true })
        symlinkSync(entry.link, full)
        continue
      }
      const saved = readFileSync(path.join(backupDir, entry.copy!))
      if (now.kind === 'file' && now.bytes.equals(saved)) {
        // Unchanged bytes (a file the apply could not replace, or a mode-only
        // change): only the mode can differ.
        setMode(full, entry.mode, now.mode)
        continue
      }
      if (now.kind !== 'absent' && !wroteIt) {
        result.changed.push(entry.path)
        continue
      }
      try {
        mkdirSync(path.dirname(full), { recursive: true })
        if (now.kind === 'link') rmSync(full, { force: true })
        writeFileSync(full, saved)
        setMode(full, entry.mode, undefined)
      } catch {
        result.left.push(entry.path)
      }
    } catch {
      result.left.push(entry.path)
    }
  }
  for (const dir of manifest.createdDirs) {
    try {
      rmdirSync(dir)
    } catch {
      // Not empty (something else is in it now) or already gone.
    }
  }
  if (result.left.length + result.changed.length > 0) {
    const named = (paths: string[]) => manifest.entries.filter(({ path }) => paths.includes(path))
    try {
      if (result.changed.length > 0)
        appendFileSync(
          path.join(backupDir, LEFT_ALONE),
          `${JSON.stringify(named(result.changed))}\n`,
        )
      if (result.left.length > 0) {
        const next = path.join(backupDir, `${MANIFEST}.next`)
        writeFileSync(next, JSON.stringify({ ...manifest, entries: named(result.left) }))
        renameSync(next, path.join(backupDir, MANIFEST))
      } else rmSync(path.join(backupDir, MANIFEST), { force: true })
    } catch {
      // The whole manifest stays, so that nothing it names is lost.
    }
  }
  return result
}
