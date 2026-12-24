import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasDesignBrief } from './design-brief.js'

vi.mock('node:fs', { spy: true })

let root = ''
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'harness-brief-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the brief of a Design project', () => {
  it('is found in the project, also through a link on this computer', () => {
    expect(hasDesignBrief(root)).toBe(false)
    const brief = path.join(root, 'design')
    mkdirSync(brief)
    writeFileSync(path.join(brief, 'brief.json'), '{}')
    symlinkSync(brief, path.join(root, '.taste'), 'junction')
    expect(hasDesignBrief(root)).toBe(true)
  })

  // Every message asks, so a link in a repository must not be enough to contact its computer.
  it.skipIf(!canCreateSymlinks())('is not looked for on another computer', () => {
    const share =
      process.platform === 'win32'
        ? '\\\\no-such-host.invalid\\share'
        : '/net/no-such-host.invalid/share'
    symlinkSync(share, path.join(root, '.taste'), 'dir')
    vi.mocked(existsSync).mockClear()
    expect(hasDesignBrief(root)).toBe(false)
    expect(existsSync).not.toHaveBeenCalled()
  })
})
