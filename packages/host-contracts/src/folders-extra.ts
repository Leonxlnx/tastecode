/**
 * Folders that keep projects together in the sidebar, folders inside of folders as well, and the
 * context of a project or a folder: what every agent is told before it works there. TasteCode's
 * server keeps both (`folders.*` and `contexts.*` there), so every window has the same ones.
 */
export type ProjectFolder = {
  id: string
  name: string
  /** The folder it is in. Absent: the top of the list. */
  parent?: string
  icon?: string
  color?: string
}

/** What a context is about: one project (its folder on disk), or a folder of projects. */
export type ContextOf = { project: string } | { folder: string }

export type ProjectContext = {
  of: ContextOf
  text: string
  /** Files and folders an agent may want to read, by their whole path. */
  files: string[]
}

export type FoldersState = {
  /** They have been read. */
  known: boolean
  /** False where no server keeps any. */
  available: boolean
  /** Those of one parent in the order they are shown. */
  folders: ProjectFolder[]
  /** The folder of each project that is in one, by the project's path. */
  places: Record<string, string>
  contexts: ProjectContext[]
  /** How many of the window's wishes the server has answered, with yes or no. */
  answered: number
  /** The folder the last `folders.save` with this `ask` made. */
  made?: { ask: number; id: string }
  /** Why the last thing asked for didn't happen; `n` counts them. `ask`: of a context. */
  failed?: { n: number; why: string; ask?: number }
  /** The last context that was asked to be kept, and is. */
  saved?: number
}

export type FoldersClientMessage =
  /** Reads them, and tells of every change from then on. */
  | { type: 'folders.watch' }
  /** Makes a folder, or changes the one with this id. `projects`: go into the new one. */
  | {
      type: 'folders.save'
      folder: { id?: string; name: string; parent?: string; icon?: string; color?: string }
      projects?: string[]
      ask?: number
    }
  /** Puts a folder into another one, or to the top; `before`: a folder there. */
  | { type: 'folders.move'; folder: string; into: string | null; before?: string }
  | { type: 'folders.place'; projects: string[]; into: string | null }
  /** What is in it goes one level up. */
  | { type: 'folders.remove'; folder: string }
  /** Replaces a context; without words and files there is none any more. */
  | { type: 'folders.context'; context: ProjectContext; ask: number }

export type FoldersHostMessage = { type: 'folders.state'; state: FoldersState }
