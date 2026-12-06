import type { PreviewCaptureRequest, PreviewCaptureResult } from '@harness/contracts'
import type { ChatAttentionReport } from './chat-notifications.js'
import type { KeybindingId, Keybindings, Shortcut } from './shortcuts.js'
import {
  checkSimulatedAppUpdate,
  onSimulatedAppUpdate,
  simulatedAppUpdate,
  startAppUpdateSimulation,
  type AppUpdateSimulation,
} from './app-update-simulation.js'

/**
 * The native bridge, when one exists.
 *
 * The same UI runs in a browser during development and in Electron in
 * production, so every native call has to degrade rather than crash. Anything
 * that cannot work without the bridge is hidden, not shown broken.
 */
export type PickedAttachment = {
  path: string
  name: string
  mediaType?: 'image' | 'video' | undefined
  previewUrl?: string | undefined
  thumbnailUrl?: string | undefined
}

type Bridge = {
  pickFolder: () => Promise<string | undefined>
  droppedFolderPaths?: (files: File[]) => Promise<string[]>
  pickSkillFolder: () => Promise<string | undefined>
  pickFiles: () => Promise<Array<PickedAttachment | string>>
  previewViewedImage?: (reference: string) => Promise<PickedAttachment | undefined>
  revealPath: (path: string) => Promise<void>
  setAgentBrowserGuest?: (webContentsId: number, driven: boolean) => Promise<void>
  agentBrowserIsolated?: (webContentsId: number, code: string) => Promise<unknown>
  revealProjectFile?: (path: string, projectPath: string) => Promise<void>
  savePastedFile: (file: {
    name: string
    type: string
    bytes: ArrayBuffer
  }) => Promise<PickedAttachment | string>
  writeClipboardText?: (text: string) => Promise<void>
  setZoom: (action: ZoomAction) => Promise<void>
  setTheme: (preference: AppThemePreference) => Promise<void>
  setWindowChrome?: (chrome: WindowChrome) => Promise<void>
  getWindowMaterialSupport?: () => Promise<WindowMaterialSupport>
  prepareHaptics?: () => void
  performHaptic?: (pattern: NativeHapticPattern) => void
  capturePreview: (request: PreviewCaptureRequest) => Promise<PreviewCaptureResult>
  cancelPreviewCapture?: (requestId: string) => Promise<void>
  openExternal: (url: string) => Promise<void>
  getDiagnosticsEnabled?: () => Promise<boolean>
  setDiagnosticsEnabled?: (enabled: boolean) => Promise<boolean>
  openDiagnostics?: () => Promise<boolean>
  reportRendererError?: (message: string) => void
  crashAgents?: () => Promise<unknown>
  launchCrashAgent?: (agent: CrashAgentId, details: CrashDetails) => Promise<void>
  getUpdateState?: () => Promise<AppUpdateState>
  checkForUpdates?: () => Promise<AppUpdateState>
  installUpdate?: () => Promise<boolean>
  setUpdateWindow?: (state: AppUpdateWindowState | null) => void
  reportRunningAgents?: (count: number) => void
  reportWorkingAgents?: (count: number) => void
  setMenuShortcuts?: (shortcuts: NativeMenuShortcuts) => void
  onMenuAction?: (
    listener: (action: NativeMenuAction, source: NativeMenuActionSource) => void,
  ) => () => void
  suspendMenuShortcuts?: (suspended: boolean) => void
  onUpdateState?: (listener: (state: AppUpdateState) => void) => () => void
  onBrowserShortcut?: (
    listener: (guestId: number, action: BrowserShortcutAction) => void,
  ) => () => void
  onZoomChange: (listener: (factor: number) => void) => () => void
  reportChatAttention?: (report: ChatAttentionReport) => void
  onOpenChat?: (listener: (chatId: string) => void) => () => void
  reportStartupMilestone?: (name: RendererStartupMilestone) => void
  edition?: unknown
  ownServerToken?: unknown
  ownServerListening?: () => Promise<void>
  isDesktop: true
}

export type RendererStartupMilestone =
  | 'module-loaded'
  | 'react-commit'
  | 'first-frame'
  | 'projects-requested'
  | 'projects-frame-parsed'
  | 'projects-validated'
  | 'projects-received'
  | 'projects-reconciled'
  | 'projects-ready'
  | 'catalog-ready'
  | 'requests-busy'
  | 'requests-idle'
  | 'notice-open'
  | 'notice-closed'

