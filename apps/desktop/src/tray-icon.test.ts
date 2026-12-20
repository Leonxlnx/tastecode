import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

// Run createBackgroundTray without importing main.ts and starting Electron.
const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
const start = main.indexOf('function createBackgroundTray(): void {')
const end = main.indexOf('\nfunction installApplicationMenu', start)
if (start < 0 || end < 0) throw new Error('createBackgroundTray was not found in main.ts.')
const source = main.slice(start, end).replace('(): void', '()')

function trayOn(platform: NodeJS.Platform) {
  const scaled = { scaled: true }
  const loaded = { resize: vi.fn(() => scaled) }
  const nativeImage = { createFromPath: vi.fn(() => loaded) }
  const given: unknown[] = []
  class Tray {
    constructor(icon: unknown) {
      given.push(icon)
    }
    setToolTip(): void {}
    setContextMenu(): void {}
    on(): void {}
  }
  vm.runInNewContext(`${source}\ncreateBackgroundTray()`, {
    tray: undefined,
    process: { platform },
    nativeImage,
    Tray,
    Menu: { buildFromTemplate: () => ({}) },
    productIconPath: 'app-icon.png',
    windowIconPath: platform === 'win32' ? 'app-icon.ico' : 'app-icon.png',
    nativeAppName: 'Syntax',
    showMainWindow: () => {},
    app: { quit: () => {} },
  })
  return { nativeImage, loaded, scaled, given }
}

describe('the tray icon', () => {
  it('is the .ico itself on Windows, so the tray takes the frame drawn for its size', () => {
    const { nativeImage, loaded, given } = trayOn('win32')
    expect(nativeImage.createFromPath).toHaveBeenCalledExactlyOnceWith('app-icon.ico')
    // A scaled copy would be a bitmap: the tray could no longer pick a frame of the .ico.
    expect(loaded.resize).not.toHaveBeenCalled()
    expect(given).toEqual([loaded])
  })

  it('stays the PNG scaled to 20 px on Linux', () => {
    const { nativeImage, loaded, scaled, given } = trayOn('linux')
    expect(nativeImage.createFromPath).toHaveBeenCalledExactlyOnceWith('app-icon.png')
    expect(loaded.resize).toHaveBeenCalledExactlyOnceWith({ width: 20, height: 20 })
    expect(given).toEqual([scaled])
  })

  it('is not made on macOS', () => {
    const { nativeImage, given } = trayOn('darwin')
    expect(nativeImage.createFromPath).not.toHaveBeenCalled()
    expect(given).toEqual([])
  })
})
