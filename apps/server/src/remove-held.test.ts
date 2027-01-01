import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'

// tools/vitest/remove-held.ts: what the clean-up of more than a hundred test files counts on.
it.runIf(process.platform === 'win32')(
  'removes the folder of a program that is just ending',
  async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'held-folder-'))
    const folder = path.join(root, 'project')
    mkdirSync(folder)
    const child = spawn(
      process.execPath,
      ['-e', 'console.log("here"); setTimeout(() => {}, 700)'],
      { cwd: folder, windowsHide: true },
    )
    const ended = once(child, 'exit')
    await once(child.stdout, 'data')
    expect(() => rmSync(root, { recursive: true, force: true })).toThrow(/EBUSY|EPERM/)
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(existsSync(root)).toBe(false)
    await ended
  },
)
