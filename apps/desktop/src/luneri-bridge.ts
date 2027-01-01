import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { DroppedThing } from './dropped-folder-paths.js'
import {
  HOST_PORT_MESSAGE,
  LUNERI_CHANNELS as C,
  MENU_COMMAND_MESSAGE,
  OPEN_TAB_MESSAGE,
} from './luneri-channels.js'
import { isLuneriKeyChord, isLuneriPageCommand, type LuneriKeyChord } from './luneri-menu.js'
import type { NotificationState } from './notification-state.js'
import type { WindowGlass } from './window-glass.js'

/**
 * `window.yolren`: what the designer's interface asks of the desktop shell (its
 * `DesktopBridge`, packages/host-contracts). Exposed next to `window.harness`, and only in
 * the luneri interface. Its shape is checked against the contract by
 * luneri-bridge-contract.ts (type-checked with the host's settings).
 */
export type LuneriMaterial = 'glass' | 'vibrancy' | 'acrylic' | 'none'
export type LuneriTheme = 'system' | 'light' | 'dark'

export type LuneriBridge = {
  platform: string
  material: LuneriMaterial
  connect(): void
  openFolder(): Promise<string | null>
  openFolders?(): Promise<string[]>
  dropped?(files: File[]): Promise<DroppedThing[]>
  onFullScreen(listener: (full: boolean) => void): void
  trash(path: string): Promise<boolean>
  reveal(path: string): void
  pathForFile(file: File): string
  pictureOf?(file: File): Promise<string | null>
  popOut(): void
  setPinned(pinned: boolean): void
  notify(note: { title: string; body: string; tag: string; silent?: boolean }): void
  onNotificationClick(listener: (tag: string) => void): void
  onNotificationSound?(listener: () => void): void
  notifications?: {
    seen(tags: string[]): void
    state(fresh?: boolean): Promise<NotificationState>
    test(note: {
      title: string
      body: string
      tag: string
      silent?: boolean
    }): Promise<{ sent: boolean; state: NotificationState }>
    openSettings(): void
    onFront(listener: (front: boolean) => void): void
  }
  terminalMenu(selected: boolean): void
  theme(source: LuneriTheme): Promise<boolean>
  grounds?(colours: { dark?: string; light?: string }): void
  glass?: {
    state(): Promise<WindowGlass>
    set(on: boolean): Promise<WindowGlass>
    onChange(listener: (glass: WindowGlass) => void): void
  }
  frame: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    onMaximized(listener: (maximized: boolean) => void): () => void
  }
  zoom: {
    get(): number
    set(factor: number): void
  }
}

/**
 * A menu item reaches the page as the key press it listens for, dispatched where a real one
 * would land (the focused element, else the body) so it bubbles to the page's document and
 * window listeners. Synthetic: it never goes back to the native menu.
 */
/** The page's globals the bridge uses; the desktop package compiles without the DOM lib. */
type PageGlobals = {
  document: { activeElement: EventTarget | null; body: EventTarget }
  KeyboardEvent: new (type: string, init: Record<string, unknown>) => Event
  postMessage(message: unknown, targetOrigin: string, transfer: readonly unknown[]): void
}
function isPage(value: object): value is PageGlobals {
  return 'document' in value && 'KeyboardEvent' in value && 'postMessage' in value
}
/** The window this preload runs in; it always is one. */
function page(): PageGlobals {
  const scope: object = globalThis
  if (!isPage(scope)) throw new Error('The luneri bridge runs only in a page')
  return scope
}

export function pressKey(chord: LuneriKeyChord, mac = process.platform === 'darwin'): void {
  const { document, KeyboardEvent } = page()
  const target = document.activeElement ?? document.body
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: chord.key,
      code: chord.code,
      metaKey: mac,
      ctrlKey: !mac,
      shiftKey: chord.shift === true,
      altKey: chord.alt === true,
      // Tells it from a real press (0): the person may have given the shortcut another key, and
      // the menu's item still does what it says (apps/ui/src/appKeys.ts).
      detail: 1,
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  )
}

/** As many as main looks at (dropped-folder-paths.ts, which a preload can't load). */
const MOST_DROPPED = 128

/** The path of a file the page was handed by the system; empty for one that has none. */
function pathOf(file: File): string {
  try {
    return webUtils.getPathForFile(file)
  } catch {
    return ''
  }
}

