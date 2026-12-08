/**
 * The host process: owns terminals and the agents' accounts (agents/) now, and agent
 * sessions later. Runs as an Electron utility process and talks to each window over its
 * own MessagePort.
 */
import type { MessagePortMain } from 'electron'
import { spawn, type IPty } from 'node-pty'
import { execFile } from 'node:child_process'
import { lstatSync, statSync } from 'node:fs'
import { enableCompileCache } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, join, sep } from 'node:path'
import { promisify } from 'node:util'
import type { ClientMessage, HostMessage } from '@yolren/contracts'
import { agentsService } from './agents'
import { chatService } from './chat'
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
  readChanges,
  readForView,
  readPatch,
  renameEntry,
  simulatorDo,
  simulatorSettings,
  simulatorTouched,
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
import { cloneProject, createProject, projectsHome } from './projects'

enableCompileCache()

const isWindows = process.platform === 'win32'

/**
 * The terminal's shell. macOS and Linux: yours ($SHELL). Windows has no such setting: it's
 * PowerShell 7 (pwsh) where that's installed, as Windows Terminal picks, else the Windows
 * PowerShell every Windows has. pwsh from the Store is an alias that only `lstat` sees.
 */
function terminalShell(): string {
  if (!isWindows) return process.env['SHELL'] ?? '/bin/bash'
  const has = (dir: string) => {
    try {
      lstatSync(join(dir, 'pwsh.exe'))
      return true
    } catch {
      return false
    }
  }
  return (process.env['PATH'] ?? '').split(delimiter).filter(Boolean).some(has)
    ? 'pwsh.exe'
    : 'powershell.exe'
}

const shell = terminalShell()
// A login shell loads the user's PATH even when the app was opened from Finder or a launcher.
// PowerShell's banner goes, so a new terminal opens on its prompt alone, as zsh's does.
const shellArgs = isWindows ? ['-NoLogo'] : ['-l']

/** Terminal output collects this long, then crosses to the window as one message, not hundreds. */
const FLUSH_MS = 4

const run = promisify(execFile)
/** How long a git command may take before it counts as no answer. */
const GIT_TIMEOUT_MS = 4000

/** A path for people: the home folder as ~. */
function display(path: string) {
  const home = homedir()
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
}

/**
 * A folder's git state: its current branch (null when detached, not a repository, or
 * without git) and its local branches, the current one among them.
 */
async function readGit(path: string) {
  const git = async (...args: string[]) =>
    (
      await run('git', args, { cwd: path, timeout: GIT_TIMEOUT_MS, windowsHide: true })
    ).stdout.trim()
  try {
    const listed = await git('branch', '--format=%(refname:short)')
    const branches = listed ? listed.split('\n').filter(Boolean) : []
    // symbolic-ref also names a branch with no commits yet (a fresh repo), and fails on a
    // detached HEAD, which has no branch.
    const branch = await git('symbolic-ref', '--short', '-q', 'HEAD').catch(() => '')
    if (branch && !branches.includes(branch)) branches.unshift(branch)
    return { branch: branch || null, branches }
  } catch {
    return { branch: null, branches: [] }
  }
}

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The agents' accounts and limits: one for the whole host, watched by every window. */
const agents = agentsService()
/** The chats, and the agents that run them: one for the whole host, so a chat goes on
    while its window reloads, and every window sees the same chats. */
const chats = chatService(agents)
// Going (the app quitting): what's waiting to be written is written first.
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    chats.save()
    process.exit(0)
  })
process.once('exit', () => chats.save())

