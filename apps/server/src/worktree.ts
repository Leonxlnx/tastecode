import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { readdir, readlink, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import { GitError, runGit, runGitBytes } from '@harness/proc/git'
import { existsOnThisComputer } from '@harness/proc/network-links'
import { takeSnapshot } from './checkpoint.js'
import { ownershipRefusal } from './git-ownership.js'
import { CHECKOUT_TIMEOUT_MS, listWorkspaceBranches } from './workspace.js'

/** Larger uncommitted changes stay where they are; the new chat is told where. */
const MAX_CARRIED_PATCH_BYTES = 64 * 1024 * 1024

/**
 * A private checkout per session.
 *
 * Two agents in one working directory overwrite each other's edits, and the
 * second one to write wins silently. A worktree gives each session its own
 * checkout of the same repository on its own branch, which is what makes
 * parallel work safe rather than merely concurrent.
 *
 * Everything here refuses rather than forces. An agent's work is the user's
 * work: losing it to a tidy-up is worse than leaving a directory behind.
 */

export type Worktree = {
  /** Absolute path to the private checkout. */
  path: string
  branch: string
  /** The repository it belongs to. */
  repoPath: string
  /**
   * The selected project folder inside the checkout. Differs from `path` when
   * the project is a subfolder of its repository.
   */
  workPath?: string
}

export class NotARepository extends Error {
  constructor(repoPath: string) {
    super(`${repoPath} is not a git repository, so a session cannot be isolated in it`)
    this.name = 'NotARepository'
  }
}

export class WorktreeDirty extends Error {
  constructor(
    readonly worktreePath: string,
    state: Exclude<CheckoutState, 'clean'> = 'dirty',
  ) {
    super(
      state === 'unknown'
        ? `Git could not say whether ${worktreePath} has uncommitted changes, so it stays. Try again.`
        : `${worktreePath} has uncommitted changes. Commit or discard them, ` +
            `then remove the session again.`,
    )
    this.name = 'WorktreeDirty'
  }
}

export async function isRepository(repoPath: string): Promise<boolean> {
  return (await git(repoPath, ['rev-parse', '--git-dir'])) !== undefined
}

/**
 * Create a worktree for a session.
 *
 * The branch is named after the session rather than the task, because at
 * creation time we have an id and not yet a topic — and a branch that silently
 * collides with an existing one would put two sessions on the same commits,
 * which is the thing this exists to prevent.
 */
export async function createWorktree(
  repoPath: string,
  threadId: string,
  root: string,
  baseRef?: string,
  timeoutMs = CHECKOUT_TIMEOUT_MS,
): Promise<Worktree> {
  // Git refuses another user's repository with the same failure as a folder
  // that is none, so its stderr tells the two apart.
  const gitDir = await gitOrThrow(repoPath, ['rev-parse', '--git-dir'])
  if (gitDir instanceof Error) {
    throw ownershipRefusal(repoPath, gitDir.message) ?? new NotARepository(repoPath)
  }
  if (baseRef !== undefined && !(await listWorkspaceBranches(repoPath)).includes(baseRef)) {
    throw new Error(`unknown local branch: ${baseRef}`)
  }

  const branch = `harness/${short(threadId)}`
  const target = path.join(root, short(threadId))

  // Stale metadata from a previous crash makes `worktree add` fail on a path
  // git still believes is registered. Pruning first is safe: it only forgets
  // worktrees whose directory is already gone.
  await git(repoPath, ['worktree', 'prune'])

  const newFolder = !existsSync(target)
  const newBranch = await isMissingRef(repoPath, `refs/heads/${branch}`)
  const until = Date.now() + timeoutMs
  const added = await gitOrThrow(
    repoPath,
    [
      'worktree',
      'add',
      '--no-checkout',
      '-b',
      branch,
      target,
      baseRef === undefined ? 'HEAD' : `refs/heads/${baseRef}`,
    ],
    timeoutMs,
  )
  // The files come from a git started in the new checkout. `worktree add` would start that one
  // itself, and a config that includes other files there (`includeIf` with the branch or the
  // checkout's git folder) could name programs the guard never saw in the project's folder.
  const result =
    added instanceof Error
      ? added
      : await gitOrThrow(
          target,
          ['reset', '--hard', '--quiet', '--no-recurse-submodules'],
          Math.max(1, until - Date.now()),
        )
  if (result instanceof Error) {
    // Half a checkout and its branch would stay for ever, one more with each try. Only what
    // this call made goes: a folder or branch that was there before is someone's work.
    if (newFolder) {
      if (existsSync(target)) await deleteFolder(target).catch(() => undefined)
      // Twice, because git locks a worktree while it fills it, and a stopped git leaves that.
      await git(repoPath, ['worktree', 'remove', '--force', '--force', target])
    }
    if (newBranch) await git(repoPath, ['branch', '-D', branch])
    throw result
  }

  // A project opened at a repository subfolder keeps that scope in its
  // checkout. A folder the commit does not contain falls back to the root.
  const prefix = (await git(repoPath, ['rev-parse', '--show-prefix'])) ?? ''
  const nested = prefix ? path.join(target, ...prefix.split('/').filter(Boolean)) : target
  const workPath = existsSync(nested) ? nested : target
  return { path: target, branch, repoPath, workPath }
}

/**
 * Make a checkout again that `removeWorktree` took away, in its old place and on its branch: an
 * agent's saved session goes on only in the folder it worked in. A branch that is gone, since it
 * held nothing, starts again at `from`'s commit. Does nothing when the folder is there.
 */
export async function restoreWorktree(worktree: Worktree, from: string): Promise<void> {
  if (existsSync(worktree.path)) return
  await git(worktree.repoPath, ['worktree', 'prune'])
  const gone = await isMissingRef(worktree.repoPath, `refs/heads/${worktree.branch}`)
  const start = gone ? await gitOrThrow(from, ['rev-parse', '--verify', 'HEAD']) : undefined
  if (start instanceof Error) throw start
  const added = await gitOrThrow(
    worktree.repoPath,
    [
      'worktree',
      'add',
      '--no-checkout',
      ...(start === undefined
        ? [worktree.path, worktree.branch]
        : ['-b', worktree.branch, worktree.path, start]),
    ],
    CHECKOUT_TIMEOUT_MS,
  )
  // As in `createWorktree`: the files come from a git started in the new checkout.
  const result =
    added instanceof Error
      ? added
      : await gitOrThrow(
          worktree.path,
          ['reset', '--hard', '--quiet', '--no-recurse-submodules'],
          CHECKOUT_TIMEOUT_MS,
        )
  if (!(result instanceof Error)) return
  if (existsSync(worktree.path)) await deleteFolder(worktree.path).catch(() => undefined)
  await git(worktree.repoPath, ['worktree', 'remove', '--force', '--force', worktree.path])
  throw result
}

export type CarriedChanges = { carried: true } | { carried: false; reason: string }

/**
 * Copy the uncommitted changes of one checkout into a private checkout that
 * was just created: tracked edits whether staged or not, deleted files, and
 * untracked files outside the ignore rules, binary ones included. Undefined
 * when there is nothing to carry, which includes a checkout that is gone and
 * one of another repository: a chat can be carried on in another project, where
 * a patch of this one means nothing or, worse, fits.
 *
 * `from` is only read, so its changes also stay where they are. They go over
 * as one patch that git applies whole or not at all, so a refusal leaves `to`
 * as it was created.
 */
export async function carryUncommittedChanges(
  from: string,
  to: Worktree,
  maxPatchBytes = MAX_CARRIED_PATCH_BYTES,
): Promise<CarriedChanges | undefined> {
  if (!existsSync(from)) return undefined
  const [its, own] = await Promise.all([commonFolder(from), commonFolder(to.path)])
  if (its !== undefined && own !== undefined && its !== own) return undefined
  try {
    // A checkpoint snapshot records exactly this, on a temporary index: the
    // working tree with its untracked files, as a commit whose parent is HEAD.
    const snapshot = await takeSnapshot(from)
    if (snapshot.clean) return undefined
    // Bytes, not text: a file in another encoding must arrive unchanged.
    const { stdout: patch } = await runGitBytes(
      [
        'diff',
        '--binary',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--find-renames',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        `${snapshot.commit}^`,
        snapshot.commit,
      ],
      { cwd: from, timeoutMs: 60_000, maxBuffer: maxPatchBytes },
    )
    if (patch.length === 0) return undefined
    // Plain apply: the working tree only, so nothing is staged in the new checkout.
    await runGit(['apply', '--binary', '--whitespace=nowarn', '-'], {
      cwd: to.path,
      timeoutMs: 60_000,
      input: patch,
    })
    return { carried: true }
  } catch (error) {
    return { carried: false, reason: carryFailure(error, maxPatchBytes) }
  }
}

/** The git folder all checkouts of a repository share; undefined where git names none. */
async function commonFolder(checkout: string): Promise<string | undefined> {
  const folder = await git(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return folder ? comparable(folder) : undefined
}

/**
 * Remove a worktree, refusing if the agent left work behind.
 *
 * `force` is the user answering "yes, discard it" — never a default, and never
 * something we decide for them.
 *
 * `begun` says that an earlier removal of this very path started, after the same check. Git
 * forgets a worktree even when it could not delete all of it (a file still open on Windows)
 * and then refuses to remove what is left, for good; only then is the rest deleted here.
 */
export async function removeWorktree(
  worktree: Worktree,
  force = false,
  begun = false,
): Promise<void> {
  if (begun && (await isLeftover(worktree))) {
    const state = force ? 'clean' : await leftoverState(worktree.path)
    if (state !== 'clean') throw new WorktreeDirty(worktree.path, state)
    return deleteFolder(worktree.path)
  }
  const state = force ? 'clean' : await checkoutState(worktree.path, { linked: true })
  if (state !== 'clean') throw new WorktreeDirty(worktree.path, state)

  // Without it git cannot delete paths over 260 characters on Windows (node_modules/.pnpm).
  // `status.showUntrackedFiles=normal` ensures git's own unforced check never ignores new
  // files created under `status.showUntrackedFiles=no` (including between check and removal).
  const args = [
    '-c',
    'core.longpaths=true',
    '-c',
    'status.showUntrackedFiles=normal',
    'worktree',
    'remove',
    worktree.path,
  ]
  // Git takes a checkout with submodules apart only when forced. The check above has just
  // looked into those too.
  const forced = force || (await hasSubmodules(worktree.path))
  if (forced) args.push('--force')
  const owner = await resolveOwningRepo(worktree)
  const repoCwd = owner.repo
  const known = owner.registered
  await dropLinksOutside(worktree.path)
  // Unforced, git runs a status of its own in the checkout, under the settings that hold there.
  const removed = await gitOrThrow(
    repoCwd,
    args,
    CHECKOUT_TIMEOUT_MS,
    forced ? undefined : worktree.path,
  )

  // The directory can already be gone — a manual delete, a cleaned temp dir.
  // git then refuses, but the outcome the caller wanted is already true.
  //
  // Only that case. `git worktree remove` refuses for a second, far more
  // common reason: the checkout still holds modified or untracked files. This
  // used to delete the tree for ANY failure, so a user who answered "no, keep
  // my work" to the discard prompt could lose it anyway — the exact opposite
  // of what this file promises.
  if (removed instanceof Error) {
    if (existsSync(worktree.path)) {
      if (force && (await canForceRemoveOrphan(worktree, owner))) {
        await deleteFolder(worktree.path)
        if (known) await git(repoCwd, ['worktree', 'prune'])
        return
      }
      // It was git's a moment ago and no longer is: git began and could not finish.
      if (!known || !(await isLeftover(worktree))) throw removed
      await deleteFolder(worktree.path)
    }
    await git(repoCwd, ['worktree', 'prune'])
  }

  // The branch outlives the worktree on purpose. It holds the commits the
  // agent made, and deleting it would throw away the work along with the
  // scaffolding.
}

/**
 * Takes the links to anything outside a checkout out of it before git deletes it. On Windows git
 * goes through a junction and empties the folder behind it, such as the project's own
 * `node_modules` that an agent linked instead of installing. Links that git tracks stay: it
 * takes them for links, and would take the checkout for changed without them.
 */
async function dropLinksOutside(checkout: string): Promise<void> {
  if (process.platform !== 'win32' || !existsSync(checkout)) return
  const listed = await git(checkout, ['ls-files', '--stage', '-z'], STATUS_TIMEOUT_MS)
  const tracked = new Set(
    (listed ?? '').split('\0').flatMap((entry) => {
      const file = entry.startsWith('120000 ') ? entry.slice(entry.indexOf('\t') + 1) : ''
      return file ? [path.join(checkout, file).toLowerCase()] : []
    }),
  )
  const inside = `${path.resolve(checkout).toLowerCase()}${path.sep}`
  // Everywhere: git lists neither what a submodule holds nor a link in place of a tracked folder.
  const pending = [checkout]
  for (let folder = pending.pop(); folder !== undefined; folder = pending.pop()) {
    for (const child of await readdir(folder, { withFileTypes: true })) {
      const full = path.join(folder, child.name)
      if (child.isDirectory()) pending.push(full)
      else if (child.isSymbolicLink() && !tracked.has(full.toLowerCase()))
        await dropLink(full, inside)
    }
  }
}

async function dropLink(link: string, inside: string): Promise<void> {
  const target = path.resolve(path.dirname(link), await readlink(link))
  if (!`${target.toLowerCase()}${path.sep}`.startsWith(inside)) await unlink(link)
}

/** Whether the folder is still there and git certainly no longer knows it as a worktree. */
export async function isLeftover(worktree: Worktree): Promise<boolean> {
  if (!existsSync(worktree.path)) return false
  const owner = await resolveOwningRepo(worktree)
  return owner.registered === false
}

/**
 * What a leftover (see `isLeftover`) still holds. Files may have arrived after the failed
 * attempt, and git can no longer check them. Bare folders hold no work: Windows keeps the
 * folder a terminal stands in although everything in it is gone.
 */
export async function leftoverState(folder: string): Promise<'clean' | 'unknown'> {
  try {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory()) return 'unknown'
      if ((await leftoverState(path.join(folder, entry.name))) !== 'clean') return 'unknown'
    }
    return 'clean'
  } catch {
    return 'unknown'
  }
}

