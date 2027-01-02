import { redactUserText } from './feedback-redact.js'
import { checkPhonePaths, PhoneRequests } from './phone-guards.js'
import { personMethods, type phonePolicy } from './phone-policy.js'
import { GitHubSettings } from './github-settings.js'
import { QueueImages } from './queue-images.js'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { PROVIDER_CAPABILITIES } from './provider-capabilities.js'
import {
  PhoneLogins,
  activeComposerChoice,
  keepComposerChoices,
  onActiveAccount,
  agentMethods,
  offeredHome,
  onlyProvider,
  openLoginPage,
  settingsResult,
} from './agent-settings.js'
import { PushAlerts } from './push-alerts.js'
import { WebSocketServer } from 'ws'
import {
  type DomainEvent,
  DEFAULT_ACCOUNT_ID,
  ErrorCode,
  methods,
  PROTOCOL_VERSION,
  type DataOf,
  type MethodName,
  type ProviderHistorySource,
  type ProviderId,
  type ProviderStatus,
  type ThreadSettings,
  PRODUCT_NAME,
} from '@harness/contracts'
import { applyDesktopPath } from '@harness/proc/desktop-path'
import { commandEnvironment, invalidateCommandCache } from '@harness/proc/cli'
import { disableOwnedProcessTracking, enableOwnedProcessTracking } from '@harness/proc/kill'
import { refreshLoginPath } from '@harness/proc/login-path'
import { cliProbe, invalidateCliProbes } from './cli-probe.js'
import { agentHistoryHome, historyHome } from './signed-out-start.js'
import {
  restoreProviderExecutablePaths,
  selectedProviderShellCommand,
  updateProviderExecutablePath,
} from './provider-executable-paths.js'
import { agentsOnNewPath, newAgents } from './agents-on-new-path.js'
import { AnswerBook } from './answer-book.js'
import { endLeftOverAgents, leftOverAgentsEnded } from './left-over-agents.js'
import { stopModelListings } from './runtime-loader.js'
import { readWorkspaceDiff, StaleDiffSnapshotError } from './diff-review.js'
import { Orchestrator, resolveWorkspacePath, type LifecycleScheduleHint } from './orchestrator.js'
import { OwnBrowser } from './own-browser.js'
import { defaultSkillsRoot } from './default-skills.js'
import { checkForUpdates } from './update-check.js'
import type { FeedbackConfig } from './feedback-config.js'
import { FeedbackService, providerVersionLabel } from './feedback.js'
import { PushBus } from './push-bus.js'
import { removalNote, stopPhoneWork } from './phone-work.js'
import { TerminalViews } from './terminal-views.js'
import { projectScripts } from './terminal-scripts.js'
import { storeLocation } from './data-location.js'
import { acquireDataLease } from './data-lease.js'
import { AppCommandCoordinator } from './app-commands.js'
import { Pings } from './pings.js'
import { BrowserCommandCoordinator } from './browser-commands.js'
import { limitWindowFull } from './limit-reset.js'
import { ComputerUseAllowRefusedError, type ApprovalClient } from './computer-use/broker.js'
import { AgentToolError } from './agent-tools-mcp.js'
import { AppAskRefusedError } from './app-asks.js'
import { handleScheduleHook } from './schedule-hooks.js'
import { FleetTools } from './fleet-tools.js'
import { FleetService } from './fleet.js'
import { executeDeviceRecipe } from './device-execute.js'
import { ScheduleTools } from './schedule-tools.js'
import { chatChangedBy } from './computer-use/chat-changes.js'
import { appProcessIds, WindowsComputerDriver } from './computer-use/windows-driver.js'
import { DesktopIndicator, type IndicatorNotice } from './computer-use/indicator.js'
import { DesktopTerminals, type EndTerminals } from './desktop-terminals.js'
import { PreviewCaptureCoordinator } from './preview-capture.js'
import type { CheckoutPullRequests } from './checkout-pull-request.js'
import type { PullRequestService } from './pull-requests.js'
import { sourceAccount } from './account-directory.js'
import { ProviderAccounts } from './provider-accounts.js'
import { providerOffered } from './provider-edition.js'
import { DEFAULT_PORT } from './server-config.js'
import { Store } from './store.js'
import { createProjectFolderWatch } from './project-folders.js'
import { createProjectListProjector, type ProjectListState } from './project-list.js'
import { browseFolders } from './project-browser.js'
import {
  createChatFolder,
  isBorrowedChatFolder,
  isChatFolder,
  removeEmptyChatFolder,
  repositoryCandidates,
} from './chat-folder.js'
import { chatFoldersRoot } from './product-paths.js'
import {
  DEFAULT_PHONE_PORT,
  PHONE_METHODS,
  PhoneAccess,
  phoneAccessAvailable,
  type PhoneLinkSocket,
} from './phone-access.js'
import { phoneSnapshot } from './phone-transport.js'
import { retirePhoneHeaders, savePhoneServer, switchedOn } from './settings-phone.js'
import { inventoryId, phoneResult } from './push-alerts-phone.js'
import {
  readCredential,
  writeCredential,
  optionalCredential,
  eraseCredential,
} from './credentials.js'
import type { PushSocket } from './push-bus.js'
import { showsImage } from './markdown-images.js'
import { staysOnThisComputer } from '@harness/proc/network-links'
import {
  imageFileName,
  KeptAttachments,
  readAttachment,
  temporaryAttachments,
} from './uploaded-attachment.js'
import type { UsageHistoryService } from './usage-history.js'
import { voiceMessageFile } from './voice-message.js'
import { commitParts } from './commit-parts.js'
import { usageSummaryWithLimits } from './usage-summary.js'
import { workspaceBranches, readWorkspace } from './workspace.js'
import {
  commitCheckout,
  commitFiles,
  createCheckoutBranch,
  pushCheckout,
  checkHead,
  type ExpectedCheckout,
  runGitCommand,
  stoppable,
  stopWrites,
  undoCommit,
} from './workspace-git.js'
import { lastTurnFailure, lastTurnState, RunGroups, runGroupsEnabled } from './run-groups.js'
import { LifecycleScheduler } from './lifecycle-scheduler.js'
import { SavedPrompts } from './saved-prompts.js'
import {
  localTimeZone,
  projectUnavailable,
  SCHEDULE_WRITES,
  ScheduleBook,
  ScheduleWindowOnlyError,
  startScheduledRun,
  sendScheduledPrompt,
  type ScheduledRunServer,
  type StepEnd,
} from './schedules.js'
import { parseFrequentMethodParams, parseRequestEnvelope } from './request-envelope.js'
import { createHistoryResponseProjector } from './history-response.js'
import { InvalidHistoryCursorError, type HistoryPage } from './history-page.js'
import {
  createSerializedResultCache,
  SerializedResult,
  serializeSuccessResponse,
} from './response-serializer.js'
import { createProjectListRevisions } from './project-list-changes.js'
import { ChatImportService } from './chat-import.js'
import { createT3CodeReader } from './chat-import-t3.js'
import { SimulatorService } from './simulator/service.js'
import { createSimulatorHubProxy } from './simulator/proxy.js'
import {
  SIMULATOR_AGENT_INSTRUCTIONS,
  SIMULATOR_MCP_SERVER_ID,
  SimulatorMcpServer,
} from './simulator/mcp.js'
import { unlistCheckoutProjects } from './checkout-owner.js'
import { ContextBook } from './contexts.js'
import { FolderBook } from './folders.js'
import { MemoryBook } from './memories.js'
import {
  addProjectFolder,
  ProjectFolders,
  ProviderHistory,
  withOpenTurn,
} from './provider-history.js'
import { createThemeTools } from './theme-tools.js'
import { ThemeLibrary } from './themes.js'
import { HistoryRefreshSchedule } from './history-refresh-schedule.js'
import { portError } from './keep-serving.js'
import { LoopGuard } from './loop-guard.js'
import type { Doing } from './pulse.js'
import { retryableLazy } from './retryable-lazy.js'
import { StartWork } from './start-work.js'
import { STREAM_QUIET_BACKGROUND_WAIT_MS, StreamQuiet } from './stream-quiet.js'

const SERVER_VERSION = '0.0.0'
const DEFAULT_RENDERER_ORIGIN = 'http://127.0.0.1:5184'
/** When no client has asked for its projects by then, background work starts anyway. */
const BACKGROUND_WORK_DELAY_MS = 1_500
/** How long a chat that has its saved turns waits for newer ones before it is shown. */
const HISTORY_READ_WAIT_MS = 250
/** The same for an agent that is brought back while its next prompt is being written. */
const PREPARE_READ_WAIT_MS = 2_000
/** Between the slices of work on chats nobody has open. */
const HISTORY_INDEX_PAUSE_MS = 20
/** The turns a client gets that missed more than one answer holds. */
const RESET_PAGE_TURNS = 30
/** The same when the desktop started this server: its window comes, late on a busy computer. */
const WINDOW_WAIT_MS = 60_000
/** Without a request for this long, a window that has its project list has what it shows. */
const WINDOW_SERVED_MS = 400
/** The longest background work waits for that. */
const WINDOW_SERVED_WAIT_MS = 10_000
/** The longest a first look for agents waits for the chat the window opens. */
const OPENING_CHAT_WAIT_MS = 1_000
/**
 * The newest items a native sub-agent transcript reply carries. Its detail asks again
 * every few seconds while the agent runs, and one agent can save thousands of steps.
 */
const SUBAGENT_TRANSCRIPT_ITEMS = 400
/**
 * Reads of provider state that may load an adapter or start a vendor CLI on
 * first use. The desktop's Node (24) loads and compiles an imported module
 * graph synchronously inside `import()`, so the first of these held the event
 * loop for 0.2 to 0.6 s while the renderer's first batch was handled, and the
 * store reads behind it in that batch (the project list among them) waited as
 * long. They start one turn later, once the replies to the rest of their batch
 * went out. None of them changes what a store read answers.
 */
const PROVIDER_READS: ReadonlySet<MethodName> = new Set<MethodName>([
  'acp.agents',
  'auth.status',
  'commands.list',
  'mcp.list',
  'models.list',
  'providers.list',
  'providers.updates',
  'skills.list',
  'usage.history',
  'usage.summary',
  'voice.status',
])
/**
 * Requests that change the project or chat list in a way no other push
 * carries. Every client hears `projects.changed` after one succeeds, so a chat
 * started on a phone shows up on the desktop and the other way round.
 */
const LIST_CHANGES: ReadonlySet<MethodName> = new Set<MethodName>([
  'thread.start',
  'thread.rename',
  'thread.pin',
  'thread.delete',
  'thread.changeProvider',
  'projects.add',
  'projects.createChatFolder',
  'projects.pin',
  'projects.rename',
  'projects.remove',
])
/** What the log calls it when the server was held by it (loop-guard.ts). */
const READING_SAVED_CHATS = 'reading saved chats'
/** A connection the server answers: a renderer's WebSocket or a paired phone's link. */
type ClientSocket = PushSocket

export function sideViewScope(requestId: string): string | undefined {
  return /^(side-view:[\w-]+)\/\d+$/.exec(requestId)?.[1]
}

/** The view a reconnected window re-attaches. Such a request never starts a Side chat. */
export function sideReclaimScope(requestId: string): string | undefined {
  const view = /^side-reclaim:([\w-]+)\/\d+$/.exec(requestId)?.[1]
  return view ? `side-view:${view}` : undefined
}
/** The name a window gave the chat it starts, by which a Stop calls the start off: the chat has
    no id of the server's yet. */
export function startedChat(requestId: string): string | undefined {
  return /^(.+)\/\d+$/.exec(requestId)?.[1]
}

/** What `start` gives, or a refusal as soon as it is called off; what it began then ends itself. */
function unlessCalledOff<Started>(start: Promise<Started>, off: AbortSignal): Promise<Started> {
  return new Promise((resolve, reject) => {
    const stopped = () => reject(new Error('turn cancelled while resuming'))
    off.addEventListener('abort', stopped, { once: true })
    start.then(resolve, reject).finally(() => off.removeEventListener('abort', stopped))
  })
}
export { DEFAULT_PORT } from './server-config.js'

const startupStartedAt = Number(process.env['HARNESS_STARTUP_STARTED_AT'])
const startupMilestones = new Set<string>()

function reportStartupMilestone(name: string): void {
  if (!Number.isFinite(startupStartedAt) || startupStartedAt <= 0 || startupMilestones.has(name)) {
    return
  }
  startupMilestones.add(name)
  console.log(`[startup] ${name} ${Date.now() - startupStartedAt}ms`)
}

/**
 * The local core server. Owns all state; clients are thin renderers.
 *
 * Every inbound payload is validated against the declared method schema before
 * it reaches any logic, and the failure is reported as structured data rather
 * than a stack trace — "invalid message" in a log tells you nothing at 2am.
 */
export const LIMIT_RESET_WINDOW_ONLY =
  'A limit reset can be opened and answered only in the app’s own window.'

export const UNTIL_WINDOW_ONLY =
  'A chat can be set to work by itself only in the app or on a paired phone.'

export const TURN_CHECK_WINDOW_ONLY =
  'Changes can be checked by another agent only from the app or a paired phone.'

export const BACKGROUND_TASK_STOP_WINDOW_ONLY =
  'A background task can be stopped only in the app or on a paired phone.'

/** The terminal a `terminal.input` request names, before its parameters are checked. */
function terminalIdOf(params: unknown): string {
  const value =
    typeof params === 'object' && params !== null
      ? (params as { terminalId?: unknown }).terminalId
      : undefined
  return typeof value === 'string' ? value : ''
}

