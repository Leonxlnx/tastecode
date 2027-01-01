import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  MessageChannelMain,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
  utilityProcess,
  webContents,
  type Event as ElectronEvent,
  type WebContents,
} from 'electron'
import type { PreviewCaptureRequest } from '@harness/contracts'
import { PRODUCT_NAME, PRODUCT_OS_NAME } from '@harness/contracts/product'
import {
  COMPUTER_USE_STOP_LABEL,
  ComputerUseOverlay,
  OVERLAY_BACKGROUND,
} from './computer-use-overlay.js'
import { ToastHold } from './toast-hold.js'
import {
  NotificationStates,
  readMac,
  readWindows,
  settingsPage,
  type MacNotifications,
} from './notification-state.js'
import { clearWindowsList, OldNotes } from './old-notes.js'
import { noteId, SystemNotes, tagOfId, tagOfLaunch, takesUrgent } from './system-notes.js'
import { WindowFront } from './window-front.js'
import { applyDesktopPath, desktopPath } from '@harness/proc/desktop-path'
import { dataFolder } from '@harness/proc/data-folder'
import { killTree, reapOrphanedProcesses } from '@harness/proc/kill'
import { surviveClosedOutput } from '@harness/proc/output'
import { answerFirst } from '@harness/proc/priority'
import {
  ATTACHMENT_PREVIEW_SCHEME,
  attachmentByteRange,
  attachmentPreviewFromUrl,
  pickedAttachment,
} from './attachment-preview.js'
import { appUserModelId, keepDevIcon, ownsShortcut, toastActivatorId } from './app-identity.js'
import { keepFilesOnThisComputer } from './app-requests.js'
import { asksForBackground, backgroundResponse, pictureBySystem } from './background-picture.js'
import { configureWindowClose } from './background-lifecycle.js'
import {
  createAppUpdateController,
  installsUpdateOnQuit,
  parseRunningAgents,
  type AppUpdateController,
  type AppUpdateState,
} from './app-updater.js'
import { updateLogText } from './update-log.js'
import type { UpdateProgressWindowController, UpdateWindowState } from './update-window.js'
import { UtilityPipes } from './utility-pipes.js'
import { createApplicationMenuTemplate } from './app-menu.js'
import { noticesFile, openNotices } from './licence-notices.js'
import { badgeBitmap, badgeDescription } from './attention-badge.js'
import { worksToTell } from './chat-attention.js'
import {
  ChatNotifier,
  flashUntilFocus,
  requestWindowAttention,
  type ShownNotification,
} from './chat-notifier.js'
import { clipboardImage } from './clipboard-image.js'
import { clipboardText } from './clipboard-text.js'
import { droppedThings } from './dropped-folder-paths.js'
import { handleAgentBrowserIpc } from './agent-browser-access.js'
import { createBrowserPopupWindows } from './browser-popup-windows.js'
import { createBrowserProfile } from './browser-profile.js'
import { forwardBrowserPageState } from './browser-page-state.js'
import {
  forwardBrowserShortcuts,
  parseWindowChords,
  type WindowChord,
} from './browser-shortcuts.js'
import { configureEmbeddedBrowser } from './embedded-browser.js'
import { configureContextMenu, showTerminalMenu } from './context-menu.js'
import { commandLineAnswer } from './command-line.js'
import { createKeepAwake } from './keep-awake.js'
import { isMacHapticPattern, MacOSHaptics } from './macos-haptics.js'
import { endApp } from './app-end.js'
import {
  crashLines,
  CrashLog,
  forcedStopReport,
  serverExitReport,
  survivedReport,
  type ServerMemory,
  type Sleep,
} from './crash-log.js'
import { CrashGuard } from './crash-guard.js'
import { InstallAttempt } from './install-attempt.js'
import { localDiagnosticsDirectory, LocalDiagnostics } from './local-diagnostics.js'
import {
  allowsMicrophoneRequest,
  allowsOwnRendererRequest,
  isOwnRendererPermission,
} from './media-permissions.js'
import {
  NATIVE_MENU_ACTIONS,
  parseNativeMenuShortcuts,
  type NativeMenuAction,
  type NativeMenuShortcuts,
} from './menu-contract.js'
import { CLOSE_TAB, macMenuTemplate } from './mac-menu.js'
import { parseMenuBar, parseSheetQuestion, type MenuBar } from './mac-menu-bar.js'
import { NativeMenuDispatch } from './native-menu-dispatch.js'
import {
  devServerUrl,
  isOwnRendererReload,
  isRendererFileUrl,
  rendererFileUrl,
} from './own-renderer.js'
import { canHideWindows, OwnWindowsHidden } from './own-windows-hidden.js'
import { configurePreviewNavigation } from './preview-navigation.js'
import { savePastedFile } from './pasted-file.js'
import {
  editionArgument,
  ownedServerEnvironment,
  packagedEdition,
  packagedTestBuild,
  TEST_BUILD_ARGUMENT,
  type PackagedManifest,
  withDefaultSkills,
  withEdition,
  withFeedbackDetails,
  type BuildEdition,
} from './owned-server-env.js'
import { revealablePath } from './reveal-path.js'
import { projectFilePath } from './project-file-path.js'
import { openProjectFile } from './open-project-file.js'
import { PAGE_SCHEME, projectPages } from './project-pages.js'
import { externalLinkUrl } from './external-link.js'
import { PreviewCaptureOwner } from './preview-capture.js'
import { askToReload, configureRendererLifecycle, reviveCrashedPage } from './renderer-lifecycle.js'
import {
  COMPUTER_USE_STOP_MESSAGE,
  ServerSupervisor,
  type ServerExit,
  type ServerStartFailure,
  type SupervisedServerProcess,
} from './server-supervisor.js'
import { RunMark } from './run-mark.js'
import { packagedServerEntry } from './server-entry.js'
import { startupSettleDelay, summarizeAppMetrics } from './startup-metrics.js'
import { StartupIdleGate } from './startup-idle.js'
import { restoreMainWindowPresence } from './window-presence.js'
import { startVisibilityWatchdog } from './window-visibility-watchdog.js'
import {
  loadMainWindowState,
  persistMainWindowState,
  saveMainWindowState,
  type MainWindowStatePersistence,
} from './window-state.js'
import {
  loadWindowChrome,
  parseWindowChrome,
  saveWindowChrome,
  windowChromeOptions,
  windowThemeOptions,
  windowThemeSource,
} from './window-theme.js'
import { createWindowGlass } from './window-glass.js'
import { windowBackgroundColor, windowMaterialSupport } from './window-material.js'
import { isZoomAction, nextZoomFactor, type ZoomAction } from './zoom-shortcuts.js'
import { nativeAttachment, PickedImagePaths, viewedImagePath } from './viewed-image-path.js'
import { LUNERI_ARGUMENT } from './interface-mode.js'
import { LUNERI_CHANNELS } from './luneri-channels.js'
import { LuneriHost } from './luneri-host-supervisor.js'
import {
  isAllowedLuneriSender,
  pagePlaysSound,
  parseLuneriTheme,
  registerLuneriIpc,
  reportLuneriFrame,
  type LuneriNote,
  type SentNote,
  type LuneriTheme,
} from './luneri-ipc.js'
import { luneriRouteFor, LUNERI_ZOOM_KEYS, unroutedLuneriActions } from './luneri-menu.js'
import {
  luneriBackground,
  parseLuneriGrounds,
  setLuneriGrounds,
  type LuneriGrounds,
  LUNERI_MIN_SIZE,
  luneriInitialState,
  luneriTitleBarOptions,
  SIDE_CHAT_MIN_SIZE,
  sideChatBounds,
  trafficLightsY,
} from './luneri-window.js'
import { createSetupWindow, setupBounds, setupWindowOptions, type Glass } from './setup-window.js'

// Whatever started the app may be gone long before it.
surviveClosedOutput()

// Asked for the version or for help, the app only answers: no window, no data folder, no lock.
// (A Windows console may show nothing, because the app is not a console program.)
const answer = commandLineAnswer(process.argv.slice(1), app.getVersion())
if (answer !== undefined) {
  process.stdout.write(`${answer}\n`)
  process.exit(0)
}

applyDesktopPath()

/**
 * Test runs only: the window opens off screen and is never focused, so an automated check
 * can run the real app on a machine someone is using.
 */
const offscreen = process.env['HARNESS_DESKTOP_OFFSCREEN'] === '1'
/** How long the main window waits for its first paint before it is shown anyway. */
const MAIN_WINDOW_READY_FALLBACK_MS = 10_000
if (process.platform !== 'darwin') {
  // The designer's look assumes greyscale text: ClearType's coloured fringes appear only
  // on layers that sit still, so every motion ended with its text snapping to colour.
  app.commandLine.appendSwitch('disable-lcd-text')
}

/**
 * Electron shell. Deliberately thin: it opens a window and nothing else.
 *
 * All privileged work — spawning agents, filesystem, credentials — lives in the
 * core server. The renderer talks to that over WebSocket, which keeps the
 * browser and desktop surfaces on the same protocol. See docs/ARCHITECTURE.md.
 */

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const productIconPath = path.join(here, '../assets/tastecode-app-icon.png')
// Windows picks the title bar's and the taskbar's size from the .ico, whose small sizes are
// drawn with a larger glyph; scaled down from the PNG the mark is a blur at 16 pixels.
const windowIconPath =
  process.platform === 'win32'
    ? path.join(here, '../assets/tastecode-app-icon.ico')
    : productIconPath
const nativeAppName = PRODUCT_OS_NAME
// Performance runs must never read or rewrite the user's real window and
// Chromium state. Keep the override opt-in so normal installs stay on the
// long-standing TasteCode path.
const productDataPath = process.env['HARNESS_DESKTOP_DATA_DIR']
  ? path.resolve(process.env['HARNESS_DESKTOP_DATA_DIR'])
  : path.join(app.getPath('appData'), 'TasteCode')
const mainWindowStatePath = path.join(productDataPath, 'window-state.json')
// The in-app Browser's profile lives with the rest of this data folder. Test runs may point its
// downloads elsewhere, so they never write into the user's own Downloads folder.
const browserProfile = createBrowserProfile({
  dataDirectory: productDataPath,
  downloadsDirectory: () =>
    process.env['HARNESS_DESKTOP_DOWNLOADS_DIR']
      ? path.resolve(process.env['HARNESS_DESKTOP_DOWNLOADS_DIR'])
      : app.getPath('downloads'),
  appName: PRODUCT_NAME,
})
// A page's pop-up (a sign-in window) opens as a small child window, guarded like a tab.
const browserPopups = createBrowserPopupWindows({ inactive: offscreen })
browserProfile.services.popups = browserPopups
const windowChromePath = path.join(productDataPath, 'window-chrome.json')
/** The interface's last light or dark choice, so a window opens in its colour, not light first. */
const luneriThemePath = path.join(productDataPath, 'interface-theme.json')
/** The grounds the person's own themes give the windows (apps/ui features/themes). */
const luneriGroundsPath = path.join(productDataPath, 'interface-ground.json')
let luneriTheme: LuneriTheme | undefined

/**
 * What `prefers-color-scheme` follows in the interface (the designer's `app:theme`): its
 * System, Light or Dark choice, kept here too so the next window opens in that colour before
 * its page says so. Answers whether the windows are dark now. Undefined only asks.
 */
function applyLuneriTheme(theme: LuneriTheme | undefined): boolean {
  if (luneriTheme === undefined) {
    let saved: LuneriTheme | undefined
    try {
      saved = parseLuneriTheme(JSON.parse(readFileSync(luneriThemePath, 'utf8')))
    } catch {
      saved = undefined
    }
    luneriTheme = saved ?? 'system'
    nativeTheme.themeSource = luneriTheme
    try {
      setLuneriGrounds(
        parseLuneriGrounds(JSON.parse(readFileSync(luneriGroundsPath, 'utf8'))) ?? {},
      )
    } catch {
      // No theme of the person's own: the app's grounds.
    }
  }
  if (theme && theme !== luneriTheme) {
    luneriTheme = theme
    nativeTheme.themeSource = theme
    writeFile(luneriThemePath, JSON.stringify(theme), { mode: 0o600 }).catch((error: unknown) =>
      console.warn('[desktop] failed to save the interface theme', error),
    )
  }
  return nativeTheme.shouldUseDarkColors
}
/** Takes the grounds a page reports, repaints its windows with them and keeps them. */
function applyLuneriGrounds(grounds: LuneriGrounds): void {
  if (!setLuneriGrounds(grounds)) return
  paintLuneriGrounds()
  writeFile(luneriGroundsPath, JSON.stringify(grounds), { mode: 0o600 }).catch((error: unknown) =>
    console.warn('[desktop] failed to save the interface ground', error),
  )
}
function paintLuneriGrounds(): void {
  const ground = luneriBackground(nativeTheme.shouldUseDarkColors)
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowGlass.colour())
  if (sideChatWindow && !sideChatWindow.isDestroyed()) sideChatWindow.setBackgroundColor(ground)
}
/** Whether the person chose a window of glass (Settings › Appearance), for the next start. */
const luneriGlassPath = path.join(productDataPath, 'interface-glass.json')
const windowGlass = createWindowGlass({
  platform: process.platform,
  systemVersion: process.getSystemVersion(),
  plainOnly: () =>
    nativeTheme.prefersReducedTransparency || nativeTheme.shouldUseHighContrastColors,
  ground: () => luneriBackground(applyLuneriTheme(undefined)),
  window: () => mainWindow,
  load: () => {
    try {
      return JSON.parse(readFileSync(luneriGlassPath, 'utf8')) as unknown
    } catch {
      return false
    }
  },
  save: (on) => {
    writeFile(luneriGlassPath, JSON.stringify(on), { mode: 0o600 }).catch((error: unknown) =>
      console.warn('[desktop] failed to save the window of glass', error),
    )
  },
  tell: (glass) => mainWindow?.webContents.send(LUNERI_CHANNELS.glassChanged, glass),
})
/** What window-chrome.json holds, so an unchanged report does not rewrite it. */
let savedWindowChrome: string | undefined
/** The colour each window was last given, so an unchanged report repaints nothing. */
const windowBackgrounds = new WeakMap<BrowserWindow, string>()
const startupStartedAt = Number(process.env['HARNESS_STARTUP_STARTED_AT'])
const startupSettledMetricsDelayMs = startupSettleDelay(process.env['HARNESS_STARTUP_SETTLE_MS'])
const startupRendererPath =
  Number.isFinite(startupStartedAt) &&
  startupStartedAt > 0 &&
  process.env['HARNESS_STARTUP_RENDERER']
    ? path.resolve(process.env['HARNESS_STARTUP_RENDERER'])
    : undefined

