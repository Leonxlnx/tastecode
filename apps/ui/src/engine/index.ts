import { followPreferences } from './preferences'
/**
 * The engine: a stand-in for the desktop host for two families of the window's messages,
 * `chat.*` and `agents.*`, backed by TasteCode's local server (its providers, its chats, its
 * accounts) through the classic client's transport. host.ts sends those two families here
 * and everything else to the real host process.
 *
 * It's on in the desktop app (the preload's `window.harness` says so) and in a browser whose
 * build names a server (`VITE_HARNESS_SERVER_URL`); a plain browser with neither keeps the
 * interface's own demo stand-ins. A build with `VITE_ENGINE_TRANSPORT=demo` runs the engine
 * against the classic client's in-memory demo server instead: no server, no agent, for trying
 * the engine itself.
 */
import type {
  ClientMessage,
  PrClientMessage,
  RepoClientMessage,
  ShellClientMessage,
  TasksClientMessage,
  WorkspaceClientMessage,
} from '@yolren/contracts'
import { createAgentsService } from './agents/service'
import { createPlacesService } from './chat/places'
import { createFreshness, TICK_MS } from './agents/freshness'
import { createSetupService, isSetupMessage } from './agents/setup'
import { readComposerDefaults } from './agents/defaults'
import { createBrowserService, type BrowserClientMessage } from './browser/service'
import { createChatService } from './chat/service'
import { createConnection } from './core/connection'
import type { Transport } from './core/dev'
import {
  isDesktop,
  isStartupBenchmark,
  ownServerListening,
  ownServerToken,
  answerBrowserCommands,
  reportStartupMilestone,
  serverBaseUrl,
  showBrowserThread,
  WebSocketTransport,
} from './core/dev-runtime'
import { createEmitter } from './core/emitter'
import { lazyTransport } from './core/lazy-transport'
import { createProjectsStore } from './core/projects'
import { createWorkspaceService } from './git/branches'
import { createPrService } from './prs/service'
import { createRosterStore } from './core/roster'
import { createPhoneService, type PhoneClientMessage } from './phone/service'
import { createAppService } from './app/service'
import { createComputerService, type ComputerClientMessage } from './computer/service'
import { createOwnBrowserService, type OwnBrowserClientMessage } from './ownbrowser/service'
import { createFoldersService, type FoldersClientMessage } from './folders/service'
import { createMemoriesService, type MemoriesClientMessage } from './memories/service'
import { createPromptsService, type PromptsClientMessage } from './prompts/service'
import { createSchedulesService, type SchedulesClientMessage } from './schedules/service'
import { createRepoService } from './git/write'
import { pickSkillFolder } from './core/dev-mcp'
import { createMcpService, type McpClientMessage } from './mcp/service'
import { createDevicesService, type DevicesClientMessage } from './devices/service'
import { createShellService } from './shell/service'
import { createTasksService } from './tasks/service'
import { createSkillsService, type SkillsClientMessage } from './skills/service'
import { createFeedbackService, type FeedbackClientMessage } from './feedback/service'
import { createUsageService, type UsageClientMessage } from './usage/service'
import { keepStorage } from '../keepStorage'
import { isMainWindow } from '../windowKind'
import { createProfileService, isProfileStats } from './profile/service'
import { createResourcesService, type ResourcesClientMessage } from './resources/service'
import { createVoiceService, type VoiceClientMessage } from './voice/service'
import type {
  AgentsClientMessage,
  ChatClientMessage,
  Emit,
  Kept,
  PlacesClientMessage,
  ProjectsStore,
  RosterStore,
} from './core/types'
import { createHelpersService } from './helpers/service'
import { createThemesService, type ThemesClientMessage } from './themes/service'
import { createFleetService } from './fleet/service'
import { createImportsService, type ImportsClientMessage } from './imports/service'
import { createParallelService, type ParallelClientMessage } from './parallel/service'

export interface Engine {
  /** Whether a message is one of the engine's: its type starts with `chat.`, `agents.`, `phone.`,
      `repo.` (commit, push, open a pull request), `agentMcp.`, `agentSkills.`, `branch.`,
      `checkout.`, `pr.`, `shell.`, `usage.`, `feedback.`, `resources.`, `voice.`, `places.`,
      `engine.`, `browser.`, `devices.`, `computer.`, `ownBrowser.`, `imports.`, `tasks.`, `folders.`, `memories.`, `prompts.`, `themes.`
      or `schedules.`, or it is `profile.stats`. */
  handles(message: ClientMessage): boolean
  send(message: ClientMessage): void
  on(listener: Emit): () => void
}

