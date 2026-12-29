import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { GitError, runGit } from '@harness/proc/git'
import { staysOnThisComputer } from '@harness/proc/network-links'
import { linkOf, linkSettings, parseSettings } from './branch-link.js'
import { ownershipRefusal } from './git-ownership.js'

const HEADS = 'refs/heads/'
const READ_TIMEOUT_MS = 10_000
// Hooks run linters, tests and builds, and a first push can be gigabytes. The window waits a
// little longer than each of these (timeoutOf in its transport.ts), so it hears the answer.
/** A whole commit, staging included. */
export const COMMIT_TIMEOUT_MS = 10 * 60_000
/** A push without a word: neither progress nor output of its hook. */
const PUSH_QUIET_MS = 10 * 60_000
const PUSH_TIMEOUT_MS = 60 * 60_000
const OUTPUT_LIMIT = 4 * 1024 * 1024
/** For a list of files, as long as the one behind Changes may be. */
const LIST_LIMIT = 256 * 1024 * 1024
const ERROR_LINES = 20
const ERROR_LENGTH = 2000
/** Files named in one message. */
const NAMES_SHOWN = 5

export type GitCommandResult = { code: number; stdout: string; stderr: string }

/** One git process in a checkout. Never throws: a process that cannot start or finish is code -1. */
export type GitCommand = (
  cwd: string,
  args: string[],
  options?: {
    stdin?: string | Uint8Array
    timeoutMs?: number
    /** Also ended after this long without output. */
    quietMs?: number
    signal?: AbortSignal | undefined
    env?: Record<string, string | undefined>
    /** More output than this ends it, in bytes. */
    maxBuffer?: number
    /** The user asked for this command, so the repository's hooks and settings apply. */
    userAction?: boolean
  },
) => Promise<GitCommandResult>