function logStartupMilestone(name: string): void {
  if (!Number.isFinite(startupStartedAt) || startupStartedAt <= 0) return
  console.log(`[startup] ${name} ${Date.now() - startupStartedAt}ms`)
}

logStartupMilestone('main-module')

// Keep the existing storage location while the OS-facing product name gains a space.
app.setPath('userData', productDataPath)
app.setPath('sessionData', productDataPath)

function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin
  } catch {
    return false
  }
}
// Only `pnpm dev` (unpackaged) may point the window at another renderer; see devServerUrl.
const devServer = devServerUrl(process.env, app.isPackaged)
const testBuild = app.isPackaged && packagedTestBuild(readPackagedManifest())
let startupWindowReady = false
let startupServerReady = Boolean(devServer)
let startupRendererReady = false
let startupHydratedReady = false
let startupCatalogReady = false
let startupExitScheduled = false
const startupIdleGate = new StartupIdleGate(startupSettledMetricsDelayMs ?? 0, () => {
  const metrics = app.getAppMetrics()
  void import('./performance-memory.js')
    .then(async ({ collectSettledBenchmarkMemory }) => {
      const memory = await collectSettledBenchmarkMemory(() => app.getAppMetrics())
      if (startupIdleGate.interrupted) memory.stable = false
      console.log(
        '[startup] settled ' + JSON.stringify({ ...summarizeAppMetrics(metrics), memory }),
      )
      app.quit()
    })
    .catch((error: unknown) => {
      console.error('[startup] memory measurement failed', error)
      app.exit(1)
    })
})

function finishStartupBenchmarkIfReady(): void {
  if (
    process.env['HARNESS_STARTUP_EXIT_AFTER_READY'] !== '1' ||
    !startupWindowReady ||
    !startupServerReady ||
    !startupRendererReady ||
    !startupHydratedReady ||
    !startupCatalogReady ||
    startupExitScheduled
  ) {
    return
  }
  startupExitScheduled = true
  if (startupSettledMetricsDelayMs === undefined) {
    setImmediate(() => app.quit())
    return
  }

  // The first read establishes the CPU and wakeup interval. Electron reports
  // both values since the previous read; memory is sampled at the end.
  app.getAppMetrics()
  startupIdleGate.ready()
}

const attachmentPreviewSecret = randomBytes(32)
const pickedImagePaths = new PickedImagePaths()
const nativeMenuDispatch = new NativeMenuDispatch<Electron.WebContents, string>('harness:menuPick')
const attachmentThumbnailCache = new Map<string, Promise<Buffer | undefined>>()
const MAX_ATTACHMENT_THUMBNAILS = 64
/** Hidden capture windows are real BrowserWindows; lifecycle checks that count
 *  "the app's windows" must not count them. */
const captureWindows = new Set<BrowserWindow>()
const previewCaptures = new PreviewCaptureOwner({
  createWindow: createPreviewWindow,
  releaseWindow: (window) => {
    captureWindows.delete(window)
  },
  directory: (requestId) =>
    path.join(app.getPath('temp'), 'TasteCode', 'preview-captures', requestId),
  parseAudit: async (value) => {
    const { PreviewDomAuditSchema } = await import('@harness/contracts')
    return PreviewDomAuditSchema.parse(value)
  },
})
// Windows' native occlusion tracker can wrongly decide the window is fully
// covered and stick there: the page keeps running with visibilityState
// 'hidden' while the window shows nothing but its background colour — the
// intermittent all-black window. Verified over CDP: DOM complete, renderer
// healthy, compositor off. The watchdog below covers whatever this misses.
if (process.platform === 'win32') {
  app.setAppUserModelId(appUserModelId(app.isPackaged))
  app.setToastActivatorCLSID(toastActivatorId(app.isPackaged))
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
}
app.setName(nativeAppName)
// Diagnostics for the field: software rendering and a DevTools port, both
// opt-in via environment so a broken machine can be inspected.
if (process.env['HARNESS_DISABLE_GPU'] === '1') app.disableHardwareAcceleration()
if (process.env['HARNESS_DEBUG_PORT']) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env['HARNESS_DEBUG_PORT'])
}

const ownsSingleInstance = app.requestSingleInstanceLock()
let mainWindow: BrowserWindow | undefined
/** The first start's own window, on a Mac (setup-window.ts). */
let setupWindow: BrowserWindow | undefined
let tray: Tray | undefined
let appIsQuitting = false
let serverSupervisor: ServerSupervisor | undefined
/** Proves to this app's window that the server it reaches is the one this app started. */
let ownServerToken: string | undefined = app.isPackaged
  ? undefined
  : process.env['HARNESS_FLEET_WINDOW_TOKEN']
delete process.env['HARNESS_FLEET_WINDOW_TOKEN']
/** The running server's process, to measure its memory. */
let serverPid: number | undefined
/** The line the server writes once its port is bound. */
const SERVER_READY_LINE = '[server] listening on '
let serverFailureNoticeOpen = false
/** Why the server last failed to start, until it listens or Retry starts it again. */
let serverStartFailure: ServerStartFailure | null = null

function setServerStartFailure(failure: ServerStartFailure | null): void {
  if (failure === null && serverStartFailure === null) return
  serverStartFailure = failure
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && isOwnRenderer(window.webContents))
      window.webContents.send('harness:ownServerFailure', failure)
  }
}

function showServerFailureNotice(): void {
  const window = mainWindow
  if (!serverSupervisor?.gaveUp || serverFailureNoticeOpen || !window || window.isDestroyed())
    return
  // A taken port is no crash: the window says so, with Retry.
  if (serverStartFailure?.kind === 'port-taken') return
  serverFailureNoticeOpen = true
  void dialog
    .showMessageBox(window, {
      type: 'error',
      title: nativeAppName,
      message: 'The core server keeps crashing.',
      detail: 'Restart the server to try again. If this keeps happening, reinstall the app.',
      buttons: ['Restart server', 'Open log', 'Not now'],
      defaultId: 0,
      cancelId: 2,
    })
    .then(({ response }) => {
      if (response === 0 && !appIsQuitting) serverSupervisor?.restart()
      // The window goes on saying why, with Retry.
      if (response === 1) return openCrashLog()
    })
    .catch(() => {})
    .finally(() => {
      serverFailureNoticeOpen = false
    })
}
/** Why the server, the window or the app itself stopped: always on, on this computer only. */
const crashLog = new CrashLog(localDiagnosticsDirectory(productDataPath))
/** After repeated crashes the page starts without the chat it had open. */
const crashGuard = new CrashGuard(path.join(productDataPath, 'recent-crashes.json'))
/** Left behind by a run of the app that the person did not quit: the chats it cut off go on. */
const runMark = new RunMark(path.join(productDataPath, 'app-running.json'), app.getVersion())
let serverMemory: ServerMemory | undefined
/** Enough to see memory fill up before a crash, and rare enough to cost nothing. */
const SERVER_MEMORY_SAMPLE_MS = 30_000

function sampleServerMemory(): void {
  if (serverPid === undefined) return
  const used = app.getAppMetrics().find((metric) => metric.pid === serverPid)?.memory
  if (!used) return
  const mb = (bytes: number) => Math.round(bytes / 1024 / 1024)
  serverMemory = {
    at: Date.now(),
    usedMb: mb(used.workingSetSize * 1024),
    freeMb: mb(os.freemem()),
    totalMb: mb(os.totalmem()),
  }
}

/** When the computer slept: an end close to it is explained by it. */
const sleep: Sleep = {}

function recordServerExit(exit: ServerExit): void {
  crashLog.record(
    'server',
    serverExitReport(exit, { build: buildName(), memory: serverMemory, sleep }),
  )
  serverMemory = undefined
}

/** Which build ran, as one line of the crash log. */
function buildName(): string {
  return `${PRODUCT_NAME} ${app.getVersion()}, Electron ${process.versions.electron}, ${process.platform} ${process.arch} ${os.release()}`
}

/**
 * The server went down twice: the page is told, and leaves the chat it has in front, if any, so
 * the server is not asked for that chat again the moment it is back. Nothing is loaded again:
 * that would drop what the person typed or attached. A page that is not there to hear it asks as
 * it loads (harness:crashedRepeatedly).
 */
function leaveOpenChat(): void {
  const window = mainWindow
  if (!crashGuard.repeated() || appIsQuitting || !window || window.isDestroyed()) return
  window.webContents.send('harness:serverCrashedAgain')
}

/** Shows the crash log in the app that opens text files, or else in its folder. */
async function openCrashLog(): Promise<void> {
  const file = crashLog.ready()
  if ((await shell.openPath(file)) !== '') shell.showItemInFolder(file)
}

/** The host (terminals, files, Git) keeps ending: started again, or its pages told that it stays off. */
function showHostFailureNotice(): void {
  void diagnostics?.record('host', 'The host process keeps exiting')
  const window = mainWindow
  if (!window || window.isDestroyed()) return luneriHost?.leaveStopped()
  void dialog
    .showMessageBox(window, {
      type: 'error',
      title: nativeAppName,
      message: 'Terminals, files and Git stopped working.',
      detail: 'Restart them to try again. If this keeps happening, reinstall the app.',
      buttons: ['Restart', 'Not now'],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({ response }) => response === 0)
    .catch(() => false)
    .then((again) => {
      if (appIsQuitting) return
      if (again) luneriHost?.restart()
      else luneriHost?.leaveStopped()
    })
}
let diagnostics: LocalDiagnostics | undefined
let appUpdater: AppUpdateController | undefined
let updateProgressWindow: UpdateProgressWindowController | undefined
let loadingUpdateWindow: Promise<typeof import('./update-window.js')> | undefined
/** Pending state while the update window module loads lazily. */
let pendingUpdateWindowState: UpdateWindowState | null | undefined
let userTriggeredUpdate = false
/** Update was pressed: the app ends, the installer runs and opens the new version. */
let installingUpdate = false
/** Remembers across the restart which update was being installed (install-attempt.ts). */
let installAttempt: InstallAttempt | undefined
/** The app was started again while it was still quitting. */
let startAgainAfterQuit = false
/** The last step of the quit ran; what is left is only to exit. */
let quitFinished = false
let relaunching = false
let updateWindowDismissed = false

function loadUpdateWindowModule(): Promise<typeof import('./update-window.js')> {
  loadingUpdateWindow ??= import('./update-window.js')
  return loadingUpdateWindow
}

/** Resolves once the window is there, or could not be made. */
function showUpdateWindow(state: UpdateWindowState): Promise<void> {
  pendingUpdateWindowState = state
  if (updateProgressWindow) {
    updateProgressWindow.show(state)
    return Promise.resolve()
  }
  return loadUpdateWindowModule()
    .then((mod) => {
      // Update says that it restarts the app until the app is gone.
      if (pendingUpdateWindowState === null || (appIsQuitting && !installingUpdate)) return
      updateProgressWindow ??= mod.createUpdateProgressWindow({
        iconPath: productIconPath,
        anchorWindow: () => mainWindow,
        onUserClose: () => {
          if (!installingUpdate) updateWindowDismissed = true
        },
      })
      if (pendingUpdateWindowState) updateProgressWindow.show(pendingUpdateWindowState)
    })
    .catch((error) => {
      console.warn('[desktop] failed to open update window:', error)
    })
}

function hideUpdateWindow(): void {
  pendingUpdateWindowState = null
  updateProgressWindow?.hide()
}
/** Chats with a running turn, as the main window's page last reported them. */
let runningAgents = 0
/** Holds off system sleep while the page reports chats whose agent works. */
const keepAwake = createKeepAwake(powerSaveBlocker)
let computerUsePill: BrowserWindow | undefined
/** Over every app while an agent uses the computer, with the key that stops it. */
const computerUseOverlay = new ComputerUseOverlay({
  words: `${PRODUCT_NAME} is using your computer · ${COMPUTER_USE_STOP_LABEL} stops it`,
  log: (line) => console.warn(`[computer-use] ${line}`),
  workArea: () => screen.getPrimaryDisplay().workArea,
  createWindow: (bounds, page) => {
    const window = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      backgroundColor: OVERLAY_BACKGROUND,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      alwaysOnTop: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
        spellcheck: false,
        devTools: false,
      },
    })
    window.setAlwaysOnTop(true, 'screen-saver')
    // The agent's clicks go to the app under it, and its screenshots do not show it.
    window.setIgnoreMouseEvents(true)
    window.setContentProtection(true)
    computerUsePill = window
    if (process.platform === 'darwin')
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    void window.loadURL(page)
    return window
  },
  registerKey: (accelerator, onPress) => {
    try {
      return globalShortcut.register(accelerator, onPress)
    } catch {
      return false
    }
  },
  unregisterKey: (accelerator) => globalShortcut.unregister(accelerator),
  onStop: () => {
    // Straight to the server this process owns, so the key works when the page does not;
    // and to the page, which is the only way under `pnpm dev`.
    serverSupervisor?.stopComputerUse()
    const window = mainWindow
    if (window && !window.isDestroyed()) window.webContents.send('harness:stopComputerUse')
  },
})
// Its own listener, so the quit handlers stay as they were.
app.once('will-quit', () => computerUseOverlay.dispose())
/** The app's notifications wait while an agent uses the computer (they name chats). */
const toastHold = new ToastHold()
/** This app's windows are left out of the agent's screenshots, before it takes the first one. */
const ownWindowsHidden = new OwnWindowsHidden(() =>
  BrowserWindow.getAllWindows().filter((window) => window !== computerUsePill),
)
if (canHideWindows(process.platform, process.getSystemVersion()))
  // A window created meanwhile: once its creator is done with it (the pill is known by then).
  app.on('browser-window-created', () => setImmediate(() => ownWindowsHidden.update()))