declare global {
  interface Window {
    harness?: Bridge
  }
}

export type ZoomAction = 'in' | 'out' | 'reset'
/** A Browser key pressed inside a Browser tab's page. Mirrors apps/desktop/src/browser-shortcuts.ts. */
export type BrowserShortcutAction =
  'back' | 'forward' | 'reload' | 'hardReload' | 'address' | 'close'
type AppTheme = 'light' | 'dark'
export type AppThemePreference = AppTheme | 'system'
export type NativeHapticPattern = 'alignment' | 'generic'
const NATIVE_MENU_ACTION_IDS = [
  'commandPalette',
  'settings',
  'keybindings',
  'toggleSidebar',
  'newChat',
  'searchSessions',
  'focusComposer',
  'interrupt',
  'previousChat',
  'nextChat',
  'toggleSessionPin',
  'archiveSession',
  'rollback',
  'switchProject',
  'newProject',
  'openPullRequests',
  'toggleTerminal',
  'toggleWorkspace',
  'toggleFastMode',
  'toggleDesignMode',
  'toggleIsolatedSession',
] as const satisfies readonly KeybindingId[]
export type NativeMenuAction = (typeof NATIVE_MENU_ACTION_IDS)[number]
/** An accelerator is a key press and follows the renderer's shortcut guards; a click does not. */
export type NativeMenuActionSource = 'menu' | 'accelerator'
type NativeMenuShortcuts = Record<NativeMenuAction, Shortcut | null>
export type AppUpdateState = {
  status:
    | 'unsupported'
    | 'idle'
    | 'checking'
    | 'downloading'
    | 'preparing'
    | 'current'
    | 'ready'
    | 'error'
  currentVersion: string
  version?: string
  progress?: number
  error?: string
}

export type AppUpdateWindowState = {
  version?: string
  status: string
  progress?: number
}

const bridge = window.harness
export const MAX_CACHED_ATTACHMENT_PREVIEWS = 128
const attachmentPreviews = new Map<string, PickedAttachment>()

function rememberAttachmentPreview(reference: string, attachment: PickedAttachment): void {
  // Signed preview URLs are cheap to recreate through the desktop bridge. Keep
  // the recent working set hot without retaining every attachment ever used.
  attachmentPreviews.delete(reference)
  attachmentPreviews.set(reference, attachment)
  while (attachmentPreviews.size > MAX_CACHED_ATTACHMENT_PREVIEWS) {
    const oldest = attachmentPreviews.keys().next().value
    if (oldest === undefined) break
    attachmentPreviews.delete(oldest)
  }
}

export const isDesktop = bridge?.isDesktop === true
export const isStartupBenchmark = bridge?.reportStartupMilestone !== undefined
export const canSavePastedFiles = bridge?.savePastedFile !== undefined
export const canCapturePreview = bridge?.capturePreview !== undefined
export const canRevealProjectFile = bridge?.revealProjectFile !== undefined
export const canDropProjectFolders = bridge?.droppedFolderPaths !== undefined
export const canPreviewViewedImages = bridge?.previewViewedImage !== undefined
/**
 * Which providers a packaged build's server offers: `release` the public set,
 * `dev` every one. Undefined in a browser or an unpackaged run, whose server
 * offers every provider unless a developer set otherwise.
 */
const edition = bridge?.edition
export const buildEdition = edition === 'release' || edition === 'dev' ? edition : undefined
/**
 * Set when the desktop started this window's server: the transport accepts no
 * other server on the port. Undefined in a browser or an unpackaged dev run.
 */
const token = bridge?.ownServerToken
export const ownServerToken = typeof token === 'string' && token ? token : undefined

/**
 * Settles once the server the desktop started for this window listens, or a
 * start attempt ended without that. Undefined when there is none to wait for.
 */
export function ownServerListening(): Promise<void> | undefined {
  return ownServerToken ? bridge?.ownServerListening?.() : undefined
}

export function reportStartupMilestone(name: RendererStartupMilestone): void {
  bridge?.reportStartupMilestone?.(name)
}

export function isMacOS(): boolean {
  return navigator.platform.startsWith('Mac')
}

export type BrowserPathPromptRequest = {
  title: string
  label: string
  placeholder: string
  action: string
}

type BrowserPathPromptHandler = (request: BrowserPathPromptRequest) => Promise<string | undefined>

let browserPathPrompt: BrowserPathPromptHandler | undefined

