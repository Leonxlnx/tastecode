/**
 * Where a chat runs, as TasteCode does it: the window's side of the engine's `branch.*` and
 * `checkout.*` (engine/git/branches.ts). The desktop host reads git here (`readGit`,
 * `readChanges`: the branches, what's changed); TasteCode's server switches a folder's branch
 * and makes or removes a chat's private checkout.
 *
 * All of it is on only with the engine (`host.engine`): in a plain browser the chat box's
 * chips stay the interface's own stand-ins.
 */
import { useEffect, useState } from 'react'
import { host, readChanges, readGit, request } from '../../host'
import '../../styles/features/git.css'

/** Whether TasteCode's server does the work (the app, or a browser that has a server). */
export const real = () => host.engine

/** Switches a folder to one of its local branches. The branch it's on after, or why not. */
export async function switchBranch(
  cwd: string,
  branch: string,
): Promise<{ ok: boolean; branch?: string; error?: string }> {
  const {
    ok,
    branch: now,
    error,
  } = await request((id) => ({ type: 'branch.switch', id, cwd, branch }), 'branch.switched')
  return { ok, ...(now ? { branch: now } : {}), ...(error ? { error } : {}) }
}

/** Starts a branch in a folder, from where it is and with what is uncommitted, and is on it. */
export async function startBranch(
  cwd: string,
  branch: string,
): Promise<{ ok: boolean; error?: string }> {
  const { error } = await request(
    (id) => ({ type: 'repo.branch', id, path: cwd, branch }),
    'repo.branched',
  )
  return error ? { ok: false, error } : { ok: true }
}

/** Whether a chat has a private checkout, and whether it holds work nobody committed. */
export async function checkoutOf(chat: string) {
  const { isolated, uncommitted, unchecked, error } = await request(
    (id) => ({ type: 'checkout.check', id, chat }),
    'checkout.state',
  )
  return { isolated, uncommitted, unchecked: !!unchecked, ...(error ? { error } : {}) }
}

/** Removes a chat's private checkout and the uncommitted work in it. */
export async function discardCheckout(chat: string): Promise<{ ok: boolean; error?: string }> {
  const { ok, error } = await request(
    (id) => ({ type: 'checkout.discard', id, chat }),
    'checkout.discarded',
  )
  return error ? { ok, error } : { ok }
}

/**
 * A folder as git has it now: a repository or not, the branch it's on (none where a tag or a
 * commit is checked out), what's uncommitted.
 */
export type Repo = {
  path: string
  repo: boolean
  /** True when git could not be queried for this folder (distinct from a confirmed non-repo). */
  failed?: boolean
  branch: string | null
  changed: { files: number; added: number; removed: number }
  /** Git answered, and nothing in it is uncommitted. */
  clean?: true
}

/** Whether any folder was found to be a repository since the window opened. */
let found = false
export const foundGit = () => found

/** Looks through folders for a repository, one after another, up to the first. */
export async function findGit(paths: readonly string[]): Promise<boolean> {
  for (const path of found ? [] : paths) {
    const git = await readGit(path)
    if (git.branch !== null || git.branches.length > 0) found = true
    if (found) break
  }
  return found
}

/**
 * Reads a folder's git state through the host, again whenever `fresh` changes (a menu
 * opening, a switch done). Null until the first answer, and with no folder.
 */
export function useRepo(path: string | null, fresh: number): Repo | null {
  const [read, setRead] = useState<Repo | null>(null)
  useEffect(() => {
    if (!path || !real()) return
    let live = true
    void Promise.all([readGit(path), readChanges(path)]).then(([git, changes]) => {
      if (!live) return
      // Neither answered: keep a prior reading for the same path, else mark git failed so a
      // pending worktree send does not wait forever or silently fall back to local.
      if (changes.git === 'failed' && git.branch === null && git.branches.length === 0) {
        setRead((was) =>
          was?.path === path
            ? was
            : {
                path,
                repo: false,
                failed: true,
                branch: null,
                changed: { files: 0, added: 0, removed: 0 },
              },
        )
        return
      }
      const repo = changes.repo || git.branch !== null || git.branches.length > 0
      if (repo) found = true
      setRead({
        path,
        repo,
        branch: git.branch ?? changes.branch,
        changed: {
          files: changes.files.length,
          added: changes.files.reduce((sum, file) => sum + file.added, 0),
          removed: changes.files.reduce((sum, file) => sum + file.removed, 0),
        },
        ...(changes.repo && !changes.git && changes.files.length === 0 ? { clean: true } : {}),
      })
    })
    return () => {
      live = false
    }
  }, [path, fresh])
  return read?.path === path ? read : null
}

/** Goes up with each commit made in the window and each one taken back, for `useRepo` to read
    again. */
export function useCommits(on: boolean): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!on) return
    return host.on(({ type }) => {
      if (/^repo\.(?:committed|undone)$/.test(type)) setCount((was) => was + 1)
    })
  }, [on])
  return count
}

/** What's uncommitted, as a menu row's quiet note: "+12 −3", or "3 files" for new files only. */
export function changedNote(changed: Repo['changed']): string | undefined {
  if (changed.files === 0) return undefined
  if (changed.added === 0 && changed.removed === 0)
    return `${changed.files} ${changed.files === 1 ? 'file' : 'files'}`
  return `+${changed.added} −${changed.removed}`
}
