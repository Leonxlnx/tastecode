import { randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { HTML_PREVIEW_MAX_BYTES } from '@harness/contracts'

/** Where previews are served on the local server. */
export const HTML_PREVIEW_ROUTE = '/html-preview/'

const HTML_EXTENSIONS = new Set(['.html', '.htm'])

/**
 * The page runs as an opaque origin whatever frame or tab loads it: it cannot
 * read the app, the server's API or any cookie, only run its own scripts.
 */
const SANDBOX_POLICY =
  'sandbox allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads'

/**
 * Pages often draw their mocked screen in an `<iframe srcdoc>`. A relative URL
 * there resolves against the page's own URL, not `about:srcdoc`, so a `#/route`
 * link or `history.replaceState('#/route')` inside the screen loaded the whole
 * page, controls and all, into its own frame. Giving each srcdoc document
 * `<base href="about:srcdoc">` keeps those navigations inside the screen, the
 * way the author meant them. It runs before the page's scripts and follows
 * srcdoc the page sets later, such as when it switches iterations.
 */
const SRCDOC_BASE_SCRIPT = `<script data-tastecode-preview>(() => {
  const mark = 'data-tastecode-srcdoc'
  const base = '<base href="about:srcdoc" ' + mark + '>'
  const fix = (frame) => {
    const html = frame.getAttribute('srcdoc')
    if (html === null || html.includes(mark) || /<base[\\s>]/i.test(html)) return
    const head = /<head(?:\\s[^>]*)?>/i.exec(html)
    const at = head ? head.index + head[0].length : 0
    frame.setAttribute('srcdoc', html.slice(0, at) + base + html.slice(at))
  }
  const scan = (node) => {
    if (node.nodeType !== 1) return
    if (node.tagName === 'IFRAME') fix(node)
    node.querySelectorAll('iframe[srcdoc]').forEach(fix)
  }
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') fix(record.target)
      else record.addedNodes.forEach(scan)
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['srcdoc'] })
})()</script>`

/** The page with the srcdoc fix placed before anything else can run. */
export function withPreviewScript(html: string): string {
  const head = /<head(?:\s[^>]*)?>/i.exec(html)
  if (head) {
    const at = head.index + head[0].length
    return html.slice(0, at) + SRCDOC_BASE_SCRIPT + html.slice(at)
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)
  const at = doctype ? doctype[0].length : 0
  return html.slice(0, at) + SRCDOC_BASE_SCRIPT + html.slice(at)
}

/** Why a path cannot be shown, worded for the agent that asked. */
export class HtmlPreviewError extends Error {}

/** Checks a path names a readable HTML file small enough to preview. */
export async function checkHtmlPreviewFile(file: string): Promise<{ bytes: number }> {
  if (!path.isAbsolute(file)) throw new HtmlPreviewError('path must be an absolute path.')
  if (!HTML_EXTENSIONS.has(path.extname(file).toLowerCase())) {
    throw new HtmlPreviewError('path must name an .html or .htm file.')
  }
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(file)
  } catch {
    throw new HtmlPreviewError(`No file at ${file}. Write the page first, then show it.`)
  }
  if (!info.isFile()) throw new HtmlPreviewError(`${file} is not a file.`)
  if (info.size > HTML_PREVIEW_MAX_BYTES) {
    throw new HtmlPreviewError(
      `${file} is larger than ${HTML_PREVIEW_MAX_BYTES / 1024 / 1024} MB. Inline less, or link heavy assets from the web.`,
    )
  }
  return { bytes: info.size }
}

/**
 * Hands out URLs for HTML files a chat showed. Each file gets one random URL
 * for the life of the server, so a remounted frame reuses it; the file is read
 * on every request, so a reload shows the agent's latest edit.
 */
export class HtmlPreviewFiles {
  #byToken = new Map<string, string>()
  #byFile = new Map<string, string>()

  /** The URL path that serves `file`. The caller has checked the chat may show it. */
  open(file: string): string {
    const resolved = path.resolve(file)
    let token = this.#byFile.get(resolved)
    if (!token) {
      token = randomBytes(24).toString('base64url')
      this.#byFile.set(resolved, token)
      this.#byToken.set(token, resolved)
    }
    return `${HTML_PREVIEW_ROUTE}${token}/${encodeURIComponent(path.basename(resolved))}`
  }

  /** Serves a preview request; false when the request is not for a preview. */
  async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const url = request.url ?? ''
    if (!url.startsWith(HTML_PREVIEW_ROUTE)) return false
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' }).end()
      return true
    }
    const token = /^([A-Za-z0-9_-]{32})(?:\/[^/?#]*)?(?:[?#].*)?$/.exec(
      url.slice(HTML_PREVIEW_ROUTE.length),
    )?.[1]
    const file = token ? this.#byToken.get(token) : undefined
    if (!file) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found')
      return true
    }
    let body: Buffer
    try {
      await checkHtmlPreviewFile(file)
      body = Buffer.from(withPreviewScript(await readFile(file, 'utf8')), 'utf8')
    } catch (error) {
      const message =
        error instanceof HtmlPreviewError ? error.message : 'The page could not be read.'
      response
        .writeHead(404, {
          'content-type': 'text/plain; charset=utf-8',
          'content-security-policy': SANDBOX_POLICY,
          'cache-control': 'no-store',
        })
        .end(message)
      return true
    }
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': body.length,
      'content-security-policy': SANDBOX_POLICY,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'cross-origin',
    })
    response.end(request.method === 'HEAD' ? undefined : body)
    return true
  }
}
