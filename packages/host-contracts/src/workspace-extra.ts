/**
 * Where a chat runs, beyond what the desktop host reads (`git.read`, `git.status`): the
 * window's messages for switching a folder's branch and for a chat's private checkout (a git
 * worktree of its own). TasteCode's server answers them through the engine: the host reads
 * git, the server is the one that switches a checkout and makes or removes a worktree.
 */

/** Where a new chat starts (`chat.send`): in the folder itself, or in a private checkout of
    it, a git worktree on a branch of its own made from `base` (the folder's branch when
    absent). */
export type ChatWhere = { isolate?: boolean; base?: string }

/** Window → engine. */
export type WorkspaceClientMessage =
  /** Switch a folder's checkout to one of its local branches (`git switch`). */
  | { type: 'branch.switch'; id: string; cwd: string; branch: string }
  /** Whether a chat has a private checkout, and whether it holds work nobody committed. */
  | { type: 'checkout.check'; id: string; chat: string }
  /** Removes a chat's private checkout with everything uncommitted in it: the person said to
      throw that work away. The chat itself stays until it's deleted (`chat.delete`). */
  | { type: 'checkout.discard'; id: string; chat: string }

/** Engine → window. */
export type WorkspaceHostMessage =
  /** The branch the folder is on now; or why it couldn't switch (git's reason, made short). */
  | { type: 'branch.switched'; id: string; ok: boolean; branch?: string; error?: string }
  /** `unchecked`: git could not say, so `uncommitted` is true for safety. */
  | {
      type: 'checkout.state'
      id: string
      isolated: boolean
      uncommitted: boolean
      unchecked?: true
      error?: string
    }
  | { type: 'checkout.discarded'; id: string; ok: boolean; error?: string }
