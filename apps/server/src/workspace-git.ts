import { GitError, runGit } from '@harness/proc/git'
import { linkOf, linkSettings, parseSettings } from './branch-link.js'
import { ownershipRefusal } from './git-ownership.js'

const HEADS = 'refs/heads/'
const READ_TIMEOUT_MS = 10_000
// Commit hooks (formatters, lint-staged) and a credential helper's first
// sign-in can take far longer than a read.
const WRITE_TIMEOUT_MS = 120_000
const OUTPUT_LIMIT = 4 * 1024 * 1024
const ERROR_LINES = 4
const ERROR_LENGTH = 600

export type GitCommandResult = { code: number; stdout: string; stderr: string }

/** One git process in a checkout. Never throws: a process that cannot start or finish is code -1. */
export type GitCommand = (
  cwd: string,
  args: string[],
  options?: {
    stdin?: string
    timeoutMs?: number
    env?: Record<string, string | undefined>
    /** The user asked for this command, so the repository's hooks and settings apply. */
    userAction?: boolean
  },
) => Promise<GitCommandResult>

export const runGitCommand: GitCommand = async (cwd, args, options = {}) => {
  try {
    const { stdout, stderr } = await runGit(args, {
      cwd,
      timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS,
      maxBuffer: OUTPUT_LIMIT,
      stopAtExit: true,
      ...(options.stdin === undefined ? {} : { input: options.stdin }),
      ...(options.env ? { env: options.env } : {}),
      ...(options.userAction ? { userAction: true } : {}),
    })
    return { code: 0, stdout, stderr }
  } catch (error) {
    if (error instanceof GitError && typeof error.code === 'number')
      return { code: error.code, stdout: error.stdout, stderr: error.stderr }
    return {
      code: -1,
      stdout: '',
      stderr:
        error instanceof GitError && error.code === 'ENOENT'
          ? 'Git could not start. Check that it is installed.'
          : 'Git did not finish in time.',
    }
  }
}

/**
 * Commit the checkout's changes with the user's message.
 *
 * Stages every change the Review tab shows, untracked files included when
 * asked, and commits it. A project opened at a repository subfolder reviews
 * only that folder, so only that folder is staged and committed; changes the
 * user staged elsewhere stay staged. The message travels on stdin.
 */
export async function commitCheckout(
  cwd: string,
  request: { message: string; includeUntracked: boolean },
  git: GitCommand = runGitCommand,
): Promise<{ commit: string; branch?: string }> {
  const prefix = await git(cwd, ['rev-parse', '--show-prefix'])
  if (prefix.code !== 0) throw notACheckout(cwd, prefix)
  // A path-limited commit is refused during a merge, so the repository root
  // commits without one.
  const scope = prefix.stdout.trim() ? ['--', '.'] : []

  // Staging would mark a conflicted file resolved with its markers still in it.
  const unmerged = await git(cwd, ['diff', '--name-only', '--diff-filter=U'])
  if (unmerged.code !== 0) throw gitError(unmerged, 'Git could not read the changes.')
  if (unmerged.stdout.trim()) throw new Error('Resolve the merge conflicts before committing.')

  const staged = await git(
    cwd,
    ['add', request.includeUntracked ? '--all' : '--update', ...scope],
    { timeoutMs: WRITE_TIMEOUT_MS, userAction: true },
  )
  if (staged.code !== 0) throw gitError(staged, 'Git could not stage the changes.')

  const committed = await git(cwd, ['commit', '--quiet', '--file=-', ...scope], {
    stdin: request.message,
    timeoutMs: WRITE_TIMEOUT_MS,
    userAction: true,
  })
  if (committed.code !== 0) {
    if (/nothing (?:added )?to commit|no changes added to commit/i.test(output(committed))) {
      throw new Error('There is nothing to commit.')
    }
    throw gitError(committed, 'Git did not create the commit.')
  }

  const [head, ref] = await Promise.all([
    git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    git(cwd, ['symbolic-ref', '--quiet', 'HEAD']),
  ])
  const commit = head.stdout.trim()
  if (head.code !== 0 || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit)) {
    throw new Error('Git created the commit but did not report it.')
  }
  const branch = branchOf(ref)
  return { commit, ...(branch ? { branch } : {}) }
}

/**
 * Push the checked-out branch to a branch of the same name and track it.
 *
 * The remote is the branch's push or upstream remote, else `origin`, else the
 * only remote. Never forces: a remote that moved on refuses the push.
 * Pushing under the same name means a branch that tracks `main` never
 * pushes into `main`.
 */
