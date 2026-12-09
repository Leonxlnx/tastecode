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
import type { ClientMessage, ShellClientMessage } from '@yolren/contracts'
import { createAgentsService } from './agents/service'
import { createChatService } from './chat/service'
import { createConnection } from './core/connection'
import type { Transport } from './core/dev'
import {
  isDesktop,
  isStartupBenchmark,
  ownServerListening,
  ownServerToken,
  reportStartupMilestone,
  serverBaseUrl,
  WebSocketTransport,
} from './core/dev-runtime'
import { createEmitter } from './core/emitter'
import { lazyTransport } from './core/lazy-transport'
import { createProjectsStore } from './core/projects'
import { createRosterStore } from './core/roster'
import { createShellService } from './shell/service'
import type {
  AgentsClientMessage,
  ChatClientMessage,
  Emit,
  Kept,
  ProjectsStore,
  RosterStore,
} from './core/types'

export interface Engine {
  /** Whether a message is one of the engine's: its type starts with `chat.`, `agents.` or `shell.`. */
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
const isShell = (message: ClientMessage): message is ShellClientMessage =>
  message.type.startsWith('shell.')

/** What's kept between runs when the page has no storage (a test): for this run only. */
function memory(): Kept {
  const kept = new Map<string, string>()
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
  }
}

function pageStorage(): Kept {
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
        } catch {
          // Full or refused: it lasts until the window closes.
        }
      },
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
  const chat = createChatService({
    connection,
    projects,
    roster,
    emit,
    kept: options.kept ?? pageStorage(),
  })
  const agents = createAgentsService({ connection, roster, emit })
  const shell = createShellService({ connection, emit })
  if (isStartupBenchmark) reportWhenKnown(projects, roster)
  // Every listener for the server's pushes is on by now: a push is only read for a channel
  // someone listens to.
  connection.connect()

  if (typeof window !== 'undefined') {
    // A socket can be left half-dead across a sleep: ask when the window is looked at again.
    const check = () => void transport.ensureHealthy().catch(() => {})
    window.addEventListener('focus', check)
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check()
    })
  }

  return {
    handles: (message) => isChat(message) || isAgents(message) || isShell(message),
    send(message) {
      if (isChat(message)) chat.handle(message)
      else if (isAgents(message)) agents.handle(message)
      else if (isShell(message)) shell.handle(message)
    },
    on,
  }
}
