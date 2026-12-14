import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserExtensions, extensionFolderName, readManifest } from './browser-extensions.js'

const dirs: string[] = []
function temp() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'browser-extensions-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function extension(manifest: Record<string, unknown>, files: Record<string, string> = {}) {
  const dir = temp()
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    writeFileSync(path.join(dir, name), text)
  }
  return dir
}

function host() {
  let n = 0
  return {
    loadExtension: vi.fn(async (_folder: string) => ({ id: `id-${++n}` })),
    removeExtension: vi.fn(),
  }
}

describe('reading an extension', () => {
  it('reads its name and version, resolving a localized name', async () => {
    const dir = extension(
      {
        manifest_version: 3,
        name: '__MSG_appName__',
        version: '1.2.3',
        description: '__MSG_about__',
        default_locale: 'en',
      },
      {
        '_locales/en/messages.json': JSON.stringify({
          appName: { message: 'Dark Pages' },
          about: { message: 'Makes pages dark' },
        }),
      },
    )
    expect(await readManifest(dir)).toEqual({
      name: 'Dark Pages',
      version: '1.2.3',
      description: 'Makes pages dark',
    })
  })

  it('refuses a folder that is not an extension', async () => {
    await expect(readManifest(temp())).rejects.toThrow('no readable manifest.json')
    await expect(readManifest(extension({ name: 'x', manifest_version: 1 }))).rejects.toThrow(
      'manifest_version 2 or 3',
    )
    await expect(readManifest(extension({ manifest_version: 3 }))).rejects.toThrow('has no name')
  })

  it('names its folder after it, safely', () => {
    expect(extensionFolderName('My Ext! 2.0')).toMatch(/^my-ext-2-0-[0-9a-f]{8}$/)
    expect(extensionFolderName('../..')).toMatch(/^extension-[0-9a-f]{8}$/)
  })
})

