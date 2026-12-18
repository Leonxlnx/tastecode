/**
 * Keeping or undoing one hunk, or a whole file, in Changes (`chat.diff`, `chat.reviewHunk`,
 * `chat.reviewFile`, `chat.undoReview`), on the server's review (`thread.diff`,
 * `thread.reviewHunk`, `thread.reviewFile`, `thread.undoReview`). The server compares the chat's
 * folder with its last commit, as Changes does, and checks that nothing changed in that folder
 * since the hunks were read (`version`); an action is therefore taken on a fresh read, by the
 * hunk's id, so a change elsewhere in the folder doesn't refuse it, and a hunk that is no longer
 * there is said to be gone instead of undoing something else.
 */
import type { ReviewClientMessage, ReviewFile } from '@yolren/contracts'
import type { ResultOf } from '../core/dev'
import type { Connection, Emit } from '../core/types'

type SessionDiff = ResultOf<'thread.diff'>

/** What the window needs of the server's diff: no lines (Changes reads those from the host). */
export function reviewFiles(diff: Pick<SessionDiff, 'files'>): ReviewFile[] {
  return diff.files.map((file) => ({
    path: file.path,
    ...(file.previousPath ? { previousPath: file.previousPath } : {}),
    status: file.status,
    binary: file.binary,
    hunks: file.hunks.map((hunk) => ({
      id: hunk.id,
      header: hunk.header,
      ...(hunk.decision ? { decision: hunk.decision } : {}),
    })),
    ...(file.decision ? { decision: file.decision } : {}),
  }))
}

/** Said when the hunk or file isn't in the folder's changes any more. */
export const GONE = 'This change isn’t there any more. Changes shows the file as it is now.'

/** Said when the server refused because the folder changed between reading and acting. */
const STALE = /Refresh the diff and try again/

export function createReview(deps: {
  request: Connection['request']
  emit: Emit
  /** The server's id of a chat the window knows. */
  threadOf: (ui: string) => string | undefined
  why: (error: unknown) => string
}) {
  const { request, emit, threadOf, why } = deps

  async function diff(id: string, chat: string) {
    const threadId = threadOf(chat)
    if (!threadId) return emit({ type: 'chat.review', id, error: why(undefined) })
    try {
      emit({
        type: 'chat.review',
        id,
        files: reviewFiles(await request('thread.diff', { threadId })),
      })
    } catch (error) {
      emit({ type: 'chat.review', id, error: why(error) })
    }
  }

  /** Reads the folder's changes, then acts on them; once more if the folder moved between. */
  async function act(
    id: string,
    chat: string,
    run: (
      threadId: string,
      diff: SessionDiff,
    ) => Promise<{ diff: Pick<SessionDiff, 'files'>; undo?: string } | 'gone'>,
  ) {
    const threadId = threadOf(chat)
    if (!threadId) return emit({ type: 'chat.reviewed', id, ok: false, error: why(undefined) })
    for (let attempt = 0; ; attempt++) {
      try {
        const now = await request('thread.diff', { threadId })
        const done = await run(threadId, now)
        if (done === 'gone')
          return emit({
            type: 'chat.reviewed',
            id,
            ok: false,
            files: reviewFiles(now),
            error: GONE,
          })
        return emit({
          type: 'chat.reviewed',
          id,
          ok: true,
          files: reviewFiles(done.diff),
          ...(done.undo ? { undo: done.undo } : {}),
        })
      } catch (error) {
        if (attempt === 0 && error instanceof Error && STALE.test(error.message)) continue
        return emit({ type: 'chat.reviewed', id, ok: false, error: why(error) })
      }
    }
  }

  function handle(message: ReviewClientMessage) {
    switch (message.type) {
      case 'chat.diff':
        return void diff(message.id, message.chat)
      case 'chat.reviewHunk':
        return void act(message.id, message.chat, async (threadId, now) => {
          const file = now.files.find((one) => one.path === message.path)
          if (!file?.hunks.some((hunk) => hunk.id === message.hunk)) return 'gone'
          return request('thread.reviewHunk', {
            threadId,
            version: now.version,
            path: message.path,
            hunkId: message.hunk,
            decision: message.decision,
          })
        })
      case 'chat.reviewFile':
        return void act(message.id, message.chat, async (threadId, now) => {
          if (!now.files.some((one) => one.path === message.path)) return 'gone'
          return request('thread.reviewFile', {
            threadId,
            version: now.version,
            path: message.path,
            decision: message.decision,
          })
        })
      case 'chat.undoReview':
        return void (async () => {
          const threadId = threadOf(message.chat)
          if (!threadId)
            return emit({ type: 'chat.reviewed', id: message.id, ok: false, error: why(undefined) })
          try {
            const { diff } = await request('thread.undoReview', { threadId, undo: message.undo })
            emit({ type: 'chat.reviewed', id: message.id, ok: true, files: reviewFiles(diff) })
          } catch (error) {
            emit({ type: 'chat.reviewed', id: message.id, ok: false, error: why(error) })
          }
        })()
    }
  }

  return { handle }
}
