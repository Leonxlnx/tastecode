import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OPENCODE_USAGE_HISTORY, readOpenCodeUsageHistory } from './usage-history.js'

describe('OpenCode usage history source', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('uses the given data directory, then OPENCODE_DATA_DIR, then the XDG data home', () => {
    const account = path.join(os.tmpdir(), 'opencode-account')
    vi.stubEnv('OPENCODE_DATA_DIR', path.join(os.tmpdir(), 'opencode-data'))
    vi.stubEnv('XDG_DATA_HOME', path.join(os.tmpdir(), 'xdg'))
    expect(OPENCODE_USAGE_HISTORY.root(account)).toBe(account)
    expect(OPENCODE_USAGE_HISTORY.root()).toBe(path.join(os.tmpdir(), 'opencode-data'))

    vi.stubEnv('OPENCODE_DATA_DIR', undefined)
    expect(OPENCODE_USAGE_HISTORY.root()).toBe(path.join(os.tmpdir(), 'xdg', 'opencode'))

    vi.stubEnv('XDG_DATA_HOME', undefined)
    expect(OPENCODE_USAGE_HISTORY.root()).toBe(
      path.join(os.homedir(), '.local', 'share', 'opencode'),
    )
  })

  it('lists only OpenCode databases and folds the WAL into their fingerprint', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-opencode-data-'))
    try {
      writeFileSync(path.join(directory, 'opencode.db'), '')
      writeFileSync(path.join(directory, 'opencode.db-wal'), 'appended')
      writeFileSync(path.join(directory, 'opencode-dev.db'), 'db')
      writeFileSync(path.join(directory, 'other.db'), 'db')
      writeFileSync(path.join(directory, 'opencode.txt'), 'text')
      mkdirSync(path.join(directory, 'opencode-folder.db'))

      const archive = await OPENCODE_USAGE_HISTORY.discover(directory)
      expect(archive.available).toBe(true)
      expect(
        archive.files
          .map((file) => [path.basename(file.path), file.size, file.read])
          .sort(([left], [right]) => String(left).localeCompare(String(right))),
      ).toEqual([
        ['opencode-dev.db', 2, readOpenCodeUsageHistory],
        ['opencode.db', 8, readOpenCodeUsageHistory],
      ])
      await expect(
        OPENCODE_USAGE_HISTORY.discover(path.join(directory, 'missing')),
      ).rejects.toThrow()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('OpenCode local usage history', () => {
  it('reads only assistant accounting fields and groups messages by session and model', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-opencode-usage-'))
    const file = path.join(directory, 'opencode.db')
    const database = new DatabaseSync(file)
    try {
      // Test rows need no durability; a synced commit per insert took seconds on a busy
      // windows-latest runner and ran this test past its time limit.
      database.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF')
      database.exec(
        `CREATE TABLE message (
           id TEXT PRIMARY KEY,
           session_id TEXT NOT NULL,
           time_created INTEGER NOT NULL,
           data TEXT NOT NULL
         )`,
      )
      const insert = database.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
      insert.run('one', 'session-1', Date.parse('2026-08-08T12:00:00Z'), message(0.02))
      insert.run('two', 'session-1', Date.parse('2026-08-08T12:05:00Z'), message(0.03))
      insert.run(
        'user',
        'session-1',
        Date.parse('2026-08-08T12:06:00Z'),
        JSON.stringify({ role: 'user', content: 'never read by the scanner' }),
      )
    } finally {
      database.close()
    }

    try {
      await expect(readOpenCodeUsageHistory(file)).resolves.toEqual([
        {
          date: '2026-08-08',
          model: 'openrouter/model-1',
          sessionId: 'session-1',
          longContext: false,
          tokens: {
            uncachedInputTokens: 20,
            cachedInputTokens: 6,
            cacheWrite5mInputTokens: 4,
            cacheWrite1hInputTokens: 0,
            outputTokens: 14,
            reasoningTokens: 4,
            providerReportedCostUsd: 0.05,
          },
        },
      ])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('reads what OpenCode 2.x writes, with and without the older table', async () => {
    const day = Date.parse('2026-12-08T12:00:00Z')
    await withRoot(async (root) => {
      const file = path.join(root, 'opencode.db')
      const database = open(file)
      try {
        createCurrent(database)
        const insert = database.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
        insert.run('msg-1', 'session-2', 'assistant', 1, day, currentMessage(0.02))
        insert.run('msg-2', 'session-2', 'user', 2, day, '{"text":"never read"}')
        insert.run('msg-3', 'session-2', 'compaction', 3, day, currentMessage(0.01))
        insert.run('msg-4', 'session-2', 'assistant', 4, day, '{"content":[]}')
      } finally {
        database.close()
      }
      expect(await costs(file)).toEqual([['session-2', 'openrouter/model-2', 0.03]])

      // The same file after an upgrade: the old replies are in both tables under one id, except
      // the summary 2.x keeps without its usage.
      const upgraded = open(file)
      try {
        createLegacy(upgraded)
        const insert = upgraded.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
        insert.run('msg-1', 'session-2', day, message(0.02))
        insert.run('msg-summary', 'session-1', day, message(0.5))
      } finally {
        upgraded.close()
      }
      expect(await costs(file)).toEqual([
        ['session-2', 'openrouter/model-2', 0.03],
        ['session-1', 'openrouter/model-1', 0.5],
      ])
    })
  })

  it('counts a chat copied out of the preview database once', async () => {
    const day = Date.parse('2026-12-08T12:00:00Z')
    await withRoot(async (root) => {
      const preview = path.join(root, 'opencode-next.db')
      const fill = (file: string, ids: string[]) => {
        const database = open(file)
        try {
          createCurrent(database)
          const insert = database.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
          for (const [seq, id] of ids.entries())
            insert.run(id, 'session-3', 'assistant', seq, day, currentMessage(0.02))
        } finally {
          database.close()
        }
      }
      fill(preview, ['msg-1', 'msg-2'])
      expect(await costs(preview)).toEqual([['session-3', 'openrouter/model-2', 0.04]])

      const before = (await OPENCODE_USAGE_HISTORY.discover(root)).files[0]
      fill(path.join(root, 'opencode.db'), ['msg-1'])
      expect(await costs(preview)).toEqual([['session-3', 'openrouter/model-2', 0.02]])
      // The copy marks the preview file as changed, so it is read again.
      const after = (await OPENCODE_USAGE_HISTORY.discover(root)).files.find(
        (file) => file.path === preview,
      )
      expect(after?.size).toBeGreaterThan(before!.size)
    })
  })
})

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-opencode-usage-'))
  try {
    await run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function open(file: string): DatabaseSync {
  const database = new DatabaseSync(file)
  database.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF')
  return database
}

function createLegacy(database: DatabaseSync): void {
  database.exec(
    `CREATE TABLE message (
       id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
       data TEXT NOT NULL)`,
  )
}

/** The columns of OpenCode 2.x's table that the history reader uses too. */
function createCurrent(database: DatabaseSync): void {
  database.exec(
    `CREATE TABLE session_message (
       id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
       time_created INTEGER NOT NULL, data TEXT NOT NULL)`,
  )
}

async function costs(file: string) {
  return (await readOpenCodeUsageHistory(file)).map((record) => [
    record.sessionId,
    record.model,
    Number(record.tokens.providerReportedCostUsd.toFixed(4)),
  ])
}

/** A reply as 2.x saves it: the model is an object and the kind is a column of the row. */
function currentMessage(cost: number): string {
  return JSON.stringify({
    agent: 'build',
    model: { id: 'model-2', providerID: 'openrouter' },
    content: [],
    cost,
    tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 2 } },
  })
}

function message(cost: number): string {
  return JSON.stringify({
    role: 'assistant',
    providerID: 'openrouter',
    modelID: 'model-1',
    cost,
    tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 2 } },
  })
}
