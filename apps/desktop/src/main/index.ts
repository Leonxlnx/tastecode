import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  MessageChannelMain,
  nativeImage,
  nativeTheme,
  Notification,
  screen,
  utilityProcess,
  type BrowserWindowConstructorOptions,
  type Rectangle,
  type UtilityProcess,
  type WebPreferences,
} from 'electron'
import { addGlass, isSupported as liquidGlassSupported } from '@yolren/mac-glass'
import type { WindowMaterial } from '@yolren/contracts'
import { enableCompileCache } from 'node:module'
import { isAbsolute, join, normalize } from 'node:path'

// Keeps V8's compiled code on disk, so every launch after the first parses less JavaScript.
enableCompileCache()

const devUrl = process.env['YOLREN_DEV_URL']
let host: UtilityProcess | null = null

/** The window's corner radius on macOS. The glass is cut to it, and the page's card nests inside. */
const WINDOW_RADIUS = 18
/** 0–1: how much window colour tints the glass. Higher is more frosted, less see-through. */
const GLASS_TINT = 0.45

/**
 * Agents and terminals run in a utility process: a crash or a busy loop there never freezes
 * the window or the main process.
 */
function startHost(): UtilityProcess {
  const child = utilityProcess.fork(join(__dirname, 'host.cjs'), [], {
    serviceName: 'Yolren Host',
    stdio: 'inherit',
  })
  child.on('exit', () => {
    if (host === child) host = null
  })
  host = child
  return child
}

/**
 * Off: the sidebar is solid #f3f4f6 everywhere. True puts a native, heavily blurred material
 * behind the window, which the page tints with #f3f4f6 (apps/web/src/styles/desktop.css):
 * macOS sidebar vibrancy, Windows 11 Acrylic.
 */
const NATIVE_MATERIALS = false
/**
 * On macOS 26+, Apple's Liquid Glass view (packages/mac-glass) instead of vibrancy. Parked:
 * as one pane behind the whole window it looked flat; vibrancy blurs far more.
 */
const MAC_LIQUID_GLASS = false

function windowMaterial(): WindowMaterial {
  if (!NATIVE_MATERIALS) return 'none'
  if (process.platform === 'darwin') {
    return MAC_LIQUID_GLASS && liquidGlassSupported() ? 'glass' : 'vibrancy'
  }
  if (process.platform === 'win32') {
    // Acrylic needs Windows 11 22H2 (build 22621) or later. Both 10 and 11 report "10.0.<build>".
    const build = Number(process.getSystemVersion().split('.')[2])
    return build >= 22_621 ? 'acrylic' : 'none'
  }
  return 'none'
}

/** Window options that let the OS material show wherever the page is transparent. */
function backdropOptions(material: WindowMaterial): BrowserWindowConstructorOptions {
  switch (material) {
    case 'glass':
      return { transparent: true, backgroundColor: '#00000000' }
    case 'vibrancy':
      return { vibrancy: 'sidebar', visualEffectState: 'active', backgroundColor: '#00000000' }
    case 'acrylic':
      return { backgroundMaterial: 'acrylic', backgroundColor: '#00000000' }
    case 'none':
      // The sidebar's colour (--nd-rail-bg in the design).
      return { backgroundColor: '#f3f4f6' }
  }
}

/** What every page of Yolren's runs with: sandboxed behind the preload, talking to the host
    over its own port. */
function pagePreferences(material: WindowMaterial): WebPreferences {
  return {
    preload: join(__dirname, 'preload.cjs'),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
    // The right panel's browser is a <webview>: its pages run in their own process,
    // locked down as they attach (below).
    webviewTag: true,
    additionalArguments: [`--yolren-material=${material}`],
  }
}

/** Loads the interface, at a route of its own for a window that isn't the main one. */
function loadPage(win: BrowserWindow, hash = ''): void {
  if (devUrl) void win.loadURL(hash ? `${devUrl}#${hash}` : devUrl)
  else void win.loadFile(join(__dirname, 'renderer/index.html'), hash ? { hash } : {})
}

