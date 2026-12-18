import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkedPermission,
  createBrowserPermissions,
  permissionQuestion,
  requestedPermissions,
  SitePermissionStore,
  siteOf,
  type SiteAnswer,
} from './browser-permissions.js'

const dirs: string[] = []
function storeFile() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'browser-permissions-'))
  dirs.push(dir)
  return path.join(dir, 'browser-permissions.json')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const page = (url = 'https://meet.example.com/room') => ({
  url,
  isMainFrame: true,
  agentDriven: false,
  from: 'the asking tab',
})

function setup(answers: SiteAnswer[], extra: { unavailable?: ['camera'] } = {}) {
  const store = new SitePermissionStore(storeFile())
  const ask = vi.fn(async () => answers.shift() ?? { allow: false, remember: false })
  const permissions = createBrowserPermissions({ store, ask, ...extra })
  return { store, ask, permissions }
}

describe('what a page may ask for', () => {
  it('names camera, microphone and notifications, and nothing else', () => {
    expect(requestedPermissions('media', { mediaTypes: ['video', 'audio'] })).toEqual([
      'camera',
      'microphone',
    ])
    expect(requestedPermissions('media', { mediaTypes: ['audio'] })).toEqual(['microphone'])
    expect(requestedPermissions('notifications', undefined)).toEqual(['notifications'])
    expect(requestedPermissions('media', { mediaTypes: [] })).toBeUndefined()
    expect(requestedPermissions('geolocation', undefined)).toBeUndefined()
    expect(requestedPermissions('display-capture', undefined)).toBeUndefined()
    expect(requestedPermissions('clipboard-read', undefined)).toBeUndefined()
    expect(checkedPermission('media', { mediaType: 'video' })).toBe('camera')
    expect(checkedPermission('media', { mediaType: 'unknown' })).toBeUndefined()
    expect(checkedPermission('midi', undefined)).toBeUndefined()
  })

  it('keeps decisions per https or loopback origin only', () => {
    expect(siteOf('https://meet.example.com/room?x=1')).toBe('https://meet.example.com')
    expect(siteOf('http://127.0.0.1:5173/')).toBe('http://127.0.0.1:5173')
    expect(siteOf('file:///C:/secret.html')).toBeUndefined()
    expect(siteOf('chrome-extension://abc/page.html')).toBeUndefined()
    expect(siteOf('not a url')).toBeUndefined()
    expect(siteOf(undefined)).toBeUndefined()
  })

  it('words the question with the site and what it wants', () => {
    expect(permissionQuestion('https://meet.example.com', ['camera', 'microphone'])).toBe(
      'meet.example.com wants to use your camera and microphone',
    )
    expect(permissionQuestion('http://127.0.0.1:5173', ['notifications'])).toBe(
      '127.0.0.1:5173 wants to show notifications',
    )
  })
})

