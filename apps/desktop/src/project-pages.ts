import { randomBytes } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { projectFilePath } from './project-file-path.js'

/**
 * A chat's own pages in the in-app Browser (Ctrl+Shift+click on a page, picture, SVG or PDF a
 * chat names). Never a file: address: the Browser's sessions refuse every file: request
 * (`refuseFileRequest`), so no page reaches another drive, a share on another machine or a
 * folder listing. A page of the chat's folder is served by the app under its own scheme,
 * `syntax-page://<grant>/<page>`, and that scheme serves only plain, visible files inside the
 * page's own folder, each request checked again on the real path, under an opaque origin. Such a
 * page has no localStorage or sessionStorage: it gets one in memory that lasts as long as the
 * page (`STORAGE`).
 */
export const PAGE_SCHEME = 'syntax-page'

/** What the Browser is asked to show as a page: an html page, an SVG, a PDF, a picture. */
const PAGES = new Set([
  '.html',
  '.htm',
  '.svg',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.bmp',
  '.ico',
])

/** Types of what a page loads beside itself; anything else goes as plain bytes, never sniffed. */
const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.pdf', 'application/pdf'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/plain; charset=utf-8'],
])

const extOf = (file: string) => path.extname(file).toLowerCase()

/**
 * What every answer carries. The page runs sandboxed WITHOUT same-origin, so it has an opaque
 * origin: its own fetch() of a neighbour file is a cross-origin read with no CORS answer and
 * fails; pictures, styles and scripts of its own folder still load as a page's do. No referrer
 * leaves it, and nothing is sniffed or kept.
 */
const PAGE_HEADERS = {
  'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
}

/**
 * First in every html page: under an opaque origin the first touch of localStorage throws and
 * ends the page's script. Never allow-same-origin instead: the page could then read its folder.
 */
const STORAGE = `<script>(() => {
  document.currentScript.remove()
  const storage = () => {
    const kept = new Map()
    const api = {
      getItem: (key) => kept.get(String(key)) ?? null,
      setItem: (key, value) => void kept.set(String(key), String(value)),
      removeItem: (key) => void kept.delete(String(key)),
      clear: () => kept.clear(),
      key: (index) => [...kept.keys()][index] ?? null,
      get length() { return kept.size },
    }
    return new Proxy(api, {
      get: (_, key) => (key in api ? api[key] : kept.get(key)),
      set: (_, key, value) => !!kept.set(String(key), String(value)),
      has: (_, key) => key in api || kept.has(key),
      deleteProperty: (_, key) => (kept.delete(key), true),
      ownKeys: () => [...kept.keys()],
      getOwnPropertyDescriptor: (_, key) =>
        kept.has(key)
          ? { value: kept.get(key), writable: true, enumerable: true, configurable: true }
          : undefined,
    })
  }
  for (const name of ['localStorage', 'sessionStorage'])
    try {
      window[name]
    } catch {
      Object.defineProperty(window, name, { value: storage(), configurable: true })
    }
})()</script>`

/** What may stand before a page's first element: put any earlier, the script would hide the
    doctype and the page would be drawn by the rules of old pages. */
const BEFORE_PAGE = /^(?:\xef\xbb\xbf)?(?:\s|<!--[\s\S]*?-->|<\?[^>]*>)*(?:<!doctype[^>]*>)?/i

/** An html page with STORAGE in front. One in UTF-16 (its first bytes say so) stays as it is. */
function withStorage(page: Buffer): Buffer {
  const start = page.subarray(0, 2).toString('hex')
  if (start === 'fffe' || start === 'feff') return page
  const at = BEFORE_PAGE.exec(page.toString('latin1'))?.[0].length ?? 0
  return Buffer.concat([page.subarray(0, at), Buffer.from(STORAGE), page.subarray(at)])
}

/** A part of a path no page is ever given: a dot-file or dot-folder (.env, .git, .ssh). */
const hidden = (part: string) => part.startsWith('.')

/** What the Browser shows for an address with no page behind it, instead of an empty window. */
const NOT_HERE =
  '<!doctype html><title>Page not found</title><body style="font:14px system-ui;margin:2rem">' +
  "This page isn't open any more, or its file is gone. Open it from the chat again."

/** How long a page's address waits for its first load before it is dropped. */
const UNUSED_MS = 120_000

/**
 * A chat folder that holds a whole home folder (home itself or a folder above it, such as
 * C:\Users, /Users or /home) or is a drive's root: no page is ever served from it.
 */
export function tooWide(root: string, home: string): boolean {
  const resolved = path.resolve(root)
  if (resolved === path.parse(resolved).root) return true
  const fold = (value: string) => {
    const plain = path.resolve(value).replace(/[\\/]+$/, '')
    return process.platform === 'win32' || process.platform === 'darwin'
      ? plain.toLowerCase()
      : plain
  }
  const top = fold(resolved)
  const mine = fold(home)
  return mine === top || mine.startsWith(`${top}${path.sep}`)
}

