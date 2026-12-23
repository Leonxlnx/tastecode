/**
 * What a reply's words name, read as a file or a web address. Pure: nothing here reads the
 * disk. A file named becomes a link only once `resolve.ts` has found it in the chat's folder.
 *
 * A file is written the ways agents write one: `src/a.ts`, `src/a.ts:12`, `src/a.ts:12:5`,
 * `src/a.ts#L12` (and `#L12C5`, `#L12-L20`), an absolute path, `./src/a.ts`, a diff's
 * `a/src/a.ts` or `b/src/a.ts`, a `file://` address, or a bare name like `Markdown.tsx`.
 */

export type FileRef = { path: string; line?: number; col?: number }

/** `:12`, `:12:5`, `:12-20`, `#L12`, `#L12C5`, `#L12-L20` at the end of a path. */
const AT_LINE =
  /^(.+?)(?::(\d{1,7})(?::(\d{1,7}))?(?:-\d{1,7})?|#L(\d{1,7})(?:C(\d{1,7}))?(?:-L?\d{1,7}(?:C\d{1,7})?)?)$/

/** A file with no dot in its name that agents name often. */
const NAMES = new Set([
  'Makefile',
  'Dockerfile',
  'Containerfile',
  'Procfile',
  'Gemfile',
  'Rakefile',
  'Justfile',
  'Jenkinsfile',
  'Vagrantfile',
  'Brewfile',
  'Podfile',
  'CODEOWNERS',
  'LICENSE',
  'README',
])

const isAbsolute = (path: string) => /^(?:[a-zA-Z]:[\\/]|\/|\\\\)/.test(path)

/** A name with an extension (`a.ts`, `.env.local`), or one of `NAMES`. */
const fileName = (name: string) =>
  /^[\w@+-][\w.@+-]*\.[A-Za-z][\w-]{0,11}$/.test(name) ||
  /^\.[\w-][\w.-]*$/.test(name) ||
  NAMES.has(name)

/**
 * Whether some words could be a file's path: no address scheme (a URL is not a file), no
 * characters a path doesn't have (spaces only in an absolute path, or in a link's target
 * that came %-encoded: `spaced`), and a last part that names a file. Whether there is such
 * a file is `resolve.ts`'s question.
 */
export function looksLikePath(path: string, spaced = false): boolean {
  if (path.length < 2 || path.length > 400) return false
  if (/^[a-z][a-z\d+.-]+:/i.test(path)) return false
  if (/[<>"|?*`$;=\0]/.test(path)) return false
  if (/\s/.test(path) && !spaced && !isAbsolute(path)) return false
  if (path.startsWith('~')) return false
  const last = path.split(/[\\/]/).pop() ?? ''
  if (!last || /^\.+$/.test(last)) return false
  // With a folder in it, it only needs a name; whether that is a file, the check says.
  if (/[\\/]/.test(path)) return /[A-Za-z]/.test(last) && !/^\s|\s$/.test(last)
  return fileName(last)
}

/** A file's path out of a `file://` address, else the address itself. */
function fromFileUrl(text: string) {
  if (!/^file:\/\//i.test(text)) return text
  const rest = text.slice('file://'.length)
  // file:///C:/a.ts and file:///home/a.ts
  return /^\/[a-zA-Z]:[\\/]/.test(rest) ? rest.slice(1) : rest
}

function decoded(text: string) {
  if (!text.includes('%')) return text
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * The file some words name, and the line (and column) after it: null when they don't look
 * like a file. `link`: a Markdown link's target, which may be %-encoded or a `file://` address.
 */
export function parseFileRef(words: string, link = false): FileRef | null {
  let text = words.trim()
  if (link) text = decoded(fromFileUrl(text))
  if (!text) return null
  const at = AT_LINE.exec(text)
  const path = at ? at[1]! : text
  if (!looksLikePath(path, link && /%20/i.test(words))) return null
  const line = at ? Number(at[2] ?? at[4]) : 0
  const col = at ? Number(at[3] ?? at[5] ?? 0) : 0
  return {
    path,
    ...(line > 0 ? { line } : {}),
    ...(line > 0 && col > 0 ? { col } : {}),
  }
}

/**
 * A folder some words name (`docs/`, `src/parts`, `./src/`): parts of letters, digits and
 * `_ @ . + -`, each with a letter in it, and either a slash at the end or more than one part.
 * Null for anything else (a file's name is `parseFileRef`'s). Whether there is such a folder,
 * and whether it is a folder at all, is `resolve.ts`'s question.
 */
export function parseFolderRef(words: string, link = false): FileRef | null {
  let text = words.trim()
  if (link) text = decoded(text)
  if (text.length < 2 || text.length > 400 || text.startsWith('~')) return null
  if (/^[a-z][a-z\d+.-]+:/i.test(text) || /^(?:\\\\|\/\/)/.test(text)) return null
  const parts = text.replace(/^\.\//, '').split('/')
  const trailing = parts.at(-1) === ''
  if (trailing) parts.pop()
  if (!parts.length || (!trailing && parts.length < 2)) return null
  if (!parts.every((part) => /^[\w@.+-]+$/.test(part) && /[A-Za-z]/.test(part))) return null
  return { path: text }
}

/**
 * Paths in running text (not in code or a link): ones with a folder in them (`src/a.ts`), a line
 * after them (`a.ts:12`), or a bare name ending in a common file type in lower case (`run.cmd`,
 * `page.html`). A bare name becomes a link only when the chat's folder has that file
 * (resolve.ts), so words like "Node.js" stay words.
 */
const IN_PROSE =
  /(?<![\w.\\/@:-])(?:(?:[a-zA-Z]:[\\/]|\.{1,2}\/|\/)?(?:[\w@.+-]+[\\/])+[\w@.+-]*\.[A-Za-z][\w-]{0,11}|[\w@+-][\w.@+-]*\.[A-Za-z][\w-]{0,11}(?=:\d|#L\d)|[\w@+-][\w.@+-]*\.(?:html?|css|scss|m?js|cjs|jsx|tsx?|json|md|mdx|txt|csv|ya?ml|toml|xml|svg|png|jpe?g|gif|webp|ico|pdf|docx?|xlsx?|pptx?|py|rb|go|rs|java|kt|swift|cs|cpp|c|h|php|sh|ps1|cmd|bat|sql|log|ini|lock|vue|svelte)(?![\w-]))(?::\d{1,7}(?::\d{1,7})?(?:-\d{1,7})?|#L\d{1,7}(?:C\d{1,7})?(?:-L?\d{1,7})?)?(?![\w\\/-]|\.\w|:\d)/g

/** A folder in running text: `docs/`, `src/parts`, `./src/` (`parseFolderRef` says which). */
const FOLDER_IN_PROSE =
  /(?<![\w.\\/@:-])(?:\.\/)?(?:[\w@+-][\w@.+-]*\/)+(?:[\w@+-][\w@.+-]*)?(?![\w\\/-]|\.\w|:\d)/g

/** Each place in running text that names a file or a folder: where it starts, its words, what it names. */
export function filesInProse(text: string): { at: number; words: string; ref: FileRef }[] {
  if (!/[\\/:#]|\.[a-z]/.test(text)) return []
  const out: { at: number; words: string; ref: FileRef }[] = []
  for (const match of text.matchAll(IN_PROSE)) {
    const ref = parseFileRef(match[0])
    if (ref) out.push({ at: match.index, words: match[0], ref })
  }
  if (!text.includes('/')) return out
  const taken = (at: number, end: number) =>
    out.some((one) => at < one.at + one.words.length && one.at < end)
  const folders: typeof out = []
  for (const match of text.matchAll(FOLDER_IN_PROSE)) {
    // A sentence's full stop after a folder isn't part of it.
    const words = match[0].replace(/\.+$/, '')
    if (taken(match.index, match.index + words.length)) continue
    const ref = parseFolderRef(words)
    if (ref) folders.push({ at: match.index, words, ref })
  }
  return folders.length ? [...out, ...folders].sort((a, b) => a.at - b.at) : out
}

/* ---------- Inside the chat's folder ---------- */

/**
 * A path as the place in the folder `root` it names: relative, with forward slashes, `.` and
 * `..` worked out. Null when it isn't inside the folder: a path outside it, one that climbs
 * out of it, a home (`~`) or network (`\\server`) path, another drive. Nothing outside the
 * folder is ever read or opened, so this is the gate. `caseless`: Windows and macOS, whose
 * file systems don't tell `A.ts` from `a.ts` (the folder's own spelling is the root's).
 */
export function insideRoot(path: string, root: string, caseless: boolean): string | null {
  if (!root || !path) return null
  const slashes = (text: string) => text.replaceAll('\\', '/')
  if (/^(?:\\\\|\/\/)/.test(path) || path.startsWith('~')) return null
  let inner: string
  const full = slashes(path)
  if (isAbsolute(path)) {
    const base = slashes(root).replace(/\/+$/, '')
    const same = caseless
      ? full.slice(0, base.length).toLowerCase() === base.toLowerCase()
      : full.slice(0, base.length) === base
    if (!same || (full.length > base.length && full[base.length] !== '/')) return null
    inner = full.slice(base.length + 1)
  } else inner = full
  const parts: string[] = []
  for (const part of inner.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.length ? parts.join('/') : null
}

/* ---------- Web addresses ---------- */

const LOOPBACK = /^(?:(?:[\w-]+\.)*localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i

/**
 * Where a web address can open: `page` in the app's own browser (https, or http on this
 * machine, as its <webview> allows), `outside` only in the system's (any other http, and
 * mailto), null not at all.
 */
export function webLinkKind(url: string): 'page' | 'outside' | null {
  // Most links in a reply that aren't web addresses are paths: no thrown error for each of
  // them on every streamed piece (the live reply draws its links again as it grows).
  if (!/^(?:https?:\/\/|mailto:)/i.test(url)) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol === 'https:') return 'page'
  if (parsed.protocol === 'http:') return LOOPBACK.test(parsed.hostname) ? 'page' : 'outside'
  if (parsed.protocol === 'mailto:') return 'outside'
  return null
}