/**
 * Resolve which repository owns `worktree`. Normally that is `worktree.repoPath`,
 * but when `worktree.repoPath` was a linked worktree that has since been removed
 * (or moved), the checkout's own `.git` file still points to the live common git
 * directory where `worktree.path` is registered.
 */
async function resolveOwningRepo(
  worktree: Worktree,
): Promise<{ repo: string; registered: boolean | undefined }> {
  const direct = await isRegisteredIn(worktree.repoPath, worktree.path)
  if (direct === true) return { repo: worktree.repoPath, registered: true }
  if (hasLinkedWorktreeGitFile(worktree.path)) {
    const common = await git(worktree.path, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ])
    if (common && !isInsideFolder(common, worktree.path)) {
      const viaCommon = await isRegisteredIn(common, worktree.path)
      if (viaCommon === true) return { repo: common, registered: true }
    }
  }
  return { repo: worktree.repoPath, registered: direct }
}

/** Whether `repoPath` lists `worktreePath` as one of its worktrees; undefined if git did not say. */
async function isRegisteredIn(
  repoPath: string,
  worktreePath: string,
): Promise<boolean | undefined> {
  if (!existsSync(repoPath)) return undefined
  const listed = await git(repoPath, ['worktree', 'list', '--porcelain'])
  if (listed === undefined) return undefined
  const wanted = comparable(worktreePath)
  return listed
    .split(/\r?\n/)
    .some((line) => line.startsWith('worktree ') && comparable(line.slice(9)) === wanted)
}