// Read as written here (not through a variable): the build puts the values in by these names.
const serverUrl = (): string | undefined => {
  const url: unknown = import.meta.env.VITE_HARNESS_SERVER_URL
  return typeof url === 'string' && url ? url : undefined
}
const demo = (): boolean => import.meta.env.VITE_ENGINE_TRANSPORT === 'demo'

export function engineEnabled(): boolean {
  return isDesktop || serverUrl() !== undefined || demo()
}

function transportOf(): Transport {
  // The demo server is a chunk of its own, and isn't in a build that doesn't ask for it.
  if (import.meta.env.VITE_ENGINE_TRANSPORT === 'demo')
    return lazyTransport(() =>
      import('./core/dev-demo').then(({ demoTransport }) => demoTransport()),
    )
  return new WebSocketTransport(serverBaseUrl(serverUrl()), {
    ownServerToken,
    serverListening: ownServerListening(),
  })
}

const isChat = (message: ClientMessage): message is ChatClientMessage =>
  message.type.startsWith('chat.')
const isAgents = (message: ClientMessage): message is AgentsClientMessage =>
  message.type.startsWith('agents.')
const isPhone = (message: ClientMessage): message is PhoneClientMessage =>
  message.type.startsWith('phone.')
const isRepo = (message: ClientMessage): message is RepoClientMessage =>
  message.type.startsWith('repo.')
const isMcp = (message: ClientMessage): message is McpClientMessage =>
  message.type.startsWith('agentMcp.')
const isSkills = (message: ClientMessage): message is SkillsClientMessage =>
  message.type.startsWith('agentSkills.')
const isWorkspace = (message: ClientMessage): message is WorkspaceClientMessage =>
  message.type.startsWith('branch.') || message.type.startsWith('checkout.')
const isPr = (message: ClientMessage): message is PrClientMessage => message.type.startsWith('pr.')
const isShell = (message: ClientMessage): message is ShellClientMessage =>
  message.type.startsWith('shell.')
const isUsage = (message: ClientMessage): message is UsageClientMessage =>
  message.type.startsWith('usage.')
const isFeedback = (message: ClientMessage): message is FeedbackClientMessage =>
  message.type.startsWith('feedback.')
const isResources = (message: ClientMessage): message is ResourcesClientMessage =>
  message.type.startsWith('resources.')
const isVoice = (message: ClientMessage): message is VoiceClientMessage =>
  message.type.startsWith('voice.')
const isPlaces = (message: ClientMessage): message is PlacesClientMessage =>
  message.type.startsWith('places.') || message.type.startsWith('engine.')
const isBrowser = (message: ClientMessage): message is BrowserClientMessage =>
  message.type.startsWith('browser.')
const isDevices = (message: ClientMessage): message is DevicesClientMessage =>
  message.type.startsWith('devices.')
const isComputer = (message: ClientMessage): message is ComputerClientMessage =>
  message.type.startsWith('computer.')
const isOwnBrowser = (message: ClientMessage): message is OwnBrowserClientMessage =>
  message.type.startsWith('ownBrowser.')
const isFolders = (message: ClientMessage): message is FoldersClientMessage =>
  message.type.startsWith('folders.')
const isMemories = (message: ClientMessage): message is MemoriesClientMessage =>
  message.type.startsWith('memories.')
const isPrompts = (message: ClientMessage): message is PromptsClientMessage =>
  message.type.startsWith('prompts.')
const isSchedules = (message: ClientMessage): message is SchedulesClientMessage =>
  message.type.startsWith('schedules.')
const isThemes = (message: ClientMessage): message is ThemesClientMessage =>
  message.type.startsWith('themes.')
const isImports = (message: ClientMessage): message is ImportsClientMessage =>
  message.type.startsWith('imports.')
const isTasks = (message: ClientMessage): message is TasksClientMessage =>
  message.type.startsWith('tasks.')
const isParallel = (message: ClientMessage): message is ParallelClientMessage =>
  message.type.startsWith('parallel.')

/** What's kept between runs when the page has no storage (a test): for this run only. */
function memory(): Kept {
  const kept = new Map<string, string>()
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
  }
}

