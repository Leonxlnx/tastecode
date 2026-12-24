/**
 * A project's own scripts, for Run in the terminal and in the palette: read by the desktop
 * host from the folder's package.json, Makefile and pyproject.toml. One runs as the command
 * of a terminal (`pty.open`, `run`), which ends with it.
 */

export type ProjectScript = {
  /** Its name, which is also what its terminal is called. */
  name: string
  /** The command line that runs it: `pnpm run dev`, `make build`. */
  run: string
  /** What it does, where the file says it in one line. */
  does?: string
}

/** Window → host: the scripts of a folder. Answered by `scripts.listed`. */
export type ScriptsClientMessage = { type: 'scripts.list'; id: string; path: string }

/** Host → window. A folder with none, or none that can be read, answers with an empty list. */
export type ScriptsHostMessage = {
  type: 'scripts.listed'
  id: string
  path: string
  scripts: ProjectScript[]
}
