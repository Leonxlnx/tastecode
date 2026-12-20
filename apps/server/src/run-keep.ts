import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PRODUCT_NAME } from '@harness/contracts'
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
 * Save everything in a checkout that is not committed (tracked edits, deletions,
 * untracked files; not ignored ones) as one commit on the branch it has checked
 * out, then make its index match so `git worktree remove` without force accepts it.
 * Undefined when there was nothing to save. Throws, changing nothing, when the
 * checkout is not on a branch or git cannot do it. No hook runs and nothing is
 * signed: the commit is made with plumbing on a temporary index.
 */
export async function saveWork(
  git: GitCommand,
  checkout: string,
  message: string,
): Promise<SavedWork | undefined> {
  const symbolic = await git(checkout, ['symbolic-ref', '-q', 'HEAD'])
  const ref = symbolic.stdout.trim()
  if (symbolic.code !== 0 || !ref.startsWith('refs/heads/'))
    throw new Error('its checkout is not on a branch')
  const head = await git(checkout, ['rev-parse', '--verify', 'HEAD'])
  const parent = head.stdout.trim()
  if (head.code !== 0 || !parent) throw new Error(firstLine(head.stderr) || 'git cannot read it')

  const indexDir = await mkdtemp(path.join(os.tmpdir(), 'harness-run-save-'))
  const env = { GIT_INDEX_FILE: path.join(indexDir, 'index') }
  try {
    const step = async (args: string[], extra: Record<string, string> = {}) => {
      const result = await git(checkout, args, {
        env: { ...env, ...extra },
        timeoutMs: KEEP_GIT_TIMEOUT_MS,
      })
      if (result.code !== 0) throw new Error(firstLine(result.stderr) || `git ${args[0]} failed`)
      return result.stdout.trim()
    }
    await step(['read-tree', parent])
    await step(['add', '-A', '--', ':/'])
    const tree = await step(['write-tree'])
    const before = await step(['rev-parse', `${parent}^{tree}`])
    if (tree === before) return undefined
    return await commitSaved(git, checkout, ref, parent, tree, message)
  } finally {
    rmSync(indexDir, { recursive: true, force: true })
  }
}

async function commitSaved(
  git: GitCommand,
  checkout: string,
  ref: string,
  parent: string,
  tree: string,
  message: string,
): Promise<SavedWork> {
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
  // Only if the branch did not move meanwhile.
  const moved = await git(checkout, [
    'update-ref',
    '-m',
    message.split('\n')[0]!,
    ref,
    commit,
    parent,
  ])
  if (moved.code !== 0) throw new Error(firstLine(moved.stderr) || 'its branch moved meanwhile')
  // The real index now matches the saved commit, so the checkout reads as clean.
  const reset = await git(checkout, ['read-tree', commit], { timeoutMs: KEEP_GIT_TIMEOUT_MS })
  if (reset.code !== 0) throw new Error(firstLine(reset.stderr) || 'git read-tree failed')
  await git(checkout, ['update-index', '-q', '--refresh'], { timeoutMs: KEEP_GIT_TIMEOUT_MS })
  return { branch: ref.slice('refs/heads/'.length), commit }
}

/** Submodules whose pointer differs between two commits. */
export async function changedSubmodules(
  git: GitCommand,
  repo: string,
  base: string,
  tip: string,
): Promise<string[]> {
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
}

type BackupManifest = { root: string; entries: BackupEntry[]; createdDirs: string[] }

const MANIFEST = 'manifest.json'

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
  writeBackup(root, paths, backupDir)

  const apply = await git(root, [...APPLY_CONFIG, ...APPLY_ARGS, patchFile], {
    timeoutMs: KEEP_GIT_TIMEOUT_MS,
  })
  if (apply.code === 0) return
  const left = restoreBackup(backupDir)
  if (left.length > 0)
    throw new KeepRestoreError(
      `These changes could not be applied (${firstLine(apply.stderr)}), and ${left.length} file${left.length === 1 ? '' : 's'} could not be put back: ${left.slice(0, 5).join(', ')}. Their earlier copies are in ${backupDir}.`,
    )
  throw new Error(
    `These changes could not be applied: ${gitSentence(apply.stderr)} The folder was put back as it was.`,
  )
}

function inside(root: string, relative: string): string {
  const full = path.resolve(root, ...relative.split('/'))
  const rel = path.relative(root, full)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
    throw new Error(`The change names a path outside the folder: ${relative}. Nothing was changed.`)
  return full
}

function writeBackup(root: string, paths: string[], backupDir: string): void {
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
}

/** Whether a backup folder holds a manifest, which means its folder may have been touched. */
export function hasBackup(backupDir: string): boolean {
  return existsSync(path.join(backupDir, MANIFEST))
}

/** Whether `full` is a plain file with exactly the bytes of `saved`. */
function holdsBytes(full: string, saved: string): boolean {
  try {
    if (!lstatSync(full).isFile()) return false
    return readFileSync(full).equals(readFileSync(saved))
  } catch {
    return false
  }
}

/**
 * Put every path of a backup back as it was: saved bytes, links and modes
 * restored, paths that did not exist deleted, the folders the apply created
 * removed when empty. Synchronous, so it can run before the server answers
 * anyone after a restart. Returns the paths it could not restore.
 */
export function restoreBackup(backupDir: string): string[] {
  const manifest = JSON.parse(
    readFileSync(path.join(backupDir, MANIFEST), 'utf8'),
  ) as BackupManifest
  const left: string[] = []
  for (const entry of manifest.entries) {
    try {
      const full = inside(manifest.root, entry.path)
      if (!entry.existed) {
        rmSync(full, { force: true })
        continue
      }
      mkdirSync(path.dirname(full), { recursive: true })
      if (entry.link !== undefined) {
        rmSync(full, { force: true })
        symlinkSync(entry.link, full)
        continue
      }
      const saved = path.join(backupDir, entry.copy!)
      // A file the apply could not replace (held open by another program) still
      // holds its saved bytes: it is back already, and writing it would fail.
      if (holdsBytes(full, saved)) continue
      try {
        if (lstatSync(full).isSymbolicLink()) rmSync(full, { force: true })
      } catch {
        // Gone: the copy below makes it again.
      }
      copyFileSync(saved, full)
      if (entry.mode !== undefined) {
        try {
          chmodSync(full, entry.mode & 0o7777)
        } catch {
          // Modes are advisory on Windows.
        }
      }
    } catch {
      left.push(entry.path)
    }
  }
  for (const dir of manifest.createdDirs) {
    try {
      rmdirSync(dir)
    } catch {
      // Not empty (something else is in it now) or already gone.
    }
  }
  return left
}
