import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { isPageUrl, ProjectPages, refuseFileRequest } from './project-pages.js'

const canSymlink = canCreateSymlinks()

describe('a chat’s own pages in the Browser', () => {
  let base: string
  let root: string
  let pages: ProjectPages
  const get = (url: string) => pages.serve({ url, method: 'GET' })

  beforeEach(async () => {
    base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'project-pages-')))
    root = path.join(base, 'chat')
    await mkdir(path.join(root, 'site', 'css'), { recursive: true })
    await writeFile(path.join(root, 'site', 'index.html'), '<link rel=stylesheet href=css/a.css>')
    await writeFile(path.join(root, 'site', 'css', 'a.css'), 'body{}')
    await writeFile(path.join(root, 'notes.ts'), 'x')
    await writeFile(path.join(base, 'secret.txt'), 'outside')
    pages = new ProjectPages()
  })

  it('gives an address of its own scheme for a page inside the chat folder, and serves it', async () => {
    const address = await pages.address(path.join(root, 'site', 'index.html'), root)
    expect(address).toMatch(/^syntax-page:\/\/[0-9a-f]{32}\/site\/index\.html$/)
    expect(isPageUrl(address)).toBe(true)
    const page = await get(address!)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    // What the page loads beside itself, from the same folder.
    const css = await get(new URL('css/a.css', address!).href)
    expect(css.status).toBe(200)
    expect(await css.text()).toBe('body{}')
  })

  it('gives no address for a file outside the folder, a folder, or a file that is no page', async () => {
    expect(await pages.address(path.join(base, 'secret.txt'), root)).toBeNull()
    expect(await pages.address(path.join(root, '..', 'secret.txt'), root)).toBeNull()
    expect(await pages.address(path.join(root, 'site'), root)).toBeNull()
    expect(await pages.address(path.join(root, 'notes.ts'), root)).toBeNull()
    expect(await pages.address('\\\\server\\share\\a.html', root)).toBeNull()
  })

  it('serves nothing outside the folder, no folder listing and nothing for an unknown grant', async () => {
    const address = (await pages.address(path.join(root, 'site', 'index.html'), root))!
    const grant = new URL(address).host
    for (const url of [
      `syntax-page://${grant}/../secret.txt`,
      `syntax-page://${grant}/%2e%2e/secret.txt`,
      `syntax-page://${grant}/site/%2e%2e%2f%2e%2e%2fsecret.txt`,
      `syntax-page://${grant}/site/..%5c..%5csecret.txt`,
      `syntax-page://${grant}/site`,
      `syntax-page://${grant}/`,
      `syntax-page://${'0'.repeat(32)}/site/index.html`,
      'file:///etc/passwd',
    ])
      expect((await get(url)).status, url).toBe(404)
    expect((await pages.serve({ url: address, method: 'POST' })).status).toBe(405)
  })

  it.skipIf(!canSymlink)('serves no link inside the folder that points outside it', async () => {
    await symlink(path.join(base, 'secret.txt'), path.join(root, 'site', 'leak.html'))
    const address = (await pages.address(path.join(root, 'site', 'index.html'), root))!
    expect((await get(new URL('leak.html', address).href)).status).toBe(404)
    expect(await pages.address(path.join(root, 'site', 'leak.html'), root)).toBeNull()
  })

  it('refuses every file: request, a share on another machine included', () => {
    expect(refuseFileRequest().status).toBe(403)
    expect(isPageUrl('file:///C:/a.html')).toBe(false)
    expect(isPageUrl('file://host/share/x.png')).toBe(false)
    expect(isPageUrl('syntax-page://short/a.html')).toBe(false)
  })
})
