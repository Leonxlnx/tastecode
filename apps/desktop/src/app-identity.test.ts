import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { appUserModelId, keepDevIcon, ownsShortcut, toastActivatorId } from './app-identity.js'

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

describe('what Windows starts for an old notification', () => {
  it('has a name of its own that never changes, and another one in the repository', () => {
    const id = /^\{[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}\}$/
    expect(toastActivatorId(true)).toBe('{6F0E7C52-41B8-4C0C-9E33-8D0B6B7A51F4}')
    expect(toastActivatorId(false)).toMatch(id)
    expect(toastActivatorId(false)).not.toBe(toastActivatorId(true))
  })

  it('is said to be there at a start only by the copy the Start menu opens', () => {
    const shell = (target: string) => ({
      readShortcutLink: vi.fn(() => ({ target })),
    })
    const installed = 'C:\\Users\\me\\AppData\\Local\\Programs\\App\\App.exe'
    const own = shell(installed.toLowerCase())
    expect(ownsShortcut('C:\\data', 'App', installed, own)).toBe(true)
    expect(own.readShortcutLink).toHaveBeenCalledWith(expect.stringMatching(/App\.lnk$/))
    expect(ownsShortcut('C:\\data', 'App', 'D:\\build\\App.exe', shell(installed))).toBe(false)
    const none = {
      readShortcutLink: () => {
        throw new Error('no such file')
      },
    }
    expect(ownsShortcut('C:\\data', 'App', installed, none)).toBe(false)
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
