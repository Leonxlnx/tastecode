import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  disableOwnedProcessTracking,
  enableOwnedProcessTracking,
  killTree,
  ownedProcessesDirectory,
  parsePosixProcessSnapshot,
  parseWindowsProcessSnapshot,
  reapOrphanedProcesses,
  reapOrphanedProcessesSync,
  spawnOwned,
  type LiveProcessInfo,
  type OwnedProcessRecord,
} from './kill.js'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const cleanupDirs: string[] = []
const cleanupServers: ChildProcess[] = []

afterEach(() => {
  disableOwnedProcessTracking()
  for (const server of cleanupServers.splice(0)) {
    try {
      if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL')
    } catch {
      // Already gone.
    }
  }
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

/** Windows answers through PowerShell, which needs several seconds to start on a busy machine. */
const WAIT_MS = process.platform === 'win32' ? 40_000 : 8_000

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await sleep(25)
  }
}

function registryFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith('.json'))
}

function waitForStartTimes(dir: string, count = 1): Promise<void> {
  return waitFor(() => {
    if (!existsSync(dir)) return false
    const files = registryFiles(dir)
    if (files.length < count) return false
    return files.every((name) => {
      try {
        const record = JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as OwnedProcessRecord
        return Boolean(record.ownerStartedAt && record.entries[0]?.startedAt)
      } catch {
        return false
      }
    })
  }, 'persisted owner and child start times')
}

async function waitUntilStill(file: string): Promise<void> {
  const deadline = Date.now() + 8_000
  let last = readFileSync(file, 'utf8')
  while (Date.now() < deadline) {
    await sleep(200)
    const now = readFileSync(file, 'utf8')
    if (now === last) return
    last = now
  }
  throw new Error('process kept running')
}

/**
 * A disposable server-like child that enables owned-process tracking in `dataDir`
 * and spawns a detached agent via `spawnOwned` that ignores SIGTERM and writes a
 * heartbeat + delayed `lateFile`.
 */
function startFakeServer(root: string, name: string, lateFile?: string) {
  const dataDir = path.join(root, 'data')
  const beatFile = path.join(root, `${name}.txt`)
  const script = path.join(root, `fake-server-${name}.mjs`)
  const killUrl = pathToFileURL(path.join(import.meta.dirname, 'kill.ts')).href
  const agentCode = [
    `const fs = require('node:fs');`,
    `process.on('SIGTERM', () => {});`,
    `const beat = () => fs.writeFileSync(${JSON.stringify(beatFile)}, String(Date.now()));`,
    `beat();`,
    `setInterval(beat, 30);`,
    lateFile && `setTimeout(() => fs.writeFileSync(${JSON.stringify(lateFile)}, 'LATE'), 1800);`,
    `setTimeout(() => process.exit(0), 30_000);`,
  ].join(' ')

  writeFileSync(
    script,
    `import { registerHooks } from 'node:module'
registerHooks({ resolve: (name, context, next) => next(name.replace(/^(\\.\\/.*)\\.js$/, '$1.ts'), context) })
const { enableOwnedProcessTracking, spawnOwned } = await import(${JSON.stringify(killUrl)})
enableOwnedProcessTracking(${JSON.stringify(dataDir)})
spawnOwned(process.execPath, ['-e', ${JSON.stringify(agentCode)}], { stdio: 'pipe' })
setInterval(() => {}, 1_000)
`,
  )

  const server = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
    stdio: 'ignore',
    windowsHide: true,
  })
  if (server.pid) cleanupServers.push(server)

  async function crash() {
    // Simulate a hard crash (SIGKILL skips Node's exit handler).
    server.kill('SIGKILL')
    await once(server, 'exit')
  }
  return { dataDir, registryDir: ownedProcessesDirectory(dataDir), beatFile, crash }
}