export function createLuneriBridge(): LuneriBridge {
  ipcRenderer.on(C.key, (_event, chord: unknown) => {
    if (isLuneriKeyChord(chord)) pressKey(chord)
  })
  // A command with no key: handed to the page as a window message (to this window only).
  ipcRenderer.on(C.command, (_event, command: unknown) => {
    if (isLuneriPageCommand(command))
      page().postMessage({ type: MENU_COMMAND_MESSAGE, command }, '*', [])
  })

  // A web address to open in a top tab (a link's native menu): http and https only.
  ipcRenderer.on(C.openTab, (_event, url: unknown) => {
    if (typeof url === 'string' && url.length <= 4096 && /^https?:\/\//i.test(url))
      page().postMessage({ type: OPEN_TAB_MESSAGE, url }, '*', [])
  })

  // The host's port lands here, in the isolated preload world, and is handed to the page.
  // A file:// page's origin is "null", which cannot be named as a target; the message goes
  // to this window only either way.
  ipcRenderer.on(C.hostPort, (event) => {
    page().postMessage(HOST_PORT_MESSAGE, '*', event.ports)
  })

  // Whether the window is maximised: main says so after each load and on every change.
  let maximized = false
  // What holds now is said to whoever comes later: the first word lands before the page listens.
  let front: boolean | undefined
  const frontListeners = new Set<(front: boolean) => void>()
  ipcRenderer.on(C.front, (_event, now: unknown) => {
    front = now === true
    for (const listener of frontListeners) listener(front)
  })
  const maximizedListeners = new Set<(maximized: boolean) => void>()
  ipcRenderer.on(C.maximized, (_event, value: unknown) => {
    maximized = value === true
    for (const listener of maximizedListeners) listener(maximized)
  })

  return {
    platform: process.platform,
    // Of the shell's own accord the window is plain: `glass` below is what somebody chooses.
    material: 'none',
    connect: () => ipcRenderer.send(C.hostConnect),
    openFolder: async () => {
      const folder: unknown = await ipcRenderer.invoke(C.openFolder)
      return typeof folder === 'string' ? folder : null
    },
    openFolders: async () => {
      const folders: unknown = await ipcRenderer.invoke(C.openFolders)
      return Array.isArray(folders) ? folders.filter((one) => typeof one === 'string') : []
    },
    dropped: async (files) => {
      const paths = Array.from(files).slice(0, MOST_DROPPED).map(pathOf)
      const things: unknown = await ipcRenderer.invoke(C.dropped, paths)
      return Array.isArray(things) ? (things as DroppedThing[]) : []
    },
    onFullScreen: (listener) => {
      ipcRenderer.on(C.fullScreen, (_event, full: unknown) => listener(full === true))
    },
    trash: async (path) => (await ipcRenderer.invoke(C.trash, path)) === true,
    reveal: (path) => ipcRenderer.send(C.reveal, path),
    pathForFile: pathOf,
    // The page hands over the file itself, never a path: only what the person dropped or picked.
    pictureOf: async (file) => {
      const path = pathOf(file)
      const picture: unknown = path && (await ipcRenderer.invoke(C.picture, path))
      return typeof picture === 'string' && picture.startsWith('data:image/') ? picture : null
    },
    popOut: () => ipcRenderer.send(C.popOut),
    setPinned: (pinned) => ipcRenderer.send(C.pin, pinned === true),
    notify: (note) => ipcRenderer.send(C.notify, note),
    onNotificationClick: (listener) => {
      ipcRenderer.on(C.notificationClick, (_event, tag: unknown) => {
        if (typeof tag === 'string') listener(tag)
      })
    },
    onNotificationSound: (listener) => {
      ipcRenderer.on(C.notificationSound, () => listener())
    },
    notifications: {
      seen: (tags) => ipcRenderer.send(C.notificationsSeen, tags),
      state: async (fresh) =>
        (await ipcRenderer.invoke(C.notificationState, fresh === true)) as NotificationState,
      test: async (note) =>
        (await ipcRenderer.invoke(C.notificationTest, note)) as {
          sent: boolean
          state: NotificationState
        },
      openSettings: () => ipcRenderer.send(C.notificationSettings),
      onFront: (listener) => {
        frontListeners.add(listener)
        if (front !== undefined) listener(front)
      },
    },
    terminalMenu: (selected) => ipcRenderer.send(C.terminalMenu, selected === true),
    theme: async (source) => (await ipcRenderer.invoke(C.theme, source)) === true,
    grounds: (colours) => ipcRenderer.send(C.grounds, colours),
    glass: {
      state: async () => (await ipcRenderer.invoke(C.glass)) as WindowGlass,
      set: async (on) => (await ipcRenderer.invoke(C.glass, on === true)) as WindowGlass,
      onChange: (listener) => {
        ipcRenderer.on(C.glassChanged, (_event, glass: unknown) => listener(glass as WindowGlass))
      },
    },
    frame: {
      minimize: () => ipcRenderer.send(C.minimize),
      toggleMaximize: () => ipcRenderer.send(C.toggleMaximize),
      close: () => ipcRenderer.send(C.close),
      onMaximized: (listener) => {
        maximizedListeners.add(listener)
        listener(maximized)
        return () => {
          maximizedListeners.delete(listener)
        }
      },
    },
    zoom: {
      get: () => webFrame.getZoomFactor(),
      set: (factor) => {
        if (!Number.isFinite(factor) || factor < 0.25 || factor > 5) return
        webFrame.setZoomFactor(factor)
        ipcRenderer.send(C.zoom, factor)
      },
    },
  }
}

export function exposeLuneriBridge(): void {
  contextBridge.exposeInMainWorld('yolren', createLuneriBridge())
}
