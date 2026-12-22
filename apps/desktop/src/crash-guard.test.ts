import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CrashGuard, REPEATED_CRASH_MS } from './crash-guard.js'

let folder: string
let file: string
let clock: number
const guard = () => new CrashGuard(file, () => clock)

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'syntax-crash-guard-'))
  file = path.join(folder, 'recent-crashes.json')
  clock = 1_000_000
})
afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('crash guard', () => {
  it('lets the first crash bring the same chat back, and stops after the second', () => {
    const now = guard()
    expect(now.take()).toBe(false)
    now.crashed()
    expect(now.take()).toBe(false)
    clock += 60_000
    now.crashed()
    expect(now.repeated()).toBe(true)
    expect(now.take()).toBe(true)
    // Once: the page that asked starts without the chat, the next one as always.
    expect(now.take()).toBe(false)
  })

  it('counts across a restart of the app', () => {
    guard().crashed()
    clock += 30_000
    guard().crashed()
    expect(guard().take()).toBe(true)
    expect(guard().take()).toBe(false)
  })

  it('does not take two crashes far apart for the same trouble', () => {
    const now = guard()
    now.crashed()
    clock += REPEATED_CRASH_MS
    now.crashed()
    expect(now.repeated()).toBe(false)
  })

  it('starts from nothing with a damaged file', async () => {
    await writeFile(file, '{"at":')
    expect(guard().repeated()).toBe(false)
    await writeFile(file, '["a", null, 5]')
    expect(guard().repeated()).toBe(false)
  })
})

describe('a server that goes down again while the window is up', () => {
  // Main's own function, without importing main.ts and starting Electron.
  const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
  const start = main.indexOf('function leaveOpenChat(): void {')
  const source = main.slice(start, main.indexOf('\n}\n', start) + 2).replace('(): void', '()')

  it('is told to the page from the second crash on, which is never loaded again for it', () => {
    expect(start).toBeGreaterThan(0)
    const webContents = { send: vi.fn(), reload: vi.fn() }
    const crashGuard = guard()
    const context = {
      crashGuard,
      appIsQuitting: false,
      mainWindow: { isDestroyed: () => false, webContents },
    }
    const crash = () => {
      crashGuard.crashed()
      vm.runInNewContext(`${source}\nleaveOpenChat()`, context)
    }
    crash()
    expect(webContents.send).not.toHaveBeenCalled()
    crash()
    expect(webContents.send).toHaveBeenCalledExactlyOnceWith('harness:serverCrashedAgain')
    // What was typed or attached in it stays.
    expect(webContents.reload).not.toHaveBeenCalled()
    // No page heard it: the next one asks as it loads.
    expect(crashGuard.take()).toBe(true)
  })
})