/**
 * Whether a confirmed forced removal (`force === true`) may delete a checkout
 * folder directly after `git worktree remove --force` failed:
 * 1. The checkout is still registered in its repo, but its `.git` file was
 *    replaced or removed (e.g. `rm -rf .git && git init`).
 * 2. Its project folder is gone (moved/deleted/no longer a git repo) and the
 *    checkout itself still carries a git marker (`.git` file or directory).
 * 3. A different repository now stands at `worktree.repoPath` (re-cloned at the
 *    same path): `worktree.path` has a broken linked-worktree `.git` file and
 *    the new repo does not have `worktree.branch`.
 * Arbitrary unregistered folders (no `.git`) and intact repos whose worktree
 * registration failed while the branch still belongs to them are never deleted.
 */
async function canForceRemoveOrphan(
  worktree: Worktree,
  owner: { repo: string; registered: boolean | undefined },
): Promise<boolean> {
  if (owner.registered === true) {
    return !hasLinkedWorktreeGitFile(worktree.path)
  }
  const repoGone = !existsSync(worktree.repoPath) || !(await isRepository(worktree.repoPath))
  if (repoGone) return hasWorktreeGitMarker(worktree.path)
  if (
    owner.registered === false &&
    hasBrokenLinkedWorktreeGitFile(worktree.path) &&
    worktree.branch !== '' &&
    (await isMissingRef(worktree.repoPath, `refs/heads/${worktree.branch}`))
  ) {
    return true
  }
  return false
}