export const runGitCommand: GitCommand = async (cwd, args, options = {}) => {
  const { signal } = options
  try {
    signal?.throwIfAborted()
    const { stdout, stderr } = await runGit(args, {
      cwd,
      timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS,
      maxBuffer: options.maxBuffer ?? OUTPUT_LIMIT,
      stopAtExit: true,
      ...(options.quietMs === undefined ? {} : { quietMs: options.quietMs }),
      ...(signal ? { signal } : {}),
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
      stderr: signal?.aborted
        ? STOPPED
        : error instanceof GitError && error.code === 'ENOENT'
          ? 'Git could not start. Check that it is installed.'
          : 'Git did not finish in time.',
    }
  }
}

const STOPPED = 'Stopped.'

export const MERGE_IS_WHOLE = 'A merge is committed whole. Choose every file, then commit again.'
export const CHANGED_MEANWHILE =
  'Some of these files changed in the meantime. Look at them, then commit again.'

/** File names as git reads them from a list: from the repository's top, any character in them. */
export const namesForGit = (names: string[]) =>
  names.map((name) => `:(top,literal)${name}\0`).join('')

/** The commits and pushes that run now, by their checkout. */
const running = new Map<string, Set<AbortController>>()

/** A commit or a push the user can stop. */
export async function stoppable<T>(
  cwd: string,
  write: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const control = new AbortController()
  const here = running.get(cwd) ?? new Set()
  running.set(cwd, here.add(control))
  try {
    return await write(control.signal)
  } finally {
    here.delete(control)
    if (here.size === 0) running.delete(cwd)
  }
}

/** Stops what `stoppable` runs in the checkout; false when nothing does. */
export function stopWrites(cwd: string): boolean {
  const here = running.get(cwd)
  for (const control of here ?? []) control.abort()
  return here !== undefined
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
  signal?: AbortSignal,
): Promise<{ commit: string; branch?: string }> {
  const prefix = await git(cwd, ['rev-parse', '--show-prefix'])
  if (prefix.code !== 0) throw notACheckout(cwd, prefix)
  // A path-limited commit is refused during a merge, so the repository root
  // commits without one.
  const scope = prefix.stdout.trim() ? ['--', '.'] : []

  await refuseConflicts(cwd, git)

  const until = Date.now() + COMMIT_TIMEOUT_MS
  const write = () => ({ timeoutMs: Math.max(1, until - Date.now()), userAction: true, signal })
  const staged = await git(
    cwd,
    ['add', request.includeUntracked ? '--all' : '--update', ...scope],
    write(),
  )
  if (staged.code === -1) throw await cutOff(cwd, staged, git)
  if (staged.code !== 0) throw gitError(staged, 'Git could not stage the changes.')

  const committed = await git(cwd, ['commit', '--quiet', '--file=-', ...scope], {
    stdin: request.message,
    ...write(),
  })
  return madeCommit(cwd, committed, git)
}

/**
 * Commit only `files`, as they are on disk; what else changed or was staged stays as it was.
 * The names are the repository's own, from its top folder, and reach git in a list, never as
 * argv: there can be thousands, and any character can be in one.
 */
export async function commitFiles(
  cwd: string,
  request: { message: string; files: string[] },
  git: GitCommand = runGitCommand,
  signal?: AbortSignal,
): Promise<{ commit: string; branch?: string }> {
  const until = Date.now() + COMMIT_TIMEOUT_MS
  const untracked = await git(
    cwd,
    ['ls-files', '--others', '--exclude-standard', '--full-name', '-z', '--', ':/'],
    { timeoutMs: COMMIT_TIMEOUT_MS, maxBuffer: LIST_LIMIT, signal },
  )
  if (untracked.code === -1) throw new Error(untracked.stderr)
  if (untracked.code !== 0) throw notACheckout(cwd, untracked)
  await refuseConflicts(cwd, git)

  const write = () => ({ timeoutMs: Math.max(1, until - Date.now()), userAction: true, signal })

  // Git takes a changed or deleted file by its name alone; a new one it has to know first.
  const unknown = new Set(untracked.stdout.split('\0'))
  const added = request.files.filter((name) => unknown.has(name))
  if (added.length > 0) {
    const staged = await git(cwd, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      stdin: namesForGit(added),
      ...write(),
    })
    if (staged.code === -1) throw await cutOff(cwd, staged, git)
    if (staged.code !== 0) throw gitError(staged, 'Git could not stage the changes.')
  }

  // The message is on stdin, so the names are in a file.
  const folder = await mkdtemp(path.join(os.tmpdir(), 'tastecode-commit-'))
  try {
    const list = path.join(folder, 'files')
    await writeFile(list, namesForGit(request.files))
    const committed = await git(
      cwd,
      [
        'commit',
        '--quiet',
        '--file=-',
        '--only',
        `--pathspec-from-file=${list}`,
        '--pathspec-file-nul',
      ],
      { stdin: request.message, ...write() },
    )
    if (/cannot do a partial commit during/i.test(committed.stderr)) throw new Error(MERGE_IS_WHOLE)
    if (/pathspec .* did not match any file/i.test(committed.stderr))
      throw new Error(CHANGED_MEANWHILE)
    return await madeCommit(cwd, committed, git)
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}

/** The commit git just made, or why it made none. */
export async function madeCommit(
  cwd: string,
  committed: GitCommandResult,
  git: GitCommand,
): Promise<{ commit: string; branch?: string }> {
  if (committed.code === -1) throw await cutOff(cwd, committed, git)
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
 * Take back the commit made last: the branch goes back to the one before it, files and index
 * stay, so its changes are there to commit again. Refused where that would lose or rewrite
 * anything: another commit came on top, a remote has it, or it is a merge.
 */
export async function undoCommit(
  cwd: string,
  commit: string,
  git: GitCommand = runGitCommand,
  expected?: ExpectedCheckout,
): Promise<void> {
  const [head, sent] = await Promise.all([
    git(cwd, ['rev-list', '--parents', '--max-count=1', 'HEAD']),
    git(cwd, [
      'for-each-ref',
      '--count=1',
      '--format=%(refname)',
      '--contains',
      commit,
      'refs/remotes',
    ]),
  ])
  if (head.code !== 0) throw notACheckout(cwd, head)
  const [last, parent, second] = head.stdout.trim().split(' ')
  if (last !== commit) throw new Error('There is a newer commit, so this one stays.')
  if (sent.code !== 0) throw gitError(sent, 'Git could not read the branch.')
  if (sent.stdout.trim()) throw new Error('This commit is pushed already, so it stays.')
  if (second) throw new Error('A merge can’t be undone here.')
  if (expected) await checkHead(cwd, expected, git)
  const ref = expected ? HEADS + expected.branch : 'HEAD'
  // Only from `commit`: git refuses when the branch moved in the meantime.
  const moved = await git(
    cwd,
    parent
      ? ['update-ref', '-m', 'undo: back before the last commit', ref, parent, commit]
      : ['update-ref', '-d', ref, commit],
    { userAction: true },
  )
  if (moved.code !== 0) throw gitError(moved, 'Git could not undo the commit.')
}

/** A git that was ended in the middle of its work can leave the index locked. */
async function cutOff(cwd: string, result: GitCommandResult, git: GitCommand): Promise<Error> {
  const { code, stdout } = await git(cwd, ['rev-parse', '--git-path', 'index.lock'])
  const lock = path.resolve(cwd, stdout.trim())
  return new Error(
    code === 0 && existsSync(lock)
      ? `${result.stderr}\nGit left ${lock} behind. Delete that file if git says the index is locked.`
      : result.stderr,
  )
}

/** The lines git puts around the two sides of a conflict; longer ones for one inside another. */
const CONFLICT_MARK = /^(?:<{7,}|\|{7,}|>{7,})(?: |\r?$)/m

/**
 * Staging tells git that a file's conflict is settled. That is for the app to say only where
 * the file shows it: both sides had it, git wrote its marks into it, and they are gone. Of a
 * binary file, or one that a side deleted, staging would silently pick the version that
 * happens to lie there.
 */
export async function refuseConflicts(cwd: string, git: GitCommand): Promise<void> {
  const unmerged = await git(cwd, ['ls-files', '--unmerged', '-z', '--', ':/'])
  if (unmerged.code !== 0) throw gitError(unmerged, 'Git could not read the changes.')
  /** Each file with the sides of it that are ordinary files. */
  const sides = new Map<string, string[]>()
  for (const entry of unmerged.stdout.split('\0')) {
    const [, mode, stage, name] = /^(\d+) [0-9a-f]+ (\d)\t([^]+)$/.exec(entry) ?? []
    if (!name || !mode || !stage) continue
    const known = sides.get(name) ?? []
    sides.set(name, mode.startsWith('100') ? [...known, stage] : known)
  }
  if (sides.size === 0) return

  // Files a .gitattributes keeps whole get no marks either.
  const attributes = await git(cwd, ['check-attr', '--stdin', '-z', 'merge'], {
    stdin: [...sides.keys()].map((name) => `${name}\0`).join(''),
  })
  const whole = new Set<string>()
  const fields = attributes.stdout.split('\0')
  for (let at = 0; at + 2 < fields.length; at += 3)
    if (fields[at + 2] === 'unset' || fields[at + 2] === 'binary') whole.add(fields[at]!)

  const marked: string[] = []
  const unclear: string[] = []
  for (const [name, stages] of sides) {
    const file = path.join(cwd, name)
    const bytes = await staysOnThisComputer(file, cwd)
      .then((stays) => (stays ? readFile(file) : undefined))
      .catch(() => undefined)
    if (bytes && CONFLICT_MARK.test(bytes.toString('latin1'))) marked.push(name)
    else if (
      !bytes ||
      bytes.subarray(0, 8000).includes(0) ||
      !(stages.includes('2') && stages.includes('3')) ||
      whole.has(name)
    )
      unclear.push(name)
  }
  const lines = [
    ...(marked.length
      ? [`Resolve the merge conflicts before committing: ${namesOf(marked)}.`]
      : []),
    ...(unclear.length
      ? [
          `Git can’t tell which version to keep of ${namesOf(unclear)}. Choose one in a terminal with git add or git rm, then commit again.`,
        ]
      : []),
  ]
  if (lines.length) throw new Error(lines.join('\n'))
}

const namesOf = (names: string[]) =>
  names.length > NAMES_SHOWN
    ? `${names.slice(0, NAMES_SHOWN).join(', ')} and ${names.length - NAMES_SHOWN} more`
    : names.join(', ')

/**
 * Push the checked-out branch to a branch of the same name and track it.
 *
 * The remote is the branch's push or upstream remote, else `origin`, else the
 * only remote. Never forces: a remote that moved on refuses the push.
 * Pushing under the same name means a branch that tracks `main` never
 * pushes into `main`.
 */
export type ExpectedCheckout = {
  branch: string
  headOid: string | null
  version?: string | undefined
  targetOid?: string | undefined
}

export async function checkHead(
  cwd: string,
  expected: ExpectedCheckout,
  git: GitCommand = runGitCommand,
  target?: string,
) {
  const [head, refs] = await Promise.all([
    git(cwd, ['symbolic-ref', '--quiet', 'HEAD']),
    git(cwd, ['for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads/']),
  ])
  const tips = new Map(
    refs.stdout.split(/\r?\n/).map((line) => {
      const [name, oid] = line.split('\0')
      return [name, oid]
    }),
  )
  if (
    head.code !== 0 ||
    refs.code !== 0 ||
    branchOf(head) !== expected.branch ||
    (tips.get(HEADS + expected.branch) ?? null) !== expected.headOid ||
    (target !== undefined &&
      (!expected.targetOid || tips.get(HEADS + target) !== expected.targetOid))
  )
    throw new Error('The checkout changed. Review the files again before you continue.')
}

export async function pushCheckout(
  cwd: string,
  git: GitCommand = runGitCommand,
  signal?: AbortSignal,
  expected?: ExpectedCheckout,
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
  if (expected) {
    if (branch !== expected.branch || !expected.headOid)
      throw new Error('The checkout changed. Review it again.')
    await checkHead(cwd, expected, git)
  }
  // Pin the source even if an external editor moves the branch as git starts.
  const source = expected?.headOid ?? ref
  if (link.address !== undefined && link.branch !== undefined) {
    // A fork's pull request, checked out here: its commits belong on the fork's branch, and the
    // branch's settings, which gh wrote, already say so.
    const name = link.repository ?? withoutCredentials(link.address)
    const pushed = await git(
      cwd,
      ['push', '--progress', '--end-of-options', link.address, `${source}:${HEADS}${link.branch}`],
      { timeoutMs: PUSH_TIMEOUT_MS, quietMs: PUSH_QUIET_MS, userAction: true, signal },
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
    [
      'push',
      '--progress',
      ...(expected ? [] : ['--set-upstream']),
      '--end-of-options',
      remote,
      `${source}:${ref}`,
    ],
    { timeoutMs: PUSH_TIMEOUT_MS, quietMs: PUSH_QUIET_MS, userAction: true, signal },
  )
  if (pushed.code !== 0) throw pushFailure(pushed, remote, branch)
  if (expected && fields[2] !== remote) {
    const tracked = await git(cwd, [
      'branch',
      '--set-upstream-to=' + remote + '/' + branch,
      '--',
      branch,
    ])
    if (tracked.code !== 0)
      throw new Error('The commit was pushed. Git could not set the upstream branch.')
  }
  return { branch, remote }
}

/** A name that means the same in every shell, so a command can hold it as it is. */
const PLAIN_NAME = /^\w[\w./-]*$/

/** Git's own last word when the remote gave no answer. Without it, what stands before it can be
    a hook's: tests it ran say "Connection refused" too. */
const UNANSWERED = /^fatal: (?:unable to access|Could not read from remote repository)/m
const OFFLINE =
  /Could not resolve host|Failed to connect to|Temporary failure in name resolution|Network is unreachable|No route to host|Connection (?:timed out|refused|reset)|Operation timed out/i
/** GitHub's and GitLab's words for a branch that takes no direct push. */
const PROTECTED = /\[remote rejected\][^\n]*protected branch|GH006/i
const NO_SIGN_IN = /^fatal: (?:Authentication failed|could not read (?:Username|Password))/m
const NO_ACCESS =
  /Permission (?:denied \(|to \S+ denied)|requested URL returned error: 40[13]|Repository not found/i

/** `branch`: the remote's branch, when its commits can be pulled by name. */
function pushFailure(pushed: GitCommandResult, remote: string, branch?: string): Error {
  const said = pushed.stderr
  const unanswered = UNANSWERED.test(said)
  if (unanswered && OFFLINE.test(said))
    return new Error(`Could not reach ${remote}. Check your connection, then push again.`)
  if (PROTECTED.test(said))
    return new Error(
      `${branch ?? 'This branch'} is protected on ${remote}. Start a new branch, then open a pull request.`,
    )
  if (NO_SIGN_IN.test(said) || (unanswered && NO_ACCESS.test(said))) {
    // Which account or key was refused is only in git's own words: they stay, under ours.
    const git = gitError(pushed, '').message
    return new Error(
      `${remote} did not accept your sign-in, or you may not push there.${git ? `\n${git}` : ''}`,
    )
  }
  if (!/\[rejected\][^\n]*\((?:fetch first|non-fast-forward)\)/.test(said))
    return gitError(pushed, 'Git could not push the branch.')
  const reason = `${remote} has commits this branch does not have. Pull them first, then push again.`
  // Merging, whatever git is set to: nothing already committed here is rewritten.
  return new Error(
    branch && PLAIN_NAME.test(remote) && PLAIN_NAME.test(branch)
      ? `${reason}\ngit pull --no-rebase --no-edit ${remote} ${branch}`
      : reason,
  )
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
  expected?: ExpectedCheckout,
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

  if (expected) await checkHead(cwd, expected, git)
  const switched = await git(
    cwd,
    ['switch', '--quiet', '--create', name, ...(expected?.headOid ? [expected.headOid] : [])],
    { userAction: true },
  )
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

/** What git says of its work on the way, which explains no failure. */
const PROGRESS =
  /^(?:remote: )?(?:(?:Enumerating|Counting|Compressing|Writing) objects:|Resolving deltas:|Delta compression using|Total \d+ \(delta )/

/**
 * Git's own explanation, without hints and progress, and never a credential embedded in a
 * remote URL. The end of a long one: a hook's output comes in the order of its work, so the
 * reason it failed stands last.
 */
export function gitError(result: GitCommandResult, fallback: string): Error {
  const lines = withoutCredentials(stripVTControlCharacters(`${result.stdout}\n${result.stderr}`))
    .split('\n')
    // A line that was written over shows as it ended.
    .map((line) => line.trimEnd().split('\r').at(-1)!.trim())
    .filter(
      (line) => line && !/^hint:/i.test(line) && !/^To \S+$/.test(line) && !PROGRESS.test(line),
    )
  const kept: string[] = []
  let room = ERROR_LENGTH
  for (const line of lines.slice(-ERROR_LINES).reverse()) {
    if (kept.length > 0 && line.length > room) break
    kept.unshift(line.slice(0, ERROR_LENGTH))
    room -= line.length + 1
  }
  if (kept.length < lines.length) kept.unshift('…')
  return new Error(kept.join('\n') || fallback)
}

function withoutCredentials(text: string): string {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1')
}