export function registerBrowserPathPrompt(handler: BrowserPathPromptHandler): () => void {
  browserPathPrompt = handler
  return () => {
    if (browserPathPrompt === handler) browserPathPrompt = undefined
  }
}

async function promptBrowserPath(
  request: BrowserPathPromptRequest,
  fallbackPrompt: string,
): Promise<string | undefined> {
  if (browserPathPrompt) {
    return (await browserPathPrompt(request))?.trim() || undefined
  }
  if (typeof window === 'undefined' || typeof window.prompt !== 'function') return undefined
  return window.prompt(fallbackPrompt)?.trim() || undefined
}

/** The menu item that shows a folder in the system's file manager, named as the system names it. */
export function openInFileManagerTitle(): string {
  return isMacOS() ? 'Open in Finder' : 'Open in Explorer'
}

export async function pickFolder(): Promise<string | undefined> {
  if (bridge) return bridge.pickFolder()
  return promptBrowserPath(
    {
      title: 'Add project folder',
      label: 'Folder path',
      placeholder: '/path/to/project',
      action: 'Add folder',
    },
    'Folder to work in',
  )
}

export async function droppedProjectFolderPaths(files: ArrayLike<File>): Promise<string[]> {
  try {
    return (await bridge?.droppedFolderPaths?.(Array.from(files))) ?? []
  } catch {
    return []
  }
}

export async function pickSkillFolder(): Promise<string | undefined> {
  if (bridge) return bridge.pickSkillFolder()
  return promptBrowserPath(
    {
      title: 'Add Agent Skill folder',
      label: 'Skill folder path',
      placeholder: '/path/to/skill',
      action: 'Add folder',
    },
    'Full path of an Agent Skill folder',
  )
}

export async function pickFiles(): Promise<PickedAttachment[]> {
  if (bridge) {
    const files = await bridge.pickFiles()
    const picked = files.map((file) =>
      typeof file === 'string'
        ? { path: file, name: attachmentName(file) }
        : parsePickedAttachment(file),
    )
    for (const attachment of picked) rememberAttachmentPreview(attachment.path, attachment)
    return picked
  }
  const typed = await promptBrowserPath(
    {
      title: 'Attach file',
      label: 'File path',
      placeholder: '/path/to/file',
      action: 'Attach',
    },
    'Full path of a file to attach',
  )
  return typed ? [{ path: typed, name: attachmentName(typed) }] : []
}

function attachmentName(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? filePath
}

function parsePickedAttachment(value: unknown): PickedAttachment {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('The native file picker returned invalid data.')
  }
  const attachment = value as Record<string, unknown>
  const path = attachment['path']
  const name = attachment['name']
  const mediaType = attachment['mediaType']
  const previewUrl = attachment['previewUrl']
  const thumbnailUrl = attachment['thumbnailUrl']
  if (
    typeof path !== 'string' ||
    typeof name !== 'string' ||
    (mediaType !== undefined && mediaType !== 'image' && mediaType !== 'video') ||
    (previewUrl !== undefined && typeof previewUrl !== 'string') ||
    (thumbnailUrl !== undefined && typeof thumbnailUrl !== 'string')
  ) {
    throw new Error('The native file picker returned invalid data.')
  }
  return {
    path,
    name,
    ...(mediaType === undefined ? {} : { mediaType }),
    ...(previewUrl === undefined ? {} : { previewUrl }),
    ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }),
  }
}

/** Marks the in-app browser tab an agent drives, so the desktop app drops its downloads. */
export function setAgentBrowserGuest(webContentsId: number, driven: boolean): Promise<void> {
  return bridge?.setAgentBrowserGuest?.(webContentsId, driven) ?? Promise.resolve()
}

/** Runs a script in the agent's own JavaScript world of a driven tab, out of the page's reach. */
export function agentBrowserIsolated(webContentsId: number, code: string): Promise<unknown> {
  const run = bridge?.agentBrowserIsolated
  return run ? run(webContentsId, code) : Promise.reject(new Error('Needs the desktop app'))
}

export function revealPath(path: string): Promise<void> {
  return bridge?.revealPath(path) ?? Promise.resolve()
}

export function revealProjectFile(path: string, projectPath: string): Promise<void> {
  return bridge?.revealProjectFile?.(path, projectPath) ?? Promise.resolve()
}

/**
 * The preview an image already has without a native round trip: inline image
 * data, or a preview resolved earlier in this session.
 */
