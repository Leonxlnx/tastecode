import { spawn } from 'node:child_process'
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
const cleanupPids: number[] = []

afterEach(() => {
  disableOwnedProcessTracking()
  for (const pid of cleanupPids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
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

async function waitFor(
  check: () => boolean,
  timeoutMs = 8_000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await sleep(25)
  }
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

function writeOwnerRecord(
  dataDir: string,
  record: OwnedProcessRecord,
  suffix = 'aabbccddeeff',
): string {
  const dir = ownedProcessesDirectory(dataDir)
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `owner-${record.ownerPid}-${suffix}.json`)
  writeFileSync(file, JSON.stringify(record), 'utf8')
  return file
}

/**
 * A disposable server-like child that enables owned-process tracking in `dataDir`
 * and spawns a detached agent via `spawnOwned` that ignores SIGTERM and writes a
 * heartbeat + delayed `lateFile`.
 */
function startFakeServer(options: {
  dir: string
  dataDir: string
  beatFile: string
  lateFile?: string | undefined
  lateDelayMs?: number | undefined
}) {
  const script = path.join(options.dir, `fake-server-${Math.random().toString(16).slice(2)}.mjs`)
  const killUrl = pathToFileURL(path.join(import.meta.dirname, 'kill.ts')).href
  const agentCode = [
    `const fs = require('node:fs');`,
    `process.on('SIGTERM', () => {});`,
    `const beat = () => fs.writeFileSync(${JSON.stringify(options.beatFile)}, String(Date.now()));`,
    `beat();`,
    `setInterval(beat, 30);`,
    ...(options.lateFile
      ? [
          `setTimeout(() => fs.writeFileSync(${JSON.stringify(options.lateFile)}, 'LATE'), ${options.lateDelayMs ?? 1500});`,
        ]
      : []),
    `setTimeout(() => process.exit(0), 30_000);`,
  ].join(' ')

  writeFileSync(
    script,
    `import { registerHooks } from 'node:module'
registerHooks({ resolve: (name, context, next) => next(name.replace(/^(\\.\\/.*)\\.js$/, '$1.ts'), context) })
const { enableOwnedProcessTracking, spawnOwned } = await import(${JSON.stringify(killUrl)})
enableOwnedProcessTracking(${JSON.stringify(options.dataDir)})
spawnOwned(process.execPath, ['-e', ${JSON.stringify(agentCode)}], { stdio: 'pipe' })
setInterval(() => {}, 1_000)
`,
  )

  const server = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
    stdio: 'ignore',
    windowsHide: true,
  })
  if (server.pid) cleanupPids.push(server.pid)
  return server
}

