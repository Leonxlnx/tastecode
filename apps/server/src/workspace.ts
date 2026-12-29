import { GitError, runGit } from '@harness/proc/git'

export type WorkspaceInfo = {
  branch?: string
  added: number
  removed: number
  dirtyFiles: number
}

const READ_TIMEOUT_MS = 8_000
/**
 * How long git may write or delete a whole checkout. Minutes on a large repository, with
 * Git LFS or behind a virus scanner; stopped part-way it leaves a tree that is neither the
 * old one nor the new one.
 */
export const CHECKOUT_TIMEOUT_MS = 10 * 60_000
const EMPTY: WorkspaceInfo = { added: 0, removed: 0, dirtyFiles: 0 }

/**
 * Branch and uncommitted-change size for the composer shelf.
 *
 * Knowing which branch an agent is about to edit, and how much is already
 * uncommitted, is the difference between confidently sending a task and
 * checking a terminal first.
 *
 * Never throws: a folder that is not a repo is a normal case, not an error.
 */
export async function readWorkspace(path: string): Promise<WorkspaceInfo> {
  const branch = await currentBranch(path)
  if (branch === undefined) return EMPTY

  const stat = await git(path, ['diff', '--numstat', 'HEAD'])
  if (stat === undefined) return { branch, ...EMPTY }

  let added = 0
  let removed = 0
  let dirtyFiles = 0
  for (const line of stat.split('\n')) {
    if (line.trim() === '') continue
    const [a, r] = line.split('\t')
    // Binary files report "-", which is not a number and not a failure.
    added += Number(a) || 0
    removed += Number(r) || 0
    dirtyFiles += 1
  }

  return { branch, added, removed, dirtyFiles }
}

/** Local branches available to start work from, with the checked-out branch first. */
export async function listWorkspaceBranches(path: string): Promise<string[]> {
  return (await workspaceBranches(path)).branches
}

export async function workspaceBranches(path: string) {
  const current = await currentBranch(path)
  // `%(refname:short)` turns a branch that shares its name with a tag into
  // `heads/<name>`, which neither `git switch` nor `refs/heads/<name>` accepts.
  const output = await git(path, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)',
    '--sort=refname',
    'refs/heads',
  ])
  const tips: Record<string, string> = Object.create(null)
  const branches: string[] = []
  for (const line of output?.split('\n') ?? []) {
    const [ref, oid] = line.split('\0')
    if (!ref?.startsWith(HEADS) || !oid) continue
    const name = ref.slice(HEADS.length)
    branches.push(name)
    tips[name] = oid
  }
  return {
    tips,
    branches:
      current && branches.includes(current)
        ? [current, ...branches.filter((branch) => branch !== current)]
        : branches,
  }
}

const SWITCH_ERROR_LENGTH = 240
const OVERWRITTEN_LOCAL =
  /^error:\s*Your local changes to the following files would be overwritten by (?:checkout|switch|merge):/i
const OVERWRITTEN_UNTRACKED =
  /^error:\s*The following untracked working tree files would be (?:overwritten|removed) by (?:checkout|switch|merge):/i
