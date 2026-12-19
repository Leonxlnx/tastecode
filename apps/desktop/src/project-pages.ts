import { randomBytes } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { projectFilePath } from './project-file-path.js'

/**
 * A chat's own pages in the in-app Browser (Ctrl+Shift+click on a page, picture, SVG or PDF a
 * chat names). Never a file: address: the Browser's sessions refuse every file: request
 * (`refuseFileRequest`), so no page reaches another drive, a share on another machine or a
 * folder listing. A page of the chat's folder is served by the app under its own scheme,
 * `syntax-page://<grant>/<path in the folder>`, and that scheme serves only plain files inside
 * the folder the grant was made for, each request checked again on the real path.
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

/** The folder each grant serves; one grant per folder for the app's run. */
export class ProjectPages {
  private readonly roots = new Map<string, string>()
  private readonly grants = new Map<string, string>()

  /**
   * The address a file of a chat's folder is shown at, or null: only a plain file of a page's
   * kind inside the folder (projectFilePath: no .., no share, symlinks confined).
   */
  async address(value: unknown, projectRootValue: unknown): Promise<string | null> {
    let file: string
    let root: string
    try {
      file = await projectFilePath(value, projectRootValue)
      root = await projectFilePath(projectRootValue, projectRootValue)
      if (!(await lstat(file)).isFile() || !PAGES.has(extOf(file))) return null
    } catch {
      return null
    }
    let grant = this.grants.get(root)
    if (!grant) {
      grant = randomBytes(16).toString('hex')
      this.grants.set(root, grant)
      this.roots.set(grant, root)
    }
    const inside = path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/')
    return `${PAGE_SCHEME}://${grant}/${inside}`
  }

  /** What the scheme answers: a plain file inside the grant's folder, or 404. */
  async serve(request: { url: string; method: string }): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    const missing = () => new Response(null, { status: 404 })
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return missing()
    }
    const root = url.protocol === `${PAGE_SCHEME}:` ? this.roots.get(url.hostname) : undefined
    if (!root) return missing()
    let parts: string[]
    try {
      parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    } catch {
      return missing()
    }
    // Every part a plain name: no climbing, no separators smuggled in by %-escapes.
    if (!parts.length || parts.some((p) => p === '.' || p === '..' || /[\\/\0]/.test(p)))
      return missing()
    try {
      const file = await projectFilePath(path.join(root, ...parts), root)
      if (!(await lstat(file)).isFile()) return missing()
      const body = await readFile(file)
      const headers = {
        'Content-Type': TYPES.get(extOf(file)) ?? 'application/octet-stream',
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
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