export function startServer(
  options: {
    port?: number
    host?: string
    accessToken?: string | undefined
    /**
     * Set by the desktop for the server it owns, and removed from the
     * environment by the entry point: only its own window is admitted.
     */
    instanceToken?: string | undefined
    fleetWindowToken?: string | undefined
    deviceWorker?: boolean
    rendererOrigin?: string
    /** Resolved by the entry point, which also removes it from the environment. */
    feedback?: FeedbackConfig
    /**
     * The person did not end the server before this one: it ended by itself, with the computer or
     * for an update, never by a quit. The chats that were cut off go on by themselves.
     */
    afterCrash?: boolean
    /**
     * Sends to the desktop process over its private channel (the utility process's parent
     * port, or Node IPC); only a server the desktop app started has one.
     */
    toDesktop?: (notice: IndicatorNotice | EndTerminals) => void
  } = {},
) {
  applyDesktopPath()
  const port = options.port ?? DEFAULT_PORT
  const host = options.host ?? '127.0.0.1'
  const rendererOrigin =
    options.rendererOrigin ?? process.env['HARNESS_RENDERER_ORIGIN'] ?? DEFAULT_RENDERER_ORIGIN
  assertSafeBind(host, options.accessToken)
  const databasePath = storeLocation()
  const releaseDataLease = acquireDataLease(databasePath)
  const ownedProcessRoot = databasePath === ':memory:' ? undefined : path.dirname(databasePath)
  let store: Store
  try {
    if (ownedProcessRoot) {
      // Ends this database's verified orphan sessions; a chat that starts or resumes waits for it.
      endLeftOverAgents(ownedProcessRoot)
      enableOwnedProcessTracking(ownedProcessRoot)
    }
    store = new Store(databasePath)
  } catch (error) {
    if (ownedProcessRoot) disableOwnedProcessTracking()
    releaseDataLease()
    throw error
  }
  try {
    // Only after the clean-ups of old rows emptied most of a large file: takes seconds, once.
    if (store.reclaimUnusedSpace()) console.log('[server] gave unused database space back')
  } catch (error) {
    // A disk without room for the rewrite keeps the larger file.
    console.error(`[server] giving database space back failed: ${messageOf(error)}`)
  }
  restoreProviderExecutablePaths(store)
  const ownWindow = options.instanceToken ? instanceProtocol(options.instanceToken) : undefined
  const deviceWindow =
    ownWindow ?? (options.fleetWindowToken ? instanceProtocol(options.fleetWindowToken) : undefined)
  const toDesktop = options.toDesktop
  const computerIndicator = toDesktop ? new DesktopIndicator(toDesktop) : undefined
  const desktopTerminals = toDesktop ? new DesktopTerminals(toDesktop) : undefined
  let httpServer: ReturnType<typeof createServer>
  let wss: WebSocketServer
  let handleHttpRequest: (req: IncomingMessage, res: ServerResponse) => Promise<void> = async (
    _req,
    res,
  ) => {
    res.writeHead(404).end('Not Found')
  }
  try {
    httpServer = createServer((req, res) => {
      void handleHttpRequest(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500).end('Internal Server Error')
        else res.destroy()
      })
    })
    wss = new WebSocketServer({
      noServer: true,
      // Another window's handshake still completes, so it hears why it is closed.
      ...(deviceWindow
        ? {
            handleProtocols: (offered: Set<string>) =>
              offered.has(deviceWindow) ? deviceWindow : (offered.values().next().value ?? false),
          }
        : {}),
    })
    // Preserve listener event and address contracts on `wss` for callers and tests.
    Object.defineProperty(wss, 'address', { value: () => httpServer.address() })
    httpServer.on('listening', () => wss.emit('listening'))
    httpServer.on('error', (error) => wss.emit('error', error))
    httpServer.listen(port, host)
  } catch (error) {
    try {
      store.close()
    } finally {
      if (ownedProcessRoot) disableOwnedProcessTracking()
      releaseDataLease()
    }
    throw error
  }
  const boundPort = () => {
    const address = httpServer.address()
    return address && typeof address !== 'string' ? address.port : port
  }
  const push = new PushBus<ClientSocket>()
  const simulatorDataRoot =
    databasePath === ':memory:'
      ? path.join(os.tmpdir(), 'tastecode-simulator-memory')
      : path.dirname(databasePath)
  const simulator = new SimulatorService({
    dataRoot: simulatorDataRoot,
    settings: {
      read: () => store.simulatorSettings(),
      write: (value) => store.setSimulatorSettings(value),
    },
    serverOrigin: () => ({
      httpOrigin: `http://${host}:${boundPort()}`,
      wsOrigin: `ws://${host}:${boundPort()}`,
    }),
    onStateChanged: (state) => push.broadcast('simulator.changed', state),
    onOpened: (event) => push.broadcast('simulator.opened', event),
    onLog: (line) => console.log(`[simulator] ${line}`),
  })
  const simulatorProxy = createSimulatorHubProxy({
    simulator,
    allowedOrigin: (origin) => allowedOrigin(origin, options.accessToken, rendererOrigin),
  })
  const simulatorMcp = new SimulatorMcpServer(simulator, () => `http://${host}:${boundPort()}`)
  /** Set once the schedules are read; until then no address starts one. */
  let callScheduleHook: ScheduleBook['webhook'] = () => 'unknown'
  handleHttpRequest = async (req, res) => {
    if (
      await handleScheduleHook(req, res, (id, secret, body) => {
        if (options.deviceWorker) return 'unknown'
        if (!id.startsWith('fleet-')) return callScheduleHook(id, secret, body)
        if (req.socket.remoteAddress !== '127.0.0.1') return 'refused'
        return fleet?.webhook(id.slice(6), secret, body) ?? 'unknown'
      })
    )
      return
    if (await simulatorMcp.handleHttp(req, res)) return
    if (await simulatorProxy.handleHttp(req, res)) return
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found')
  }
  httpServer.on('upgrade', (request, socket, head) => {
    if (simulatorProxy.handleUpgrade(request, socket, head)) return
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request)
    })
  })
  const accounts = new ProviderAccounts(store, {
    root: path.join(path.dirname(databasePath), 'accounts'),
    onChanged: (provider) => push.broadcast('accounts.changed', { provider }),
  })

  // Install, update and sign-in terminals can add, replace or update a CLI.
  const phoneLogins = new PhoneLogins()
  const setupTerminals = new Set<string>()
  const setupTerminal = (terminalId: string) => {
    setupTerminals.add(terminalId)
    return terminalId
  }
  // Loaded when first asked for, so that the server listens without it. The launch scan
  // answers from what the last launch read while it reads again.
  const providerService = retryableLazy(async () => {
    const providers = await import('./providers.js')
    providers.keepScanIn({
      versions: {
        read: () => store.cliVersionSnapshot(),
        write: (value) => store.setCliVersionSnapshot(value),
      },
      signIns: {
        read: () => store.installSignInSnapshot(),
        write: (value) => store.setInstallSignInSnapshot(value),
      },
    })
    return providers
  })
  let updatesService: Promise<import('./provider-updates.js').ProviderUpdateService> | undefined
  const providerUpdates = () =>
    (updatesService ??= import('./provider-updates.js').then(
      ({ ProviderUpdateService }) => new ProviderUpdateService(),
    ))
  const previewCapture = new PreviewCaptureCoordinator<ClientSocket>(
    (socket, request) => push.send(socket, 'preview.captureRequested', request),
    35_000,
    (socket, requestId) => push.send(socket, 'preview.captureCancelled', { requestId }),
  )
  // Agent browser commands go only to a window that declared browserTools and shows the chat.
  const browserCommands = new BrowserCommandCoordinator<ClientSocket>(
    (socket, command) => push.send(socket, 'browser.command', command),
    (socket, commandId) => push.send(socket, 'browser.commandCancelled', { commandId }),
  )
  // The agent tools app_read and app_change: the window that shows the chat, else any window.
  const appCommands = new AppCommandCoordinator<ClientSocket>((socket, command) =>
    push.send(socket, 'app.command', command),
  )
  // An agent calls its person: the app's own tool ping_user, or one of the agent's own.
  const pings = new Pings((threadId, ping) => appCommands.ping(threadId, ping))

  // A port clash is the most likely startup failure — a previous run that did
  // not shut down cleanly. An unhandled 'error' event crashes the process with
  // a stack trace that tells the user nothing.
  wss.on('error', (error: NodeJS.ErrnoException) => {
    console.error(portError(error, port, httpServer.listening))
    if (!httpServer.listening) process.exit(1)
  })

  reportStartupMilestone('server-store-ready')
  // Chats TasteCode ran a turn in that ended before the history service existed, a restart
  // first: their saved sessions may still show that turn as under way.
  const ownTurnsBeforeHistory = new Set<string>(store.recoverInterruptedThreads())
  const cutOff = [...ownTurnsBeforeHistory]
  let ownTurnEnded = (threadId: string) => {
    ownTurnsBeforeHistory.add(threadId)
  }
  reportStartupMilestone('server-recovery-ready')
  let pullRequests: Promise<PullRequestService> | undefined
  const pullRequestService = () =>
    (pullRequests ??= import('./pull-requests.js').then(
      ({ PullRequestService }) => new PullRequestService(),
    ))
  let checkoutPullRequests: Promise<CheckoutPullRequests> | undefined
  const checkoutPullRequestService = () =>
    (checkoutPullRequests ??= Promise.all([
      pullRequestService(),
      import('./checkout-pull-request.js'),
    ]).then(
      ([service, { CheckoutPullRequests }]) =>
        new CheckoutPullRequests({ account: (refresh) => service.account(refresh) }),
    ))
  /** The checkout's pull request may have changed on GitHub. */
  const checkoutChanged = (checkout: string) => {
    void checkoutPullRequests?.then(
      (service) => service.invalidateCheckout(checkout),
      () => {},
    )
  }
  /** A finished turn may have pushed or opened a pull request from its checkout. */
  const turnEndedInCheckout = (threadId: string) => {
    if (!checkoutPullRequests) return
    const thread = store.thread(threadId)
    if (!thread) return
    checkoutChanged(resolveWorkspacePath(thread.worktreePath ?? thread.projectPath))
  }
  let notifyLifecycleScheduleChanged: (hint?: LifecycleScheduleHint) => void = () => {}
  // Both belong to the schedules, which are read further down.
  let noteScheduledTurn: (threadId: string, event: DomainEvent) => void = () => {}
  let fleetTools: FleetTools | undefined
  const readyFleetTools = () => {
    if (!fleetTools) throw new AgentToolError('Devices are not ready yet.')
    return fleetTools
  }
  let scheduleTools: () => ScheduleTools = () => {
    throw new AgentToolError('Schedules are not ready yet. Try again shortly.')
  }
  let usageHistory: Promise<UsageHistoryService> | undefined
  let usageHistoryClosing = false
  const usageHistoryService = () =>
    (usageHistory ??= import('./usage-history.js').then(({ UsageHistoryService }) => {
      const service = new UsageHistoryService({
        cacheFile: path.join(path.dirname(databasePath), 'usage-history.json'),
        // Every other provider account keeps its history in its own folder.
        accountHomes: () => {
          const { accounts: listed } = accounts.list()
          return listed.flatMap(({ provider, id, home }) =>
            home === undefined || id === DEFAULT_ACCOUNT_ID
              ? []
              : [{ provider, accountId: id, home }],
          )
        },
        harnessUsage: (archived) => store.usageEvents(archived),
        harnessUsageRevision: () => store.usageRevision(),
      })
      if (usageHistoryClosing) service.dispose()
      else void service.startBackgroundRefresh()
      return service
    }))
  // Read and watched from the first ask on (ThemeLibrary): a start pays nothing for it.
  const themes = new ThemeLibrary({
    folder: path.join(simulatorDataRoot, 'themes'),
    changed: (change) => push.broadcast('themes.changed', change),
  })
  const streamQuiet = new StreamQuiet()
  cliProbe.waitBeforeReads(() => streamQuiet.whenQuiet(STREAM_QUIET_BACKGROUND_WAIT_MS))
  // The database's messages name these files, so they live and go with it.
  const startingPrompts = new Map<string, Promise<{ threadId: string }>>()
  const queueImages = new QueueImages()
  const attachmentDirectory =
    databasePath === ':memory:'
      ? temporaryAttachments()
      : path.join(path.dirname(databasePath), 'attachments')
  const attachments = new KeptAttachments(attachmentDirectory)
  const phoneRequests = new PhoneRequests()
  const pendingOAuth = new Map<
    string,
    { device: string; provider: ProviderId; project: string; login: string }
  >()
  // The user's own browser is only on this server's computer where the app's window is, too.
  const ownBrowser =
    ownWindow && !options.deviceWorker
      ? new OwnBrowser({
          read: () => store.ownBrowserWays(),
          write: (ids) => store.setOwnBrowserWays(ids),
          onStatus: (status) => push.broadcast('ownBrowser.changed', status),
          onServers: () => void orchestrator.ownBrowserChanged(),
        })
      : undefined
  const memories = new MemoryBook({
    store,
    project: (folder) => new ProjectFolders(store).project(folder) ?? folder,
    folderGone: (projectPath) => projectFolders.folderMissing(resolveWorkspacePath(projectPath)),
    changed: (list) => push.broadcast('memories.changed', list),
  })
  const listedPaths = () =>
    store
      .projects()
      .map((project) => project.path)
      .join('\n')
  // Asked for every message. The file system is asked once for as long as the projects are the same:
  // a look at a folder on a drive that is away holds everything up until it times out.
  let knownFolders: { paths: string; of: ProjectFolders } | undefined
  const projectsNow = () => {
    const paths = listedPaths()
    if (knownFolders?.paths !== paths) knownFolders = { paths, of: new ProjectFolders(store) }
    const known = knownFolders.of
    return (folder: string) => known.project(folder) ?? folder
  }
  const folders = new FolderBook({
    table: store.projectFolders,
    projects: projectsNow,
    changed: (list) => push.broadcast('folders.changed', list),
  })
  const contexts = new ContextBook({
    table: store.projectFolders,
    projects: projectsNow,
    nameOf: (projectPath) => store.project(projectPath)?.name ?? path.basename(projectPath),
    around: (projectPath) => folders.around(projectPath),
    changed: (list) => push.broadcast('contexts.changed', list),
  })
  const orchestrator = new Orchestrator(store, {
    onEvent: (threadId, event, seq, serializedEvent) => {
      if (event.type === 'item.delta') streamQuiet.noteDelta()
      else if (event.type === 'turn.completed') {
        turnEndedInCheckout(threadId)
        ownTurnEnded(threadId)
        // A stopped or finished turn ends its browser commands and clears the window's bar.
        browserCommands.cancelThread(threadId)
        if (orchestrator.awaitsProviderTitle(threadId)) void nameUnnamedChat(threadId)
        alerts.changed()
      } else if (
        event.type === 'turn.started' ||
        event.type === 'approval.requested' ||
        event.type === 'approval.resolved' ||
        event.type === 'user_input.requested' ||
        event.type === 'user_input.resolved' ||
        event.type === 'thread.error'
      ) {
        alerts.changed()
      }
      if (event.type === 'turn.started') phoneRequests.newTurn(threadId)
      noteScheduledTurn(threadId, event)
      pings.heard(threadId, event)
      if (serializedEvent === undefined) {
        push.broadcast('thread.event', { threadId, event, seq })
      } else {
        push.broadcastRecordedEvent('thread.event', threadId, serializedEvent, seq)
      }
    },
    onSideEvent: (threadId, event, seq, serializedEvent) => {
      if (event.type === 'item.delta') streamQuiet.noteDelta()
      if (event.type === 'turn.started') phoneRequests.newTurn(threadId)
      pings.heard(threadId, event)
      if (serializedEvent === undefined) {
        push.broadcast('sideChat.event', { threadId, event, seq })
      } else {
        push.broadcastRecordedEvent('sideChat.event', threadId, serializedEvent, seq)
      }
    },
    onSubagentEvent: (threadId, parentThreadId, event, seq, serializedEvent) => {
      if (event.type === 'item.delta') streamQuiet.noteDelta()
      if (serializedEvent === undefined) {
        push.broadcast('subagent.event', { threadId, parentThreadId, event, seq })
      } else {
        push.broadcastRecordedSubagentEvent(threadId, parentThreadId, serializedEvent, seq)
      }
    },
    agentTools: true,
    ...(desktopTerminals
      ? { endDesktopTerminals: (folder: string) => desktopTerminals.endIn(folder) }
      : {}),
    browserTools: {
      run: (caller, request, signal) => browserCommands.run(caller.threadId, request, signal),
    },
    appTools: {
      read: (caller, signal) => appCommands.read(caller.threadId, signal),
      change: (caller, change, signal) => appCommands.change(caller.threadId, change, signal),
      themes: createThemeTools(themes, appCommands),
    },
    ping: (threadId, ping) => pings.ping(threadId, ping),
    ...(deviceWindow && !options.deviceWorker
      ? {
          fleetTools: {
            offered: (caller) => fleetTools?.offered(caller) ?? false,
            list: (caller) => readyFleetTools().list(caller),
            run: (caller, args) => readyFleetTools().run(caller, args),
            runs: (caller, args) => readyFleetTools().runs(caller, args),
          },
        }
      : {}),
    // Without the app's own window nobody could allow what an agent asks for here.
    ...(ownWindow && !options.deviceWorker
      ? {
          scheduleTools: {
            list: (caller) => scheduleTools().list(caller),
            save: (caller, args, signal) => scheduleTools().save(caller, args, signal),
            remove: (caller, args, signal) => scheduleTools().remove(caller, args, signal),
          },
        }
      : {}),
    // Computer use drives this machine's screen: Windows for now (macOS needs its own driver).
    // Only the desktop app's own server has it: without the window token (`pnpm dev`,
    // headless or CLI mode) no client can prove it is the person at the computer, so nobody
    // could allow it. It also needs the desktop process's own channel: the desktop shows the
    // pill and the stop key from there, and confirms them before any action runs.
    ...(process.platform === 'win32' && ownWindow && computerIndicator
      ? {
          computerDriver: new WindowsComputerDriver({
            helperDir: path.join(simulatorDataRoot, 'computer-use'),
            // The app's own windows belong to the desktop process that started this server.
            protectedPids: appProcessIds(process),
          }),
          computerIndicator,
        }
      : {
          computerUseUnavailable:
            ownWindow && computerIndicator
              ? `Computer use is not available on this computer's system yet. Continue without it.`
              : `Computer use works only in the ${PRODUCT_NAME} desktop app. Continue without it.`,
        }),
    onComputerUseChanged: (status) => push.broadcast('computerUse.changed', status),
    // A computer that only works for another has no list of its own person.
    ...(options.deviceWorker ? {} : { memories, contexts }),
    ...(ownBrowser ? { ownBrowser } : {}),
    simulatorAgent: {
      serverId: SIMULATOR_MCP_SERVER_ID,
      instructions: SIMULATOR_AGENT_INSTRUCTIONS,
      mcpConfigForThread: (threadId) => simulatorMcp.mcpConfigForThread(threadId),
      rebindThread: (fromId, toThreadId) => simulatorMcp.rebindThread(fromId, toThreadId),
      onThreadClosed: (threadId) => {
        simulatorMcp.revokeThread(threadId)
        void simulator.closeThreadSessions(threadId).catch(() => undefined)
      },
    },
    onQueue: (threadId, state) => push.broadcast('thread.queue', { threadId, ...state }),
    onUntil: (threadId, until) => push.broadcast('thread.untilChanged', { threadId, until }),
    onBackgroundTasks: (tasks, ended) =>
      push.broadcast('backgroundTasks.changed', { tasks, ...(ended.length ? { ended } : {}) }),
    onChatRow: () => announceListChange(),
    onDiskFull: () => push.broadcast('storage.full', {}),
    onLog: (line) => console.log('[agent] ' + redactUserText(line, { home: '', max: 8192 }).text),
    onLogin: (provider, result, accountId) => {
      phoneLogins.end(provider, accountId, result.loginId)
      push.broadcast('agentSettings.changed', {})
      push.broadcast('auth.event', { provider, ...(accountId ? { accountId } : {}), ...result })
      // Whoever just signed in is that account's identity from now on.
      if (result.success && accounts.supports(provider)) {
        void orchestrator
          .account(provider, undefined, accountId)
          .then((account) => accounts.recordIdentity(provider, accountId, account))
          .catch(() => undefined)
      }
    },
    onMcpOAuth: (provider, projectPath, result, accountId) => {
      for (const [handle, entry] of pendingOAuth)
        if (
          entry.provider === provider &&
          entry.project === projectPath &&
          entry.login === result.loginId
        ) {
          pendingOAuth.delete(handle)
          push.broadcast('mcp.changed', {
            provider,
            projectPath,
            ...(accountId ? { accountId } : {}),
          })
        }
      push.broadcast('mcp.oauth', {
        provider,
        projectPath,
        ...result,
        ...(accountId ? { accountId } : {}),
      })
    },
    onMcpChanged: (provider, projectPath, accountId) =>
      push.broadcast('mcp.changed', { provider, projectPath, ...(accountId ? { accountId } : {}) }),
    onSkillsChanged: (provider, projectPath, accountId) =>
      push.broadcast('skills.changed', {
        provider,
        projectPath,
        ...(accountId ? { accountId } : {}),
      }),
    onCommandsChanged: (provider, projectPath) =>
      push.broadcast('commands.changed', { provider, projectPath }),
    onUsageChanged: (provider, accountId) =>
      push.broadcast('usage.changed', accountId ? { provider, accountId } : { provider }),
    onLimitsChanged: (source) => push.broadcast('usage.limits', { source }),
    // Its next message names the model the chat shows, so the chat must show this one.
    onModelSwitched: (threadId, model) =>
      adoptTurnSettings(threadId, { ...store.threadSettings(threadId), model }),
    onAccountPick: (threadId, moved) => {
      if (moved) chatMoved(threadId)
      announceSettings(threadId)
    },
    providerBinary: async (provider) => (await providerService()).providerBinary(provider),
    providerInstalled: async (provider) => (await providerService()).providerInstalled(provider),
    defaultSkillsRoot: defaultSkillsRoot(),
    onModelsChanged: (provider, agent, accountId) =>
      push.broadcast('models.changed', {
        provider,
        ...(agent === undefined ? {} : { agent }),
        ...(accountId ? { accountId } : {}),
      }),
    onLifecycle: (threadId, lifecycle) => {
      const thread = store.thread(threadId)
      push.broadcast('thread.lifecycle', {
        threadId,
        lifecycle,
        ...(thread ? { unread: thread.unread, lastActiveAt: thread.lastActiveAt } : {}),
      })
    },
    onLifecycleScheduleChanged: (hint) => notifyLifecycleScheduleChanged(hint),
    onTerminalOutput: (terminalId, data, outputOffset) =>
      push.broadcast('terminal.output', { terminalId, data, outputOffset }),
    onTerminalClosing: (id) => terminalViews.closing(id),
    onTerminalExit: (terminalId, exitCode) => {
      // Before the exit reaches a client, which re-lists providers right away.
      if (setupTerminals.delete(terminalId)) {
        invalidateCliProbes()
        push.broadcast('agentSettings.changed', {})
      }
      push.broadcast('terminal.exit', { terminalId, exitCode })
      terminalViews.exited(terminalId)
    },
    beforeLimitRead: () => streamQuiet.whenQuiet(),
    accounts,
    attachmentPath: (file) => attachments.find(file),
  })
  // Before the first chat starts, which gets what is connected; nothing on, nothing looked at.
  void ownBrowser?.start().catch((error) => console.error('[own-browser]', error))
  reportStartupMilestone('server-orchestrator-ready')
  // At once, not when background work begins: another crash can come before that.
  orchestrator.noteStart?.({ crashed: options.afterCrash === true, cut: cutOff })
  // Limit-reset folders an earlier run could not remove (a process still held one): no reset
  // is open yet, so only the app's own left-overs go (limit-reset.ts `sweepResetFolders`).
  // Nothing may throw out of this timer (it would end the server); the sweep itself never does.
  setTimeout(() => {
    try {
      orchestrator.sweepLimitResetFolders()
    } catch {
      // A stand-in orchestrator without it (server tests): nothing to sweep.
    }
  }, 0).unref()
  let providerStatuses: readonly ProviderStatus[] = []
  const feedback = new FeedbackService({
    config: options.feedback,
    ledger: {
      read: () => store.feedbackLedger(),
      write: (value) => store.setFeedbackLedger(value),
    },
    appVersion: process.env['HARNESS_APP_VERSION'],
    knownPaths: (threadId) => {
      const thread = threadId ? store.thread(threadId) : undefined
      return [
        ...store.projects().map((project) => project.path),
        ...(thread?.worktreePath ? [thread.worktreePath] : []),
      ]
    },
    providerLabel: (provider) => {
      const status = providerStatuses.find((entry) => entry.id === provider)
      return status ? providerVersionLabel(status.displayName, status.version) : undefined
    },
  })
  const checkpointsClosing = new AbortController()
  /** Set once background work gets to it. */
  let checkpointProtection: Promise<void> | undefined
  const runGroups = new RunGroups(
    store.runGroups,
    {
      checkout: (threadId) => {
        const thread = store.thread(threadId)
        return thread?.worktreePath && thread.worktreeBranch
          ? { path: thread.worktreePath, branch: thread.worktreeBranch }
          : undefined
      },
      status: (threadId) => orchestrator.inboxStatus(threadId),
      queueHeld: (threadId) => orchestrator.queue?.(threadId)?.held === true,
      isStopped: (threadId) => orchestrator.isStopped?.(threadId) === true,
      lastTurn: (threadId) => {
        const event = store.lastTurnBoundary(threadId)
        return event && lastTurnState([event])
      },
      removeCheckout: (threadId, force) => orchestrator.discardWorktree(threadId, force),
      leftBehind: (threadId) => orchestrator.checkoutLeftBehind(threadId),
      interrupt: (threadId) => orchestrator.interrupt(threadId),
      failure: (threadId) =>
        lastTurnFailure(store.newestTurnHistory(threadId).map(({ event }) => event)),
      folder: (threadId) => store.thread(threadId)?.worktreePath ?? undefined,
      whileIdle: (folder, work) => orchestrator.whileCheckoutIdle(folder, work),
    },
    {
      // Keep's byte copies of the files it changes, beside the database so a restart finds them.
      backups: path.join(
        databasePath === ':memory:' ? os.tmpdir() : path.dirname(databasePath),
        'run-keep',
      ),
    },
  )
  const chatFolders = chatFoldersRoot()
  const projectList = createProjectListProjector({
    includeDefaults: process.env['HARNESS_PROJECT_LIST_INCLUDE_DEFAULTS'] === '1',
    isChatFolder: (projectPath) =>
      isChatFolder(chatFolders, projectPath) || isBorrowedChatFolder(projectPath),
  })
  const serializeProjectList = createSerializedResultCache()
  const historyResponse = createHistoryResponseProjector()
  const serializeHistory = createSerializedResultCache()
  const projectListState: ProjectListState = {
    isTurnRunning: (threadId) => orchestrator.isTurnRunning(threadId),
    inboxStatus: (threadId, queued, unread) => orchestrator.inboxStatus(threadId, queued, unread),
    isRunningElsewhere: (threadId) => providerHistoryReady?.runningElsewhere(threadId) ?? false,
    isStopped: (threadId) => orchestrator.isStopped(threadId),
    goesOnSoon: (threadId) => orchestrator.goesOnSoon(threadId),
    background: (threadId) => orchestrator.background(threadId),
    lostBackground: (threadId) => orchestrator.lostBackground(threadId),
    writingBeside: (threadId) => orchestrator.writingBeside(threadId),
    revision: () => orchestrator.sidebarStatusRevision(),
    changesSince: (revision) => orchestrator.sidebarStatusChangesSince(revision),
    missingFolders: () => projectFolders.missing(),
  }
  /** Which project folders are gone, so the list says so before a chat is sent there. */
  const projectFolders = createProjectFolderWatch({
    folders: () =>
      store
        .projects()
        // A chat's own folder is made again when its chat needs it (as a send does).
        .filter((project) => !isChatFolder(chatFolders, project.path))
        .map((project) => ({ path: project.path, folder: resolveWorkspacePath(project.path) }))
        // What is remembered stays when its project is taken off the list.
        .concat(
          memories
            .folders()
            .filter((folder) => store.project(folder) === undefined)
            .map((folder) => ({ path: folder, folder: resolveWorkspacePath(folder) })),
        ),
    onChange: () => {
      announceListChange()
      memories.foldersChanged()
    },
  })
  /** Lets a client that holds the list apply what changed instead of reading it again. */
  const listRevisions = createProjectListRevisions({
    read: () =>
      projectList(
        store.projects(),
        store.sidebarThreads(),
        store.queuedThreadIds(),
        projectListState,
      ),
  })
  const lifecycleScheduler = new LifecycleScheduler(
    () => orchestrator.refreshLifecycle(),
    () => store.nextLifecycleRefreshAt(),
  )
  notifyLifecycleScheduleChanged = (hint) => {
    if (hint === 'later') lifecycleScheduler.changedLater()
    else if (typeof hint === 'number') lifecycleScheduler.deadlineAdded(hint)
    else lifecycleScheduler.changed()
  }
  lifecycleScheduler.refreshNow()
  // Scheduled chats: each run is a new chat started here, as `thread.start` and
  // `thread.sendTurn` would, with nobody at the window.
  const savedPrompts = new SavedPrompts({
    read: () => store.savedPrompts(),
    write: (value) => store.setSavedPrompts(value),
    changed: (prompts) => push.broadcast('savedPrompts.changed', { prompts }),
  })
  let schedulesClosed = false
  const scheduledChats: ScheduledRunServer = {
    closing: () => schedulesClosed,
    startThread: (one, options) => orchestrator.startThread(one.provider, one.projectPath, options),
    prepare: (threadId, options, name) => {
      store.markThreadThisRun(threadId, 'started')
      store.setThreadSettings(threadId, options)
      store.renameThread(threadId, name)
      announceListChange()
    },
    loadHistory: (threadId) => loadProviderHistoryForTurn(threadId),
    trackSubmission: (threadId, submit) => orchestrator.trackSubmission(threadId, submit),
    // Nobody sent it from this computer's window: computer use is not carried over.
    submitTurn: (...args) => orchestrator.submitTurn(...args),
    retitle: (threadId, name) => {
      store.renameThread(threadId, name)
      announceListChange()
    },
  }
  const schedules = new ScheduleBook({
    now: () => Date.now(),
    timeZone: localTimeZone,
    read: () => store.schedulesSnapshot(),
    write: (value) => store.setSchedulesSnapshot(value),
    changed: (list) => {
      push.broadcast('schedules.changed', { schedules: list })
      phoneWorkChanged()
    },
    projectMissing: (projectPath) =>
      projectUnavailable(projectPath, {
        projects: store.projects(),
        resolve: resolveWorkspacePath,
        // The folder watch's last answer, never a stat here: a folder on an unreachable network
        // share would hold the whole server inside this timer until the share timed out.
        isDirectory: (resolved) => !projectFolders.folderMissing(resolved),
      }),
    atLimit: (setup) => {
      try {
        const accountId = setup.accountId ?? accounts.active(setup.provider)
        return orchestrator
          .accountPool(setup.provider)
          .accounts.some((entry) => entry.accountId === accountId && entry.atLimit)
      } catch {
        // No held reading says the account is at a limit.
        return false
      }
    },
    busy: (threadId) => {
      if (orchestrator.isWorking(threadId) || orchestrator.hasBackgroundAgents(threadId))
        return true
      try {
        return orchestrator.queue(threadId).items.length > 0
      } catch {
        return false
      }
    },
    startsByItself: (threadId) => orchestrator.startsByItself(threadId),
    chatOpen: (threadId) => {
      const thread = store.thread(threadId)
      return thread !== undefined && thread.closedAt === undefined
    },
    start: (schedule, title) => startScheduledRun(scheduledChats, schedule, title),
    goOn: (threadId, prompt) =>
      sendScheduledPrompt(scheduledChats, threadId, prompt, store.threadSettings(threadId)),
    ask: (threadId, reason) => orchestrator.askInChat(threadId, reason),
    log: (line) => console.log(line),
  })
  noteScheduledTurn = (threadId, event) => {
    if (event.type !== 'turn.completed' && event.type !== 'thread.error') return
    if (!schedules.follows(threadId)) return
    const end: StepEnd =
      event.type === 'thread.error'
        ? { status: 'failed', error: event.message }
        : {
            status: event.status === 'interrupted' ? 'stopped' : event.status,
            ...orchestrator.turnOutcome(threadId, event.turnId),
          }
    // Not inside the event: the chat is still settling the turn that ended.
    setImmediate(() => schedules.chatEnded(threadId, end))
  }
  callScheduleHook = (id, secret, sent) => schedules.webhook(id, secret, sent)
  let agentScheduleTools: ScheduleTools | undefined
  scheduleTools = () =>
    (agentScheduleTools ??= new ScheduleTools({
      book: schedules,
      chat: (threadId) => {
        const thread = store.thread(threadId)
        if (!thread || thread.closedAt !== undefined) return undefined
        return {
          projectPath: thread.projectPath,
          provider: thread.provider,
          agent: thread.agent,
          connectionId: thread.connectionId,
          accountId: thread.accountId,
          settings: store.threadSettings(threadId),
          approval: orchestrator.threadApproval(threadId),
          planning: orchestrator.isPlanning(threadId),
        }
      },
      sameProject: (a, b) => resolveWorkspacePath(a) === resolveWorkspacePath(b),
      sourceName: (provider, agent) => orchestrator.sourceName(provider, agent),
      ask: (threadId, reason) => orchestrator.askInChat(threadId, reason),
      log: (line) => console.log(line),
    }))
  const guard = new LoopGuard((line) => console.log(line))
  let historyClosing = false
  let historySessionStarts = 0
  /**
   * A reader's options: an account's home, else, while separate sign-ins are on, the person's
   * own home (signed-out-start.ts; read-only), else none (the reader follows the environment).
   */
  const fromHome = <T>(
    accountHome: string | undefined,
    provider: ProviderId,
    options: (home: string) => T,
  ): T | Record<string, never> => {
    const home = accountHome ?? historyHome(provider)
    return home === undefined ? {} : options(home)
  }
  // Each provider's saved chats load on their own: an adapter that cannot be
  // loaded must not keep local chats, or another provider's, from opening.
  const historySources = [
    {
      provider: 'codex',
      name: 'Codex',
      load: async (accountHome?: string) =>
        (await import('@harness/adapter-codex/history')).createCodexHistorySource(
          fromHome(accountHome, 'codex', (codexHome) => ({ codexHome })),
        ),
    },
    {
      provider: 'claude-code',
      name: 'Claude Code',
      load: async (accountHome?: string) =>
        (await import('@harness/adapter-claude-code/history')).createClaudeHistorySource(
          fromHome(accountHome, 'claude-code', (configDir) => ({ configDir })),
        ),
    },
    {
      provider: 'grok',
      name: 'Grok',
      load: async (accountHome?: string) =>
        (await import('@harness/adapter-grok/history')).createGrokHistorySource(
          fromHome(accountHome, 'grok', (root) => ({ root })),
        ),
    },
    {
      provider: 'opencode',
      name: 'OpenCode',
      load: async (accountHome?: string) =>
        (await import('@harness/adapter-opencode/history')).createOpenCodeHistorySource(
          fromHome(accountHome, 'opencode', (root) => ({ root })),
        ),
    },
    {
      provider: 'cursor',
      name: 'Grok Build',
      load: async () =>
        (await import('@harness/adapter-cursor/history')).createCursorHistorySource(),
    },
    {
      provider: 'pi',
      name: 'Pi',
      // TasteCode cannot reopen a Pi session; an imported chat goes on in a new one.
      resumes: false,
      load: async () => (await import('@harness/adapter-pi/history')).createPiHistorySource(),
    },
    {
      provider: 'antigravity',
      name: 'Antigravity',
      // TasteCode cannot reopen an Antigravity conversation; an imported chat goes on in a new one.
      resumes: false,
      load: async () =>
        (await import('@harness/adapter-antigravity/history')).createAntigravityHistorySource(),
    },
  ] satisfies Array<{
    provider: ProviderId
    name: string
    /** False when TasteCode cannot reopen the provider's saved sessions. */
    resumes?: boolean
    load(accountHome?: string): Promise<ProviderHistorySource>
  }>
  /** Why a source failed to load, keyed by the id prefix of the chats it imports. */
  const unavailableHistory = new Map<string, unknown>()
  /** Files of chats from other apps, kept here so that a chat has them if that app goes. */
  const importedAttachments = path.join(
    databasePath === ':memory:' ? os.tmpdir() : path.dirname(databasePath),
    'imported-attachments',
  )
  const loadSources = async () => {
    const results: PromiseSettledResult<ProviderHistorySource>[] = []
    for (const { load } of historySources) {
      results.push(...(await Promise.allSettled([load()])))
      // A source's modules load in one go: requests are answered before the next one's do.
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    return results
  }
  const loadHistoryService = () =>
    guard.watch('loading the readers of saved chats', loadSources).then(
      (results) =>
        new ProviderHistory(
          store,
          historySources.flatMap((source, index) => {
            const { provider, load } = source
            const result = results[index]!
            if (result.status === 'fulfilled')
              return [
                {
                  provider,
                  history: result.value,
                  forAccount: load,
                  ...('resumes' in source ? { resumes: source.resumes } : {}),
                },
              ]
            unavailableHistory.set(`external:${provider}:`, result.reason)
            console.log(`[history] ${provider} history could not be loaded`)
            return []
          }),
          {
            isBusy: (threadId) => orchestrator.isTurnRunning(threadId),
            awaitsTurn: (threadId) => orchestrator.isSubmissionIncoming(threadId),
            worksInBackground: (threadId) => orchestrator.hasBackgroundWork(threadId),
            // Nor while a chat moves: the copy of its session belongs to no chat until it has.
            canImport: () => historySessionStarts === 0 && !orchestrator.isMovingChat(),
            attachmentsDir: importedAttachments,
            changed: (threadIds) => {
              if (!historyClosing) {
                lifecycleScheduler.changed()
                push.broadcast('providerHistory.changed', { threadIds })
                // A refresh adds the chats it found to the list (or changes their rows):
                // without this the clients' lists miss them until another change.
                announceListChange()
              }
            },
            // An open chat reads what its running session saved since; the others wait.
            grew: (threadIds) => {
              if (!historyClosing) push.broadcast('providerHistory.changed', { threadIds })
            },
            log: (message) => console.log(`[history] ${message}`),
            accountHome: (threadId) => {
              const thread = store.thread(threadId)
              if (!thread) throw new Error('Thread not found')
              // With separate sign-ins, a chat run here saved its session in the separate home.
              return (
                accounts.home(thread.provider, thread.accountId) ??
                (threadId.startsWith('external:') ? undefined : agentHistoryHome(thread.provider))
              )
            },
          },
        ),
    )
  /** Set once background work starts; see startBackgroundWork. */
  let providerHistory: Promise<ProviderHistory> | undefined
  /** The same service once it exists, for checks that must not wait for it. */
  let providerHistoryReady: ProviderHistory | undefined
  const historySchedule = new HistoryRefreshSchedule(async () => {
    if (historyClosing || !providerHistory) return false
    // A timed refresh can read an index for hundreds of milliseconds; not mid-stream.
    await streamQuiet.whenQuiet(STREAM_QUIET_BACKGROUND_WAIT_MS)
    if (historyClosing) return false
    const history = await providerHistory
    return guard.watch(READING_SAVED_CHATS, () => history.refresh())
  })
  // A chat whose turn runs outside TasteCode, in its provider's CLI or app, shows as
  // working, and its transcript is read again as the provider saves more of it.
  const LIVE_POLL_MS = 3_000
  let livePoll: ReturnType<typeof setTimeout> | undefined
  const scheduleLivePoll = () => {
    clearTimeout(livePoll)
    livePoll = setTimeout(() => {
      void pollLiveSessions().finally(() => {
        if (!historyClosing) scheduleLivePoll()
      })
    }, LIVE_POLL_MS)
  }
  async function pollLiveSessions(): Promise<void> {
    const history = providerHistoryReady
    if (!history || historyClosing) return
    try {
      const changed = await guard.watch('looking for running chats', () => history.pollLive())
      if (!changed.length || historyClosing) return
      for (const threadId of changed) orchestrator.invalidateImportedHistory(threadId)
      lifecycleScheduler.changed()
      push.broadcast('providerHistory.changed', { threadIds: changed })
      announceListChange()
    } catch {
      // The next poll asks again.
    }
  }
  /** The name of the app a chat's outside turn runs in, for messages. */
  const elsewhereName = (threadId: string) => {
    const provider = store.thread(threadId)?.provider
    return historySources.find((source) => source.provider === provider)?.name ?? 'another app'
  }
  const refreshProviderHistory = () => {
    // Before background work starts, its first scan will pick the change up.
    if (historyClosing) return
    historySchedule.activity()
    void providerHistory?.then((history) => history.refresh()).catch(() => undefined)
  }
  // That first scan reads every saved provider session and can take seconds
  // (about 10 s on a large ~/.claude). A native chat's transcript is already
  // in the store, so reading it does not wait: the import a read would have
  // run is queued here, runs once the scan is done, and announces a changed
  // chat so open clients reload it.
  let initialProviderHistorySettled = false
  const importsAfterInitialScan = new Set<string>()

  let firstHistoryScan: Promise<unknown> | undefined

  /** Resolves once the first scan is through. */
  function startProviderHistory(): Promise<unknown> {
    if (firstHistoryScan) return firstHistoryScan
    const service = (providerHistory ??= loadHistoryService())
    // Opening a task during startup must not replay an obsolete imported transcript
    // before adapter revisions and ownership have been refreshed.
    const initial = service.then(async (history) => {
      providerHistoryReady = history
      // One that still runs writes on, and its turn would count as running in another app.
      await leftOverAgentsEnded()
      history.ranHere(ownTurnsBeforeHistory)
      ownTurnsBeforeHistory.clear()
      ownTurnEnded = (threadId) => history.ranHere([threadId])
      await guard.watch(READING_SAVED_CHATS, () => history.refresh())
      return history
    })
    firstHistoryScan = initial.catch(() => undefined)
    historySchedule.start()
    void initial.then(
      () => {
        if (!historyClosing) scheduleLivePoll()
      },
      // A history service that could not start has nothing to poll.
      () => undefined,
    )
    void initial
      .then(async (history) => {
        initialProviderHistorySettled = true
        const changed: string[] = []
        for (const threadId of importsAfterInitialScan) {
          importsAfterInitialScan.delete(threadId)
          try {
            if (await history.load(threadId)) {
              orchestrator.invalidateImportedHistory(threadId)
              changed.push(threadId)
            }
          } catch {
            // The chat's next read or turn retries the import.
          }
        }
        if (changed.length && !historyClosing) {
          lifecycleScheduler.changed()
          push.broadcast('providerHistory.changed', { threadIds: changed })
        }
      })
      .catch(() => {
        initialProviderHistorySettled = true
        importsAfterInitialScan.clear()
      })
    return firstHistoryScan
  }

  store.onTurnsReturned((threadId) => {
    if (historyClosing) return
    orchestrator.invalidateImportedHistory(threadId)
    push.broadcast('providerHistory.changed', { threadIds: [threadId] })
  })

  // Background startup work starts CLIs for their versions, reads the Windows
  // PATH from the registry, scans every saved provider session, recovers
  // worktrees and removes what older builds kept. Any of it can hold the event
  // loop, and the renderer's first requests waited behind all of it. It starts
  // once the first client has its project list and the chat it opens, or shortly
  // after listening when no client comes, and runs one after the other.
  const startWork = new StartWork({
    quiet: () => streamQuiet.whenQuiet(STREAM_QUIET_BACKGROUND_WAIT_MS),
    failed: (name, error) => console.error(`[server] ${name} failed: ${messageOf(error)}`),
    guard,
  })
  // The app opened from Finder or a launcher does not know the PATH of the person's terminal.
  // First, since the jobs after it start agents. A server started in a terminal has it.
  if (options.toDesktop)
    startWork.add('asking the login shell for its PATH', async () => {
      if (!(await refreshLoginPath())) return
      const service = await providerService()
      await agentsOnNewPath({
        look: () => service.prewarmProviders(),
        forget: invalidateCommandCache,
        told: () => providerStatuses,
        changed: () => push.broadcast('agentSettings.changed', {}),
      })
    })
  if (!options.deviceWorker) {
    startWork.add('starting schedules', () => schedules.start())
    startWork.add('going on with sub-agents', () => orchestrator.continueSubagents())
    startWork.add('going on after a crash', () =>
      orchestrator.goOnAfterCrash(async (threadId) => {
        await loadProviderHistory(threadId)
        // The person may have taken it up in the agent's own program meanwhile.
        if (providerHistoryReady?.runningElsewhere(threadId))
          throw new Error(`it runs in ${elsewhereName(threadId)}`)
      }),
    )
  }
  startWork.add('looking for agents', async () => (await providerService()).prewarmProviders())
  // A previous run killed mid-session leaves git believing in checkouts that
  // are gone. Clearing that up at startup means the next session on that path
  // starts instead of failing with a message about our own leftovers. Before the saved
  // chats: reading those takes minutes on some computers.
  startWork.add('tidying worktrees', () => orchestrator.recoverWorktrees())
  startWork.add('taking checkouts off the project list', () => {
    if (!unlistCheckoutProjects(store)) return
    announceListChange()
    // What was remembered for such a checkout holds for its project now, like its context.
    memories.foldersChanged()
    push.broadcast('folders.changed', folders.list())
    push.broadcast('contexts.changed', contexts.list())
  })
  // Turns that moving an imported chat to another provider hid in builds up to 0.5.1. Before
  // the saved chats are read, which goes by the same rows, and before replaced ones are removed.
  startWork.add('returning turns a move hid', (pause) => store.returnHiddenImports(pause))
  startWork.add(READING_SAVED_CHATS, () => startProviderHistory())
  startWork.add(
    'protecting checkpoints',
    () => (checkpointProtection = orchestrator.protectStoredCheckpoints(checkpointsClosing.signal)),
  )
  // What earlier builds kept in the system's temp folder, before the system cleans it.
  startWork.add('keeping attached files', () => attachments.carryOver(() => historyClosing))
  // Chats deleted before a quit or crash are already hidden; their rows go now.
  startWork.add('removing deleted chats', (pause) => store.finishThreadDeletes(pause))
  // What older builds kept of every earlier read of an imported chat.
  startWork.add('removing replaced import rows', async (pause) => {
    const removed = await store.removeReplacedImports(pause)
    if (removed) console.log(`[server] removed ${removed} replaced import rows`)
  })
  // And the turn patches earlier releases kept beside the newest one: gigabytes, on some computers.
  startWork.add('removing older turn patches', (pause) => store.cleanUpSupersededEvents(pause))
  startWork.add('removing the old queue log', (pause) => store.removeQueuedTurnLog(pause))
  // Chats an earlier build wrote get the index their pages are read with.
  startWork.add('indexing older chats', async (pause) => {
    for (const threadId of store.unindexedHistories()) {
      await pause()
      await store.indexHistory(threadId, HISTORY_INDEX_PAUSE_MS)
    }
  })

  let backgroundStarted = false
  let backgroundTimer: ReturnType<typeof setTimeout> | undefined
  wss.once('listening', () => {
    if (backgroundStarted || historyClosing || projectsSentAt !== undefined) return
    const wait = ownWindow && !options.deviceWorker ? WINDOW_WAIT_MS : BACKGROUND_WORK_DELAY_MS
    backgroundTimer = setTimeout(startBackgroundWork, wait)
    backgroundTimer.unref()
  })
  function startBackgroundWork(): void {
    if (backgroundStarted || historyClosing) return
    backgroundStarted = true
    clearTimeout(backgroundTimer)
    startWork.start()
  }
  /** When the first client got its project list. */
  let projectsSentAt: number | undefined
  let lastRequestAt = 0
  let lastAsked = ''
  /** The chats clients are reading right now. */
  const openingChats = new Set<Promise<unknown>>()
  /** The first client has its list: background work waits until it has the rest as well. */
  function startOnceServed(): void {
    if (backgroundStarted || historyClosing) return
    const now = Date.now()
    projectsSentAt ??= now
    const served = openingChats.size === 0 && now - lastRequestAt >= WINDOW_SERVED_MS
    if (served || now - projectsSentAt >= WINDOW_SERVED_WAIT_MS) return startBackgroundWork()
    clearTimeout(backgroundTimer)
    backgroundTimer = setTimeout(startOnceServed, WINDOW_SERVED_MS / 4)
    backgroundTimer.unref()
  }

  /**
   * Import outside changes before a history read, without holding a native chat on the first
   * scan. A chat that has its saved turns is shown with them soon: reading a long session
   * again took seconds, and what that adds is announced like any other change.
   */
  async function loadProviderHistoryForRead(threadId: string): Promise<void> {
    // Not waited for: the chat is shown as it is, and once more when turns came back.
    void store.returnHiddenImportsOf(threadId)
    if (!initialProviderHistorySettled && !threadId.startsWith('external:')) {
      importsAfterInitialScan.add(threadId)
      return
    }
    const loading = loadProviderHistory(threadId, { toShow: true })
    const wait = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(resolve, HISTORY_READ_WAIT_MS, 'late')
      })
      return Promise.race([loading, late]).finally(() => clearTimeout(timer))
    }
    // One that has nothing yet is shown with the first part of a long session.
    do if ((await wait()) !== 'late') return
    while (!store.hasImportedHistory(threadId) && !store.hasLocalHistory(threadId))
    void loading.then(
      (changed) => {
        if (!changed || historyClosing) return
        lifecycleScheduler.changed()
        push.broadcast('providerHistory.changed', { threadIds: [threadId] })
      },
      // The chat's next read or turn tries again.
      () => undefined,
    )
  }

  /**
   * Before a turn: a long reading is called off. An agent that gets the chat as text needs all
   * of it, so that one waits. One whose chat was restored, or had that undone, gets a fixed
   * note alone: its undone restore has all of the session read again, which took minutes.
   */
  async function loadProviderHistoryForTurn(threadId: string): Promise<void> {
    const readsChat =
      store.threadNeedsHandover(threadId) || store.threadNeedsContinueContext(threadId)
    await loadProviderHistory(threadId, { forTurn: !readsChat })
  }

  /**
   * Whether the chat's transcript changed. `toShow`: see ProviderHistory.load; `forTurn`: its
   * loadForTurn.
   */
  async function loadProviderHistory(
    threadId: string,
    options: { toShow?: boolean; forTurn?: boolean } = {},
  ): Promise<boolean> {
    // An imported chat or a turn needs the scan now, not after the start delay.
    if (!historyClosing) void startProviderHistory()
    historySchedule.activity()
    // A first scan of a large history took minutes, and a new chat's first
    // message waited for it although it had nothing to merge.
    if (
      !providerHistoryReady?.hasCopy(threadId) &&
      (store.threadMarkedThisRun(threadId, 'started') ||
        (!threadId.startsWith('external:') && !store.thread(threadId)))
    )
      return false
    let history: ProviderHistory
    try {
      if (!providerHistory) throw new Error('Provider history is closed')
      history = await providerHistory
    } catch (error) {
      // Only an imported chat depends on the history service for its transcript.
      if (threadId.startsWith('external:')) throw error
      return false
    }
    for (const [prefix, reason] of unavailableHistory) {
      if (threadId.startsWith(prefix)) throw reason
    }
    // Revisions and ownership must be fresh before a read or turn, but only for
    // the chat's own provider: a turn waited for every provider's first scan,
    // which took 30-180 s on a large Claude history.
    const provider = historyProvider(threadId)
    if (provider) await history.scanned(provider, threadId)
    const changed = await (options.forTurn
      ? history.loadForTurn(threadId)
      : history.load(threadId, options))
    if (changed) orchestrator.invalidateImportedHistory(threadId)
    return changed
  }

  /** What happened after `afterSeq`; the newest page where that is no longer the whole of it. */
  async function historySince(
    threadId: string,
    afterSeq: number,
  ): Promise<Pick<HistoryPage, 'events' | 'reset'> & Partial<Pick<HistoryPage, 'page'>>> {
    const events = store.historyRewrittenAfter(threadId, afterSeq)
      ? undefined
      : await orchestrator.historyAfter(threadId, afterSeq)
    if (events) return { events }
    const newest = await orchestrator.historyPage(threadId, { turnLimit: RESET_PAGE_TURNS })
    return { ...newest, reset: true }
  }

  async function deleteChat(threadId: string): Promise<void> {
    // Closing ends a running turn, so nothing the provider still writes can
    // land in the chat; its saved session is kept out of history imports.
    await orchestrator.close(threadId)
    const releaseCheckpoints = orchestrator.checkpointRelease(threadId)
    const attached = store.threadAttachments(threadId)
    store.beginThreadDelete(threadId, { keepSessionOut: true })
    orchestrator.forgetDeletedThread(threadId)
    schedules.chatGone(threadId, 'deleted')
    lifecycleScheduler.changed()
    // The chat is gone for every reader, so every client hears it now, and
    // the person who deleted it gets the answer. Its rows go afterwards: for
    // a long chat that takes longer than a client waits for an answer. A
    // failure or a quit leaves them under a durable mark for the next
    // delete or start; the user has no chat left to retry.
    announceListChange()
    void store.finishThreadDeletes().catch((error: unknown) => {
      if (historyClosing) return
      console.error(`[server] removing a deleted chat's rows failed: ${messageOf(error)}`)
    })
    if (attached.length > 0) {
      try {
        await attachments.remove(store.unnamedAttachments(attached))
      } catch (error) {
        console.error(`[server] removing a chat's files failed: ${messageOf(error)}`)
      }
    }
    // Not waited for: the chat is gone, and git can take seconds in a large repository.
    void releaseCheckpoints().catch((error: unknown) => {
      console.error(`[server] removing old checkpoints failed: ${messageOf(error)}`)
    })
  }

  const chatImport = new ChatImportService({
    store,
    history: () => {
      if (!historyClosing) void startProviderHistory()
      return providerHistory ?? Promise.reject(new Error('Provider history is closed'))
    },
    providerNames: new Map(historySources.map(({ provider, name }) => [provider, name])),
    copiedProviders: new Set(
      historySources.flatMap((source) =>
        'resumes' in source && source.resumes === false ? [source.provider] : [],
      ),
    ),
    offered: providerOffered,
    readers: [
      // OpenCode's saved chats come from its history source, like the other providers'.
      createT3CodeReader({ attachmentsDir: importedAttachments }),
    ],
    attachmentsDir: importedAttachments,
    changed: (threadIds) => {
      lifecycleScheduler.changed()
      push.broadcast('providerHistory.changed', { threadIds })
      announceListChange()
    },
    progress: (job) => push.broadcast('chatImport.progress', job),
    isBusy: (threadId) =>
      orchestrator.isTurnRunning(threadId) ||
      orchestrator.isSubmissionIncoming(threadId) ||
      orchestrator.hasBackgroundWork(threadId),
    remove: deleteChat,
    log: (message) => console.log(`[import] ${message}`),
  })

  function historyProvider(threadId: string): ProviderId | undefined {
    const imported = /^external:([^:]+):/.exec(threadId)?.[1]
    if (imported === undefined) return store.thread(threadId)?.provider
    return historySources.find(({ provider }) => provider === imported)?.provider
  }

  wss.on('connection', (socket, request) => {
    // Rejected sockets remain live until their close handshake ends. Handle
    // protocol errors before either access check so they cannot crash the server.
    socket.on('error', () => socket.terminate())
    if (!allowedOrigin(request.headers.origin, options.accessToken, rendererOrigin)) {
      socket.close(1008, 'Origin not allowed')
      return
    }
    if (!hasAccess(request.url, options.accessToken)) {
      socket.close(1008, 'Access denied')
      return
    }
    // Another TasteCode's window, whose own server could not take the port.
    if (ownWindow && socket.protocol !== ownWindow) {
      socket.close(1008, `Another ${PRODUCT_NAME} window`)
      return
    }
    // Only a connection that presented this launch's window token is the app's own window.
    if (ownWindow && socket.protocol === ownWindow) provenWindows.add(socket)
    acceptConnection(socket, (message, closed) => {
      socket.on('message', (raw) => message(raw.toString()))
      socket.on('close', closed)
      socket.on('error', closed)
    })
  })

  /** Phone links may call only `PHONE_METHODS`. */
  const phoneLinks = new WeakSet<ClientSocket>()
  /** Connections that proved they are this launch's own app window (the instance token). */
  const provenWindows = new WeakSet<ClientSocket>()
  /** Terminals open at an engine's own limit-reset dialog (`usage.openLimitReset`). */
  const limitResetTerminals = new Set<string>()
  const terminalViews = new TerminalViews(
    (id, columns, rows) => orchestrator.resizeTerminal(id, columns, rows),
    (socket, terminalId, size) => push.send(socket, 'terminal.size', { terminalId, ...size }),
    limitResetTerminals,
    phoneWorkChanged,
  )
  function phoneWorkChanged() {
    const status = phoneAccess.status()
    if (status.devices.length) push.broadcast('phone.changed', status)
  }
  let provenWindowCount = 0
  /**
   * Where a request came from, for computer use: only a proven window is the desktop. A
   * phone link is a phone; anything else (no window token: `pnpm dev`, headless or CLI
   * mode, a remote browser with an access token) is unknown and counts as not the desktop.
   */
  function clientKind(socket: ClientSocket): ApprovalClient {
    if (provenWindows.has(socket)) return 'desktop'
    if (phoneLinks.has(socket)) return 'phone'
    return 'unknown'
  }
  /**
   * The person themselves: the app's own window, or a phone that proved it holds the key it was
   * paired with. Another program on this computer is neither, whatever it says it is.
   */
  function isPerson(socket: ClientSocket): boolean {
    return clientKind(socket) !== 'unknown'
  }
  // One identity per data folder: a second profile pairs its own phones.
  const phoneKeyCredential = `phone-link.server-key.${createHash('sha256').update(databasePath).digest('hex').slice(0, 12)}`
  const fleetKey =
    'paired-devices.' + createHash('sha256').update(databasePath).digest('hex').slice(0, 20)
  // Tests keep the phone and device listeners on loopback; others need this computer's networks.
  const linkHost = process.env['HARNESS_PHONE_HOST']
  const fleet = deviceWindow
    ? FleetService.open({
        workerOnly: !!options.deviceWorker,
        controlPort: boundPort,
        file:
          databasePath === ':memory:'
            ? databasePath
            : path.join(path.dirname(databasePath), 'fleet.sqlite'),
        projects: () => [
          ...store.projects(),
          ...store.worktrees().map((tree) => ({ path: tree.path, name: tree.branch })),
        ],
        ...(linkHost ? { addresses: () => [linkHost] } : {}),
        keys: {
          get() {
            try {
              return readCredential(fleetKey)
            } catch {
              return undefined
            }
          },
          set(value) {
            writeCredential(fleetKey, value)
          },
        },
        changed: () => push.broadcast('fleet.changed', {}),
        execute: async (job) => {
          if (job.recipe.kind === 'agent') announceListChange()
          try {
            return await executeDeviceRecipe({
              ...job,
              store,
              orchestrator,
              unattended: !!options.deviceWorker,
            })
          } finally {
            if (job.recipe.kind === 'agent') announceListChange()
          }
        },
      })
    : undefined
  let devicesReady = Promise.resolve(false)
  if (fleet) {
    fleetTools = new FleetTools({
      fleet,
      chat: (threadId) => {
        const thread = store.thread(threadId)
        if (!thread || thread.closedAt !== undefined) return undefined
        return {
          projectPath: thread.projectPath,
          root: !thread.ephemeral && thread.ownerThreadId === undefined,
          isolated: thread.worktreePath !== undefined,
          planning: orchestrator.isPlanning(threadId),
        }
      },
      sameProject: (a, b) => resolveWorkspacePath(a) === resolveWorkspacePath(b),
    })
    devicesReady = new Promise<boolean>((resolve) => {
      wss.once('listening', () => {
        fleet.start().then(
          () => resolve(fleet.listening),
          () => {
            console.warn('[devices] Could not restore paired devices.')
            resolve(false)
          },
        )
      })
      wss.once('error', () => resolve(false))
    })
  }
  const alertKey = (id: string) => phoneKeyCredential + '.alerts.' + id
  const phoneAccess = new PhoneAccess({
    removalNote: (id) => removalNote(terminalViews.startedBy(id), schedules.activeFrom(id).length),
    vault: {
      read: (id) => optionalCredential(alertKey(id)),
      write: (id, value) => writeCredential(alertKey(id), value),
      remove: (id) => eraseCredential(alertKey(id)),
    },
    available: !options.deviceWorker && phoneAccessAvailable(process.env),
    store,
    keys: {
      read: () => optionalCredential(phoneKeyCredential),
      write: (value) => writeCredential(phoneKeyCredential, value),
    },
    port: Number(process.env['HARNESS_PHONE_PORT'] ?? DEFAULT_PHONE_PORT),
    ...(linkHost ? { host: linkHost } : {}),
    onConnection: (link: PhoneLinkSocket) => {
      phoneLinks.add(link)
      acceptConnection(link, (message, closed) => {
        link.onMessage(message)
        link.onClose(closed)
      })
    },
    onChanged: (status) => {
      alerts.changed()
      push.broadcast('phone.changed', status)
    },
  })
  wss.once('listening', () => {
    void phoneAccess
      .resume()
      .then(() => alerts.refresh())
      .catch(() => undefined)
  })

  const alerts = new PushAlerts(
    () => phoneAccess.pushDevices(),
    (id) => phoneAccess.foreground(id),
    (id) => {
      phoneAccess.setPush(id)
      alerts.clear(id)
    },
    () =>
      projectList(
        store.projects(),
        store.sidebarThreads(),
        store.queuedThreadIds(),
        projectListState,
      ).projects,
  )

  let listChange: ReturnType<typeof setTimeout> | undefined
  /** The projects as folders and contexts were told them last: both are kept by their paths. Not
      read before the list first changes, so what could have changed by then is told once more. */
  let toldPaths: string | undefined
  /**
   * A chat left for its provider to name still has its stand-in title after a
   * turn: history is read first, so a name the provider did write wins, and
   * only then does the title model write one.
   */
  async function nameUnnamedChat(threadId: string): Promise<void> {
    try {
      if (providerHistory && !historyClosing) await (await providerHistory).refresh()
      if (await orchestrator.nameUnnamedChat(threadId)) announceListChange()
    } catch {
      // The chat keeps its first-prompt title; renaming it settles that too.
    }
  }

  /** Coalesces a burst (a new chat is started, renamed and titled within moments). */
  function announceListChange(): void {
    listChange ??= setTimeout(() => {
      listChange = undefined
      alerts.changed()
      push.broadcast('projects.changed', listChangeData())
      // With nothing kept by a path there is nobody to tell.
      if (!folders.keepsPaths() && !contexts.keepsPaths()) return
      const paths = listedPaths()
      if (paths === toldPaths) return
      toldPaths = paths
      folders.projectsChanged()
      contexts.projectsChanged()
    }, 50)
  }

  projectFolders.start()

  /** What changed in the list; a plain "read it again" when the list cannot be projected. */
  function listChangeData(): DataOf<'projects.changed'> {
    try {
      return listRevisions.changed()
    } catch (error) {
      console.warn(`[server] project list change sent without its chats: ${messageOf(error)}`)
      return {}
    }
  }

  /**
   * The saved copy of the session a chat left stays its own; the new session's copy is linked
   * by the next scan. That scan is scheduled, not run now: it reads every saved session, and
   * the first turn on the new provider is about to start.
   */
  function chatMoved(threadId: string): void {
    providerHistoryReady?.forget(threadId)
    store.markThreadThisRun(threadId, 'started')
    historySchedule.activity()
  }

  /** Tells every client a chat's setup, after any change to it. */
  function announceSettings(threadId: string): ThreadSettings {
    const settings = store.threadSettings(threadId)
    push.broadcast('thread.settings', { threadId, settings })
    // The project list names each chat's model, so lists filtered by it follow.
    announceListChange()
    return settings
  }

  /** Keeps the shared setup on what a turn actually ran with, announcing only a change. */
  function adoptTurnSettings(
    threadId: string,
    turn: Pick<ThreadSettings, 'model' | 'effort' | 'serviceTier'>,
  ): void {
    const current = store.threadSettings(threadId)
    if (
      current.model === turn.model &&
      current.effort === turn.effort &&
      current.serviceTier === turn.serviceTier
    )
      return
    store.setThreadSettings(threadId, turn)
    announceSettings(threadId)
  }

  const githubSettings = new GitHubSettings(() => push.broadcast('github.changed', {}))

  function acceptConnection(
    socket: ClientSocket,
    listen: (message: (raw: string) => void, closed: () => void) => void,
  ): void {
    const welcome = {
      serverVersion: SERVER_VERSION,
      protocolVersion: PROTOCOL_VERSION,
    }

    push.add(socket)
    push.send(socket, 'server.welcome', welcome)
    const proven = provenWindows.has(socket)
    if (proven) provenWindowCount += 1

    let counted = proven
    const removeSocket = () => {
      // With the app's last window gone, nobody at the computer can see or stop an agent
      // that uses it: computer use stops.
      if (counted) {
        counted = false
        if (--provenWindowCount === 0) orchestrator.stopComputerUse()
      }
      previewCapture.remove(socket)
      browserCommands.remove(socket)
      appCommands.remove(socket)
      githubSettings.cancel(socket)
      terminalViews.disconnect(socket)
      orchestrator.disconnectSideChatViews(socket)
      push.remove(socket)
    }
    listen(
      (raw) =>
        void handleMessage(socket, raw).catch((error) =>
          console.error(
            phoneLinks.has(socket)
              ? '[server] Phone request failed.'
              : `[server] request handling failed: ${String(error)}`,
          ),
        ),
      removeSocket,
    )
  }

  /** The chats being started, by the name their window gave them (`startedChat`). */
  const chatStarts = new Map<string, AbortController>()

  /** What was asked for and may be asked for again (`once`), and every prompt by its own id. */
  const answers = new AnswerBook()

  async function handleMessage(socket: ClientSocket, raw: string): Promise<void> {
    const link = phoneLinks.has(socket) ? (socket as PhoneLinkSocket) : undefined
    if (link && !phoneAccess.ownsLink(link)) return
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }

    const envelope = parseRequestEnvelope(parsed)
    if (!envelope) {
      console.warn('[server] dropped malformed request')
      return
    }
    const { id, method, params, once } = envelope

    if (link && id.length > 256) {
      respondError(socket, '', ErrorCode.BAD_REQUEST, 'Request ID is too long.')
      return
    }
    if (link && (!isMethodName(method) || !PHONE_METHODS.has(method))) {
      respondError(socket, id, ErrorCode.FORBIDDEN, 'This action is not available from a phone.')
      return
    }
    // hasOwn, not truthiness: `methods` is a plain object, so 'constructor',
    // 'toString' and friends pass a truthy check and then blow up on
    // spec.params — outside the try below, so no reply is ever sent and the
    // client's call hangs until the socket closes.
    if (!isMethodName(method)) {
      respondError(socket, id, ErrorCode.BAD_REQUEST, `unknown method: ${method}`)
      return
    }
    if (
      method.startsWith('fleet.') &&
      (!deviceWindow || !('protocol' in socket) || socket.protocol !== deviceWindow)
    ) {
      respondError(socket, id, ErrorCode.FORBIDDEN, 'Manage devices from the Syntax desktop app.')
      return
    }
    // Only the new phone operations require proof. Existing RPCs also serve
    // dev renderers, CLI clients and access-token windows on headless hosts.
    if (!isPerson(socket) && personMethods.has(method)) {
      respondError(socket, id, ErrorCode.FORBIDDEN, 'Use the app or a paired phone.')
      return
    }
    // A schedule starts an agent with nobody there: only the person, in the app's own window or
    // on a paired phone, makes or changes one. See SCHEDULE_WRITES.
    if (SCHEDULE_WRITES.has(method) && !isPerson(socket)) {
      respondError(socket, id, ErrorCode.FORBIDDEN, new ScheduleWindowOnlyError().message)
      return
    }
    // A limit reset spends something of the person's plan: only the app's own window opens
    // that dialog or types into it, never another program on this computer.
    if (
      clientKind(socket) !== 'desktop' &&
      (method === 'usage.openLimitReset' ||
        ((method === 'terminal.input' ||
          (phoneLinks.has(socket) && method.startsWith('terminal.'))) &&
          limitResetTerminals.has(terminalIdOf(params))))
    ) {
      respondError(socket, id, ErrorCode.FORBIDDEN, LIMIT_RESET_WINDOW_ONLY)
      return
    }
    if (
      phoneLinks.has(socket) &&
      method.startsWith('terminal.') &&
      terminalIdOf(params) &&
      !terminalViews.known(terminalIdOf(params), socket.deviceId)
    ) {
      respondError(socket, id, ErrorCode.FORBIDDEN, 'This terminal is not available.')
      return
    }
    // Stopping a background task ends work a chat's agent started for the person: only the
    // person asks for it, never another program on this computer.
    if (method === 'backgroundTasks.stop' && !isPerson(socket)) {
      respondError(socket, id, ErrorCode.FORBIDDEN, BACKGROUND_TASK_STOP_WINDOW_ONLY)
      return
    }
    // Working until a command passes runs that command and sends the agent on by itself: only
    // the person starts it, in the app's own window or on a paired phone. Anyone may end it.
    if (method === 'thread.setUntil' && !isPerson(socket)) {
      respondError(socket, id, ErrorCode.FORBIDDEN, UNTIL_WINDOW_ONLY)
      return
    }
    // A check uses the person's plan on an agent of their choice: only the person starts or
    // stops one.
    if ((method === 'thread.checkTurn' || method === 'thread.stopCheck') && !isPerson(socket)) {
      respondError(socket, id, ErrorCode.FORBIDDEN, TURN_CHECK_WINDOW_ONLY)
      return
    }
    const finish = link && phoneRequests.begin(link, method as keyof typeof phonePolicy, id)
    if (
      link &&
      (!finish ||
        Buffer.byteLength(raw) >
          (method === 'attachments.saveImage' ? 35_000_000 : 4 * 1024 * 1024))
    ) {
      finish?.()
      respondError(
        socket,
        id,
        ErrorCode.BAD_REQUEST,
        'This request is too large, repeated or busy.',
      )
      return
    }
    try {
      await dispatch(socket, method, params, id, parsed, once)
    } finally {
      finish?.()
    }
  }

  async function dispatch(
    socket: ClientSocket,
    method: MethodName,
    params: unknown,
    id: string,
    parsed: unknown,
    once: string | undefined,
  ) {
    lastRequestAt = Date.now()
    lastAsked = method
    // Store reads that arrived in the same batch answer first; see PROVIDER_READS.
    if (PROVIDER_READS.has(method)) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (!backgroundStarted && openingChats.size > 0) await chatsOpened()
    }
    const createsSession = method === 'thread.start' || method === 'sideChat.start'
    let releaseClaim: (() => void) | undefined
    if (createsSession) historySessionStarts += 1
    try {
      const providerOnly =
        phoneLinks.has(socket) && (method === 'providers.update' || method === 'providers.install')
      if (phoneLinks.has(socket)) {
        if (
          method === 'providers.launch' &&
          params &&
          typeof params === 'object' &&
          Object.keys(params).some(
            (key) => !['provider', 'agent', 'accountId', 'columns', 'rows'].includes(key),
          )
        )
          throw Error('Choose a sign-in on this computer.')
        const input = providerOnly ? onlyProvider(params, method === 'providers.install') : params
        params = parseParams(method, input)
        await checkPhonePaths(
          method as keyof typeof phonePolicy,
          params,
          store,
          resolveWorkspacePath,
          attachmentDirectory,
        )
        if (!phoneAccess.ownsLink(socket as PhoneLinkSocket)) return
      }
      if (phoneLinks.has(socket)) releaseClaim = phoneRequests.claim(method, params)
      // Whatever anything but the proven window does to a chat (a prompt, an answer to any
      // approval or question, its provider, settings or access mode) is not covered by computer
      // use allowed at the computer: that permission goes first. See CHAT_READS.
      const changedChat = chatChangedBy(method, params)
      if (changedChat !== undefined && clientKind(socket) !== 'desktop') {
        orchestrator.withdrawComputerUse(changedChat)
      }
      const work = () => route(socket, method, params, id)
      // A paired phone asks again only for what it asked itself.
      const asker = `${clientKind(socket)}${socket.deviceId ? ` ${socket.deviceId}` : ''}`
      const answer =
        once === undefined
          ? work()
          : answers.once(`${asker} ${method} ${once}`, work, { failures: true })
      if (method === 'thread.history') {
        openingChats.add(answer)
        void answer.catch(() => undefined).finally(() => openingChats.delete(answer))
      }
      const result = await answer
      releaseClaim = undefined
      if (
        /^(providers\.update(Account)?(Context|Runtime)Settings?|auth\.(signOut|useApiKey)|backgroundModel\.updateSettings)$/.test(
          method,
        )
      )
        push.broadcast('agentSettings.changed', {})
      if (LIST_CHANGES.has(method) || titleApplied(method, result)) announceListChange()
      if (
        socket.readyState === socket.OPEN &&
        (!phoneLinks.has(socket) || phoneAccess.ownsLink(socket as PhoneLinkSocket))
      ) {
        const frame = serializeSuccessResponse(
          id,
          phoneLinks.has(socket)
            ? method === 'auth.status'
              ? result
              : agentMethods.has(method)
                ? settingsResult(method, result)
                : phoneResult(method, result)
            : result,
        )
        if (phoneLinks.has(socket))
          push.reply(socket, phoneSnapshot(id, method, parsed, frame), method)
        else push.reply(socket, frame)
        if (method === 'projects.list') reportStartupMilestone('server-projects-sent')
      }
    } catch (error) {
      releaseClaim?.()
      if (method.startsWith('github.')) {
        respondError(
          socket,
          id,
          ErrorCode.INTERNAL,
          'Check the GitHub CLI on your computer and try again.',
        )
        return
      }
      if ((phoneLinks.has(socket) && agentMethods.has(method)) || method === 'auth.useApiKey') {
        respondError(
          socket,
          id,
          ErrorCode.INTERNAL,
          'Could not change or read these settings. Check the account and try again.',
        )
        return
      }
      if (
        phoneLinks.has(socket) &&
        /^(auth|mcp|skills|accounts|backgroundModel)\./.test(method) &&
        !method.startsWith('backgroundModel.generate')
      ) {
        respondError(
          socket,
          id,
          ErrorCode.INTERNAL,
          'Check the settings on your computer and try again.',
        )
        return
      }
      if (error instanceof InvalidParamsError) {
        respondError(socket, id, ErrorCode.BAD_REQUEST, error.message, error.detail)
        return
      }
      if (error instanceof UnknownMethodError) {
        respondError(socket, id, ErrorCode.BAD_REQUEST, error.message)
        return
      }
      if (error instanceof InvalidHistoryCursorError) {
        respondError(socket, id, ErrorCode.BAD_REQUEST, error.message)
        return
      }
      if (error instanceof ComputerUseAllowRefusedError || error instanceof AppAskRefusedError) {
        respondError(socket, id, ErrorCode.FORBIDDEN, error.message)
        return
      }
      respondError(
        socket,
        id,
        error instanceof StaleDiffSnapshotError ? ErrorCode.STALE_SNAPSHOT : ErrorCode.INTERNAL,
        clientErrorMessage(error),
      )
    } finally {
      if (createsSession) historySessionStarts -= 1
      if (method === 'projects.list' && projectsSentAt === undefined) startOnceServed()
    }
  }

  /** The chats a window opens have their first page, or take longer than a moment. */
  async function chatsOpened(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, OPENING_CHAT_WAIT_MS)
    })
    await Promise.race([Promise.allSettled(openingChats), waited])
    clearTimeout(timer)
  }

  async function route(
    socket: ClientSocket,
    method: MethodName,
    params: unknown,
    requestId: string,
  ): Promise<unknown> {
    function setupJob(
      size: { columns: number; rows: number },
      target: string,
      start: () => string,
    ) {
      if (!phoneLinks.has(socket)) return setupTerminal(start())
      // Keep setup jobs out of workspace lists. Watch, reconnect and unpair use the
      // same terminal directory as shells, including its per-device limits.
      if (!phoneAccess.ownsLink(socket as PhoneLinkSocket)) throw Error('Phone disconnected.')
      const owner = JSON.stringify(['setup', socket.deviceId, method, target])
      return terminalViews.open(socket, { ...size, folder: '', owner }, () =>
        setupTerminal(start()),
      )
    }
    let replacedServer: import('@harness/contracts').McpServer | undefined
    async function serverIdFor(p: MethodParams<'mcp.list'>, key: string) {
      if (!phoneLinks.has(socket)) return key
      const { servers } = await orchestrator.listMcpServers(p.provider, p.projectPath, p.accountId)
      if (!phoneAccess.ownsLink(socket as PhoneLinkSocket)) throw Error('Phone disconnected.')
      const id = inventoryId(servers, key)
      const entry = servers.find((server) => server.id === id)
      if (method === 'mcp.update' || method === 'mcp.remove') replacedServer = entry
      if (
        method === 'mcp.update' &&
        (entry?.scope !== 'project' || entry.transport?.type !== 'http')
      )
        throw Error('Edit this server on the computer.')
      return id
    }
    if (
      phoneLinks.has(socket) &&
      (method.startsWith('mcp.') || method === 'skills.installFromFolder')
    ) {
      const { projectPath } = parseParams('mcp.list', params)
      if (!store.projects().some((project) => project.path === projectPath))
        throw Error('Choose an open project.')
    }
    function requireLiveLink() {
      if (phoneLinks.has(socket) && !phoneAccess.ownsLink(socket as PhoneLinkSocket))
        throw Error('Phone disconnected.')
    }
    function requirePreview(value: unknown) {
      if (!value && clientKind(socket) === 'phone')
        throw new Error('Update Syntax on your phone and review the changes again.')
    }
    async function checkCheckout(path: string, expected?: ExpectedCheckout, target?: string) {
      requirePreview(expected?.version)
      if (!expected) return
      if (expected.version && (await readWorkspaceDiff(path)).version !== expected.version)
        throw new Error('The files changed. Review them again.')
      await checkHead(path, expected, runGitCommand, target)
      requireLiveLink()
    }
    switch (method) {
      case 'client.capabilities': {
        const capabilities = parseParams(method, params)
        previewCapture.setCapability(socket, capabilities.previewCapture)
        browserCommands.setCapability(
          socket,
          capabilities.browserTools,
          capabilities.browserThreads,
        )
        appCommands.setCapability(socket, capabilities.appTools, capabilities.browserThreads)
        return {}
      }

      case 'app.result':
        appCommands.complete(socket, parseParams(method, params))
        return {}

      case 'browser.result':
        browserCommands.complete(socket, parseParams(method, params))
        return {}

      case 'preview.captureResult':
        previewCapture.complete(socket, parseParams(method, params))
        return {}

      case 'system.info':
        return {
          serverVersion: SERVER_VERSION,
          protocolVersion: PROTOCOL_VERSION,
          platform: process.platform,
          ...(phoneLinks.has(socket) ? { hosts: phoneAccess.hosts() } : {}),
        }

      case 'system.panicStop':
        return orchestrator.panicStop()

      case 'system.updateCheck':
        return checkForUpdates()

      case 'feedback.status':
        return feedback.status()

      case 'feedback.preview':
        return feedback.preview(parseParams(method, params))

      case 'feedback.submit':
        return feedback.submit(parseParams(method, params))

      case 'search.sessions':
        return store.searchSessionsAside(parseParams(method, params))

      case 'pullRequests.list': {
        const p = parseParams(method, params)
        return (await pullRequestService()).list(
          repositoryCandidates(
            chatFolders,
            store.projects().map((project) => project.path),
          ),
          p.refresh ?? false,
        )
      }

      case 'pullRequests.setup': {
        const p = parseParams(method, params)
        const { githubSetupCommand } = await import('./pull-requests.js')
        const command = githubSetupCommand(p.action)
        return {
          terminalId: setupTerminal(
            p.action === 'install'
              ? orchestrator.installProvider('github-cli', command, p.columns, p.rows)
              : orchestrator.launchProviderLogin('github-cli', command, p.columns, p.rows),
          ),
        }
      }

      case 'pullRequests.detail': {
        const p = parseParams(method, params)
        const detail = await (
          await pullRequestService()
        ).detail(
          p.repository,
          p.number,
          repositoryCandidates(
            chatFolders,
            store.projects().map((project) => project.path),
          ),
          p.refresh ?? false,
        )
        return { ...detail, checksRevision: true, checksCheckout: true }
      }

      case 'pullRequests.files': {
        const p = parseParams(method, params)
        return (await pullRequestService()).files(
          p.repository,
          p.number,
          { headRefOid: p.expectedHeadOid, baseRefOid: p.expectedBaseOid },
          p.page ?? 1,
          p.refresh ?? false,
        )
      }

      case 'pullRequests.metadataOptions': {
        const p = parseParams(method, params)
        return (await pullRequestService()).metadataOptions(p.repository, p.refresh ?? false)
      }

      case 'pullRequests.action': {
        const p = parseParams(method, params)
        try {
          requirePreview(p.expectedRevision)
          const service = await pullRequestService()
          if (p.expectedRevision) {
            const d = await service.detail(
              p.repository,
              p.number,
              repositoryCandidates(
                chatFolders,
                store.projects().map((project) => project.path),
              ),
              true,
            )
            if (
              d.headRefOid !== p.expectedRevision.head ||
              d.baseRefOid !== p.expectedRevision.base ||
              d.baseRefName !== p.expectedRevision.baseName
            )
              throw new Error('The pull request changed. Refresh and check it again.')
          }
          requireLiveLink()
          return await service.action(p.repository, p.number, p.action)
        } finally {
          // Even a failed action may have changed the pull request on GitHub.
          void checkoutPullRequests?.then(
            (service) => service.invalidateRepository(p.repository),
            () => {},
          )
        }
      }

      case 'pullRequests.forCheckout': {
        const p = parseParams(method, params)
        const checkout = workspaceForRequest(store, p)
        return (await checkoutPullRequestService()).forCheckout(checkout, p.refresh ?? false)
      }

      case 'pullRequests.create': {
        const p = parseParams(method, params)
        const checkout = workspaceForRequest(store, p)
        requirePreview(p.expectedCheckout)
        return (await checkoutPullRequestService()).create(checkout, p)
      }

      case 'pullRequests.checkout': {
        const p = parseParams(method, params)
        const checkout = resolveWorkspacePath(p.path)
        try {
          return await orchestrator.whileCheckoutIdle(checkout, async () => {
            const service = await checkoutPullRequestService()
            if (p.expectedHeadOid) {
              const detail = await (
                await pullRequestService()
              ).detail(
                p.repository,
                p.number,
                repositoryCandidates(
                  chatFolders,
                  store.projects().map((project) => project.path),
                ),
                true,
              )
              if (
                detail.headRefOid !== p.expectedHeadOid ||
                (socket.deviceId && detail.localProjectPath !== p.path)
              )
                throw Error('The pull request changed. Refresh and check it again.')
            }
            await checkCheckout(checkout, p.expectedCheckout)
            requireLiveLink()
            return service.checkout(checkout, p)
          })
        } finally {
          // The checkout's branch, and so its pull request, changed.
          checkoutChanged(checkout)
        }
      }

      case 'pullRequests.image':
        return (await pullRequestService()).images.image(parseParams(method, params).url)

      case 'providers.list': {
        const providers = await (await providerService()).detectProviders()
        // Another window may still say that one of them is missing: the setup is a window too.
        if (newAgents(providerStatuses, providers)) push.broadcast('agentSettings.changed', {})
        providerStatuses = providers
        if (phoneLinks.has(socket)) {
          return {
            providers: providers.map((p) => ({
              ...p,
              apiKey: PROVIDER_CAPABILITIES[p.id].apiKey,
              signOut: PROVIDER_CAPABILITIES[p.id].signOut,
            })),
          }
        }
        return { providers }
      }

      case 'providers.executablePaths':
        parseParams(method, params)
        return store.providerExecutablePaths()

      case 'providers.updateExecutablePath': {
        const p = parseParams(method, params)
        const paths = updateProviderExecutablePath(store, p.source, p.path)
        invalidateCliProbes()
        updatesService = undefined
        return paths
      }

      case 'providers.contextSettings':
        parseParams(method, params)
        return orchestrator.contextSettings()

      case 'providers.updateContextSettings': {
        const p = parseParams(method, params)
        return orchestrator.updateContextSettings(p.provider, p.settings)
      }

      case 'providers.runtimeSettings':
        parseParams(method, params)
        return orchestrator.runtimeSettings()

      case 'providers.updateRuntimeSettings': {
        const p = parseParams(method, params)
        return orchestrator.updateRuntimeSettings(p.provider, p.runtime)
      }

      case 'providers.accountRuntimeSettings':
        parseParams(method, params)
        return { accounts: [...orchestrator.accountRuntimeSettings()] }

      case 'providers.updateAccountRuntimeSetting': {
        const p = parseParams(method, params)
        return {
          accounts: [
            ...orchestrator.updateAccountRuntimeSetting(p.provider, p.accountId, p.runtime),
          ],
        }
      }

      case 'providers.accountContextSettings':
        parseParams(method, params)
        return { accounts: [...orchestrator.accountContextSettings()] }

      case 'providers.updateAccountContextSettings':
        return {
          accounts: [...orchestrator.updateAccountContextSettings(parseParams(method, params))],
        }

      case 'providers.updates':
        return {
          updates: await (await providerUpdates()).list(parseParams(method, params).refresh),
        }

      case 'providers.update': {
        const p = parseParams(method, params)
        const command = await (await providerUpdates()).commandFor(p.provider)
        return {
          terminalId: setupJob(p, p.provider, () =>
            orchestrator.installProvider(
              `update:${p.provider}`,
              selectedProviderShellCommand(p.provider, command),
              p.columns,
              p.rows,
              socket.deviceId,
            ),
          ),
        }
      }

      case 'harnesses.list':
        return { harnesses: orchestrator.listCustomHarnesses() }

      case 'harnesses.upsert':
        return {
          harness: orchestrator.upsertCustomHarness(parseParams(method, params)),
        }

      case 'harnesses.verify': {
        const p = parseParams(method, params)
        return {
          verification: await orchestrator.verifyCustomHarness(p.harness, p.workspacePath),
        }
      }

      case 'harnesses.remove': {
        const p = parseParams(method, params)
        orchestrator.removeCustomHarness(p.harnessId)
        return {}
      }

      case 'providers.install': {
        const p = parseParams(method, params)
        if (phoneLinks.has(socket) && p.agent !== undefined) {
          const { findAgentSpec } = await import('@harness/adapter-acp/agents')
          if (p.provider !== 'acp' || !providerOffered(p.provider) || !findAgentSpec(p.agent))
            throw new Error('Choose an agent offered by this computer.')
        }
        const { installCommandFor } = await import('./providers.js')
        const command = await installCommandFor(p.provider, p.agent)
        const target = p.agent ? `${p.provider}:${p.agent}` : p.provider
        return {
          terminalId: setupJob(p, target, () =>
            orchestrator.installProvider(target, command, p.columns, p.rows, socket.deviceId),
          ),
        }
      }

      case 'providers.launch': {
        const p = parseParams(method, params)
        // The CLI signs in as the account in its folder; a custom harness has no other.
        const accountId = sourceAccount(p.agent, p.accountId)
        const environment = accounts.environment(p.provider, accountId)
        const { launchCommandFor } = await import('./providers.js')
        const command = await launchCommandFor(p.provider, p.agent)
        const target = p.agent ? `${p.provider}:${p.agent}` : p.provider
        const account =
          accountId === undefined || accountId === DEFAULT_ACCOUNT_ID
            ? undefined
            : { id: accountId, environment }
        // A CLI whose sign-in no variable of its own moves gets the ones kept for it
        // (signed-out-start.ts), in its sign-in terminal as in every other start.
        const kept = commandEnvironment(command.split(' ')[0] ?? command)
        return {
          terminalId: setupJob(p, JSON.stringify([target, accountId]), () =>
            orchestrator.launchProviderLogin(
              target,
              selectedProviderShellCommand(
                p.provider === 'acp' && p.agent ? `acp:${p.agent}` : p.agent ? '' : p.provider,
                command,
              ),
              p.columns,
              p.rows,
              account,
              kept,
              socket.deviceId,
            ),
          ),
        }
      }

      case 'mcp.list': {
        const p = parseParams(method, params)
        return orchestrator.listMcpServers(p.provider, p.projectPath, p.accountId)
      }

      case 'commands.list': {
        const p = parseParams(method, params)
        return orchestrator.listCommands(p.provider, p.projectPath, p.threadId)
      }

      case 'mcp.add': {
        const p = parseParams(method, params)
        if (phoneLinks.has(socket)) {
          if (!p.server.enabled) p.server.id = await serverIdFor(p, p.server.id)
          else if (!/^[a-zA-Z0-9._-]{1,128}$/.test(p.server.id)) throw Error('Check the name.')
          savePhoneServer(p.server, (server) =>
            orchestrator.addMcpServer(p.provider, p.projectPath, server),
          )
        } else orchestrator.addMcpServer(p.provider, p.projectPath, p.server)
        return {}
      }

      case 'mcp.update': {
        const p = parseParams(method, params)
        if (phoneLinks.has(socket)) {
          if (!p.server.enabled) throw Error('Use Remove instead.')
          p.server.id = await serverIdFor(p, p.server.id)
          savePhoneServer(p.server, (server) =>
            orchestrator.updateMcpServer(p.provider, p.projectPath, server),
          )
          retirePhoneHeaders(replacedServer)
        } else orchestrator.updateMcpServer(p.provider, p.projectPath, p.server)
        return {}
      }

      case 'mcp.remove': {
        const p = parseParams(method, params)
        const serverId = await serverIdFor(p, p.serverId)
        const on = replacedServer && switchedOn(replacedServer)
        if (on) orchestrator.updateMcpServer(p.provider, p.projectPath, on)
        else {
          orchestrator.removeMcpServer(p.provider, p.projectPath, serverId)
          retirePhoneHeaders(replacedServer)
        }
        return {}
      }

      case 'mcp.reload': {
        const p = parseParams(method, params)
        await orchestrator.reloadMcpServers(p.provider, p.projectPath)
        return {}
      }

      case 'mcp.startOAuth': {
        const p = parseParams(method, params)
        const login = await orchestrator.startMcpOAuth(
          p.provider,
          p.projectPath,
          await serverIdFor(p, p.serverId),
          p.accountId,
        )
        if (!socket.deviceId) return login
        const handle = randomUUID()
        try {
          if (!phoneAccess.ownsLink(socket as PhoneLinkSocket)) throw Error('Phone disconnected.')
          // OAuth state stays in the computer's browser.
          pendingOAuth.set(handle, {
            device: socket.deviceId,
            provider: p.provider,
            project: p.projectPath,
            login: login.loginId,
          })
          await openLoginPage(login.authUrl)
          return { loginId: handle }
        } catch (error) {
          pendingOAuth.delete(handle)
          await orchestrator.cancelMcpOAuth(p.provider, p.projectPath, login.loginId)
          throw error
        }
      }

      case 'mcp.cancelOAuth': {
        const p = parseParams(method, params)
        if (socket.deviceId) {
          const entry = pendingOAuth.get(p.loginId)
          if (
            !entry ||
            entry.device !== socket.deviceId ||
            entry.provider !== p.provider ||
            entry.project !== p.projectPath
          )
            throw Error('Sign-in is no longer active.')
          pendingOAuth.delete(p.loginId)
          await orchestrator.cancelMcpOAuth(p.provider, p.projectPath, entry.login)
        } else await orchestrator.cancelMcpOAuth(p.provider, p.projectPath, p.loginId)
        return {}
      }

      case 'mcp.signOut': {
        const p = parseParams(method, params)
        await orchestrator.signOutMcpServer(
          p.provider,
          p.projectPath,
          await serverIdFor(p, p.serverId),
          p.accountId,
        )
        return {}
      }

      case 'mcp.reconnect': {
        const p = parseParams(method, params)
        await orchestrator.reconnectMcpServer(
          p.provider,
          p.projectPath,
          await serverIdFor(p, p.serverId),
          p.accountId,
        )
        return {}
      }

      case 'mcp.removeInherited': {
        const p = parseParams(method, params)
        await orchestrator.removeInheritedMcpServer(
          p.provider,
          p.projectPath,
          await serverIdFor(p, p.serverId),
          p.accountId,
        )
        return {}
      }

      case 'skills.list': {
        const p = parseParams(method, params)
        return orchestrator.listSkills(p.provider, p.projectPath, p.accountId)
      }

      case 'skills.setEnabled': {
        const p = parseParams(method, params)
        const skillId = phoneLinks.has(socket)
          ? inventoryId(
              (await orchestrator.listSkills(p.provider, p.projectPath, p.accountId)).skills,
              p.skillId,
            )
          : p.skillId
        return {
          enabled: await orchestrator.setSkillEnabled(
            p.provider,
            p.projectPath,
            skillId,
            p.enabled,
            p.accountId,
          ),
        }
      }

      case 'skills.installFromFolder': {
        const p = parseParams(method, params)
        return {
          skill: await orchestrator.installSkillFromFolder(
            p.provider,
            p.projectPath,
            p.folderPath,
            p.accountId,
          ),
        }
      }

      case 'auth.status': {
        const p = parseParams(method, params)
        const account = await orchestrator.account(p.provider, p.agent, p.accountId)
        // A custom harness may sign in as someone else; only the CLI's own check names the account.
        if (p.agent === undefined) accounts.recordIdentity(p.provider, p.accountId, account)
        if (phoneLinks.has(socket)) {
          const pendingLoginId =
            socket.deviceId && !p.agent && !account.signedIn
              ? phoneLogins.pending(socket.deviceId, p.provider, p.accountId)
              : undefined
          return { signedIn: account.signedIn, ...(pendingLoginId ? { pendingLoginId } : {}) }
        }
        return account
      }

      case 'auth.startLogin': {
        const p = parseParams(method, params)
        const device = phoneLinks.has(socket) ? socket.deviceId : undefined
        const existing = device && phoneLogins.pending(device, p.provider, p.accountId)
        if (existing) return { loginId: existing }
        const login = await orchestrator.startLogin(p.provider, p.accountId)
        if (!device) return login
        if (!phoneAccess.ownsLink(socket as PhoneLinkSocket)) {
          await orchestrator.cancelLogin(p.provider, login.loginId, p.accountId)
          throw Error('Phone disconnected.')
        }
        const loginId = phoneLogins.remember(device, p.provider, p.accountId, login.loginId)
        try {
          if (login.authUrl) await openLoginPage(login.authUrl)
          return { loginId }
        } catch (error) {
          phoneLogins.end(p.provider, p.accountId, login.loginId)
          await orchestrator.cancelLogin(p.provider, login.loginId, p.accountId)
          throw error
        }
      }

      case 'auth.cancelLogin': {
        const p = parseParams(method, params)
        const login = phoneLinks.has(socket)
          ? phoneLogins.resolve(socket.deviceId ?? '', p.provider, p.accountId, p.loginId)
          : p.loginId
        await orchestrator.cancelLogin(p.provider, login, p.accountId)
        phoneLogins.end(p.provider, p.accountId, login)
        return {}
      }

      case 'auth.useApiKey': {
        const p = parseParams(method, params)
        const account = await orchestrator.useApiKey(p.provider, p.apiKey, p.accountId)
        accounts.recordIdentity(p.provider, p.accountId, account)
        return account
      }

      case 'auth.signOut': {
        const p = parseParams(method, params)
        await orchestrator.signOut(p.provider, p.agent, p.accountId)
        return {}
      }

      case 'accounts.list':
        return accounts.list(parseParams(method, params).provider)

      case 'accounts.detect':
        parseParams(method, params)
        return { found: accounts.detect() }

      case 'accounts.create': {
        const p = parseParams(method, params)
        const home = phoneLinks.has(socket) ? offeredHome(p, () => accounts.detect()) : p.home
        const account = accounts.create(p.provider, p.label, home)
        // A folder the user brought may already hold a sign-in. Ask it once who
        // that is, as after a sign-in, so the account does not read as signed
        // out until someone signs in there again. A new folder holds none.
        if (!account.managed) {
          void orchestrator
            .account(p.provider, undefined, account.id)
            .then((read) => accounts.recordIdentity(p.provider, account.id, read))
            .catch(() => undefined)
        }
        return { account }
      }

      case 'accounts.rename': {
        const p = parseParams(method, params)
        return { account: accounts.rename(p.provider, p.accountId, p.label) }
      }

      case 'accounts.remove': {
        const p = parseParams(method, params)
        // Refused before anything stops: the default account, a gone one, a brought folder to delete.
        const removal = accounts.removal(p.provider, p.accountId, p.deleteHome ?? false)
        // Refused while a chat on it works. Otherwise the account stops resolving
        // first, so nothing new starts in its folder; then what runs as it stops
        // (Windows would not let the folder go), and the folder is deleted last.
        await orchestrator.releaseAccount(p.provider, p.accountId, removal.unregister)
        await removal.deleteFolder()
        return {}
      }

      case 'accounts.pool':
        return orchestrator.accountPool(parseParams(method, params).provider)

      case 'accounts.setActive': {
        const p = parseParams(method, params)
        accounts.setActive(p.provider, p.accountId)
        const previous = store.composerDefaults()
        const defaults = activeComposerChoice(previous, p)
        if (defaults && defaults !== previous) {
          store.setComposerDefaults(defaults)
          push.broadcast('composer.defaults', { defaults })
        }
        return {}
      }

      case 'workspace.info': {
        const p = parseParams(method, params)
        return readWorkspace(resolveWorkspacePath(p.path))
      }

      case 'workspace.branches': {
        const p = parseParams(method, params)
        return workspaceBranches(resolveWorkspacePath(p.path))
      }

      case 'workspace.switchBranch': {
        const p = parseParams(method, params)
        return orchestrator.switchBranch(p.path, p.branch, (path) =>
          checkCheckout(path, p.expectedCheckout, p.branch),
        )
      }

      case 'workspace.diff': {
        const p = parseParams(method, params)
        return readWorkspaceDiff(workspaceForRequest(store, p))
      }

      case 'workspace.commit': {
        const p = parseParams(method, params)
        const checkout = workspaceForRequest(store, p)
        const request = { message: p.message, includeUntracked: p.includeUntracked }
        return stoppable(checkout, (signal) =>
          orchestrator.whileCheckoutIdle(checkout, async () => {
            await checkCheckout(checkout, p.expectedCheckout)
            return commitCheckout(checkout, request, runGitCommand, signal)
          }),
        )
      }

      case 'workspace.commitFiles': {
        const p = parseParams(method, params)
        const checkout = workspaceForRequest(store, p)
        const { message, files, without } = p
        return stoppable(checkout, (signal) =>
          orchestrator.whileCheckoutIdle(checkout, async () => {
            await checkCheckout(checkout, p.expectedCheckout)
            return without
              ? commitParts(checkout, { message, files, without }, runGitCommand, signal)
              : commitFiles(checkout, { message, files }, runGitCommand, signal)
          }),
        )
      }

      case 'workspace.undoCommit': {
        const p = parseParams(method, params)
        const checkout = workspaceForRequest(store, p)
        try {
          await orchestrator.whileCheckoutIdle(checkout, async () => {
            await checkCheckout(checkout, p.expectedCheckout)
            return undoCommit(checkout, p.commit, runGitCommand, p.expectedCheckout)
          })
          return {}
        } finally {
          checkoutChanged(checkout)
        }
      }

      case 'workspace.createBranch': {
        const p = parseParams(method, params)
        const checkout = workspaceForRequest(store, p)
        try {
          return await orchestrator.whileCheckoutIdle(checkout, async () => {
            await checkCheckout(checkout, p.expectedCheckout)
            return createCheckoutBranch(checkout, p.branch, runGitCommand, p.expectedCheckout)
          })
        } finally {
          // The checkout's branch, and so its pull request, changed.
          checkoutChanged(checkout)
        }
      }

      case 'workspace.push': {
        const p = parseParams(method, params)
        const checkout = workspaceForRequest(store, p)
        try {
          requirePreview(p.expectedCheckout)
          return await stoppable(checkout, (signal) =>
            p.expectedCheckout
              ? orchestrator.whileCheckoutIdle(checkout, () => {
                  requireLiveLink()
                  return pushCheckout(checkout, runGitCommand, signal, p.expectedCheckout)
                })
              : pushCheckout(checkout, runGitCommand, signal),
          )
        } finally {
          // New commits on a pull request's head restart its checks.
          checkoutChanged(checkout)
        }
      }

      case 'workspace.stopWrites': {
        const p = parseParams(method, params)
        return { stopped: stopWrites(workspaceForRequest(store, p)) }
      }

      case 'models.list': {
        const p = parseParams(method, params)
        return { models: await orchestrator.listModels(p.provider, p.agent, p.accountId) }
      }

      case 'backgroundModel.settings':
        return orchestrator.backgroundModelSettings()

      case 'backgroundModel.updateSettings':
        return orchestrator.updateBackgroundModelPreference(parseParams(method, params))

      case 'backgroundModel.generateTitle': {
        const p = parseParams(method, params)
        return orchestrator.generateBackgroundTitle(p.threadId, p.prompt, p.expectedTitle)
      }

      case 'backgroundModel.generateCommitMessage': {
        const p = parseParams(method, params)
        const all = await readWorkspaceDiff(workspaceForRequest(store, p))
        const only = p.files && new Set(p.files)
        const left = new Set(p.without?.flatMap((one) => one.hunks))
        const diff = {
          ...all,
          files: all.files
            .filter((one) => !only || only.has(one.path))
            .map((one) =>
              left.size === 0
                ? one
                : { ...one, hunks: one.hunks.filter((hunk) => !left.has(hunk.id)) },
            ),
        }
        return { message: await orchestrator.generateBackgroundCommitMessage(diff, p.threadId) }
      }

      case 'voice.status': {
        const p = parseParams(method, params)
        return orchestrator.voiceStatus(p.provider)
      }

      case 'voice.transcribe':
        return orchestrator.transcribeVoice(parseParams(method, params))

      case 'voice.cancel': {
        const p = parseParams(method, params)
        orchestrator.cancelVoice(p.requestId)
        return {}
      }

      case 'acp.agents': {
        if (!providerOffered('acp')) return { agents: [] }
        const { acpCanSignOut, detectAgents } = await import('@harness/adapter-acp/agents')
        const { listedSetup } = await import('./providers.js')
        const agents = await detectAgents()
        return {
          agents: agents.map((agent) => {
            const { id, name, installed, verified, install, setup, problem, maker } = agent
            return {
              id,
              name,
              installed,
              verified,
              setup: listedSetup(setup),
              signOut: acpCanSignOut(agent),
              ...(!(install === undefined) ? { install } : {}),
              ...(!(problem === undefined) ? { problem } : {}),
              ...(!(maker === undefined) ? { maker } : {}),
            }
          }),
        }
      }

      case 'projects.list': {
        reportStartupMilestone('server-projects-requested')
        historySchedule.activity()
        lifecycleScheduler.refreshIfDue()
        const projects = store.projects()
        const threads = store.sidebarThreads()
        const queuedThreadIds = store.queuedThreadIds()
        reportStartupMilestone('server-projects-store-ready')
        const projected = projectList(projects, threads, queuedThreadIds, projectListState)
        reportStartupMilestone('server-projects-projected')
        const revision = listRevisions.revisionOf(projected)
        const serialized = serializeProjectList(projected)
        reportStartupMilestone('server-projects-serialized')
        if (revision === undefined) return serialized
        // The cached list without the revision, which changes while the list stays the same.
        return new SerializedResult(`${serialized.json.slice(0, -1)},"revision":${revision}}`)
      }

      case 'projects.browse': {
        const p = parseParams(method, params)
        return browseFolders(p.path, {
          projects: new Set(store.projects().map((project) => project.path)),
        })
      }

      case 'fleet.status':
        parseParams(method, params)
        if (!fleet) throw new Error('Unable to open fleet.sqlite. Check the app data folder.')
        return fleet.status()

      case 'fleet.act':
        if (!fleet) throw new Error('Unable to open fleet.sqlite. Check the app data folder.')
        return fleet.act(parseParams(method, params))

      case 'chatImport.scan':
        parseParams(method, params)
        return chatImport.scan()

      case 'chatImport.start': {
        const p = parseParams(method, params)
        return 'workspace' in p ? chatImport.startWorkspace(p.workspace) : chatImport.start(p.chats)
      }

      case 'chatImport.stop':
        parseParams(method, params)
        return chatImport.stop()

      case 'projects.add': {
        const p = parseParams(method, params)
        const project = addProjectFolder(store, p.path, p.name)
        refreshProviderHistory()
        return project
      }

      case 'projects.createChatFolder': {
        const project = store.addProject(createChatFolder(chatFolders))
        return { ...project, chat: true as const }
      }

      case 'projects.pin': {
        const p = parseParams(method, params)
        store.setPinned(p.path, p.pinned)
        return {}
      }

      case 'projects.rename': {
        const p = parseParams(method, params)
        store.renameProject(p.path, p.name)
        return {}
      }

      case 'projects.remove': {
        const p = parseParams(method, params)
        // An isolated session's checkout can only be discarded through its
        // own thread id, and removing the project hides every one of them
        // from the sidebar — so the worktree and its branch would survive
        // with nothing left able to reach them. Refuse instead, naming what
        // the user has to deal with first.
        const isolated = store.threads(p.path).filter((thread) => thread.worktreeBranch)
        if (isolated.length > 0) {
          throw new Error(
            `${isolated.length} isolated session${isolated.length === 1 ? '' : 's'} in this project still ` +
              `own a private checkout. Discard or keep those first.`,
          )
        }
        // The sidebar entry can disappear while its history remains available
        // when the project is added again. Running processes still need an
        // owner, so stop them — but do not archive the chats, or none of them
        // could be continued after the project is added back.
        const chatless = store.threads(p.path).length === 0
        await Promise.all(store.threads(p.path).map((thread) => orchestrator.stopThread(thread.id)))
        orchestrator.forgetProject(p.path)
        store.removeProject(p.path)
        // A folder made for a chat that never started goes with it, while it is empty.
        if (chatless) removeEmptyChatFolder(chatFolders, p.path)
        return {}
      }

      case 'terminal.list': {
        const folder = workspaceForRequest(store, parseParams(method, params))
        const viewer = socket.deviceId
          ? { id: socket.deviceId, nameOf: (id: string) => phoneAccess.deviceName(id) }
          : undefined
        const terminals = terminalViews.list(folder, viewer).map((tab) => ({
          ...tab,
          foreground: orchestrator.terminalForeground(tab.terminalId),
        }))
        return { terminals }
      }

      case 'terminal.scripts': {
        const folder = workspaceForRequest(store, parseParams(method, params))
        return { scripts: await projectScripts(folder) }
      }

      case 'terminal.run': {
        const p = parseParams(method, params)
        const folder = workspaceForRequest(store, p)
        const script = (await projectScripts(folder)).find((item) => item.run === p.run)
        if (!script || folder !== workspaceForRequest(store, p))
          throw new Error('The project changed. Open the Run menu again.')
        if (socket.readyState !== socket.OPEN) throw new Error('The link closed.')
        const owner = p.threadId ?? 'project:' + p.projectPath
        const terminalId = terminalViews.open(socket, { ...p, folder, owner, script }, () =>
          p.threadId
            ? orchestrator.openTerminal(p.threadId, p.columns, p.rows, undefined, script.run)
            : orchestrator.openProjectTerminal(
                p.projectPath,
                p.columns,
                p.rows,
                undefined,
                script.run,
              ),
        )
        return { terminalId }
      }

      case 'terminal.open': {
        const p = parseParams(method, params)
        const thread = 'threadId' in p ? store.thread(p.threadId) : undefined
        if ('threadId' in p && !thread) throw new Error(`no such thread: ${p.threadId}`)
        if ('projectPath' in p && !store.project(p.projectPath))
          throw new Error('project is not registered')
        const folder =
          'threadId' in p
            ? (thread!.worktreePath ?? resolveWorkspacePath(thread!.projectPath))
            : resolveWorkspacePath(p.projectPath)
        const owner = 'threadId' in p ? p.threadId : 'project:' + p.projectPath
        const terminalId = terminalViews.open(socket, { ...p, folder, owner }, () =>
          'threadId' in p
            ? orchestrator.openTerminal(p.threadId, p.columns, p.rows, p.terminalKey)
            : orchestrator.openProjectTerminal(p.projectPath, p.columns, p.rows, p.terminalKey),
        )
        return { terminalId }
      }

      case 'terminal.watch': {
        const { terminalId } = parseParams(method, params)
        return terminalViews.watch(socket, terminalId, () =>
          orchestrator.terminalStatus(terminalId),
        )
      }

      case 'terminal.unwatch': {
        terminalViews.unwatch(socket, parseParams(method, params).terminalId)
        return {}
      }

      case 'terminal.input': {
        const p = parseParams(method, params)
        if (socket.deviceId && !socket.terminalWatches?.has(p.terminalId))
          throw Error('Watch this terminal before typing.')
        orchestrator.writeTerminal(p.terminalId, p.data)
        return {}
      }

      case 'terminal.status': {
        const p = parseParams(method, params)
        return orchestrator.terminalStatus(p.terminalId)
      }

      case 'providers.watch': {
        const p = parseParams(method, params)
        return orchestrator.watchProvider(p.provider, p.projectPath, p.targets, p.accountId)
      }

      case 'terminal.resize': {
        const p = parseParams(method, params)
        if (socket.deviceId && !socket.terminalWatches?.has(p.terminalId))
          throw Error('Watch this terminal before resizing.')
        terminalViews.resize(socket, p.terminalId, p)
        return {}
      }

      case 'terminal.close': {
        const p = parseParams(method, params)
        await orchestrator.closeTerminal(p.terminalId)
        return {}
      }

      case 'attachments.saveImage': {
        const p = parseParams(method, params)
        if (p.piece) {
          if (!isPerson(socket))
            throw Error('Only the app or a paired phone can upload picture parts.')
          return queueImages.append(
            attachments,
            imageFileName(p.mimeType),
            p.piece.id,
            p.piece.offset,
            p.data,
            p.piece.last,
            socket.deviceId,
          )
        }
        return {
          path: await attachments.save({ name: imageFileName(p.mimeType), data: p.data }),
        }
      }

      case 'attachments.saveVoice': {
        const p = parseParams(method, params)
        return { path: await attachments.save(voiceMessageFile(p.data)) }
      }

      case 'attachments.read': {
        const p = parseParams(method, params)
        // Only a picture or a recording this chat's messages attached, or one its replies
        // show as a Markdown image (agents show screenshots that way); never
        // any file by name.
        const isNamed = ({ event }: { event: DomainEvent }) => {
          if (event.type !== 'item.started' && event.type !== 'item.completed') return false
          const { item } = event
          if (item.attachments?.includes(p.path)) return true
          return (
            event.type === 'item.completed' &&
            item.type === 'message' &&
            item.role === 'assistant' &&
            showsImage(item.text ?? '', p.path)
          )
        }
        let named = await orchestrator.historyHas(p.threadId, isNamed)
        // Only a picture the chat does not know yet waits for what its provider saved since.
        if (!named) {
          await loadProviderHistoryForRead(p.threadId)
          named = await orchestrator.historyHas(p.threadId, isNamed)
        }
        // A message of this chat's still waiting in its queue is not in its log yet; Edit
        // reads its pictures back from there.
        const waiting =
          !named &&
          orchestrator.queue(p.threadId).items.some((item) => item.attachments.includes(p.path))
        if (!named && !waiting) throw new Error('This chat has no such image.')
        // What the user attached may lie on a network drive; a path a tool or a reply named has
        // to be on this computer, also when it goes through a link.
        const thread = store.thread(p.threadId)
        const opened = thread && resolveWorkspacePath(thread.worktreePath ?? thread.projectPath)
        const here = () => staysOnThisComputer(p.path, opened).catch(() => false)
        const attachedByUser = () =>
          orchestrator.historyHas(
            p.threadId,
            ({ event }) =>
              (event.type === 'item.started' || event.type === 'item.completed') &&
              event.item.role === 'user' &&
              event.item.attachments?.includes(p.path) === true,
          )
        if (!waiting && !(await here()) && !(await attachedByUser()))
          throw new Error('This chat has no such image.')
        return readAttachment(attachments.find(p.path))
      }

      case 'thread.rename': {
        const p = parseParams(method, params)
        store.renameThread(p.threadId, p.title)
        return {}
      }

      case 'thread.pin': {
        const p = parseParams(method, params)
        store.setThreadPinned(p.threadId, p.pinned)
        return {}
      }

      case 'thread.prepare': {
        const p = parseParams(method, params)
        // A chat whose turn runs in the agent's own app stays with that.
        if (!providerHistoryReady?.runningElsewhere(p.threadId))
          void orchestrator
            .prepareThread(p.threadId, () =>
              // Nothing is sent yet, so a long reading goes on.
              Promise.race([
                loadProviderHistory(p.threadId).then(() => undefined),
                sleep(PREPARE_READ_WAIT_MS, undefined, { ref: false }),
              ]),
            )
            .catch((error: unknown) =>
              console.log(
                `[prepare] ${p.threadId}: ${error instanceof Error ? error.message : String(error)}`,
              ),
            )
        return {}
      }

      case 'thread.settle': {
        const p = parseParams(method, params)
        return { lifecycle: orchestrator.settleThread(p.threadId) }
      }

      case 'thread.unsettle': {
        const p = parseParams(method, params)
        return { lifecycle: orchestrator.unsettleThread(p.threadId, p.undo) }
      }

      case 'thread.snooze': {
        const p = parseParams(method, params)
        return { lifecycle: orchestrator.snoozeThread(p.threadId, p.wakeAt) }
      }

      case 'thread.unsnooze': {
        const p = parseParams(method, params)
        return { lifecycle: orchestrator.unsnoozeThread(p.threadId, p.undo) }
      }

      case 'thread.setKeepActive': {
        const p = parseParams(method, params)
        return { lifecycle: orchestrator.setThreadKeepActive(p.threadId, p.keepActive) }
      }

      case 'thread.delete': {
        const p = parseParams(method, params)
        if (store.thread(p.threadId)?.worktreeBranch) {
          throw new Error('discard the isolated session checkout before deleting it')
        }
        await deleteChat(p.threadId)
        return {}
      }

      case 'thread.history': {
        const p = parseParams(method, params)
        historySchedule.activity()
        // An older page is of what the newest one showed.
        if (p.page?.before === undefined) await loadProviderHistoryForRead(p.threadId)
        // A turn running outside TasteCode keeps no end until its provider saves one.
        const elsewhere =
          !orchestrator.isTurnRunning(p.threadId) &&
          providerHistoryReady?.runningElsewhere(p.threadId) === true
        const openTurn = elsewhere ? providerHistoryReady?.openTurn(p.threadId) : undefined
        if (p.page || p.afterSeq !== undefined) {
          const history = p.page
            ? await orchestrator.historyPage(p.threadId, p.page)
            : await historySince(p.threadId, p.afterSeq!)
          const running = orchestrator.isTurnRunning(p.threadId)
          const approval = store.threadApproval(p.threadId) ?? 'ask'
          if (p.page?.before === undefined && !p.peek) orchestrator.markThreadRead(p.threadId)
          return {
            events: withOpenTurn(history.events, openTurn),
            running,
            ...(elsewhere ? { runningElsewhere: true } : {}),
            approval,
            ...(history.reset ? { reset: true } : {}),
            ...(history.page ? { page: history.page } : {}),
          }
        }
        const history = await orchestrator.historyForResponse(p.threadId)
        const running = orchestrator.isTurnRunning(p.threadId)
        const approval = store.threadApproval(p.threadId) ?? 'ask'
        const result = historyResponse(history.events, running, approval)
        if (!p.peek) orchestrator.markThreadRead(p.threadId)
        if (elsewhere)
          return {
            ...result,
            events: withOpenTurn(history.events, openTurn),
            runningElsewhere: true,
          }
        return serializeHistory(
          result,
          history.serializedEvents === undefined
            ? undefined
            : `{"events":${history.serializedEvents},"running":${String(running)},"approval":${JSON.stringify(approval)}}`,
        )
      }

      case 'thread.item': {
        const p = parseParams(method, params)
        return { item: await orchestrator.historyItem(p.threadId, p.itemId) }
      }

      case 'thread.turnDiff': {
        const p = parseParams(method, params)
        return {
          diff: orchestrator.turnDiff(p.threadId, p.turnId),
          ...(clientKind(socket) === 'phone'
            ? { version: await orchestrator.turnVersion(p.threadId) }
            : {}),
        }
      }

      case 'thread.diff': {
        const p = parseParams(method, params)
        return orchestrator.diff(p.threadId)
      }

      case 'thread.subagents': {
        const p = parseParams(method, params)
        return { subagents: orchestrator.subagents(p.threadId) }
      }

      case 'thread.until': {
        const p = parseParams(method, params)
        return { until: orchestrator.until(p.threadId) }
      }

      case 'thread.setUntil': {
        const p = parseParams(method, params)
        return { until: orchestrator.setUntil(p.threadId, p.command, p.rounds, socket.deviceId) }
      }

      case 'thread.stopUntil': {
        const p = parseParams(method, params)
        orchestrator.stopUntil(p.threadId)
        return {}
      }

      case 'thread.checkTurn': {
        const { threadId, ...check } = parseParams(method, params)
        return { itemId: orchestrator.checkTurn(threadId, check) }
      }

      case 'thread.stopCheck': {
        const p = parseParams(method, params)
        await orchestrator.stopCheck(p.threadId, p.itemId)
        return {}
      }

      case 'thread.stopSubagent': {
        const p = parseParams(method, params)
        await orchestrator.stopSubagent(p.threadId, p.itemId)
        return {}
      }

      case 'thread.subagentTranscript': {
        const p = parseParams(method, params)
        // Reading saved children needs no version probes, import scan or live runtime.
        const history = await (providerHistory ??= loadHistoryService())
        let omitted = 0
        const items = await history.readSubagentTranscript(
          p.threadId,
          p.itemId,
          (count) => {
            omitted = count
          },
          p.agentId,
        )
        const more = Math.max(0, items.length - SUBAGENT_TRANSCRIPT_ITEMS)
        omitted += more
        return omitted > 0 ? { items: items.slice(more), omitted } : { items }
      }

      case 'thread.undoTurnChanges': {
        const p = parseParams(method, params)
        requirePreview(p.expectedVersion)
        const undo = await orchestrator.undoTurnChanges(
          p.threadId,
          p.turnId,
          p.expectedDiff,
          p.expectedVersion,
        )
        return undo ? { undo } : {}
      }

      case 'thread.putBackTurnChanges': {
        const p = parseParams(method, params)
        await orchestrator.putBackTurnChanges(p.threadId, p.undo)
        return {}
      }

      case 'thread.reviewHunk': {
        const p = parseParams(method, params)
        return orchestrator.reviewHunk(p.threadId, p.version, p.path, p.hunkId, p.decision)
      }

      case 'thread.reviewFile': {
        const p = parseParams(method, params)
        return orchestrator.reviewFile(p.threadId, p.version, p.path, p.decision)
      }

      case 'thread.undoReview': {
        const p = parseParams(method, params)
        return { diff: await orchestrator.undoReview(p.threadId, p.undo) }
      }

      case 'thread.seenChanges': {
        const p = parseParams(method, params)
        return { files: await orchestrator.seenChanges(p.threadId, p.paths) }
      }

      case 'thread.markChanges': {
        const p = parseParams(method, params)
        return orchestrator.markChanges(p.threadId, p.seen, p.unseen, p.undo)
      }

      case 'thread.changesSince': {
        const p = parseParams(method, params)
        return { patch: await orchestrator.changesSince(p.threadId, p.path) }
      }

      case 'usage.summary': {
        const p = parseParams(method, params)
        const thread = 'threadId' in p ? store.thread(p.threadId) : undefined
        if ('threadId' in p && !thread) throw new Error('thread not found')
        const provider = thread?.provider ?? ('provider' in p ? p.provider : undefined)
        if (!provider) throw new Error('provider not found')
        // A chat's limits are those of the account it runs as; otherwise the
        // named account's, which the orchestrator refuses if it cannot run.
        const accountId = thread ? thread.accountId : 'accountId' in p ? p.accountId : undefined
        const startOfToday = new Date()
        startOfToday.setHours(0, 0, 0, 0)
        const empty = {
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
        }
        // A provider this build does not offer counts toward no day's total.
        const totals =
          'threadId' in p
            ? store.usageSummary(p.threadId, startOfToday.getTime(), providerOffered)
            : { session: empty, today: empty }
        return usageSummaryWithLimits(
          totals,
          provider,
          (requestedProvider) =>
            orchestrator.usageLimitSource(requestedProvider, p.intent, accountId),
          (requestedProvider) =>
            orchestrator.heldLimitSource(requestedProvider, p.intent, accountId),
        )
      }

      case 'usage.history': {
        const p = parseParams(method, params)
        // An account the provider cannot have, or one that is gone, is refused.
        if (p.account) accounts.home(p.account.provider, p.account.accountId)
        return (await usageHistoryService()).history(p.range, p.refresh ?? false, p.account)
      }

      case 'usage.resetHistory':
        parseParams(method, params)
        await (await usageHistoryService()).resetAndRefresh()
        return { started: true as const }

      case 'profile.stats': {
        const p = parseParams(method, params)
        return store.profileStats(p.timeZone)
      }

      case 'usage.openLimitReset': {
        const p = parseParams(method, params)
        const { limitResetCommandFor } = await import('./providers.js')
        // Refused for an engine that declares no dialog of its own.
        const command = limitResetCommandFor(p.provider)
        const accountId =
          p.accountId === undefined || p.accountId === DEFAULT_ACCOUNT_ID ? undefined : p.accountId
        if (
          !limitWindowFull(
            orchestrator.heldLimitSource(p.provider, 'background', accountId),
            Date.now(),
          )
        )
          throw new Error('No limit of this account is full, so there is nothing to reset.')
        const environment =
          accountId === undefined ? undefined : accounts.environment(p.provider, accountId)
        const resetTerminal = {
          terminalId: setupTerminal(
            orchestrator.launchLimitReset(
              `${p.provider}@${accountId ?? DEFAULT_ACCOUNT_ID}`,
              selectedProviderShellCommand(p.provider, command),
              p.columns,
              p.rows,
              environment,
              // The person may have confirmed a reset there: read the account's limits again.
              () =>
                void orchestrator
                  .usageLimitSource(p.provider, 'refresh', accountId)
                  .catch(() => undefined),
            ),
          ),
        }
        limitResetTerminals.add(resetTerminal.terminalId)
        return resetTerminal
      }

      case 'usage.consumeReset': {
        const p = parseParams(method, params)
        return orchestrator.consumeRateLimitReset(
          p.provider,
          p.idempotencyKey,
          p.creditId,
          p.accountId,
        )
      }

      case 'sideChat.start': {
        const p = parseParams(method, params)
        const reclaim = sideReclaimScope(requestId)
        // A renderer can release its start claim even when the thread ID reply was lost.
        const thread = reclaim
          ? await orchestrator.reclaimSideThread(p.parentThreadId, reclaim, socket)
          : await orchestrator.startSideThread(
              p.parentThreadId,
              {
                model: p.model,
                serviceTier: p.serviceTier,
                effort: p.effort,
                approval: p.approval,
              },
              sideViewScope(requestId),
              socket,
            )
        store.markThreadThisRun(thread.id, 'started')
        return { threadId: thread.id }
      }

      case 'sideChat.close': {
        const p = parseParams(method, params)
        await orchestrator.closeSideThread(p.threadId, sideViewScope(requestId))
        return {}
      }

      case 'thread.start': {
        const p = parseParams(method, params)
        const start = async () => {
          const name = startedChat(requestId)
          const off = new AbortController()
          if (name) chatStarts.set(name, off)
          const started = orchestrator.startThread(p.provider, p.workspacePath, {
            firstPrompt: p.firstPrompt,
            baseRef: p.baseRef,
            model: p.model,
            serviceTier: p.serviceTier,
            effort: p.effort,
            approval: p.approval,
            agent: p.agent,
            accountId: p.accountId,
            continueFrom: p.continueFrom,
            isolate: p.isolate,
            ...(name ? { cancel: off.signal } : {}),
          })
          const thread = await unlessCalledOff(started, off.signal).finally(() => {
            if (name && chatStarts.get(name) === off) chatStarts.delete(name)
          })
          store.markThreadThisRun(thread.id, 'started')
          store.setThreadSettings(thread.id, p)
          if (p.questions) store.setThreadQuestions(thread.id, p.questions)
          const earlierChanges = orchestrator.earlierChanges(thread.id)
          return { threadId: thread.id, ...(earlierChanges ? { earlierChanges } : {}) }
        }
        if (!p.firstPrompt) return start()
        if (!isPerson(socket)) throw Error('Only the app or a paired phone can reserve a new chat.')
        const existing = store.startedChat(p.firstPrompt)
        if (existing) {
          const chat = store.thread(existing)
          if (
            !chat ||
            chat.closedAt !== undefined ||
            chat.projectPath !== p.workspacePath ||
            chat.provider !== p.provider
          )
            throw Error('The original chat changed. Check it on the computer.')
          return { threadId: existing }
        }
        const pending = startingPrompts.get(p.firstPrompt)
        if (pending) return pending
        const work = start()
        startingPrompts.set(p.firstPrompt, work)
        try {
          return await work
        } finally {
          startingPrompts.delete(p.firstPrompt)
        }
      }

      case 'thread.changeProvider': {
        const p = parseParams(method, params)
        const { threadId, when, ...target } = p
        const before = store.thread(threadId)?.accountId
        if (when && (await orchestrator.switchAccount(threadId, target, when)))
          return { waiting: true }
        if (!when) await orchestrator.changeProvider(threadId, target)
        // Taking a pick back leaves the chat where it is.
        else if (store.thread(threadId)?.accountId === before) return {}
        chatMoved(threadId)
        store.setThreadSettings(threadId, p)
        announceSettings(threadId)
        return {}
      }

      case 'thread.checkpoints': {
        const p = parseParams(method, params)
        return {
          checkpoints: orchestrator.checkpoints(p.threadId).map((entry) => ({
            id: entry.id,
            seq: entry.seq,
            label: entry.label,
            createdAt: entry.createdAt,
          })),
        }
      }

      case 'thread.changedSince': {
        const p = parseParams(method, params)
        return orchestrator.checkpointPreview(p.threadId, p.checkpointId)
      }

      case 'thread.restore': {
        const p = parseParams(method, params)
        requirePreview(p.expectedVersion)
        const restored = await orchestrator.restoreCheckpoint(
          p.threadId,
          p.checkpointId,
          p.expectedVersion,
        )
        // Other clients still show the removed turns. Have them reload the chat.
        push.broadcast('providerHistory.changed', { threadIds: [p.threadId] })
        return restored
      }

      case 'thread.undoRestore': {
        const p = parseParams(method, params)
        await orchestrator.undoRestore(p.threadId, p.undo)
        push.broadcast('providerHistory.changed', { threadIds: [p.threadId] })
        return {}
      }

      case 'thread.unsavedWork': {
        const p = parseParams(method, params)
        const stored = store.thread(p.threadId)
        const work = await orchestrator.unsavedWork(p.threadId)
        return {
          // One that works in another chat's checkout has none of its own to lose.
          isolated: stored?.worktreePath !== undefined && stored.worktreeBranch !== undefined,
          uncommitted: work !== 'clean',
          ...(work === 'unknown' ? { unchecked: true as const } : {}),
        }
      }

      case 'thread.discardWorktree': {
        const p = parseParams(method, params)
        await orchestrator.discardWorktree(p.threadId, p.force ?? false)
        return {}
      }

      case 'runGroups.status':
        parseParams(method, params)
        return { enabled: runGroupsEnabled() }

      case 'runGroups.start': {
        // Off, the server answers as one that never had these methods.
        if (!runGroupsEnabled()) throw new UnknownMethodError(method)
        const p = parseParams(method, params)
        // Each run starts and takes the prompt the way thread.start and
        // thread.sendTurn do, so a run is an ordinary chat everywhere else.
        const group = await runGroups.start(p, {
          startChat: async ({ projectPath, baseRef, approval, setup, name }) => {
            const started = (await route(
              socket,
              'thread.start',
              {
                ...setup,
                workspacePath: projectPath,
                isolate: true,
                ...(baseRef ? { baseRef } : {}),
                ...(approval ? { approval } : {}),
              },
              requestId,
            )) as { threadId: string }
            store.renameThread(started.threadId, name)
            announceListChange()
            return started.threadId
          },
          sendPrompt: async (threadId, prompt, submission) => {
            await route(
              socket,
              'thread.sendTurn',
              { threadId, text: prompt, clientSubmissionId: submission },
              requestId,
            )
          },
        })
        return { group }
      }

      case 'runGroups.list': {
        if (!runGroupsEnabled()) throw new UnknownMethodError(method)
        const p = parseParams(method, params)
        return { groups: await runGroups.list(p.projectPath, p.groupIds) }
      }

      case 'runGroups.stop': {
        if (!runGroupsEnabled()) throw new UnknownMethodError(method)
        const p = parseParams(method, params)
        return { group: await runGroups.stop(p.groupId) }
      }

      case 'runGroups.keep': {
        if (!runGroupsEnabled()) throw new UnknownMethodError(method)
        const p = parseParams(method, params)
        const group = await runGroups.keep(p.groupId, p.threadId, p.into)
        // Keeping removes the runs' checkouts, which closes their chats.
        announceListChange()
        return { group }
      }

      case 'runGroups.removeCheckout': {
        if (!runGroupsEnabled()) throw new UnknownMethodError(method)
        const p = parseParams(method, params)
        const group = await runGroups.removeCheckout(p.groupId, p.threadId, p.force ?? false)
        // Removing the checkout closes the run's chat, which leaves the chat list.
        announceListChange()
        return { group }
      }

      case 'thread.sendTurn': {
        const p = parseParams(method, params)
        // Where it came from goes with the prompt; from anywhere but the proven window it has
        // already taken back the chat's computer use (handleMessage).
        const origin = clientKind(socket)
        if (providerHistoryReady?.runningElsewhere(p.threadId))
          throw new Error(
            `This chat is running in ${elsewhereName(p.threadId)} right now. Send your message when that turn ends.`,
          )
        // A Stop sent right behind the prompt waits for it, history read included.
        const submit = () =>
          orchestrator.submitTurn(
            p.threadId,
            p.text,
            p.attachments,
            {
              model: p.model,
              effort: p.effort,
              serviceTier: p.serviceTier,
              ...(p.plan ? { plan: true } : {}),
            },
            p.clientSubmissionId,
            origin,
            p.ahead,
            () => loadProviderHistoryForTurn(p.threadId),
          )
        // The same prompt again: its client did not hear what became of it. It counts as on its
        // way before anything is awaited: a Stop can be read right behind it.
        const { clientSubmissionId } = p
        const sendOnce = (id: string) =>
          orchestrator.trackSubmission(p.threadId, async () => {
            const before = orchestrator.sentBefore(p.threadId, id)
            return (before && (await before)) ?? (await submit())
          })
        const result =
          clientSubmissionId === undefined
            ? await submit()
            : await answers.once(
                `prompt ${p.threadId} ${clientSubmissionId}`,
                () => sendOnce(clientSubmissionId),
                { failures: false },
              )
        // A client that names its model sent with that setup; the others follow it.
        if (p.model !== undefined) adoptTurnSettings(p.threadId, p)
        return result
      }

      case 'thread.queue': {
        const p = parseParams(method, params)
        if (p.checkSubmission) {
          const received = await orchestrator.receivedSubmission(p.threadId, p.checkSubmission)
          return { ...orchestrator.queue(p.threadId), received }
        }
        const starting = answers.underWay(`prompt ${p.threadId} `)
        return {
          ...orchestrator.queue(p.threadId),
          queueUpdates: true,
          ...(starting.length > 0 ? { starting } : {}),
        }
      }

      case 'backgroundTasks.list':
        return {
          tasks: orchestrator.backgroundTasks(),
          ended: orchestrator.endedBackgroundTasks(),
        }

      case 'backgroundTasks.stop': {
        const p = parseParams(method, params)
        await orchestrator.stopBackgroundTask(p.threadId, p.taskId)
        return {}
      }

      case 'thread.deleteQueuedTurn': {
        const p = parseParams(method, params)
        orchestrator.deleteQueuedTurn(p.threadId, p.queuedTurnId)
        return {}
      }

      case 'thread.moveQueuedTurn': {
        const p = parseParams(method, params)
        if (p.update) {
          if (!isPerson(socket))
            throw Error('Only the app or a paired phone can change queued prompts.')
          if ('continueAt' in p.update)
            orchestrator.continueQueue(
              p.threadId,
              p.queuedTurnId,
              p.update.continueAt,
              socket.deviceId,
            )
          else
            orchestrator.updateQueuedTurn(
              p.threadId,
              p.queuedTurnId,
              p.update,
              clientKind(socket) === 'desktop',
            )
        } else orchestrator.moveQueuedTurn(p.threadId, p.queuedTurnId, p.direction)
        return {}
      }

      case 'thread.steerQueuedTurn': {
        const p = parseParams(method, params)
        await orchestrator.steerQueuedTurn(p.threadId, p.queuedTurnId, clientKind(socket))
        return {}
      }

      case 'thread.respondToApproval': {
        const p = parseParams(method, params)
        // Computer use may be allowed only from a proven window; see clientKind.
        return (
          orchestrator.respondToApproval(
            p.threadId,
            p.approvalId,
            p.decision,
            clientKind(socket),
          ) ?? {}
        )
      }

      case 'thread.respondToUserInput': {
        const p = parseParams(method, params)
        return (
          orchestrator.respondToUserInput(p.threadId, p.requestId, p.answers, clientKind(socket)) ??
          {}
        )
      }

      case 'thread.interrupt': {
        const p = parseParams(method, params)
        const start = chatStarts.get(p.threadId)
        if (start) {
          start.abort()
          return {}
        }
        if (providerHistoryReady?.runningElsewhere(p.threadId))
          throw new Error(`This turn runs in ${elsewhereName(p.threadId)}. Stop it there.`)
        await orchestrator.interrupt(p.threadId)
        return {}
      }

      case 'thread.questionWait': {
        const p = parseParams(method, params)
        return { wait: orchestrator.questionWait(p.threadId, p.requestId, p.hold === true) }
      }

      case 'thread.setQuestions': {
        const p = parseParams(method, params)
        if (!store.thread(p.threadId)) throw new Error(`Unknown chat: ${p.threadId}`)
        store.setThreadQuestions(p.threadId, p.questions)
        orchestrator.questionSettingsChanged(p.threadId)
        return announceSettings(p.threadId)
      }

      case 'thread.setApproval': {
        const p = parseParams(method, params)
        await orchestrator.setThreadApproval(p.threadId, p.approval)
        announceSettings(p.threadId)
        return {}
      }

      case 'models.hidden':
        return { keys: store.hiddenModels() }

      case 'models.setHidden': {
        const p = parseParams(method, params)
        const keys = [...new Set(p.keys)].sort()
        if (JSON.stringify(keys) !== JSON.stringify(store.hiddenModels())) {
          store.setHiddenModels(keys)
          push.broadcast('models.hidden', { keys })
        }
        return {}
      }

      case 'providers.roster':
        return { keys: store.providerRoster() }

      case 'providers.setRoster': {
        const p = parseParams(method, params)
        const keys = [...new Set(p.keys)]
        if (JSON.stringify(keys) !== JSON.stringify(store.providerRoster())) {
          store.setProviderRoster(keys)
          push.broadcast('providers.roster', { keys })
        }
        return {}
      }

      case 'composer.defaults':
        return {
          defaults: onActiveAccount(store.composerDefaults(), (id) => accounts.active(id)),
        }

      case 'composer.setDefaults': {
        const previous = store.composerDefaults()
        const given = parseParams(method, params).defaults
        const defaults = keepComposerChoices(
          previous,
          onActiveAccount(given, (id) => accounts.active(id)) ?? given,
        )
        if (JSON.stringify(defaults) !== JSON.stringify(previous)) {
          store.setComposerDefaults(defaults)
          push.broadcast('composer.defaults', { defaults })
        }
        return {}
      }

      case 'thread.settings': {
        const p = parseParams(method, params)
        return store.threadSettings(p.threadId)
      }

      case 'thread.setSettings': {
        const p = parseParams(method, params)
        if (!store.thread(p.threadId)) throw new Error(`Unknown chat: ${p.threadId}`)
        store.setThreadSettings(p.threadId, p)
        return announceSettings(p.threadId)
      }

      case 'thread.close': {
        const p = parseParams(method, params)
        await orchestrator.close(p.threadId)
        schedules.chatGone(p.threadId, 'closed')
        return {}
      }

      case 'preferences.get':
        parseParams(method, params)
        return store.workPreferences()
      case 'preferences.update': {
        const { changes, initialize } = parseParams(method, params)
        const settings = store.updateWorkPreferences(changes, initialize)
        push.broadcast('preferences.changed', settings)
        return settings
      }
      case 'github.accounts':
        parseParams(method, params)
        return githubSettings.accounts()
      case 'github.login':
        parseParams(method, params)
        return githubSettings.start(socket)
      case 'github.progress':
        parseParams(method, params)
        return githubSettings.progress(socket)
      case 'github.cancel':
        parseParams(method, params)
        return githubSettings.cancel(socket)
      case 'github.switch':
      case 'github.logout':
        return githubSettings.change(
          method === 'github.switch' ? 'switch' : 'logout',
          parseParams(method, params).login,
        )

      case 'sidebar.settings':
        return store.sidebarSettings()

      case 'subagents.settings':
        return store.subagentSettings()

      case 'subagents.updateSettings': {
        const p = parseParams(method, params)
        store.setSubagentOtherProviders(p.otherProviders)
        if (p.accounts !== undefined) store.setSubagentAccounts(p.accounts)
        if (p.continueAfterRestart !== undefined)
          store.setSubagentsContinueAfterRestart(p.continueAfterRestart)
        const settings = store.subagentSettings()
        push.broadcast('subagents.settings', settings)
        return settings
      }

      case 'agentNotes.settings':
        return store.agentNoteSettings()

      case 'agentNotes.updateSettings': {
        const settings = store.updateAgentNoteSettings(parseParams(method, params))
        push.broadcast('agentNotes.settings', settings)
        return settings
      }

      case 'alerts.local':
      case 'alerts.status':
      case 'alerts.register':
      case 'alerts.unregister': {
        if (!phoneLinks.has(socket)) throw new Error('Only a paired phone can change alerts.')
        const link = socket as PhoneLinkSocket
        const deviceId = link.deviceId
        const device = phoneAccess.pushDevices().find((entry) => entry.id === deviceId)
        if (!device || link.readyState !== 1) throw new Error('Phone disconnected.')
        if (method === 'alerts.local') {
          const { chat, kind } = parseParams(method, params)
          alerts.local(deviceId, chat, kind)
          return {}
        }
        if (method === 'alerts.status') {
          link.foreground = parseParams(method, params).foreground
          alerts.changed()
          return { relay: alerts.relay, registered: !!device.push, deviceId }
        }
        if (method === 'alerts.register') {
          if (!alerts.relay) throw new Error('Alerts while closed are not set up.')
          const next = parseParams(method, params)
          if (device.push?.binding !== next.binding) alerts.clear(deviceId)
          phoneAccess.setPush(deviceId, { ...next, relay: alerts.relay })
        } else {
          const removed = phoneAccess.cancelPush(deviceId, parseParams(method, params).proof)
          if (removed) alerts.clear(removed)
        }
        alerts.refresh()
        return {}
      }

      case 'phone.status':
        return phoneAccess.status()

      case 'phone.setEnabled':
        return phoneAccess.setEnabled(parseParams(method, params).enabled)

      case 'phone.startPairing':
        return phoneAccess.startPairing()

      case 'phone.cancelPairing':
        return phoneAccess.cancelPairing()

      case 'phone.leave':
      case 'phone.removeDevice': {
        let leaving: PhoneLinkSocket | undefined
        let deviceId: string
        if (method === 'phone.leave') {
          parseParams(method, params)
          if (
            !isPerson(socket) ||
            !phoneLinks.has(socket) ||
            !phoneAccess.ownsLink(socket as PhoneLinkSocket)
          )
            throw new Error('Only a connected phone can remove itself.')
          githubSettings.cancel(socket)
          leaving = socket as PhoneLinkSocket
          deviceId = leaving.deviceId
          // Keep only the final reply path. No new requests or broadcasts after revocation.
          push.remove(socket)
        } else {
          deviceId = parseParams(method, params).deviceId
        }
        // Removal closes the links even if saving the new device list fails.
        let saveError: unknown
        try {
          phoneAccess.removeDevice(deviceId, leaving)
        } catch (error) {
          saveError = error
        }
        if (leaving) {
          const link = leaving
          if (saveError) link.terminate()
          else {
            // The write callback only means the kernel took the frame. Let the phone
            // close after reading it, with a bound for a client that never closes.
            const timeout = setTimeout(() => link.terminate(), 750)
            link.onClose(() => clearTimeout(timeout))
            link.send(serializeSuccessResponse(requestId, { removed: true }))
          }
        }
        alerts.clear(deviceId)
        orchestrator.stopPhoneChecks(deviceId)
        queueImages.remove(deviceId)
        phoneRequests.remove(deviceId)
        const cancellations = phoneLogins
          .take(deviceId)
          .map(({ provider, account, login }) => orchestrator.cancelLogin(provider, login, account))
        for (const [handle, entry] of pendingOAuth) {
          if (entry.device !== deviceId) continue
          pendingOAuth.delete(handle)
          cancellations.push(
            orchestrator.cancelMcpOAuth(entry.provider, entry.project, entry.login),
          )
        }
        const stopped = Promise.allSettled(cancellations)
        const workWarning = await stopPhoneWork(
          terminalViews.startedBy(deviceId),
          (id) => orchestrator.closeTerminal(id, true),
          () => {
            try {
              orchestrator.cancelPhoneContinues(deviceId)
            } finally {
              schedules.pauseFrom(deviceId)
            }
          },
        )
        const warning = [
          workWarning,
          (await stopped).some((row) => row.status === 'rejected')
            ? 'Could not confirm sign-in stopped.'
            : undefined,
        ]
          .filter(Boolean)
          .join(' ')
        if (saveError) {
          if (warning) throw new Error(`${clientErrorMessage(saveError)} ${warning}`)
          throw saveError
        }
        return { ...phoneAccess.status(), ...(warning ? { removalWarning: warning } : {}) }
      }

      case 'computerUse.status':
        return orchestrator.computerUseStatus()

      case 'computerUse.setEnabled': {
        const p = parseParams(method, params)
        // The setting is the computer's to change, as allowing it is.
        if (clientKind(socket) !== 'desktop') throw new ComputerUseAllowRefusedError()
        return orchestrator.setComputerUseEnabled(p.enabled)
      }

      case 'ownBrowser.status':
        return ownBrowser ? ownBrowser.refresh() : { ways: [] }

      case 'ownBrowser.set': {
        const p = parseParams(method, params)
        // It gives agents what the user is signed in to: only the person at this computer does.
        if (!ownBrowser || clientKind(socket) !== 'desktop')
          throw new Error('Your own browser can only be connected on its computer.')
        return ownBrowser.set(p.id, p.on)
      }

      case 'computerUse.stop':
        return orchestrator.stopComputerUse(parseParams(method, params).threadId)

      case 'sidebar.updateSettings': {
        const update = parseParams(method, params)
        const settings = store.updateSidebarSettings({
          ...(update.mode ? { mode: update.mode } : {}),
          ...(update.autoSettleDays === undefined ? {} : { autoSettleDays: update.autoSettleDays }),
        })
        push.broadcast('sidebar.settings', settings)
        lifecycleScheduler.refreshNow()
        return settings
      }

      case 'themes.list':
        return themes.list()

      case 'themes.save':
        return { theme: await themes.save(parseParams(method, params)) }

      case 'themes.duplicate':
        return { theme: await themes.duplicate(parseParams(method, params)) }

      case 'themes.delete':
        await themes.delete(parseParams(method, params).id)
        return {}

      case 'themes.picture':
        return themes.picture(parseParams(method, params))

      case 'savedPrompts.list':
        return { prompts: savedPrompts.list() }

      case 'savedPrompts.save':
        return savedPrompts.save(parseParams(method, params))

      case 'savedPrompts.remove':
        savedPrompts.remove(parseParams(method, params).id)
        return {}

      case 'folders.list':
        return folders.list()

      case 'folders.save':
        return folders.save(parseParams(method, params))

      case 'folders.move': {
        const p = parseParams(method, params)
        if ('folderId' in p) folders.move(p.folderId, p.into, p.before)
        else folders.place(p.projectPaths, p.into)
        return {}
      }

      case 'folders.remove':
        folders.remove(parseParams(method, params).id)
        return {}

      case 'contexts.list':
        return contexts.list()

      case 'contexts.save':
        contexts.save(parseParams(method, params))
        return {}

      case 'memories.list':
        return memories.list()

      case 'memories.save':
        return memories.save(parseParams(method, params))

      case 'memories.remove':
        memories.remove(parseParams(method, params).id)
        return {}

      case 'memories.setOn':
        memories.setOn(parseParams(method, params).on)
        return {}

      case 'schedules.list':
        return { schedules: schedules.list() }

      case 'schedules.save':
        return schedules.save(parseParams(method, params), socket.deviceId)

      case 'schedules.setPaused': {
        const p = parseParams(method, params)
        return schedules.setPaused(p.id, p.paused, socket.deviceId)
      }

      case 'schedules.remove':
        schedules.remove(parseParams(method, params).id)
        return {}

      case 'schedules.runNow':
        return { threadId: await schedules.runNow(parseParams(method, params).id) }

      case 'schedules.continueRun':
        return schedules.continueRun(parseParams(method, params).id)

      case 'schedules.endRun':
        return schedules.endRun(parseParams(method, params).id)

      case 'schedules.webhook': {
        const p = parseParams(method, params)
        return { url: `http://127.0.0.1:${boundPort()}${schedules.webhookPath(p.id, p.renew)}` }
      }

      case 'simulator.state':
        return simulator.state()

      case 'simulator.configure':
        return simulator.configure(parseParams(method, params))

      case 'simulator.list':
        return simulator.list()

      case 'simulator.open':
        return simulator.open({ ...parseParams(method, params), openedBy: 'user' })

      case 'simulator.close':
        await simulator.close(parseParams(method, params))
        return {}

      case 'simulator.shutdown':
        await simulator.shutdown(parseParams(method, params).deviceId)
        return {}

      case 'simulator.hubAccess':
        return simulator.mintHubAccess()

      case 'simulator.detail':
        return simulator.detail(parseParams(method, params).deviceId)

      case 'simulator.action':
        return simulator.action(parseParams(method, params))

      case 'simulator.newOptions':
        return simulator.newOptions()

      case 'simulator.create':
        return simulator.create(parseParams(method, params))

      case 'simulator.remove':
        return simulator.remove(parseParams(method, params))

      case 'simulator.installAndroid':
        return simulator.installAndroid(parseParams(method, params))

      case 'simulator.uninstallAndroidImage':
        return simulator.uninstallAndroidImage(parseParams(method, params).packageId)

      default:
        // The contract can declare a method before this server routes it (a
        // newer client, or a contract that landed ahead of its handler). Say
        // so instead of replying with an empty result the client would trust.
        throw new UnknownMethodError(method)
    }
  }

  function respondError(
    socket: ClientSocket,
    id: string,
    code: string,
    message: string,
    detail?: string,
  ): void {
    if (
      socket.readyState !== socket.OPEN ||
      (phoneLinks.has(socket) && !phoneAccess.ownsLink(socket as PhoneLinkSocket))
    )
      return
    if (phoneLinks.has(socket)) {
      detail = undefined
      message = redactUserText(message, { home: '', max: 2000 }).text
    }
    push.reply(
      socket,
      JSON.stringify({
        id,
        error: { code, message, ...(detail ? { detail } : {}) },
      }),
    )
  }

  // The desktop opens its window's socket on this line. Printed when the
  // port is bound, not when listen() was asked for: a socket dialed in
  // between is refused, and on Windows Chromium retries it only ~0.5 s later.
  // A chosen queue wake-up must run even when no window or phone reconnects.
  wss.once('listening', () => orchestrator.restoreQueueWakeups?.())
  wss.once('listening', () => console.log(`[server] listening on ws://${host}:${port}`))

  return {
    port,
    devicesReady,
    /** Calls back once it takes connections: at once, or never when it cannot. */
    whenListening: (callback: () => void) => {
      if (httpServer.listening) callback()
      else wss.once('listening', callback)
    },
    /** What it is at right now, for the desktop's crash log. */
    doing: (): Doing => ({
      work: guard.running(),
      asked: lastAsked,
      chats: orchestrator.runningTurns(),
    }),
    /**
     * The desktop's stop key, or its main window closing: every chat's computer use stops.
     * The desktop process asks for it directly, so it works when the window's page does not.
     */
    stopComputerUse: () => {
      orchestrator.stopComputerUse()
    },
    /** The desktop process's answer: it shows (or cannot show) the pill for notice `seq`. */
    computerUseShown: (seq: number, shown: boolean) => {
      computerIndicator?.confirm(seq, shown)
    },
    /** The desktop process's answer: the terminals of request `seq` have ended. */
    terminalsEnded: (seq: number) => {
      desktopTerminals?.ended(seq)
    },
    close: async () => {
      // First: no scheduled run may start or prompt an agent while the app quits.
      schedulesClosed = true
      checkpointsClosing.abort()
      schedules.dispose()
      themes.close()
      historyClosing = true
      clearTimeout(backgroundTimer)
      historySchedule.stop()
      clearTimeout(livePoll)
      const startWorkClosed = startWork.close()
      cliProbe.waitBeforeReads(undefined)
      // Terminal jobs get a fixed shutdown budget; waiting on provider history
      // first would spend it. disposeAll below waits for the same close.
      void orchestrator.closeAllTerminals().catch(() => undefined)
      chatImport.close()
      await fleet?.close()
      const historyClosed = providerHistory
        ?.then((history) => history.close())
        .catch(() => undefined)
      lifecycleScheduler.dispose()
      projectFolders.stop()
      usageHistoryClosing = true
      await usageHistory?.then((service) => service.dispose()).catch(() => undefined)
      const orchestratorClosed = orchestrator.disposeAll()
      clearTimeout(listChange)
      // Before the first wait: a window must not be told that a message was refused which the
      // database keeps for the next start. It would hand the words back, and they go out twice.
      // Closed to new ones with that: the hidden window asks for its socket again at once, and
      // one let in now would be waited for until the desktop ends this process.
      const windowsClosed = new Promise<void>((resolve) => wss.close(() => resolve()))
      for (const socket of wss.clients) socket.terminate()
      alerts.close()
      pings.close()
      await phoneAccess.close().catch(() => undefined)
      simulatorProxy.close()
      simulatorMcp.clear()
      const results = await Promise.allSettled([
        orchestratorClosed,
        simulator.dispose(),
        stopModelListings(),
        // At most a moment: the desktop ends a server that needs longer than three seconds,
        // before its database is closed, and the next start does the rest of this anyway.
        Promise.race([checkpointProtection, sleep(1_000, undefined, { ref: false })]),
        // The same for a search that still ranks: it only reads.
        Promise.race([store.stopSearches(), sleep(500, undefined, { ref: false })]),
        // And for a reader that cannot be ended: nothing it finds is kept any more.
        Promise.race([historyClosed, sleep(1_000, undefined, { ref: false })]),
        startWorkClosed,
        windowsClosed,
        new Promise<void>((resolve) => {
          httpServer.closeAllConnections()
          httpServer.close(() => resolve())
        }),
      ])
      try {
        store.close()
      } finally {
        if (ownedProcessRoot) disableOwnedProcessTracking()
        releaseDataLease()
      }
      const errors = results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => result.reason)
      if (errors.length > 0) throw new AggregateError(errors, 'server shutdown failed')
    },
  }
}