export function knownViewedImagePreview(reference: string): PickedAttachment | undefined {
  if (/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-zA-Z0-9+/=\s]+$/.test(reference)) {
    return { path: reference, name: 'Attached image', mediaType: 'image', previewUrl: reference }
  }
  return attachmentPreviews.get(reference)
}

export async function previewViewedImage(reference: string): Promise<PickedAttachment | undefined> {
  const known = knownViewedImagePreview(reference)
  if (known) {
    if (attachmentPreviews.has(reference)) rememberAttachmentPreview(reference, known)
    return known
  }
  try {
    const direct = await bridge?.previewViewedImage?.(reference)
    const preview =
      direct ??
      (attachmentName(reference) === reference
        ? undefined
        : await bridge?.previewViewedImage?.(attachmentName(reference)))
    if (preview) rememberAttachmentPreview(reference, preview)
    return preview
  } catch {
    return undefined
  }
}

export async function savePastedFile(file: File): Promise<PickedAttachment | undefined> {
  if (!bridge) return undefined
  const saved = await bridge.savePastedFile({
    name: file.name,
    type: file.type,
    bytes: await file.arrayBuffer(),
  })
  const attachment =
    typeof saved === 'string'
      ? { path: saved, name: attachmentName(saved) }
      : parsePickedAttachment(saved)
  rememberAttachmentPreview(attachment.path, attachment)
  return attachment
}

export async function writeClipboardText(text: string): Promise<void> {
  if (bridge?.writeClipboardText) return bridge.writeClipboardText(text)
  if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable')
  await navigator.clipboard.writeText(text)
}

export function setAppZoom(action: ZoomAction): Promise<void> {
  return bridge?.setZoom(action) ?? Promise.resolve()
}

export function setDesktopTheme(preference: AppThemePreference): Promise<void> {
  return bridge?.setTheme(preference) ?? Promise.resolve()
}

/**
 * The colours the page paints where native window chrome meets it, as #rrggbb
 * (the caption as #00000000 while a window background shows through it).
 * The desktop shell colours the caption buttons with them and opens the next
 * launch in them. `seeThrough` is set while the page shows what is behind the
 * window; the shell then clears the window colour so the OS material shows.
 * Mirrors WindowChrome in apps/desktop/src/window-theme.ts.
 */
export type WindowChrome = {
  theme: 'light' | 'dark'
  background: string
  caption: string
  symbol: string
  seeThrough?: true
}

export function setDesktopWindowChrome(chrome: WindowChrome): Promise<void> {
  return bridge?.setWindowChrome?.(chrome) ?? Promise.resolve()
}

/**
 * What the OS can draw behind the desktop window: a Windows 11 backdrop
 * material, macOS vibrancy, or nothing (Windows 10, Linux, a browser).
 * Mirrors apps/desktop/src/window-material.ts.
 */
export type WindowMaterialSupport = 'material' | 'vibrancy' | 'none'

export async function desktopWindowMaterialSupport(): Promise<WindowMaterialSupport> {
  try {
    const support = await bridge?.getWindowMaterialSupport?.()
    return support === 'material' || support === 'vibrancy' ? support : 'none'
  } catch {
    return 'none'
  }
}

export function prepareNativeHaptics(): void {
  bridge?.prepareHaptics?.()
}

export function performNativeHaptic(pattern: NativeHapticPattern): void {
  bridge?.performHaptic?.(pattern)
}

/** Whether the shell can notify about chats while the window is away. */
export const canNotifyChats = bridge?.reportChatAttention !== undefined

/** The chats that are not at rest; the desktop shell decides what to notify. */
export function reportChatAttention(report: ChatAttentionReport): void {
  bridge?.reportChatAttention?.(report)
}

/** A chat notification was clicked. */
export function onOpenChatRequest(listener: (chatId: string) => void): () => void {
  return bridge?.onOpenChat?.(listener) ?? (() => undefined)
}

export function onAppZoomChange(listener: (factor: number) => void): () => void {
  return bridge?.onZoomChange(listener) ?? (() => undefined)
}

type BrowserShortcutListener = (guestId: number, action: BrowserShortcutAction) => void
const browserShortcutListeners = new Set<BrowserShortcutListener>()
let stopBrowserShortcuts: (() => void) | undefined

/**
 * Browser keys the desktop shell took from a focused Browser page. Every
 * Browser tab listens, so one native subscription fans out to all of them
 * instead of one IPC listener per tab.
 */
