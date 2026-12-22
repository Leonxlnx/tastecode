import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openThemeFile } from './open-theme-file.js'

let data: string
let themes: string
const shell = { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }

beforeEach(() => {
  // The hosted Windows runner's temp folder is a short 8.3 name, which only the native call spells out.
  data = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'theme-file-')))
  themes = path.join(data, 'themes')
  mkdirSync(path.join(themes, 'rain'), { recursive: true })
  mkdirSync(path.join(themes, 'folder.json'))
  for (const file of ['harbour.json', 'rain/theme.json', 'rain/rain.glsl', 'rain/run.exe'])
    writeFileSync(path.join(themes, ...file.split('/')), '{}')
  writeFileSync(path.join(data, 'settings.json'), '{}')
  shell.openPath.mockClear()
  shell.openPath.mockResolvedValue('')
  shell.showItemInFolder.mockClear()
})
afterEach(() => rmSync(data, { recursive: true, force: true, maxRetries: 5 }))

describe('openThemeFile', () => {
  it('opens a theme’s file and its program with the person’s own editor', async () => {
    for (const file of ['harbour.json', 'rain/theme.json', 'rain/rain.glsl']) {
      await expect(openThemeFile(file, themes, shell), file).resolves.toBe('')
      expect(shell.openPath).toHaveBeenLastCalledWith(path.join(themes, ...file.split('/')))
    }
    expect(shell.showItemInFolder).not.toHaveBeenCalled()
  })

  it('shows it in its folder where nothing opens such a file', async () => {
    shell.openPath.mockResolvedValue('No application is associated')
    await expect(openThemeFile('rain/rain.glsl', themes, shell)).resolves.toBe('shown')
    expect(shell.showItemInFolder).toHaveBeenCalledWith(path.join(themes, 'rain', 'rain.glsl'))
  })

  it('opens nothing else, whatever the window asks for', async () => {
    for (const asked of [
      '../settings.json',
      'rain/../../settings.json',
      '..\\settings.json',
      path.join(data, 'settings.json'),
      'rain/run.exe',
      'rain/theme.json/x.json',
      'folder.json',
      'missing.json',
      'rain/theme.json:stream.json',
      '.json',
      '',
      7,
      undefined,
    ])
      await expect(openThemeFile(asked, themes, shell), String(asked)).rejects.toThrow()
    expect(shell.openPath).not.toHaveBeenCalled()
  })
})