const MAC = process.platform === 'darwin'
const WINDOWS = process.platform === 'win32'

/** Yolren's own id with Windows (electron-builder.yml's appId): what its notifications and
    its taskbar button belong to. */
const APP_ID = 'com.yolren.app'

/** Yolren's picture, for the window and its notifications where the system doesn't take it
    from the app itself (Windows and Linux; on macOS it's the bundle's). The build puts it
    beside the bundles (scripts/build.js, dev.js). */
let picture: Electron.NativeImage | null | undefined
function appIcon() {
  if (picture === undefined) {
    const image = nativeImage.createFromPath(join(__dirname, 'icon.png'))
    picture = image.isEmpty() ? null : image
  }
  return picture
}
const MIN_WIDTH = 900
const MIN_HEIGHT = 560

/**
 * No title bar or menu bar on any platform: the page's 40px top row takes their place.
 * macOS: the native window buttons sit inside that row, `buttonsX` in from the left and
 * vertically centred. Windows and Linux: no native buttons at all; the page draws its own
 * at the row's right end (WindowControls in apps/web) and asks for each action over
 * `window:*` below.
 */
function titleBarOptions(buttonsX = 16): BrowserWindowConstructorOptions {
  return MAC
    ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: buttonsX, y: 13 } }
    : { titleBarStyle: 'hidden' }
}

/**
 * Tells a window's page what its window buttons need to know: whether it's maximised (the
 * maximise button the page draws shows which way it goes) and whether it's in full screen
 * (macOS hides its buttons there, and the page takes their room back). After each load, and
 * on every change: its button, a double-click on the top row, a snap, Win+↑.
 */
function reportFrame(win: BrowserWindow): void {
  const send = () => {
    if (win.isDestroyed()) return
    win.webContents.send('window:maximized', win.isMaximized())
    win.webContents.send('window:full-screen', win.isFullScreen())
  }
  win.on('maximize', send)
  win.on('unmaximize', send)
  win.on('enter-full-screen', send)
  win.on('leave-full-screen', send)
  win.webContents.on('did-finish-load', send)
}

/**
 * Windows and Linux open maximised, so this is the window you get on Restore: most of the
 * work area, centred in it.
 */
function restoredBounds(workArea: Rectangle): Rectangle {
  const width = Math.min(workArea.width, Math.max(MIN_WIDTH, Math.round(workArea.width * 0.8)))
  const height = Math.min(workArea.height, Math.max(MIN_HEIGHT, Math.round(workArea.height * 0.85)))
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  }
}

function createWindow(): void {
  const material = windowMaterial()
  // Opens filling the screen the pointer is on, edge to edge between the menu bar and the
  // Dock (or taskbar): the display's work area. On macOS the window is simply that size;
  // on Windows and Linux it's maximised (below), the system's own way to fill it, so the
  // maximise button reads Restore and has a smaller window to go back to.
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const win = new BrowserWindow({
    ...(MAC ? workArea : restoredBounds(workArea)),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    // Shown once the first frame is painted: no flash of an empty window.
    show: false,
    ...(!MAC && appIcon() ? { icon: appIcon()! } : {}),
    ...titleBarOptions(),
    ...backdropOptions(material),
    webPreferences: pagePreferences(material),
  })

  if (material === 'glass') {
    addGlass(win.getNativeWindowHandle(), { cornerRadius: WINDOW_RADIUS, tintOpacity: GLASS_TINT })
  }

  win.once('ready-to-show', () => {
    // Maximising shows the window without focusing it; show() then focuses it.
    if (!MAC) win.maximize()
    win.show()
  })
  // Windows and Linux have no Dock to bring the main window back from, so closing it closes
  // the side chat's window too, and the app quits with them.
  if (!MAC) win.on('closed', () => sideWindow?.close())
  reportFrame(win)
  loadPage(win)
}

