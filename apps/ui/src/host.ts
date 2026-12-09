/**
 * The page's line to the host process: a MessagePort handed over by the preload script.
 * Messages sent before the port arrives are queued and delivered in order. Also the page's
 * few calls on the desktop itself (the folder picker), through the preload's bridge.
 */
import type {
  Change,
  ClientMessage,
  DesktopBridge,
  FileEntry,
  HostMessage,
  SimAction,
  SimInput,
  SimDevice,
  SimSettings,
} from '@yolren/contracts'
import { engineEnabled, startEngine } from './engine'

// Holds the window's state (and its line to the host): swapped in place by the dev
// server's hot update it would start over empty, so the chats and what's open in them
// vanished until a reload. A change here reloads the page instead (the host keeps it all).
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

declare global {
  interface Window {
    yolren?: DesktopBridge
  }
}

type Listener = (message: HostMessage) => void

const listeners = new Set<Listener>()
const queue: ClientMessage[] = []
let port: MessagePort | null = null
/** The user's shell, as the host reported it when it connected. */
let shell = ''

/** The shell's name (zsh, bash, powershell), for the terminal's tabs. */
export const shellName = () =>
  shell
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.exe$/i, '') || 'shell'

/**
 * The chats and the agents are TasteCode's server's, not the host's: the engine (engine/)
 * stands in for the host for those two families of messages and answers them from the
 * server. Everything else still goes to the host. Null where there's no server to ask (a
 * plain browser), which keeps the demo stand-ins.
 */
const engine = engineEnabled() ? startEngine() : null
const ours = (type: string) =>
  type.startsWith('chat.') ||
  type.startsWith('agents.') ||
  type.startsWith('places.') ||
  type.startsWith('engine.')
const tell = (message: HostMessage) => {
  for (const listener of listeners) listener(message)
}
engine?.on(tell)

/**
 * The host can start over (it crashed and was started again) and hand the page a new port.
 * What it knew is gone with it, so: the terminals that were open are told they've ended, and
 * what was being read when it went (never a write) is asked again, so nothing waits for good.
 */
const READS = new Set<ClientMessage['type']>([
  'git.read',
  'fs.list',
  'fs.files',
  'fs.read',
  'git.status',
  'git.diff',
  'ports.list',
  'sim.list',
  'sim.settings',
  'mcp.list',
  'skills.list',
  'prs.list',
  'prs.detail',
  'github.status',
  'project.where',
])
/** Reads still unanswered, by their id, or by their type (and folder) for those with none. */
const reading = new Map<string, ClientMessage>()
const terminals = new Set<string>()
/** The simulator being watched, to watch it again. */
let watching: ClientMessage | null = null
const keyOf = (message: ClientMessage | HostMessage) =>
  'id' in message ? message.id : 'cwd' in message ? `${message.type}:${message.cwd}` : message.type

function post(to: MessagePort, message: ClientMessage) {
  if (message.type === 'pty.open') terminals.add(message.id)
  else if (message.type === 'pty.close') terminals.delete(message.id)
  else if (message.type === 'sim.watch') watching = message.udid ? message : null
  else if (READS.has(message.type)) reading.set(keyOf(message), message)
  to.postMessage(message)
}

if (window.yolren) {
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== 'yolren:host-port') return
    const [received] = event.ports
    if (!received) return
    const before = port
    port = received
    port.onmessage = (message: MessageEvent<HostMessage>) => {
      // A host that still answers for the engine's families isn't the one to believe.
      if (engine && ours(message.data.type)) return
      if (message.data.type === 'ready') shell = message.data.shell
      else if (message.data.type === 'pty.exit') terminals.delete(message.data.id)
      else if (reading.size) reading.delete(keyOf(message.data))
      tell(message.data)
    }
    if (before) {
      before.close()
      for (const id of terminals) tell({ type: 'pty.exit', id, code: -1 })
      terminals.clear()
      if (watching) port.postMessage(watching)
      for (const message of reading.values()) port.postMessage(message)
    }
    for (const message of queue.splice(0)) post(port, message)
  })
  window.yolren.connect()
}