describe('managing extensions', () => {
  it('copies one in, loads it, turns it off and on, and removes it', async () => {
    const root = path.join(temp(), 'browser-extensions')
    const session = host()
    const extensions = new BrowserExtensions(root, () => session)
    expect(await extensions.any()).toBe(false)

    const source = extension(
      { manifest_version: 3, name: 'Helper', version: '1.0' },
      { 'content.js': 'document.body.dataset.helper = "1"' },
    )
    const [added] = await extensions.add(source)
    expect(added).toMatchObject({ name: 'Helper', version: '1.0', enabled: true })
    expect(added).not.toHaveProperty('error')
    expect(existsSync(path.join(root, added!.folder, 'content.js'))).toBe(true)
    expect(session.loadExtension).toHaveBeenCalledExactlyOnceWith(path.join(root, added!.folder))
    // The user's own folder is only read.
    expect(readdirSync(source).sort()).toEqual(['content.js', 'manifest.json'])

    const [off] = await extensions.setEnabled(added!.folder, false)
    expect(off!.enabled).toBe(false)
    expect(session.removeExtension).toHaveBeenCalledExactlyOnceWith('id-1')

    // Off stays off after a restart.
    const restarted = host()
    const later = new BrowserExtensions(root, () => restarted)
    await later.loadAll()
    expect(restarted.loadExtension).not.toHaveBeenCalled()
    const [on] = await later.setEnabled(added!.folder, true)
    expect(on!.enabled).toBe(true)
    expect(restarted.loadExtension).toHaveBeenCalledOnce()

    expect(await later.remove(added!.folder)).toEqual([])
    expect(restarted.removeExtension).toHaveBeenCalledExactlyOnceWith('id-1')
    expect(existsSync(path.join(root, added!.folder))).toBe(false)
  })

  it('says why one did not load, and loads the rest', async () => {
    const root = path.join(temp(), 'browser-extensions')
    const session = host()
    session.loadExtension.mockRejectedValueOnce(new Error('Manifest key "x" is invalid'))
    const extensions = new BrowserExtensions(root, () => session)
    const list = await extensions.add(
      extension({ manifest_version: 3, name: 'Broken', version: '1' }),
    )
    expect(list[0]).toMatchObject({ name: 'Broken', error: 'Manifest key "x" is invalid' })
    await extensions.add(extension({ manifest_version: 3, name: 'Fine', version: '1' }))

    const restarted = host()
    await new BrowserExtensions(root, () => restarted).loadAll()
    expect(restarted.loadExtension).toHaveBeenCalledTimes(2)
  })

  it('takes every loaded extension out of the session when the app quits, and keeps them on disk', async () => {
    const root = path.join(temp(), 'browser-extensions')
    const session = host()
    const extensions = new BrowserExtensions(root, () => session)
    await extensions.add(extension({ manifest_version: 3, name: 'One', version: '1' }))
    await extensions.add(extension({ manifest_version: 3, name: 'Two', version: '1' }))
    const added = await extensions.add(
      extension({ manifest_version: 3, name: 'Zed off', version: '1' }),
    )
    const off = added.find((one) => one.name === 'Zed off')!
    await extensions.setEnabled(off.folder, false)
    session.removeExtension.mockClear()

    extensions.unloadForQuit()
    expect(session.removeExtension.mock.calls.map(([id]) => id).sort()).toEqual(['id-1', 'id-2'])
    // Again changes nothing: they are out already.
    extensions.unloadForQuit()
    expect(session.removeExtension).toHaveBeenCalledTimes(2)

    // Still there, still on, for the next start.
    const list = await extensions.list()
    expect(list.map((one) => [one.name, one.enabled])).toEqual([
      ['One', true],
      ['Two', true],
      ['Zed off', false],
    ])
    expect(existsSync(path.join(root, off.folder))).toBe(true)
    const restarted = host()
    await new BrowserExtensions(root, () => restarted).loadAll()
    expect(restarted.loadExtension).toHaveBeenCalledTimes(2)
  })

  it('loads nothing once the app quits, and takes out a load that finishes after that', async () => {
    const root = path.join(temp(), 'browser-extensions')
    const first = host()
    await new BrowserExtensions(root, () => first).add(
      extension({ manifest_version: 3, name: 'Slow', version: '1' }),
    )

    // The start's load is still on its way when the quit begins.
    let finish!: (value: { id: string }) => void
    const session = host()
    session.loadExtension.mockImplementationOnce(
      () => new Promise<{ id: string }>((resolve) => (finish = resolve)),
    )
    const extensions = new BrowserExtensions(root, () => session)
    const loading = extensions.loadAll()
    await vi.waitFor(() => expect(session.loadExtension).toHaveBeenCalledOnce())
    extensions.unloadForQuit()
    expect(session.removeExtension).not.toHaveBeenCalled()
    finish({ id: 'late' })
    await loading
    expect(session.removeExtension).toHaveBeenCalledExactlyOnceWith('late')

    // Nothing is loaded after the quit began, also not by the window.
    const [slow] = await extensions.list()
    await extensions.setEnabled(slow!.folder, true)
    await extensions.add(extension({ manifest_version: 3, name: 'New', version: '1' }))
    expect(session.loadExtension).toHaveBeenCalledOnce()
  })

  it('does not touch the session at quit when no extension is loaded', () => {
    const session = vi.fn(host)
    new BrowserExtensions(path.join(temp(), 'browser-extensions'), session).unloadForQuit()
    expect(session).not.toHaveBeenCalled()
  })

  it('acts only on its own folders, never on a path from the window', async () => {
    const root = path.join(temp(), 'browser-extensions')
    const extensions = new BrowserExtensions(root, host)
    await expect(extensions.remove('..')).rejects.toThrow('Unknown extension')
    await expect(extensions.remove(path.join(root, '..'))).rejects.toThrow('Unknown extension')
    await expect(extensions.setEnabled(42, true)).rejects.toThrow('Unknown extension')
    await expect(extensions.add(temp())).rejects.toThrow('no readable manifest.json')
    expect(existsSync(root)).toBe(false)
  })
})
