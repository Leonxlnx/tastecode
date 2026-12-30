import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readUsageCache,
  runUsageHistoryScan,
  UsageHistoryService,
  type CachedUsageFile,
  type UsageScanResult,
} from './usage-history.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'usage-history-s090-'))
  tempDirs.push(dir)
  return dir
}

function claudeMessage(
  sessionId: string,
  messageId: string,
  timestamp: string,
  inputTokens: number,
  outputTokens: number,
): string {
  return JSON.stringify({
    type: 'assistant',
    sessionId,
    timestamp,
    message: {
      id: messageId,
      model: 'claude-sonnet-4-6',
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
      },
    },
  })
}

function codexRollout(
  sessionId: string,
  timestamp: string,
  inputTokens: number,
  outputTokens: number,
): string {
  const total = inputTokens + outputTokens
  return [
    JSON.stringify({
      timestamp,
      type: 'session_meta',
      payload: { id: sessionId },
    }),
    JSON.stringify({
      timestamp,
      type: 'turn_context',
      payload: { model: 'gpt-5.4' },
    }),
    JSON.stringify({
      timestamp,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: inputTokens,
            cached_input_tokens: 0,
            output_tokens: outputTokens,
            reasoning_output_tokens: 0,
            total_tokens: total,
          },
          last_token_usage: {
            input_tokens: inputTokens,
            cached_input_tokens: 0,
            output_tokens: outputTokens,
            reasoning_output_tokens: 0,
            total_tokens: total,
          },
        },
      },
    }),
  ].join('\n')
}

async function settled(
  service: UsageHistoryService,
  range: '7d' | '30d' | '90d' | 'all',
  refresh = false,
) {
  await service.history(range, refresh)
  await service.waitForRefresh()
  return service.history(range)
}

