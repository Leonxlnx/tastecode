import * as fs from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadWindowMaterial, saveWindowMaterial } from './window-material.js'
import { loadMainWindowState, saveMainWindowState } from './window-state.js'
import { loadWindowChrome, parseWindowChrome, saveWindowChrome } from './window-theme.js'

vi.mock('node:fs', { spy: true })

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'tastecode-settings-'))
  vi.mocked(fs.mkdirSync).mockClear()
  vi.mocked(fs.writeFileSync).mockClear()
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const synchronousWrites = () =>
  vi.mocked(fs.mkdirSync).mock.calls.length + vi.mocked(fs.writeFileSync).mock.calls.length

// These run from IPC handlers and window events on Electron's main loop.
it('saves chrome, material and window geometry without synchronous file calls', async () => {
  const chrome = parseWindowChrome({
    theme: 'light',
    background: '#ffffff',
    caption: '#f4f4f4',
    symbol: '#111111',
  })
  const state = {
    version: 1 as const,
    bounds: { x: 10, y: 20, width: 1200, height: 800 },
    fullScreen: false,
    maximized: true,
  }
  const files = {
    chrome: path.join(root, 'nested', 'window-chrome.json'),
    material: path.join(root, 'nested', 'window-material.json'),
    state: path.join(root, 'nested', 'window-state.json'),
  }

  saveWindowChrome(files.chrome, chrome)
  saveWindowMaterial(files.material, 'mica')
  saveMainWindowState(files.state, state)

  expect(synchronousWrites()).toBe(0)
  await vi.waitFor(() => {
    expect(loadWindowChrome(files.chrome)).toEqual(chrome)
    expect(loadWindowMaterial(files.material)).toBe('mica')
    expect(loadMainWindowState(files.state)).toEqual(state)
  })
})
