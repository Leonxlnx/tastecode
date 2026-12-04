import type { DomainEvent } from '@harness/contracts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

const stores: Store[] = []
const roots: string[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-store-persistence-'))
  roots.push(root)
  const location = path.join(root, 'tastecode.db')
  const store = new Store(location)
  stores.push(store)
  store.addProject(root)
  store.addThread({ id: 'thread', projectPath: root, provider: 'codex', title: 'Saved' })
  return { store, root, location }
}

const message = (text: string, createdAt = 1): DomainEvent => ({
  type: 'item.completed',
  item: {
    id: text,
    turnId: 'turn',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    text,
    createdAt,
  },
})

describe('opening a database without room for new indexes', () => {
  function missingIndexes(indexes: string[]) {
    const { store, location } = setup()
    store.append('thread', message('saved reply'))
    store.close()
    stores.splice(stores.indexOf(store), 1)
    const raw = new DatabaseSync(location)
    try {
      for (const index of indexes) raw.exec(`DROP INDEX ${index}`)
      raw.exec('VACUUM')
    } finally {
      raw.close()
    }
    return location
  }

  function withPageLimit(location: string, check: (opened: Store, db: DatabaseSync) => void) {
    // max_page_count belongs to a connection. Set it before the Store's first startup SQL.
    const exec = DatabaseSync.prototype.exec
    const limit = vi.spyOn(DatabaseSync.prototype, 'exec')
    limit.mockImplementation(function (this: DatabaseSync, sql: string) {
      if (limit.mock.calls.length === 1) {
        const pages = this.prepare('PRAGMA page_count').get()!.page_count
        exec.call(this, `PRAGMA max_page_count = ${pages}`)
      }
      return exec.call(this, sql)
    })
    let opened: Store | undefined
    try {
      opened = new Store(location)
      check(opened, limit.mock.contexts[0] as DatabaseSync)
    } finally {
      const db = limit.mock.contexts[0] as DatabaseSync | undefined
      limit.mockRestore()
      if (opened) opened.close()
      else db?.close()
    }
  }

  it('opens saved chats without optional indexes and retries them on the next start', () => {
    const missing = [
      'recovery_lifecycles_started_seq',
      'threads_due_snooze',
      'subagent_runs_by_thread',
    ]
    const location = missingIndexes(missing)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const exists = (db: DatabaseSync, name: string) =>
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = ?").get(name) !==
      undefined
    try {
      withPageLimit(location, (opened, db) => {
        expect(opened.history('thread').map(({ event }) => event)).toEqual([message('saved reply')])
        for (const name of missing) expect(exists(db, name)).toBe(false)
        expect(warn).toHaveBeenCalledTimes(1)
      })
      const reopened = new Store(location)
      stores.push(reopened)
      const inspect = new DatabaseSync(location)
      try {
        for (const name of missing) expect(exists(inspect, name)).toBe(true)
        expect(warn).toHaveBeenCalledTimes(1)
      } finally {
        inspect.close()
      }
    } finally {
      warn.mockRestore()
    }
  })

  it('requires the unique queued submission index even when the database cannot grow', () => {
    const location = missingIndexes(['queued_turn_submission_id'])
    expect(() => withPageLimit(location, () => {})).toThrow(
      expect.objectContaining({ errcode: 13 }),
    )
  })
})