export function onBrowserShortcut(listener: BrowserShortcutListener): () => void {
  const subscribe = bridge?.onBrowserShortcut
  if (!subscribe) return () => undefined
  browserShortcutListeners.add(listener)
  stopBrowserShortcuts ??= subscribe((guestId, action) => {
    for (const current of browserShortcutListeners) current(guestId, action)
  })
  return () => {
    browserShortcutListeners.delete(listener)
    if (browserShortcutListeners.size) return
    stopBrowserShortcuts?.()
    stopBrowserShortcuts = undefined
  }
}

export function syncNativeMenuShortcuts(keybindings: Keybindings): void {
  const shortcuts = Object.fromEntries(
    NATIVE_MENU_ACTION_IDS.map((action) => [action, keybindings[action]]),
  ) as NativeMenuShortcuts
  bridge?.setMenuShortcuts?.(shortcuts)
}

export function onNativeMenuAction(
  listener: (action: NativeMenuAction, source: NativeMenuActionSource) => void,
): () => void {
  return bridge?.onMenuAction?.(listener) ?? (() => undefined)
}

/** Stops menu accelerators from firing while the page records a new shortcut. */
export function suspendNativeMenuShortcuts(suspended: boolean): void {
  bridge?.suspendMenuShortcuts?.(suspended)
}

