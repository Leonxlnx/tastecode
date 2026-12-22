/** Run the core server, Vite, and Electron together. */
import { execFile, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import path from 'node:path'
import net from 'node:net'
import { once } from 'node:events'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import {
  descendantProcesses,
  devStopTargets,
  netstatListeners,
  sameProcess,
  verifiedRemainingPids,
} from './dev-process-ownership.js'
import { devStack, startDevStack } from './dev-stack.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const stack = await devStack({
  isolated: process.argv.includes('--isolated'),
  env: process.env,
  root,
})
const DEV_PORTS = new Set([stack.serverPort, stack.uiPort])
const isWin = process.platform === 'win32'
const children = []
const execFileAsync = promisify(execFile)
const ownerFile = path.join(root, 'node_modules', '.cache', 'tastecode', 'dev-owner.json')
let shuttingDown = false
let ownRecord

function run(name, packageDir, args, env = {}) {
  if (shuttingDown) return
  // npm/pnpm shims are .cmd files on Windows, which must go through cmd.exe.
  const child = isWin
    ? spawn('cmd.exe', ['/d', '/s', '/c', 'pnpm', ...args], {
        cwd: path.join(root, packageDir),
        env: { ...process.env, ...env },
        stdio: 'inherit',
      })
    : spawn('pnpm', args, {
        cwd: path.join(root, packageDir),
        env: { ...process.env, ...env },
        stdio: 'inherit',
        detached: true,
      })

  child.once('error', (error) => {
    if (shuttingDown) return
    console.error(`[${name}] ${error.message}`)
    void shutdown(1)
  })
  child.once('exit', (code, signal) => {
    if (shuttingDown) return
    const reason = code === null ? `signal ${signal ?? 'unknown'}` : `code ${code}`
    console.error(`[${name}] exited with ${reason}`)
    void shutdown(code ?? 1)
  })
  children.push(child)
}

function waitForPort(port, host = '127.0.0.1', timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, host)
      socket.once('connect', () => {
        socket.destroy()
        resolve()
      })
      socket.once('error', () => {
        socket.destroy()
        if (Date.now() > deadline) reject(new Error(`port ${port} never opened`))
        else setTimeout(attempt, 200)
      })
    }
    attempt()
  })
}

async function devPortListeners() {
  const listeners = new Map()
  const add = (port, pid) => {
    if (!DEV_PORTS.has(port) || !Number.isInteger(pid) || pid <= 0) return
    const pids = listeners.get(port) ?? new Set()
    pids.add(pid)
    listeners.set(port, pids)
  }

  if (isWin) {
    const { stdout } = await execFileAsync('netstat.exe', ['-ano', '-p', 'tcp'])
    for (const [port, pids] of netstatListeners(stdout)) {
      for (const pid of pids) add(port, pid)
    }
    return listeners
  }

  if (process.platform === 'linux') {
    try {
      const { stdout } = await execFileAsync('ss', ['-H', '-ltnp'])
      for (const line of stdout.split(/\r?\n/)) {
        const fields = line.trim().split(/\s+/)
        if (fields.length < 5 || fields[0].toUpperCase() !== 'LISTEN') continue
        const port = Number.parseInt(fields[3].match(/:(\d+)$/)?.[1] ?? '', 10)
        for (const match of line.matchAll(/pid=(\d+)/g)) {
          add(port, Number.parseInt(match[1], 10))
        }
      }
      return listeners
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }

  let stdout
  try {
    ;({ stdout } = await execFileAsync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']))
  } catch (error) {
    if (error?.code === 1) return listeners
    throw error
  }
  let pid
  for (const field of stdout.split(/\r?\n/)) {
    if (field.startsWith('p')) pid = Number.parseInt(field.slice(1), 10)
    if (!field.startsWith('n')) continue
    const port = Number.parseInt(field.match(/:(\d+)$/)?.[1] ?? '', 10)
    add(port, pid)
  }
  return listeners
}

async function processSnapshot() {
  if (isWin) {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | ' +
            'Select-Object ProcessId, ParentProcessId, CommandLine, ' +
            '@{Name="Started";Expression={$_.CreationDate.ToUniversalTime().ToString("o")}} | ' +
            'ConvertTo-Json -Compress',
        ],
        { windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      )
      return [JSON.parse(stdout)].flat().map((process) => ({
        pid: Number(process.ProcessId),
        ppid: Number(process.ParentProcessId),
        command: process.CommandLine ?? '',
        started: process.Started ?? '',
      }))
    } catch {
      return []
    }
  }

  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,lstart=,command='], {
    env: { ...process.env, LC_ALL: 'C' },
  })
  return stdout
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/))
    .filter((match) => match !== null)
    .map((match) => ({
      pid: Number.parseInt(match[1], 10),
      ppid: Number.parseInt(match[2], 10),
      started: match[3],
      command: match[4],
    }))
}

