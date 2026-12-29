/**
 * Going back, on TasteCode's server: before each turn that could write, the server keeps
 * where the chat's folder stood (a checkpoint), so the chat and its files can be put back to
 * just before one of your messages, and that undone again. A turn's changes can also be
 * undone on their own. The desktop host's own chats have none of it.
 */

/** A point the chat can go back to: just before one of your messages. */
export type ChatCheckpoint = {
  id: number
  /** The message of yours it stands before (its item's id). */
  item: string
  /** The end of the turn that message started (its item's id), when it's there. */
  turn?: string
  /** The message's first words, as the server names the point. */
  label: string
}

export type RestoreClientMessage =
  /** Where the chat can go back to: answered with `chat.checkpoints`. */
  | { type: 'chat.checkpoints'; chat: string }
  /** The files changed since a checkpoint, which going back to it puts back: answered with
      `chat.changedSince`. */
  | { type: 'chat.changedSince'; id: string; chat: string; checkpoint: number }
  /** Puts the chat and its files back to a checkpoint; what's replaced is kept, so it can be
      undone (`undo` in the answer, `chat.restored`). The chat is then sent again whole. */
  | { type: 'chat.restore'; version?: string; id: string; chat: string; checkpoint: number }
  /** Undoes the last restore, files and chat, with the `undo` it gave: `chat.restored`. */
  | { type: 'chat.undoRestore'; id: string; chat: string; undo: string }
  /** Undoes the changes of a turn (`turn`: its end's item id), the newest that changed files,
      while nothing runs: `chat.restored`. */
  | { type: 'chat.undoTurn'; id: string; chat: string; turn: string }
  /** Puts back what that undo took out, while it can (`putBack`): `chat.restored`. */
  | { type: 'chat.putBackTurn'; id: string; chat: string; turn: string }

export type RestoreHostMessage =
  /** Where the chat can go back to, oldest first. `undo`: the turn (its end's item id) whose
      changes can be undone; `undone`: the one whose changes were, and `putBack` while they can
      be put back (until the chat's next turn). */
  | {
      type: 'chat.checkpoints'
      chat: string
      checkpoints: ChatCheckpoint[]
      undo?: string
      undone?: string
      putBack?: boolean
    }
  /** The files changed since a checkpoint (paths from the chat's folder), or why they
      couldn't be read. */
  | { type: 'chat.changedSince'; version?: string; id: string; files?: string[]; error?: string }
  /** A restore, its undo or a turn's undo done (`undo`: what undoes a restore), or why not. */
  | { type: 'chat.restored'; id: string; ok: boolean; undo?: string; error?: string }
