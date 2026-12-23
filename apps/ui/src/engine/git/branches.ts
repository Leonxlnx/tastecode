/**
 * The `branch.*` and `checkout.*` messages: switching a folder's branch from the chat box,
 * and a chat's private checkout (a git worktree of its own), answered by TasteCode's server
 * (`workspace.switchBranch`, `thread.unsavedWork`, `thread.discardWorktree`). The desktop
 * host reads git (the branches, what's changed); the server is the one that changes a
 * checkout, so a switch waits for a chat working in it and never lands in a turn.
 *
 * What it does is the classic client's (apps/web App.tsx `selectBranch`, `archiveSession`,
 * `commitChatDelete`): a branch picked for a new chat in the folder itself switches the
 * folder at once; one picked for a private checkout is only where that checkout starts
 * (`startOptions`, read by the chat half's `thread.start`); a chat whose checkout holds work
 * nobody committed is only deleted once the person has said to throw that work away.
 */
import type { ChatWhere, WorkspaceClientMessage } from '@yolren/contracts'
import { PRODUCT_NAME } from '../../product'
import type { Connection, Emit } from '../core/types'

/** The words this half says itself; the server's own (git's) pass through. */
export const WORKSPACE_WORDS = {
  /** A server from before these methods. */
  unsupported: `${PRODUCT_NAME}’s server can’t do this yet.`,
  switch: 'The branch couldn’t be switched.',
  check: 'Its checkout couldn’t be checked.',
  discard: 'Its checkout couldn’t be removed.',
  /** A chat the server doesn't know (yet, or any more). */
  unknown: 'This chat isn’t on the server.',
} as const

/** The server's reason in words to show; its own sentences pass through. */
export function said(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (/^unknown method\b/i.test(text)) return WORKSPACE_WORDS.unsupported
  return text.trim() || fallback
}

/**
 * What `thread.start` takes for where a new chat works: nothing for the folder itself (its
 * branch was switched when it was picked), a private checkout from `base` otherwise. A base
 * that's empty or looks like an option is left out (the checkout starts where the folder is).
 */
export function startOptions(where: ChatWhere | undefined): { isolate?: true; baseRef?: string } {
  if (!where?.isolate) return {}
  const base = typeof where.base === 'string' ? where.base.trim() : ''
  return base && !base.startsWith('-') ? { isolate: true, baseRef: base } : { isolate: true }
}

export function createWorkspaceService(deps: {
  connection: Connection
  emit: Emit
  /** The server's id for one of the window's chats (the chat half knows its new ones). */
  threadOf: (chat: string) => string | undefined
}): { handle(message: WorkspaceClientMessage): void } {
  const { connection, emit, threadOf } = deps
  const request = connection.request

  async function switchBranch(id: string, cwd: string, branch: string) {
    if (!cwd || !branch) {
      emit({ type: 'branch.switched', id, ok: false, error: WORKSPACE_WORDS.switch })
      return
    }
    try {
      const info = await request('workspace.switchBranch', { path: cwd, branch })
      emit({ type: 'branch.switched', id, ok: true, branch: info.branch ?? branch })
    } catch (error) {
      emit({ type: 'branch.switched', id, ok: false, error: said(error, WORKSPACE_WORDS.switch) })
    }
  }

  async function check(id: string, chat: string) {
    const threadId = threadOf(chat)
    // A chat the server never made (one still starting, or gone) has no checkout of its own.
    if (!threadId) return emit({ type: 'checkout.state', id, isolated: false, uncommitted: false })
    try {
      const work = await request('thread.unsavedWork', { threadId })
      emit({
        type: 'checkout.state',
        id,
        isolated: work.isolated,
        uncommitted: work.uncommitted,
        ...(work.unchecked ? { unchecked: true } : {}),
      })
    } catch (error) {
      emit({
        type: 'checkout.state',
        id,
        isolated: false,
        uncommitted: false,
        error: said(error, WORKSPACE_WORDS.check),
      })
    }
  }

  async function discard(id: string, chat: string) {
    const threadId = threadOf(chat)
    if (!threadId)
      return emit({ type: 'checkout.discarded', id, ok: false, error: WORKSPACE_WORDS.unknown })
    try {
      // The person said to throw the uncommitted work away: forced. The server stops the
      // chat's agent first, which works in that checkout.
      await request('thread.discardWorktree', { threadId, force: true })
      emit({ type: 'checkout.discarded', id, ok: true })
    } catch (error) {
      emit({
        type: 'checkout.discarded',
        id,
        ok: false,
        error: said(error, WORKSPACE_WORDS.discard),
      })
    }
  }

  return {
    handle(message) {
      switch (message.type) {
        case 'branch.switch':
          return void switchBranch(String(message.id), String(message.cwd), String(message.branch))
        case 'checkout.check':
          return void check(String(message.id), String(message.chat))
        case 'checkout.discard':
          return void discard(String(message.id), String(message.chat))
      }
    },
  }
}
