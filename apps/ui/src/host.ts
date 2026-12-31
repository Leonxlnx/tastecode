import type {
  Change,
  ClientMessage,
  DesktopBridge,
  FileEntry,
  HostMessage,
  PatchExtras,
  SimAction,
  SimInput,
  SimDevice,
  SimSettings,
} from '@yolren/contracts'
import { engineEnabled, startEngine } from './engine'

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
let shell = ''
let windowsBuild: number | undefined

export const shellName = () =>
  shell
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.exe$/i, '') || 'shell'

/**
 * How xterm has to treat a terminal of this computer, once the host said that it runs Windows:
 * there the system draws the screen again after every change of its size, and a screen that
 * does not know moves lines out of its scrollback under that drawing, where they are lost.
 */
export const windowsPty = () =>
  windowsBuild === undefined ? undefined : { backend: 'conpty' as const, buildNumber: windowsBuild }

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
 * what was being read when it went (never a write) is asked again, so nothing waits for good. A
 * write it went down with may or may not have happened: it is told that it failed.
 * A read it went down with twice may be what ends it: that one is not asked again. When the
 * host stays down (the preload's message comes without a port), what can be told so is.
 */
const READS = new Set<ClientMessage['type']>([
  'git.read',
  'fs.list',
  'fs.files',
  'scripts.list',
  'editors.list',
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
/** Writes to files, each answered by `fs.done`. */
const WRITES = new Set<ClientMessage['type']>([
  'fs.write',
  'fs.create',
  'fs.rename',
  'fs.copy',
  'git.init',
])
/** Reads and writes still unanswered, by their id, or by their type (and folder) for those with none, and
    how many hosts have ended over each. */
const reading = new Map<string, { message: ClientMessage; ended: number }>()
const terminals = new Set<string>()
/** The host stays down until something asks for it again. */
let down = false
/** Whether the page ever had a port: a new one then takes over from a host that ended. */
let had = false
/** The simulator being watched, to watch it again. */
let watching: ClientMessage | null = null
/** Whether the page watches the profile, to watch it again. */
let watchingProfile = false
/** Whether the page watches the background picture, to watch it again. */
let watchingBackground = false
const keyOf = (message: ClientMessage | HostMessage) =>
  'id' in message ? message.id : 'cwd' in message ? `${message.type}:${message.cwd}` : message.type

function post(to: MessagePort, message: ClientMessage) {
  if (message.type === 'pty.open') terminals.add(message.id)
  else if (message.type === 'pty.close') terminals.delete(message.id)
  else if (message.type === 'sim.watch') watching = message.udid ? message : null
  else if (message.type === 'profile.watch') watchingProfile = true
  else if (message.type === 'background.watch') watchingBackground = true
  else if (READS.has(message.type) || WRITES.has(message.type))
    reading.set(keyOf(message), { message, ended: 0 })
  to.postMessage(message)
}

const STOPPED = 'Files and Git stopped working. Restart the app to try again.'
const STARTED_OVER = 'Files and Git started over. Try again.'

/** The answer that says a message failed, for those whose answer can. */
function failureOf(message: ClientMessage): HostMessage | undefined {
  switch (message.type) {
    case 'pty.open':
      return { type: 'pty.exit', id: message.id, code: -1 }
    case 'git.read': {
      const { id, path } = message
      return { type: 'git.info', id, path, display: path, branch: null, branches: [] }
    }
    case 'fs.list':
      return { type: 'fs.entries', id: message.id, path: message.path, entries: [], error: STOPPED }
    case 'fs.files':
      return { type: 'fs.all', id: message.id, path: message.path, files: [] }
    case 'git.status': {
      const { id, path } = message
      const none = { repo: false, root: path, branch: null, files: [] }
      return { type: 'git.changes', id, ...none, git: 'failed', error: STOPPED }
    }
    case 'editors.list':
      return { type: 'editors.listed', id: message.id, editors: [] }
    case 'editor.open':
      return { type: 'editor.opened', id: message.id, problem: 'failed' }
    case 'git.diff':
      return { type: 'git.patch', id: message.id, patch: null }
    case 'mcp.list':
      return { type: 'mcp.list', cwd: message.cwd, servers: [], error: STOPPED }
    case 'prs.list':
      return { type: 'prs.list', id: message.id, state: 'failed', prs: [], error: STOPPED }
    case 'prs.detail':
      return { type: 'prs.detail', id: message.id, error: STOPPED }
    case 'fs.write':
    case 'fs.create':
    case 'fs.rename':
    case 'fs.copy':
    case 'git.init':
      return { type: 'fs.done', id: message.id, ok: false, error: down ? STOPPED : STARTED_OVER }
    default:
      return undefined
  }
}

function endTerminals() {
  for (const id of terminals) tell({ type: 'pty.exit', id, code: -1 })
  terminals.clear()
}

/** For a host that is down: the message is told that it failed, or waits for the next one. */
function hold(message: ClientMessage) {
  const failure = down ? failureOf(message) : undefined
  if (failure) tell(failure)
  else queue.push(message)
}

function hostDown() {
  port?.close()
  port = null
  down = true
  endTerminals()
  for (const [key, { message }] of reading) {
    const failure = failureOf(message)
    if (!failure) continue
    reading.delete(key)
    tell(failure)
  }
  for (const message of queue.splice(0)) hold(message)
}

if (window.yolren) {
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== 'yolren:host-port') return
    const [received] = event.ports
    if (!received) return hostDown()
    const before = port
    port = received
    down = false
    port.onmessage = (message: MessageEvent<HostMessage>) => {
      // A host that still answers for the engine's families isn't the one to believe.
      if (engine && ours(message.data.type)) return
      if (message.data.type === 'ready') {
        shell = message.data.shell
        windowsBuild = message.data.windowsBuild
      } else if (message.data.type === 'pty.exit') terminals.delete(message.data.id)
      else if (reading.size) reading.delete(keyOf(message.data))
      tell(message.data)
    }
    before?.close()
    if (had) {
      endTerminals()
      if (watching) port.postMessage(watching)
      if (watchingProfile) port.postMessage({ type: 'profile.watch' })
      if (watchingBackground) port.postMessage({ type: 'background.watch' })
      // A list of its own: who hears of a failure may read something new.
      const unanswered = [...reading]
      for (const [key, read] of unanswered) {
        read.ended += 1
        if (read.ended < 2 && !WRITES.has(read.message.type)) {
          port.postMessage(read.message)
          continue
        }
        reading.delete(key)
        const failure = failureOf(read.message)
        if (failure) tell(failure)
      }
    }
    had = true
    for (const message of queue.splice(0)) post(port, message)
  })
  window.yolren.connect()
}