/** True when `folder/.git` is a regular file with a `gitdir:` pointer. */
function hasLinkedWorktreeGitFile(folder: string): boolean {
  const target = readGitFileTarget(folder)
  return target !== undefined
}

/** True when `folder/.git` is a worktree `gitdir:` file whose target directory no longer exists. */
function hasBrokenLinkedWorktreeGitFile(folder: string): boolean {
  const target = readGitFileTarget(folder)
  if (!target) return false
  const normalized = target.replaceAll('\\', '/')
  return normalized.includes('/worktrees/') && !existsSync(target)
}

/** True when `folder/.git` is either a linked worktree `.git` file or a `.git` directory. */
function hasWorktreeGitMarker(folder: string): boolean {
  const dotGit = path.join(folder, '.git')
  try {
    const stat = lstatSync(dotGit)
    if (stat.isDirectory()) return true
    if (stat.isFile()) return readGitFileTarget(folder) !== undefined
    return false
  } catch {
    return false
  }
}

function readGitFileTarget(folder: string): string | undefined {
  const dotGit = path.join(folder, '.git')
  try {
    if (!lstatSync(dotGit).isFile()) return undefined
    const first = readFileSync(dotGit, 'utf8').split(/\r?\n/, 1)[0]?.trim() ?? ''
    if (!first.startsWith('gitdir:')) return undefined
    const raw = first.slice('gitdir:'.length).trim()
    return raw ? path.resolve(folder, raw) : undefined
  } catch {
    return undefined
  }
}

