import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 }
  const byContents = new Map<unknown, unknown>()
  class BrowserWindow {
    static fromWebContents = vi.fn((contents: unknown) => byContents.get(contents) ?? null)
    options: Record<string, unknown>
    webContents: unknown
    constructor(options: Record<string, unknown>) {
      this.options = options
      this.webContents = options['webContents']
      byContents.set(this.webContents, this)
    }
    isDestroyed() {
      return false
    }
  }
  return {
    area,
    byContents,
    BrowserWindow,
    screen: {
      getDisplayMatching: vi.fn(() => ({ workArea: area })),
      getPrimaryDisplay: vi.fn(() => ({ workArea: area })),
      getAllDisplays: vi.fn(() => [{ bounds: area }]),
    },
  }
})
vi.mock('electron', () => ({ BrowserWindow: electron.BrowserWindow, screen: electron.screen }))

const { createBrowserPopupWindows } = await import('./browser-popup-windows.js')
const { POPUP_MAX_SIZE, popupMinWidth } = await import('./browser-popups.js')

const appWindow = {
  isDestroyed: () => false,
  getBounds: () => ({ x: 100, y: 100, width: 1200, height: 800 }),
  getParentWindow: () => null,
  webContents: { id: 1 },
}

/** A tab of the Browser: a <webview> guest shown by the app window. */
const tab = (url: string) => {
  const contents = Object.assign(new EventEmitter(), {
    hostWebContents: appWindow.webContents,
    mainFrame: { url },
  })
  electron.byContents.set(appWindow.webContents, appWindow)
  return contents
}

/** The pop-up's window as Electron makes it, with what created() reads and does. */
const popupWindow = (width = 500, height = 600) => {
  const webContents = new EventEmitter()
  const window = Object.assign(new EventEmitter(), {
    webContents,
    title: '',
    size: [width, height] as [number, number],
    minimum: [320, 240] as [number, number],
    closed: false,
    removeMenu: vi.fn(),
    isDestroyed: () => window.closed,
    getSize: () => window.size,
    setSize: vi.fn((w: number, h: number) => {
      window.size = [w, h]
    }),
    getMinimumSize: () => window.minimum,
    setMinimumSize: vi.fn((w: number, h: number) => {
      window.minimum = [w, h]
    }),
    setTitle: vi.fn((title: string) => {
      window.title = title
    }),
    close: vi.fn(() => {
      window.closed = true
    }),
    getParentWindow: () => appWindow,
    show: vi.fn(),
    showInactive: vi.fn(),
  })
  return window
}

