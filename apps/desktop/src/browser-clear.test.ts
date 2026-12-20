import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearBrowsingData } from './browser-clear.js'
import { createBrowserPermissions, SitePermissionStore } from './browser-permissions.js'

type Sessions = Parameters<typeof clearBrowsingData>[0]

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function profile(extensionIds: string[] = []) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'browser-clear-'))
  dirs.push(dir)
  const file = path.join(dir, 'browser-permissions.json')
  const store = new SitePermissionStore(file)
  const user = {
    clearData: vi.fn(async (_options?: unknown) => {}),
    extensions: { getAllExtensions: () => extensionIds.map((id) => ({ id })) },
  }
  const agent = { clearData: vi.fn(async () => {}) }
  const given = { user, agent, permissions: store } as unknown as Sessions
  return { file, store, user, agent, given }
}

describe('Clear browsing data', () => {
  it("clears the user's and the agent's sessions, keeping the extensions' own data", async () => {
    const { user, agent, given } = profile(['abc', 'def'])
    await clearBrowsingData(given)
    expect(agent.clearData).toHaveBeenCalledWith()
    expect(user.clearData).toHaveBeenCalledWith({
      excludeOrigins: ['chrome-extension://abc', 'chrome-extension://def'],
    })
  })

  it('clears everything of the user session when no extension is loaded', async () => {
    const { user, given } = profile()
    await clearBrowsingData(given)
    expect(user.clearData).toHaveBeenCalledWith({})
  })

  it('forgets every remembered site permission, on disk too, so sites ask again', async () => {
    const { file, store, given } = profile()
    store.set('https://meet.example', ['camera', 'microphone'], 'allow')
    store.set('http://127.0.0.1:4703', ['notifications'], 'block')
    await clearBrowsingData(given)

    expect(store.list()).toEqual([])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, sites: {} })
    expect(new SitePermissionStore(file).list()).toEqual([])
    // The next request from a site that was allowed is a question again.
    const ask = vi.fn(async () => ({ allow: false, remember: false }))
    const permissions = createBrowserPermissions({ store, ask })
    const asked = await permissions.request(
      'media',
      { mediaTypes: ['video'] },
      { url: 'https://meet.example/room', isMainFrame: true, agentDriven: false },
    )
    expect(asked).toBe(false)
    expect(ask).toHaveBeenCalledWith('https://meet.example', ['camera'], undefined)
    expect(permissions.check('media', 'https://meet.example', { mediaType: 'video' }, false)).toBe(
      false,
    )
  })

  it("forgets the permissions even when a session's data could not be cleared", async () => {
    const { store, agent, given } = profile()
    store.set('https://meet.example', ['notifications'], 'allow')
    agent.clearData.mockRejectedValueOnce(new Error('busy'))
    await expect(clearBrowsingData(given)).rejects.toThrow('busy')
    expect(store.list()).toEqual([])
  })
})