describe('S019 orphan process tracking and reaping (real processes)', { timeout: 25_000 }, () => {
  it.skipIf(process.platform === 'win32')(
    'reaps detached agent groups after a server SIGKILL before late work runs (async)',
    async () => {
      const root = tempDir('harness-s019-async-')
      const dataDir = path.join(root, 'data')
      const beatFile = path.join(root, 'beat.txt')
      const lateFile = path.join(root, 'late.txt')

      const server = startFakeServer({
        dir: root,
        dataDir,
        beatFile,
        lateFile,
        lateDelayMs: 1_800,
      })
      const registryDir = ownedProcessesDirectory(dataDir)
      await waitFor(() => existsSync(beatFile), 8_000, 'agent heartbeat')
      await waitFor(
        () => {
          if (!existsSync(registryDir)) return false
          const files = readdirSync(registryDir).filter((name) => name.endsWith('.json'))
          if (files.length === 0) return false
          try {
            const parsed = JSON.parse(
              readFileSync(path.join(registryDir, files[0]!), 'utf8'),
            ) as OwnedProcessRecord
            return Boolean(parsed.ownerStartedAt && parsed.entries[0]?.startedAt)
          } catch {
            return false
          }
        },
        8_000,
        'persisted owner and child start times',
      )

      // Simulate a hard crash (SIGKILL skips Node's exit handler).
      server.kill('SIGKILL')
      await once(server, 'exit')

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
    },
  )

  it.skipIf(process.platform === 'win32')(
    'reaps orphaned groups synchronously on startup before recoverInterruptedThreads',
    async () => {
      const root = tempDir('harness-s019-sync-')
      const dataDir = path.join(root, 'data')
      const beatFile = path.join(root, 'beat.txt')

      const server = startFakeServer({ dir: root, dataDir, beatFile })
      const registryDir = ownedProcessesDirectory(dataDir)
      await waitFor(() => existsSync(beatFile), 8_000, 'agent heartbeat')
      await waitFor(
        () =>
          existsSync(registryDir) &&
          readdirSync(registryDir).some((name) => name.endsWith('.json')),
        8_000,
        'registry file',
      )

      server.kill('SIGKILL')
      await once(server, 'exit')

      const result = reapOrphanedProcessesSync(dataDir)
      expect(result.reaped).toHaveLength(1)
      expect(readdirSync(registryDir)).toEqual([])
      await waitUntilStill(beatFile)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'leaves another live session untouched while reaping a dead server in the same folder',
    async () => {
      const root = tempDir('harness-s019-two-sessions-')
      const dataDir = path.join(root, 'data')
      const deadBeat = path.join(root, 'dead-beat.txt')
      const liveBeat = path.join(root, 'live-beat.txt')

      const deadServer = startFakeServer({ dir: root, dataDir, beatFile: deadBeat })
      const liveServer = startFakeServer({ dir: root, dataDir, beatFile: liveBeat })
      const registryDir = ownedProcessesDirectory(dataDir)
      await waitFor(() => existsSync(deadBeat) && existsSync(liveBeat), 8_000, 'both heartbeats')
      await waitFor(
        () => {
          if (!existsSync(registryDir)) return false
          const files = readdirSync(registryDir).filter((name) => name.endsWith('.json'))
          if (files.length < 2) return false
          return files.every((name) => {
            try {
              const rec = JSON.parse(
                readFileSync(path.join(registryDir, name), 'utf8'),
              ) as OwnedProcessRecord
              return Boolean(rec.ownerStartedAt && rec.entries[0]?.startedAt)
            } catch {
              return false
            }
          })
        },
        8_000,
        'both session records',
      )

      try {
        deadServer.kill('SIGKILL')
        await once(deadServer, 'exit')

        const result = await reapOrphanedProcesses(dataDir)
        expect(result.reaped).toHaveLength(1)
        expect(result.skipped.some((item) => item.reason === 'owner-alive')).toBe(true)

        await waitUntilStill(deadBeat)
        // Live session's detached agent must still be actively running.
        const before = readFileSync(liveBeat, 'utf8')
        await sleep(150)
        expect(readFileSync(liveBeat, 'utf8')).not.toBe(before)
      } finally {
        liveServer.kill('SIGKILL')
        await once(liveServer, 'exit').catch(() => undefined)
        await reapOrphanedProcesses(dataDir)
      }
    },
  )

  it.skipIf(process.platform === 'win32')(
    'clears its own registry file when an owned child exits cleanly',
    async () => {
      const dataDir = tempDir('harness-s019-clean-')
      const stopTracking = enableOwnedProcessTracking(dataDir)
      const child = spawnOwned(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'pipe',
      })
      const registryDir = ownedProcessesDirectory(dataDir)
      try {
        expect(readdirSync(registryDir).some((name) => name.endsWith('.json'))).toBe(true)
        await killTree(child)
        expect(readdirSync(registryDir).filter((name) => name.endsWith('.json'))).toEqual([])
      } finally {
        stopTracking()
      }
    },
  )
})