/**
 * The grants: one per page opened, for that page's OWN folder only (not the chat's whole
 * folder), dropped when the tab that showed it closes (`revoke`). While that tab shows the web it
 * answers nothing (`suspend`), until the tab itself goes back to it (`resume`).
 */
export class ProjectPages {
  private readonly roots = new Map<string, string>()
  private readonly served = new Set<string>()
  private readonly suspended = new Set<string>()

  constructor(private readonly home: () => string = os.homedir) {}

  /**
   * The address a file of a chat's folder is shown at, or null: only a plain file of a page's
   * kind inside the folder (projectFilePath: no .., no share, symlinks confined), not hidden,
   * in a chat folder that does not hold the home folder.
   */
  async address(value: unknown, projectRootValue: unknown): Promise<string | null> {
    let file: string
    let chat: string
    try {
      file = await projectFilePath(value, projectRootValue)
      chat = await projectFilePath(projectRootValue, projectRootValue)
      if (tooWide(chat, this.home())) return null
      if (path.relative(chat, file).split(path.sep).some(hidden)) return null
      if (!(await lstat(file)).isFile() || !PAGES.has(extOf(file))) return null
    } catch {
      return null
    }
    const grant = randomBytes(16).toString('hex')
    this.roots.set(grant, path.dirname(file))
    // A page that is never loaded does not keep its address: dropped unless served in time.
    const unused = setTimeout(() => {
      if (!this.served.has(grant)) this.roots.delete(grant)
    }, UNUSED_MS)
    unused.unref?.()
    return `${PAGE_SCHEME}://${grant}/${encodeURIComponent(path.basename(file))}`
  }

  /** The tab that showed a grant's page closed: its address answers nothing any more. */
  revoke(grant: string): void {
    this.roots.delete(grant)
    this.served.delete(grant)
    this.suspended.delete(grant)
  }

  /** The tab that showed a grant's page is on the web now: nothing until it goes back there. */
  suspend(grant: string): void {
    this.suspended.add(grant)
  }

  resume(grant: string): void {
    this.suspended.delete(grant)
  }

  /** What the scheme answers: a plain, not hidden file inside the grant's folder, or 404. */
  async serve(request: {
    url: string
    method: string
    referrer?: string
    headers?: { get(name: string): string | null }
  }): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    const missing = () =>
      new Response(request.method === 'HEAD' ? null : NOT_HERE, {
        status: 404,
        headers: { ...PAGE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
      })
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return missing()
    }
    const root = url.protocol === `${PAGE_SCHEME}:` ? this.roots.get(url.hostname) : undefined
    if (!root || this.suspended.has(url.hostname)) return missing()
    // A request another page made (a web page embedding the address) carries its referrer; the
    // grant's own page sends none (no-referrer), and the app's own load sends none.
    const from = request.referrer || request.headers?.get('referer') || ''
    if (from && from !== 'about:client' && !from.startsWith(`${PAGE_SCHEME}://${url.hostname}/`))
      return missing()
    let parts: string[]
    try {
      parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    } catch {
      return missing()
    }
    // Every part a plain, visible name: no climbing, no separators smuggled in, no dot-files.
    if (!parts.length || parts.some((p) => p === '..' || hidden(p) || /[\\/\0]/.test(p)))
      return missing()
    try {
      const file = await projectFilePath(path.join(root, ...parts), root)
      // The real file counts, not the name in the address: a visible link to .env is hidden too.
      if (path.relative(root, file).split(path.sep).some(hidden)) return missing()
      if (!(await lstat(file)).isFile()) return missing()
      this.served.add(url.hostname)
      const type = TYPES.get(extOf(file)) ?? 'application/octet-stream'
      const content = await readFile(file)
      const body = type.startsWith('text/html') ? withStorage(content) : content
      const headers = {
        ...PAGE_HEADERS,
        'Content-Type': type,
        'Content-Length': String(body.byteLength),
      }
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), {
        status: 200,
        headers,
      })
    } catch {
      return missing()
    }
  }
}

/** The answer to every file: request in the in-app Browser's sessions, of any kind, any host. */
export function refuseFileRequest(): Response {
  return new Response(null, { status: 403 })
}

/** Whether an address is one of the chat's pages. */
export function isPageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === `${PAGE_SCHEME}:` && /^[0-9a-f]{32}$/.test(url.hostname)
  } catch {
    return false
  }
}

/** The app's one set of grants: main gives addresses, the user's Browser session serves them. */
export const projectPages = new ProjectPages()