describe.skipIf(process.platform === 'win32')(
  'S019 orphan process tracking and reaping (real processes)',
  { timeout: 25_000 },
  () => {
    it('reaps detached agent groups after a server SIGKILL before late work runs (async)', async () => {
      const root = tempDir('harness-s019-async-')
      const lateFile = path.join(root, 'late.txt')
      const { dataDir, registryDir, beatFile, crash } = startFakeServer(root, 'beat', lateFile)
      await waitFor(() => existsSync(beatFile), 'agent heartbeat')
      await waitForStartTimes(registryDir)
      await crash()

      // Confirm the detached agent survived the server's SIGKILL (the S019 failure mode).
      const afterKill = readFileSync(beatFile, 'utf8')
      await sleep(120)
      expect(readFileSync(beatFile, 'utf8')).not.toBe(afterKill)

      const result = await reapOrphanedProcesses(dataDir)
      expect(result.reaped).toHaveLength(1)
      expect(readdirSync(registryDir)).toEqual([])
      await waitUntilStill(beatFile)
      await sleep(300)
      expect(existsSync(lateFile)).toBe(false)
    })

    it('reaps orphaned groups synchronously on startup before recoverInterruptedThreads', async () => {
      const root = tempDir('harness-s019-sync-')
      const { dataDir, registryDir, beatFile, crash } = startFakeServer(root, 'beat')
      await waitFor(() => existsSync(beatFile), 'agent heartbeat')
      await waitFor(
        () => existsSync(registryDir) && registryFiles(registryDir).length > 0,
        'registry file',
      )
      await crash()

      const result = reapOrphanedProcessesSync(dataDir)
      expect(result.reaped).toHaveLength(1)
      expect(readdirSync(registryDir)).toEqual([])
      await waitUntilStill(beatFile)
    })

    it('leaves another live session untouched while reaping a dead server in the same folder', async () => {
      const root = tempDir('harness-s019-two-sessions-')
      const dead = startFakeServer(root, 'dead-beat')
      const live = startFakeServer(root, 'live-beat')
      await waitFor(() => existsSync(dead.beatFile) && existsSync(live.beatFile), 'both heartbeats')
      await waitForStartTimes(dead.registryDir, 2)

      try {
        await dead.crash()
        const result = await reapOrphanedProcesses(dead.dataDir)
        expect(result.reaped).toHaveLength(1)
        expect(result.skipped.some((item) => item.reason === 'owner-alive')).toBe(true)

        await waitUntilStill(dead.beatFile)
        // Live session's detached agent must still be actively running.
        const before = readFileSync(live.beatFile, 'utf8')
        await sleep(150)
        expect(readFileSync(live.beatFile, 'utf8')).not.toBe(before)
      } finally {
        await live.crash().catch(() => undefined)
        await reapOrphanedProcesses(live.dataDir)
      }
    })
  },
)

it('recognizes a live owner and clears its registry when the child exits', async () => {
  const dataDir = tempDir('harness-s019-clean-')
  enableOwnedProcessTracking(dataDir)
  const child = spawnOwned(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'pipe',
  })
  const registryDir = ownedProcessesDirectory(dataDir)
  try {
    expect(registryFiles(registryDir).length > 0).toBe(true)
    await waitForStartTimes(registryDir)
    // Look up this process as another instance would. Never signal a live process.
    const terminate = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      selfPid: 0x7fffffff,
      terminateGroup: terminate,
      terminatePid: terminate,
    })
    expect(terminate).not.toHaveBeenCalled()
    expect(result.skipped).toContainEqual(
      expect.objectContaining({ pid: child.pid, reason: 'owner-alive' }),
    )
    expect(registryFiles(registryDir)).toHaveLength(1)
  } finally {
    await killTree(child)
  }
  expect(registryFiles(registryDir)).toEqual([])
}, 60_000)

