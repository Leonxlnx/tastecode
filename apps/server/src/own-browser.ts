/**
 * The browser the user already uses, for their agents (Settings › Browser › Your own browser).
 *
 * TasteCode's own Browser starts signed out of everything. These are the ways into the browser
 * the user is signed in with. Each is an MCP server its maker ships, running on this computer
 * over stdio, and one that is connected goes to every chat whose agent takes MCP servers, in
 * every project, beside the project's own.
 *
 * TasteCode only starts the server as its maker documents it, and looks whether the browser's
 * part is there: whether a folder or a file exists, and whether the port Chrome wrote down for
 * exactly this answers. It never installs or changes anything in the user's browser, never opens
 * it and never reads what is in it. A way that is off is not looked at.
 */
import { access, readdir, readFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  PRODUCT_NAME,
  type McpServerConfig,
  type OwnBrowserStatus,
  type OwnBrowserWay,
} from '@harness/contracts'
import { invalidateCommandCache, locateCommand, spawnCli, StdioJsonRpc } from '@harness/proc'
import { z } from 'zod'

type Needs = NonNullable<OwnBrowserWay['needs']>
export type Launch = { command: string; args: string[] }
type Look = { launch?: Launch; needs?: Needs }

/** Where this computer keeps its browsers and programs: a test looks at folders of its own. */
export type OwnBrowserPlaces = {
  platform: NodeJS.Platform
  home: string
  env: NodeJS.ProcessEnv
  locate: (command: string) => Promise<string | undefined>
  /** Whether something listens on this port of this computer. */
  listens: (port: number) => Promise<boolean>
}

type Way = {
  id: string
  /** The name its maker's own instructions give the server, so one the user set up in an agent
      by hand is replaced in a chat, not there twice. */
  server: string
  name: string
  look: (places: OwnBrowserPlaces) => Promise<Look>
  /** What its server calls itself, where another program goes by the same command. */
  answersAs?: string
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  )

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code
/** The system kept a folder from this app, as macOS does until the user allows it. */
const refused = (error: unknown) => ['EPERM', 'EACCES'].includes(errorCode(error) ?? '')

/**
 * A command of npm's, as every agent can start it. Some start a server without a shell, which
 * Windows does not do for a batch file: there it is the script the batch file runs, in Node.js.
 */
async function npmCommand(
  { platform, locate }: OwnBrowserPlaces,
  command: string,
  script: string[],
): Promise<Launch | undefined> {
  const found = await locate(command)
  if (!found) return undefined
  if (platform !== 'win32' || /\.exe$/i.test(found)) return { command: found, args: [] }
  const folder = path.dirname(found)
  const file = path.join(folder, 'node_modules', ...script)
  const beside = path.join(folder, 'node.exe')
  const node = (await exists(beside)) ? beside : await locate('node')
  return node && /\.exe$/i.test(node) && (await exists(file))
    ? { command: node, args: [file] }
    : undefined
}

const npx = async (places: OwnBrowserPlaces, args: string[]): Promise<Launch | undefined> => {
  const command = await npmCommand(places, 'npx', ['npm', 'bin', 'npx-cli.js'])
  return command && { command: command.command, args: [...command.args, '-y', ...args] }
}

/** The folder a browser keeps its profiles in, where it is unless the user moved it. */
function profilesOf(browser: 'chrome' | 'edge', { platform, home, env }: OwnBrowserPlaces): string {
  if (platform === 'win32')
    return path.join(
      env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
      ...(browser === 'chrome' ? ['Google', 'Chrome'] : ['Microsoft', 'Edge']),
      'User Data',
    )
  if (platform === 'darwin')
    return path.join(
      home,
      'Library',
      'Application Support',
      ...(browser === 'chrome' ? ['Google', 'Chrome'] : ['Microsoft Edge']),
    )
  return path.join(
    env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME || path.join(home, '.config'),
    browser === 'chrome' ? 'google-chrome' : 'microsoft-edge',
  )
}