const UNRESOLVED_INDEX = /^error:\s*you need to resolve your current index first/i
const USED_BY_WORKTREE =
  /^(?:fatal|error):\s*'[^']+' is already (?:used by worktree|checked out) at '([^']+)'/i

/** Switch the project checkout without allowing an arbitrary git revision. */
export async function switchWorkspaceBranch(
  path: string,
  branch: string,
  check?: (path: string) => Promise<void>,
): Promise<WorkspaceInfo> {
  const branches = await listWorkspaceBranches(path)
  if (!branches.includes(branch)) throw new Error(`unknown local branch: ${branch}`)

  if (check) await check(path)
  try {
    // Chosen in the branch menu, so the repository's post-checkout hook and filters run.
    await runGit(['switch', '--quiet', '--end-of-options', branch], {
      cwd: path,
      userAction: true,
      env: { LC_ALL: 'C' },
      timeoutMs: CHECKOUT_TIMEOUT_MS,
    })
  } catch (error) {
    const stderr = error instanceof GitError ? error.stderr.trim() : ''
    throw new Error(formatSwitchBranchError(branch, stderr))
  }

  return readWorkspace(path)
}

/**
 * Turn `git switch` stderr into a concise one-sentence error.
 *
 * When local edits or untracked files would be overwritten, git lists every
 * conflicting path in full; summarizing the count keeps the composer banner
 * readable even when dozens of files are dirty.
 */
export function formatSwitchBranchError(branch: string, stderr: string): string {
  const lines = stderr.split(/\r?\n/)
  let hasLocal = false
  let hasUntracked = false
  const localFiles: string[] = []
  const untrackedFiles: string[] = []

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (OVERWRITTEN_LOCAL.test(trimmed)) {
      hasLocal = true
      localFiles.push(...collectIndentedPaths(lines, index + 1))
    } else if (OVERWRITTEN_UNTRACKED.test(trimmed)) {
      hasUntracked = true
      untrackedFiles.push(...collectIndentedPaths(lines, index + 1))
    }
  }

  if (hasLocal && hasUntracked) {
    if (localFiles.length > 0 && untrackedFiles.length > 0) {
      return `Cannot switch to ${branch}: local changes to ${fileCount(localFiles.length)} and ${untrackedFiles.length} untracked ${fileNoun(untrackedFiles.length)} would be overwritten. Commit, stash, or move them first.`
    }
    return `Cannot switch to ${branch}: local changes and untracked files would be overwritten. Commit, stash, or move them first.`
  }

  if (hasLocal) {
    if (localFiles.length === 1) {
      return `Cannot switch to ${branch}: local changes to ${localFiles[0]} would be overwritten. Commit or stash them first.`
    }
    if (localFiles.length > 1) {
      return `Cannot switch to ${branch}: local changes to ${localFiles.length} files would be overwritten. Commit or stash them first.`
    }
    return `Cannot switch to ${branch}: local changes would be overwritten. Commit or stash them first.`
  }

  if (hasUntracked) {
    if (untrackedFiles.length === 1) {
      return `Cannot switch to ${branch}: untracked file ${untrackedFiles[0]} would be overwritten. Move or remove it first.`
    }
    if (untrackedFiles.length > 1) {
      return `Cannot switch to ${branch}: ${untrackedFiles.length} untracked files would be overwritten. Move or remove them first.`
    }
    return `Cannot switch to ${branch}: untracked files would be overwritten. Move or remove them first.`
  }

  if (lines.some((line) => UNRESOLVED_INDEX.test(line.trim()))) {
    return `Cannot switch to ${branch}: resolve the merge conflicts first.`
  }

  for (const line of lines) {
    const match = USED_BY_WORKTREE.exec(line.trim())
    if (match?.[1]) {
      return `Cannot switch to ${branch}: already checked out at ${match[1]}.`
    }
  }

  const summary = lines
    .map((line) => line.trim())
    .filter((line) => line && !/^hint:/i.test(line) && !/^aborting$/i.test(line))
    .map((line) => line.replace(/^(?:fatal|error):\s*/i, ''))
    .slice(0, 2)
    .join(' ')

  if (!summary) return `Could not switch to ${branch}.`
  if (summary.length <= SWITCH_ERROR_LENGTH) return summary
  return `${summary.slice(0, SWITCH_ERROR_LENGTH - 1).trimEnd()}…`
}

function collectIndentedPaths(lines: readonly string[], startIndex: number): string[] {
  const files: string[] = []
  for (let index = startIndex; index < lines.length; index += 1) {
    const line = lines[index]!
    if (!/^\s+\S/.test(line)) break
    const file = line.trim()
    if (file && file !== '...') files.push(file)
  }
  return files
}

function fileNoun(count: number): string {
  return count === 1 ? 'file' : 'files'
}

function fileCount(count: number): string {
  return `${count} ${fileNoun(count)}`
}

const HEADS = 'refs/heads/'

/**
 * The checked-out branch's exact name, or `HEAD` when detached.
 *
 * `rev-parse --abbrev-ref` disambiguates against tags the same way
 * `%(refname:short)` does, so the full symbolic ref is read instead.
 */
export async function currentBranch(path: string): Promise<string | undefined> {
  const abbreviated = await git(path, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (abbreviated === undefined || abbreviated === 'HEAD') return abbreviated
  const ref = await git(path, ['symbolic-ref', '-q', 'HEAD'])
  return ref?.startsWith(HEADS) ? ref.slice(HEADS.length) : abbreviated
}

/** What git reports for a checkout: its branch and changed paths, at most `limit` of them. */
export type WorkspaceChanges = { branch?: string; changes: string[]; more: number }

/**
 * The branch and `git status` of a checkout, each change as its two status
 * letters and path ("M src/a.ts", "?? notes.md", "R new.ts <- old.ts").
 * The branch is left out when HEAD is detached. Undefined when the folder is
 * no repository or git does not answer.
 */
export async function workspaceChanges(
  path: string,
  limit = 60,
): Promise<WorkspaceChanges | undefined> {
  let status: string
  try {
    // One process reports the branch and the changes.
    // Not trimmed: the first entry's status can begin with a space.
    ;({ stdout: status } = await runGit(
      ['status', '--porcelain=v1', '--branch', '-z', '--untracked-files=normal'],
      { cwd: path, timeoutMs: READ_TIMEOUT_MS, submodules: 'configured' },
    ))
  } catch {
    return undefined
  }
  const records = status.split('\0')
  // Porcelain output is never translated, so its branch line can be read.
  const branch = records[0]?.startsWith('## ') ? statusBranch(records.shift()!.slice(3)) : undefined
  const changes: string[] = []
  let count = 0
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!
    if (record.length < 4) continue
    const code = record.slice(0, 2)
    let entry = `${code.trim()} ${record.slice(3)}`
    // A rename or copy names its source in the next record.
    if (code[0] === 'R' || code[0] === 'C') {
      index += 1
      if (records[index]) entry += ` <- ${records[index]}`
    }
    count += 1
    if (changes.length < limit) changes.push(entry)
  }
  return {
    ...(branch === undefined ? {} : { branch }),
    changes,
    more: count - changes.length,
  }
}

/**
 * The branch in a status branch line: "main", "main...origin/main [ahead 1]",
 * "No commits yet on main", or "HEAD (no branch)" when detached. A branch name
 * holds neither a space nor "..".
 */
function statusBranch(line: string): string | undefined {
  if (line.startsWith('HEAD (no branch)')) return undefined
  const name = line.replace(/^(?:No commits yet|Initial commit) on /, '')
  return name.split('...')[0]!.split(' ')[0] || undefined
}

async function git(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(args, { cwd, timeoutMs: READ_TIMEOUT_MS })
    return stdout.trim()
  } catch {
    return undefined
  }
}