export async function pushCheckout(
  cwd: string,
  git: GitCommand = runGitCommand,
): Promise<{ branch: string; remote: string }> {
  const head = await git(cwd, ['symbolic-ref', '--quiet', 'HEAD'])
  if (head.code === 128 || head.code === -1) throw notACheckout(cwd, head)
  const ref = head.stdout.trim()
  const branch = branchOf(head)
  if (!branch) throw new Error('Check out a branch before pushing.')

  const [tracking, remotes, settings] = await Promise.all([
    git(cwd, [
      'for-each-ref',
      '--format=%(refname)%00%(push:remotename)%00%(upstream:remotename)',
      ref,
    ]),
    git(cwd, ['remote']),
    git(cwd, linkSettings(branch)),
  ])
  const fields = tracking.stdout
    .split(/\r?\n/)
    .find((line) => line.startsWith(`${ref}\u0000`))
    ?.split('\u0000')
  // HEAD names a branch with no commit yet.
  if (!fields) throw new Error('Commit something before pushing.')

  const link = linkOf(parseSettings(settings.stdout), branch)
  if (link.pull !== undefined) {
    throw new Error(
      `Only the author of pull request #${link.pull} can push to its branch. Start a new branch to push this work.`,
    )
  }
  if (link.address !== undefined && link.branch !== undefined) {
    // A fork's pull request, checked out here: its commits belong on the fork's branch, and the
    // branch's settings, which gh wrote, already say so.
    const name = link.repository ?? withoutCredentials(link.address)
    const pushed = await git(
      cwd,
      ['push', '--end-of-options', link.address, `${ref}:${HEADS}${link.branch}`],
      { timeoutMs: WRITE_TIMEOUT_MS, userAction: true },
    )
    if (pushed.code !== 0) throw pushFailure(pushed, name)
    return { branch, remote: name }
  }

  const names = remotes.stdout
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter(Boolean)
  const configured = [fields[1], fields[2]].find((name) => name && names.includes(name))
  const remote =
    configured ?? (names.includes('origin') ? 'origin' : names.length === 1 ? names[0] : undefined)
  if (!remote) {
    throw new Error(
      names.length
        ? 'This branch has no upstream and the checkout has several remotes. Push it once from a terminal to choose one.'
        : 'This checkout has no remote to push to.',
    )
  }

  const pushed = await git(
    cwd,
    ['push', '--set-upstream', '--end-of-options', remote, `${ref}:${ref}`],
    { timeoutMs: WRITE_TIMEOUT_MS, userAction: true },
  )
  if (pushed.code !== 0) throw pushFailure(pushed, remote)
  return { branch, remote }
}

function pushFailure(pushed: GitCommandResult, remote: string): Error {
  return /\[rejected\][^\n]*\((?:fetch first|non-fast-forward)\)/.test(pushed.stderr)
    ? new Error(
        `${remote} has commits this branch does not have. Pull them first, then push again.`,
      )
    : gitError(pushed, 'Git could not push the branch.')
}

/**
 * Start a new branch at HEAD and switch to it, keeping every uncommitted
 * change where it is (`git switch -c`), so the next commit lands there and
 * not on the branch the checkout was on. The name must be one git accepts
 * for a branch and must not exist yet: an existing branch is never reset.
 */
export async function createCheckoutBranch(
  cwd: string,
  branch: string,
  git: GitCommand = runGitCommand,
): Promise<{ branch: string }> {
  const head = await git(cwd, ['rev-parse', '--show-toplevel'])
  if (head.code !== 0) throw notACheckout(cwd, head)

  const name = branch.trim()
  // check-ref-format takes "@" (git reads it as HEAD elsewhere), so it is refused here.
  const valid =
    name.startsWith('-') || name === '@' || name === 'HEAD'
      ? undefined
      : await git(cwd, ['check-ref-format', '--branch', name])
  if (!valid || valid.code !== 0 || valid.stdout.trim() !== name) {
    throw new Error(`“${name}” can’t be a branch name.`)
  }

  const existing = await git(cwd, [
    'show-ref',
    '--verify',
    '--quiet',
    '--end-of-options',
    `${HEADS}${name}`,
  ])
  if (existing.code === 0) throw new Error(`A branch named ${name} already exists.`)

  const switched = await git(cwd, ['switch', '--quiet', '--create', name], { userAction: true })
  if (switched.code !== 0) throw gitError(switched, `Git could not start the branch ${name}.`)
  return { branch: name }
}

/** Git refuses another user's repository with the same exit as a folder that is none. */
function notACheckout(cwd: string, result: GitCommandResult): Error {
  return ownershipRefusal(cwd, result.stderr) ?? new Error('This folder is not a git checkout.')
}

function branchOf(result: GitCommandResult): string | undefined {
  const ref = result.code === 0 ? result.stdout.trim() : ''
  return ref.startsWith(HEADS) && ref.length > HEADS.length ? ref.slice(HEADS.length) : undefined
}

function output(result: GitCommandResult): string {
  return `${result.stderr}\n${result.stdout}`
}

/** Git's own explanation, without hints, and never a credential embedded in a remote URL. */
export function gitError(result: GitCommandResult, fallback: string): Error {
  const lines = output(result)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^hint:/i.test(line) && !/^To \S+$/.test(line))
  const text = withoutCredentials(lines.slice(0, ERROR_LINES).join('\n'))
  return new Error(text.slice(0, ERROR_LENGTH) || fallback)
}

function withoutCredentials(text: string): string {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1')
}