export const host = {
  available: Boolean(window.yolren),
  /** The chats and agents are TasteCode's server's (in the app, and in a browser that has
      a server to ask): not the host's, and not a plain browser's demo stand-ins. */
  engine: engine !== null,
  /** A plain browser with no server to ask: the designer's demo, the only place example
      data (chats, projects, tasks) is shown. Never in the app, never with the engine. */
  demo: !window.yolren && engine === null,

  send(message: ClientMessage): void {
    if (engine?.handles(message)) return engine.send(message)
    if (port) return post(port, message)
    // A terminal the person opens is the way to try a host that stays down once more.
    if (down && message.type === 'pty.open') {
      down = false
      queue.push(message)
      window.yolren?.connect()
    } else hold(message)
  },

  on(listener: Listener): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

/** A folder's git state, as the host reads it (`git.info`). */
export type GitInfo = { path: string; display: string; branch: string | null; branches: string[] }

let asked = 0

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

/** Asks for folders, any number in one go; none: it was cancelled. */
export async function pickFolders(): Promise<string[]> {
  if (window.yolren?.openFolders) return window.yolren.openFolders()
  const one = await pickFolder()
  return one ? [one] : []
}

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

/** `root`, here and below: the folder that is open, which `path` is or lies in (empty: none). */
export async function listFolder(
  path: string,
  root: string,
): Promise<{ entries: FileEntry[]; error?: string }> {
  if (!host.available) return { entries: [] }
  const { entries, error } = await request(
    (id) => ({ type: 'fs.list', id, path, root }),
    'fs.entries',
  )
  return error ? { entries, error } : { entries }
}

export async function listAllFiles(path: string): Promise<{ files: string[]; truncated: boolean }> {
  if (!host.available) return { files: [], truncated: false }
  const { files, truncated } = await request((id) => ({ type: 'fs.files', id, path }), 'fs.all')
  return { files, truncated: !!truncated }
}

export type FileView = Omit<Extract<HostMessage, { type: 'fs.file' }>, 'type' | 'id'>

/** `since`: only when the file is another than at that `mtime` (else `unchanged`, no text). */
export async function readFile(path: string, root: string, since?: number): Promise<FileView> {
  if (!host.available) return { path, kind: 'missing', size: 0 }
  const {
    type: _type,
    id: _id,
    ...file
  } = await request(
    (id) => ({ type: 'fs.read', id, path, root, ...(since === undefined ? {} : { since }) }),
    'fs.file',
  )
  return file
}

export type Done = { ok: boolean; error?: string; mtime?: number }

const done = async (make: (id: string) => ClientMessage): Promise<Done> => {
  if (!host.available) return { ok: false, error: 'Not in the desktop app' }
  const { type: _type, id: _id, ...answer } = await request(make, 'fs.done')
  return answer
}

export const writeFile = (
  path: string,
  text: string,
  mtime: number | undefined,
  encoding: FileView['encoding'],
  root: string,
) =>
  done((id) => ({
    type: 'fs.write',
    id,
    path,
    root,
    text,
    ...(mtime === undefined ? {} : { mtime }),
    ...(encoding ? { encoding } : {}),
  }))

export const createEntry = (path: string, dir: boolean, root: string) =>
  done((id) => ({ type: 'fs.create', id, path, root, dir }))

export const renameEntry = (from: string, to: string, root: string) =>
  done((id) => ({ type: 'fs.rename', id, from, to, root }))

export const copyEntry = (from: string, to: string, root: string) =>
  done((id) => ({ type: 'fs.copy', id, from, to, root }))

export const trashEntry = async (path: string) => (await window.yolren?.trash(path)) ?? false

export const revealEntry = (path: string) => window.yolren?.reveal(path)

export type Changes = {
  repo: boolean
  root: string
  branch: string | null
  files: Change[]
  /** git couldn't be found to ask, or gave no answer: `repo` and `files` say nothing then. */
  git?: 'missing' | 'failed'
  /** What git said about why it failed, when it said anything. */
  error?: string
}

export async function readChanges(path: string): Promise<Changes> {
  if (!host.available) return { repo: false, root: path, branch: null, files: [] }
  const { repo, root, branch, files, git, error } = await request(
    (id) => ({ type: 'git.status', id, path }),
    'git.changes',
  )
  return { repo, root, branch, files, ...(git ? { git } : {}), ...(error ? { error } : {}) }
}

/** Starts a repository (branch main) in a folder that is in none. */
export const startRepository = (path: string) => done((id) => ({ type: 'git.init', id, path }))

/** A file's diff: null for a binary one; empty with `nothing` when there are no lines to show,
    and empty without it when it isn't read. */
export type Patch = { patch: string | null; truncated?: boolean } & PatchExtras

export async function readPatch(root: string, change: Change): Promise<Patch> {
  if (!host.available) return { patch: '' }
  const { patch, truncated, nothing } = await request(
    (id) => ({ type: 'git.diff', id, root, change }),
    'git.patch',
  )
  return { patch, ...(truncated ? { truncated } : {}), ...(nothing ? { nothing } : {}) }
}

export async function listPorts(): Promise<{ port: number; command: string }[]> {
  if (!host.available) return []
  return (await request((id) => ({ type: 'ports.list', id }), 'ports.info')).ports
}

export type Simulators = {
  available: boolean
  devices: SimDevice[]
  addable: { id: string; name: string }[]
  xcode?: string | undefined
}

export async function listSimulators(): Promise<Simulators> {
  if (!host.available) return { available: false, devices: [], addable: [] }
  const { available, devices, addable, xcode } = await request(
    (id) => ({ type: 'sim.list', id }),
    'sim.devices',
  )
  return { available, devices, addable: addable ?? [], xcode }
}

export async function createSimulator(deviceType: string, name: string) {
  const { ok, error, udid } = await request(
    (id) => ({ type: 'sim.create', id, deviceType, name }),
    'sim.done',
  )
  return { ok, error, udid }
}

export async function powerSimulator(udid: string, on: boolean) {
  const { ok, error } = await request((id) => ({ type: 'sim.power', id, udid, on }), 'sim.done')
  return { ok, error }
}

export async function simulatorDo(udid: string, name: string, action: SimAction) {
  const { ok, error, path, data } = await request(
    (id) => ({ type: 'sim.do', id, udid, name, action }),
    'sim.done',
  )
  return { ok, error, path, data }
}

export async function simulatorSettings(udid: string): Promise<SimSettings | null> {
  if (!host.available) return null
  const {
    type: _type,
    id: _id,
    ...state
  } = await request((id) => ({ type: 'sim.settings', id, udid }), 'sim.state')
  return state
}

export const openSimulator = (udid: string) => host.send({ type: 'sim.open', udid })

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

export const simulatorInput = (udid: string, input: SimInput) =>
  host.send({ type: 'sim.input', udid, input })

export function onSimulatorInputs(udid: string, listener: (ok: boolean, error?: string) => void) {
  return host.on((message) => {
    if (message.type === 'sim.inputs' && message.udid === udid) listener(message.ok, message.error)
  })
}
