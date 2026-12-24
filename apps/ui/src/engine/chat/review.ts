/**
 * Keeping or undoing one hunk, or a whole file, in Changes (`chat.diff`, `chat.reviewHunk`,
 * `chat.reviewFile`, `chat.undoReview`), on the server's review (`thread.diff`,
 * `thread.reviewHunk`, `thread.reviewFile`, `thread.undoReview`). The server compares the chat's
 * folder with its last commit, as Changes does, and checks that nothing changed in that folder
 * since the hunks were read (`version`); an action is therefore taken on a fresh read, by the
 * hunk's id, so a change elsewhere in the folder doesn't refuse it, and a hunk that is no longer
 * there is said to be gone instead of undoing something else.
 *
 * And what you have looked at of those changes (`chat.seen`, `chat.markSeen`, `chat.since`, on
 * `thread.seenChanges`, `thread.markChanges`, `thread.changesSince`), kept by the server.
 */
import type { ReviewClientMessage, ReviewFile } from '@yolren/contracts'
import type { ResultOf } from '../core/dev'
import type { Connection, Emit } from '../core/types'

type SessionDiff = ResultOf<'thread.diff'>
/** What an action needs of a read of the folder's changes. */
type Read = { version: string; files: Array<{ path: string; hunks: Array<{ id: string }> }> }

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

/** Above this a changed file's lines are not sent along: Changes reads them itself. */
const PATCH_CHARS = 256 * 1024
/** Above this in all, the files past it are left out too: Changes reads them itself. */
const PATCHES_CHARS = 1024 * 1024

/** One file's lines as Changes draws a patch: from the first `@@`. */
function patchOf(file: SessionDiff['files'][number]): string {
  const out: string[] = []
  for (const hunk of file.hunks) {
    out.push(hunk.header)
    for (const line of hunk.lines) {
      out.push(
        `${line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '-' : ' '}${line.text}`,
      )
      if (line.noNewlineAtEnd) out.push('\\ No newline at end of file')
    }
  }
  return out.length ? `${out.join('\n')}\n` : ''
}

/**
 * The lines of each file whose hunks an action changed (`before`: the read it was taken on),
 * so Changes shows them at once: '' for a file that no longer differs. A binary or very large
 * file, and the files past PATCHES_CHARS in all, are left out: Changes reads those itself, as it
 * did before an answer carried any lines.
 */
export function changedPatches(
  before: Read | undefined,
  after: Pick<SessionDiff, 'files'>,
): Record<string, string> | undefined {
  if (!before) return undefined
  const patches: Record<string, string> = {}
  let total = 0
  const was = new Map(before.files.map((file) => [file.path, file.hunks.map((h) => h.id).join()]))
  for (const file of after.files) {
    const ids = file.hunks.map((hunk) => hunk.id).join()
    if (was.get(file.path) === ids || file.binary) continue
    const patch = patchOf(file)
    if (patch.length > PATCH_CHARS || total + patch.length > PATCHES_CHARS) continue
    total += patch.length
    patches[file.path] = patch
  }
  const now = new Set(after.files.map((file) => file.path))
  for (const file of before.files) if (!now.has(file.path)) patches[file.path] = ''
  return Object.keys(patches).length ? patches : undefined
}

/** Said when the hunk or file isn't in the folder's changes any more. */
export const GONE = 'This change isn’t there any more. Changes shows the file as it is now.'

/** Said when the server refused because the folder changed between reading and acting. */
const STALE = /Refresh the diff and try again/

/** What an action needs of a read: its version and its hunks' ids, not its lines. */
function readOf(diff: Pick<SessionDiff, 'version' | 'files'>): Read {
  return {
    version: diff.version,
    files: diff.files.map((file) => ({
      path: file.path,
      hunks: file.hunks.map((hunk) => ({ id: hunk.id })),
    })),
  }
}