function isInsideFolder(candidate: string, folder: string): boolean {
  const rel = path.relative(comparable(folder), comparable(candidate))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** One spelling for a folder: links, 8.3 names, slashes and, on Windows, case. */
function comparable(folder: string): string {
  let real = path.resolve(folder)
  try {
    real = realpathSync.native(real)
  } catch {
    // Not there: compared as it is written.
  }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

/** What another program holds open on Windows is often free a moment later. */
async function deleteFolder(folder: string): Promise<void> {
  try {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    if (process.platform !== 'win32' || !HELD_OPEN.has(code)) throw error
    throw new Error(
      'A program still has its folder open, such as a terminal or an editor. Close it and try again.',
      { cause: error },
    )
  }
}

/** What Windows answers for a file or folder that another program has open. */
const HELD_OPEN = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])

/** Only git's own "there is none" (exit 1) counts; when it cannot say, the ref may exist. */
async function isMissingRef(repoPath: string, ref: string): Promise<boolean> {
  return runGit(['rev-parse', '--verify', '--quiet', ref], { cwd: repoPath }).then(
    () => false,
    (error: unknown) => error instanceof GitError && error.code === 1,
  )
}

async function submoduleFolders(checkout: string): Promise<string[] | undefined> {
  const listed = await git(checkout, ['ls-files', '--stage', '-z', '--', ':/'])
  return listed
    ?.split('\0')
    .filter((entry) => entry.startsWith('160000 '))
    .map((entry) => path.join(checkout, entry.slice(entry.indexOf('\t') + 1)))
}

