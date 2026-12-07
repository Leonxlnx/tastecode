import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { DesktopBridge, WindowMaterial } from '@yolren/contracts'

// The host's port lands here, in the isolated preload world. Hand it to the page.
ipcRenderer.on('host:port', (event) => {
  window.postMessage('yolren:host-port', '*', event.ports)
})

const MATERIAL_ARG = '--yolren-material='
const material = (process.argv
  .find((arg) => arg.startsWith(MATERIAL_ARG))
  ?.slice(MATERIAL_ARG.length) ?? 'none') as WindowMaterial

// Whether the window is maximised: main says so after each page load and on every change.
let maximized = false
const maximizedListeners = new Set<(maximized: boolean) => void>()
ipcRenderer.on('window:maximized', (_event, value: boolean) => {
  maximized = value
  for (const listener of maximizedListeners) listener(value)
})

const bridge: DesktopBridge = {
  platform: process.platform,
  material,
  connect: () => ipcRenderer.send('host:connect'),
  openFolder: () => ipcRenderer.invoke('dialog:open-folder') as Promise<string | null>,
  onFullScreen: (listener) => {
    ipcRenderer.on('window:full-screen', (_event, full: boolean) => listener(full))
  },
  trash: (path) => ipcRenderer.invoke('shell:trash', path) as Promise<boolean>,
  reveal: (path) => ipcRenderer.send('shell:reveal', path),
  pathForFile: (file) => webUtils.getPathForFile(file),
  popOut: () => ipcRenderer.send('window:pop-out'),
  setPinned: (pinned) => ipcRenderer.send('window:pin', pinned),
  notify: (note) => ipcRenderer.send('app:notify', note),
  onNotificationClick: (listener) => {
    ipcRenderer.on('app:notification-click', (_event, tag: string) => listener(tag))
  },
  frame: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
    close: () => ipcRenderer.send('window:close'),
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
    set: (factor) => webFrame.setZoomFactor(factor),
  },
}

contextBridge.exposeInMainWorld('yolren', bridge)
