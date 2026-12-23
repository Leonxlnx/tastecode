/**
 * The host process: owns terminals, files, git, GitHub, MCP servers, skills and the iOS
 * simulator for the interface. Runs as an Electron utility process and talks to each window
 * over its own MessagePort. In TasteCode chats and agent accounts belong to the server, so
 * the designer's chat and agents services are not part of this host.
 */
import type { MessagePortMain } from 'electron'
import { spawn, type IPty } from 'node-pty'
import { lstatSync, statSync } from 'node:fs'
import { enableCompileCache } from 'node:module'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { PRODUCT_NAME } from '@harness/contracts/product'
import type { ClientMessage, HostMessage } from '@yolren/contracts'
import {
  copyEntry,
  createEntry,
  createSimulator,
  listAllFiles,
  listFolder,
  listPorts,
  listSimulators,
  openSimulator,
  powerSimulator,
  readBranches,
  readChanges,
  readForView,
  readPatch,
  renameEntry,
  simulatorDo,
  simulatorSettings,
  simulatorTouched,
  startRepository,
  stopRecording,
  watchSimulator,
  writeText,
} from './panel'
import { simulatorInputs } from './sim-input'
import { addServer, createSkill, listServers, listSkills, removeServer } from './connect'
import {
  checkoutPullRequest,
  githubStatus,
  listPullRequests,
  pullRequestDetail,
  signInGitHub,
  switchGitHub,
} from './github'
import { programFolders, systemProgram } from '@harness/proc/locate'
import { projectScripts, terminalCommand } from './scripts'
import { checkLog } from './checks'
import { cloneProject, createProject, projectsHome } from './projects'
import { hostProfile } from './profile'
import { hostBackground } from './background'
import { claudeSeat } from './seat'
import { openInBrowser } from './tools'
import { killTree } from '@harness/proc/kill'
import { surviveClosedOutput } from '@harness/proc/output'

enableCompileCache()
// Its handler for uncaught errors logs them: a closed output would be one more each time.
surviveClosedOutput()

const isWindows = process.platform === 'win32'
const isMac = process.platform === 'darwin'

function terminalShell(): string {
  if (!isWindows) return process.env['SHELL'] ?? '/bin/bash'
  // By its full path: the terminal opens in a project, where a name could be a file of it.
  const newest = programFolders(process.env['PATH'] ?? '')
    .map((dir) => join(dir, 'pwsh.exe'))
    .find((file) => {
      try {
        lstatSync(file)
        return true
      } catch {
        return false
      }
    })
  return newest ?? systemProgram('WindowsPowerShell\\v1.0\\powershell')
}

const shell = terminalShell()
const shellArgs = isWindows ? ['-NoLogo'] : ['-l']

const FLUSH_MS = 4

function display(path: string) {
  const home = homedir()
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
}

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Ends a terminal. On Windows with its whole process tree: ConPTY ends the processes on its
 * console, but not what they started detached (a dev server, a browser).
 */
function endTerminal(term: IPty): Promise<void> {
  const kill = () => {
    try {
      term.kill()
    } catch {
      // Already gone.
    }
    return true
  }
  if (!isWindows) {
    kill()
    return Promise.resolve()
  }
  // taskkill walks the tree from the shell, so the shell stays until it has; the pty is
  // closed only if that fails.
  const target = { pid: term.pid, exitCode: null as number | null, signalCode: null, kill }
  term.onExit(({ exitCode }) => {
    target.exitCode = exitCode
  })
  return killTree(target).catch(() => {
    kill()
  })
}

/** Each window's clean-up, run when its port closes or the app quits. */
const sessions = new Set<() => Promise<unknown>>()
/** How long quitting waits for terminal trees to end (main gives the host 2 s). */
const SHUTDOWN_MS = 1_500

/** The app is quitting: every window's terminals and helpers end, then the host. */
function shutdown(): void {
  const ended = Promise.all([...sessions].map((close) => close()))
  const late = new Promise((done) => setTimeout(done, SHUTDOWN_MS))
  void Promise.race([ended, late]).finally(() => process.exit(0))
}