function titleApplied(method: MethodName, result: unknown): boolean {
  return (
    method === 'backgroundModel.generateTitle' &&
    typeof result === 'object' &&
    result !== null &&
    'applied' in result &&
    result.applied === true
  )
}

/**
 * Which pages may open a socket to us.
 *
 * Browsers do not apply the same-origin policy to WebSocket, so binding to
 * loopback is not a trust boundary: any page the user visits could otherwise
 * connect and drive the agent — list their repos, start a thread with `full`
 * approval, or open a terminal.
 *
 * Allowed: no Origin at all (non-browser clients such as the CLI and tests),
 * `file://` (the packaged Electron renderer), and the exact renderer origin.
 * Browsers always send Origin on an upgrade; an empty or opaque one is not
 * equivalent to the missing header of a non-browser client.
 *
 * The dev renderer defaults to http://127.0.0.1:5184. HARNESS_RENDERER_ORIGIN
 * replaces it for a custom renderer port; desktop-owned servers set file://
 * so a packaged app does not trust an unrelated HTTP server on the dev port.
 *
 * `null` is NOT allowed, and must never be added back. It is the opaque
 * origin, and any page can mint one on demand — `<iframe sandbox=
 * "allow-scripts" srcdoc=…>` or a `data:` document — so allowing it hands the
 * gate straight back to the attacker it exists to stop. If a renderer of ours
 * ever reports an opaque origin, the answer is an access token for that
 * surface, not a hole here.
 *
 * When the server deliberately binds beyond loopback, an access token is
 * mandatory (see assertSafeBind), and that token becomes the trust boundary:
 * any origin may attempt the handshake, but only a connection carrying the
 * token is admitted.
 */
