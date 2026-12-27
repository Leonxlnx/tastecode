import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { appUserModelId, keepDevIcon } from './app-identity.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  build: { appId: string }
}

describe('the app’s id on Windows', () => {
  it('is the installer’s in an installed copy', () => {
    expect(appUserModelId(true)).toBe(manifest.build.appId)
  })

  it('is another one from the repository, so the installed app’s shortcut lends it no icon', () => {
    expect(appUserModelId(false)).not.toBe(manifest.build.appId)
  })
})

describe('the shortcut Electron makes for a notification', () => {
  const shellWith = (appUserModelId: string, icon = '') => ({
    readShortcutLink: vi.fn(() => ({ target: 'electron.exe', appUserModelId, icon })),
    writeShortcutLink: vi.fn(() => true),
  })

  it('gets this app’s icon and keeps the rest', () => {
    const shell = shellWith(appUserModelId(false))
    keepDevIcon('C:\\data', 'C:\\app.ico', shell)
    expect(shell.writeShortcutLink).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/Electron\.lnk$/),
      'update',
      {
        target: 'electron.exe',
        appUserModelId: appUserModelId(false),
        icon: 'C:\\app.ico',
        iconIndex: 0,
      },
    )
  })

  it('is left alone when it has the icon already, or is another app’s', () => {
    for (const shell of [
      shellWith(appUserModelId(false), 'C:\\app.ico'),
      shellWith('com.example.other'),
    ]) {
      keepDevIcon('C:\\data', 'C:\\app.ico', shell)
      expect(shell.writeShortcutLink).not.toHaveBeenCalled()
    }
  })

  it('may be missing', () => {
    const shell = shellWith(appUserModelId(false))
    shell.readShortcutLink.mockImplementation(() => {
      throw new Error('Failed to read shortcut link')
    })
    expect(() => keepDevIcon('C:\\data', 'C:\\app.ico', shell)).not.toThrow()
    expect(shell.writeShortcutLink).not.toHaveBeenCalled()
  })
})