/** The side chat's own window, popped out of the right panel. One at a time. */
let sideWindow: BrowserWindow | null = null
const SIDE_SIZE = { width: 400, height: 620 }

/**
 * Opens the side chat in a small window by the right edge of the window it came from, or
 * brings it up if it's open (the page has already handed it the chat to show, by storage).
 */
function popOut(from: BrowserWindow | null): void {
  if (sideWindow) {
    if (sideWindow.isMinimized()) sideWindow.restore()
    sideWindow.show()
    sideWindow.focus()
    return
  }
  const bounds = (from ?? BrowserWindow.getFocusedWindow())?.getBounds()
  const { workArea } = screen.getDisplayMatching(bounds ?? screen.getPrimaryDisplay().workArea)
  const right = Math.min(workArea.x + workArea.width, (bounds?.x ?? 0) + (bounds?.width ?? 0))
  const material = windowMaterial()
  const win = new BrowserWindow({
    ...SIDE_SIZE,
    x: Math.max(workArea.x, right - SIDE_SIZE.width - 24),
    y: Math.max(workArea.y, (bounds?.y ?? workArea.y) + 64),
    minWidth: 320,
    minHeight: 400,
    title: 'Side chat',
    show: false,
    ...(!MAC && appIcon() ? { icon: appIcon()! } : {}),
    fullscreenable: false,
    // As the main window: the window buttons sit in the page's 40px top row.
    ...titleBarOptions(14),
    ...backdropOptions(material),
    webPreferences: pagePreferences(material),
  })
  win.once('ready-to-show', () => win.show())
  reportFrame(win)
  win.on('closed', () => {
    if (sideWindow === win) sideWindow = null
  })
  sideWindow = win
  loadPage(win, 'side-chat')
}

ipcMain.on('window:pop-out', (event) => popOut(BrowserWindow.fromWebContents(event.sender)))

// The side chat's pin: its window stays above other apps' windows until it's unpinned.
ipcMain.on('window:pin', (event, pinned: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win && win === sideWindow) win.setAlwaysOnTop(pinned === true, 'floating')
})

// Each page load gets its own channel straight to the host. Main only introduces the two
// ends; terminal and agent traffic never passes through it, and no local port is opened.
ipcMain.on('host:connect', (event) => {
  const { port1, port2 } = new MessageChannelMain()
  ;(host ?? startHost()).postMessage('connect', [port1])
  event.sender.postMessage('host:port', null, [port2])
})

// The system's folder picker, for the chat box's Open folder. Dialogs belong to a window, so
// this is main's to show; reading what's in the folder is the host's (git.read).
ipcMain.handle('dialog:open-folder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const options = {
    title: 'Open folder',
    buttonLabel: 'Open',
    properties: ['openDirectory' as const, 'createDirectory' as const],
  }
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)
  return result.canceled ? null : (result.filePaths[0] ?? null)
})

// A chat that finished, needs you or failed while you were elsewhere: a system notification,
// main's so it shows as the app's (the page's own needed a permission it wasn't asked for).
// Pressing it brings the window that asked up, and tells it which. Kept until it's gone, or
// it can be collected before it's pressed.
//
// On Windows the taskbar button flashes too, until the window is looked at: Windows holds
// banners back on its own while something is full screen or Do not disturb is on (they go
// straight to the notification centre), and the user saw nothing at all.
const notes = new Set<Notification>()
ipcMain.on('app:notify', (event, note: unknown) => {
  const { title, body, tag } = (note ?? {}) as Record<string, unknown>
  if (typeof title !== 'string' || typeof body !== 'string' || typeof tag !== 'string') return
  const sender = event.sender
  const asking = BrowserWindow.fromWebContents(sender)
  if (WINDOWS && asking && !asking.isDestroyed() && !asking.isFocused()) {
    asking.flashFrame(true)
    asking.once('focus', () => asking.flashFrame(false))
  }
  if (!Notification.isSupported()) return
  const icon = MAC ? null : appIcon()
  const shown = new Notification({
    title: title.slice(0, 120),
    body: body.slice(0, 240),
    ...(icon ? { icon } : {}),
  })
  notes.add(shown)
  const forget = () => notes.delete(shown)
  shown.on('click', () => {
    forget()
    const win = BrowserWindow.fromWebContents(sender)
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    sender.send('app:notification-click', tag)
  })
  shown.on('close', forget)
  shown.on('failed', forget)
  shown.show()
})