describe('durable history ownership', () => {
  it('retains distinct direct API connection identities after reopening and sidebar projection', () => {
    const { store, root, location } = setup()
    for (const connectionId of ['first', 'second']) {
      store.addThread({
        id: connectionId,
        projectPath: root,
        provider: 'api',
        connectionId,
        title: connectionId,
      })
    }
    const reopened = new Store(location)
    stores.push(reopened)
    for (const connectionId of ['first', 'second']) {
      expect(reopened.thread(connectionId)).toMatchObject({ provider: 'api', connectionId })
      expect(reopened.sidebarThreads().find((thread) => thread.id === connectionId)).toMatchObject({
        connectionId,
      })
    }
    expect(reopened.thread('thread')?.connectionId).toBeUndefined()
  })

  it("remembers where a continued chat's earlier uncommitted changes went", () => {
    const { store, root, location } = setup()
    for (const continuedChanges of ['carried', 'kept'] as const) {
      store.addThread({
        id: continuedChanges,
        projectPath: root,
        provider: 'codex',
        title: 'Continued',
        continuedFrom: 'thread',
        continuedChanges,
      })
    }
    const reopened = new Store(location)
    stores.push(reopened)

    expect(reopened.thread('carried')?.continuedChanges).toBe('carried')
    expect(reopened.thread('kept')?.continuedChanges).toBe('kept')
    expect(reopened.thread('thread')?.continuedChanges).toBeUndefined()
  })

  it('keeps nightly usage history available through the indexed event log', () => {
    const { store, root, location } = setup()
    store.addThread({
      id: 'api',
      projectPath: root,
      provider: 'api',
      connectionId: 'first',
      title: 'API',
    })
    store.append('thread', message('ordinary message'))
    store.append('thread', {
      type: 'usage.updated',
      usage: {
        inputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 20,
        reasoningTokens: 0,
        totalTokens: 30,
      },
    })
    store.append('api', {
      type: 'usage.updated',
      usage: {
        inputTokens: 30,
        cachedInputTokens: 0,
        outputTokens: 40,
        reasoningTokens: 0,
        totalTokens: 70,
      },
    })
    const reopened = new Store(location)
    stores.push(reopened)
    expect(
      reopened
        .usageEvents()
        .map(({ threadId, provider, usage }) => ({ threadId, provider, usage })),
    ).toEqual([
      {
        threadId: 'api',
        provider: 'api',
        usage: {
          inputTokens: 30,
          cachedInputTokens: 0,
          outputTokens: 40,
          reasoningTokens: 0,
          totalTokens: 70,
        },
      },
      {
        threadId: 'thread',
        provider: 'codex',
        usage: {
          inputTokens: 10,
          cachedInputTokens: 0,
          outputTokens: 20,
          reasoningTokens: 0,
          totalTokens: 30,
        },
      },
    ])
  })

  it.each(['before', 'between'])(
    'fills search pages after removing a project %s page requests',
    (when) => {
      const { store, root } = setup()
      const removed = path.join(root, 'removed')
      store.addProject(removed)
      store.addThread({ id: 'removed', projectPath: removed, provider: 'codex', title: 'Removed' })
      for (let index = 0; index < 12; index += 1) {
        store.append(index % 3 === 0 ? 'thread' : 'removed', message('needle', index))
      }
      if (when === 'before') store.removeProject(removed)
      const first = store.searchSessions({ query: 'needle', limit: 2 })
      if (when === 'between') store.removeProject(removed)
      const results = [...first.results]
      let cursor = first.nextCursor
      while (cursor) {
        const page = store.searchSessions({ query: 'needle', limit: 2, cursor })
        expect(page.results.length).toBeGreaterThan(0)
        results.push(...page.results)
        cursor = page.nextCursor
      }
      expect(results.filter((result) => result.threadId === 'thread')).toHaveLength(4)
      expect(new Set(results.map((result) => result.resultId)).size).toBe(results.length)
    },
  )

  it('restores imported membership without reviving retired branches or localizing imports', () => {
    const { store, root, location } = setup()
    store.saveProviderHistory('codex', 'thread', {
      id: 'native',
      workspacePath: root,
      title: 'Native',
      createdAt: 1,
      updatedAt: 2,
      revision: 'latest',
    })
    store.append('thread', message('local'))
    const seq = store.lastSeq('thread')
    store.mergeProviderHistory('thread', 'old', [{ key: 'old', event: message('retired') }])
    store.mergeProviderHistory('thread', 'latest', [{ key: 'new', event: message('visible') }])
    const before = store.history('thread')
    const token = store.saveRestoreUndo('thread', seq, 'a'.repeat(40))
    store.applyRestoreUndo('thread', token)
    expect(store.history('thread')).toEqual(before)
    expect(store.localHistory('thread').map(({ event }) => event)).toEqual([message('local')])
    expect(store.searchSessions({ query: 'retired' }).results).toEqual([])
    expect(store.searchSessions({ query: 'visible' }).results).toHaveLength(1)
    const raw = new DatabaseSync(location)
    try {
      expect(
        raw
          .prepare('SELECT event_key, active FROM provider_history_events ORDER BY event_seq')
          .all(),
      ).toEqual([
        { event_key: 'old', active: 0 },
        { event_key: 'new', active: 1 },
      ])
    } finally {
      raw.close()
    }
  })

  it('keeps provider listing metadata across reopening, also in a database that predates it', () => {
    const { store, root, location } = setup()
    store.close()
    stores.splice(stores.indexOf(store), 1)
    // A database written before the table existed.
    const raw = new DatabaseSync(location)
    raw.exec('DROP TABLE provider_history_metadata')
    raw.close()
    const reopened = new Store(location)
    const session = {
      id: 'native',
      workspacePath: root,
      title: 'Native',
      createdAt: 1,
      updatedAt: 2,
      revision: '3:10:2:2',
      locator: path.join(root, 'native.jsonl'),
    }
    reopened.saveProviderHistoryMetadata(
      'claude-code',
      new Map([
        [session.locator, { revision: 'one', session }],
        ['empty', { revision: 'one', session: null }],
        ['gone', { revision: 'one', session: null }],
      ]),
      [],
    )
    reopened.saveProviderHistoryMetadata(
      'claude-code',
      new Map([['empty', { revision: 'two', session: null }]]),
      ['gone'],
    )
    reopened.close()
    const again = new Store(location)
    stores.push(again)
    expect(again.providerHistoryMetadata('claude-code')).toEqual(
      new Map([
        [session.locator, { revision: 'one', session }],
        ['empty', { revision: 'two', session: null }],
      ]),
    )
    expect(again.providerHistoryMetadata('codex')).toEqual(new Map())
  })

  it('archives provider import metadata and active membership before pruning', () => {
    const { store, root } = setup()
    store.saveProviderHistory('codex', 'thread', {
      id: 'native',
      workspacePath: root,
      title: 'Native',
      createdAt: 1,
      updatedAt: 2,
      revision: 'new',
    })
    store.mergeProviderHistory('thread', 'old', [{ key: 'old', event: message('retired') }])
    store.mergeProviderHistory('thread', 'new', [{ key: 'new', event: message('visible') }])
    store.closeThread('thread')
    const archive = path.join(root, 'archive.ndjson')
    expect(store.pruneHistory(Date.now() + 1_000, archive)).toBe(1)
    const rows = readFileSync(archive, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(rows[0]).toMatchObject({ format: 'tastecode-history', version: 2 })
    expect(rows.filter((entry) => entry.table === 'provider_history')).toEqual([
      expect.objectContaining({
        row: expect.objectContaining({ thread_id: 'thread', loaded_revision: 'new' }),
      }),
    ])
    expect(
      rows
        .filter((entry) => entry.table === 'provider_history_events')
        .map((entry) => entry.row.active),
    ).toEqual([0, 1])
    // Provider identities remain tombstones after local deletion.
    expect(store.providerHistories()).toHaveLength(1)
  })

  it('retains checkpoints and undo tails for providers absent from this build', () => {
    const { store, root, location } = setup()
    const seq = store.append('thread', message('first'))
    store.addCheckpoint({ threadId: 'thread', seq, commit: 'a'.repeat(40), label: 'first' })
    const tail = store.append('thread', message('second'))
    store.addCheckpoint({ threadId: 'thread', seq: tail, commit: 'b'.repeat(40), label: 'second' })
    store.saveRestoreUndo('thread', seq, 'c'.repeat(40))
    const raw = new DatabaseSync(location)
    try {
      raw.prepare('UPDATE threads SET provider = ? WHERE id = ?').run('nightly-only', 'thread')
    } finally {
      raw.close()
    }
    const reopened = new Store(location)
    stores.push(reopened)
    expect(reopened.checkpointReferences()).toEqual([
      {
        threadId: 'thread',
        projectPath: root,
        commits: new Set(['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)]),
      },
    ])
  })
})

describe('rebuilding derived indexes', () => {
  const retire = () => {
    const { store, location } = setup()
    store.mergeProviderHistory('thread', 'old', [{ key: 'old', event: message('retiredword') }])
    store.mergeProviderHistory('thread', 'new', [{ key: 'new', event: message('visibleword') }])
    store.append('thread', message('localword'))
    store.close()
    stores.splice(stores.indexOf(store), 1)
    const raw = new DatabaseSync(location)
    try {
      raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('session_search_v2')
    } finally {
      raw.close()
    }
    return location
  }

  /** Spies on the rebuild while a store opens: temp tables built and plans of its batch reads. */
  function openWatched(location: string) {
    const plans: string[] = []
    const staged: string[] = []
    const prepare = DatabaseSync.prototype.prepare
    const exec = DatabaseSync.prototype.exec
    const prepares = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: InstanceType<typeof DatabaseSync>,
      sql: string,
    ) {
      // The rebuild's batch reads; the history index catch-up also reads `seq > ?`.
      if (/FROM events\s+WHERE seq > \?\s+AND json_extract/.test(sql)) {
        const rows = prepare.call(this, `EXPLAIN QUERY PLAN ${sql}`).all() as Array<{
          detail: string
        }>
        plans.push(rows.map((row) => row.detail).join('\n'))
      }
      return prepare.call(this, sql)
    })
    const execs = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: InstanceType<typeof DatabaseSync>,
      sql: string,
    ) {
      if (/CREATE TEMP TABLE/.test(sql)) staged.push(sql)
      return exec.call(this, sql)
    })
    let opened: Store
    try {
      opened = new Store(location)
    } finally {
      prepares.mockRestore()
      execs.mockRestore()
    }
    stores.push(opened)
    return { opened, plans, staged }
  }

  /** More usage events than one batch holds; every third one a retired imported copy. */
  function manyUsageEvents(extraRetired: Array<string | number> = []) {
    const { store, location } = setup()
    store.close()
    stores.splice(stores.indexOf(store), 1)
    const raw = new DatabaseSync(location)
    const kept: number[] = []
    try {
      raw.exec('PRAGMA foreign_keys = OFF')
      raw.exec('BEGIN')
      const event = raw.prepare(
        `INSERT INTO events (thread_id, at, payload) VALUES ('thread', ?, ?)`,
      )
      const link = raw.prepare(
        `INSERT INTO provider_history_events (thread_id, event_key, event_seq, active)
         VALUES ('thread', ?, ?, ?)`,
      )
      for (let n = 0; n < 12_000; n += 1) {
        const usage = { inputTokens: n, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0 }
        const payload = JSON.stringify({
          type: 'usage.updated',
          usage: { ...usage, totalTokens: n + 1 },
        })
        const seq = Number(event.run(n + 1, payload).lastInsertRowid)
        if (n % 3 === 0) link.run(`retired-${n}`, seq, 0)
        else kept.push(seq)
      }
      for (const key of extraRetired) link.run(`malformed-${key}`, key, 0)
      raw.exec('COMMIT')
      raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('usage_events_v1')
    } finally {
      raw.close()
    }
    const indexed = () => {
      const db = new DatabaseSync(location)
      try {
        const rows = db.prepare('SELECT event_seq FROM usage_events ORDER BY event_seq').all()
        const marker = db
          .prepare(`SELECT 1 FROM schema_migrations WHERE name = 'usage_events_v1'`)
          .get()
        return { seqs: rows.map((row) => Number(row.event_seq)), marker: marker !== undefined }
      } finally {
        db.close()
      }
    }
    return { location, kept, indexed }
  }

  it('reads a rebuild that fits one batch without staging retired events', () => {
    const { opened, plans, staged } = openWatched(retire())
    expect(staged).toEqual([])
    expect(plans).toHaveLength(1)
    const found = (query: string) => opened.searchSessions({ query }).results.length
    expect([found('retiredword'), found('visibleword'), found('localword')]).toEqual([0, 1, 1])
  })

  it('stages retired events once when the rebuild needs more batches', () => {
    const { location, kept, indexed } = manyUsageEvents()
    const { plans, staged } = openWatched(location)
    expect(staged).toHaveLength(1)
    // The first batch reads like before; the batches after it use the staged copy.
    expect(plans).toHaveLength(2)
    expect(plans[0]).toMatch(/provider_history_events/)
    expect(plans[1]).not.toMatch(/provider_history_events/)
    expect(indexed()).toEqual({ seqs: kept, marker: true })
  })

  it('rebuilds past a retired mapping whose key is not an event number', () => {
    const { location, kept, indexed } = manyUsageEvents(['unlinked', 2.5])
    openWatched(location)
    expect(indexed()).toEqual({ seqs: kept, marker: true })
  })
})
