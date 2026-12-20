/**
 * Keeping or undoing one hunk, or one whole file, of what changed in a chat's folder, on
 * TasteCode's server (Changes). The server compares the folder with its last commit, as Changes
 * does; an undo puts the lines back as they were before that hunk and can itself be undone until
 * the chat's next turn starts. Nothing runs while the chat's agent works.
 */

/** Kept (`accept`) or undone (`reject`). */
export type ReviewDecision = 'accept' | 'reject'

/** One hunk as the server cut it: `header` is its `@@ -a,b +c,d @@` line. */
export type ReviewHunk = { id: string; header: string; decision?: ReviewDecision }

/** One changed file (paths from the repository's top, `/` between folders). */
export type ReviewFile = {
  path: string
  previousPath?: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  binary: boolean
  hunks: ReviewHunk[]
  decision?: ReviewDecision
}

export type ReviewClientMessage =
  /** The chat's changes with what was decided on them: answered with `chat.review`. */
  | { type: 'chat.diff'; id: string; chat: string }
  /** Keeps or undoes one hunk of a file (`hunk`: its id): `chat.reviewed`. */
  | {
      type: 'chat.reviewHunk'
      id: string
      chat: string
      path: string
      hunk: string
      decision: ReviewDecision
    }
  /** Keeps or undoes a whole file: `chat.reviewed`. */
  | { type: 'chat.reviewFile'; id: string; chat: string; path: string; decision: ReviewDecision }
  /** Puts back what an undo took out, with the `undo` it answered: `chat.reviewed`. */
  | { type: 'chat.undoReview'; id: string; chat: string; undo: string }

export type ReviewHostMessage =
  /** The chat's changed files, or why they couldn't be read. */
  | { type: 'chat.review'; id: string; files?: ReviewFile[]; error?: string }
  /** Done, with the files as they now stand (`undo`: what puts an undo back), or why not;
      nothing was written when `ok` is false. */
  | {
      type: 'chat.reviewed'
      id: string
      ok: boolean
      files?: ReviewFile[]
      /**
       * The lines of each file the action changed, as the server read them from disk after
       * writing (from the first `@@`; '' when the file no longer differs), by path. Changes
       * draws them until its own read of that file arrives.
       */
      patches?: Record<string, string>
      undo?: string
      error?: string
    }