describe('asking the user', () => {
  it('asks once, remembers the answer for the site and answers checks from it', async () => {
    const { ask, permissions, store } = setup([{ allow: true, remember: true }])
    expect(await permissions.request('media', { mediaTypes: ['video', 'audio'] }, page())).toBe(
      true,
    )
    // The question goes over the asking tab's window.
    expect(ask).toHaveBeenCalledExactlyOnceWith(
      'https://meet.example.com',
      ['camera', 'microphone'],
      'the asking tab',
    )
    expect(
      await permissions.request(
        'media',
        { mediaTypes: ['audio'] },
        page('https://meet.example.com/x'),
      ),
    ).toBe(true)
    expect(ask).toHaveBeenCalledOnce()
    expect(store.get('https://meet.example.com', 'camera')).toBe('allow')
    expect(
      permissions.check('media', 'https://meet.example.com', { mediaType: 'video' }, false),
    ).toBe(true)
    expect(permissions.check('media', 'https://other.example', { mediaType: 'video' }, false)).toBe(
      false,
    )
  })

  it('keeps a block, and asks again after an answer that was not remembered', async () => {
    const { ask, permissions } = setup([
      { allow: false, remember: true },
      { allow: true, remember: false },
      { allow: false, remember: false },
    ])
    expect(await permissions.request('notifications', undefined, page())).toBe(false)
    expect(await permissions.request('notifications', undefined, page())).toBe(false)
    expect(ask).toHaveBeenCalledOnce()

    const other = page('https://chat.example.com/')
    expect(await permissions.request('media', { mediaTypes: ['audio'] }, other)).toBe(true)
    expect(await permissions.request('media', { mediaTypes: ['audio'] }, other)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(3)
  })

  it('never asks for an agent, an embedded frame, a file page or something always refused', async () => {
    const { ask, permissions } = setup([{ allow: true, remember: true }])
    const camera = { mediaTypes: ['video'] }
    expect(await permissions.request('media', camera, { ...page(), agentDriven: true })).toBe(false)
    expect(await permissions.request('media', camera, { ...page(), isMainFrame: false })).toBe(
      false,
    )
    expect(await permissions.request('media', camera, page('file:///C:/a.html'))).toBe(false)
    expect(await permissions.request('geolocation', undefined, page())).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(permissions.check('notifications', 'https://meet.example.com', {}, true)).toBe(false)
  })

  it('refuses a kind this build cannot give without asking', async () => {
    const { ask, permissions } = setup([{ allow: true, remember: true }], {
      unavailable: ['camera'],
    })
    expect(await permissions.request('media', { mediaTypes: ['video'] }, page())).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(await permissions.request('media', { mediaTypes: ['audio'] }, page())).toBe(true)
  })

  it('shows one question at a time and lets the same question share its answer', async () => {
    let release!: (answer: SiteAnswer) => void
    const store = new SitePermissionStore(storeFile())
    const ask = vi.fn(
      (_site: string, _kinds: readonly string[]) =>
        new Promise<SiteAnswer>((resolve) => {
          release = resolve
        }),
    )
    const permissions = createBrowserPermissions({ store, ask })
    const first = permissions.request('notifications', undefined, page())
    const same = permissions.request('notifications', undefined, page())
    const other = permissions.request('notifications', undefined, page('https://b.example'))
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce())
    release({ allow: true, remember: true })
    expect(await first).toBe(true)
    expect(await same).toBe(true)
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2))
    expect(ask.mock.calls[1]![0]).toBe('https://b.example')
    release({ allow: false, remember: false })
    expect(await other).toBe(false)
  })

  it('needs the computer to allow it too (macOS asks for the microphone itself)', async () => {
    const store = new SitePermissionStore(storeFile())
    const permissions = createBrowserPermissions({
      store,
      ask: async () => ({ allow: true, remember: true }),
      usable: async () => false,
    })
    expect(await permissions.request('media', { mediaTypes: ['audio'] }, page())).toBe(false)
  })
})

describe('the decisions on disk', () => {
  it('survive a restart, ignore what they do not know and can be forgotten', () => {
    const file = storeFile()
    const first = new SitePermissionStore(file)
    first.set('https://a.example', ['camera', 'microphone'], 'allow')
    first.set('https://b.example', ['notifications'], 'block')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved.sites['https://a.example']).toEqual({ camera: 'allow', microphone: 'allow' })

    const again = new SitePermissionStore(file)
    expect(again.get('https://a.example', 'camera')).toBe('allow')
    expect(again.get('https://b.example', 'notifications')).toBe('block')
    again.forget('https://a.example')
    expect(again.list()).toEqual([
      { site: 'https://b.example', permissions: { notifications: 'block' } },
    ])
    again.forget()
    expect(new SitePermissionStore(file).list()).toEqual([])
  })

  it('reads a damaged or foreign file as empty and skips entries that are not sites', () => {
    const file = storeFile()
    writeFileSync(file, '{not json')
    expect(new SitePermissionStore(file).list()).toEqual([])
    writeFileSync(
      file,
      JSON.stringify({
        sites: {
          'https://ok.example': { camera: 'allow', geolocation: 'allow', microphone: 'maybe' },
          'file:///etc': { camera: 'allow' },
          'https://ok.example/path': { camera: 'allow' },
        },
      }),
    )
    expect(new SitePermissionStore(file).list()).toEqual([
      { site: 'https://ok.example', permissions: { camera: 'allow' } },
    ])
  })
})
