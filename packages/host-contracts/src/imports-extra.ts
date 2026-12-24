/**
 * Bringing in the chats other agents saved on this computer (Claude Code's and Codex's own
 * sessions, and what else the server can read). The server reads those stores only and never
 * writes to them; the window picks from the list the server scanned, so no path in a message
 * ever reaches a reader. Answered by the engine from the server (`chatImport.*` there); the
 * desktop host has no part.
 */

/** A store of saved chats, such as Claude Code's or Codex's. */
export type ImportSource = {
  /** Stable id, such as `codex` or `t3-code`. */
  id: string
  name: string
  /** The agent it belongs to, for its mark. Absent for an app that is not one. */
  agent?: string
  /** `scanning` until its first listing is done. A failed source hides no other source. */
  state: 'ready' | 'scanning' | 'failed'
  workspace?: {
    projects: number
    chats: number
    pinned: number
    archived: number
    unavailable: number
  }
}

/** A chat that can be brought in. */
export type ImportChat = {
  /** Stable across scans; `imports.start` takes these. */
  id: string
  /** The source it is listed under. */
  source: string
  title: string
  /** The folder it belongs to, which becomes a project when it is not one yet. */
  folder: string
  /** The agent that continues it. */
  agent: string
  updatedAt: number
  /** `session`: the agent picks up its own saved session. `copy`: the transcript is kept
      here and handed to a new session with the next message. */
  continuation: 'session' | 'copy'
  /** Already a chat here, by an import or any other way. */
  imported: boolean
  pinned?: boolean
  archived?: boolean
}

export type ImportFolder = {
  path: string
  name: string
  /** `path` as a person reads it, with `~` for the home folder. */
  label: string
  /** Already a project, so bringing its chats in adds no new one. */
  isProject: boolean
  /** Gone from this computer: its chats can be read but not continued in place. */
  missing: boolean
}

/** An import that runs or ran. */
export type ImportJob = {
  state: 'running' | 'finished'
  /** Chats handled so far, whichever way each one ended. */
  done: number
  total: number
  imported: number
  workspace?: string
  matched?: number
  duplicates?: number
  failed: number
  /** Folders that became projects. */
  projects: string[]
  /** The most recently used chat it brought in, for the way there. */
  chat?: string
  /** The chats it could not read, by title (at most the first 50). */
  failedChats?: { id: string; title: string }[]
  /** Stopped before every chosen chat was handled; the rest stay listed. */
  stopped?: boolean
}

/** What can be brought in, told whole on every change (`imports.state`). */
export type ImportsState = {
  /** False until the server has answered a first scan. */
  known: boolean
  /** A source is still listing; the engine asks again by itself until none is. */
  scanning: boolean
  sources: ImportSource[]
  chats: ImportChat[]
  folders: ImportFolder[]
  /** The import under way, or the last one finished while this window watched. */
  job?: ImportJob
  /** The last ask that did not happen, in the server's words. Cleared by the next ask. */
  failed?: string
}

/** Window → engine. */
export type ImportsClientMessage =
  /** Start hearing what can be brought in: answered with `imports.state` at once and on every
      change, until the window goes. The first watch scans. */
  | { type: 'imports.watch' }
  /** Scan again (the list was opened again). */
  | { type: 'imports.scan' }
  /** Bring these chats in (ids from `ImportsState.chats`). Progress arrives as
      `imports.state` with its `job`. */
  | { type: 'imports.start'; chats: string[] }
  | { type: 'imports.workspace'; workspace: 't3-code' }
  /** Stop the import under way after the chat it is on. */
  | { type: 'imports.stop' }

/** Engine → window. */
export type ImportsHostMessage = { type: 'imports.state'; imports: ImportsState }