async function hasSubmodules(checkout: string): Promise<boolean> {
  if (!existsSync(checkout)) return false
  if ((await submoduleFolders(checkout))?.length) return true
  // One the branch no longer has can still keep its repository here, and git refuses then too.
  const modules = await git(checkout, [
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'modules',
  ])
  return modules !== undefined && existsSync(modules)
}

/**
 * Whether a submodule holds commits no remote has. A private checkout keeps its submodules'
 * repositories inside itself, so they go with it, unlike the commits of its own branch.
 */
async function hasUnpushedSubmodules(checkout: string): Promise<boolean> {
  const folders = await submoduleFolders(checkout)
  if (folders === undefined) return true
  for (const folder of folders) {
    if (!existsOnThisComputer(path.join(folder, '.git'), checkout)) continue
    const only = await git(folder, [
      'rev-list',
      '-n',
      '1',
      'HEAD',
      '--branches',
      '--not',
      '--remotes',
    ])
    if (only !== '' || (await hasUnpushedSubmodules(folder))) return true
  }
  return false
}

/** What a checkout holds that nobody committed: nothing, something, or git did not say. */
export type CheckoutState = 'clean' | 'dirty' | 'unknown'

export type CheckoutStateOptions = {
  /**
   * True for a private linked worktree checkout: if `.git` was replaced with a
   * standalone `.git` directory (`rm -rf .git && git init`), its commits live
   * inside the folder itself and would be destroyed by removal.
   */
  linked?: boolean
}

const UNFINISHED_GIT_MARKERS = [
  'MERGE_HEAD',
  'rebase-merge',
  'rebase-apply',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
] as const

/** `unknown` counts: a removal needs evidence that nothing is lost. */
export async function hasUncommittedChanges(
  worktreePath: string,
  options?: CheckoutStateOptions,
): Promise<boolean> {
  return (await checkoutState(worktreePath, options)) !== 'clean'
}

export async function checkoutState(
  worktreePath: string,
  options?: CheckoutStateOptions,
): Promise<CheckoutState> {
  // A checkout that is not there holds nothing to lose. Asking git about a
  // missing cwd fails, and without this the user would be warned about losing
  // work in a directory that no longer exists.
  if (!existsSync(worktreePath)) return 'clean'
  // Work inside a submodule and untracked files count too, whatever the repository's settings hide.
  const status = await git(
    worktreePath,
    ['status', '--porcelain', '--ignore-submodules=none', '--untracked-files=normal'],
    STATUS_TIMEOUT_MS,
  )
  // `git` swallows every other failure into undefined — a timeout, a missing
  // git, a corrupt index. Reading that as "clean" would green-light a
  // destructive removal on no evidence, and as "dirty" would send the person
  // looking for work that is not there.
  if (status === undefined) return 'unknown'
  if (status !== '' || (await hasUnpushedSubmodules(worktreePath))) return 'dirty'

  // A private checkout whose `.git` file was replaced by `git init` stores its
  // own object database inside the folder, so deleting it destroys its history.
  if (options?.linked && !hasLinkedWorktreeGitFile(worktreePath)) return 'dirty'

  // Block removal during an unfinished merge, rebase, cherry-pick, or revert
  // even when the working tree looks clean (e.g. interactive rebase paused at edit).
  const gitDir = await git(worktreePath, ['rev-parse', '--absolute-git-dir'], STATUS_TIMEOUT_MS)
  if (gitDir === undefined || gitDir === '') return 'unknown'
  if (UNFINISHED_GIT_MARKERS.some((marker) => existsSync(path.join(gitDir, marker)))) {
    return 'dirty'
  }

  // A detached HEAD may hold commits reachable from no branch, remote, or tag;
  // removing the worktree deletes its HEAD and reflog, stranding those commits.
  const detached = await isDetachedHead(worktreePath)
  if (detached === undefined) return 'unknown'
  if (detached) {
    const unreachable = await git(
      worktreePath,
      ['rev-list', '-n', '1', 'HEAD', '--not', '--branches', '--remotes', '--tags'],
      STATUS_TIMEOUT_MS,
    )
    if (unreachable === undefined) return 'unknown'
    if (unreachable !== '') return 'dirty'
  }
  return 'clean'
}