describe('S019 orphan reaping safety guards (PID reuse, live owners, reboot, Windows)', () => {
  const NOW = Date.parse('Thu Dec 24 13:00:00 2026')
  const BOOT = Date.parse('Thu Dec 24 08:00:00 2026')
  const OWNER_START = 'Thu Dec 24 12:00:00 2026'
  const CHILD_START = 'Thu Dec 24 12:50:00 2026'
  const CHILD_START_MS = Date.parse(CHILD_START)

  const agent = {
    pid: 5000,
    pgid: 5000,
    command: 'claude',
    spawnedAtMs: CHILD_START_MS,
    startedAt: CHILD_START,
  }

  function posixProcess(pid: number, comm: string, startedAt = CHILD_START): LiveProcessInfo {
    return {
      pid,
      pgid: pid,
      ppid: 1,
      stat: 'S',
      startedAt,
      startedAtMs: Date.parse(startedAt),
      comm,
    }
  }

  async function reapFixture({
    snapshot,
    record,
    platform = 'darwin',
    selfPgid = platform === 'win32' ? undefined : 9999,
  }: {
    snapshot: LiveProcessInfo[]
    record?: Partial<OwnedProcessRecord>
    platform?: NodeJS.Platform
    selfPgid?: number
  }) {
    const dataDir = tempDir('harness-s019-')
    const owner: OwnedProcessRecord = {
      version: 1,
      ownerPid: 4000,
      ownerStartedAt: OWNER_START,
      ownerRecordedAt: CHILD_START_MS,
      entries: [agent],
      ...record,
    }
    const dir = ownedProcessesDirectory(dataDir)
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `owner-${owner.ownerPid}-aabbccddeeff.json`)
    writeFileSync(file, JSON.stringify(owner), 'utf8')

    const terminateGroup = vi.fn()
    const terminatePid = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform,
      selfPid: 9999,
      selfPgid,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot,
      terminateGroup,
      terminatePid,
    })
    expect(platform === 'win32' ? terminateGroup : terminatePid).not.toHaveBeenCalled()
    return { file, result, terminateGroup, terminatePid }
  }

  it('never kills a reused PID whose OS start time differs from the recorded entry', async () => {
    const { file, result, terminateGroup } = await reapFixture({
      snapshot: [posixProcess(5000, 'other-app', 'Thu Dec 24 12:59:10 2026')],
    })
    expect(terminateGroup).not.toHaveBeenCalled()
    expect(result.reaped).toEqual([])
    expect(result.skipped).toEqual([{ pid: 5000, pgid: 5000, reason: 'pid-reused' }])
    expect(existsSync(file)).toBe(false)
  })

  it('skips entries from a still-running owner session and keeps its registry file', async () => {
    const { file, result, terminateGroup } = await reapFixture({
      snapshot: [
        posixProcess(4000, 'node', OWNER_START),
        { ...posixProcess(5000, 'claude'), ppid: 4000 },
      ],
    })
    expect(terminateGroup).not.toHaveBeenCalled()
    expect(result.skipped).toEqual([{ pid: 5000, pgid: 5000, reason: 'owner-alive' }])
    expect(existsSync(file)).toBe(true)
  })

  it('still reaps dead owner orphans when the dead owner PID itself was reused', async () => {
    const { result, terminateGroup } = await reapFixture({
      snapshot: [
        posixProcess(4000, 'unrelated-process', 'Thu Dec 24 12:59:55 2026'),
        posixProcess(5000, 'claude'),
      ],
    })
    expect(terminateGroup).toHaveBeenCalledTimes(1)
    expect(terminateGroup).toHaveBeenCalledWith(5000)
    expect(result.reaped).toEqual([{ pid: 5000, pgid: 5000, command: 'claude' }])
  })

  it('discards pre-boot stale records without signalling any process', async () => {
    const startedAt = 'Wed Dec 23 12:00:00 2026'
    const preBoot = Date.parse(startedAt)
    const { file, result, terminateGroup } = await reapFixture({
      record: {
        ownerStartedAt: startedAt,
        ownerRecordedAt: preBoot,
        entries: [{ ...agent, spawnedAtMs: preBoot, startedAt }],
      },
      snapshot: [posixProcess(5000, 'claude', startedAt)],
    })
    expect(terminateGroup).not.toHaveBeenCalled()
    expect(result.skipped).toEqual([{ pid: 5000, pgid: 5000, reason: 'pre-boot' }])
    expect(existsSync(file)).toBe(false)
  })

  it('ignores a damaged record pointing at a reserved or unrelated group', async () => {
    const groups = [1, 3333]
    const { result, terminateGroup } = await reapFixture({
      record: {
        ownerStartedAt: undefined,
        entries: groups.map((pgid) => ({
          pid: 5000,
          pgid,
          command: 'test',
          spawnedAtMs: CHILD_START_MS,
        })),
      },
      snapshot: groups.map((pgid) => ({
        pid: pgid,
        pgid,
        ppid: 1,
        startedAt: CHILD_START,
        startedAtMs: CHILD_START_MS,
        comm: 'test',
      })),
    })
    expect(result.reaped).toEqual([])
    expect(terminateGroup).not.toHaveBeenCalled()
  })

  it('never signals its own process or process group', async () => {
    const { result, terminateGroup } = await reapFixture({
      selfPgid: 9990,
      record: {
        entries: [
          { ...agent, pid: 9999, pgid: 9999, command: 'node' },
          { ...agent, pid: 8888, pgid: 9990, command: 'node' },
        ],
      },
      snapshot: [
        { ...posixProcess(9999, 'node'), pgid: 9990 },
        { ...posixProcess(8888, 'node'), pgid: 9990 },
      ],
    })
    expect(terminateGroup).not.toHaveBeenCalled()
    expect(result.skipped).toEqual([
      { pid: 9999, pgid: 9999, reason: 'self' },
      { pid: 8888, pgid: 9990, reason: 'self-group' },
    ])
  })

  it('reaps leaderless POSIX group descendants while refusing foreign-parent groups', async () => {
    const { result, terminateGroup } = await reapFixture({
      record: {
        entries: [5100, 5200].map((pid) => ({ ...agent, pid, pgid: pid })),
      },
      snapshot: [
        // Valid orphaned bash descendant whose leader (5100) exited.
        { ...posixProcess(5105, 'sleep', 'Thu Dec 24 12:50:10 2026'), pgid: 5100 },
        // Foreign group: parent 7777 started later outside group 5200.
        posixProcess(7777, 'other-daemon', 'Thu Dec 24 12:55:00 2026'),
        { ...posixProcess(5205, 'worker', 'Thu Dec 24 12:55:02 2026'), pgid: 5200, ppid: 7777 },
      ],
    })
    expect(terminateGroup).toHaveBeenCalledTimes(1)
    expect(terminateGroup).toHaveBeenCalledWith(5100)
    expect(result.reaped).toEqual([{ pid: 5100, pgid: 5100, command: 'claude' }])
    expect(result.skipped).toEqual([{ pid: 5200, pgid: 5200, reason: 'foreign-group' }])
  })

  it('handles Windows live match, PID reuse, and orphaned grandchild behind a dead cmd shim', async () => {
    const windowsAgent = {
      command: 'claude.exe',
      spawnedAtMs: CHILD_START_MS,
      startedAt: String(CHILD_START_MS),
    }
    const { result, terminatePid } = await reapFixture({
      platform: 'win32',
      record: {
        ownerStartedAt: String(Date.parse(OWNER_START)),
        entries: [
          // Exact live match.
          { ...windowsAgent, pid: 6001 },
          // PID reused by another process.
          { ...windowsAgent, pid: 6002 },
          // Dead cmd.exe shim whose grandchild node.exe survived with ppid === 6003.
          { ...windowsAgent, pid: 6003, command: 'cmd.exe' },
        ],
      },
      snapshot: [
        {
          pid: 6001,
          ppid: 4000,
          startedAt: String(CHILD_START_MS),
          startedAtMs: CHILD_START_MS,
          comm: 'claude.exe',
        },
        {
          pid: 6002,
          ppid: 1000,
          startedAt: String(CHILD_START_MS + 60_000),
          startedAtMs: CHILD_START_MS + 60_000,
          comm: 'notepad.exe',
        },
        {
          pid: 6010,
          ppid: 6003,
          startedAt: String(CHILD_START_MS + 500),
          startedAtMs: CHILD_START_MS + 500,
          comm: 'node.exe',
        },
      ],
    })
    expect(terminatePid).toHaveBeenCalledWith(6001)
    expect(terminatePid).toHaveBeenCalledWith(6010)
    expect(terminatePid).not.toHaveBeenCalledWith(6002)
    expect(result.reaped.map((item) => item.pid)).toEqual([6001, 6010])
    expect(result.skipped).toEqual([{ pid: 6002, reason: 'pid-reused' }])
  })

  it('leaves a Windows program alone that only has the reused process id as its parent', async () => {
    const child = (pid: number, after: number): LiveProcessInfo => ({
      pid,
      ppid: 6003,
      startedAt: String(CHILD_START_MS + after),
      startedAtMs: CHILD_START_MS + after,
      comm: 'node.exe',
    })
    const { terminatePid } = await reapFixture({
      platform: 'win32',
      record: {
        ownerStartedAt: String(Date.parse(OWNER_START)),
        ownerRecordedAt: CHILD_START_MS + 60_000,
        entries: [{ pid: 6003, command: 'cmd.exe', spawnedAtMs: CHILD_START_MS }],
      },
      snapshot: [child(6010, 30_000), child(6011, 5 * 60_000)],
    })
    expect(terminatePid.mock.calls).toEqual([[6010]])
  })

  it('clears records from before the boot without asking what runs', () => {
    const dataDir = tempDir('harness-s019-boot-')
    const dir = ownedProcessesDirectory(dataDir)
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'owner-4000-aabbccddeeff.json')
    const spawnedAtMs = BOOT - 3_600_000
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        ownerPid: 4000,
        ownerRecordedAt: spawnedAtMs,
        entries: [{ ...agent, spawnedAtMs }],
      }),
    )
    // No process table can be read on a platform without one, so asking would leave the file.
    const systemRoot = process.env['SystemRoot']
    const searchPath = process.env['PATH']
    process.env['SystemRoot'] = dataDir
    process.env['PATH'] = dataDir
    try {
      const result = reapOrphanedProcessesSync(dataDir, { now: NOW, bootTimeMs: BOOT })
      expect(result.skipped).toEqual([{ pid: 5000, pgid: 5000, reason: 'pre-boot' }])
    } finally {
      if (systemRoot === undefined) delete process.env['SystemRoot']
      else process.env['SystemRoot'] = systemRoot
      process.env['PATH'] = searchPath
    }
    expect(existsSync(file)).toBe(false)
  })

  it('parses POSIX ps and Windows CIM process snapshots cleanly', () => {
    const posix = parsePosixProcessSnapshot(
      [
        '  113   113     1 Ss   Fri Dec  4 09:05:01 2026 /usr/libexec/logd',
        ' 5000  5000     1 S+   Thu Dec 24 12:50:00 2026 /Applications/My App/bin/claude',
      ].join('\n'),
    )
    expect(posix).toEqual([
      {
        pid: 113,
        pgid: 113,
        ppid: 1,
        stat: 'Ss',
        startedAt: 'Fri Dec 4 09:05:01 2026',
        startedAtMs: Date.parse('Fri Dec 4 09:05:01 2026'),
        comm: '/usr/libexec/logd',
      },
      {
        pid: 5000,
        pgid: 5000,
        ppid: 1,
        stat: 'S+',
        startedAt: 'Thu Dec 24 12:50:00 2026',
        startedAtMs: Date.parse('Thu Dec 24 12:50:00 2026'),
        comm: '/Applications/My App/bin/claude',
      },
    ])

    const win = parseWindowsProcessSnapshot(`6001\t4000\t${CHILD_START_MS}\tclaude.exe\r\n`)
    expect(win).toEqual([
      {
        pid: 6001,
        ppid: 4000,
        startedAt: String(CHILD_START_MS),
        startedAtMs: CHILD_START_MS,
        comm: 'claude.exe',
      },
    ])
  })
})
