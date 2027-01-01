/** Run the core server, Vite, and Electron together. */
import { randomBytes } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import path from 'node:path'
import net from 'node:net'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import {
  descendantProcesses,
  devStopTargets,
  netstatListeners,
  sameProcess,
  verifiedRemainingPids,
} from './dev-process-ownership.js'

// The app and the server do the same (packages/proc/src/output.ts): this launcher goes on, and
// still stops what it started, when whoever read its output is gone.
for (const stream of [process.stdout, process.stderr])
  stream.on('error', (error) => {
    if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') throw error
  })

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
/** The interface the desktop opens: the designer's, served by Vite from apps/ui. */
const RENDERER = { dir: 'apps/ui', port: 5184 }
const VITE_URL = `http://127.0.0.1:${RENDERER.port}`
const DEV_PORTS = new Set([4311, 5184])
const isWin = process.platform === 'win32'
const children = []
const execFileAsync = promisify(execFile)
const ownerFile = path.join(root, 'node_modules', '.cache', 'tastecode', 'dev-owner.json')
let shuttingDown = false
let ownRecord

function run(name, packageDir, args, env = {}) {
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

async function waitForDevPortsToClose(timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let listeners = await devPortListeners()
  while (listeners.size > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    listeners = await devPortListeners()
  }
  return listeners
}

async function clearDevPorts() {
  const listeners = await devPortListeners()
  if (listeners.size === 0) return

  const byPid = new Map((await processSnapshot()).map((process) => [process.pid, process]))
  const targets = devStopTargets(listeners, byPid, root, await readOwner())
  const owned = descendantProcesses(targets, byPid)
  console.log(`[dev] stopping previous run on ports ${[...listeners.keys()].join(', ')}`)
  await Promise.all([...targets].map((pid) => stopProcessTree(pid)))

  let remaining = await waitForDevPortsToClose(6_000)
  if (remaining.size > 0) {
    const current = new Map((await processSnapshot()).map((process) => [process.pid, process]))
    const pids = verifiedRemainingPids(remaining, current, owned)
    // A listener may share a process group with unrelated terminal jobs.
    await Promise.all([...pids].map((pid) => stopProcessTree(pid, 'SIGKILL')))
    remaining = await waitForDevPortsToClose(2_000)
  }
  if (remaining.size > 0) {
    throw new Error(`dev ports did not close: ${[...remaining.keys()].join(', ')}`)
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
  if (!child.pid) return
  if (isWin) {
    if (child.exitCode === null && child.signalCode === null) await stopProcessTree(child.pid)
    return
  }
  // Also when the child itself is gone: a killed pnpm leaves Electron running in its group.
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

await clearDevPorts()
const self = (await processSnapshot()).find((candidate) => candidate.pid === process.pid)
if (!self?.started)
  throw new Error('Cannot verify ownership of this dev launcher; no servers started.')
ownRecord = { ...self, root }
await mkdir(path.dirname(ownerFile), { recursive: true })
await writeFile(ownerFile, JSON.stringify(ownRecord), { mode: 0o600 })

// Bind peer administration to this launch's desktop without closing dev access for other tools.
const fleetWindowToken = randomBytes(24).toString('base64url')
run('server', 'apps/server', ['run', 'dev'], {
  HARNESS_FLEET_WINDOW_TOKEN: fleetWindowToken,
  HARNESS_RENDERER_ORIGIN: new URL(VITE_URL).origin,
  // Offered in every build now, off until turned on in Settings › Phone; '0' would remove it.
  HARNESS_PHONE_ACCESS: '1',
})
run('ui', RENDERER.dir, ['run', 'dev'])
await waitForPort(RENDERER.port)
run('desktop', 'apps/desktop', ['run', 'start'], {
  HARNESS_DEV_SERVER: VITE_URL,
  HARNESS_FLEET_WINDOW_TOKEN: fleetWindowToken,
})