export function pageStorage(): Kept {
  try {
    const storage = globalThis.localStorage
    if (!storage) return memory()
    return {
      getItem: (key) => {
        try {
          return storage.getItem(key)
        } catch {
          return null
        }
      },
      setItem: (key, value) => {
        try {
          storage.setItem(key, value)
          // Which chats are side chats, say: with that gone they stand among the others for good.
          keepStorage()
        } catch {
          // Full or refused: it lasts until the window closes.
        }
      },
      onWritten: (listener) =>
        globalThis.addEventListener?.('storage', (event) => {
          if (event.storageArea === storage) listener(event.key)
        }),
    }
  } catch {
    return memory()
  }
}

/**
 * The desktop's startup benchmark (apps/desktop/scripts/benchmark-startup.js) ends a launch
 * once the page says its chats and its providers are in: `projects-ready` when the server
 * first listed the projects, `catalog-ready` when it first listed the providers. Only a
 * benchmark launch asks for these marks.
 */
export function reportWhenKnown(
  projects: Pick<ProjectsStore, 'known' | 'subscribe'>,
  roster: Pick<RosterStore, 'known' | 'subscribe'>,
  report: (name: 'projects-ready' | 'catalog-ready') => void = reportStartupMilestone,
): void {
  const once = (store: typeof projects, name: 'projects-ready' | 'catalog-ready') => {
    let done = false
    let stop: (() => void) | undefined
    const check = () => {
      if (done || !store.known) return
      done = true
      stop?.()
      report(name)
    }
    stop = store.subscribe(check)
    if (done) stop()
    else check()
  }
  once(projects, 'projects-ready')
  once(roster, 'catalog-ready')
}