/** The pill, the held notifications and the hidden windows follow the server's word on
    computer use. */
function showComputerUse(using: boolean): boolean {
  const up = computerUseOverlay.update(using)
  toastHold.setHeld(up)
  if (canHideWindows(process.platform, process.getSystemVersion())) ownWindowsHidden.set(up)
  return up
}
let waitingForUpdateCleanup = false
let waitingForServerShutdown = false
/** The server's and host's output pipes, closed before the app ends. */
const utilityPipes = new UtilityPipes()
/**
 * How long the quit waits for those pipes to close once the server and host have stopped.
 * They close in milliseconds; a pipe whose 'close' never comes must not keep the app (and
 * its single-instance lock) alive in the background, so the quit goes on after this.
 */
const UTILITY_PIPES_CLOSE_LIMIT_MS = 1_500
let mainWindowStatePersistence: MainWindowStatePersistence | undefined
let waitingForHostShutdown = false
/** The interface's side chat, popped out of its right panel. One at a time. */
let sideChatWindow: BrowserWindow | undefined
/** The designer's host process (terminals, files, git, GitHub, MCP, simulator). */
let luneriHost: LuneriHost | undefined

/** Whether the person has the main window in front of them; its page hears of each change. */
const windowFront = new WindowFront(
  () => mainWindow,
  (front) => {
    if (mainWindow && !mainWindow.isDestroyed())
      mainWindow.webContents.send(LUNERI_CHANNELS.front, front)
  },
)

/** OS notifications and the badge for chats that need the user while the window is away. */
const chatNotifier = new ChatNotifier({
  isAway: () => !windowFront.now,
  requestAttention: () => requestWindowAttention(process.platform, mainWindow, app.dock),
  show: showChatNotification,
  setBadge: setAttentionBadge,
  openChat: openFromNotification,
})
/** A clicked chat waiting for the page to load. */
let chatToOpen: string | undefined

/** A notification was pressed: the window comes up, on its chat where it is about one. */
function openFromNotification(tag: string): void {
  const window = mainWindow
  const ready = window && !window.isDestroyed() && !window.webContents.isLoading()
  // As the app starts its window comes up by itself, once there is something to see in it.
  if (ready || startupWindowReady) {
    showMainWindow()
    if (process.platform === 'darwin') app.focus({ steal: true })
  }
  if (tag === '') return
  // A window that is created or still loading (macOS keeps running without one)
  // gets the chat with its page's first report, once the page listens.
  if (ready) window.webContents.send('harness:openChat', tag)
  else chatToOpen = tag
}

/** Run from the repository on Windows, the taskbar shows this app's icon (app-identity.ts). */
function showOwnIcon(): void {
  if (process.platform !== 'win32' || app.isPackaged) return
  keepDevIcon(app.getPath('appData'), windowIconPath, shell)
}

// No sound or urgency of our own: the OS decides how a notification sounds
// and holds it back while do-not-disturb or Focus Assist is on.
function showChatNotification(
  title: string,
  body: string,
  onClick: () => void,
): ShownNotification | undefined {
  if (!Notification.isSupported()) return undefined
  return toastHold.show(() => {
    const notification = new Notification({ title, body })
    notification.on('show', showOwnIcon)
    notification.on('click', onClick)
    notification.on('failed', (_event, error) => {
      console.warn('[desktop] notification failed:', error)
    })
    notification.show()
    return notification
  })
}

let overlayIcon: Electron.NativeImage | undefined

/**
 * Windows has no badge count, so its taskbar button gets an overlay dot
 * instead; the count is in the overlay's description (tooltip, screen readers).
 */
function setAttentionBadge(count: number): void {
  if (process.platform !== 'win32') {
    app.setBadgeCount(count)
    return
  }
  const window = mainWindow
  if (!window || window.isDestroyed()) return
  if (count < 1) {
    window.setOverlayIcon(null, '')
    return
  }
  if (!overlayIcon) {
    const icon = nativeImage.createEmpty()
    // The taskbar draws the overlay at 16 px times the display scale.
    for (const scaleFactor of [1, 1.25, 1.5, 2]) {
      const size = Math.round(16 * scaleFactor)
      const buffer = badgeBitmap(count, size)
      if (buffer) icon.addRepresentation({ scaleFactor, width: size, height: size, buffer })
    }
    overlayIcon = icon
  }
  window.setOverlayIcon(overlayIcon, badgeDescription(count))
}

if (Number.isFinite(startupStartedAt) && startupStartedAt > 0) {
  ipcMain.on('harness:startupPreloadReady', (event, elapsed: unknown) => {
    if (!isOwnRenderer(event.sender)) return
    if (typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0) {
      console.log(`[startup] preload-ready ${Math.round(elapsed)}ms`)
    }
  })
  ipcMain.on('harness:startupRendererMilestone', (event, name: unknown) => {
    if (!isOwnRenderer(event.sender)) return
    if (
      name !== 'module-loaded' &&
      name !== 'react-commit' &&
      name !== 'first-frame' &&
      name !== 'projects-requested' &&
      name !== 'projects-frame-parsed' &&
      name !== 'projects-validated' &&
      name !== 'projects-received' &&
      name !== 'projects-reconciled' &&
      name !== 'projects-ready' &&
      name !== 'catalog-ready' &&
      name !== 'requests-busy' &&
      name !== 'requests-idle' &&
      name !== 'notice-open' &&
      name !== 'notice-closed'
    ) {
      return
    }
    logStartupMilestone(name)
    if (name === 'requests-busy' || name === 'requests-idle') {
      startupIdleGate.setIdle(name === 'requests-idle')
    }
    if (name === 'notice-open' || name === 'notice-closed') {
      startupIdleGate.setNoticeVisible(name === 'notice-open')
    }
    if (name === 'first-frame') {
      startupRendererReady = true
      finishStartupBenchmarkIfReady()
    }
    if (name === 'projects-ready') {
      startupHydratedReady = true
      finishStartupBenchmarkIfReady()
    }
    if (name === 'catalog-ready') {
      startupCatalogReady = true
      finishStartupBenchmarkIfReady()
    }
  })
}
let nativeMenuShortcuts: NativeMenuShortcuts = {}
/** Each window's own keys by its webContents id, for its Browser pages (setWindowKeys). */
const windowChords = new Map<number, readonly WindowChord[]>()
const macOSHaptics = new MacOSHaptics()

protocol.registerSchemesAsPrivileged([
  {
    scheme: ATTACHMENT_PREVIEW_SCHEME,
    privileges: { standard: true, secure: true, stream: true },
  },
  // A chat's own pages in the Browser (project-pages.ts): relative links and fetch() work there.
  {
    scheme: PAGE_SCHEME,
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
  },
])

if (!ownsSingleInstance) {
  console.error(`[desktop] another ${nativeAppName} instance owns the single-instance lock`)
  app.quit()
}

/**
 * Outside development the shell owns its core server: without this a packaged
 * app has nothing listening on the socket and every feature sits behind a
 * permanent "Reconnecting…". In dev, dev.js runs the server with a watcher and
 * signals that through HARNESS_DEV_SERVER.
 *
 * Packaged builds use Electron's Node utility process so the service stays
 * isolated without paying for a second full app executable launch. The legacy
 * Node-mode child remains available as a field fallback.
 */
/** The packaged package.json inside app.asar; unreadable means a release build. */
function readPackagedManifest(): PackagedManifest {
  try {
    return JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'))
  } catch {
    return {}
  }
}

function readPackagedEdition(): BuildEdition {
  return packagedEdition(readPackagedManifest())
}

function startOwnedServer(): boolean {
  if (devServer || serverSupervisor) return true
  let serverEnv: NodeJS.ProcessEnv
  try {
    serverEnv = withEdition(
      withFeedbackDetails(
        withDefaultSkills(
          ownedServerEnvironment(
            process.env,
            app.isPackaged ? readFileSync(rendererIndexPath(), 'utf8') : undefined,
          ),
          app.isPackaged ? path.join(process.resourcesPath, 'default-skills') : undefined,
        ),
        {
          appVersion: app.getVersion(),
          // Written at build time by scripts/build-main.js; an unpackaged run reads
          // the maintainer's ~/.tastecode file on the server side instead.
          feedbackConfig: app.isPackaged
            ? path.join(process.resourcesPath, 'feedback', 'feedback.env')
            : undefined,
        },
      ),
      app.isPackaged ? readPackagedEdition() : undefined,
    )
  } catch (error) {
    dialog.showErrorBox(nativeAppName, error instanceof Error ? error.message : String(error))
    app.quit()
    return false
  }
  if (process.env['HARNESS_PORT'] && process.env['HARNESS_PORT'] !== serverEnv['HARNESS_PORT']) {
    console.warn('[desktop] ignoring HARNESS_PORT; using the packaged renderer endpoint')
  }
  // Every build bakes the same port. When another TasteCode holds it, this
  // server cannot start, and the window must not work against that app instead.
  ownServerToken = randomBytes(24).toString('base64url')
  serverEnv = { ...serverEnv, HARNESS_INSTANCE_TOKEN: ownServerToken }
  const serverEntry = app.isPackaged
    ? packagedServerEntry(require.resolve('@harness/server'))
    : path.join(here, '../../server/dist/main.js')
  const supervisorCallbacks = {
    afterCrash: runMark.begin(),
    onLog: (line: string) => {
      console.log('[server]', line)
      if (line.startsWith(SERVER_READY_LINE)) setServerStartFailure(null)
      if (!startupServerReady && line.startsWith(SERVER_READY_LINE)) {
        startupServerReady = true
        logStartupMilestone('server-ready')
        finishStartupBenchmarkIfReady()
      }
    },
    onGaveUp: showServerFailureNotice,
    // The window says why instead of "Connecting to the server…".
    onStartFailed: setServerStartFailure,
    onExited: recordServerExit,
    onSurvivedError: (text: string) => crashLog.record('server', survivedReport(text, buildName())),
    onForced: (pulse: ServerExit['pulse']) =>
      crashLog.record(
        'server',
        forcedStopReport(pulse, { build: buildName(), memory: serverMemory, sleep }),
      ),
    onCrashed: (ready: boolean) => {
      // One that never listened did not get as far as a chat.
      if (!ready) return
      crashGuard.crashed()
      leaveOpenChat()
    },
    isReadyLine: (line: string) => line.startsWith(SERVER_READY_LINE),
    // The server says when an agent uses the computer, and acts only once the pill is up.
    onComputerUse: (using: boolean) => showComputerUse(using),
    // A checkout is about to be deleted: on Windows a shell in it would keep its folder.
    onEndTerminals: (folder: string) => luneriHost?.endTerminals(folder) ?? Promise.resolve(),
    onReapOrphans: (ownerPid?: number) =>
      reapOrphanedProcesses(dataFolder(serverEnv), {
        ownerPid,
        ownerConfirmedDead: ownerPid !== undefined,
      }).then(() => undefined),
  }
  serverSupervisor =
    process.env['HARNESS_LEGACY_SERVER_PROCESS'] === '1'
      ? new ServerSupervisor({
          command: process.execPath,
          args: [serverEntry],
          cwd: productDataPath,
          env: {
            ...serverEnv,
            PWD: productDataPath,
            ELECTRON_RUN_AS_NODE: '1',
            PATH: desktopPath(),
          },
          ...supervisorCallbacks,
        })
      : new ServerSupervisor({
          launch: (marks) => launchUtilityServer(serverEntry, { ...serverEnv, ...marks }),
          ...supervisorCallbacks,
        })
  serverSupervisor.start()
  logStartupMilestone('server-spawned')
  return true
}