export async function capturePreview(
  request: PreviewCaptureRequest,
): Promise<PreviewCaptureResult> {
  if (!bridge) {
    return { status: 'failed', requestId: request.requestId, error: 'Preview capture unavailable' }
  }
  try {
    return await bridge.capturePreview(request)
  } catch (error) {
    return {
      status: 'failed',
      requestId: request.requestId,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function cancelPreviewCapture(requestId: string): Promise<void> {
  await bridge?.cancelPreviewCapture?.(requestId)
}

export function openExternalUrl(url: string): Promise<void> {
  if (!url) return Promise.resolve()
  return bridge?.openExternal(url) ?? Promise.resolve()
}

export function localDiagnosticsEnabled(): Promise<boolean> {
  return bridge?.getDiagnosticsEnabled?.() ?? Promise.resolve(false)
}

export function setLocalDiagnosticsEnabled(enabled: boolean): Promise<boolean> {
  return bridge?.setDiagnosticsEnabled?.(enabled) ?? Promise.resolve(false)
}

export function openLocalDiagnostics(): Promise<boolean> {
  return bridge?.openDiagnostics?.() ?? Promise.resolve(false)
}

export const CRASH_AGENT_IDS = ['claude-code', 'codex', 'grok'] as const
export type CrashAgentId = (typeof CRASH_AGENT_IDS)[number]
export type CrashAgentAvailability = { id: CrashAgentId; installed: boolean }
type CrashDetails = { name: string; message: string; stack: string; componentStack: string }

export const canLaunchCrashAgent = bridge?.launchCrashAgent !== undefined

/** Unknown or missing answers count as installed: the launch itself reports a real failure. */
export async function crashAgents(): Promise<CrashAgentAvailability[]> {
  const reported = await bridge?.crashAgents?.().catch(() => undefined)
  const installed = new Map<unknown, unknown>(
    Array.isArray(reported)
      ? reported.map((entry: { id?: unknown; installed?: unknown }) => [
          entry?.id,
          entry?.installed,
        ])
      : [],
  )
  return CRASH_AGENT_IDS.map((id) => ({ id, installed: installed.get(id) !== false }))
}

export function launchCrashAgent(
  agent: CrashAgentId,
  cause: unknown,
  componentStack: string,
): Promise<void> {
  if (!bridge?.launchCrashAgent) return Promise.reject(new Error('No desktop bridge'))
  const error = cause instanceof Error ? cause : undefined
  return bridge.launchCrashAgent(agent, {
    name: error?.name ?? '',
    message: error ? error.message : String(cause),
    stack: error?.stack ?? '',
    componentStack,
  })
}

/**
 * Chromium raises this when a resize observer's callback resizes an observed element, and
 * delivers that change a frame later. The transcript's row measurement grows the list under
 * another observer on every streamed answer, which filled the diagnostics log with this line.
 */
const RESIZE_OBSERVER_LOOP =
  /^ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/

export function reportRendererError(cause: unknown): void {
  if (typeof cause === 'string' && RESIZE_OBSERVER_LOOP.test(cause)) return
  const message = cause instanceof Error ? cause.stack || cause.message : String(cause)
  bridge?.reportRendererError?.(message.slice(0, 4_000))
}

const unsupportedUpdate: AppUpdateState = {
  status: 'unsupported',
  currentVersion: 'pre-release',
}

function nativeAppUpdateState(): Promise<AppUpdateState> {
  return bridge?.getUpdateState?.() ?? Promise.resolve(unsupportedUpdate)
}

// A Debug simulation stands in for the native updater until it is stopped or
// the window restarts, so every update surface follows the fake release.
export function appUpdateState(): Promise<AppUpdateState> {
  const simulated = simulatedAppUpdate()
  return simulated ? Promise.resolve(simulated) : nativeAppUpdateState()
}

export function checkForAppUpdates(): Promise<AppUpdateState> {
  if (simulatedAppUpdate()) return checkSimulatedAppUpdate()
  return bridge?.checkForUpdates?.() ?? Promise.resolve(unsupportedUpdate)
}

export function installAppUpdate(): Promise<boolean> {
  const simulated = simulatedAppUpdate()
  if (simulated) {
    // A reload is the renderer's half of a restart; nothing was installed.
    if (simulated.status === 'ready') window.location.reload()
    return Promise.resolve(simulated.status === 'ready')
  }
  return bridge?.installUpdate?.() ?? Promise.resolve(false)
}

let reportedRunningAgents: number | undefined

/**
 * Chats with a running turn, for the desktop shell: a quit that begins while
 * any runs leaves a ready update for later. Sent only when the count changes.
 */
export function reportRunningAgents(count: number): void {
  if (count === reportedRunningAgents) return
  reportedRunningAgents = count
  bridge?.reportRunningAgents?.(count)
}

/** How often a page with working chats repeats their count to the desktop shell. */
export const WORKING_AGENTS_REPEAT_MS = 5 * 60_000

let reportedWorkingAgents: number | undefined
let workingAgentsRepeat: ReturnType<typeof setInterval> | undefined

/**
 * Chats whose agent is at work, for the desktop shell's sleep block. Sent when
 * the count changes, and repeated while it is above zero: the shell releases a
 * block that no report has renewed for a long time, which must only happen to
 * a page that stopped reporting, not to one long turn.
 */
export function reportWorkingAgents(count: number): void {
  if (count === reportedWorkingAgents) return
  reportedWorkingAgents = count
  const report = bridge?.reportWorkingAgents
  if (!report) return
  report(count)
  clearInterval(workingAgentsRepeat)
  workingAgentsRepeat =
    count > 0 ? setInterval(() => report(count), WORKING_AGENTS_REPEAT_MS) : undefined
}

export function onAppUpdateState(listener: (state: AppUpdateState) => void): () => void {
  const offNative =
    bridge?.onUpdateState?.((state) => {
      if (!simulatedAppUpdate()) listener(state)
    }) ?? (() => undefined)
  const offSimulated = onSimulatedAppUpdate((state) => {
    if (state) {
      listener(state)
      return
    }
    void nativeAppUpdateState()
      .then((native) => {
        if (!simulatedAppUpdate()) listener(native)
      })
      .catch(() => {})
  })
  return () => {
    offNative()
    offSimulated()
  }
}

export function setAppUpdateWindow(state: AppUpdateWindowState | null): void {
  bridge?.setUpdateWindow?.(state)
}

let simulationWindowBound = false
function bindSimulationUpdateWindow(): void {
  if (simulationWindowBound || !bridge?.setUpdateWindow) return
  simulationWindowBound = true
  onSimulatedAppUpdate((state) => {
    if (!state) {
      setAppUpdateWindow(null)
      return
    }
    if (state.status === 'checking') {
      setAppUpdateWindow({ status: 'Checking for updates…' })
    } else if (state.status === 'downloading') {
      setAppUpdateWindow({
        ...(state.version ? { version: state.version } : {}),
        status: 'Downloading update…',
        ...(state.progress !== undefined
          ? { progress: Math.max(4, Math.min(70, Math.round(state.progress * 0.7))) }
          : {}),
      })
    } else if (state.status === 'preparing') {
      setAppUpdateWindow({
        ...(state.version ? { version: state.version } : {}),
        status: 'Preparing update…',
        progress: 76,
      })
    } else {
      setAppUpdateWindow(null)
    }
  })
}

export async function simulateAppUpdate(scenario: AppUpdateSimulation): Promise<AppUpdateState> {
  bindSimulationUpdateWindow()
  const { currentVersion } = simulatedAppUpdate() ?? (await nativeAppUpdateState())
  return startAppUpdateSimulation(scenario, currentVersion)
}