// Files' Move to Trash and Reveal in Finder: the system's shell is main's, not the host's.
// Only absolute paths (the page asks for files in a folder it opened). Normalised, since the
// page joins names with / and Windows' Recycle Bin and Explorer want \ throughout.
ipcMain.handle('shell:trash', async (_event, path: unknown) => {
  if (typeof path !== 'string' || !isAbsolute(path)) return false
  return shell.trashItem(normalize(path)).then(
    () => true,
    () => false,
  )
})
ipcMain.on('shell:reveal', (_event, path: unknown) => {
  if (typeof path === 'string' && isAbsolute(path)) shell.showItemInFolder(normalize(path))
})

// The right panel's browser: a page there gets no preload and no Node, runs sandboxed in its
// own session, and opens links meant for a new window in place.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (_attach, preferences) => {
    delete preferences.preload
    preferences.nodeIntegration = false
    preferences.contextIsolation = true
    preferences.sandbox = true
  })
  if (contents.getType() === 'webview') {
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void contents.loadURL(url)
      return { action: 'deny' }
    })
  }
})

// The window buttons the page draws on Windows and Linux act on the window they're in.
ipcMain.on('window:minimize', (event) => BrowserWindow.fromWebContents(event.sender)?.minimize())
ipcMain.on('window:toggle-maximize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win?.isMaximized()) win.unmaximize()
  else win?.maximize()
})
ipcMain.on('window:close', (event) => BrowserWindow.fromWebContents(event.sender)?.close())

/** The main window, if it's open: any window but the side chat's. */
const mainWindow = () => BrowserWindow.getAllWindows().find((win) => win !== sideWindow) ?? null

/**
 * macOS keeps one copy of an app running: opening it again brings that one up. Windows and
 * Linux start a second copy, which would run a second host over the same chats. So there the
 * first copy holds a lock, a second one quits at once, and the first one's window comes up.
 */
const firstCopy = MAC || app.requestSingleInstanceLock()
if (!firstCopy) app.quit()
app.on('second-instance', () => {
  const win = mainWindow()
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

if (!MAC) {
  // macOS draws text in greys; Windows' ClearType draws it in coloured fringes, but only on
  // layers that sit still, so every motion ended with its text snapping from grey to colour.
  // Grey everywhere, as on macOS.
  app.commandLine.appendSwitch('disable-lcd-text')
}

if (WINDOWS) {
  // Notifications on Windows belong to an app id, and show under the name of the Start menu
  // shortcut that carries it. The installer makes that shortcut; without one Electron makes
  // its own as the first notification is shown, named after the program's file: "Electron"
  // for a run from the repository, which is the name Windows then gives its notifications.
  // (A second shortcut named Yolren with the same id was tried: Windows kept Electron's.)
  app.setAppUserModelId(APP_ID)
}

if (firstCopy)
  void app.whenReady().then(() => {
    // Always light, whatever the system setting: the glass, the window chrome and the page's
    // prefers-color-scheme all follow this.
    nativeTheme.themeSource = 'light'
    // The host boots while the window loads, not after.
    startHost()
    createWindow()
    app.on('activate', () => {
      // The side chat's window alone doesn't count: the main one comes back.
      if (!mainWindow()) createWindow()
    })
  })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