function launchUtilityServer(
  serverEntry: string,
  serverEnv: NodeJS.ProcessEnv,
): SupervisedServerProcess {
  const child = utilityProcess.fork(serverEntry, [], {
    // Finder/terminal launches may inherit a DMG or external-drive directory.
    // Background provider probes must start in app storage, not that directory.
    cwd: productDataPath,
    env: { ...serverEnv, PWD: productDataPath },
    serviceName: `${PRODUCT_OS_NAME} Core Server`,
    stdio: 'pipe',
  })
  utilityPipes.track(child.stdout)
  utilityPipes.track(child.stderr)
  // What killTree needs to know about the server: its pid, whether it is gone.
  const server = {
    // Known once the process has started.
    get pid() {
      return child.pid
    },
    exitCode: null as number | null,
    signalCode: null,
    kill: () => child.kill(),
  }
  let lastPid: number | undefined
  child.on('spawn', () => {
    lastPid = child.pid
    serverPid = child.pid
    // Before it loads its modules: on a full processor that alone takes ten seconds and more.
    if (child.pid !== undefined) answerFirst(child.pid)
  })
  child.on('exit', (code) => {
    server.exitCode = code
    serverPid = undefined
  })
  return {
    get pid() {
      return child.pid ?? lastPid
    },
    get stdout() {
      return child.stdout
    },
    get stderr() {
      return child.stderr
    },
    kill: () => child.kill(),
    killTree: () => killTree(server),
    requestShutdown: () => child.postMessage({ type: 'harness:shutdown' }),
    requestStopComputerUse: () => child.postMessage({ type: COMPUTER_USE_STOP_MESSAGE }),
    onMessage: (listener) => child.on('message', (message: unknown) => listener(message)),
    post: (message) => child.postMessage(message),
    onError: (listener) => {
      child.on('error', (type, location) => listener(new Error(`${type} at ${location}`)))
    },
    onExit: (listener) => {
      child.on('exit', (code) => listener(code, null))
    },
  }
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    showMainWindow()
    return
  }

  // The last colours the renderer reported, so a light app does not open as a
  // dark window and caption strip for the first frames. Dark until it has.
  const lastChrome = loadWindowChrome(windowChromePath)
  savedWindowChrome = lastChrome ? JSON.stringify(lastChrome) : undefined
  const initialTheme = lastChrome ? windowChromeOptions(lastChrome) : windowThemeOptions('dark')
  const materialSupport = windowMaterialSupport(process.platform, process.getSystemVersion())
  // Translucent window is on by default, so a fresh install opens see-through
  // right away instead of flashing opaque before the page reports its chrome.
  const initialBackground = windowBackgroundColor(
    initialTheme.backgroundColor,
    lastChrome ? lastChrome.seeThrough === true : true,
    materialSupport,
  )
  const savedWindowState = loadMainWindowState(mainWindowStatePath)
  const savedWorkArea = savedWindowState
    ? screen.getDisplayMatching(savedWindowState.bounds).workArea
    : undefined
  const restoredWindowState = luneriInitialState(
    process.platform,
    savedWindowState,
    screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    savedWorkArea,
  )
  const window = new BrowserWindow({
    icon: windowIconPath,
    title: nativeAppName,
    ...restoredWindowState.bounds,
    ...(offscreen ? { x: -32_000, y: -32_000 } : {}),
    ...(restoredWindowState.fullScreen && !offscreen ? { fullscreen: true } : {}),
    minWidth: LUNERI_MIN_SIZE.width,
    minHeight: LUNERI_MIN_SIZE.height,
    ...windowGlass.options(),
    ...luneriTitleBarOptions(process.platform),
    show: false,
    webPreferences: luneriWebPreferences(),
  })
  windowGlass.made(window)
  mainWindow = window
  windowBackgrounds.set(window, initialBackground)
  window.webContents.on('render-process-gone', () => nativeMenuDispatch.reset(window.webContents))
  // A page that is gone cannot report its chats ending, so it stops holding off sleep.
  window.webContents.on('render-process-gone', () => keepAwake.pageGone())
  window.on('closed', () => keepAwake.pageGone())
  configureEmbeddedBrowser(window.webContents, browserProfile.services)
  window.webContents.on('did-attach-webview', (_event, guest) => {
    configureContextMenu(guest, window)
    forwardBrowserShortcuts(
      guest,
      window.webContents,
      process.platform,
      () => windowChords.get(window.webContents.id) ?? [],
    )
    forwardBrowserPageState(guest, window.webContents)
  })
  restoreMainWindowPresence(process.platform, app, window)
  const windowStatePersistence = persistMainWindowState(
    window,
    restoredWindowState,
    (state) => saveMainWindowState(mainWindowStatePath, state),
    (error) => console.warn('[desktop] failed to save main window state', error),
  )
  mainWindowStatePersistence = windowStatePersistence
  const stopWatchdog = startVisibilityWatchdog(window, (line) => console.warn('[desktop]', line))
  window.on('closed', stopWatchdog)
  window.on('closed', () => {
    windowStatePersistence.stop()
    if (mainWindowStatePersistence === windowStatePersistence) {
      mainWindowStatePersistence = undefined
    }
  })

  if (restoredWindowState.maximized && !restoredWindowState.fullScreen && !offscreen)
    window.maximize()
  configureLuneriWindow(window, (url) => window.webContents.send(LUNERI_CHANNELS.openTab, url))
  configureWindowClose(window, {
    platform: process.platform,
    isEnding: () => appIsQuitting || installingUpdate,
    // Its tabs' pop-ups go with it, also when it only hides.
    closePopups: () => browserPopups.closeAll(window),
    closeSideChat,
    stopComputerUse: () => void serverSupervisor?.stopComputerUse(),
  })
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = undefined
      // Nothing can stop it from here any more, and nothing will say when it ends: it stops.
      showComputerUse(false)
      serverSupervisor?.stopComputerUse()
    }
  })
  window.on('focus', () => {
    restoreMainWindowPresence(process.platform, app, window)
    chatNotifier.windowFocused()
    windowFront.changed()
  })
  window.on('show', () => restoreMainWindowPresence(process.platform, app, window))
  const frontChanged = () => windowFront.changed()
  window.on('blur', frontChanged)
  window.on('hide', frontChanged)
  window.on('minimize', frontChanged)
  window.webContents.on('did-finish-load', () => windowFront.pageLoaded())
  window.on('unresponsive', () => {
    console.error('[desktop] main window renderer became unresponsive')
    void diagnostics?.record('renderer', 'Main window became unresponsive')
  })
  window.on('responsive', () => {
    console.info('[desktop] main window renderer recovered')
  })
  // Windows shuts down or signs the person out without asking the app to quit.
  window.on('session-end', () => runMark.quit())
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error(
      `[desktop] main window renderer exited: ${details.reason} (code ${details.exitCode})`,
    )
    void diagnostics?.record('renderer crash', `${details.reason} (code ${details.exitCode})`)
    if (appIsQuitting || details.reason === 'clean-exit') return
    crashLog.record(
      'window',
      `The window stopped: ${details.reason}, exit code ${details.exitCode}\n${buildName()}`,
    )
    crashGuard.crashed()
  })
  let recoveryPromptOpen = false
  configureRendererLifecycle(window.webContents, {
    cancelCaptures: () => previewCaptures.cancelAll(),
    onPageReplaced: () => {
      nativeMenuDispatch.reset(window.webContents)
      keepAwake.pageGone()
      chatNotifier.pageReplaced()
      // A reload during shortcut recording must not leave accelerators off.
      window.webContents.setIgnoreMenuShortcuts(false)
      if (!installingUpdate) hideUpdateWindow()
    },
    isQuitting: () => appIsQuitting,
    onRepeatedCrash: () => {
      if (recoveryPromptOpen) return
      recoveryPromptOpen = true
      void askToReload({
        ask: async () => {
          const { response } = await dialog.showMessageBox(window, {
            type: 'error',
            title: nativeAppName,
            message: 'The window stopped unexpectedly.',
            detail: 'Your core server is still running. Reload the window to reconnect.',
            buttons: ['Reload', 'Open log', 'Not now'],
            defaultId: 0,
            cancelId: 2,
          })
          return response === 0 ? 'reload' : response === 1 ? 'log' : 'later'
        },
        reload: () => {
          if (!appIsQuitting && !window.isDestroyed()) window.webContents.reload()
        },
        openLog: openCrashLog,
        isBlank: () => !appIsQuitting && !window.isDestroyed() && window.webContents.isCrashed(),
      })
        .catch(() => {})
        .finally(() => {
          recoveryPromptOpen = false
        })
    },
  })

  // A first launch may start with the setup in a window of its own, in place of this one.
  if (!offscreen && (!savedWindowState || existsSync(setupPendingPath))) setupFlow.hold()

  // If the page never reports ready (a stuck first paint), the window would
  // stay hidden and the app look dead: show it anyway after a while. Without
  // focus, so it never takes the keyboard from what the user went on to do.
  let shownBeforeReady = false
  const readyFallback = setTimeout(() => {
    if (process.env['HARNESS_STARTUP_EXIT_AFTER_READY'] === '1') return
    if (appIsQuitting || window.isDestroyed() || window.isVisible()) return
    if (setupFlow.holdsMain()) return
    console.warn(
      `[desktop] main window not ready after ${MAIN_WINDOW_READY_FALLBACK_MS}ms; showing it`,
    )
    shownBeforeReady = true
    window.showInactive()
  }, MAIN_WINDOW_READY_FALLBACK_MS)
  window.once('closed', () => clearTimeout(readyFallback))

  // Avoid the white flash before React paints.
  window.once('ready-to-show', () => {
    clearTimeout(readyFallback)
    logStartupMilestone('ready-to-show')
    startupWindowReady = true
    if (process.env['HARNESS_STARTUP_EXIT_AFTER_READY'] === '1') {
      if (startupSettledMetricsDelayMs !== undefined) window.showInactive()
      finishStartupBenchmarkIfReady()
      return
    }
    // Already up from the fallback: not again, and the user may have hidden it since.
    if (!shownBeforeReady) {
      if (offscreen) window.showInactive()
      else showMainWindow()
    }
    // The server may have given up while no window existed (macOS keeps running).
    showServerFailureNotice()
  })

  // If the user closes the last real window while a hidden capture is in
  // flight, the app must still quit/reset — transient windows don't get a vote.
  window.on('closed', () => {
    if (appWindows().length === 0) {
      previewCaptures.cancelAll()
    }
  })

  loadRenderer(window)
}

function rendererIndexPath(): string {
  return (
    startupRendererPath ??
    (app.isPackaged
      ? path.join(process.resourcesPath, 'ui', 'index.html')
      : path.join(here, '../../ui/dist/index.html'))
  )
}

/** Loads the interface, at a route of its own (`side-chat`) for a window that is not the main one. */
function loadRenderer(window: BrowserWindow, hash = ''): void {
  const url = devServer ?? rendererFileUrl(rendererIndexPath())
  void window.loadURL(hash ? `${url}#${hash}` : url)
}

/** What every window of the designer's interface runs with: dev's hardened page, both bridges. */
function luneriWebPreferences(): Electron.WebPreferences {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    // The right panel's Browser is a <webview>, hardened by configureEmbeddedBrowser.
    webviewTag: true,
    // A Browser page in full screen fills this window; the window itself stays as it is.
    disableHtmlFullscreenWindowResize: true,
    spellcheck: false,
    preload: path.join(here, 'preload.cjs'),
    additionalArguments: [
      LUNERI_ARGUMENT,
      ...(app.isPackaged && !devServer ? [editionArgument(readPackagedEdition())] : []),
      ...(testBuild ? [TEST_BUILD_ARGUMENT] : []),
    ],
  }
}

/**
 * Guards every window of the designer's interface: it never opens another window or
 * navigates away (https links go to the user's browser, nothing else leaves the app), its
 * Browser panel's webviews are hardened, its title stays the app's, and its drawn window
 * buttons hear about maximise and full screen.
 */