/** Whether the running Chrome lets programs of this computer connect: it writes the port down. */
async function chromePart(places: OwnBrowserPlaces): Promise<Needs | undefined> {
  const folder = profilesOf('chrome', places)
  let text: string
  try {
    text = await readFile(path.join(folder, 'DevToolsActivePort'), 'utf8')
  } catch (error) {
    if (refused(error)) return 'access'
    return (await exists(folder)) ? 'permission' : 'browser'
  }
  const port = Number(text.split('\n')[0])
  return Number.isInteger(port) && port > 0 && port < 65536 && (await places.listens(port))
    ? undefined
    : 'permission'
}

const PLAYWRIGHT_EXTENSION = 'mmlmfjhmonkocbjadbfplnigmagldckm'

/** The browser and profile that have Playwright's extension, as its server takes them. */
async function playwrightPart(
  places: OwnBrowserPlaces,
): Promise<{ args: string[] } | { needs: Needs }> {
  let kept = false
  for (const browser of ['chrome', 'edge'] as const) {
    const folder = profilesOf(browser, places)
    let entries: string[]
    try {
      entries = await readdir(folder)
    } catch (error) {
      kept ||= refused(error)
      continue
    }
    // Its server looks in the profile "Default" unless told another.
    const profiles = entries
      .filter((name) => name === 'Default' || /^Profile \d+$/.test(name))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    for (const profile of profiles)
      if (await exists(path.join(folder, profile, 'Extensions', PLAYWRIGHT_EXTENSION)))
        return {
          args: [
            ...(browser === 'edge' ? ['--browser=msedge'] : []),
            ...(profile === 'Default' ? [] : [`--profile-dir-name=${profile}`]),
          ],
        }
  }
  return { needs: kept ? 'access' : 'extension' }
}

/** The makers' documented commands, held to the major version they were checked with. */
const WAYS: readonly Way[] = [
  {
    // https://github.com/ChromeDevTools/chrome-devtools-mcp, docs/advanced-usage.md. The two `no-`
    // options keep its usage counts, and the addresses of pages it measures, on this computer.
    id: 'chrome',
    server: 'chrome-devtools',
    name: 'Google Chrome',
    look: async (places) => {
      const launch = await npx(places, [
        'chrome-devtools-mcp@1',
        '--autoConnect',
        '--no-usage-statistics',
        '--no-performance-crux',
      ])
      if (!launch) return { needs: 'node' }
      const needs = await chromePart(places)
      return { launch, ...(needs ? { needs } : {}) }
    },
  },
  {
    // https://github.com/microsoft/playwright/tree/main/packages/extension
    id: 'playwright',
    server: 'playwright-extension',
    name: 'Chrome or Edge with the Playwright extension',
    look: async (places) => {
      const part = await playwrightPart(places)
      const launch = await npx(places, [
        '@playwright/mcp@0',
        '--extension',
        ...('args' in part ? part.args : []),
      ])
      if (!launch) return { needs: 'node' }
      return { launch, ...('needs' in part ? { needs: part.needs } : {}) }
    },
  },
  {
    // https://github.com/anomalyco/browse: its installer connects the extension and keeps the
    // program current, so the program it leaves here is what runs.
    id: 'browse',
    server: 'browse',
    name: 'OpenCode Browse',
    answersAs: 'browse',
    look: async (places) => {
      const launch = await npmCommand(places, 'browse', ['@opencode', 'browse', 'dist', 'cli.mjs'])
      return launch
        ? { launch: { ...launch, args: [...launch.args, 'mcp'] } }
        : { needs: 'program' }
    },
  },
  {
    // https://docs.aside.com/help/developers
    id: 'aside',
    server: 'aside',
    name: 'Aside',
    look: async ({ locate }) => {
      const command = await locate('aside')
      return command ? { launch: { command, args: ['mcp'] } } : { needs: 'program' }
    },
  },
]