describe('pop-up windows', () => {
  beforeEach(() => electron.byContents.clear())

  it('starts with the opener’s site in the title, not the address it was asked to load', () => {
    const popups = createBrowserPopupWindows()
    const opener = tab('http://127.0.0.1:4692/opener')
    const options = popups.options(opener as never, 'https://id.example.com/', 'width=500')!
    expect(options.title).toBe('http://127.0.0.1:4692')
    expect(options).toMatchObject({ parent: appWindow, frame: true, transparent: false })
    // Wide enough for both sites' names.
    expect(options.minWidth).toBeGreaterThanOrEqual(popupMinWidth('https://id.example.com/'))
    expect(options.minWidth).toBeGreaterThanOrEqual(popupMinWidth('http://127.0.0.1:4692/'))
  })

  it('opens no window when the opener’s own site could not be shown in its title', () => {
    const popups = createBrowserPopupWindows()
    const long = `https://${'a'.repeat(20)}.${'b'.repeat(80)}.example/`
    expect(popups.options(tab(long) as never, 'https://id.example/', '')).toBeUndefined()
    expect(popups.options(tab('about:blank') as never, 'https://id.example/', '')).toBeUndefined()
  })

  it('keeps the title on the site whose document is shown, and never what the page sets', () => {
    const popups = createBrowserPopupWindows({ inactive: true })
    const opener = tab('http://127.0.0.1:4692/opener')
    const window = popupWindow()
    popups.created(window as never, opener as never)
    // Nothing committed yet (the opener may have written into the empty document): the opener.
    expect(window.title).toBe('http://127.0.0.1:4692')
    // The pop-up commits its own page: that site.
    window.webContents.emit('did-navigate', {}, 'https://id.example.com/signin?x=1')
    expect(window.title).toBe('https://id.example.com')
    // A sub-frame's in-page change is not the window's site; the main frame's is.
    window.webContents.emit('did-navigate-in-page', {}, 'https://other.example/#a', false)
    expect(window.title).toBe('https://id.example.com')
    window.webContents.emit('did-navigate-in-page', {}, 'https://id.example.com/#b', true)
    expect(window.title).toBe('https://id.example.com')
    // The page's own title never reaches the title bar.
    const event = { preventDefault: vi.fn() }
    window.emit('page-title-updated', event, 'https://google.com')
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(window.title).toBe('https://id.example.com')
  })

  it('widens for a longer site name, and closes when no window could show it', () => {
    const popups = createBrowserPopupWindows()
    const window = popupWindow(320, 600)
    popups.created(window as never, tab('https://a.example/') as never)
    const host = `login.${'x'.repeat(30)}.example`
    window.webContents.emit('did-navigate', {}, `https://${host}/`)
    expect(window.size[0]).toBeGreaterThanOrEqual(popupMinWidth(`https://${host}/`))
    expect(window.title.endsWith('.example')).toBe(true)
    expect(window.close).not.toHaveBeenCalled()
    const tooLong = `https://${'y'.repeat(60)}.${'z'.repeat(POPUP_MAX_SIZE.width / 10)}/`
    window.webContents.emit('did-navigate', {}, tooLong)
    expect(window.close).toHaveBeenCalledOnce()
  })

  it('closes when what it shows has no site to name', () => {
    const popups = createBrowserPopupWindows()
    const window = popupWindow()
    popups.created(window as never, tab('https://a.example/') as never)
    window.webContents.emit('did-navigate', {}, 'about:blank')
    expect(window.close).toHaveBeenCalledOnce()
  })

  it('refuses the page’s window.moveTo and resizeTo', () => {
    const popups = createBrowserPopupWindows()
    const window = popupWindow()
    popups.created(window as never, tab('https://a.example/') as never)
    const event = { preventDefault: vi.fn() }
    window.webContents.emit('content-bounds-updated', event, {
      x: 0,
      y: 0,
      width: 3000,
      height: 3000,
    })
    expect(event.preventDefault).toHaveBeenCalledOnce()
  })

  it('closes with the tab that opened it, and shows only when ready', () => {
    const popups = createBrowserPopupWindows({ inactive: true })
    const opener = tab('https://a.example/')
    const window = popupWindow()
    popups.created(window as never, opener as never)
    expect(window.showInactive).not.toHaveBeenCalled()
    window.emit('ready-to-show')
    expect(window.showInactive).toHaveBeenCalledOnce()
    expect(window.show).not.toHaveBeenCalled()
    opener.emit('destroyed')
    expect(window.close).toHaveBeenCalledOnce()
  })

  it('finds a frameless window on a display, and does not measure one on no display', () => {
    const popups = createBrowserPopupWindows()
    const shape = (x: number) => ({
      getBounds: () => ({ x, y: 100, width: 500, height: 600 }),
      getContentBounds: () => ({ x, y: 100, width: 500, height: 600 }),
      getContentSize: () => [500, 600],
      getOpacity: () => 1,
      isAlwaysOnTop: () => false,
      isClosable: () => true,
      isMovable: () => true,
      isFocusable: () => true,
      isKiosk: () => false,
      isFullScreen: () => false,
      isModal: () => false,
      getBackgroundColor: () => '#FFFFFF',
    })
    const expected = process.platform === 'linux' ? undefined : 'no title bar'
    expect(popups.problem(shape(100) as never)).toBe(expected)
    expect(popups.problem(shape(-32_000) as never)).toBeUndefined()
  })

  it('builds the window around the page from our options, and names an embedder only for it', () => {
    const popups = createBrowserPopupWindows()
    const page = { id: 50, hostWebContents: undefined }
    const window = popups.create({ width: 500, frame: true }, page as never) as unknown as {
      options: Record<string, unknown>
      getParentWindow: () => unknown
    }
    expect(window.options).toEqual({ width: 500, frame: true, webContents: page })
    window.getParentWindow = () => appWindow
    expect(popups.embedder(page as never)).toBe(appWindow.webContents)
    // A window this did not make (another app window, a capture window) gets none.
    const stranger = { id: 60, hostWebContents: undefined }
    electron.byContents.set(stranger, {
      isDestroyed: () => false,
      getParentWindow: () => appWindow,
    })
    expect(popups.embedder(stranger as never)).toBeUndefined()
    expect(popups.embedder({ id: 70 } as never)).toBeUndefined()
  })
})
