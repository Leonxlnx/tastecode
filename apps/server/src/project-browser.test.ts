import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browseFolders } from './project-browser.js'

vi.mock('node:fs', { spy: true })

const made: string[] = []

// The browser canonicalizes with fs/promises realpath, which expands Windows 8.3 short names
// (C:\Users\RUNNER~1 on hosted runners); only realpathSync.native does the same.
function home(): string {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'browse-home-')))
  made.push(root)
  mkdirSync(path.join(root, 'zeta'))
  mkdirSync(path.join(root, 'App 2'))
  mkdirSync(path.join(root, 'App 10'))
  mkdirSync(path.join(root, '.secret'))
  mkdirSync(path.join(root, 'repo', '.git'), { recursive: true })
  writeFileSync(path.join(root, 'notes.txt'), 'x')
  return root
}

afterEach(() => {
  for (const root of made.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('project folder browser', () => {
  it('starts at home and lists only visible folders in natural order', async () => {
    const root = home()
    const result = await browseFolders(undefined, {
      home: root,
      projects: new Set([path.join(root, 'zeta')]),
      platform: 'linux',
    })
    expect(result.path).toBe(root)
    expect(result.parent).toBeUndefined()
    expect(result.roots).toEqual([{ name: 'Home', path: root }])
    expect(result.folders.map((folder) => folder.name)).toEqual(['App 2', 'App 10', 'repo', 'zeta'])
    expect(result.folders.find((folder) => folder.name === 'repo')?.repository).toBe(true)
    expect(result.folders.find((folder) => folder.name === 'zeta')?.added).toBe(true)
    expect(result.truncated).toBe(false)
  })

  it('walks down and back up without leaving the home folder', async () => {
    const root = home()
    const inner = await browseFolders(path.join(root, 'repo'), { home: root, platform: 'linux' })
    expect(inner.parent).toBe(root)
    expect(inner.folders).toEqual([])
    await expect(
      browseFolders(path.dirname(root), { home: root, platform: 'linux' }),
    ).rejects.toThrow(/home folder/)
  })

  it('does not follow a link out of the home folder', async () => {
    const root = home()
    const outside = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'browse-outside-')))
    made.push(outside)
    // A directory symlink needs Developer Mode on Windows; a junction does not.
    symlinkSync(
      outside,
      path.join(root, 'escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const result = await browseFolders(undefined, { home: root, platform: 'linux' })
    expect(result.folders.map((folder) => folder.name)).not.toContain('escape')
    await expect(
      browseFolders(path.join(root, 'escape'), { home: root, platform: 'linux' }),
    ).rejects.toThrow()
  })

  it.skipIf(!canCreateSymlinks())(
    'follows the .git of a listed folder on this computer, not to another',
    async () => {
      const root = home()
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      symlinkSync(path.join(root, 'repo', '.git'), path.join(root, 'zeta', '.git'), 'dir')
      symlinkSync(share, path.join(root, 'App 2', '.git'), 'dir')
      vi.mocked(existsSync).mockClear()
      const { folders } = await browseFolders(undefined, { home: root, platform: 'linux' })
      const repositories = folders.filter((one) => one.repository).map((one) => one.name)
      expect(repositories).toEqual(['repo', 'zeta'])
      expect(vi.mocked(existsSync).mock.calls.join()).not.toContain('App 2')
    },
  )

  it('reports a folder that is gone', async () => {
    const root = home()
    await expect(
      browseFolders(path.join(root, 'missing'), { home: root, platform: 'linux' }),
    ).rejects.toThrow('That folder is no longer available')
  })
})