export function allowedOrigin(
  origin: string | undefined,
  accessToken?: string,
  rendererOrigin = DEFAULT_RENDERER_ORIGIN,
): boolean {
  if (origin === undefined || origin === 'file://') return true
  if (origin === 'null') return false
  try {
    const parsed = new URL(origin)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) return false
  } catch {
    return false
  }
  return Boolean(accessToken) || origin === rendererOrigin
}

function workspaceForRequest(
  store: Store,
  request: { projectPath: string; threadId?: string | undefined },
): string {
  const project = store.projects().find((entry) => entry.path === request.projectPath)
  if (!project) throw new Error('project is not registered')
  if (!request.threadId) return resolveWorkspacePath(project.path)

  const thread = store.thread(request.threadId)
  if (!thread || thread.projectPath !== project.path)
    throw new Error('thread is not in this project')
  return resolveWorkspacePath(thread.worktreePath ?? project.path)
}

function isMethodName(method: string): method is MethodName {
  return Object.hasOwn(methods, method)
}

type MethodParams<M extends MethodName> = ReturnType<(typeof methods)[M]['params']['parse']>

class InvalidParamsError extends Error {
  constructor(
    method: MethodName,
    readonly detail?: string,
  ) {
    super(`invalid params for ${method}`)
  }
}

