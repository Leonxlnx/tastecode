import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { runGit } from '@harness/proc/git'
import type { Worktree } from './worktree.js'

/**
 * The files a project keeps on this computer only, taken along into a new checkout.
 *
 * A checkout has what is committed, and a project's `.env` is not: without it the app the agent
 * starts there has no settings, and the agent guesses why. So the files of `LOCAL` that git
 * ignores are copied, and whatever else a `.worktreeinclude` in the project's top folder names
 * (patterns as in .gitignore, the name other tools read too). Tracked files never: the checkout
 * has its own. Links are not followed, and nothing that is there already is replaced.
 */
const LOCAL = /^(?:\.env(?:\..+)?|\.envrc|\.dev\.vars(?:\..+)?)$/i
export const INCLUDE_FILE = '.worktreeinclude'

const LIST_TIMEOUT_MS = 60_000
/** What `.worktreeinclude` may name at most, so that a chat never waits for a huge folder. */
const MOST_FILES = 2_000
const MOST_BYTES = 256 * 1024 * 1024

const entries = (stdout: string) => stdout.split('\0').filter(Boolean)

async function topOf(folder: string): Promise<string> {
  const { stdout } = await runGit(['rev-parse', '--show-toplevel'], {
    cwd: folder,
    timeoutMs: LIST_TIMEOUT_MS,
  })
  return path.resolve(folder, stdout.trim())
}

/** Those of `files` that git ignores in a folder; none when it can't say. */
async function ignoredIn(folder: string, files: string[]): Promise<string[]> {
  if (files.length === 0) return []
  // Exit code 1: not one of them.
  return runGit(['check-ignore', '-z', '--stdin'], {
    cwd: folder,
    timeoutMs: LIST_TIMEOUT_MS,
    input: `${files.join('\0')}\0`,
  }).then(
    ({ stdout }) => entries(stdout),
    () => [],
  )
}

/** The files `.worktreeinclude` names, of those git ignores; none when that is too many. */
async function includedFiles(top: string): Promise<string[]> {
  const include = path.join(top, INCLUDE_FILE)
  if (!(await lstat(include).catch(() => undefined))?.isFile()) return []
  const named = await runGit(
    ['ls-files', '--others', '--ignored', `--exclude-from=${include}`, '-z'],
    { cwd: top, timeoutMs: LIST_TIMEOUT_MS },
  ).then(
    ({ stdout }) => entries(stdout),
    () => [],
  )
  // Half a folder of dependencies is worse than none of it.
  if (named.length > MOST_FILES) return []
  let bytes = 0
  for (const file of named) {
    bytes += (await lstat(path.join(top, file)).catch(() => undefined))?.size ?? 0
    if (bytes > MOST_BYTES) return []
  }
  // Untracked but not ignored is work in progress, which has its own way over.
  return ignoredIn(top, named)
}

/** The project's local files, as paths from its top folder with forward slashes. */
export async function localFiles(top: string): Promise<string[]> {
  // `--directory`: a folder ignored as a whole (node_modules) is one entry, not read through.
  const { stdout } = await runGit(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
    { cwd: top, timeoutMs: LIST_TIMEOUT_MS },
  )
  // A folder of such a name (`.env/`, a Python environment) ends in a slash and is none.
  const found = new Set(entries(stdout).filter((file) => LOCAL.test(file.split('/').at(-1)!)))
  for (const file of await includedFiles(top)) found.add(file)
  return [...found].sort()
}

/** Whether a file's folder, there already or not, is reached without going through a link. */
async function reachable(root: string, file: string): Promise<boolean> {
  let folder = root
  for (const part of file.split('/').slice(0, -1)) {
    folder = path.join(folder, part)
    const info = await lstat(folder).catch(() => undefined)
    if (!info) return true
    if (!info.isDirectory()) return false
  }
  return true
}

/** Copies the project's local files into a checkout just made; the ones that are there now. */
export async function copyLocalFiles(worktree: Worktree): Promise<string[]> {
  const top = await topOf(worktree.repoPath)
  // Only what git ignores in the checkout too: its branch can have other rules, and a commit
  // there must never take the project's keys along.
  const files = await ignoredIn(worktree.path, await localFiles(top))
  const copied: string[] = []
  for (const file of files) {
    const from = path.join(top, file)
    const to = path.join(worktree.path, file)
    try {
      // git reads through a folder link (a junction on Windows): what it finds there is not the
      // project's.
      if (!(await lstat(from)).isFile() || !(await reachable(top, file))) continue
      if (!(await reachable(worktree.path, file))) continue
      await mkdir(path.dirname(to), { recursive: true })
      await copyFile(from, to, constants.COPYFILE_EXCL)
      copied.push(file)
    } catch {
      // It is there already, or can't be read: the checkout does without it.
    }
  }
  return copied
}

/**
 * Takes the copies out of a checkout again, those still the same as in the folder it was made
 * from: what is left is what was made in it. Which files were taken out.
 */
export async function dropLocalCopies(worktree: Worktree): Promise<string[]> {
  const top = await topOf(worktree.repoPath)
  const dropped: string[] = []
  for (const file of await localFiles(top)) {
    const own = path.join(top, file)
    const copy = path.join(worktree.path, file)
    try {
      // Through a folder link the "copy" can be the project's own file, and its only one.
      if (!(await reachable(worktree.path, file)) || !(await reachable(top, file))) continue
      const info = await lstat(copy)
      if (!info.isFile() || info.size !== (await lstat(own)).size) continue
      if (!(await readFile(copy)).equals(await readFile(own))) continue
      await rm(copy)
      dropped.push(file)
    } catch {
      // Never copied, or gone.
    }
  }
  return dropped
}