describe('S090: usage history retains cleaned-up sessions and deduplicates moved rollouts', () => {
  it('counts Codex rollouts once before and after Codex packed them', async () => {
    const root = makeTempDir()
    const sessions = path.join(root, 'sessions')
    mkdirSync(sessions, { recursive: true })
    const written = new Date('2026-08-01T10:00:00.000Z')
    // One session in two files, and another one.
    const files = ['one', 'one-later', 'two'].map((name, at) => {
      const file = path.join(sessions, `rollout-2026-08-01T1${at}-00-00-${name}.jsonl`)
      const id = name.split('-')[0]!
      writeFileSync(file, `${codexRollout(id, '2026-08-01T10:00:00.000Z', 1_000 * (at + 1), 0)}\n`)
      utimesSync(file, written, written)
      return file
    })
    const pack = (file: string, frames = 1) => {
      const plain = readFileSync(file)
      const length = Math.ceil(plain.length / frames)
      const parts = Array.from({ length: frames }, (_, at) =>
        zstdCompressSync(plain.subarray(at * length, (at + 1) * length)),
      )
      writeFileSync(`${file}.zst`, Buffer.concat(parts))
      utimesSync(`${file}.zst`, written, written)
      rmSync(file)
    }
    let now = new Date('2026-08-08T12:00:00.000Z').getTime()
    const read: string[] = []
    const service = new UsageHistoryService({
      cacheFile: path.join(root, 'cache', 'usage.json'),
      sourceRoots: {
        'claude-code': path.join(root, 'missing-claude'),
        codex: sessions,
        grok: path.join(root, 'missing-grok'),
        opencode: path.join(root, 'missing-opencode'),
      },
      now: () => new Date(now),
      scanRunner: async (req, onProgress) => {
        const result = await runUsageHistoryScan(req, onProgress)
        read.push(...result.files.map((file) => file.path))
        return result
      },
    })
    const counted = async () => {
      now += 60_000
      read.length = 0
      const { totals, sessionCount } = await settled(service, 'all', true)
      return { tokens: totals.processedTokens, sessions: sessionCount, read: read.length }
    }
    expect(await counted()).toEqual({ tokens: 6_000, sessions: 2, read: 3 })
    for (const file of files) pack(file)
    expect(await counted()).toEqual({ tokens: 6_000, sessions: 2, read: 0 })
    // Written in several frames it counts as changed: it is read again, and still counts once.
    writeFileSync(files[1]!, `${codexRollout('one', '2026-08-01T10:00:00.000Z', 2_000, 0)}\n`)
    pack(files[1]!, 2)
    expect(await counted()).toEqual({ tokens: 6_000, sessions: 2, read: 1 })
    await service.resetAndRefresh()
    await service.waitForRefresh()
    expect((await service.history('all')).totals.processedTokens).toBe(6_000)
  })

  it('unpacks a damaged rollout once, and again after it changed', async () => {
    const root = makeTempDir()
    const sessions = path.join(root, 'sessions')
    mkdirSync(sessions, { recursive: true })
    const plain = codexRollout('one', '2026-08-01T10:00:00.000Z', 1_000, 0)
    const packed = zstdCompressSync(`${plain}\n`)
    const file = path.join(sessions, 'rollout-2026-08-01T10-00-00-one.jsonl.zst')
    const write = (content: Buffer, day: number) => {
      writeFileSync(file, content)
      const at = new Date(Date.UTC(2026, 7, day))
      utimesSync(file, at, at)
    }
    let now = new Date('2026-08-08T12:00:00.000Z').getTime()
    let toRead = 0
    const service = new UsageHistoryService({
      cacheFile: path.join(root, 'cache', 'usage.json'),
      sourceRoots: {
        'claude-code': path.join(root, 'missing-claude'),
        codex: sessions,
        grok: path.join(root, 'missing-grok'),
        opencode: path.join(root, 'missing-opencode'),
      },
      now: () => new Date(now),
      scanRunner: (request, onProgress) => {
        let first = true
        return runUsageHistoryScan(request, (progress) => {
          if (first) toRead = progress.filesTotal - progress.filesProcessed
          first = false
          onProgress(progress)
        })
      },
    })
    const scan = async () => {
      now += 60_000
      const { totals, warnings } = await settled(service, 'all', true)
      return { toRead, tokens: totals.processedTokens, warned: warnings.length }
    }
    write(packed.subarray(0, -4), 1)
    expect(await scan()).toEqual({ toRead: 1, tokens: 0, warned: 1 })
    expect(await scan()).toEqual({ toRead: 0, tokens: 0, warned: 1 })
    expect(await scan()).toEqual({ toRead: 0, tokens: 0, warned: 1 })
    write(packed, 2)
    expect(await scan()).toEqual({ toRead: 1, tokens: 1_000, warned: 0 })
  })

  it('retains indexed Claude usage after old transcripts are deleted, until resetAndRefresh()', async () => {
    const root = makeTempDir()
    const claudeRoot = path.join(root, 'claude')
    const projectDir = path.join(claudeRoot, 'proj-a')
    mkdirSync(projectDir, { recursive: true })

    const oldFile = path.join(projectDir, 'session-old.jsonl')
    const recentFile = path.join(projectDir, 'session-recent.jsonl')
    writeFileSync(
      oldFile,
      `${claudeMessage('session-old', 'm1', '2026-07-01T10:00:00.000Z', 6_000, 1_000)}\n`,
    )
    writeFileSync(
      recentFile,
      `${claudeMessage('session-recent', 'm2', '2026-08-05T10:00:00.000Z', 800, 200)}\n`,
    )

    const cacheFile = path.join(root, 'cache', 'usage.json')
    let now = new Date('2026-08-08T12:00:00.000Z').getTime()
    const makeService = () =>
      new UsageHistoryService({
        cacheFile,
        sourceRoots: {
          'claude-code': claudeRoot,
          codex: path.join(root, 'missing-codex'),
          grok: path.join(root, 'missing-grok'),
          opencode: path.join(root, 'missing-opencode'),
        },
        now: () => new Date(now),
        scanRunner: (req, onProgress) => runUsageHistoryScan(req, onProgress),
      })

    const service = makeService()
    const before = await settled(service, 'all')
    expect(before.totals.processedTokens).toBe(8_000)

    // Simulate Claude's 30-day cleanup deleting the older transcript.
    rmSync(oldFile)
    now += 60_000
    const afterCleanup = await settled(service, 'all', true)
    expect(afterCleanup.totals.processedTokens).toBe(8_000)
    expect((await settled(service, '90d')).totals.processedTokens).toBe(8_000)

    // Persists across service restart from saved cache.
    const restarted = makeService()
    now += 60_000
    expect((await settled(restarted, 'all', true)).totals.processedTokens).toBe(8_000)

    // Explicit index rebuild reflects only files currently on disk.
    await restarted.resetAndRefresh()
    await restarted.waitForRefresh()
    expect((await restarted.history('all')).totals.processedTokens).toBe(1_000)
  })

  it('retains a deleted Claude subagent file even when the parent session file still exists', async () => {
    const root = makeTempDir()
    const claudeRoot = path.join(root, 'claude')
    const subDir = path.join(claudeRoot, 'proj-a', 'sess-1', 'subagents')
    mkdirSync(subDir, { recursive: true })

    const mainFile = path.join(claudeRoot, 'proj-a', 'sess-1.jsonl')
    const subFile = path.join(subDir, 'agent-1.jsonl')
    writeFileSync(
      mainFile,
      `${claudeMessage('sess-1', 'm-main', '2026-08-05T10:00:00.000Z', 1_000, 200)}\n`,
    )
    writeFileSync(
      subFile,
      `${claudeMessage('sess-1', 'm-sub', '2026-08-05T10:01:00.000Z', 3_000, 500)}\n`,
    )

    const cacheFile = path.join(root, 'cache', 'usage.json')
    let now = new Date('2026-08-08T12:00:00.000Z').getTime()
    const service = new UsageHistoryService({
      cacheFile,
      sourceRoots: {
        'claude-code': claudeRoot,
        codex: path.join(root, 'missing-codex'),
        grok: path.join(root, 'missing-grok'),
        opencode: path.join(root, 'missing-opencode'),
      },
      now: () => new Date(now),
      scanRunner: (req, onProgress) => runUsageHistoryScan(req, onProgress),
    })

    expect((await settled(service, 'all')).totals.processedTokens).toBe(4_700)

    rmSync(subFile)
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(4_700)
  })

  it('does not double-count a Codex rollout moved to a new path and drops entries of removed accounts', async () => {
    const root = makeTempDir()
    const sessionsDir = path.join(root, 'codex-home', 'sessions', '2026', '08', '01')
    const movedDir = path.join(root, 'codex-home', 'sessions', 'archived')
    const workSessionsDir = path.join(root, 'accounts', 'work', 'sessions', '2026', '08', '01')
    mkdirSync(sessionsDir, { recursive: true })
    mkdirSync(movedDir, { recursive: true })
    mkdirSync(workSessionsDir, { recursive: true })

    const originalPath = path.join(sessionsDir, 'rollout-2026-08-01-s1.jsonl')
    const movedPath = path.join(movedDir, 'rollout-2026-08-01-s1.jsonl')
    const workPath = path.join(workSessionsDir, 'rollout-2026-08-01-w1.jsonl')
    writeFileSync(originalPath, `${codexRollout('s1', '2026-08-01T10:00:00.000Z', 4_000, 500)}\n`)
    writeFileSync(workPath, `${codexRollout('w1', '2026-08-01T11:00:00.000Z', 2_000, 100)}\n`)

    let homes = [
      { provider: 'codex' as const, accountId: 'work', home: path.join(root, 'accounts', 'work') },
    ]
    let now = new Date('2026-08-08T12:00:00.000Z').getTime()
    const cacheFile = path.join(root, 'cache', 'usage.json')
    const service = new UsageHistoryService({
      cacheFile,
      sourceRoots: {
        codex: path.join(root, 'codex-home', 'sessions'),
        'claude-code': path.join(root, 'missing-claude'),
        grok: path.join(root, 'missing-grok'),
        opencode: path.join(root, 'missing-opencode'),
      },
      accountHomes: () => homes,
      now: () => new Date(now),
      scanRunner: (req, onProgress) => runUsageHistoryScan(req, onProgress),
    })

    expect((await settled(service, 'all')).totals.processedTokens).toBe(6_600)

    // Move rollout to a new path: must keep 6,600 (not 11,100 double count, not 2,100 lost).
    renameSync(originalPath, movedPath)
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(6_600)
    const afterMoveFiles = (await readUsageCache(cacheFile)).files.filter((f) => !f.accountId)
    expect(afterMoveFiles).toHaveLength(1)
    expect(afterMoveFiles[0]?.path).toBe(movedPath)

    // Delete the work account's file, then remove the work account: its retained entries must drop.
    rmSync(workPath)
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(6_600)

    homes = []
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(4_500)
  })

  it('tracks Codex rollouts archived to sibling archived_sessions/, deleted later, or unarchived and grown', async () => {
    const root = makeTempDir()
    const codexHome = path.join(root, 'codex-home')
    const sessionsDay = path.join(codexHome, 'sessions', '2026', '08', '01')
    const archivedDir = path.join(codexHome, 'archived_sessions')
    mkdirSync(sessionsDay, { recursive: true })

    const activePath = path.join(sessionsDay, 'rollout-2026-08-01-s1.jsonl')
    const archivedPath = path.join(archivedDir, 'rollout-2026-08-01-s1.jsonl')
    const renamedPath = path.join(archivedDir, 'rollout-renamed-s1.jsonl')
    writeFileSync(activePath, `${codexRollout('s1', '2026-08-01T10:00:00.000Z', 4_000, 500)}\n`)

    let now = new Date('2026-08-08T12:00:00.000Z').getTime()
    const cacheFile = path.join(root, 'cache', 'usage.json')
    const service = new UsageHistoryService({
      cacheFile,
      sourceRoots: {
        codex: path.join(codexHome, 'sessions'),
        'claude-code': path.join(root, 'missing-claude'),
        grok: path.join(root, 'missing-grok'),
        opencode: path.join(root, 'missing-opencode'),
      },
      now: () => new Date(now),
      scanRunner: (req, onProgress) => runUsageHistoryScan(req, onProgress),
    })

    // Works before archived_sessions/ exists.
    expect((await settled(service, 'all')).totals.processedTokens).toBe(4_500)

    // Archive rollout into sibling archived_sessions/: counted once, old path replaced.
    mkdirSync(archivedDir, { recursive: true })
    renameSync(activePath, archivedPath)
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(4_500)
    expect((await readUsageCache(cacheFile)).files.map((file) => file.path)).toEqual([archivedPath])

    // Rename in archived_sessions/: still counted once without double counting.
    renameSync(archivedPath, renamedPath)
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(4_500)
    expect((await readUsageCache(cacheFile)).files.map((file) => file.path)).toEqual([renamedPath])

    // Delete archived rollout: historical total is retained.
    rmSync(renamedPath)
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(4_500)

    // Unarchive back into sessions/ with additional tokens: replaces retained entry without double counting.
    writeFileSync(activePath, `${codexRollout('s1', '2026-08-01T10:00:00.000Z', 5_000, 700)}\n`)
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(5_700)
    expect((await readUsageCache(cacheFile)).files.map((file) => file.path)).toEqual([activePath])
  })

  it('keeps shared-folder files on the default account across moves, deletions, and extra-account removal', async () => {
    const root = makeTempDir()
    const sharedHome = path.join(root, 'shared-codex')
    const sessionsDir = path.join(sharedHome, 'sessions')
    const archivedDir = path.join(sharedHome, 'archived_sessions')
    mkdirSync(sessionsDir, { recursive: true })

    const activePath = path.join(sessionsDir, 'own.jsonl')
    const archivedPath = path.join(archivedDir, 'own.jsonl')
    writeFileSync(
      activePath,
      `${codexRollout('shared-s1', '2026-08-05T10:00:00.000Z', 1_000, 100)}\n`,
    )

    let homes = [{ provider: 'codex' as const, accountId: 'twice', home: sharedHome }]
    let now = new Date('2026-08-08T12:00:00.000Z').getTime()
    const cacheFile = path.join(root, 'cache', 'usage.json')
    const service = new UsageHistoryService({
      cacheFile,
      sourceRoots: {
        codex: sessionsDir,
        'claude-code': path.join(root, 'missing-claude'),
        grok: path.join(root, 'missing-grok'),
        opencode: path.join(root, 'missing-opencode'),
      },
      accountHomes: () => homes,
      now: () => new Date(now),
      scanRunner: (req, onProgress) => runUsageHistoryScan(req, onProgress),
    })

    expect((await settled(service, 'all')).totals.processedTokens).toBe(1_100)
    expect((await readUsageCache(cacheFile)).files.map((file) => file.accountId)).toEqual([
      undefined,
    ])

    // Archive shared file into archived_sessions/: still counted once, for default only.
    mkdirSync(archivedDir, { recursive: true })
    renameSync(activePath, archivedPath)
    now += 60_000
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(1_100)
    expect(
      (await readUsageCache(cacheFile)).files.map((file) => [file.path, file.accountId]),
    ).toEqual([[archivedPath, undefined]])

    // Remove the duplicate account and delete the file: default retains its history with no leakage.
    homes = []
    rmSync(archivedPath)
    now += 60_000
    const after = await settled(service, 'all', true)
    expect(after.totals.processedTokens).toBe(1_100)
    expect(
      (await service.history('all', false, { provider: 'codex', accountId: 'twice' })).totals
        .processedTokens,
    ).toBe(0)
    expect((await readUsageCache(cacheFile)).sources.some((s) => s.accountId === 'twice')).toBe(
      false,
    )
  })

  it('preserves carried-session attribution when the original file is copied to archived_sessions and drops removed accounts', async () => {
    const root = makeTempDir()
    const defaultHome = path.join(root, 'default-codex')
    const workHome = path.join(root, 'work-codex')
    const defaultSessions = path.join(defaultHome, 'sessions')
    const defaultArchived = path.join(defaultHome, 'archived_sessions')
    const workSessions = path.join(workHome, 'sessions')
    mkdirSync(defaultSessions, { recursive: true })
    mkdirSync(workSessions, { recursive: true })

    const original = path.join(defaultSessions, 'rollout-chat.jsonl')
    const workCopy = path.join(workSessions, 'rollout-chat.jsonl')
    writeFileSync(original, `${codexRollout('chat', '2026-08-05T10:00:00.000Z', 1_000, 100)}\n`)
    await new Promise((resolve) => setTimeout(resolve, 30))
    copyFileSync(original, workCopy)
    appendFileSync(
      workCopy,
      `${JSON.stringify({
        timestamp: '2026-08-05T10:30:00.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1_500,
              cached_input_tokens: 0,
              output_tokens: 100,
              reasoning_output_tokens: 0,
              total_tokens: 1_600,
            },
          },
        },
      })}\n`,
    )

    let homes = [{ provider: 'codex' as const, accountId: 'work', home: workHome }]
    let now = new Date('2026-08-08T12:00:00.000Z').getTime()
    const cacheFile = path.join(root, 'cache', 'usage.json')
    const service = new UsageHistoryService({
      cacheFile,
      sourceRoots: {
        codex: defaultSessions,
        'claude-code': path.join(root, 'missing-claude'),
        grok: path.join(root, 'missing-grok'),
        opencode: path.join(root, 'missing-opencode'),
      },
      accountHomes: () => homes,
      now: () => new Date(now),
      scanRunner: (req, onProgress) => runUsageHistoryScan(req, onProgress),
    })

    const initial = await settled(service, 'all')
    expect(initial.totals.processedTokens).toBe(1_600)
    expect(
      (await service.history('all', false, { provider: 'codex', accountId: 'default' })).totals
        .processedTokens,
    ).toBe(1_100)
    expect(
      (await service.history('all', false, { provider: 'codex', accountId: 'work' })).totals
        .processedTokens,
    ).toBe(500)

    // Copy + unlink original into archived_sessions (newer birthtime than workCopy).
    await new Promise((resolve) => setTimeout(resolve, 30))
    mkdirSync(defaultArchived, { recursive: true })
    copyFileSync(original, path.join(defaultArchived, 'rollout-chat.jsonl'))
    rmSync(original)
    now += 60_000
    const afterArchive = await settled(service, 'all', true)
    expect(afterArchive.totals.processedTokens).toBe(1_600)
    expect(
      (await service.history('all', false, { provider: 'codex', accountId: 'default' })).totals
        .processedTokens,
    ).toBe(1_100)
    expect(
      (await service.history('all', false, { provider: 'codex', accountId: 'work' })).totals
        .processedTokens,
    ).toBe(500)

    // Removing the work account drops work's records even though work's files stay on disk.
    homes = []
    now += 60_000
    const afterRemove = await settled(service, 'all', true)
    expect(afterRemove.totals.processedTokens).toBe(1_100)
    expect(
      (await service.history('all', false, { provider: 'codex', accountId: 'work' })).totals
        .processedTokens,
    ).toBe(0)
    expect((await readUsageCache(cacheFile)).files.map((file) => file.accountId)).toEqual([
      undefined,
    ])
  })

  it('does not double-count Grok legacy log entries when unified.jsonl switches to a #before-YYYY-MM-DD slice', async () => {
    const root = makeTempDir()
    const grokHome = path.join(root, 'grok')
    const logsDir = path.join(grokHome, 'logs')
    mkdirSync(logsDir, { recursive: true })

    // Grok derives the `#before-YYYY-MM-DD` cutoff from the real birthtime/mtime of usage.json,
    // so place the older turn two days ago and the migrated turn on today's local date.
    const todayMidday = new Date()
    todayMidday.setHours(12, 0, 0, 0)
    const twoDaysAgo = new Date(todayMidday.getTime() - 2 * 24 * 60 * 60 * 1000)
    const oldTs = twoDaysAgo.toISOString()
    const todayTs = todayMidday.toISOString()

    const unifiedLog = path.join(logsDir, 'unified.jsonl')
    writeFileSync(
      unifiedLog,
      [
        JSON.stringify({ ts: oldTs, pid: 1, msg: 'agent initialized', ctx: {} }),
        JSON.stringify({ ts: oldTs, pid: 1, msg: 'model changed', ctx: { model: 'grok-4' } }),
        JSON.stringify({
          ts: oldTs,
          pid: 1,
          msg: 'shell.turn.inference_done',
          ctx: { prompt_tokens: 1_000, completion_tokens: 200 },
        }),
        JSON.stringify({ ts: todayTs, pid: 2, msg: 'agent initialized', ctx: {} }),
        JSON.stringify({ ts: todayTs, pid: 2, msg: 'model changed', ctx: { model: 'grok-4' } }),
        JSON.stringify({
          ts: todayTs,
          pid: 2,
          msg: 'shell.turn.inference_done',
          ctx: { prompt_tokens: 2_000, completion_tokens: 300 },
        }),
      ].join('\n') + '\n',
    )

    let now = todayMidday.getTime() + 60 * 60 * 1000
    const cacheFile = path.join(root, 'cache', 'usage.json')
    const service = new UsageHistoryService({
      cacheFile,
      sourceRoots: {
        grok: grokHome,
        codex: path.join(root, 'missing-codex'),
        'claude-code': path.join(root, 'missing-claude'),
        opencode: path.join(root, 'missing-opencode'),
      },
      now: () => new Date(now),
      scanRunner: (req, onProgress) => runUsageHistoryScan(req, onProgress),
    })

    // Initially only unified.jsonl exists: 1,200 (older) + 2,300 (today) = 3,500.
    expect((await settled(service, 'all')).totals.processedTokens).toBe(3_500)

    // Once per-session usage.json appears today, Grok re-reads unified.jsonl under
    // `#before-YYYY-MM-DD`; the prior unfiltered unified.jsonl must NOT be retained beside it.
    const sessionDir = path.join(grokHome, 'sessions', 'proj', 'sess-today')
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(
      path.join(sessionDir, 'usage.json'),
      JSON.stringify({
        sessionId: 'sess-today',
        turns: [
          {
            endedAt: todayTs,
            primaryModelId: 'grok-4',
            inputTokens: 2_000,
            outputTokens: 300,
          },
        ],
      }),
    )
    now += 60_000
    const afterUpgrade = await settled(service, 'all', true)
    expect(afterUpgrade.totals.processedTokens).toBe(3_500)
    const cachedPaths = (await readUsageCache(cacheFile)).files.map((file) => file.path)
    expect(cachedPaths).not.toContain(unifiedLog)
    expect(cachedPaths.some((filePath) => filePath.startsWith(`${unifiedLog}#before-`))).toBe(true)
  })

  it('does not double-count a session migrated into an already-indexed database when the preview file disappears', async () => {
    const root = makeTempDir()
    const mainDb = path.join(root, 'opencode.db')
    const previewDb = path.join(root, 'opencode-next.db')
    const record = (sessionId: string, tokens: number): CachedUsageFile['entries'][number] => ({
      date: '2026-08-05',
      model: 'openai/gpt-5.4',
      sessionId,
      longContext: false,
      tokens: {
        uncachedInputTokens: tokens,
        cachedInputTokens: 0,
        cacheWrite5mInputTokens: 0,
        cacheWrite1hInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        providerReportedCostUsd: 0,
      },
    })
    let scan = 0
    const service = new UsageHistoryService({
      cacheFile: path.join(root, 'cache', 'usage.json'),
      sourceRoots: {
        opencode: root,
        codex: path.join(root, 'missing-codex'),
        'claude-code': path.join(root, 'missing-claude'),
        grok: path.join(root, 'missing-grok'),
      },
      now: () => new Date('2026-08-08T12:00:00.000Z'),
      scanRunner: async (): Promise<UsageScanResult> => {
        scan += 1
        if (scan === 1) {
          return {
            paths: [mainDb, previewDb],
            files: [
              {
                path: mainDb,
                provider: 'opencode',
                mtimeMs: 1,
                size: 10,
                entries: [record('s-main', 1_000)],
                appended: false,
              },
              {
                path: previewDb,
                provider: 'opencode',
                mtimeMs: 1,
                size: 10,
                entries: [record('s-preview', 2_000)],
                appended: false,
              },
            ],
            sources: [{ provider: 'opencode', label: 'OpenCode', available: true }],
            warnings: [],
          }
        }
        // Scan 2: s-preview was copied into already-existing opencode.db and previewDb deleted.
        return {
          paths: [mainDb],
          files: [
            {
              path: mainDb,
              provider: 'opencode',
              mtimeMs: 2,
              size: 20,
              entries: [record('s-main', 1_000), record('s-preview', 2_000)],
              appended: false,
            },
          ],
          sources: [{ provider: 'opencode', label: 'OpenCode', available: true }],
          warnings: [],
        }
      },
    })

    expect((await settled(service, 'all')).totals.processedTokens).toBe(3_000)
    expect((await settled(service, 'all', true)).totals.processedTokens).toBe(3_000)
  })
})