export const host = {
  /** False when the interface runs in a plain browser instead of the desktop app. */
  available: Boolean(window.yolren),
  /** The chats and agents are TasteCode's server's (in the app, and in a browser that has
      a server to ask): not the host's, and not a plain browser's demo stand-ins. */
  engine: engine !== null,
  /** A plain browser with no server to ask: the designer's demo, the only place example
      data (chats, projects, tasks) is shown. Never in the app, never with the engine. */
  demo: !window.yolren && engine === null,

  send(message: ClientMessage): void {
    if (engine?.handles(message)) engine.send(message)
    else if (port) post(port, message)
    else queue.push(message)
  },

  on(listener: Listener): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

/** A folder's git state, as the host reads it (`git.info`). */
export type GitInfo = { path: string; display: string; branch: string | null; branches: string[] }

let asked = 0

/**
 * Reads a folder's git state in the host: its current branch and local branches. Outside
 * the desktop app (a plain browser) there's no host: it answers with no git.
 */
export function readGit(path: string): Promise<GitInfo> {
  if (!host.available) return Promise.resolve({ path, display: path, branch: null, branches: [] })
  const id = `git-${++asked}`
  return new Promise((resolve) => {
    const stop = host.on((message) => {
      if (message.type !== 'git.info' || message.id !== id) return
      stop()
      resolve({
        path: message.path,
        display: message.display,
        branch: message.branch,
        branches: message.branches,
      })
    })
    host.send({ type: 'git.read', id, path })
  })
}

/**
 * The system's folder picker: the folder chosen, as an absolute path, or null if cancelled.
 * In a plain browser the browser's own picker gives only the folder's name, which stands in
 * for its path.
 */
export async function pickFolder(): Promise<string | null> {
  if (window.yolren) return window.yolren.openFolder()
  const browser = window as Window & { showDirectoryPicker?: () => Promise<{ name: string }> }
  if (!browser.showDirectoryPicker) return null
  try {
    return (await browser.showDirectoryPicker()).name
  } catch {
    return null
  }
}

/**
 * Asks the host something and waits for its answer: the message `make` builds (given a
 * fresh id), answered by the host's message of type `reply` with the same id.
 */
export function request<K extends HostMessage['type']>(
  make: (id: string) => ClientMessage,
  reply: K,
): Promise<Extract<HostMessage, { type: K }>> {
  const id = `ask-${++asked}`
  return new Promise((resolve) => {
    const stop = host.on((message) => {
      if (message.type !== reply || !('id' in message) || message.id !== id) return
      stop()
      resolve(message as Extract<HostMessage, { type: K }>)
    })
    host.send(make(id))
  })
}

/** A folder's entries, folders first (Files). Outside the desktop app: none. */
export async function listFolder(path: string): Promise<{ entries: FileEntry[]; error?: string }> {
  if (!host.available) return { entries: [] }
  const { entries, error } = await request((id) => ({ type: 'fs.list', id, path }), 'fs.entries')
  return error ? { entries, error } : { entries }
}

/** Every file under a folder (paths from it), for Go to file. */
export async function listAllFiles(path: string): Promise<{ files: string[]; truncated: boolean }> {
  if (!host.available) return { files: [], truncated: false }
  const { files, truncated } = await request((id) => ({ type: 'fs.files', id, path }), 'fs.all')
  return { files, truncated: !!truncated }
}

export type FileView = Omit<Extract<HostMessage, { type: 'fs.file' }>, 'type' | 'id'>

/** A file to show: its text, or an image's bytes. */
export async function readFile(path: string): Promise<FileView> {
  if (!host.available) return { path, kind: 'missing', size: 0 }
  const {
    type: _type,
    id: _id,
    ...file
  } = await request((id) => ({ type: 'fs.read', id, path }), 'fs.file')
  return file
}

export type Done = { ok: boolean; error?: string; mtime?: number }

const done = async (make: (id: string) => ClientMessage): Promise<Done> => {
  if (!host.available) return { ok: false, error: 'Not in the desktop app' }
  const { type: _type, id: _id, ...answer } = await request(make, 'fs.done')
  return answer
}

/** Saves a file's text; `mtime` (from reading it) guards against writing over a newer one. */
export const writeFile = (path: string, text: string, mtime?: number) =>
  done((id) =>
    mtime === undefined
      ? { type: 'fs.write', id, path, text }
      : { type: 'fs.write', id, path, text, mtime },
  )

/** A new empty file or folder. */
export const createEntry = (path: string, dir: boolean) =>
  done((id) => ({ type: 'fs.create', id, path, dir }))

/** Renames or moves a file or folder. */
export const renameEntry = (from: string, to: string) =>
  done((id) => ({ type: 'fs.rename', id, from, to }))

/** Copies a file or folder. */
export const copyEntry = (from: string, to: string) =>
  done((id) => ({ type: 'fs.copy', id, from, to }))

/** Moves a file or folder to the Trash (the desktop app's main does it). */
export const trashEntry = async (path: string) => (await window.yolren?.trash(path)) ?? false

/** Shows a file or folder in the system's file manager. */
export const revealEntry = (path: string) => window.yolren?.reveal(path)

export type Changes = { repo: boolean; root: string; branch: string | null; files: Change[] }

/** A folder's uncommitted changes, against the last commit. */
export async function readChanges(path: string): Promise<Changes> {
  if (!host.available) return { repo: false, root: path, branch: null, files: [] }
  const { repo, root, branch, files } = await request(
    (id) => ({ type: 'git.status', id, path }),
    'git.changes',
  )
  return { repo, root, branch, files }
}

/** One changed file's unified diff, from its first hunk; null for a binary file. */
export async function readPatch(
  root: string,
  change: Change,
): Promise<{ patch: string | null; truncated?: boolean }> {
  if (!host.available) return { patch: '' }
  const { patch, truncated } = await request(
    (id) => ({ type: 'git.diff', id, root, change }),
    'git.patch',
  )
  return truncated ? { patch, truncated } : { patch }
}

/** Dev servers listening on this machine, by port. */
export async function listPorts(): Promise<{ port: number; command: string }[]> {
  if (!host.available) return []
  return (await request((id) => ({ type: 'ports.list', id }), 'ports.info')).ports
}

export type Simulators = {
  available: boolean
  devices: SimDevice[]
  /** Device types to offer adding (iPhone Duo), with no simulator yet. */
  addable: { id: string; name: string }[]
  /** "Xcode 27.0". */
  xcode?: string | undefined
}

/** The iOS simulators; `available` is false without Xcode or off macOS. */
export async function listSimulators(): Promise<Simulators> {
  if (!host.available) return { available: false, devices: [], addable: [] }
  const { available, devices, addable, xcode } = await request(
    (id) => ({ type: 'sim.list', id }),
    'sim.devices',
  )
  return { available, devices, addable: addable ?? [], xcode }
}

/** Makes a simulator of a device type; its udid when done. */
export async function createSimulator(deviceType: string, name: string) {
  const { ok, error, udid } = await request(
    (id) => ({ type: 'sim.create', id, deviceType, name }),
    'sim.done',
  )
  return { ok, error, udid }
}

/** Boots a simulator, or shuts it down. */
export async function powerSimulator(udid: string, on: boolean) {
  const { ok, error } = await request((id) => ({ type: 'sim.power', id, udid, on }), 'sim.done')
  return { ok, error }
}

/** Does something to a simulator: a screenshot or a stopped recording comes with its
    file's path (and a screenshot with its PNG). */
export async function simulatorDo(udid: string, name: string, action: SimAction) {
  const { ok, error, path, data } = await request(
    (id) => ({ type: 'sim.do', id, udid, name, action }),
    'sim.done',
  )
  return { ok, error, path, data }
}

/** A booted simulator's settings (appearance, contrast, text size, status bar). */
export async function simulatorSettings(udid: string): Promise<SimSettings | null> {
  if (!host.available) return null
  const {
    type: _type,
    id: _id,
    ...state
  } = await request((id) => ({ type: 'sim.settings', id, udid }), 'sim.state')
  return state
}

/** Brings up Apple's Simulator app on this device. */
export const openSimulator = (udid: string) => host.send({ type: 'sim.open', udid })

/** Streams a booted simulator's screen to `onFrame` until the returned stop is called. */
export function watchSimulator(udid: string, onFrame: (data: Uint8Array, mime: string) => void) {
  const off = host.on((message) => {
    if (message.type === 'sim.frame' && message.udid === udid) onFrame(message.data, message.mime)
  })
  host.send({ type: 'sim.watch', udid })
  return () => {
    off()
    host.send({ type: 'sim.watch', udid: null })
  }
}

/** A touch, a key, text or a hardware button for a booted simulator (its screen shows it). */
export const simulatorInput = (udid: string, input: SimInput) =>
  host.send({ type: 'sim.input', udid, input })

/** Hears whether a simulator takes input (told after the first input to it), until the
    returned stop is called. */
export function onSimulatorInputs(udid: string, listener: (ok: boolean, error?: string) => void) {
  return host.on((message) => {
    if (message.type === 'sim.inputs' && message.udid === udid) listener(message.ok, message.error)
  })
}
