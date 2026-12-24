import { existsSync, lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { canonicalCheckoutRoot } from './checkout-access.js'
import type { Store } from './store.js'

/** A chat with a checkout of its own, and the project that checkout is of. */
export type CheckoutOwner = { threadId: string; projectPath: string }

/**
 * The chat whose private checkout a folder lies in. Another chat may work there too (a side
 * chat beside it, the editor's agent): it belongs to the same project, and the checkout is
 * never a project of its own, which would keep it from being removed with its chat.
 */
export function checkoutOwner(
  store: Pick<Store, 'worktrees'>,
  folder: string,
): CheckoutOwner | undefined {
  const root = canonicalCheckoutRoot(folder)
  // A private checkout is a linked worktree: its `.git` is a file.
  if (!lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })?.isFile()) return undefined
  const found = store
    .worktrees()
    .find((entry) => existsSync(entry.path) && canonicalCheckoutRoot(entry.path) === root)
  return found && { threadId: found.threadId, projectPath: found.repoPath }
}

/** Whether a folder lies in a checkout whose removal began: it is going, or half gone already. */
export function inCheckoutBeingRemoved(
  store: Pick<Store, 'worktreeRemovals'>,
  folder: string,
): boolean {
  const real = (location: string) => {
    try {
      return realpathSync.native(location)
    } catch {
      return path.resolve(location)
    }
  }
  return store.worktreeRemovals().some((root) => {
    const within = path.relative(real(root), real(folder))
    return within !== '..' && !within.startsWith(`..${path.sep}`) && !path.isAbsolute(within)
  })
}

/**
 * Takes private checkouts off the project list, where earlier versions put them when a side
 * chat was started in one. Their chats go to the checkout's project and keep working in it.
 * Whether any was there.
 */
export function unlistCheckoutProjects(
  store: Pick<Store, 'worktrees' | 'projects' | 'mergeCheckoutProject'>,
): boolean {
  if (store.worktrees().length === 0) return false
  let changed = false
  for (const project of store.projects()) {
    const owner = checkoutOwner(store, project.path)
    if (!owner || owner.projectPath === project.path) continue
    store.mergeCheckoutProject(project.path, owner.projectPath)
    changed = true
  }
  return changed
}