/** The names of the servers TasteCode adds itself, for lists that show the user's own. */
export const OWN_BROWSER_SERVER_IDS: ReadonlySet<string> = new Set(WAYS.map((way) => way.server))

const InitializedSchema = z.object({
  serverInfo: z.object({ name: z.string() }).partial().optional(),
})

/** npm downloads a server the first time it runs. */
const GREET_TIMEOUT_MS = 120_000

/**
 * Starts a server, says hello and stops it: what an agent does first, without using a tool, so
 * the browser is not touched. Answers with what the server calls itself.
 */
export async function greetServer(
  { command, args }: Launch,
  timeoutMs = GREET_TIMEOUT_MS,
): Promise<string> {
  const child = spawnCli(command, args, { cwd: os.tmpdir() })
  const rpc = new StdioJsonRpc(child, 'It')
  let said = ''
  rpc.onStderr((text) => {
    said = (said + text).slice(-4_000)
  })
  try {
    const { serverInfo } = await rpc.request(
      'initialize',
      {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'tastecode', version: '1.0.0' },
      },
      { timeoutMs, result: InitializedSchema },
    )
    return serverInfo?.name ?? ''
  } catch (error) {
    // Its own last words say more than that it stopped, but npm's are where its log is.
    const line = said
      .split('\n')
      .map((one) => one.replace(/^npm (?:error|ERR!)\s*/i, '').trim())
      .filter((one) => one && !/complete log of this run/i.test(one))
      .at(-1)
    throw new Error(
      (line ?? (error instanceof Error ? error.message : String(error))).slice(0, 300),
    )
  } finally {
    await rpc.dispose().catch(() => {})
  }
}

function listens(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const end = (answer: boolean) => {
      socket.destroy()
      resolve(answer)
    }
    socket.setTimeout(1_000, () => end(false))
    socket.once('connect', () => end(true))
    socket.once('error', () => end(false))
  })
}

const HERE = (): OwnBrowserPlaces => ({
  platform: process.platform,
  home: os.homedir(),
  env: process.env,
  locate: (command) => locateCommand(command),
  listens,
})

type Greeting = { launch: string; state: 'checking' | 'ok' | 'failed' | 'other'; error?: string }

export class OwnBrowser {
  readonly #read: () => readonly string[]
  readonly #write: (ids: readonly string[]) => void
  readonly #onStatus: (status: OwnBrowserStatus) => void
  readonly #onServers: () => void
  readonly #places: OwnBrowserPlaces
  readonly #greet: (launch: Launch) => Promise<string>
  readonly #looks = new Map<string, Look>()
  readonly #greetings = new Map<string, Greeting>()
  #toldStatus = ''
  #toldServers = '[]'

  constructor(options: {
    /** The ways that are on, as they are kept. */
    read: () => readonly string[]
    write: (ids: readonly string[]) => void
    /** Something a window shows changed. */
    onStatus?: (status: OwnBrowserStatus) => void
    /** Chats get other servers than before. */
    onServers?: () => void
    places?: OwnBrowserPlaces
    greet?: (launch: Launch) => Promise<string>
  }) {
    this.#read = options.read
    this.#write = options.write
    this.#onStatus = options.onStatus ?? (() => {})
    this.#onServers = options.onServers ?? (() => {})
    this.#places = options.places ?? HERE()
    this.#greet = options.greet ?? greetServer
  }

  /** Finds the commands of the ways that are on, for the chats that start first. */
  start(): Promise<void> {
    return this.#look()
  }