/** True when HEAD is detached, false when on a branch, undefined when git could not say. */
async function isDetachedHead(checkoutPath: string): Promise<boolean | undefined> {
  try {
    await runGit(['symbolic-ref', '-q', 'HEAD'], {
      cwd: checkoutPath,
      timeoutMs: STATUS_TIMEOUT_MS,
    })
    return false
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return true
    return undefined
  }
}

/**
 * Pure tool/OS caches that should not by themselves keep an unreported sub-agent checkout. Each
 * kept checkout stays for good, with all that an install put into it.
 */
const EPHEMERAL_IGNORED_SEGMENTS = new Set([
  '.ds_store',
  'thumbs.db',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.eslintcache',
  '.cache',
])

/**
 * Whole ignored folders that an install makes again. What a build made (`dist`, `coverage`) can
 * be the very thing the sub-agent was asked for.
 */
const REBUILT_FOLDERS = new Set([
  'node_modules',
  '.next',
  '.nuxt',
  '.turbo',
  '.gradle',
  '.venv',
  'venv',
])

function isEphemeralIgnoredEntry(relativePosixPath: string): boolean {
  const trimmed = relativePosixPath.replace(/\/+$/, '')
  if (!trimmed) return true
  const segments = trimmed.split('/')
  if (segments.some((segment) => EPHEMERAL_IGNORED_SEGMENTS.has(segment.toLowerCase()))) {
    return true
  }
  const base = segments.at(-1)!.toLowerCase()
  if (relativePosixPath.endsWith('/') && REBUILT_FOLDERS.has(base)) return true
  return base.endsWith('.pyc') || base.endsWith('.pyo') || base.endsWith('.tsbuildinfo')
}

export type IgnoredCheckoutOptions = {
  /** Paths the run reported writing (e.g. `file_change` items); never filtered as ephemeral. */
  reportedPaths?: readonly string[]
  /** Subfolder the agent worked in when different from `checkoutPath`. */
  workPath?: string
}

/**
 * Find untracked gitignored files in a checkout that a commit (`saveWork`) will
 * not preserve. Checks both paths explicitly reported as written by the run and
 * ignored files left by commands (excluding pure OS/tool caches unless explicitly
 * reported). Never stages or commits ignored files (which may contain secrets).
 * Returns `undefined` when Git cannot inspect the checkout so callers keep it safely.
 */
