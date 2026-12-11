const WINDOWS = window.yolren?.platform === 'win32'

export const SEP = WINDOWS ? '\\' : '/'

const isSep = (char: string | undefined) => char === '/' || (WINDOWS && char === '\\')

const lastSep = (path: string) =>
  WINDOWS ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) : path.lastIndexOf('/')

const same = (a: string, b: string) => (WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b)

export const baseName = (path: string) => path.slice(lastSep(path) + 1)

export const dirName = (path: string) => path.slice(0, Math.max(0, lastSep(path)))

export const splitPath = (path: string) => path.split(WINDOWS ? /[\\/]/ : '/')

export const hasSep = (name: string) => (WINDOWS ? /[\\/]/.test(name) : name.includes('/'))

export const joinPath = (dir: string, name: string) =>
  `${dir.replace(/[\\/]+$/, '')}${SEP}${WINDOWS ? name.replaceAll('/', '\\') : name}`

export const isInside = (path: string, dir: string) =>
  same(path, dir) ||
  (path.length > dir.length && isSep(path[dir.length]) && same(path.slice(0, dir.length), dir))

export const shortPath = (path: string) =>
  path.replace(WINDOWS ? /^[a-z]:\\Users\\[^\\/]+/i : /^\/(?:Users|home)\/[^/]+/, '~')

export function relativeTo(path: string, root: string) {
  if (!root || path.length <= root.length || !isInside(path, root)) return path
  const inner = path.slice(root.length + 1)
  return WINDOWS ? inner.replaceAll('\\', '/') : inner
}
