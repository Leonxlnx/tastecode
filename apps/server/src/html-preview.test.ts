import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, request, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkHtmlPreviewFile,
  HtmlPreviewError,
  HtmlPreviewFiles,
  withPreviewScript,
} from './html-preview.js'

let folder: string
let server: Server | undefined

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'tastecode-html-preview-'))
})

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = undefined
  await rm(folder, { recursive: true, force: true })
})

async function serve(files: HtmlPreviewFiles): Promise<string> {
  server = createServer((req, res) => {
    void files.handleHttp(req, res).then((handled) => {
      if (!handled) res.writeHead(418).end()
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  return `http://127.0.0.1:${address.port}`
}

function get(url: string, method = 'GET') {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
    (resolve, reject) => {
      const outgoing = request(url, { method }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        )
      })
      outgoing.on('error', reject)
      outgoing.end()
    },
  )
}

describe('HTML previews', () => {
  it('serves a shown page sandboxed and reads it fresh on every request', async () => {
    const page = path.join(folder, 'iterations.html')
    await writeFile(page, '<p>one</p>')
    const files = new HtmlPreviewFiles()
    const origin = await serve(files)
    const route = files.open(page)
    expect(route).toMatch(/^\/html-preview\/[A-Za-z0-9_-]{32}\/iterations\.html$/)
    expect(files.open(page)).toBe(route)

    const first = await get(origin + route)
    expect(first.status).toBe(200)
    expect(first.body).toBe(withPreviewScript('<p>one</p>'))
    expect(first.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(first.headers['content-security-policy']).toMatch(/^sandbox allow-scripts/)
    expect(first.headers['content-security-policy']).not.toContain('allow-same-origin')

    await writeFile(page, '<p>two</p>')
    expect((await get(origin + route)).body).toBe(withPreviewScript('<p>two</p>'))
  })

  it('serves nothing for an unknown token, another method or another route', async () => {
    const files = new HtmlPreviewFiles()
    const origin = await serve(files)
    expect((await get(`${origin}/html-preview/${'a'.repeat(32)}/x.html`)).status).toBe(404)
    expect((await get(`${origin}/html-preview/short/etc/passwd`)).status).toBe(404)
    const page = path.join(folder, 'a.html')
    await writeFile(page, 'x')
    expect((await get(origin + files.open(page), 'POST')).status).toBe(405)
    expect((await get(`${origin}/elsewhere`)).status).toBe(418)
  })

  it('checks a path names an HTML file', async () => {
    const page = path.join(folder, 'a.htm')
    await writeFile(page, 'x')
    await expect(checkHtmlPreviewFile(page)).resolves.toEqual({ bytes: 1 })
    await expect(checkHtmlPreviewFile('a.html')).rejects.toBeInstanceOf(HtmlPreviewError)
    await expect(checkHtmlPreviewFile(path.join(folder, 'b.html'))).rejects.toBeInstanceOf(
      HtmlPreviewError,
    )
    await expect(checkHtmlPreviewFile(folder)).rejects.toBeInstanceOf(HtmlPreviewError)
  })

  it('puts the srcdoc fix before any script of the page', () => {
    const page = '<!doctype html>\n<html><head lang="da"><script>run()</script></head></html>'
    const served = withPreviewScript(page)
    expect(served.indexOf('data-tastecode-preview')).toBeGreaterThan(served.indexOf('<head lang'))
    expect(served.indexOf('data-tastecode-preview')).toBeLessThan(served.indexOf('run()'))
    expect(withPreviewScript('<!DOCTYPE html><p>x</p>')).toMatch(
      /^<!DOCTYPE html><script data-tastecode-preview>/,
    )
    expect(withPreviewScript('<p>x</p>')).toMatch(/^<script data-tastecode-preview>/)
    expect(served).toContain('<base href="about:srcdoc"')
  })
})
