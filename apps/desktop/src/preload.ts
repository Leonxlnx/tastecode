import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { PreviewCaptureRequest, PreviewCaptureResult } from '@harness/contracts'
import type { AppUpdateState } from './app-updater.js'
import type { UpdateWindowState } from './update-window.js'
import {
  isBrowserDownloadMessage,
  type BrowserDownloadAction,
  type BrowserDownloadMessage,
} from './browser-download-message.js'
import { agentActAnswer } from './agent-browser-answer.js'
import { isBrowserPageNoticeMessage, type BrowserPageNotice } from './browser-page-notice.js'
import { isBrowserPageStateMessage, type BrowserPageState } from './browser-page-state.js'
import {
  isBrowserShortcutMessage,
  isWindowKeyMessage,
  type BrowserShortcutAction,
  type WindowKeyMessage,
} from './browser-shortcuts.js'
import { clipboardImage } from './clipboard-image.js'
import { clipboardText } from './clipboard-text.js'
import { isLuneriArgument } from './interface-mode.js'
import { exposeLuneriBridge } from './luneri-bridge.js'
import { editionFromArguments, TEST_BUILD_ARGUMENT } from './owned-server-env.js'
import {
  droppedFilePath,
  isAppUpdateState,
  isFiniteNumber,
  isOwnServerToken,
  isServerStartFailure,
} from './preload-validation.js'
import type { ServerStartFailure } from './server-supervisor.js'
import type { WindowChrome } from './window-theme.js'
import type { WindowMaterialSupport } from './window-material.js'

type PickedAttachment = {
  path: string
  name: string
  mediaType?: 'image' | 'video'
  previewUrl?: string
  thumbnailUrl?: string
}

const startupStartedAt = Number(process.env['HARNESS_STARTUP_STARTED_AT'])
const startupBenchmarkEnabled = Number.isFinite(startupStartedAt) && startupStartedAt > 0
const edition = editionFromArguments(process.argv)
// Asked once, before the page connects. Not an argument: command lines are readable by other processes.
const ownServerToken: unknown = ipcRenderer.sendSync('harness:ownServerToken')
// After repeated crashes the page starts without the chat it had open (crash-guard.ts).
const crashedRepeatedly = ipcRenderer.sendSync('harness:crashedRepeatedly') === true
// Settles once that server listens (or a start attempt failed); the page's first socket waits for it.
const ownServerListening: Promise<void> | undefined = isOwnServerToken(ownServerToken)
  ? Promise.resolve(ipcRenderer.invoke('harness:ownServerListening')).then(
      () => undefined,
      () => undefined,
    )
  : undefined

/**
 * The entire native surface exposed to the renderer.
 *
 * Everything else goes over the server socket, because the renderer is the
 * least trusted process in the app and every function added here is permanent
 * attack surface. Native dialogs, window-integrated surfaces, trackpad
 * feedback, and materializing validated clipboard images are the operations
 * that cannot work through the browser surface.
 */
