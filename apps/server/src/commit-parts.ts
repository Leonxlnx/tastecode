import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { patchWithout } from './diff-review.js'
import {
  CHANGED_MEANWHILE,
  COMMIT_TIMEOUT_MS,
  gitError,
  madeCommit,
  MERGE_IS_WHOLE,
  namesForGit,
  refuseConflicts,
  runGitCommand,
  type GitCommand,
} from './workspace-git.js'

/** Hunks of a file that stay out of a commit, by the ids the folder's diff gave them. */
export type LeftOutHunks = { path: string; hunks: string[] }

/**
 * Commit `files` as they are on disk, except the hunks `without` names. Git puts it together in
 * an index of its own, a copy of the checkout's: a commit that doesn't come about leaves nothing
 * behind, and what else was staged stays staged. The files themselves are never written.
 */
export async function commitParts(
  cwd: string,
  request: { message: string; files: string[]; without: LeftOutHunks[] },
  git: GitCommand = runGitCommand,
  signal?: AbortSignal,
): Promise<{ commit: string; branch?: string }> {
  await refuseConflicts(cwd, git)
  for (const during of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'])
    if ((await git(cwd, ['rev-parse', '--verify', '--quiet', during])).code === 0)
      throw new Error(MERGE_IS_WHOLE)

  const patch = await patchWithout(cwd, request.without)
  if (!patch) throw new Error(CHANGED_MEANWHILE)
  const inPart = new Set(request.without.map((one) => one.path))
  const whole = request.files.filter((name) => !inPart.has(name))

  const until = Date.now() + COMMIT_TIMEOUT_MS
  const write = () => ({ timeoutMs: Math.max(1, until - Date.now()), userAction: true, signal })
  const own = await git(cwd, ['rev-parse', '--git-path', 'index'])
  if (own.code !== 0) throw gitError(own, 'Git could not read the changes.')

  const folder = await mkdtemp(path.join(os.tmpdir(), 'tastecode-commit-'))
  try {
    const index = path.join(folder, 'index')
    // A copy knows which files are unchanged; an empty index would have git read them all.
    await copyFile(path.resolve(cwd, own.stdout.trim()), index)
    const env = { GIT_INDEX_FILE: index }
    const stage = async (args: string[], stdin?: string | Uint8Array) => {
      const done = await git(cwd, args, {
        ...(stdin === undefined ? {} : { stdin }),
        ...write(),
        env,
      })
      if (done.code === -1) throw new Error(done.stderr)
      if (done.code !== 0) throw gitError(done, 'Git could not stage the changes.')
    }
    await stage(['read-tree', '--reset', 'HEAD'])
    if (whole.length > 0)
      await stage(
        ['add', '--all', '--force', '--pathspec-from-file=-', '--pathspec-file-nul'],
        namesForGit(whole),
      )
    await stage(['apply', '--cached', '--recount', '--whitespace=nowarn', '-'], patch)

    const committed = await git(cwd, ['commit', '--quiet', '--file=-'], {
      stdin: request.message,
      ...write(),
      env,
    })
    const made = await madeCommit(cwd, committed, git)
    // The checkout's own index still has these files as they were before the commit.
    await git(cwd, ['reset', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      stdin: namesForGit(request.files),
      timeoutMs: COMMIT_TIMEOUT_MS,
      userAction: true,
    })
    return made
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}
