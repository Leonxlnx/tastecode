import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NOTICES_FILE, noticesFile, openNotices } from './licence-notices.js'

let dir: string | undefined
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

describe('the licence notices', () => {
  it('are in the resources of a packaged app and at the checkout root from source', () => {
    const resources = path.join('C:', 'App', 'resources')
    const appPath = path.join('C:', 'repo', 'apps', 'desktop')
    expect(noticesFile(true, resources, appPath)).toBe(path.join(resources, NOTICES_FILE))
    expect(noticesFile(false, resources, appPath)).toBe(path.join('C:', 'repo', NOTICES_FILE))
  })

  it('are shown in their folder when they are there, and not when they are missing', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'notices-'))
    const file = path.join(dir, NOTICES_FILE)
    const show = vi.fn()
    expect(await openNotices(file, show)).toBe(false)
    expect(show).not.toHaveBeenCalled()
    await writeFile(file, '# Notices')
    expect(await openNotices(file, show)).toBe(true)
    expect(show).toHaveBeenCalledWith(file)
  })
})