/** A declared method that `route` has no case for yet. */
class UnknownMethodError extends Error {
  constructor(method: string) {
    super(`unknown method: ${method}`)
  }
}

function parseParams<M extends MethodName>(method: M, params: unknown): MethodParams<M> {
  if (method === 'terminal.input' || method === 'terminal.resize') {
    const frequent = parseFrequentMethodParams(method, params)
    if (frequent) return frequent as MethodParams<M>
  }
  const decoded = methods[method].params.safeParse(params)
  if (!decoded.success) {
    const first = decoded.error.issues[0]
    throw new InvalidParamsError(
      method,
      first ? `${first.path.join('.') || '(root)'}: ${first.message}` : undefined,
    )
  }
  // The same generic key selects the runtime schema and its indexed output type.
  return decoded.data as MethodParams<M>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

export function clientErrorMessage(error: unknown): string {
  if (errorCode(error) === 'ENOENT') {
    if (
      typeof error === 'object' &&
      error !== null &&
      'syscall' in error &&
      typeof error.syscall === 'string' &&
      error.syscall.startsWith('spawn ')
    ) {
      return 'A required program could not be started. Check the provider installation and executable search path.'
    }
    return 'This project folder or workspace item is unavailable. Choose another project or add the folder again.'
  }
  return messageOf(error)
}

export function hasAccess(requestUrl: string | undefined, expected: string | undefined): boolean {
  if (!expected) return true
  let supplied: string | null
  try {
    supplied = new URL(requestUrl ?? '/', 'ws://harness.local').searchParams.get('token')
  } catch {
    return false
  }
  if (!supplied) return false

  const expectedBytes = Buffer.from(expected)
  const suppliedBytes = Buffer.from(supplied)
  return (
    expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes)
  )
}

/**
 * The subprotocol that proves a window and the desktop-owned server belong
 * together. The window offers `tastecode` first: a server without this check,
 * such as an older build that holds the port, selects that one, and the window
 * refuses it. Mirrored in apps/ui/src/engine/lib/transport.ts.
 */
export function instanceProtocol(token: string): string {
  return `tastecode.${token}`
}

export function assertSafeBind(host: string, accessToken: string | undefined): void {
  const loopback = host === '::1' || (isIPv4(host) && host.startsWith('127.'))
  if (!loopback && !accessToken) {
    throw new Error('HARNESS_ACCESS_TOKEN is required when HARNESS_HOST is not loopback')
  }
}