function serve(port: MessagePortMain): void {
  const terminals = new Map<string, IPty>()
  // Stops this window hearing about the agents, once it has asked to.
  let unwatchAgents: (() => void) | null = null
  // And about the chats.
  let unwatchChats: (() => void) | null = null
  const pending = new Map<string, string>()
  let timer: NodeJS.Timeout | null = null
  // The simulator whose screen is being streamed to this window, if any.
  let unwatch: (() => void) | null = null
  // Screen recordings this window started: stopped (and their files finished) if it goes.
  const recording = new Set<string>()
  // A GitHub sign-in this window started: stopped if it goes.
  let stopSignIn: (() => void) | null = null

  const send = (message: HostMessage) => port.postMessage(message)
  // Touches and keys for simulators, each through a helper that goes with the window.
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
    const message = data as ClientMessage
    switch (message.type) {
      case 'pty.open': {
        const { id } = message
        const term = spawn(shell, shellArgs, {
          name: 'xterm-256color',
          cols: message.cols,
          rows: message.rows,
          cwd: message.cwd ?? homedir(),
          env: { ...process.env, TERM_PROGRAM: 'Yolren' },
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
      case 'pty.close':
        terminals.get(message.id)?.kill()
        break
      case 'git.read': {
        const { id, path } = message
        void readGit(path).then((git) =>
          send({ type: 'git.info', id, path, display: display(path), ...git }),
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
        openSimulator(message.udid)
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
        simulatorTouched(message.udid)
        inputs.send(message.udid, message.input)
        break
      case 'agents.watch':
        unwatchAgents ??= agents.watch(send)
        break
      case 'agents.refresh':
      case 'agents.add':
      case 'agents.remove':
      case 'agents.use':
      case 'agents.signIn':
      case 'agents.cancelSignIn':
      case 'agents.signOut':
        agents.handle(message)
        break
      case 'chat.watch':
        unwatchChats ??= chats.watch(send)
        break
      case 'chat.open':
      case 'chat.send':
      case 'chat.fork':
      case 'chat.commands':
      case 'chat.search':
      case 'chat.stop':
      case 'chat.answer':
      case 'chat.setup':
      case 'chat.dismiss':
      case 'chat.rename':
      case 'chat.read':
      case 'chat.delete':
      case 'link.open':
        chats.handle(message, send)
        break
      case 'mcp.list': {
        const { cwd } = message
        if (typeof cwd !== 'string' || (cwd && !isFolder(cwd))) break
        void agents.seat('claude').then(async (seat) => {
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
        void agents.seat('claude').then(async (seat) => {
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
        void agents.seat('claude').then(async (seat) => {
          const skills = await listSkills('problem' in seat ? null : seat, cwd)
          send({ type: 'skills.list', cwd, skills })
        })
        break
      }
      case 'skills.create': {
        const { id, cwd, where, name, description } = message
        if (typeof cwd !== 'string' || (cwd && !isFolder(cwd))) break
        void agents.seat('claude').then(async (seat) => {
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
        void createProject(String(parent), String(name), git === true).then((made) =>
          send({ type: 'project.made', id, ...made }),
        )
        break
      }
      case 'project.clone': {
        const { id, parent, url, name } = message
        void cloneProject(
          String(parent),
          String(url),
          typeof name === 'string' ? name : undefined,
        ).then((made) => send({ type: 'project.made', id, ...made }))
        break
      }
      case 'sim.watch': {
        unwatch?.()
        unwatch = null
        const { udid } = message
        if (udid) {
          unwatch = watchSimulator(udid, (data) =>
            send({ type: 'sim.frame', udid, data, mime: 'image/jpeg' }),
          )
        }
        break
      }
    }
  })

  // The window closed or reloaded: its terminals go with it.
  port.on('close', () => {
    if (timer) clearTimeout(timer)
    unwatch?.()
    unwatchAgents?.()
    unwatchChats?.()
    inputs.close()
    for (const udid of recording) stopRecording(udid)
    stopSignIn?.()
    for (const term of terminals.values()) term.kill()
    terminals.clear()
    pending.clear()
  })

  port.start()
  send({ type: 'ready', platform: process.platform, shell })
}

process.parentPort.on('message', ({ ports }) => {
  const [port] = ports
  if (port) serve(port)
})
