/**
 * The desktop shell's own bridge, `window.harness` (apps/desktop/src/preload.ts), as this
 * interface uses it: typed, and every call optional, so the page runs the same in a plain
 * browser (where there is no bridge) and in a build whose shell lacks a call (it's then
 * simply not made). The designer's bridge, `window.yolren`, is host.ts's.
 *
 * Read through a local type rather than a global declaration: the engine loads the classic
 * client's bridge module, which declares `window.harness` with its own type.
 */

/** The app updater's state, as the shell reports it (apps/desktop/src/app-updater.ts). */
export type UpdateState = {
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
  /** With `ready`: this version was being installed when the app last ended, and is not here. */
  installFailed?: boolean
}

/** What a chat is doing, as the shell's notifications care (apps/desktop/src/chat-attention.ts). */
export type ReportedChatState = 'working' | 'approval' | 'input' | 'failed'
export type ReportedChat = {
  id: string
  title: string
  state: ReportedChatState
  /** Muted: it counts on the badge, and the taskbar doesn't flash for it. */
  muted?: true
}
/** Which chats the shell notifies about: none, those that need you, or also those that end;
    or none while it still badges the icon (the page shows its own notifications). */
export type ChatNotificationMode = 'off' | 'needs-you' | 'needs-you-or-finished' | 'badge-only'
export type ChatAttentionReport = { mode: ChatNotificationMode; chats: ReportedChat[] }

type Off = () => void

/** The calls this interface makes, each one possibly missing. */
export type ShellBridge = {
  isDesktop?: true
  /** A packaged test build stays on its installed commit. */
  testBuild?: true
  /** The app kept crashing with the last chat open: this page starts without it. */
  crashedRepeatedly?: boolean
  /** The server kept crashing while this page was up. */
  onCrashedRepeatedly?: (listener: () => void) => Off
  getUpdateState?: () => Promise<UpdateState>
  checkForUpdates?: () => Promise<UpdateState>
  installUpdate?: () => Promise<boolean>
  onUpdateState?: (listener: (state: UpdateState) => void) => Off
  /** Chats with a turn under way: a quit that begins while any runs installs no update. */
  reportRunningAgents?: (count: number) => void
  /** Chats whose agent works: the computer stays awake while above zero. */
  reportWorkingAgents?: (count: number) => void
  /** The chats that aren't at rest: the shell decides what to notify and badges the icon. */
  reportChatAttention?: (report: ChatAttentionReport) => void
  /** A chat's notification was pressed. */
  onOpenChat?: (listener: (chatId: string) => void) => Off
  /** The shell's key that stops computer use was pressed. */
  onStopComputerUse?: (listener: () => void) => Off
  /** What belongs in the Mac's menu bar now (features/menubar/bar.ts). */
  setMenuBar?: (bar: Record<string, unknown[]>) => void
  /** A row of it was picked, by its id. */
  onMenuPick?: (listener: (id: string) => void) => Off
  /** Asks on the window's own sheet; true when the person said yes. */
  askOnSheet?: (question: { message: string; detail: string; verb: string }) => Promise<boolean>
  /** Whether the shell keeps its local diagnostics log (apps/desktop/src/local-diagnostics.ts). */
  getDiagnosticsEnabled?: () => Promise<boolean>
  /** Turns the log on or off; answers what holds now. */
  setDiagnosticsEnabled?: (enabled: boolean) => Promise<boolean>
  /** Opens the log's folder in the system's file manager; false when it could not. */
  openDiagnostics?: () => Promise<boolean>
  /** Opens the folder the open-source licences ship in, with their notices picked out; false
      when they are not there (apps/desktop/src/licence-notices.ts). */
  openLicences?: () => Promise<boolean>
  /** Puts the first start's steps in a small window of their own, in place of this one; false
      where the shell has none (Windows, Linux, a full screen): they come up in this window. */
  openSetup?: () => Promise<boolean>
  /** No steps are due: a first launch, which waits to hear it, shows this window now. */
  noSetup?: () => void
  /** The steps are through: their window becomes the main one. */
  finishSetup?: () => void
  /** The steps' window was closed before its end. */
  onSetupClosed?: (listener: () => void) => Off
}

/** The bridge, if this page runs in the desktop app. */
export function shellBridge(): ShellBridge | undefined {
  const bridge: unknown = (globalThis as { harness?: unknown }).harness
  return typeof bridge === 'object' && bridge !== null ? (bridge as ShellBridge) : undefined
}

/** In the desktop app (its shell is there to tell), not a plain browser. */
export const inDesktop = (): boolean => shellBridge()?.isDesktop === true