export async function ignoredCheckoutFiles(
  checkoutPath: string,
  options: IgnoredCheckoutOptions = {},
): Promise<string[] | undefined> {
  if (!existsSync(checkoutPath)) return []
  const root = comparable(checkoutPath)
  const reportedBase = options.workPath ?? checkoutPath

  // 1. Check explicitly reported paths that exist inside this checkout.
  const reportedRel = new Set<string>()
  for (const raw of options.reportedPaths ?? []) {
    if (!raw) continue
    const candidates = path.isAbsolute(raw)
      ? [raw]
      : [path.resolve(reportedBase, raw), path.resolve(checkoutPath, raw)]
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue
      const rel = path.relative(root, comparable(candidate))
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
      reportedRel.add(rel.split(path.sep).join('/'))
      break
    }
  }

  const found = new Set<string>()
  if (reportedRel.size > 0) {
    try {
      const { stdout } = await runGit(['check-ignore', '-z', '--stdin'], {
        cwd: checkoutPath,
        timeoutMs: STATUS_TIMEOUT_MS,
        input: `${[...reportedRel].join('\0')}\0`,
      })
      for (const entry of stdout.split('\0')) {
        if (entry) found.add(entry)
      }
    } catch (error) {
      // Exit code 1 means none of the reported paths are untracked+ignored.
      if (!(error instanceof GitError && error.code === 1)) return undefined
    }
  }

  // 2. Check untracked ignored files/directories created in the checkout (e.g. by commands).
  let listed: string
  try {
    const { stdout } = await runGit(
      [
        'ls-files',
        '--others',
        '--ignored',
        '--exclude-standard',
        '--directory',
        '--no-empty-directory',
        '-z',
        '--',
        ':/',
      ],
      { cwd: checkoutPath, timeoutMs: STATUS_TIMEOUT_MS },
    )
    listed = stdout
  } catch {
    return undefined
  }

  const reportedList = [...found]
  for (const entry of listed.split('\0')) {
    if (!entry) continue
    if (isEphemeralIgnoredEntry(entry)) continue
    // If an explicit reported file inside this ignored directory is already listed,
    // keep the specific file path rather than repeating its parent directory.
    if (entry.endsWith('/') && reportedList.some((file) => file.startsWith(entry))) continue
    found.add(entry)
  }

  return [...found].sort()
}

/**
 * Forget worktrees whose directories no longer exist.
 *
 * A crash leaves git believing in a checkout that is gone, and the next
 * session on that path fails to start with a message about a path that is
 * "already registered" — an error about our own leftovers, shown to someone
 * who did nothing wrong.
 */
export async function pruneWorktrees(repoPath: string): Promise<void> {
  await git(repoPath, ['worktree', 'prune'])
}

function short(threadId: string): string {
  // Thread ids carry a provider prefix and a uuid. The tail is unique enough
  // for a directory and a branch, and short enough to read in `git branch`.
  const cleaned = threadId.replace(/[^a-zA-Z0-9-]/g, '-')
  return cleaned.slice(-12)
}

/** A first status in a large repository on a cold disk reads every file's times. */
const STATUS_TIMEOUT_MS = 60_000

async function git(cwd: string, args: string[], timeoutMs = 15_000): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(args, { cwd, timeoutMs })
    return stdout.trim()
  } catch {
    return undefined
  }
}

/** Like `git`, but returns the failure so a caller can report what went wrong. */
async function gitOrThrow(
  cwd: string,
  args: string[],
  timeoutMs = 30_000,
  checkout?: string,
): Promise<string | Error> {
  try {
    const { stdout } = await runGit(args, { cwd, timeoutMs, ...(checkout ? { checkout } : {}) })
    return stdout.trim()
  } catch (error) {
    return new Error(reasonOf(error))
  }
}

/** Git's own words where it gave any; one that ran out of time only said what it began. */
function reasonOf(error: unknown): string {
  const said = error instanceof GitError && !error.timedOut ? error.stderr.trim() : ''
  return said || (error instanceof Error ? error.message : String(error))
}

/** Why changes could not be carried, for the log. */
function carryFailure(error: unknown, maxPatchBytes: number): string {
  if (error instanceof GitError && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    const megabytes = maxPatchBytes / 1024 / 1024
    return `the changes are larger than ${megabytes >= 1 ? `${Math.round(megabytes)} MB` : `${maxPatchBytes} bytes`}`
  }
  return reasonOf(error)
}
