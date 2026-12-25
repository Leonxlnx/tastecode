/**
 * A search call in words a person reads: what is looked for and in which folder, and that
 * the folder lies outside the chat's when it does. A card that showed only the raw pattern
 * ("**\/lexnlin-voice/**") left both unsaid, also when the search ran in the user's home.
 */

const slashes = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
const WILD = /[*?[\]{}]/

/** Whether `path` is `cwd` or lies inside it (a relative path is read from `cwd`). */
function where(path: string, cwd: string): { inside: boolean; rest: string } {
  const full = slashes(path)
  const absolute = /^([a-zA-Z]:)?\//.test(full) || full.startsWith('//')
  if (!absolute) {
    const rest = full === '.' ? '' : full.replace(/^\.\//, '')
    return { inside: !rest.startsWith('..'), rest }
  }
  const base = slashes(cwd)
  // A drive letter's case and a folder's don't matter on Windows; elsewhere they do.
  const loose = /^[a-zA-Z]:\//.test(base)
  const a = loose ? full.toLowerCase() : full
  const b = loose ? base.toLowerCase() : base
  if (a === b) return { inside: true, rest: '' }
  if (a.startsWith(`${b}/`)) return { inside: true, rest: full.slice(base.length + 1) }
  return { inside: false, rest: path }
}

/** "in src/app", "in the chat's folder", "outside the chat's folder, in C:\x": the note comes
    before the path, so a row cut short by its width still shows it. */
export function folderWords(path: string, cwd: string): string {
  const clean = path.trim()
  if (!cwd) return clean ? `in ${clean}` : ''
  if (!clean) return 'in the chat’s folder'
  const { inside, rest } = where(clean, cwd)
  if (!inside) return `outside the chat’s folder, in ${clean}`
  return rest ? `in ${rest}` : 'in the chat’s folder'
}

/** ".ts files", ".ts and .tsx files", or undefined when the name part is not that simple. */
function extensions(name: string): string | undefined {
  const one = /^\*\.([\w-]+)$/.exec(name)
  if (one) return `.${one[1]} files`
  const many = /^\*\.\{([\w-]+(?:,[\w-]+)+)\}$/.exec(name)
  if (!many) return undefined
  const list = many[1]!.split(',').map((ext) => `.${ext}`)
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]} files`
}

/** A file name pattern as words, with the literal folders it starts with split off. */
function patternWords(pattern: string): { what: string; folder: string } {
  const parts = pattern.trim().replace(/\\/g, '/').split('/').filter(Boolean)
  const lead: string[] = []
  while (parts.length > 1 && !WILD.test(parts[0]!)) lead.push(parts.shift()!)
  const folder = lead.join('/')
  while (parts[0] === '**') parts.shift()
  // "x/**" and "x/**/*" are everything inside folders named x.
  const inside =
    parts.length >= 2 &&
    (parts[parts.length - 1] === '**' ||
      (parts[parts.length - 1] === '*' && parts[parts.length - 2] === '**'))
  if (inside) {
    parts.pop()
    if (parts[parts.length - 1] === '**') parts.pop()
  }
  if (parts.length === 1) {
    const name = parts[0]!
    if (!WILD.test(name)) {
      return { what: inside ? `folders named "${name}"` : `files named "${name}"`, folder }
    }
    const kinds = !inside && extensions(name)
    if (kinds) return { what: kinds, folder }
  }
  return { what: `files matching "${pattern.trim()}"`, folder: '' }
}

function join(folder: string, path: string): string {
  if (!folder || !path) return folder || path
  const sep = path.includes('\\') ? '\\' : '/'
  return `${path.replace(/[\\/]+$/, '')}${sep}${folder.split('/').join(sep)}`
}

/** A file name search (Glob): `{ pattern, path? }`. */
export function globWords(pattern: string, path: string, cwd: string): string {
  if (!pattern.trim()) return folderWords(path, cwd)
  const { what, folder } = patternWords(pattern)
  return [what, folderWords(join(folder, path.trim()), cwd)].filter(Boolean).join(' ')
}

/** A text search (Grep): `{ pattern, path?, glob?, type? }`. */
export function grepWords(
  pattern: string,
  path: string,
  cwd: string,
  filter: { glob?: string; type?: string } = {},
): string {
  const glob = filter.glob?.trim() ?? ''
  const type = filter.type?.trim() ?? ''
  const files = glob
    ? `in ${extensions(glob) ?? `files matching "${glob}"`}`
    : type
      ? `in ${type} files`
      : ''
  const text = pattern.trim() ? `"${pattern.trim()}"` : ''
  return [text, files, folderWords(path, cwd)].filter(Boolean).join(' ')
}