function configureLuneriWindow(window: BrowserWindow, openInTab?: (url: string) => void): void {
  const contents = window.webContents
  configureContextMenu(contents, window, openInTab)
  const openHttps = (url: string) => {
    if (isHttpsUrl(url)) void shell.openExternal(url)
  }
  contents.setWindowOpenHandler(({ url }) => {
    openHttps(url)
    return { action: 'deny' }
  })
  const restrict = (event: ElectronEvent, url: string) => {
    if (devServer !== undefined && sameOrigin(url, devServer)) return
    // The recovery screen's Reload (location.reload()) is a navigation the page starts.
    if (isOwnRendererReload(url, contents.getURL(), rendererIndexPath())) return
    event.preventDefault()
    openHttps(url)
  }
  contents.on('will-navigate', restrict)
  contents.on('will-redirect', restrict)
  window.on('page-title-updated', (event) => event.preventDefault())
  reportLuneriFrame(window)
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

/** Closes the popped-out side chat, when there is one. */
function closeSideChat(): void {
  const side = sideChatWindow
  if (side && !side.isDestroyed()) side.close()
}

/** Opens the interface's side chat in a small window of its own, or brings it up. */
function openSideChatWindow(from: BrowserWindow | null): void {
  const existing = sideChatWindow
  if (existing && !existing.isDestroyed()) {
    reviveCrashedPage(existing.webContents)
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return
  }
  const anchor = from ?? mainWindow ?? null
  const fromBounds = anchor && !anchor.isDestroyed() ? anchor.getBounds() : undefined
  const workArea = screen.getDisplayMatching(
    fromBounds ?? screen.getPrimaryDisplay().workArea,
  ).workArea
  const side = new BrowserWindow({
    ...sideChatBounds(fromBounds, workArea),
    minWidth: SIDE_CHAT_MIN_SIZE.width,
    minHeight: SIDE_CHAT_MIN_SIZE.height,
    title: 'Side chat',
    icon: windowIconPath,
    show: false,
    fullscreenable: false,
    backgroundColor: luneriBackground(applyLuneriTheme(undefined)),
    ...luneriTitleBarOptions(process.platform, 14),
    webPreferences: luneriWebPreferences(),
  })
  sideChatWindow = side
  configureLuneriWindow(side)
  configureEmbeddedBrowser(side.webContents, browserProfile.services)
  side.once('ready-to-show', () => side.show())
  side.on('closed', () => {
    if (sideChatWindow === side) sideChatWindow = undefined
  })
  loadRenderer(side, 'side-chat')
}

/** The interface's own windows: the main one and the side chat. */
function isLuneriWindow(window: BrowserWindow | null): boolean {
  if (!window || window.isDestroyed()) return false
  return window === mainWindow || window === sideChatWindow || window === setupWindow
}

/** Whether the first start's steps were under way when the app was last quit. */
const setupPendingPath = path.join(productDataPath, 'setup-pending')

/** The first start's window (setup-window.ts); without its glass the steps stand in the main one. */
const setupFlow = createSetupWindow({
  glass: loadGlass(),
  main: () => mainWindow,
  create: () => {
    const from = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : undefined
    const { workArea } = screen.getDisplayMatching(from ?? screen.getPrimaryDisplay().workArea)
    const window = new BrowserWindow({
      ...setupWindowOptions(),
      ...setupBounds(workArea),
      title: nativeAppName,
      icon: windowIconPath,
      webPreferences: { ...luneriWebPreferences(), webviewTag: false },
    })
    setupWindow = window
    configureLuneriWindow(window)
    // An empty pane of glass helps nobody: closed, as if by the person, and the app comes up.
    window.webContents.on('render-process-gone', () => window.destroy())
    window.on('closed', () => {
      if (setupWindow === window) setupWindow = undefined
    })
    const ready = new Promise<void>((resolve) => {
      window.once('ready-to-show', () => resolve())
      window.once('closed', () => resolve())
    })
    loadRenderer(window, 'setup')
    return { window, ready }
  },
  showMain: showMainWindow,
  tellClosed: () => mainWindow?.webContents.send('harness:setupClosed'),
  setPending: (pending) => {
    try {
      if (pending) writeFileSync(setupPendingPath, '')
      else rmSync(setupPendingPath, { force: true })
    } catch (error) {
      console.warn('[desktop] failed to keep the setup’s state', error)
    }
  },
  reducedMotion: () => systemPreferences.getAnimationSettings().prefersReducedMotion,
  dark: () => nativeTheme.shouldUseDarkColors,
  ending: () => appIsQuitting || installingUpdate,
})
nativeTheme.on('updated', () => setupFlow.look())

/** native/glass.m, on a Mac where it was built (scripts/build-native.js). */
function loadGlass(): Glass | undefined {
  if (process.platform !== 'darwin') return undefined
  const file = path.join(here, 'glass.node').replace('app.asar', 'app.asar.unpacked')
  try {
    return createRequire(import.meta.url)(file) as Glass
  } catch (error) {
    console.warn('[desktop] no glass for the setup window', error)
    return undefined
  }
}

for (const [channel, act] of [
  ['harness:noSetup', () => setupFlow.none()],
  ['harness:finishSetup', () => setupFlow.finish()],
] as const)
  ipcMain.on(channel, (event) => {
    const from = channel === 'harness:finishSetup' ? setupWindow : mainWindow
    if (isOwnRenderer(event.sender) && event.sender === from?.webContents) act()
  })
ipcMain.handle('harness:openSetup', (event) => {
  requireOwnRenderer(event.sender)
  return event.sender === mainWindow?.webContents && !offscreen ? setupFlow.open() : false
})

function startLuneriHost(): void {
  if (luneriHost) return
  luneriHost = new LuneriHost({
    launch: launchLuneriHost,
    createChannel: () => new MessageChannelMain(),
    killTree: (pid) =>
      killTree(
        hostProcesses.get(pid) ?? { pid, exitCode: null, signalCode: null, kill: () => true },
      ),
    onLog: (line) => console.warn('[host]', line),
    onGaveUp: showHostFailureNotice,
  })
  luneriHost.start()
}

/** Each host process by pid, as killTree needs it: whether it is gone. */
const hostProcesses = new Map<number, Parameters<typeof killTree>[0]>()

function launchLuneriHost() {
  const child = utilityProcess.fork(path.join(here, 'host.cjs'), [], {
    cwd: productDataPath,
    // The host keeps the profile page's name and picture in this data folder.
    env: { ...process.env, PWD: productDataPath, HARNESS_HOST_DATA_DIR: productDataPath },
    serviceName: `${PRODUCT_OS_NAME} Host`,
    stdio: 'pipe',
  })
  utilityPipes.track(child.stdout)
  utilityPipes.track(child.stderr)
  const killable = {
    get pid() {
      return child.pid
    },
    exitCode: null as number | null,
    signalCode: null,
    kill: () => child.kill(),
  }
  child.once('spawn', () => {
    if (child.pid !== undefined) hostProcesses.set(child.pid, killable)
  })
  child.once('exit', (code) => {
    killable.exitCode = code
    // Kept briefly so a stop racing the exit still sees it gone.
    setTimeout(() => {
      if (child.pid !== undefined) hostProcesses.delete(child.pid)
    }, 10_000).unref()
  })
  const forward = (stream: NodeJS.ReadableStream | null, write: (line: string) => void) => {
    let rest = ''
    stream?.setEncoding('utf8')
    stream?.on('data', (chunk: string) => {
      const lines = (rest + chunk).split(/\r?\n/)
      rest = lines.pop() ?? ''
      for (const line of lines) if (line) write(line)
    })
  }
  forward(child.stdout, (line) => console.log('[host]', line))
  forward(child.stderr, (line) => console.warn('[host]', line))
  return {
    get pid() {
      return child.pid
    },
    postMessage: (message: unknown, transfer?: unknown[]) =>
      child.postMessage(message, transfer as Electron.MessagePortMain[] | undefined),
    kill: () => child.kill(),
    onMessage: (listener: (message: unknown) => void) => {
      child.on('message', listener)
    },
    onExit: (listener: (code: number) => void) => {
      child.on('exit', listener)
    },
  }
}

/** The page's notifications, one for each chat, until it was seen (system-notes.ts). */
const urgentNotes = takesUrgent(process.platform, os.release())
const systemNotes = new SystemNotes({
  platform: process.platform,
  urgent: urgentNotes,
  create: (options) => new Notification(options),
  // Waits while an agent uses the computer, as the chat notifications do.
  hold: (show) => toastHold.show(show),
  open: openFromNotification,
})

/** What the system does with them now (notification-state.ts). */
const notificationStates = new NotificationStates(() => {
  if (process.platform === 'win32')
    return readWindows(
      ownScript('notification-state.ps1'),
      appUserModelId(app.isPackaged),
      urgentNotes,
    )
  if (process.platform === 'darwin') return readMac(macNative())
  return Promise.resolve('unknown')
})

const ownScript = (file: string) =>
  app.isPackaged ? path.join(process.resourcesPath, file) : path.join(here, '..', 'resources', file)

/** What an earlier run left in Windows' list, taken out once its chat was seen (old-notes.ts). */
const windowsOldNotes =
  process.platform === 'win32'
    ? new OldNotes((names) =>
        clearWindowsList(ownScript('notification-list.ps1'), appUserModelId(app.isPackaged))(names),
      )
    : undefined

let macPart: MacNotifications | undefined
/** The same file as the setup window's glass: loaded when somebody asks. */
const macNative = () => (macPart ??= loadGlass() as MacNotifications | undefined)

function showLuneriNotification(
  note: LuneriNote,
  sender: WebContents,
  heard?: (sent: boolean) => void,
): void {
  const asking = BrowserWindow.fromWebContents(sender)
  if (process.platform === 'win32' && asking && !asking.isDestroyed() && !windowFront.now)
    flashUntilFocus(asking)
  if (!Notification.isSupported()) {
    heard?.(false)
    return
  }
  const playSound = () => {
    if (!sender.isDestroyed()) sender.send(LUNERI_CHANNELS.notificationSound)
  }
  windowsOldNotes?.posted(noteId(note.tag, process.platform))
  systemNotes.post(note, {
    shown: () => {
      showOwnIcon()
      if (pagePlaysSound(note, process.platform)) playSound()
      heard?.(true)
    },
    failed: (error) => {
      console.warn('[desktop] notification failed:', error)
      heard?.(false)
      // Switched off in the system, its sound with it: the page plays its own for a person who
      // wants one. Never while Do not disturb is on.
      if (note.silent === true) return
      void notificationStates.ask(true).then((state) => {
        if (state === 'app-off' || state === 'all-off') playSound()
      })
    },
  })
}

/** How long one that was tried may take to come up before nothing came of it. */
const TRY_LIMIT_MS = 4_000

async function tryNotification(note: LuneriNote, sender: WebContents): Promise<SentNote> {
  if (toastHold.held) {
    showLuneriNotification(note, sender)
    return { sent: false, state: await notificationStates.ask(), waits: true }
  }
  const sent = await new Promise<boolean>((resolve) => {
    setTimeout(() => resolve(false), TRY_LIMIT_MS)
    showLuneriNotification(note, sender, resolve)
  })
  return { sent, state: await notificationStates.ask(true) }
}

/**
 * Notifications of an earlier run still lie in the system's list, and one may be what starts the
 * app: pressed, they open their chat. Windows hands back what they carry, macOS their names.
 */
function answerOldNotifications(): void {
  if (process.platform === 'win32') {
    Notification.handleActivation(({ type, arguments: launch }) => {
      if (type === 'click') openFromNotification(tagOfLaunch(launch) ?? '')
    })
    // Windows asks for the class only of an app that has said it is there, which Electron does
    // with its first notification.
    if (ownsShortcut(app.getPath('appData'), nativeAppName, process.execPath, shell))
      Notification.isSupported()
  } else if (process.platform === 'darwin') {
    if (startedBy !== undefined) openFromNotification(startedBy)
    void notificationStates.ask(true).then(async (state) => {
      // Asking for them makes macOS ask the person, which is for later (askOnce).
      if (state === 'unasked' || state === 'unknown') return
      for (const old of await Notification.getHistory()) {
        const tag = tagOfId(old.id)
        if (tag === undefined) continue
        oldNotes.set(tag, old)
        old.on('click', () => openFromNotification(tag))
      }
    })
  }
}
/** The chat of the notification that started the app (macOS). */
let startedBy: string | undefined
app.once('ready', (_event, launch: unknown) => {
  const id = (launch as { identifier?: unknown } | undefined)?.identifier
  if (typeof id === 'string') startedBy = tagOfId(id)
})
/** Those of an earlier run (macOS), kept so that a press is heard. */
const oldNotes = new Map<string, Notification>()

/** macOS asks whether the app may notify with the app's first notification, which is then lost.
    So it asks as the first agent starts to work, while the person is there to answer. */
let askedMac = false
function askOnce(): void {
  if (askedMac || !windowFront.now) return
  askedMac = true
  Notification.isSupported()
}

registerLuneriIpc({
  ipcMain,
  isAllowedSender: (event) => {
    const sender = event.sender
    const frame = event.senderFrame
    let ownFrameUrl = false
    try {
      ownFrameUrl = frame ? isOwnRendererUrl(frame.url) : false
    } catch {
      ownFrameUrl = false
    }
    return isAllowedLuneriSender({
      ownPage: isOwnRenderer(sender),
      mainFrame: frame !== null && frame === sender.mainFrame,
      ownFrameUrl,
      type: sender.getType(),
      knownWindow: isLuneriWindow(BrowserWindow.fromWebContents(sender)),
    })
  },
  windowOf: (contents) => BrowserWindow.fromWebContents(contents),
  connectHost: (contents) => {
    startLuneriHost()
    luneriHost?.connect({
      id: contents.id,
      isDestroyed: () => contents.isDestroyed(),
      postMessage: (channel, message, transfer) =>
        contents.postMessage(channel, message, transfer as Electron.MessagePortMain[]),
      once: (event, listener) => contents.once(event, listener),
    })
  },
  pickFolders: async (window, several) => {
    const options = {
      title: several ? 'Open folders' : 'Open folder',
      buttonLabel: 'Open',
      properties: [
        'openDirectory' as const,
        'createDirectory' as const,
        ...(several ? ['multiSelections' as const] : []),
      ],
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  },
  dropped: (paths) =>
    droppedThings(paths, {
      shortcut: (file) => {
        if (process.platform !== 'win32' || path.extname(file).toLowerCase() !== '.lnk')
          return undefined
        try {
          return shell.readShortcutLink(file).target
        } catch {
          return undefined
        }
      },
    }),
  trash: (target) =>
    shell.trashItem(target).then(
      () => true,
      () => false,
    ),
  reveal: (target) => shell.showItemInFolder(target),
  protectedDirectory: productDataPath,
  homeDirectory: os.homedir(),
  popOut: openSideChatWindow,
  terminalMenu: (contents, selected) =>
    showTerminalMenu(contents, BrowserWindow.fromWebContents(contents), selected),
  isSideChatWindow: (window) => window === sideChatWindow,
  notify: showLuneriNotification,
  notificationsSeen: (tags) => {
    systemNotes.seen(tags)
    for (const tag of tags) windowsOldNotes?.seen(noteId(tag, process.platform))
    const old = tags.filter((tag) => oldNotes.delete(tag))
    if (old.length) Notification.remove(old.map((tag) => noteId(tag, process.platform)))
  },
  notificationState: (fresh) => notificationStates.ask(fresh),
  testNotification: tryNotification,
  openNotificationSettings: () => {
    const page = settingsPage(process.platform, appUserModelId(true))
    if (page) void shell.openExternal(page)
  },
  setTheme: applyLuneriTheme,
  setGrounds: applyLuneriGrounds,
  glass: (on) => (on === undefined ? windowGlass.state() : windowGlass.set(on)),
  picture: (file) =>
    pictureBySystem(file, (path, size) => nativeImage.createThumbnailFromPath(path, size)),
  followZoom: placeTrafficLights,
})

// A theme change (the interface's choice, or the system's while it follows it) repaints the
// colour the interface's windows show before and around the page.
nativeTheme.on('updated', paintLuneriGrounds)
nativeTheme.on('updated', () => windowGlass.systemChanged())

function appWindows(): BrowserWindow[] {
  const updaterWin = updateProgressWindow?.window()
  return BrowserWindow.getAllWindows().filter(
    (window) => !captureWindows.has(window) && window !== updaterWin,
  )
}

function showMainWindow(): void {
  // Quit hides the window first; a Dock, tray or second-launch click while
  // the server stops must not bring it back for its last seconds.
  if (appIsQuitting) return
  // The first start's steps are up in its place, or about to be.
  if (setupFlow.holdsMain()) {
    setupFlow.toFront()
    return
  }
  const window = mainWindow
  if (!window || window.isDestroyed()) {
    createWindow()
    return
  }
  restoreMainWindowPresence(process.platform, app, window)
  reviveCrashedPage(window.webContents)
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function createBackgroundTray(): void {
  if (process.platform === 'darwin' || tray) return
  // On Windows the tray gets the .ico itself: from an icon loaded from an .ico path the tray takes
  // the frame of the system's small icon size (16 px, 20 px at 125 %), which is drawn for that
  // size. The 256 px PNG scaled down to 20 px turns the light on the icon's edge into a bright
  // line and the mark into a blur.
  const icon =
    process.platform === 'win32'
      ? nativeImage.createFromPath(windowIconPath)
      : nativeImage.createFromPath(productIconPath).resize({ width: 20, height: 20 })
  tray = new Tray(icon)
  tray.setToolTip(nativeAppName)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${nativeAppName}`, click: showMainWindow },
      { type: 'separator' },
      { label: `Quit ${nativeAppName}`, click: () => app.quit() },
    ]),
  )
  tray.on('click', showMainWindow)
}

function installApplicationMenu(): void {
  if (process.platform === 'darwin') return installMacMenu()
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      createApplicationMenuTemplate({
        isDevelopment: !app.isPackaged,
        shortcuts: nativeMenuShortcuts,
        onAction: sendNativeMenuAction,
        onZoom: (action) => {
          const window = mainWindow
          if (!window || window.isDestroyed()) return
          window.webContents.send(LUNERI_CHANNELS.key, LUNERI_ZOOM_KEYS[action])
        },
        pageOwnsKeys: true,
        // Items for commands the designer's interface doesn't have are left out.
        hiddenActions: new Set(unroutedLuneriActions(NATIVE_MENU_ACTIONS)),
        onOpenDiagnostics: () => void openDiagnosticsDirectory(),
      }),
    ),
  )
}

function sendNativeMenuAction(action: NativeMenuAction): void {
  showMainWindow()
  const window = mainWindow
  if (!window || window.isDestroyed()) return
  // The designer's page has no menu listener: the item arrives as the key it listens for,
  // or, for a command it has with no key, as a page command.
  const route = luneriRouteFor(action)
  if (route?.key) window.webContents.send(LUNERI_CHANNELS.key, route.key)
  else if (route?.command) window.webContents.send(LUNERI_CHANNELS.command, route.command)
}

// The preload asks once, before the page connects; only this app's own page learns it.
ipcMain.on('harness:ownServerToken', (event) => {
  event.returnValue = isOwnRenderer(event.sender) ? (ownServerToken ?? null) : null
})

// Answers the page's first connect once the server launch running now listens
// or ends. On Windows a page socket dialed at a loopback port with nothing
// listening yet does not fail fast: Chromium tries again only ~0.5 s later, and
// the page used to dial 60-100 ms before the server listened, so every start
// showed the sidebar ~430 ms late. An attempt that ends without listening (a
// port another TasteCode holds, a crash) releases the page too, which then
// reports what it finds there as before. At once when this app owns no server.
ipcMain.handle('harness:ownServerListening', async (event) => {
  if (isOwnRenderer(event.sender)) await serverSupervisor?.whenReady()
})

ipcMain.handle('harness:ownServerFailure', (event) =>
  isOwnRenderer(event.sender) ? serverStartFailure : null,
)

// Retry from the window: start the server now, the failure gone until it fails again.
ipcMain.handle('harness:retryOwnServer', (event) => {
  if (!isOwnRenderer(event.sender) || appIsQuitting || !serverSupervisor) return false
  const started = serverSupervisor.retryNow()
  if (started) setServerStartFailure(null)
  return started
})

ipcMain.on('harness:menuReady', (event) => {
  if (!isOwnRenderer(event.sender)) return
  nativeMenuDispatch.markReady(event.sender)
})

/** What the page last said belongs in the Mac's menu bar (mac-menu-bar.ts). */
let menuBar: MenuBar = {}
/** A window of the app other than the main one was the last to come to the front. */
let otherInFront = false
/** Apple's symbols for the menus, made once each; undefined where macOS has none by the name. */
const menuSymbols = new Map<string, Electron.NativeImage | undefined>()

function menuSymbol(name: string): Electron.NativeImage | undefined {
  // The system's own menus carry symbols since macOS 26; before, a menu is words only.
  if (macVersion() < 26) return undefined
  if (!menuSymbols.has(name)) {
    const image = nativeImage.createMenuSymbol(name)
    menuSymbols.set(name, image.isEmpty() ? undefined : image)
  }
  return menuSymbols.get(name)
}

const macVersion = () => Number.parseInt(process.getSystemVersion(), 10) || 0

function installMacMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      macMenuTemplate({
        appName: nativeAppName,
        isDevelopment: !app.isPackaged,
        bar: menuBar,
        otherInFront,
        symbol: menuSymbol,
        titles: macVersion() >= 14,
        onPick: pickInMacMenu,
        onOpenDiagnostics: () => void openDiagnosticsDirectory(),
        onOpenLicences: () => void openLicences(),
      }),
    ),
  )
}

function pickInMacMenu(id: string, byKey: boolean): void {
  // The key pressed in something in front that is no window of the app's (its developer tools)
  // closes that, not a tab behind it.
  if (id === CLOSE_TAB && byKey && mainWindow?.isVisible() && !mainWindow.isFocused()) {
    Menu.sendActionToFirstResponder('performClose:')
    return
  }
  showMainWindow()
  const window = mainWindow
  if (window && !window.isDestroyed()) nativeMenuDispatch.send(window.webContents, id)
  // Electron flips a row's check mark by itself: it goes back to what is so, and the page says
  // when that has changed.
  setImmediate(installMacMenu)
}

// What belongs in the Mac's menu bar now; only the main window's page says so.
ipcMain.on('harness:setMenuBar', (event, value: unknown) => {
  if (process.platform !== 'darwin') return
  if (!isOwnRenderer(event.sender) || event.sender !== mainWindow?.webContents) return
  const bar = parseMenuBar(value)
  if (!bar) return
  menuBar = bar
  installMacMenu()
})

// A question on the window's own sheet, before something the menu bar asked for is done for good.
ipcMain.handle('harness:askOnSheet', async (event, value: unknown) => {
  requireOwnRenderer(event.sender)
  const question = parseSheetQuestion(value)
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!question || !window) return false
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    message: question.message,
    detail: question.detail,
    buttons: [question.verb, 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  })
  return response === 0
})

// The chats that are not at rest, sent after every sidebar status change.
// Only the main window's own page reports them.
ipcMain.on('harness:chatAttention', (event, report: unknown) => {
  if (!isOwnRenderer(event.sender) || event.sender !== mainWindow?.webContents) return
  // The chats a quit stops are not news. With the window already hidden they
  // would each announce themselves as finished or failed.
  if (appIsQuitting) return
  chatNotifier.report(report)
  if (process.platform === 'darwin' && !askedMac && worksToTell(report)) askOnce()
  if (chatToOpen) {
    event.sender.send('harness:openChat', chatToOpen)
    chatToOpen = undefined
  }
})

ipcMain.on('harness:suspendMenuShortcuts', (event, suspended: unknown) => {
  if (!isOwnRenderer(event.sender) || typeof suspended !== 'boolean') return
  event.sender.setIgnoreMenuShortcuts(suspended)
})

ipcMain.handle('harness:setZoom', (event, action: unknown) => {
  requireOwnRenderer(event.sender)
  if (!isZoomAction(action)) throw new Error('Invalid zoom action')
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) throw new Error('No window for zoom action')
  applyZoom(window, action)
})

ipcMain.handle('harness:getDiagnosticsEnabled', (event) => {
  requireOwnRenderer(event.sender)
  return diagnostics?.isEnabled() ?? false
})

ipcMain.handle('harness:setDiagnosticsEnabled', (event, enabled: unknown) => {
  requireOwnRenderer(event.sender)
  if (typeof enabled !== 'boolean') throw new Error('Invalid diagnostics preference')
  return diagnostics?.setEnabled(enabled) ?? false
})

ipcMain.handle('harness:openDiagnostics', async (event) => {
  requireOwnRenderer(event.sender)
  return openDiagnosticsDirectory()
})

ipcMain.handle('harness:openLicences', async (event) => {
  requireOwnRenderer(event.sender)
  return openLicences()
})

ipcMain.handle('harness:crashAgents', async (event) => {
  requireOwnRenderer(event.sender)
  return (await import('./crash-agent.js')).crashAgentAvailability()
})

// The renderer names only an agent from a fixed list; the command line, the
// prompt and the launcher are all built here. Crash details only reach a file.
ipcMain.handle('harness:launchCrashAgent', async (event, agent: unknown, details: unknown) => {
  requireOwnRenderer(event.sender)
  const { isCrashAgentId, launchCrashAgent, parseCrashDetails } = await import('./crash-agent.js')
  if (!isCrashAgentId(agent)) throw new Error('Unknown crash agent')
  await launchCrashAgent(agent, parseCrashDetails(details), {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? '',
    chromeVersion: process.versions.chrome ?? '',
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    time: new Date().toISOString(),
    diagnosticsLog: diagnostics?.isEnabled()
      ? path.join(diagnostics.directory, 'errors.log')
      : undefined,
  })
})

ipcMain.on('harness:setMenuShortcuts', (event, value: unknown) => {
  if (!isOwnRenderer(event.sender)) return
  const shortcuts = parseNativeMenuShortcuts(value)
  if (!shortcuts) return
  nativeMenuShortcuts = shortcuts
  installApplicationMenu()
})

// The window's own keys (Settings › Keyboard shortcuts), taken out of its Browser pages.
ipcMain.on('harness:setWindowKeys', (event, value: unknown) => {
  if (!isOwnRenderer(event.sender)) return
  const chords = parseWindowChords(value)
  if (!chords) return
  const id = event.sender.id
  if (!windowChords.has(id)) event.sender.once('destroyed', () => windowChords.delete(id))
  windowChords.set(id, chords)
})

ipcMain.on('harness:reportRendererError', (event, value: unknown) => {
  if (!isOwnRenderer(event.sender) || typeof value !== 'string' || value.length > 8_192) return
  void diagnostics?.record('renderer', value)
  crashLog.record('page', [...crashLines(value.split('\n')), buildName()].join('\n'))
  if (event.sender === mainWindow?.webContents) crashGuard.crashed()
})

// Asked by the main window's page as it loads, and once more when the server crashed again: true
// makes it leave the chat that was in front.
ipcMain.on('harness:crashedRepeatedly', (event) => {
  event.returnValue =
    isOwnRenderer(event.sender) && event.sender === mainWindow?.webContents && crashGuard.take()
})

ipcMain.on('harness:keepStorage', (event) => {
  if (isOwnRenderer(event.sender)) event.sender.session.flushStorageData()
})

ipcMain.handle('harness:getUpdateState', (event): AppUpdateState => {
  requireOwnRenderer(event.sender)
  return (
    appUpdater?.state() ?? {
      status: 'unsupported',
      currentVersion: app.getVersion(),
    }
  )
})

ipcMain.handle('harness:checkForUpdates', (event) => {
  requireOwnRenderer(event.sender)
  userTriggeredUpdate = true
  updateWindowDismissed = false
  return appUpdater?.check()
})

ipcMain.handle('harness:installUpdate', async (event) => {
  requireOwnRenderer(event.sender)
  if (installingUpdate || appIsQuitting) return true
  const current = appUpdater?.state()
  // Otherwise the state says why, and Retry fetches it again.
  if (!appUpdater?.installable()) return false
  installingUpdate = true
  updateWindowDismissed = false
  const shown = showUpdateWindow({
    ...(current?.version ? { version: current.version } : {}),
    status: `Restarting ${PRODUCT_NAME}…`,
    progress: 82,
  })
  // macOS hands the update over first and quits the app itself. That closes the windows there
  // are and waits until none is left: this one made after it would hold the update up. On
  // Windows the installer starts as the last step of this quit (finishQuitting): it ends
  // whatever still runs of the app.
  if (process.platform === 'darwin') {
    await shown
    return appUpdater.install()
  }
  setImmediate(() => app.quit())
  return true
})

ipcMain.on('harness:setUpdateWindow', (event, value: unknown) => {
  if (!isOwnRenderer(event.sender) || installingUpdate) return
  if (value === null) {
    hideUpdateWindow()
    return
  }
  void loadUpdateWindowModule()
    .then((mod) => {
      if (installingUpdate) return
      const parsed = mod.parseUpdateWindowState(value)
      if (parsed === undefined) return
      if (parsed === null) hideUpdateWindow()
      else void showUpdateWindow(parsed)
    })
    .catch(() => {})
})

// Sent after every sidebar status change. Only the main window's page reports;
// a page that goes away leaves its last count, which errs towards not installing.
ipcMain.on('harness:runningAgents', (event, value: unknown) => {
  if (!isOwnRenderer(event.sender) || event.sender !== mainWindow?.webContents) return
  const count = parseRunningAgents(value)
  if (count !== undefined) runningAgents = count
})

// Chats whose agent works (not those waiting on the user), after every change
// and repeated every few minutes while above zero.
ipcMain.on('harness:workingAgents', (event, value: unknown) => {
  if (!isOwnRenderer(event.sender) || event.sender !== mainWindow?.webContents) return
  const count = parseRunningAgents(value)
  if (count !== undefined) keepAwake.update(count)
})

ipcMain.handle('harness:setTheme', (event, preference: unknown) => {
  requireOwnRenderer(event.sender)
  nativeTheme.themeSource = windowThemeSource(preference)
})

// The renderer reports the colours it actually paints where the native chrome
// meets it after every theme, backdrop or surface change. Deriving them from
// nativeTheme put a black caption strip on a light app whenever the two
// disagreed (an emulated colour scheme), and a lighter box on tinted rails and
// on the Settings title bar.
ipcMain.handle('harness:setWindowChrome', (event, value: unknown) => {
  requireOwnRenderer(event.sender)
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) throw new Error('No window for chrome change')
  const chrome = parseWindowChrome(value)
  const options = windowChromeOptions(chrome)
  // The window colour is the page's base: transparent while the page shows
  // what is behind the window (where the OS draws a material), otherwise the
  // page's own background, so a theme change mid-session reaches it too.
  const background = windowBackgroundColor(
    options.backgroundColor,
    chrome.seeThrough === true,
    windowMaterialSupport(process.platform, process.getSystemVersion()),
  )
  if (windowBackgrounds.get(window) !== background) {
    windowBackgrounds.set(window, background)
    window.setBackgroundColor(background)
  }
  const serialized = JSON.stringify(chrome)
  if (serialized === savedWindowChrome) return
  savedWindowChrome = serialized
  try {
    saveWindowChrome(windowChromePath, chrome)
  } catch {
    // Only the next launch's first frames depend on it.
  }
})

// Translucent window: the renderer asks what the OS can draw behind the
// window (and says so in Settings when it cannot). The look stays solid
// where nothing can be drawn.
ipcMain.handle('harness:getWindowMaterialSupport', (event) => {
  requireOwnRenderer(event.sender)
  return windowMaterialSupport(process.platform, process.getSystemVersion())
})

ipcMain.on('harness:hapticsPrepare', (event) => {
  if (!isOwnRenderer(event.sender)) return
  macOSHaptics.prepare()
})

ipcMain.on('harness:hapticFeedback', (event, pattern: unknown) => {
  if (!isOwnRenderer(event.sender) || !isMacHapticPattern(pattern)) return
  macOSHaptics.perform(pattern)
})

ipcMain.handle('harness:writeClipboardText', (event, value: unknown) => {
  requireOwnRenderer(event.sender)
  clipboard.writeText(clipboardText(value))
})

ipcMain.handle('harness:writeClipboardImage', (event, value: unknown) => {
  requireOwnRenderer(event.sender)
  const image = nativeImage.createFromBuffer(Buffer.from(clipboardImage(value)))
  if (image.isEmpty()) throw new Error('Invalid clipboard image')
  clipboard.writeImage(image)
})

ipcMain.handle('harness:capturePreview', (event, value: unknown) =>
  previewCaptures.captureAfterValidation(
    value,
    async () => {
      const { PreviewCaptureRequestSchema } = await import('@harness/contracts')
      return (input) => {
        const parsed = PreviewCaptureRequestSchema.safeParse(input)
        if (!parsed.success) throw new Error('Invalid preview capture request')
        return parsed.data
      }
    },
    () => !appIsQuitting && !event.sender.isDestroyed() && isOwnRenderer(event.sender),
  ),
)

ipcMain.handle('harness:cancelPreviewCapture', (event, value: unknown) => {
  requireOwnRenderer(event.sender)
  if (typeof value !== 'string' || value.length > 64) throw new Error('Invalid preview capture id')
  previewCaptures.cancel(value)
})

ipcMain.handle('harness:openExternal', async (event, url: unknown) => {
  requireOwnRenderer(event.sender)
  await shell.openExternal(externalLinkUrl(url))
})

function applyZoom(window: BrowserWindow, action: ZoomAction): void {
  const factor = nextZoomFactor(window.webContents.getZoomFactor(), action)
  window.webContents.setZoomFactor(factor)
  window.webContents.send('harness:zoomChanged', factor)
}

function openLicences(): Promise<boolean> {
  return openNotices(noticesFile(app.isPackaged, process.resourcesPath, app.getAppPath()), (file) =>
    shell.showItemInFolder(file),
  )
}

/** Keeps the macOS traffic lights on the middle line of the page's zoomed top row. */
function placeTrafficLights(window: BrowserWindow, zoom: number): void {
  if (process.platform !== 'darwin' || window.isDestroyed()) return
  const at = window.getWindowButtonPosition()
  if (at) window.setWindowButtonPosition({ x: at.x, y: trafficLightsY(zoom) })
}

async function openDiagnosticsDirectory(): Promise<boolean> {
  if (!diagnostics) return false
  await mkdir(diagnostics.directory, { recursive: true, mode: 0o700 })
  return (await shell.openPath(diagnostics.directory)) === ''
}

function createPreviewWindow(request: PreviewCaptureRequest): BrowserWindow {
  const preview = new BrowserWindow({
    width: request.viewports[0]!.width,
    height: request.viewports[0]!.height,
    show: false,
    frame: false,
    useContentSize: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
      // Full-document captures must paint while this private window stays hidden.
      offscreen: true,
      // The capture owner serializes access and refuses reuse after failed cleanup.
      // Per-request partitions would retain an unbounded number of sessions.
      partition: 'preview-capture',
    },
  })
  captureWindows.add(preview)
  const previewSession = preview.webContents.session

  previewSession.setPermissionCheckHandler(() => false)
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  preview.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  configurePreviewNavigation(preview.webContents, request.url)

  return preview
}

const CAPTURE_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000

/** Screenshot directories older than a day have no live consumer: the design
 *  flow reads them within minutes, and a restored run recaptures missing ones. */
async function sweepStaleCaptures(): Promise<void> {
  const root = path.join(app.getPath('temp'), 'TasteCode', 'preview-captures')
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return
  }
  for (const entry of entries) {
    const target = path.join(root, entry)
    try {
      const info = await stat(target)
      if (info.mtimeMs < dayAgo) await rm(target, { recursive: true, force: true })
    } catch {
      // A file in use stays for the next sweep; the others still go.
    }
  }
}

/**
 * Native path intake. The renderer can ask for a path but never reads the disk
 * itself — the user's own picker or operating-system drop is the only way a
 * path enters the app.
 */
ipcMain.handle('harness:pickFolder', async (event) => {
  requireOwnRenderer(event.sender)
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose a project folder',
  })
  return result.canceled ? undefined : result.filePaths[0]
})

ipcMain.handle('harness:pickSkillFolder', async (event) => {
  requireOwnRenderer(event.sender)
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
    title: 'Choose an Agent Skill folder',
  })
  return result.canceled ? undefined : result.filePaths[0]
})

ipcMain.handle('harness:pickFiles', async (event) => {
  requireOwnRenderer(event.sender)
  const result = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    title: 'Attach files',
  })
  return result.canceled
    ? []
    : Promise.all(
        result.filePaths.map((filePath) =>
          nativeAttachment(filePath, attachmentPreviewSecret, pickedImagePaths),
        ),
      )
})

// Sent only by the preload's droppedFilePath, with the path webUtils read from a
// File the operating system dropped or pasted. The page has no ipcRenderer, and
// a File it makes itself has no path, so it cannot name one here.
ipcMain.on('harness:droppedFile', (event, filePath: unknown) => {
  if (!isOwnRenderer(event.sender) || typeof filePath !== 'string' || filePath.length > 32_768)
    return
  void nativeAttachment(filePath, attachmentPreviewSecret, pickedImagePaths)
})

ipcMain.handle('harness:previewViewedImage', async (event, reference: unknown) => {
  requireOwnRenderer(event.sender)
  const filePath = await viewedImagePath(
    reference,
    [
      path.join(productDataPath, 'pasted-files'),
      path.join(app.getPath('temp'), 'TasteCode', 'pasted-files'),
    ],
    pickedImagePaths,
  )
  if (!filePath) return undefined
  const attachment = pickedAttachment(filePath, attachmentPreviewSecret)
  return attachment.mediaType ? attachment : undefined
})

// The in-app Browser's downloads, extensions and site permissions.
browserProfile.handleIpc(requireOwnRenderer)

// The in-app browser tab an agent drives: only a tab in the agent's own session
// (agent-browser-access.ts), so an agent never acts with the user's sign-ins.
handleAgentBrowserIpc(ipcMain, requireOwnRenderer, (id) => webContents.fromId(id) ?? undefined)

ipcMain.handle('harness:revealPath', (event, value: unknown) => {
  requireOwnRenderer(event.sender)
  shell.showItemInFolder(revealablePath(value))
})

ipcMain.handle(
  'harness:revealProjectFile',
  async (event, value: unknown, projectRootValue: unknown) => {
    requireOwnRenderer(event.sender)
    const file = await projectFilePath(value, projectRootValue)
    // A reply can name a file the project does not have (a bare name, a path from another
    // checkout). Explorer then opens nothing, so the chat says it could not show the file.
    await stat(file)
    shell.showItemInFolder(file)
  },
)

// "Open with the default app" for a file the chat names (features/links/open.ts). What may open
// is decided in open-project-file.ts: anything else is shown in its folder instead.
ipcMain.handle(
  'harness:openProjectFile',
  async (event, value: unknown, projectRootValue: unknown): Promise<string> => {
    requireOwnRenderer(event.sender)
    return openProjectFile(value, projectRootValue, {
      openPath: (file) => shell.openPath(file),
      showItemInFolder: (file) => shell.showItemInFolder(file),
      // When an Office hold starts and why it ends: the app's console and, if the person turned it
      // on, the local diagnostics log (no folder is named).
      log: (text) => {
        console.info(text)
        void diagnostics?.record('office open', text)
      },
      // Holds an Office document still while Office opens it (office-hold.ts).
      holdScript: app.isPackaged
        ? path.join(process.resourcesPath, 'hold-for-office.ps1')
        : path.join(here, '..', 'resources', 'hold-for-office.ps1'),
      // Reads the signature of an Office launcher such as Office Starter's (office-launcher.ts).
      signerScript: app.isPackaged
        ? path.join(process.resourcesPath, 'office-signer.ps1')
        : path.join(here, '..', 'resources', 'office-signer.ps1'),
    })
  },
)

// The address a page of the chat's folder shows at in the Browser, or null (project-pages.ts).
ipcMain.handle(
  'harness:pageForProjectFile',
  async (event, value: unknown, projectRootValue: unknown): Promise<string | null> => {
    requireOwnRenderer(event.sender)
    return projectPages.address(value, projectRootValue)
  },
)

ipcMain.handle('harness:savePastedFile', async (event, payload: unknown) => {
  requireOwnRenderer(event.sender)
  const destination = await savePastedFile(productDataPath, payload)
  return pickedAttachment(destination, attachmentPreviewSecret)
})

/** Starts the app again once this one is gone. */
function relaunch(): void {
  if (relaunching) return
  relaunching = true
  // An AppImage runs from a mount that goes with it: the file itself is what starts again.
  const appImage = process.env['APPIMAGE']
  app.relaunch(appImage ? { execPath: appImage, args: process.argv.slice(1) } : undefined)
}

/** A second launch, or the Dock icon. This process holds the lock, so it opens the app itself. */
function openAgain(): void {
  if (appIsQuitting || waitingForUpdateCleanup) startAgainAfterQuit = true
  else showMainWindow()
}

/** The last step of every quit: see endApp. */
function finishQuitting(): void {
  quitFinished = true
  const mac = process.platform === 'darwin'
  endApp({
    updater: appUpdater,
    installRequested: installingUpdate && !mac,
    // The update that macOS is installing opens the app by itself.
    startAgain: startAgainAfterQuit && !(installingUpdate && mac),
    onInstall: () => {
      installingUpdate = true
    },
    relaunch,
    quit: () => app.quit(),
  })
}

if (ownsSingleInstance) {
  app.on('second-instance', openAgain)
  app.on('before-quit', (event) => {
    // Pop-ups go first, so that no page in one can hold up the quit.
    browserPopups.closeAll()
    if (waitingForUpdateCleanup || waitingForServerShutdown || waitingForHostShutdown) {
      event.preventDefault()
      return
    }
    // Decided on the first request, before the server stops the agents it ends.
    if (!appIsQuitting) appUpdater?.prepareForQuit(runningAgents > 0)
    const updater = appUpdater
    const updateStatus = updater?.state().status
    if (
      updater &&
      !appIsQuitting &&
      (updateStatus === 'downloading' || updateStatus === 'preparing')
    ) {
      waitingForUpdateCleanup = true
      event.preventDefault()
      // Finish detaching a mounted update DMG before the process exits.
      const finishQuit = () => {
        waitingForUpdateCleanup = false
        appIsQuitting = true
        app.quit()
      }
      void Promise.resolve()
        .then(() => updater.dispose())
        .then(finishQuit, finishQuit)
      return
    }
    if (serverSupervisor) {
      event.preventDefault()
      waitingForServerShutdown = true
      appIsQuitting = true
      // Before the server is asked to end: it may not manage in time and be ended by force.
      // Update asks for work to go on in the new build, so that end leaves the mark.
      if (installingUpdate) runMark.alive()
      else runMark.quit()
      previewCaptures.cancelAll()
      const supervisor = serverSupervisor
      serverSupervisor = undefined
      const host = luneriHost
      const quitNow = () => {
        waitingForServerShutdown = false
        finishQuitting()
      }
      // The server's and host's output pipes close before the app ends (see
      // utility-pipes.ts), within UTILITY_PIPES_CLOSE_LIMIT_MS; a failure still quits.
      const finishQuit = () =>
        void Promise.resolve()
          .then(() => utilityPipes.closeAll(UTILITY_PIPES_CLOSE_LIMIT_MS))
          .then(quitNow, quitNow)
      // The host's terminals end while the server stops.
      void Promise.all([
        Promise.resolve().then(() => supervisor.stop()),
        Promise.resolve().then(() => host?.stop()),
      ]).then(finishQuit, finishQuit)
      // The window goes first: stopping the server can take seconds, and a
      // window left up drops to "Reconnecting" meanwhile. Its state is read
      // while it is still on screen; the final quit's save is then a no-op.
      // The stop above starts after this handler returns, and a failure here
      // must never keep the app from quitting.
      try {
        closeSideChat()
        mainWindowStatePersistence?.saveAndStop()
        const window = mainWindow
        if (window && !window.isDestroyed()) {
          // Hiding a window in native full screen on macOS leaves its Space
          // black until the app exits, so that one stays up as before.
          if (process.platform !== 'darwin' || !window.isFullScreen()) window.hide()
        }
      } catch (error) {
        console.warn('[desktop] could not hide the window before quitting', error)
      }
      return
    }
    // No server of our own (pnpm dev): the host's terminals still end before the app does.
    const host = luneriHost
    if (host?.running) {
      event.preventDefault()
      waitingForHostShutdown = true
      appIsQuitting = true
      previewCaptures.cancelAll()
      const quitNow = () => {
        waitingForHostShutdown = false
        luneriHost = undefined
        finishQuitting()
      }
      const finishQuit = () =>
        void Promise.resolve()
          .then(() => utilityPipes.closeAll(UTILITY_PIPES_CLOSE_LIMIT_MS))
          .then(quitNow, quitNow)
      void Promise.resolve()
        .then(() => host.stop())
        .then(finishQuit, finishQuit)
      return
    }
    appIsQuitting = true
    // Neither ran, so nothing above came to the last step.
    if (!quitFinished && (installingUpdate || startAgainAfterQuit)) {
      event.preventDefault()
      setImmediate(finishQuitting)
      return
    }
    previewCaptures.cancelAll()
    // A save that failed before the server stopped is tried again here; a
    // second failure must not throw out of the quit either.
    try {
      mainWindowStatePersistence?.saveAndStop()
    } catch (error) {
      console.warn('[desktop] could not save the window state', error)
    }
  })
  app.on('will-quit', () => {
    chatNotifier.dispose()
    // electron-updater installs a ready update as the app exits, when nobody can hear it fail.
    const installs = installingUpdate ? undefined : appUpdater?.installsOnQuit()
    if (installs) installAttempt?.started(installs)
    appUpdater?.dispose()
    appUpdater = undefined
    updateProgressWindow?.dispose()
    updateProgressWindow = undefined
    macOSHaptics.stop()
    keepAwake.dispose()
    void serverSupervisor?.stop()
    serverSupervisor = undefined
    void luneriHost?.stop()
    tray?.destroy()
    tray = undefined
  })

  void app.whenReady().then(async () => {
    logStartupMilestone('app-ready')
    await mkdir(productDataPath, { recursive: true, mode: 0o700 })
    diagnostics = new LocalDiagnostics(localDiagnosticsDirectory(app.getPath('userData')))
    process.on('uncaughtExceptionMonitor', (error) => {
      const text = error.stack ?? String(error)
      diagnostics?.recordSync('main crash', text)
      crashLog.record('app', [...crashLines(text.split('\n')), buildName()].join('\n'))
    })
    process.on('unhandledRejection', (error) => {
      // This listener stands in for Node's own warning, which would have said it here.
      console.error('[desktop] unhandled rejection:', error)
      void diagnostics?.record('main rejection', error)
    })
    await diagnostics.initialize()
    logStartupMilestone('diagnostics-ready')

    const packagedEdition = app.isPackaged ? readPackagedEdition() : undefined
    installAttempt = new InstallAttempt(
      path.join(productDataPath, 'update-install.json'),
      app.getVersion(),
    )
    appUpdater = createAppUpdateController({
      loadUpdater: async () =>
        (await import('./release-updater.js')).createReleaseUpdater({
          // electron-updater's own uncached session: the system proxy applies and
          // no browsing cookies ride along to GitHub.
          fetch: (url, init) =>
            session.fromPartition('electron-updater', { cache: false }).fetch(url, init),
          // A developer build asks the team's private preview feed first.
          edition: packagedEdition,
          log: (text) => void diagnostics?.record('updater', text),
        }),
      currentVersion: app.getVersion(),
      enabled:
        app.isPackaged &&
        !devServer &&
        !testBuild &&
        ['darwin', 'win32'].includes(process.platform),
      installOnQuit: (info) => installsUpdateOnQuit(packagedEdition, info),
      systemHoldsReadyUpdate: process.platform === 'darwin',
      failedInstall: installAttempt.failedVersion,
      onInstall: (version) => installAttempt?.started(version),
      onError: (cause) => void diagnostics?.record('updater', updateLogText(cause)),
    })
    appUpdater.subscribe((state) => {
      const window = mainWindow
      if (window && !window.isDestroyed()) window.webContents.send('harness:updateState', state)
      if (installingUpdate) {
        if (state.status !== 'error') return
        installingUpdate = false
        hideUpdateWindow()
        if (appIsQuitting) {
          // Too late to show it here: the app comes back and says that it did not install. The
          // quit was left to the installer, and on macOS nothing else would finish it.
          relaunch()
          app.quit()
          return
        }
        installAttempt?.clear()
        // macOS may have closed the window for the restart already.
        showMainWindow()
        return
      }
      if (state.status === 'downloading' || state.status === 'preparing') {
        if (!userTriggeredUpdate || updateWindowDismissed) return
        void loadUpdateWindowModule()
          .then((mod) => {
            if (installingUpdate || !userTriggeredUpdate || updateWindowDismissed) return
            const next = mod.updateWindowStateFromAppUpdate(state)
            if (next) void showUpdateWindow(next)
          })
          .catch(() => {})
      } else if (
        state.status === 'ready' ||
        state.status === 'current' ||
        state.status === 'error' ||
        state.status === 'idle'
      ) {
        userTriggeredUpdate = false
        updateWindowDismissed = false
        hideUpdateWindow()
      }
    })
    appUpdater.start()
    powerMonitor.on('suspend', () => (sleep.asleepAt = Date.now()))
    powerMonitor.on('resume', () => {
      sleep.awakeAt = Date.now()
      appUpdater?.resume()
    })
    if (!startOwnedServer()) return
    // Not in a startup benchmark, whose own readings each sample would cut short.
    if (process.env['HARNESS_STARTUP_EXIT_AFTER_READY'] !== '1')
      setInterval(() => {
        sampleServerMemory()
        runMark.alive()
      }, SERVER_MEMORY_SAMPLE_MS).unref()
    // The interface's host boots while the window loads, not after.
    startLuneriHost()
    configureAttachmentPreviews()
    keepFilesOnThisComputer(
      session.defaultSession,
      devServer ?? rendererFileUrl(rendererIndexPath()),
    )
    configureRendererPermissions()
    void sweepStaleCaptures()
    setInterval(() => void sweepStaleCaptures(), CAPTURE_SWEEP_INTERVAL_MS).unref()
    createWindow()
    logStartupMilestone('window-created')
    answerOldNotifications()
    browserProfile.start()
    installApplicationMenu()
    createBackgroundTray()
    app.on('activate', openAgain)
    // Behind the lock screen nobody sees the window, though it stays in front.
    powerMonitor.on('lock-screen', () => windowFront.setLocked(true))
    powerMonitor.on('unlock-screen', () => {
      windowFront.setLocked(false)
      if (windowFront.now) chatNotifier.windowFocused()
    })
    if (process.platform === 'darwin') {
      // The menus are the window's in front: another one has no tabs to close.
      app.on('browser-window-focus', (_event, window) => {
        const other = window !== mainWindow
        if (other === otherInFront) return
        otherInFront = other
        installMacMenu()
      })
      app.on('did-become-active', () => {
        const window = mainWindow
        if (window && !window.isDestroyed()) {
          restoreMainWindowPresence(process.platform, app, window)
        }
      })
    }
  })
}

/** Stream only files that came from the native picker. The signed URL keeps a
 * compromised renderer from turning the preview surface into a filesystem API. */
function configureAttachmentPreviews(): void {
  protocol.handle(ATTACHMENT_PREVIEW_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    }

    if (asksForBackground(request.url)) return backgroundResponse(productDataPath, request)

    const preview = attachmentPreviewFromUrl(request.url, attachmentPreviewSecret)
    if (!preview) return new Response(null, { status: 404 })

    try {
      const info = await stat(preview.path)
      if (!info.isFile()) return new Response(null, { status: 404 })

      if (preview.variant === 'thumbnail') {
        const thumbnail = await attachmentThumbnail(
          preview.path,
          `${info.size}:${info.mtimeMs}`,
          preview.mediaType,
        )
        if (!thumbnail) return new Response(null, { status: 404 })
        const headers = {
          'Cache-Control': 'no-store',
          'Content-Length': String(thumbnail.byteLength),
          'Content-Type': 'image/png',
          'X-Content-Type-Options': 'nosniff',
        }
        return new Response(request.method === 'HEAD' ? null : Uint8Array.from(thumbnail), {
          status: 200,
          headers,
        })
      }

      const range = attachmentByteRange(request.headers.get('range'), info.size)
      if (range === 'invalid') {
        return new Response(null, {
          status: 416,
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${info.size}` },
        })
      }

      const start = range?.start ?? 0
      const end = range?.end ?? Math.max(0, info.size - 1)
      const headers = new Headers({
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Content-Length': String(info.size === 0 ? 0 : end - start + 1),
        'Content-Type': preview.mimeType,
        'X-Content-Type-Options': 'nosniff',
      })
      if (range) headers.set('Content-Range', `bytes ${start}-${end}/${info.size}`)
      const status = range ? 206 : 200
      if (request.method === 'HEAD' || info.size === 0) {
        return new Response(null, { status, headers })
      }

      const stream = createReadStream(preview.path, { start, end })
      request.signal.addEventListener('abort', () => stream.destroy(), { once: true })
      return new Response(Readable.toWeb(stream), { status, headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

function attachmentThumbnail(
  filePath: string,
  fingerprint: string,
  mediaType: 'image' | 'video',
): Promise<Buffer | undefined> {
  const cacheKey = `${filePath}\0${fingerprint}`
  const cached = attachmentThumbnailCache.get(cacheKey)
  if (cached) return cached

  const pending = createAttachmentThumbnail(filePath, mediaType)
  attachmentThumbnailCache.set(cacheKey, pending)
  if (attachmentThumbnailCache.size > MAX_ATTACHMENT_THUMBNAILS) {
    const oldest = attachmentThumbnailCache.keys().next().value
    if (oldest) attachmentThumbnailCache.delete(oldest)
  }
  void pending.then((thumbnail) => {
    if (!thumbnail && attachmentThumbnailCache.get(cacheKey) === pending) {
      attachmentThumbnailCache.delete(cacheKey)
    }
  })
  return pending
}

async function createAttachmentThumbnail(
  filePath: string,
  mediaType: 'image' | 'video',
): Promise<Buffer | undefined> {
  try {
    const thumbnail = await nativeImage.createThumbnailFromPath(filePath, {
      width: 256,
      height: 256,
    })
    if (!thumbnail.isEmpty()) {
      const bytes = thumbnail.toPNG()
      if (bytes.byteLength > 0) return bytes
    }
  } catch {
    // Linux has no native thumbnail provider. Raster images still have a safe
    // decoder fallback; videos use the renderer's lightweight media tile.
  }

  if (mediaType !== 'image') return undefined
  const image = nativeImage.createFromPath(filePath)
  if (image.isEmpty()) return undefined
  const size = image.getSize()
  const scale = Math.min(1, 256 / Math.max(size.width, size.height))
  const thumbnail = image.resize({ width: Math.max(1, Math.round(size.width * scale)) })
  const bytes = thumbnail.toPNG()
  return bytes.byteLength > 0 ? bytes : undefined
}

/** Allow this app's own renderer audio, installed fonts and element fullscreen. */
function configureRendererPermissions(): void {
  // Chromium's synchronous check path (navigator.permissions.query, device
  // enumeration) never consults the request handler below and defaults to
  // permissive, so it needs its own answer.
  session.defaultSession.setPermissionCheckHandler(
    (webContents, permission, _origin, details) =>
      webContents !== null &&
      webContents === mainWindow?.webContents &&
      isOwnRenderer(webContents) &&
      details?.isMainFrame === true &&
      isOwnRendererPermission(permission, details.mediaType),
  )
  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      if (
        webContents !== mainWindow?.webContents ||
        !isOwnRenderer(webContents) ||
        details?.isMainFrame !== true
      ) {
        callback(false)
        return
      }
      if (permission !== 'media') {
        callback(allowsOwnRendererRequest(permission))
        return
      }
      if (!allowsMicrophoneRequest(details)) {
        callback(false)
        return
      }

      if (process.platform !== 'darwin') {
        callback(true)
        return
      }

      const status = systemPreferences.getMediaAccessStatus('microphone')
      if (status === 'granted') {
        callback(true)
      } else if (status === 'not-determined') {
        void systemPreferences.askForMediaAccess('microphone').then(callback, () => callback(false))
      } else {
        callback(false)
      }
    },
  )
}

/** Privileged IPC is for our renderer only — applied to every handler. */
function requireOwnRenderer(webContents: WebContents): void {
  if (!isOwnRenderer(webContents)) throw new Error('Not allowed from this renderer')
}

function isOwnRenderer(webContents: WebContents): boolean {
  return isOwnRendererUrl(webContents.getURL())
}

function isOwnRendererUrl(url: string): boolean {
  if (devServer) return sameOrigin(url, devServer)
  // Only the file the app itself loaded is our renderer — a bare scheme check
  // would trust any file: page that ever reaches this session.
  try {
    return isRendererFileUrl(url, rendererIndexPath())
  } catch {
    return false
  }
}

app.on('window-all-closed', () => {
  // The core server belongs to the application lifecycle, not to a renderer
  // window. A real app quit still tears down the server process.
})