async function readOwner() {
  try {
    return JSON.parse(await readFile(ownerFile, 'utf8'))
  } catch {
    return undefined
  }
}

async function stopProcessTree(pid, signal = 'SIGTERM') {
  if (isWin) {
    await execFileAsync('taskkill.exe', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
    }).catch(() => undefined)
    return
  }
  try {
    process.kill(pid, signal)
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error
  }
}

function processExists(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    if (error?.code === 'EPERM') return true
    throw error
  }
}

/** Waits until the ports are closed and the launchers are gone; resolves to what is left. */
async function waitForPreviousRun(launchers, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const listeners = await devPortListeners()
    const running = [...launchers].filter(processExists)
    if ((listeners.size === 0 && running.length === 0) || Date.now() >= deadline)
      return { listeners, running }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

async function stopPreviousRun() {
  const listeners = await devPortListeners()
  const owner = await readOwner()
  if (listeners.size === 0 && !owner) return

  const byPid = new Map((await processSnapshot()).map((process) => [process.pid, process]))
  const targets = devStopTargets(listeners, byPid, root, owner)
  if (targets.size === 0) return
  const owned = descendantProcesses(targets, byPid)
  console.log('[dev] stopping the previous run')
  await Promise.all([...targets].map((pid) => stopProcessTree(pid)))

  // Not only its ports: a launcher that stops removes its record, which must not become ours.
  let remaining = await waitForPreviousRun(targets, 6_000)
  if (remaining.listeners.size > 0 || remaining.running.length > 0) {
    const current = new Map((await processSnapshot()).map((process) => [process.pid, process]))
    const pids = verifiedRemainingPids(remaining.listeners, current, owned)
    for (const pid of remaining.running)
      if (sameProcess(owned.get(pid), current.get(pid))) pids.add(pid)
    // A listener may share a process group with unrelated terminal jobs.
    await Promise.all([...pids].map((pid) => stopProcessTree(pid, 'SIGKILL')))
    remaining = await waitForPreviousRun(targets, 2_000)
  }
  if (remaining.listeners.size > 0) {
    throw new Error(`dev ports did not close: ${[...remaining.listeners.keys()].join(', ')}`)
  }
}

function processGroupExists(groupId) {
  try {
    process.kill(-groupId, 0)
    return true
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    if (error?.code === 'EPERM') return true
    throw error
  }
}

async function stopProcessGroup(pid, signal) {
  if (isWin) {
    await stopProcessTree(pid)
    return
  }
  try {
    // Each child is spawned detached, so its pid stays its group id even after it exits.
    process.kill(-pid, signal)
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error
  }
}

async function waitForProcessGroupToExit(groupId, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (processGroupExists(groupId) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return !processGroupExists(groupId)
}

async function stopChild(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (isWin) {
    await stopProcessTree(child.pid)
    return
  }
  await stopProcessGroup(child.pid, 'SIGTERM')
  if (await waitForProcessGroupToExit(child.pid, 3_000)) return
  await stopProcessGroup(child.pid, 'SIGKILL')
  await waitForProcessGroupToExit(child.pid, 2_000)
}

async function shutdown(exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true
  await Promise.all(children.map(stopChild))
  if (sameProcess(ownRecord, await readOwner())) await rm(ownerFile, { force: true })
  process.exit(exitCode)
}

process.on('SIGINT', () => void shutdown(0))
process.on('SIGTERM', () => void shutdown(0))
// Children lead their own process groups, so a closed terminal's hangup reaches only this launcher.
process.on('SIGHUP', () => void shutdown(0))

/** Compiles what the desktop shell loads as built files. */
async function build() {
  console.log('[dev] building')
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  const child = spawn(process.execPath, [tsc, '-b', 'apps/server', 'apps/desktop'], {
    cwd: root,
    stdio: 'inherit',
    detached: !isWin,
  })
  // A start that replaces this one stops the compiler too: both would write the same files.
  children.push(child)
  const [code] = await once(child, 'exit')
  if (code !== 0) throw new Error('The build failed; nothing was started.')
}

/** Fixed ports mean one stack per checkout: the record tells the next start which one to replace. */
async function claimPorts() {
  await stopPreviousRun()
  const self = (await processSnapshot()).find((candidate) => candidate.pid === process.pid)
  if (!self?.started)
    throw new Error('Cannot verify ownership of this dev launcher; no servers started.')
  ownRecord = { ...self, root }
  await mkdir(path.dirname(ownerFile), { recursive: true })
  await writeFile(ownerFile, JSON.stringify(ownRecord), { mode: 0o600 })
}

if (stack.isolated) {
  console.log(`[dev] isolated: server on port ${stack.serverPort}, interface at ${stack.uiUrl}`)
} else {
  await claimPorts()
}
try {
  await startDevStack(stack, { build, run, waitForPort })
} catch (error) {
  if (!shuttingDown) console.error(`[dev] ${error.message}`)
  await shutdown(1)
}
