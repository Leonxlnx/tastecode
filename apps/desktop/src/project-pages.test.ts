import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { isPageUrl, ProjectPages, refuseFileRequest, tooWide } from './project-pages.js'

const canSymlink = canCreateSymlinks()

describe('a chat’s own pages in the Browser', () => {
  let base: string
  let root: string
  let pages: ProjectPages
  const get = (url: string, referrer = '') => pages.serve({ url, method: 'GET', referrer })

  beforeEach(async () => {
    base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'project-pages-')))
    root = path.join(base, 'chat')
    await mkdir(path.join(root, 'site', 'css'), { recursive: true })
    await mkdir(path.join(root, '.git'), { recursive: true })
    await writeFile(path.join(root, 'site', 'index.html'), '<link rel=stylesheet href=css/a.css>')
    await writeFile(path.join(root, 'site', 'css', 'a.css'), 'body{}')
    await writeFile(path.join(root, 'site', '.env'), 'TOKEN=secret')
    await writeFile(path.join(root, '.env'), 'TOKEN=secret')
    await writeFile(path.join(root, '.git', 'config'), '[remote]')
    await writeFile(path.join(root, 'notes.ts'), 'x')
    await writeFile(path.join(root, 'other.html'), 'x')
    await writeFile(path.join(base, 'secret.txt'), 'outside')
    pages = new ProjectPages(() => path.join(os.tmpdir(), 'not-the-chat-folder'))
  })

  it('serves the opened page and what lies beside it, under an opaque origin', async () => {
    const address = await pages.address(path.join(root, 'site', 'index.html'), root)
    expect(address).toMatch(/^syntax-page:\/\/[0-9a-f]{32}\/index\.html$/)
    expect(isPageUrl(address)).toBe(true)
    const page = await get(address!)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    // Sandboxed without same-origin: the page's own fetch() of a neighbour is cross-origin and,
    // with no CORS answer, unreadable; no referrer leaves it.
    expect(page.headers.get('content-security-policy')).toMatch(/^sandbox /)
    expect(page.headers.get('content-security-policy')).not.toMatch(/allow-same-origin/)
    expect(page.headers.get('access-control-allow-origin')).toBeNull()
    expect(page.headers.get('referrer-policy')).toBe('no-referrer')
    const css = await get(new URL('css/a.css', address!).href)
    expect(css.status).toBe(200)
    expect(await css.text()).toBe('body{}')
  })

  it('gives a page storage that lasts as long as the page, in front of its first element', async () => {
    const served = async (content: string | Buffer) => {
      await writeFile(path.join(root, 'other.html'), content)
      const answer = await get((await pages.address(path.join(root, 'other.html'), root))!)
      const body = Buffer.from(await answer.arrayBuffer())
      expect(answer.headers.get('content-length')).toBe(String(body.byteLength))
      return body
    }
    const page = '<html><script>play()</script>'
    const before = '\uFEFF<?xml version="1.0"?>\n<!-- made > by hand -->\n<!DOCTYPE html>'
    const text = (await served(before + page)).toString()
    expect(text.startsWith(`${before}<script>`)).toBe(true)
    expect(text.endsWith(`</script>${page}`)).toBe(true)
    expect((await served(page)).toString().endsWith(`</script>${page}`)).toBe(true)
    // One written in UTF-16 would be garbled.
    const wide = Buffer.from(`\uFEFF${page}`, 'utf16le')
    expect(await served(wide)).toEqual(wide)

    const script = text.slice(`${before}<script>`.length, text.indexOf('</script>'))
    const remove = vi.fn()
    const kept = runInNewContext(
      `const window = globalThis
       for (const name of ['localStorage', 'sessionStorage'])
         Object.defineProperty(window, name, { configurable: true, get() { throw new Error('no') } });
       ${script};
       localStorage.setItem('score', 7)
       localStorage.theme = 'dark'
       const seen = [localStorage.getItem('score'), localStorage.theme, localStorage.getItem('x'),
         localStorage.x, localStorage.length, localStorage.key(1), Object.keys(localStorage),
         'theme' in localStorage, sessionStorage.length]
       delete localStorage.theme
       localStorage.removeItem('score')
       JSON.stringify([...seen, localStorage.length])`,
      { document: { currentScript: { remove } } },
    )
    expect(JSON.parse(kept)).toEqual([
      '7',
      'dark',
      null,
      null,
      2,
      'theme',
      ['score', 'theme'],
      true,
      0,
      0,
    ])
    expect(remove).toHaveBeenCalledOnce()
  })

  it('a page fetching a neighbour outside its own folder, or a hidden file, gets nothing', async () => {
    const address = (await pages.address(path.join(root, 'site', 'index.html'), root))!
    const grant = new URL(address).host
    for (const url of [
      `syntax-page://${grant}/.env`,
      `syntax-page://${grant}/%2eenv`,
      `syntax-page://${grant}/../.env`,
      `syntax-page://${grant}/../.git/config`,
      `syntax-page://${grant}/../notes.ts`,
      `syntax-page://${grant}/%2e%2e/notes.ts`,
      `syntax-page://${grant}/..%5cnotes.ts`,
      `syntax-page://${grant}/css`,
      `syntax-page://${grant}/`,
      `syntax-page://${'0'.repeat(32)}/index.html`,
      'file:///etc/passwd',
    ])
      expect((await get(url)).status, url).toBe(404)
    expect((await pages.serve({ url: address, method: 'POST' })).status).toBe(405)
  })

  it('a web page embedding a page address gets nothing; the page itself and the app do', async () => {
    const address = (await pages.address(path.join(root, 'site', 'index.html'), root))!
    expect((await get(address, 'https://example.com/')).status).toBe(404)
    expect((await get(address, `syntax-page://${'1'.repeat(32)}/x.html`)).status).toBe(404)
    expect((await get(address, address)).status).toBe(200)
    expect((await get(address)).status).toBe(200)
  })

  it('gives no address in a chat folder that holds the home folder, nor for hidden or outside files', async () => {
    const home = new ProjectPages(() => path.join(root, 'someone'))
    expect(await home.address(path.join(root, 'site', 'index.html'), root)).toBeNull()
    expect(
      tooWide(
        path.join(path.parse(root).root, 'Users'),
        path.join(path.parse(root).root, 'Users', 'a'),
      ),
    ).toBe(true)
    expect(tooWide(path.parse(root).root, path.join(root, 'a'))).toBe(true)
    expect(tooWide(root, path.join(base, 'elsewhere'))).toBe(false)
    expect(await pages.address(path.join(base, 'secret.txt'), root)).toBeNull()
    expect(await pages.address(path.join(root, '..', 'secret.txt'), root)).toBeNull()
    expect(await pages.address(path.join(root, 'site'), root)).toBeNull()
    expect(await pages.address(path.join(root, 'notes.ts'), root)).toBeNull()
    expect(await pages.address(path.join(root, '.git', 'config'), root)).toBeNull()
    expect(await pages.address('\\\\server\\share\\a.html', root)).toBeNull()
  })

  it('answers nothing once the tab that showed the page has closed', async () => {
    const address = (await pages.address(path.join(root, 'other.html'), root))!
    expect((await get(address)).status).toBe(200)
    pages.revoke(new URL(address).host)
    expect((await get(address)).status).toBe(404)
  })

  it('answers nothing while its tab shows the web, and again once that tab goes back', async () => {
    const address = (await pages.address(path.join(root, 'other.html'), root))!
    const grant = new URL(address).host
    pages.suspend(grant)
    const gone = await get(address)
    expect(gone.status).toBe(404)
    // Said in words: the Browser shows this as the page, never an empty window.
    expect(gone.headers.get('content-type')).toMatch(/^text\/html/)
    expect(await gone.text()).toContain('Open it from the chat again')
    pages.resume(grant)
    expect((await get(address)).status).toBe(200)
    pages.revoke(grant)
    pages.resume(grant)
    expect((await get(address)).status).toBe(404)
  })

  it.skipIf(!canSymlink)('serves no link inside the folder that points outside it', async () => {
    await symlink(path.join(base, 'secret.txt'), path.join(root, 'site', 'leak.html'))
    const address = (await pages.address(path.join(root, 'site', 'index.html'), root))!
    expect((await get(new URL('leak.html', address).href)).status).toBe(404)
    expect(await pages.address(path.join(root, 'site', 'leak.html'), root)).toBeNull()
  })

  it.skipIf(!canSymlink)('serves no visible link to a hidden file', async () => {
    await symlink(path.join(root, 'site', '.env'), path.join(root, 'site', 'env.txt'))
    const address = (await pages.address(path.join(root, 'site', 'index.html'), root))!
    expect((await get(new URL('env.txt', address).href)).status).toBe(404)
  })

  describe('an address never loaded', () => {
    afterEach(() => vi.useRealTimers())
    it('is dropped after two minutes; one that loaded stays', async () => {
      const unused = (await pages.address(path.join(root, 'other.html'), root))!
      const used = (await pages.address(path.join(root, 'site', 'index.html'), root))!
      expect((await get(used)).status).toBe(200)
      vi.useFakeTimers()
      const late = (await pages.address(path.join(root, 'other.html'), root))!
      vi.advanceTimersByTime(121_000)
      vi.useRealTimers()
      expect((await get(late)).status).toBe(404)
      expect((await get(used)).status).toBe(200)
      expect(unused).not.toBe(late)
    })
  })

  it('refuses every file: request, a share on another machine included', () => {
    expect(refuseFileRequest().status).toBe(403)
    expect(isPageUrl('file:///C:/a.html')).toBe(false)
    expect(isPageUrl('file://host/share/x.png')).toBe(false)
    expect(isPageUrl('syntax-page://short/a.html')).toBe(false)
  })
})