const api = {
  pickFolder: (): Promise<string | undefined> => ipcRenderer.invoke('harness:pickFolder'),
  droppedFolderPaths: (files: File[]): Promise<string[]> => {
    const paths = Array.from(files)
      .slice(0, 128)
      .map((file) => {
        try {
          return webUtils.getPathForFile(file)
        } catch {
          return ''
        }
      })
      .filter(Boolean)
    return ipcRenderer.invoke('harness:droppedFolderPaths', paths)
  },
  pickSkillFolder: (): Promise<string | undefined> => ipcRenderer.invoke('harness:pickSkillFolder'),
  pickFiles: (): Promise<PickedAttachment[]> => ipcRenderer.invoke('harness:pickFiles'),
  droppedFilePath: (file: File): string | undefined => {
    const filePath = droppedFilePath(file, (value) => webUtils.getPathForFile(value))
    // Lets main preview a dropped image in the sent message, as it does a picked one.
    if (filePath) ipcRenderer.send('harness:droppedFile', filePath)
    return filePath
  },
  previewViewedImage: (reference: string): Promise<PickedAttachment | undefined> =>
    ipcRenderer.invoke('harness:previewViewedImage', reference),
  revealPath: (path: string): Promise<void> => ipcRenderer.invoke('harness:revealPath', path),
  setAgentBrowserGuest: (webContentsId: number, driven: boolean): Promise<void> =>
    ipcRenderer.invoke('harness:agentBrowserGuest', webContentsId, driven),
  agentBrowserIsolated: (
    webContentsId: number,
    code: string,
    commandId?: string,
  ): Promise<unknown> =>
    ipcRenderer.invoke('harness:agentBrowserIsolated', webContentsId, code, commandId),
  agentBrowserAct: (
    webContentsId: number,
    act: (
      | { kind: 'page' }
      | { kind: 'settled' }
      | { kind: 'script'; code: string }
      | { kind: 'capture' }
      | { kind: 'load'; url: string }
    ) & { commandId?: string },
  ): Promise<unknown> =>
    ipcRenderer.invoke('harness:agentBrowserAct', webContentsId, act).then(agentActAnswer),
  cancelAgentBrowser: (commandId: string): Promise<void> =>
    ipcRenderer.invoke('harness:agentBrowserCancel', commandId),
  revealProjectFile: (path: string, projectPath: string): Promise<void> =>
    ipcRenderer.invoke('harness:revealProjectFile', path, projectPath),
  /** '' when it opened, 'shown' when it was shown in its folder instead, 'failed' otherwise. */
  openProjectFile: (path: string, projectPath: string): Promise<string> =>
    ipcRenderer.invoke('harness:openProjectFile', path, projectPath),
  /** The Browser's address of a page of the chat's folder (project-pages.ts), or null. */
  pageForProjectFile: (path: string, projectPath: string): Promise<string | null> =>
    ipcRenderer.invoke('harness:pageForProjectFile', path, projectPath),
  savePastedFile: (file: {
    name: string
    type: string
    bytes: ArrayBuffer
  }): Promise<PickedAttachment> => ipcRenderer.invoke('harness:savePastedFile', file),
  writeClipboardText: (text: string): Promise<void> =>
    ipcRenderer.invoke('harness:writeClipboardText', clipboardText(text)),
  writeClipboardImage: (png: ArrayBuffer): Promise<void> =>
    ipcRenderer.invoke('harness:writeClipboardImage', clipboardImage(png)),
  setZoom: (action: 'in' | 'out' | 'reset'): Promise<void> =>
    ipcRenderer.invoke('harness:setZoom', action),
  setTheme: (preference: 'system' | 'light' | 'dark'): Promise<void> =>
    ipcRenderer.invoke('harness:setTheme', preference),
  setWindowChrome: (chrome: WindowChrome): Promise<void> =>
    ipcRenderer.invoke('harness:setWindowChrome', chrome),
  getWindowMaterialSupport: (): Promise<WindowMaterialSupport> =>
    ipcRenderer.invoke('harness:getWindowMaterialSupport'),
  /** What the page just kept (localStorage) goes to the disk now, not in a while. */
  keepStorage: (): void => ipcRenderer.send('harness:keepStorage'),
  prepareHaptics: (): void => ipcRenderer.send('harness:hapticsPrepare'),
  performHaptic: (pattern: NativeHapticPattern): void =>
    ipcRenderer.send('harness:hapticFeedback', pattern),
  capturePreview: (request: PreviewCaptureRequest): Promise<PreviewCaptureResult> =>
    ipcRenderer.invoke('harness:capturePreview', request),
  cancelPreviewCapture: (requestId: string): Promise<void> =>
    ipcRenderer.invoke('harness:cancelPreviewCapture', requestId),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('harness:openExternal', url),
  getDiagnosticsEnabled: (): Promise<boolean> =>
    ipcRenderer.invoke('harness:getDiagnosticsEnabled'),
  setDiagnosticsEnabled: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('harness:setDiagnosticsEnabled', enabled),
  openDiagnostics: (): Promise<boolean> => ipcRenderer.invoke('harness:openDiagnostics'),
  openLicences: (): Promise<boolean> => ipcRenderer.invoke('harness:openLicences'),
  crashAgents: (): Promise<unknown> => ipcRenderer.invoke('harness:crashAgents'),
  launchCrashAgent: (agent: string, details: unknown): Promise<void> =>
    ipcRenderer.invoke('harness:launchCrashAgent', agent, details),
  reportRendererError: (message: string): void =>
    ipcRenderer.send('harness:reportRendererError', message.slice(0, 4_000)),
  getUpdateState: (): Promise<AppUpdateState> => ipcRenderer.invoke('harness:getUpdateState'),
  checkForUpdates: (): Promise<AppUpdateState> => ipcRenderer.invoke('harness:checkForUpdates'),
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke('harness:installUpdate'),
  setUpdateWindow: (state: UpdateWindowState | null): void =>
    ipcRenderer.send('harness:setUpdateWindow', state),
  /** Chats with a running turn; a quit that begins while any runs installs no update. */
  reportRunningAgents: (count: number): void => ipcRenderer.send('harness:runningAgents', count),
  /** Chats whose agent works, repeated while above zero; the computer stays awake meanwhile. */
  reportWorkingAgents: (count: number): void => ipcRenderer.send('harness:workingAgents', count),
  /** The key that stops computer use was pressed, wherever the focus was. */
  onStopComputerUse: (listener: () => void): (() => void) => {
    const handler = () => listener()
    ipcRenderer.on('harness:stopComputerUse', handler)
    return () => ipcRenderer.removeListener('harness:stopComputerUse', handler)
  },
  setMenuShortcuts: (shortcuts: unknown): void =>
    ipcRenderer.send('harness:setMenuShortcuts', shortcuts),
  /** What belongs in the Mac's menu bar now (mac-menu-bar.ts). */
  setMenuBar: (bar: unknown): void => ipcRenderer.send('harness:setMenuBar', bar),
  /** A row of it was picked, by its id; those picked before the page was there come first. */
  onMenuPick: (listener: (id: string) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, id: unknown) => {
      if (typeof id === 'string') listener(id)
    }
    ipcRenderer.on('harness:menuPick', handler)
    ipcRenderer.send('harness:menuReady')
    return () => ipcRenderer.removeListener('harness:menuPick', handler)
  },
  /** The first start's steps in a window of their own, in place of this one (setup-window.ts);
      false where there is none, and they come up in this one. */
  openSetup: (): Promise<boolean> => ipcRenderer.invoke('harness:openSetup'),
  /** No steps are due: a first launch, which waits to hear it, shows this window now. */
  noSetup: (): void => ipcRenderer.send('harness:noSetup'),
  /** From the steps' window: they are through. */
  finishSetup: (): void => ipcRenderer.send('harness:finishSetup'),
  /** The steps' window was closed before its end. */
  onSetupClosed: (listener: () => void): (() => void) => {
    const handler = () => listener()
    ipcRenderer.on('harness:setupClosed', handler)
    return () => ipcRenderer.removeListener('harness:setupClosed', handler)
  },
  /** Asks on the window's own sheet; true when the person said yes. */
  askOnSheet: (question: unknown): Promise<boolean> =>
    ipcRenderer.invoke('harness:askOnSheet', question),
  suspendMenuShortcuts: (suspended: boolean): void =>
    ipcRenderer.send('harness:suspendMenuShortcuts', suspended === true),
  onUpdateState: (listener: (state: AppUpdateState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: unknown) => {
      if (isAppUpdateState(state)) listener(state)
    }
    ipcRenderer.on('harness:updateState', handler)
    return () => ipcRenderer.removeListener('harness:updateState', handler)
  },
  /** Browser keys pressed inside an in-app Browser page, with the guest they came from. */
  onBrowserShortcut: (
    listener: (guestId: number, action: BrowserShortcutAction) => void,
  ): (() => void) => {
    const handler = (_event: IpcRendererEvent, message: unknown) => {
      if (isBrowserShortcutMessage(message)) listener(message.guestId, message.action)
    }
    ipcRenderer.on('harness:browserShortcut', handler)
    return () => ipcRenderer.removeListener('harness:browserShortcut', handler)
  },
  /** The window's own keys, which the shell then takes out of its Browser pages. */
  setWindowKeys: (chords: unknown): void => ipcRenderer.send('harness:setWindowKeys', chords),
  /** One of those keys, pressed inside a Browser page of this window. */
  onWindowKey: (listener: (key: WindowKeyMessage) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, message: unknown) => {
      if (isWindowKeyMessage(message)) listener(message)
    }
    ipcRenderer.on('harness:windowKey', handler)
    return () => ipcRenderer.removeListener('harness:windowKey', handler)
  },
  /** An in-app Browser page stopped answering, or answers again, with the guest it is. */
  onBrowserPageState: (
    listener: (guestId: number, state: BrowserPageState) => void,
  ): (() => void) => {
    const handler = (_event: IpcRendererEvent, message: unknown) => {
      if (isBrowserPageStateMessage(message)) listener(message.guestId, message.state)
    }
    ipcRenderer.on('harness:browserPageState', handler)
    return () => ipcRenderer.removeListener('harness:browserPageState', handler)
  },
  /** What the Browser's rules did with a page of this window (browser-page-notice.ts). */
  onBrowserPageNotice: (
    listener: (guestId: number, notice: BrowserPageNotice, url: string) => void,
  ): (() => void) => {
    const handler = (_event: IpcRendererEvent, message: unknown) => {
      if (isBrowserPageNoticeMessage(message))
        listener(message.guestId, message.notice, message.url)
    }
    ipcRenderer.on('harness:browserPageNotice', handler)
    return () => ipcRenderer.removeListener('harness:browserPageNotice', handler)
  },
  /** Loads an in-app Browser page of this window again in a new process (crashed or not answering). */
  restartBrowserPage: (guestId: number): Promise<boolean> =>
    ipcRenderer.invoke('harness:restartBrowserPage', guestId),
  /** Lets the user leave a page that has unsaved changes (see embedded-browser.ts). */
  leaveBrowserPage: (guestId: number): Promise<boolean> =>
    ipcRenderer.invoke('harness:leaveBrowserPage', guestId),
  /** Downloads from in-app Browser pages: each goes to the Downloads folder, and how it goes. */
  onBrowserDownload: (listener: (download: BrowserDownloadMessage) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, message: unknown) => {
      if (isBrowserDownloadMessage(message)) listener(message)
    }
    ipcRenderer.on('harness:browserDownload', handler)
    return () => ipcRenderer.removeListener('harness:browserDownload', handler)
  },
  browserDownloadAction: (id: string, action: BrowserDownloadAction): Promise<void> =>
    ipcRenderer.invoke('harness:browserDownloadAction', id, action),
  /** The in-app Browser's extensions; adding one opens a folder picker in the shell. */
  browserExtensions: (): Promise<unknown> => ipcRenderer.invoke('harness:browserExtensions'),
  addBrowserExtension: (): Promise<unknown> => ipcRenderer.invoke('harness:addBrowserExtension'),
  setBrowserExtensionEnabled: (folder: string, enabled: boolean): Promise<unknown> =>
    ipcRenderer.invoke('harness:setBrowserExtensionEnabled', folder, enabled),
  removeBrowserExtension: (folder: string): Promise<unknown> =>
    ipcRenderer.invoke('harness:removeBrowserExtension', folder),
  /** What sites in the in-app Browser were allowed or blocked; forgetting null forgets all. */
  browserSitePermissions: (): Promise<unknown> =>
    ipcRenderer.invoke('harness:browserSitePermissions'),
  forgetBrowserSite: (site: string | null): Promise<unknown> =>
    ipcRenderer.invoke('harness:forgetBrowserSite', site),
  /** Signs out of every site in the in-app Browser and clears their data. */
  clearBrowserData: (): Promise<void> => ipcRenderer.invoke('harness:clearBrowserData'),
  /** The chats that are not at rest; the shell decides what to notify. */
  reportChatAttention: (report: unknown): void => ipcRenderer.send('harness:chatAttention', report),
  /** A chat notification was clicked: open that chat. */
  onOpenChat: (listener: (chatId: string) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, chatId: unknown) => {
      if (typeof chatId === 'string' && chatId.length > 0 && chatId.length <= 256) listener(chatId)
    }
    ipcRenderer.on('harness:openChat', handler)
    return () => ipcRenderer.removeListener('harness:openChat', handler)
  },
  onZoomChange: (listener: (factor: number) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, factor: unknown) => {
      if (isFiniteNumber(factor)) listener(factor)
    }
    ipcRenderer.on('harness:zoomChanged', handler)
    return () => ipcRenderer.removeListener('harness:zoomChanged', handler)
  },
  ...(startupBenchmarkEnabled
    ? {
        reportStartupMilestone: (name: string): void =>
          ipcRenderer.send('harness:startupRendererMilestone', name),
      }
    : {}),
  /** Which providers a packaged build's server offers; absent in an unpackaged run. */
  ...(edition ? { edition } : {}),
  ...(process.argv.includes(TEST_BUILD_ARGUMENT) ? { testBuild: true } : {}),
  /** Proves the server this window reaches is its own app's; absent when the desktop owns none. */
  ...(isOwnServerToken(ownServerToken) ? { ownServerToken } : {}),
  ...(ownServerListening ? { ownServerListening: (): Promise<void> => ownServerListening } : {}),
  /** Why this app's server last failed to start (null while none did), and Retry for it. */
  ...(isOwnServerToken(ownServerToken)
    ? {
        ownServerFailure: (): Promise<ServerStartFailure | null> =>
          Promise.resolve(ipcRenderer.invoke('harness:ownServerFailure')).then(
            (failure: unknown) => (isServerStartFailure(failure) ? failure : null),
            () => null,
          ),
        onOwnServerFailure: (
          listener: (failure: ServerStartFailure | null) => void,
        ): (() => void) => {
          const handler = (_event: IpcRendererEvent, failure: unknown) =>
            listener(isServerStartFailure(failure) ? failure : null)
          ipcRenderer.on('harness:ownServerFailure', handler)
          return () => ipcRenderer.removeListener('harness:ownServerFailure', handler)
        },
        retryOwnServer: (): Promise<boolean> =>
          Promise.resolve(ipcRenderer.invoke('harness:retryOwnServer')).then(
            (started: unknown) => started === true,
            () => false,
          ),
      }
    : {}),
  /** The app kept crashing: this page does not open its last chat by itself. */
  ...(crashedRepeatedly ? { crashedRepeatedly } : {}),
  /** The server kept crashing with this page up: it leaves the chat it has in front. */
  onCrashedRepeatedly: (listener: () => void): (() => void) => {
    const handler = () => {
      if (ipcRenderer.sendSync('harness:crashedRepeatedly') === true) listener()
    }
    ipcRenderer.on('harness:serverCrashedAgain', handler)
    return () => ipcRenderer.removeListener('harness:serverCrashedAgain', handler)
  },
  isDesktop: true,
}

contextBridge.exposeInMainWorld('harness', api)

// The designer's interface also gets its own bridge, `window.yolren`. Main passes the
// argument only to that interface's windows; the classic renderer never sees it.
if (isLuneriArgument(process.argv)) exposeLuneriBridge()

if (startupBenchmarkEnabled) {
  ipcRenderer.send('harness:startupPreloadReady', Date.now() - startupStartedAt)
}

export type HarnessBridge = typeof api

type NativeHapticPattern = 'alignment' | 'generic'