// One bad message must not take every terminal down: log it and keep serving.
process.on('uncaughtException', (error) => {
  console.error('[host] uncaught', error)
})
process.on('unhandledRejection', (error) => {
  console.error('[host] unhandled rejection', error)
})

function serve(port: MessagePortMain): void {
  const terminals = new Map<string, IPty>()
  const pending = new Map<string, string>()
  let timer: NodeJS.Timeout | null = null
  let unwatch: (() => void) | null = null
  const recording = new Set<string>()
  let stopSignIn: (() => void) | null = null
  /** The projects being made or cloned, by the id each was asked for with. */
  const making = new Map<string, { stop: AbortController; made: Promise<void> }>()
  let unwatchProfile: (() => void) | null = null
  let unwatchBackground: (() => void) | null = null

  const send = (message: HostMessage) => port.postMessage(message)
  const inputs = simulatorInputs((udid, ok, error) =>
    send({ type: 'sim.inputs', udid, ok, ...(error ? { error } : {}) }),
  )

  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = null
    for (const [id, data] of pending) send({ type: 'pty.data', id, data })
    pending.clear()
  }

  port.on('message', ({ data }) => {
    try {
      handle(data as ClientMessage)
    } catch (error) {
      console.error('[host] message failed', error)
    }
  })

  const handle = (message: ClientMessage) => {
    switch (message.type) {
      case 'pty.open': {
        const { id, run } = message
        const [file, args] = run ? terminalCommand(run, shell) : [shell, shellArgs]
        const term = spawn(file, args, {
          name: 'xterm-256color',
          cols: message.cols,
          rows: message.rows,
          // A folder that was moved or deleted: the terminal opens at home instead.
          cwd: message.cwd && isFolder(message.cwd) ? message.cwd : homedir(),
          env: { ...process.env, TERM_PROGRAM: PRODUCT_NAME },
        })
        terminals.set(id, term)
        term.onData((chunk) => {
          pending.set(id, (pending.get(id) ?? '') + chunk)
          timer ??= setTimeout(flush, FLUSH_MS)
        })
        term.onExit(({ exitCode }) => {
          flush()
          terminals.delete(id)
          send({ type: 'pty.exit', id, code: exitCode })
        })
        break
      }
      case 'pty.input':
        terminals.get(message.id)?.write(message.data)
        break
      case 'pty.resize':
        terminals.get(message.id)?.resize(message.cols, message.rows)
        break
      case 'pty.close': {
        const term = terminals.get(message.id)
        if (term) void endTerminal(term)
        break
      }
      case 'git.read': {
        const { id, path } = message
        void readBranches(path).then((git) =>
          send({ type: 'git.info', id, path, display: display(path), ...git }),
        )
        break
      }
      case 'scripts.list': {
        const { id, path } = message
        void projectScripts(path).then((scripts) =>
          send({ type: 'scripts.listed', id, path, scripts }),
        )
        break
      }
      case 'fs.list': {
        const { id, path } = message
        void listFolder(path).then((list) => send({ type: 'fs.entries', id, path, ...list }))
        break
      }
      case 'fs.files': {
        const { id, path } = message
        void listAllFiles(path).then((all) => send({ type: 'fs.all', id, path, ...all }))
        break
      }
      case 'fs.read': {
        const { id, path } = message
        void readForView(path)
          .catch(() => ({ kind: 'missing' as const, size: 0 }))
          .then((file) => send({ type: 'fs.file', id, path, ...file }))
        break
      }
      case 'fs.write': {
        const { id, path, text, mtime } = message
        void writeText(path, text, mtime).then((done) => send({ type: 'fs.done', id, ...done }))
        break
      }
      case 'fs.create': {
        const { id, path, dir } = message
        void createEntry(path, dir).then((done) => send({ type: 'fs.done', id, ...done }))
        break
      }
      case 'fs.rename': {
        const { id, from, to } = message
        void renameEntry(from, to).then((done) => send({ type: 'fs.done', id, ...done }))
        break
      }
      case 'fs.copy': {
        const { id, from, to } = message
        void copyEntry(from, to).then((done) => send({ type: 'fs.done', id, ...done }))
        break
      }
      case 'git.status': {
        const { id, path } = message
        void readChanges(path).then((changes) => send({ type: 'git.changes', id, ...changes }))
        break
      }
      case 'git.init': {
        const { id, path } = message
        void startRepository(path).then((done) => send({ type: 'fs.done', id, ...done }))
        break
      }
      case 'git.diff': {
        const { id, root, change } = message
        void readPatch(root, change).then((patch) => send({ type: 'git.patch', id, ...patch }))
        break
      }
      case 'ports.list': {
        const { id } = message
        void listPorts().then((ports) => send({ type: 'ports.info', id, ports }))
        break
      }
      case 'sim.list': {
        const { id } = message
        void listSimulators().then((list) => send({ type: 'sim.devices', id, ...list }))
        break
      }
      case 'sim.power': {
        const { id, udid, on } = message
        void powerSimulator(udid, on).then((done) => send({ type: 'sim.done', id, ...done }))
        break
      }
      case 'sim.create': {
        const { id, deviceType, name } = message
        void createSimulator(deviceType, name).then((done) =>
          send({ type: 'sim.done', id, ...done }),
        )
        break
      }
      case 'sim.open':
        if (isMac) openSimulator(message.udid)
        break
      case 'sim.do': {
        const { id, udid, name, action } = message
        if (action.kind === 'record') {
          if (action.on) recording.add(udid)
          else recording.delete(udid)
        }
        void simulatorDo(udid, name, action).then((done) => send({ type: 'sim.done', id, ...done }))
        break
      }
      case 'sim.settings': {
        const { id, udid } = message
        void simulatorSettings(udid).then((state) => send({ type: 'sim.state', id, ...state }))
        break
      }
      case 'sim.input':
        if (!isMac) break
        simulatorTouched(message.udid)
        inputs.send(message.udid, message.input)
        break
      // Chats and agent accounts are the TasteCode server's; the interface reaches them
      // through its engine, never through this host.
      case 'link.open':
        openInBrowser(message.url)
        break
      case 'mcp.list': {
        const { cwd } = message
        if (typeof cwd !== 'string' || (cwd && !isFolder(cwd))) break
        void claudeSeat().then(async (seat) => {
          if ('problem' in seat)
            return send({ type: 'mcp.list', cwd, servers: [], error: seat.problem })
          try {
            send({ type: 'mcp.list', cwd, servers: await listServers(seat, cwd) })
          } catch (error) {
            send({
              type: 'mcp.list',
              cwd,
              servers: [],
              error: (error as Error).message.slice(0, 200),
            })
          }
        })
        break
      }
      case 'mcp.add':
      case 'mcp.remove': {
        const { id, cwd, name, scope } = message
        if (typeof cwd !== 'string' || (cwd && !isFolder(cwd))) break
        if (scope !== 'user' && scope !== 'project' && scope !== 'local') break
        void claudeSeat().then(async (seat) => {
          if ('problem' in seat)
            return send({ type: 'mcp.done', id, ok: false, error: seat.problem })
          const error =
            message.type === 'mcp.add'
              ? await addServer(
                  seat,
                  cwd,
                  String(name),
                  scope,
                  message.transport === 'http' ? 'http' : 'stdio',
                  String(message.target),
                )
              : await removeServer(seat, cwd, String(name), scope)
          send({ type: 'mcp.done', id, ok: !error, ...(error ? { error } : {}) })
        })
        break
      }
      case 'skills.list': {
        const { cwd } = message
        if (typeof cwd !== 'string' || (cwd && !isFolder(cwd))) break
        void claudeSeat().then(async (seat) => {
          const skills = await listSkills('problem' in seat ? null : seat, cwd)
          send({ type: 'skills.list', cwd, skills })
        })
        break
      }
      case 'skills.create': {
        const { id, cwd, where, name, description } = message
        if (typeof cwd !== 'string' || (cwd && !isFolder(cwd))) break
        void claudeSeat().then(async (seat) => {
          const made = await createSkill(
            'problem' in seat ? null : seat,
            cwd,
            where === 'project' ? 'project' : 'user',
            String(name),
            String(description),
          )
          send({ type: 'skills.created', id, ...made })
        })
        break
      }
      case 'prs.list': {
        const folders = Array.isArray(message.folders)
          ? message.folders.filter((one): one is string => typeof one === 'string' && isFolder(one))
          : []
        void listPullRequests(folders).then((list) => send({ type: 'prs.list', ...list }))
        break
      }
      case 'prs.checkout': {
        const { id, cwd, repo, number } = message
        if (typeof cwd !== 'string' || !isFolder(cwd)) break
        void checkoutPullRequest(cwd, String(repo), Number(number)).then((error) =>
          send({ type: 'prs.done', id, ok: !error, ...(error ? { error } : {}) }),
        )
        break
      }
      case 'prs.detail': {
        const { id, repo, number } = message
        void pullRequestDetail(String(repo), Number(number)).then((answer) =>
          send({ type: 'prs.detail', id, ...answer }),
        )
        break
      }
      case 'prs.log': {
        const { id, url } = message
        void checkLog(String(url)).then((answer) => send({ type: 'prs.log', id, ...answer }))
        break
      }
      case 'github.status':
        void githubStatus().then((status) => send({ type: 'github.status', ...status }))
        break
      case 'github.signin':
        stopSignIn?.()
        stopSignIn = signInGitHub((step) => send({ type: 'github.signin', ...step }))
        break
      case 'github.cancel':
        stopSignIn?.()
        stopSignIn = null
        break
      case 'github.switch': {
        const { id, login } = message
        void switchGitHub(String(login)).then((error) =>
          send({ type: 'github.done', id, ok: !error, ...(error ? { error } : {}) }),
        )
        break
      }
      case 'project.where':
        send({ type: 'project.where', path: projectsHome() })
        break
      case 'project.create': {
        const { id, parent, name, git } = message
        const stop = new AbortController()
        const made = createProject(String(parent), String(name), git === true, stop.signal).then(
          (made) => {
            making.delete(id)
            send({ type: 'project.made', id, ...made })
          },
        )
        making.set(id, { stop, made })
        break
      }
      case 'project.clone': {
        const { id, parent, url, name } = message
        const stop = new AbortController()
        const made = cloneProject(
          String(parent),
          String(url),
          typeof name === 'string' ? name : undefined,
          stop.signal,
        ).then((made) => {
          making.delete(id)
          send({ type: 'project.made', id, ...made })
        })
        making.set(id, { stop, made })
        break
      }
      case 'project.cancel':
        making.get(message.id)?.stop.abort()
        break
      case 'profile.watch':
        unwatchProfile ??= hostProfile().watch((profile) =>
          send({ type: 'profile.state', profile }),
        )
        break
      case 'profile.save':
        hostProfile().save(message.profile)
        break
      case 'background.watch':
        unwatchBackground ??= hostBackground().watch((picture) =>
          send({ type: 'background.state', ...(picture ? { picture } : {}) }),
        )
        break
      case 'background.save':
        hostBackground().save(message.picture)
        break
      case 'sim.watch': {
        unwatch?.()
        unwatch = null
        const { udid } = message
        if (udid && isMac) {
          unwatch = watchSimulator(udid, (data) =>
            send({ type: 'sim.frame', udid, data, mime: 'image/jpeg' }),
          )
        }
        break
      }
    }
  }

  // The window closed or reloaded, or the app quits: its terminals go with it.
  const close = () => {
    sessions.delete(close)
    if (timer) clearTimeout(timer)
    unwatch?.()
    unwatchProfile?.()
    unwatchBackground?.()
    inputs.close()
    for (const udid of recording) stopRecording(udid)
    stopSignIn?.()
    // The sheet that waits for a project goes with the window, so nobody would get it.
    for (const { stop } of making.values()) stop.abort()
    const ending = [
      ...[...terminals.values()].map(endTerminal),
      ...[...making.values()].map(({ made }) => made),
    ]
    terminals.clear()
    pending.clear()
    return Promise.all(ending)
  }
  sessions.add(close)
  port.on('close', () => void close())

  port.start()
  send({ type: 'ready', platform: process.platform, shell })
}

process.parentPort.on('message', ({ data, ports }) => {
  if ((data as { type?: unknown } | null)?.type === 'shutdown') return shutdown()
  const [port] = ports
  if (port) serve(port)
})