export function createReview(deps: {
  request: Connection['request']
  emit: Emit
  /** The server's id of a chat the window knows. */
  threadOf: (ui: string) => string | undefined
  why: (error: unknown) => string
}) {
  const { request, emit, threadOf, why } = deps
  /**
   * The last read of one chat's changes (Changes shows one chat at a time). An action is
   * sent against it without reading the folder again first: the server refuses when the
   * folder changed since (its `version`), and the action then reads afresh and tries once more.
   */
  let known: { threadId: string; read: Read } | undefined
  /** Keeps only what an action needs of a read (not its lines), and answers the read. */
  const remember = <T extends Pick<SessionDiff, 'version' | 'files'>>(
    threadId: string,
    diff: T,
  ) => {
    known = { threadId, read: readOf(diff) }
    return diff
  }

  async function diff(id: string, chat: string) {
    const threadId = threadOf(chat)
    if (!threadId) return emit({ type: 'chat.review', id, error: why(undefined) })
    try {
      emit({
        type: 'chat.review',
        id,
        files: reviewFiles(remember(threadId, await request('thread.diff', { threadId }))),
      })
    } catch (error) {
      emit({ type: 'chat.review', id, error: why(error) })
    }
  }

  /** Acts on the folder's changes as last read; reads them afresh once if they moved since. */
  async function act(
    id: string,
    chat: string,
    run: (threadId: string, read: Read) => Promise<{ diff: SessionDiff; undo?: string } | 'gone'>,
  ) {
    const threadId = threadOf(chat)
    if (!threadId) return emit({ type: 'chat.reviewed', id, ok: false, error: why(undefined) })
    // The last read when there is one; then a fresh read, and once more if the folder moved
    // between that read and the action.
    let reads = known?.threadId === threadId ? 0 : 1
    for (;;) {
      let fresh: SessionDiff | undefined
      try {
        if (reads > 0) fresh = remember(threadId, await request('thread.diff', { threadId }))
        const done = await run(threadId, fresh ?? known!.read)
        if (done === 'gone') {
          // Not in the last read: perhaps it is in the folder now.
          if (!fresh) {
            reads = 1
            continue
          }
          return emit({
            type: 'chat.reviewed',
            id,
            ok: false,
            files: reviewFiles(fresh),
            error: GONE,
          })
        }
        const patches = changedPatches(fresh ? readOf(fresh) : known?.read, done.diff)
        remember(threadId, done.diff)
        return emit({
          type: 'chat.reviewed',
          id,
          ok: true,
          files: reviewFiles(done.diff),
          ...(patches ? { patches } : {}),
          ...(done.undo ? { undo: done.undo } : {}),
        })
      } catch (error) {
        if (reads < 2 && error instanceof Error && STALE.test(error.message)) {
          reads += 1
          continue
        }
        return emit({ type: 'chat.reviewed', id, ok: false, error: why(error) })
      }
    }
  }

  /** Asks about what was looked at; without an answer Changes goes on without it. */
  async function seen(
    id: string,
    chat: string,
    ask: (threadId: string) => Promise<ResultOf<'thread.markChanges'>>,
  ) {
    const threadId = threadOf(chat)
    const answer = threadId ? await ask(threadId).catch(() => undefined) : undefined
    emit({
      type: 'chat.seenFiles',
      id,
      ...(answer ? { files: answer.files } : {}),
      ...(answer?.undo ? { undo: answer.undo } : {}),
    })
  }

  async function since(id: string, chat: string, path: string) {
    const threadId = threadOf(chat)
    const answer = threadId
      ? await request('thread.changesSince', { threadId, path }).catch(() => undefined)
      : undefined
    emit({ type: 'chat.sincePatch', id, patch: answer?.patch ?? null })
  }

  function handle(message: ReviewClientMessage) {
    switch (message.type) {
      case 'chat.seen':
        return void seen(message.id, message.chat, (threadId) =>
          request('thread.seenChanges', { threadId, paths: message.paths }),
        )
      case 'chat.markSeen':
        return void seen(message.id, message.chat, (threadId) =>
          request('thread.markChanges', {
            threadId,
            seen: message.seen,
            unseen: message.unseen,
            ...(message.undo ? { undo: message.undo } : {}),
          }),
        )
      case 'chat.since':
        return void since(message.id, message.chat, message.path)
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
            const before = known?.threadId === threadId ? known.read : undefined
            const patches = changedPatches(before, diff)
            remember(threadId, diff)
            emit({
              type: 'chat.reviewed',
              id: message.id,
              ok: true,
              files: reviewFiles(diff),
              ...(patches ? { patches } : {}),
            })
          } catch (error) {
            emit({ type: 'chat.reviewed', id: message.id, ok: false, error: why(error) })
          }
        })()
    }
  }

  return { handle }
}