describe('S019 orphan reaping safety guards (PID reuse, live owners, reboot, Windows)', () => {
  const NOW = Date.parse('Thu Dec 24 13:00:00 2026')
  const BOOT = Date.parse('Thu Dec 24 08:00:00 2026')
  const OWNER_START = 'Thu Dec 24 12:00:00 2026'
  const CHILD_START = 'Thu Dec 24 12:50:00 2026'
  const CHILD_START_MS = Date.parse(CHILD_START)

  it('never kills a reused PID whose OS start time differs from the recorded entry', async () => {
    const dataDir = tempDir('harness-s019-reuse-')
    const file = writeOwnerRecord(dataDir, {
      version: 1,
      ownerPid: 4000,
      ownerStartedAt: OWNER_START,
      ownerRecordedAt: CHILD_START_MS,
      entries: [
        {
          pid: 5000,
          pgid: 5000,
          command: 'claude',
          spawnedAtMs: CHILD_START_MS,
          startedAt: CHILD_START,
        },
      ],
    })
    const snapshot: LiveProcessInfo[] = [
      {
        pid: 5000,
        pgid: 5000,
        ppid: 1,
        stat: 'S',
        startedAt: 'Thu Dec 24 12:59:10 2026',
        startedAtMs: Date.parse('Thu Dec 24 12:59:10 2026'),
        comm: 'other-app',
      },
    ]
    const terminateGroup = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform: 'darwin',
      selfPid: 9999,
      selfPgid: 9999,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot,
      terminateGroup,
    })
    expect(terminateGroup).not.toHaveBeenCalled()
    expect(result.reaped).toEqual([])
    expect(result.skipped).toEqual([{ pid: 5000, pgid: 5000, reason: 'pid-reused' }])
    expect(existsSync(file)).toBe(false)
  })

  it('skips entries from a still-running owner session and keeps its registry file', async () => {
    const dataDir = tempDir('harness-s019-live-owner-')
    const file = writeOwnerRecord(dataDir, {
      version: 1,
      ownerPid: 4000,
      ownerStartedAt: OWNER_START,
      ownerRecordedAt: CHILD_START_MS,
      entries: [
        {
          pid: 5000,
          pgid: 5000,
          command: 'claude',
          spawnedAtMs: CHILD_START_MS,
          startedAt: CHILD_START,
        },
      ],
    })
    const snapshot: LiveProcessInfo[] = [
      {
        pid: 4000,
        pgid: 4000,
        ppid: 1,
        stat: 'S',
        startedAt: OWNER_START,
        startedAtMs: Date.parse(OWNER_START),
        comm: 'node',
      },
      {
        pid: 5000,
        pgid: 5000,
        ppid: 4000,
        stat: 'S',
        startedAt: CHILD_START,
        startedAtMs: CHILD_START_MS,
        comm: 'claude',
      },
    ]
    const terminateGroup = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform: 'darwin',
      selfPid: 9999,
      selfPgid: 9999,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot,
      terminateGroup,
    })
    expect(terminateGroup).not.toHaveBeenCalled()
    expect(result.skipped).toEqual([{ pid: 5000, pgid: 5000, reason: 'owner-alive' }])
    expect(existsSync(file)).toBe(true)
  })

  it('still reaps dead owner orphans when the dead owner PID itself was reused', async () => {
    const dataDir = tempDir('harness-s019-owner-reused-')
    writeOwnerRecord(dataDir, {
      version: 1,
      ownerPid: 4000,
      ownerStartedAt: OWNER_START,
      ownerRecordedAt: CHILD_START_MS,
      entries: [
        {
          pid: 5000,
          pgid: 5000,
          command: 'claude',
          spawnedAtMs: CHILD_START_MS,
          startedAt: CHILD_START,
        },
      ],
    })
    const snapshot: LiveProcessInfo[] = [
      {
        pid: 4000,
        pgid: 4000,
        ppid: 1,
        stat: 'S',
        startedAt: 'Thu Dec 24 12:59:55 2026',
        startedAtMs: Date.parse('Thu Dec 24 12:59:55 2026'),
        comm: 'unrelated-process',
      },
      {
        pid: 5000,
        pgid: 5000,
        ppid: 1,
        stat: 'S',
        startedAt: CHILD_START,
        startedAtMs: CHILD_START_MS,
        comm: 'claude',
      },
    ]
    const terminateGroup = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform: 'darwin',
      selfPid: 9999,
      selfPgid: 9999,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot,
      terminateGroup,
    })
    expect(terminateGroup).toHaveBeenCalledTimes(1)
    expect(terminateGroup).toHaveBeenCalledWith(5000)
    expect(result.reaped).toEqual([{ pid: 5000, pgid: 5000, command: 'claude' }])
  })

  it('discards pre-boot stale records without signalling any process', async () => {
    const dataDir = tempDir('harness-s019-preboot-')
    const preBoot = Date.parse('Wed Dec 23 12:00:00 2026')
    const file = writeOwnerRecord(dataDir, {
      version: 1,
      ownerPid: 4000,
      ownerStartedAt: 'Wed Dec 23 12:00:00 2026',
      ownerRecordedAt: preBoot,
      entries: [
        {
          pid: 5000,
          pgid: 5000,
          command: 'claude',
          spawnedAtMs: preBoot,
          startedAt: 'Wed Dec 23 12:00:00 2026',
        },
      ],
    })
    const snapshot: LiveProcessInfo[] = [
      {
        pid: 5000,
        pgid: 5000,
        ppid: 1,
        stat: 'S',
        startedAt: 'Wed Dec 23 12:00:00 2026',
        startedAtMs: preBoot,
        comm: 'claude',
      },
    ]
    const terminateGroup = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform: 'darwin',
      selfPid: 9999,
      selfPgid: 9999,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot,
      terminateGroup,
    })
    expect(terminateGroup).not.toHaveBeenCalled()
    expect(result.skipped).toEqual([{ pid: 5000, pgid: 5000, reason: 'pre-boot' }])
    expect(existsSync(file)).toBe(false)
  })

  it('ignores a damaged record pointing at a reserved or unrelated group', async () => {
    const dataDir = tempDir('harness-invalid-owner-')
    writeOwnerRecord(dataDir, {
      version: 1,
      ownerPid: 4000,
      ownerRecordedAt: CHILD_START_MS,
      entries: [1, 3333].map((pgid) => ({
        pid: 5000,
        pgid,
        command: 'test',
        spawnedAtMs: CHILD_START_MS,
      })),
    })
    const terminateGroup = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform: 'darwin',
      selfPid: 9999,
      selfPgid: 9999,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot: [1, 3333].map((pgid) => ({
        pid: pgid,
        pgid,
        ppid: 1,
        startedAt: CHILD_START,
        startedAtMs: CHILD_START_MS,
        comm: 'test',
      })),
      terminateGroup,
    })
    expect(result.reaped).toEqual([])
    expect(terminateGroup).not.toHaveBeenCalled()
  })

  it('never signals its own process or process group', async () => {
    const dataDir = tempDir('harness-s019-self-')
    writeOwnerRecord(dataDir, {
      version: 1,
      ownerPid: 4000,
      ownerStartedAt: OWNER_START,
      ownerRecordedAt: CHILD_START_MS,
      entries: [
        {
          pid: 9999,
          pgid: 9999,
          command: 'node',
          spawnedAtMs: CHILD_START_MS,
          startedAt: CHILD_START,
        },
        {
          pid: 8888,
          pgid: 9990,
          command: 'node',
          spawnedAtMs: CHILD_START_MS,
          startedAt: CHILD_START,
        },
      ],
    })
    const snapshot: LiveProcessInfo[] = [
      {
        pid: 9999,
        pgid: 9990,
        ppid: 1,
        stat: 'S',
        startedAt: CHILD_START,
        startedAtMs: CHILD_START_MS,
        comm: 'node',
      },
      {
        pid: 8888,
        pgid: 9990,
        ppid: 1,
        stat: 'S',
        startedAt: CHILD_START,
        startedAtMs: CHILD_START_MS,
        comm: 'node',
      },
    ]
    const terminateGroup = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform: 'darwin',
      selfPid: 9999,
      selfPgid: 9990,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot,
      terminateGroup,
    })
    expect(terminateGroup).not.toHaveBeenCalled()
    expect(result.skipped).toEqual([
      { pid: 9999, pgid: 9999, reason: 'self' },
      { pid: 8888, pgid: 9990, reason: 'self-group' },
    ])
  })

  it('reaps leaderless POSIX group descendants while refusing foreign-parent groups', async () => {
    const dataDir = tempDir('harness-s019-leaderless-')
    writeOwnerRecord(dataDir, {
      version: 1,
      ownerPid: 4000,
      ownerStartedAt: OWNER_START,
      ownerRecordedAt: CHILD_START_MS,
      entries: [
        {
          pid: 5100,
          pgid: 5100,
          command: 'claude',
          spawnedAtMs: CHILD_START_MS,
          startedAt: CHILD_START,
        },
        {
          pid: 5200,
          pgid: 5200,
          command: 'claude',
          spawnedAtMs: CHILD_START_MS,
          startedAt: CHILD_START,
        },
      ],
    })
    const snapshot: LiveProcessInfo[] = [
      // Valid orphaned bash descendant whose leader (5100) exited.
      {
        pid: 5105,
        pgid: 5100,
        ppid: 1,
        stat: 'S',
        startedAt: 'Thu Dec 24 12:50:10 2026',
        startedAtMs: Date.parse('Thu Dec 24 12:50:10 2026'),
        comm: 'sleep',
      },
      // Foreign group: parent 7777 started later outside group 5200.
      {
        pid: 7777,
        pgid: 7777,
        ppid: 1,
        stat: 'S',
        startedAt: 'Thu Dec 24 12:55:00 2026',
        startedAtMs: Date.parse('Thu Dec 24 12:55:00 2026'),
        comm: 'other-daemon',
      },
      {
        pid: 5205,
        pgid: 5200,
        ppid: 7777,
        stat: 'S',
        startedAt: 'Thu Dec 24 12:55:02 2026',
        startedAtMs: Date.parse('Thu Dec 24 12:55:02 2026'),
        comm: 'worker',
      },
    ]
    const terminateGroup = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform: 'darwin',
      selfPid: 9999,
      selfPgid: 9999,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot,
      terminateGroup,
    })
    expect(terminateGroup).toHaveBeenCalledTimes(1)
    expect(terminateGroup).toHaveBeenCalledWith(5100)
    expect(result.reaped).toEqual([{ pid: 5100, pgid: 5100, command: 'claude' }])
    expect(result.skipped).toEqual([{ pid: 5200, pgid: 5200, reason: 'foreign-group' }])
  })

  it('handles Windows live match, PID reuse, and orphaned grandchild behind a dead cmd shim', async () => {
    const dataDir = tempDir('harness-s019-win-')
    writeOwnerRecord(dataDir, {
      version: 1,
      ownerPid: 4000,
      ownerStartedAt: String(Date.parse(OWNER_START)),
      ownerRecordedAt: CHILD_START_MS,
      entries: [
        // Exact live match.
        {
          pid: 6001,
          command: 'claude.exe',
          spawnedAtMs: CHILD_START_MS,
          startedAt: String(CHILD_START_MS),
        },
        // PID reused by another process.
        {
          pid: 6002,
          command: 'claude.exe',
          spawnedAtMs: CHILD_START_MS,
          startedAt: String(CHILD_START_MS),
        },
        // Dead cmd.exe shim whose grandchild node.exe survived with ppid === 6003.
        {
          pid: 6003,
          command: 'cmd.exe',
          spawnedAtMs: CHILD_START_MS,
          startedAt: String(CHILD_START_MS),
        },
      ],
    })
    const snapshot: LiveProcessInfo[] = [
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
    ]
    const terminatePid = vi.fn()
    const result = await reapOrphanedProcesses(dataDir, {
      platform: 'win32',
      selfPid: 9999,
      now: NOW,
      bootTimeMs: BOOT,
      snapshot,
      terminatePid,
    })
    expect(terminatePid).toHaveBeenCalledWith(6001)
    expect(terminatePid).toHaveBeenCalledWith(6010)
    expect(terminatePid).not.toHaveBeenCalledWith(6002)
    expect(result.reaped.map((item) => item.pid)).toEqual([6001, 6010])
    expect(result.skipped).toEqual([{ pid: 6002, reason: 'pid-reused' }])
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