  status(): OwnBrowserStatus {
    const on = new Set(this.#read())
    return { ways: WAYS.map((way) => this.#stateOf(way, on.has(way.id))) }
  }

  /** Looks again, and starts each server that is on and was not started yet. */
  async refresh(): Promise<OwnBrowserStatus> {
    await this.#look()
    for (const way of this.#on()) this.#check(way)
    this.#tell()
    return this.status()
  }

  /** On again for one that is on tries again. */
  async set(id: string, on: boolean): Promise<OwnBrowserStatus> {
    if (!WAYS.some((way) => way.id === id)) throw new Error('There is no such way to a browser.')
    this.#write([...this.#read().filter((one) => one !== id), ...(on ? [id] : [])])
    this.#greetings.delete(id)
    this.#looks.delete(id)
    // A program installed a moment ago is found now, not when the last answer runs out.
    if (on) invalidateCommandCache()
    return this.refresh()
  }

  /** The servers a chat gets. One that did not start is left out: its agent could not use it. */
  servers(): McpServerConfig[] {
    return this.#usable().map(({ way, launch }) => ({
      id: way.server,
      displayName: way.name,
      enabled: true,
      transport: { type: 'stdio', command: launch.command, args: launch.args },
    }))
  }

  /** Which browser is for what, for a chat that has both. */
  instructions(): string | undefined {
    const ways = this.#usable().map(({ way }) => `"${way.server}" (${way.name})`)
    if (ways.length === 0) return undefined
    return `## Two browsers\nUse ${PRODUCT_NAME}'s own browser_* tools for web pages, and the user's real browser, through the MCP server${ways.length > 1 ? 's' : ''} ${ways.join(' or ')}, only when the user asks for it or the task needs a site they are signed in to there: it acts as them, so do nothing in it beyond the task.`
  }

  #on(): Way[] {
    const on = new Set(this.#read())
    return WAYS.filter((way) => on.has(way.id))
  }

  #usable(): { way: Way; launch: Launch }[] {
    return this.#on().flatMap((way) => {
      const launch = this.#looks.get(way.id)?.launch
      const greeting = this.#greetings.get(way.id)?.state
      return launch && greeting !== 'failed' && greeting !== 'other' ? [{ way, launch }] : []
    })
  }

  async #look(): Promise<void> {
    await Promise.all(
      this.#on().map(async (way) => {
        const look = await way.look(this.#places)
        this.#looks.set(way.id, look)
      }),
    )
    this.#tell()
  }

  #check(way: Way): void {
    const launch = this.#looks.get(way.id)?.launch
    if (!launch) return
    const key = JSON.stringify(launch)
    if (this.#greetings.get(way.id)?.launch === key) return
    const greeting: Greeting = { launch: key, state: 'checking' }
    this.#greetings.set(way.id, greeting)
    const end = (state: Greeting['state'], error?: string) => {
      // Disconnected, or asked again, meanwhile.
      if (this.#greetings.get(way.id) !== greeting) return
      this.#greetings.set(way.id, { ...greeting, state, ...(error ? { error } : {}) })
      this.#tell()
    }
    this.#greet(launch).then(
      (name) => end(way.answersAs && name !== way.answersAs ? 'other' : 'ok'),
      (error: unknown) => end('failed', error instanceof Error ? error.message : String(error)),
    )
  }

  #stateOf({ id }: Way, on: boolean): OwnBrowserWay {
    if (!on) return { id, on, state: 'off' }
    const look = this.#looks.get(id)
    const greeting = this.#greetings.get(id)
    if (look && !look.launch) return { id, on, state: 'needs', needs: look.needs ?? 'program' }
    if (greeting?.state === 'other') return { id, on, state: 'needs', needs: 'program' }
    if (greeting?.state === 'failed')
      return { id, on, state: 'failed', ...(greeting.error ? { error: greeting.error } : {}) }
    if (greeting?.state !== 'ok') return { id, on, state: 'checking' }
    if (look?.needs) return { id, on, state: 'needs', needs: look.needs }
    return { id, on, state: 'connected' }
  }

  #tell(): void {
    const servers = JSON.stringify(this.servers())
    if (servers !== this.#toldServers) {
      this.#toldServers = servers
      this.#onServers()
    }
    const status = this.status()
    const text = JSON.stringify(status)
    if (text === this.#toldStatus) return
    this.#toldStatus = text
    this.#onStatus(status)
  }
}
