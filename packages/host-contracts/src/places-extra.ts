/**
 * What TasteCode's server adds to the sidebar beyond the desktop host's chats: the projects
 * it keeps (with their names and pins, those with no chats too), a chat's pin and whether
 * it's put away (archived), how soon chats are put away by themselves, and how the line to
 * the server is doing. The desktop host's own chats say none of it: every field is optional,
 * and a window that never hears `places.list` or `engine.state` shows what it always did.
 */

/** A project as the server keeps it: a folder, the name it goes by, whether it's pinned. */
export type Place = {
  /** The folder's absolute path: the project's id, as a chat's `cwd` names it. */
  path: string
  name: string
  pinned: boolean
  /** Epoch ms. */
  created: number
  /** The folder isn't there (moved, renamed or deleted) as the server last looked: its chats
      can't start or carry on until it's back. Absent while it is there. */
  gone?: boolean
}

/**
 * How the line to the server is doing. `connecting`: the first time; `reconnecting`: it was
 * there and went, and is being dialled again; `closed`: put down on purpose. The window has
 * no server of its own when another app holds it (`other-app`) or it stopped (`gone`).
 */
export type EngineState = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'other-app' | 'gone'

/** Window → engine. */
export type PlacesClientMessage =
  /** Start hearing about the projects: answered with `places.list` and `places.settings`
      at once and on every change. */
  | { type: 'places.watch' }
  /** A folder opened here becomes one of the server's projects (one it has already stays). */
  | { type: 'places.add'; path: string }
  | { type: 'places.rename'; path: string; name: string }
  | { type: 'places.pin'; path: string; pinned: boolean }
  /** Takes a project off the list; its folder and its chats stay where they are, and come
      back with it when the folder is added again. */
  | { type: 'places.remove'; path: string }
  /** Chats with nothing happening in them for this many days are put away by themselves;
      null: never. */
  | { type: 'places.archiveAfter'; days: number | null }
  /** Start hearing how the line to the server is doing: answered with `engine.state` at
      once and on every change. */
  | { type: 'engine.watch' }

/** Window → engine, about one chat. */
export type ChatPlacesClientMessage =
  /** Pins a chat, or takes its pin away. */
  | { type: 'chat.pin'; chat: string; pinned: boolean }
  /** Puts a chat away (it leaves its project for Archived), or brings it back. A message
      sent to an archived chat brings it back too. `undo`: an archiving just made is taken back,
      and the chat has the place in the list it had. */
  | { type: 'chat.archive'; chat: string; archived: boolean; undo?: boolean }
  /** Puts a chat away until a time (epoch ms), when it comes back by itself, first in the list
      and unread; null: brings it back now. A message sent to it or a question of its agent
      brings it back sooner. `undo`: as for `chat.archive`. */
  | { type: 'chat.snooze'; chat: string; until: number | null; undo?: boolean }

/** Engine → window. */
export type PlacesHostMessage =
  /** Every project, pinned ones first, each in the order the server keeps them. */
  | { type: 'places.list'; places: Place[] }
  /** `archiveAfter`: days of quiet before a chat is put away by itself; null: never. */
  | { type: 'places.settings'; archiveAfter: number | null }
  | { type: 'engine.state'; state: EngineState }
  /** Something the server turned down that no open chat shows: a chat that wasn't deleted
      or put away, a project that wasn't removed. */
  | { type: 'engine.notice'; text: string }

/** What the server adds to a chat in the list. Absent: the host can't say (no pins of its
    own, nothing put away). */
export type ChatSummaryPlaces = {
  pinned?: boolean
  pinOrder?: string
  /** Put away: listed under Archived, not in its project. */
  archived?: boolean
  /** Put away until then (epoch ms): listed under Snoozed. Absent: it isn't. */
  snoozed?: number
}
