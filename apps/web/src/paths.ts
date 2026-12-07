/**
 * File paths as the host and the agents give them. On macOS and Linux every path uses /. On
 * Windows a full path uses \ (C:\dev\app\src), while git, Go to file and GitHub give paths
 * within a project with /. So on Windows these helpers take either separator, join new paths
 * with \, and give paths within a project back with /, the same as on a Mac. Windows also
 * ignores case in paths (c:\Dev is C:\dev).
 */

const WINDOWS = window.yolren?.platform === 'win32'

/** What new paths are joined with: the system's own separator. */
export const SEP = WINDOWS ? '\\' : '/'

const isSep = (char: string | undefined) => char === '/' || (WINDOWS && char === '\\')

const lastSep = (path: string) =>
  WINDOWS ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) : path.lastIndexOf('/')

const same = (a: string, b: string) => (WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b)

/** The last part: a file's or folder's name. */
export const baseName = (path: string) => path.slice(lastSep(path) + 1)

/** Everything before the last part: the folder something is in ('' for a bare name). */
export const dirName = (path: string) => path.slice(0, Math.max(0, lastSep(path)))

/** The parts of a path, at either separator on Windows. */
export const splitPath = (path: string) => path.split(WINDOWS ? /[\\/]/ : '/')

/** Whether a name has a separator in it (so it isn't one name). */
export const hasSep = (name: string) => (WINDOWS ? /[\\/]/.test(name) : name.includes('/'))

/** `name` (which may have folders in it, with /) in `dir`. */
export const joinPath = (dir: string, name: string) =>
  `${dir.replace(/[\\/]+$/, '')}${SEP}${WINDOWS ? name.replaceAll('/', '\\') : name}`

/** Whether `path` is `dir` or anywhere inside it. */
export const isInside = (path: string, dir: string) =>
  same(path, dir) ||
  (path.length > dir.length && isSep(path[dir.length]) && same(path.slice(0, dir.length), dir))

/** A path for people, your home folder as ~: /Users/you/code is ~/code, and on Windows
    C:\Users\you\code is ~\code. */
export const shortPath = (path: string) =>
  path.replace(WINDOWS ? /^[a-z]:\\Users\\[^\\/]+/i : /^\/(?:Users|home)\/[^/]+/, '~')

/** `path` from inside `root`, with /, as git gives it; `path` as it is if it's elsewhere. */
export function relativeTo(path: string, root: string) {
  if (!root || path.length <= root.length || !isInside(path, root)) return path
  const inner = path.slice(root.length + 1)
  return WINDOWS ? inner.replaceAll('\\', '/') : inner
}
