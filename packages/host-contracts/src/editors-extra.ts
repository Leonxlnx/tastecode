/**
 * The code editors on this computer, for opening a project or one of its files there: found and
 * started by the desktop host, which alone knows the programs. The window names one by its id.
 */

export type EditorInfo = {
  id: string
  /** What the person calls it: `Cursor`, `VS Code`. */
  name: string
}

/** Where in an editor: the project's folder, and in it a file with the line to go to. */
export type EditorPlace = {
  root: string
  /** The file's full path, inside `root`. Without one the folder itself opens. */
  file?: string
  line?: number
  col?: number
}

/** Window → host. */
export type EditorsClientMessage =
  /** Which editors are installed. Answered by `editors.listed`. */
  | { type: 'editors.list'; id: string }
  /** Opens a place in one of them. Answered by `editor.opened`. */
  | ({ type: 'editor.open'; id: string; editor: string } & EditorPlace)

/** Why an editor didn't open: it isn't installed any more, the folder or file isn't there, or
    it didn't start. */
export type EditorProblem = 'missing' | 'gone' | 'failed'

/** Host → window. */
export type EditorsHostMessage =
  | { type: 'editors.listed'; id: string; editors: EditorInfo[] }
  | { type: 'editor.opened'; id: string; problem?: EditorProblem }