export function startEngine(
  options: { transport?: Transport; roster?: RosterStore; kept?: Kept } = {},
): Engine {
  const transport = options.transport ?? transportOf()
  const connection = createConnection(transport)
  const { emit, on } = createEmitter()
  const projects = createProjectsStore(connection)
  const roster = options.roster ?? createRosterStore(connection)
  const kept = options.kept ?? pageStorage()
  const places = createPlacesService({ connection, projects, emit })
  const chat = createChatService({
    connection,
    projects,
    roster,
    emit,
    kept,
    recovers: isMainWindow(),
    places,
    onTurnFailed: (source, account) => agents.check(source, account),
  })
  const setup = createSetupService({ connection, roster, emit, chats: chat })
  const agents = createAgentsService({ connection, roster, emit: setup.decorate(emit) })
  // What a new chat started on last, for a window that has chosen nothing yet (an upgrade).
  void readComposerDefaults(connection)
  const phone = createPhoneService({ connection, emit })
  const repo = createRepoService({ connection, projects, kept, emit })
  const mcp = createMcpService({
    connection,
    roster,
    emit,
    onSignIn: (news) => resources.signIn(news),
  })
  const skills = createSkillsService({
    connection,
    roster,
    emit,
    ...(isDesktop ? { pickFolder: pickSkillFolder } : {}),
  })
  const workspace = createWorkspaceService({ connection, emit, threadOf: chat.threadOf })
  const parallel = createParallelService({
    connection,
    emit,
    runSetup: chat.runSetup,
    threadOf: chat.threadOf,
  })
  const prs = createPrService({ connection, emit })
  const shell = createShellService({ connection, emit })
  // A chat's helpers: read from what the chat half tells the window, and their own messages.
  const helpers = createHelpersService({ connection, projects, roster, emit, kept })
  on(helpers.heard)
  const usage = createUsageService({ connection, roster, emit })
  const profile = createProfileService({ connection, emit })
  const feedback = createFeedbackService({ connection, projects, emit })
  const resources = createResourcesService({ connection, projects, roster, emit })
  const voice = createVoiceService({ connection, emit })
  const browser = createBrowserService({
    connection,
    emit,
    threadOf: chat.threadOf,
    onThread: chat.onThread,
    onChats: (listener) => projects.subscribe(listener),
    // A window that says which chat is on screen runs the agent's browser commands: from then
    // on its announcement offers browser tools (lib/browser-capability.ts).
    announce: (thread) => {
      answerBrowserCommands()
      return showBrowserThread(
        (capabilities) => transport.request('client.capabilities', capabilities),
        thread,
      )
    },
  })
  // The agent tools app_read and app_change, answered by the page (features/appctl).
  createAppService({
    connection,
    shownThread: () => browser.shown().thread,
    sendCapabilities: (capabilities) => transport.request('client.capabilities', capabilities),
  })
  const devices = createDevicesService({ connection, emit, shown: browser.shown })
  const computer = createComputerService({
    connection,
    emit,
    threadOf: chat.threadOf,
    onThread: chat.onThread,
  })
  const ownBrowser = createOwnBrowserService({ connection, emit })
  const folders = createFoldersService({ connection, emit })
  const memories = createMemoriesService({ connection, emit })
  const prompts = createPromptsService({ connection, emit })
  const schedules = createSchedulesService({ connection, emit, serverSetup: chat.serverSetup })
  const themes = createThemesService({ connection, emit })
  const fleet = createFleetService({ connection, emit })
  const imports = createImportsService({ connection, emit })
  const tasks = createTasksService({ connection, projects, chats: chat, emit })
  if (isStartupBenchmark) reportWhenKnown(projects, roster)
  const freshness = createFreshness({ roster, setup })
  // Every listener for the server's pushes is on by now: a push is only read for a channel
  // someone listens to.
  connection.connect()
  if (isDesktop) followPreferences(connection)

  if (typeof window !== 'undefined') {
    // A socket can be left half-dead across a sleep: ask when the window is looked at again.
    const check = () => void transport.ensureHealthy().catch(() => {})
    window.addEventListener('focus', check)
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return
      check()
      freshness.looked()
    })
    window.setInterval(() => {
      if (document.visibilityState === 'visible') freshness.tick()
    }, TICK_MS)
  }

  return {
    handles: (message) =>
      isChat(message) ||
      isAgents(message) ||
      isShell(message) ||
      isPhone(message) ||
      isRepo(message) ||
      isMcp(message) ||
      isSkills(message) ||
      isUsage(message) ||
      isProfileStats(message) ||
      isFeedback(message) ||
      isResources(message) ||
      isVoice(message) ||
      isWorkspace(message) ||
      isPr(message) ||
      isPlaces(message) ||
      isBrowser(message) ||
      isDevices(message) ||
      isComputer(message) ||
      isOwnBrowser(message) ||
      isFolders(message) ||
      isMemories(message) ||
      isPrompts(message) ||
      isSchedules(message) ||
      isThemes(message) ||
      message.type.startsWith('fleet.') ||
      isImports(message) ||
      isTasks(message) ||
      isParallel(message),
    send(message) {
      if (helpers.handles(message)) helpers.handle(message)
      else if (isChat(message)) chat.handle(message)
      else if (isSetupMessage(message)) setup.handle(message)
      else if (isAgents(message)) {
        // Sent when the window gets the focus, and with `now` by Read limits again.
        if (message.type === 'agents.refresh') {
          if (message.now) freshness.asked()
          else freshness.looked()
        }
        agents.handle(message)
      } else if (isShell(message)) shell.handle(message)
      else if (isPhone(message)) phone.handle(message)
      else if (isRepo(message)) repo.handle(message)
      else if (isMcp(message)) mcp.handle(message)
      else if (isSkills(message)) skills.handle(message)
      else if (isUsage(message)) usage.handle(message)
      else if (isProfileStats(message)) profile.handle(message)
      else if (isFeedback(message)) feedback.handle(message)
      else if (isResources(message)) resources.handle(message)
      else if (isVoice(message)) voice.handle(message)
      else if (isWorkspace(message)) workspace.handle(message)
      else if (isPr(message)) prs.handle(message)
      else if (isPlaces(message)) places.handle(message)
      else if (isBrowser(message)) browser.handle(message)
      else if (isDevices(message)) devices.handle(message)
      else if (isComputer(message)) computer.handle(message)
      else if (isOwnBrowser(message)) ownBrowser.handle(message)
      else if (isFolders(message)) folders.handle(message)
      else if (isMemories(message)) memories.handle(message)
      else if (isPrompts(message)) prompts.handle(message)
      else if (isSchedules(message)) schedules.handle(message)
      else if (isThemes(message)) themes.handle(message)
      else if (message.type === 'fleet.watch' || message.type === 'fleet.act') fleet.handle(message)
      else if (isImports(message)) imports.handle(message)
      else if (isTasks(message)) tasks.handle(message)
      else if (isParallel(message)) parallel.handle(message)
    },
    on,
  }
}
