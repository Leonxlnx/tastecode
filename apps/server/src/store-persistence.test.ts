import type { DomainEvent } from '@harness/contracts'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CleanUpThread } from './clean-up-thread.js'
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

  it('restores imported membership without reviving retired branches or localizing imports', async () => {
    const { store, root, location } = setup()
    store.saveProviderHistory('codex', 'thread', {
      id: 'native',
      workspacePath: root,
      title: 'Native',
      createdAt: 1,
      updatedAt: 2,
      revision: 'latest',
    })
    const own: DomainEvent = { type: 'turn.completed', turnId: 'turn', status: 'completed' }
    store.append('thread', message('local'))
    store.append('thread', own)
    const seq = store.lastSeq('thread')
    store.mergeProviderHistory('thread', 'old', [{ key: 'old', event: message('retired') }])
    store.mergeProviderHistory('thread', 'latest', [{ key: 'new', event: message('visible') }])
    const before = store.history('thread')
    const token = store.saveRestoreUndo('thread', seq, 'a'.repeat(40))
    store.applyRestoreUndo('thread', token)
    expect(store.history('thread')).toEqual(before)
    expect((await store.localHistory('thread')).map(({ event }) => event)).toEqual([own])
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

  describe('retiring a changed imported entry', () => {
    function imported(store: Store, root: string) {
      store.saveProviderHistory('codex', 'thread', {
        id: 'native',
        workspacePath: root,
        title: 'Native',
        createdAt: 1,
        updatedAt: 2,
        revision: 'r0',
      })
      const merge = (revision: string, entries: Array<[string, string]>) =>
        store.mergeProviderHistory(
          'thread',
          revision,
          entries.map(([key, text]) => ({ key, event: message(text) })),
        )
      return merge
    }
    const links = (location: string) => {
      const raw = new DatabaseSync(location)
      try {
        return raw
          .prepare('SELECT event_key, event_seq, active FROM provider_history_events ORDER BY 2')
          .all()
          .map(({ event_key, active }) => `${String(event_key)}:${String(active)}`)
      } finally {
        raw.close()
      }
    }

    it('stores each entry once, however often reads take it out and bring it back', () => {
      // One Codex chat read twenty times held 482,000 replaced rows (2.4 GB), and the
      // next read loaded all of them into memory at once: the server ran out of it.
      const { store, root, location } = setup()
      const merge = imported(store, root)
      const all = Array.from({ length: 40 }, (_, index): [string, string] => [
        `k${index}`,
        `text${index}`,
      ])
      for (let read = 0; read < 6; read += 1) {
        merge(`full${read}`, all)
        merge(`part${read}`, all.slice(30))
      }
      const counts = () => {
        const raw = new DatabaseSync(location)
        try {
          const count = (sql: string) => Number(Object.values(raw.prepare(sql).get() ?? {})[0])
          return {
            stored: count("SELECT COUNT(*) FROM events WHERE thread_id = 'thread'"),
            linked: count('SELECT COUNT(*) FROM provider_history_events'),
            searchable: count('SELECT COUNT(*) FROM session_search'),
          }
        } finally {
          raw.close()
        }
      }
      // What the provider no longer has is hidden, and stored in case its file was cut short.
      expect(counts()).toEqual({ stored: 40, linked: 40, searchable: 10 })
      const shown = () => store.history('thread').map(({ event }) => event)
      expect(shown()).toEqual(all.slice(30).map(([, text]) => message(text)))
      merge('full again', all)
      expect(counts()).toEqual({ stored: 40, linked: 40, searchable: 40 })
      expect(shown()).toEqual(all.map(([, text]) => message(text)))
    })

    it('compares entries without reading the rows older builds kept', () => {
      const { store, root } = setup()
      const merge = imported(store, root)
      merge('r1', [['a', 'a1']])
      const probe = new DatabaseSync(':memory:')
      const prototype = Object.getPrototypeOf(probe.prepare('SELECT 1')) as {
        iterate: (...args: unknown[]) => unknown
        all: (...args: unknown[]) => unknown
      }
      probe.close()
      const reads = [vi.spyOn(prototype, 'iterate'), vi.spyOn(prototype, 'all')]
      let sources: string[]
      try {
        merge('r2', [['a', 'a1']])
        sources = reads.flatMap((read) =>
          read.mock.contexts.map((context) => (context as { sourceSQL: string }).sourceSQL),
        )
      } finally {
        for (const read of reads) read.mockRestore()
      }
      const links = sources.filter((sql) => sql.includes('provider_history_events'))
      expect(links).toHaveLength(1)
      expect(links[0]).toContain('active = 1')
      expect(links[0]).not.toContain('payload')
    })

    /** An older build kept every replaced version of an entry, marked inactive. */
    function replacedRows(location: string, texts: readonly string[]) {
      const raw = new DatabaseSync(location)
      try {
        for (const text of texts) {
          const seq = raw
            .prepare("INSERT INTO events (thread_id, at, payload) VALUES ('thread', 1, ?)")
            .run(JSON.stringify(message(text))).lastInsertRowid
          raw
            .prepare("INSERT INTO history_state_events VALUES ('thread', 'turn.completed', ?)")
            .run(seq)
          raw.prepare("INSERT INTO history_runs VALUES ('thread', ?, 'import:a', 3, 1)").run(seq)
          raw
            .prepare(
              "INSERT INTO provider_history_events (thread_id, event_key, event_seq, active) VALUES ('thread', 'a', ?, 0)",
            )
            .run(seq)
        }
        // The current version was stored last.
        const link = raw
          .prepare("SELECT event_seq FROM provider_history_events WHERE event_key = 'a' AND active")
          .get()!.event_seq!
        const seq = raw
          .prepare(
            'INSERT INTO events (thread_id, at, payload) SELECT thread_id, at, payload FROM events WHERE seq = ?',
          )
          .run(link).lastInsertRowid
        raw
          .prepare('UPDATE provider_history_events SET event_seq = ? WHERE event_seq = ?')
          .run(seq, link)
        raw.prepare('DELETE FROM events WHERE seq = ?').run(link)
      } finally {
        raw.close()
      }
    }

    it('removes rows an older build kept, and leaves current ones', async () => {
      const { store, root, location } = setup()
      const merge = imported(store, root)
      merge('r1', [
        ['a', 'current'],
        ['b', 'also current'],
      ])
      replacedRows(
        location,
        Array.from({ length: 25 }, (_, index) => `replaced ${index}`),
      )
      expect(await store.removeReplacedImports()).toBe(25)
      expect(await store.removeReplacedImports()).toBe(0)
      expect(links(location)).toEqual(['b:1', 'a:1'])
      const raw = new DatabaseSync(location)
      expect(raw.prepare('SELECT count(*) AS rows FROM history_state_events').get()).toEqual({
        rows: 0,
      })
      const ends = raw.prepare('SELECT count(*) AS rows FROM history_runs WHERE kind = 3').get()
      expect(ends).toEqual({ rows: 0 })
      raw.close()
      expect(store.history('thread').map(({ event }) => event)).toEqual([
        message('also current'),
        message('current'),
      ])
    })

    it('keeps a hidden entry without a newer version', async () => {
      const { store, root, location } = setup()
      const merge = imported(store, root)
      merge('r1', [
        ['gone', 'only copy'],
        ['a', 'current'],
      ])
      merge('r2', [['a', 'current']])
      replacedRows(location, ['replaced'])
      expect(await store.removeReplacedImports()).toBe(1)
      expect(links(location)).toEqual(['gone:0', 'a:1'])
    })

    it('keeps the newest version left when a restore takes the newer ones away meanwhile', async () => {
      const { store, root, location } = setup()
      imported(store, root)('r1', [['a', 'current']])
      replacedRows(
        location,
        Array.from({ length: 30 }, (_, index) => `replaced ${index}`),
      )
      const inspect = new DatabaseSync(location)
      const stored = () =>
        inspect
          .prepare("SELECT seq, json_extract(payload, '$.item.text') AS text FROM events")
          .all()
      const { seq } = stored().find(({ text }) => text === 'replaced 9')!
      // One row a step, so that the restore comes between two of them.
      let clock = 0
      const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5))
      const thread = vi.spyOn(CleanUpThread.prototype, 'step').mockResolvedValue(undefined)
      try {
        let restored = false
        await store.removeReplacedImports(async () => {
          if (restored) return
          restored = true
          expect(stored().length).toBeGreaterThan(20)
          store.saveRestoreUndo('thread', Number(seq), 'a'.repeat(40))
        })
        expect(restored).toBe(true)
        expect(stored().map(({ text }) => text)).toEqual(['replaced 9'])
      } finally {
        now.mockRestore()
        thread.mockRestore()
        inspect.close()
      }
      expect(links(location)).toEqual(['a:0'])
    })

    it('answers others between two rows while each takes long to remove', async () => {
      const { store, root, location } = setup()
      imported(store, root)('r1', [['a', 'current']])
      replacedRows(location, Array<string>(30).fill('x'.repeat(200_000)))
      // A slow disk: every look at the clock finds that five more milliseconds went by. A
      // hundred rows were one transaction, which held a loaded computer for up to 10 s.
      let clock = 0
      const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5))
      const thread = vi.spyOn(CleanUpThread.prototype, 'step').mockResolvedValue(undefined)
      let pauses = 0
      try {
        const removed = await store.removeReplacedImports(async () => {
          pauses += 1
          // A quit in between leaves the rest to the next start.
          if (pauses === 12) store.close()
        })
        expect(removed).toBeLessThanOrEqual(24)
        expect(links(location)).toHaveLength(31 - removed)
      } finally {
        now.mockRestore()
        thread.mockRestore()
      }
      stores.splice(stores.indexOf(store), 1)
      const next = new Store(location)
      stores.push(next)
      expect(await next.removeReplacedImports()).toBeGreaterThan(5)
      expect(links(location)).toEqual(['a:1'])
    })

    it('gives space back only once most of a large file is unused', async () => {
      const { store, root, location } = setup()
      const merge = imported(store, root)
      // Words, as in a real message: the search index keeps one word of 4,000 letters whole.
      const filler = 'one step '.repeat(450)
      merge(
        'r1',
        Array.from({ length: 200 }, (_, index): [string, string] => [`k${index}`, filler + index]),
      )
      expect(store.reclaimUnusedSpace(64 * 1024)).toBe(false)
      const short = Array.from({ length: 199 }, (_, index) => `short ${index + 1}`)
      merge('r2', [
        ['k0', filler + 0],
        ...short.map((text, index): [string, string] => [`k${index + 1}`, text]),
      ])
      expect(store.reclaimUnusedSpace()).toBe(false)
      // Too much kept: the rewrite would hold the start up for too long.
      expect(store.reclaimUnusedSpace(64 * 1024, 1024)).toBe(false)
      const before = statSync(location).size
      expect(store.reclaimUnusedSpace(64 * 1024)).toBe(true)
      expect(statSync(location).size).toBeLessThan(before / 2)
      expect(store.history('thread').map(({ event }) => event)).toEqual(
        [filler + 0, ...short].map((text) => message(text)),
      )
    })
    it('cuts the write-ahead log back after one large write', () => {
      const { store, location } = setup()
      const large = new DatabaseSync(location)
      try {
        large.exec('PRAGMA wal_autocheckpoint = 0')
        large.exec('CREATE TABLE large (bytes BLOB)')
        large.exec(`INSERT INTO large VALUES (zeroblob(${80 * 1024 * 1024}))`)
        large.exec('DROP TABLE large')
      } finally {
        large.close()
      }
      expect(statSync(`${location}-wal`).size).toBeGreaterThan(80 * 1024 * 1024)
      // The first copies the log into the database, the second begins it anew.
      store.append('thread', message('first'))
      store.append('thread', message('second'))
      expect(statSync(`${location}-wal`).size).toBeLessThanOrEqual(64 * 1024 * 1024)
      expect(store.history('thread').map(({ event }) => event)).toEqual([
        message('first'),
        message('second'),
      ])
    })
    it('retires every active link of a changed key, not only its newest', () => {
      // Writes keep one active link per key; a database that has two anyway
      // must not keep the older one showing next to the change.
      const { store, root, location } = setup()
      const merge = imported(store, root)
      merge('r1', [['a', 'a1']])
      const raw = new DatabaseSync(location)
      try {
        const seq = raw
          .prepare("INSERT INTO events (thread_id, at, payload) VALUES ('thread', 1, ?)")
          .run(JSON.stringify(message('a duplicate'))).lastInsertRowid
        raw
          .prepare(
            "INSERT INTO provider_history_events (thread_id, event_key, event_seq) VALUES ('thread', 'a', ?)",
          )
          .run(seq)
      } finally {
        raw.close()
      }
      expect(merge('r2', [['a', 'a2']])).toBe(true)
      expect(links(location)).toEqual(['a:1'])
      expect(store.history('thread').map(({ event }) => event)).toEqual([message('a2')])
    })

    it('drops the key index an earlier build of this change created', () => {
      // A secondary index costs disk for every imported link; a database that
      // got it from a build of this branch gives that space back on the next open.
      const { store, root, location } = setup()
      imported(store, root)('r1', [['a', 'a1']])
      store.close()
      stores.splice(stores.indexOf(store), 1)
      const indexed = new DatabaseSync(location)
      try {
        indexed.exec(
          'CREATE INDEX IF NOT EXISTS provider_history_events_by_key ON provider_history_events (event_key, thread_id)',
        )
      } finally {
        indexed.close()
      }
      const reopened = new Store(location)
      stores.push(reopened)
      expect(reopened.history('thread').map(({ event }) => event)).toEqual([message('a1')])
      const inspect = new DatabaseSync(location)
      try {
        expect(
          inspect
            .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = ?")
            .get('provider_history_events_by_key'),
        ).toBeUndefined()
      } finally {
        inspect.close()
      }
    })

    it('keeps the same active links through revisions, repeats, retirement and return', () => {
      const { store, root, location } = setup()
      const merge = imported(store, root)
      expect(
        merge('r1', [
          ['a', 'a1'],
          ['b', 'b1'],
          ['c', 'c1'],
        ]),
      ).toBe(true)
      // The same entries again change nothing.
      expect(
        merge('r1', [
          ['a', 'a1'],
          ['b', 'b1'],
          ['c', 'c1'],
        ]),
      ).toBe(false)
      // a revised twice across refreshes, b dropped, c unchanged.
      expect(
        merge('r2', [
          ['a', 'a2'],
          ['c', 'c1'],
        ]),
      ).toBe(true)
      expect(
        merge('r3', [
          ['a', 'a3'],
          ['c', 'c1'],
        ]),
      ).toBe(true)
      // b comes back; one input names c twice with different content.
      expect(
        merge('r4', [
          ['a', 'a3'],
          ['b', 'b2'],
          ['c', 'c2'],
          ['c', 'c3'],
        ]),
      ).toBe(true)
      expect(links(location)).toEqual(['a:1', 'b:1', 'c:1'])
      expect(store.history('thread').map(({ event }) => event)).toEqual([
        message('a3'),
        message('b2'),
        message('c3'),
      ])
    })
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

  it('reads usage indexed before usage rows named their provider', () => {
    const { store, location } = setup()
    store.append('thread', {
      type: 'usage.updated',
      usage: {
        inputTokens: 5,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 5,
      },
    })
    store.close()
    stores.splice(stores.indexOf(store), 1)
    // An older build's table: the row names no provider or account.
    const raw = new DatabaseSync(location)
    try {
      raw.exec('UPDATE usage_events SET provider = NULL, account_id = NULL')
    } finally {
      raw.close()
    }
    const reopened = new Store(location)
    stores.push(reopened)
    expect(reopened.usageEvents()).toMatchObject([{ provider: 'codex', usage: { totalTokens: 5 } }])
    reopened.append('thread', {
      type: 'usage.updated',
      usage: {
        inputTokens: 6,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 6,
      },
    })
    expect(reopened.usageEvents()).toHaveLength(2)
  })

  it('keeps the provider a usage row recorded when the usage index is rebuilt', () => {
    const { store, location } = setup()
    store.append('thread', {
      type: 'usage.updated',
      usage: {
        inputTokens: 5,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 5,
      },
    })
    store.close()
    stores.splice(stores.indexOf(store), 1)
    // The chat moved to another provider since; then the derived usage index is rebuilt.
    const raw = new DatabaseSync(location)
    try {
      raw.exec(`UPDATE threads SET provider = 'claude-code'`)
      raw.exec(`DELETE FROM schema_migrations WHERE name = 'usage_events_v1'`)
    } finally {
      raw.close()
    }
    const reopened = new Store(location)
    stores.push(reopened)
    expect(reopened.usageEvents()).toMatchObject([{ provider: 'codex', usage: { totalTokens: 5 } }])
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

  it("archives a pruned chat's sub-agent runs before deleting them", () => {
    const { store, root } = setup()
    // A declined run never started a chat; its full task is only in this row.
    store.subagents.add({
      itemId: 'declined-run',
      parentThreadId: 'thread',
      shortId: 'a1',
      turnId: 'turn',
      provider: 'codex',
      task: 'The whole task, which the transcript card shortens',
      state: 'declined',
      snapshot: { id: 'a1', state: 'declined', provider: 'codex' },
      createdAt: 1,
    } as Parameters<typeof store.subagents.add>[0])
    store.closeThread('thread')
    const archive = path.join(root, 'archive.ndjson')
    expect(store.pruneHistory(Date.now() + 1_000, archive)).toBe(1)

    const runs = readFileSync(archive, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.table === 'subagent_runs')
    expect(runs).toEqual([
      expect.objectContaining({
        row: expect.objectContaining({
          item_id: 'declined-run',
          task: 'The whole task, which the transcript card shortens',
        }),
      }),
    ])
    expect(store.subagents.get('declined-run')).toBeUndefined()
  })

  it("keeps a pruned chat's provider session out of provider history", () => {
    const { store, root } = setup()
    store.addThread({
      id: 'grok-chat',
      projectPath: root,
      provider: 'grok',
      title: 'Pruned',
      providerSessionId: 'native-session',
    } as Parameters<typeof store.addThread>[0])
    store.closeThread('grok-chat')
    expect(store.pruneHistory(Date.now() + 1_000, path.join(root, 'archive.ndjson'))).toBe(1)

    expect(store.leftProviderSessions('grok')).toEqual(['native-session'])
    expect(store.leftProviderSessions('codex')).toEqual([])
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

  it('collects checkpoint references without reading saved undo event tails', () => {
    const { store, root } = setup()
    const seq = store.append('thread', message('first'))
    store.addCheckpoint({ threadId: 'thread', seq, commit: 'a'.repeat(40), label: 'first' })
    store.append('thread', message('x'.repeat(64 * 1024)))
    store.saveRestoreUndo('thread', seq, 'c'.repeat(40))
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
    try {
      expect(store.checkpointReferences()).toEqual([
        {
          threadId: 'thread',
          projectPath: root,
          commits: new Set(['a'.repeat(40), 'c'.repeat(40)]),
        },
      ])
      const queries = prepare.mock.calls.map(([sql]) => sql)
      expect(queries.filter((sql) => /SELECT \*|events_json/.test(sql))).toEqual([])
    } finally {
      prepare.mockRestore()
    }
  })
})

describe('checkpoint reference order', () => {
  it('keeps saved order even when an index could cover the narrow columns', () => {
    const { store, root, location } = setup()
    const sha = (digit: string) => digit.repeat(40)
    for (const id of ['z', 'a', 'undo-z', 'undo-a'])
      store.addThread({ id, projectPath: root, provider: 'codex', title: id })
    store.addCheckpoint({ threadId: 'z', seq: 1, commit: sha('9'), label: 'z1' })
    store.addCheckpoint({ threadId: 'a', seq: 1, commit: sha('8'), label: 'a1' })
    store.addCheckpoint({ threadId: 'z', seq: 2, commit: sha('1'), label: 'z2' })
    store.addCheckpoint({ threadId: 'a', seq: 2, commit: sha('2'), label: 'a2' })
    // Undo-only references, saved z first.
    for (const [id, commit] of [
      ['undo-z', sha('7')],
      ['undo-a', sha('6')],
    ] as const) {
      const kept = store.append(id, message(`${id} kept`))
      store.append(id, message(`${id} undone`))
      store.saveRestoreUndo(id, kept, commit)
    }
    const expected = store
      .checkpointReferences()
      .map((entry) => [entry.threadId, [...entry.commits]])
    expect(expected).toEqual([
      ['z', [sha('9'), sha('1')]],
      ['a', [sha('8'), sha('2')]],
      ['undo-z', [sha('7')]],
      ['undo-a', [sha('6')]],
    ])
    store.close()
    stores.splice(stores.indexOf(store), 1)
    const raw = new DatabaseSync(location)
    try {
      raw.exec(`CREATE INDEX covering_checkpoints ON checkpoints (thread_id, commit_sha);
        CREATE INDEX covering_undos ON restore_undos (thread_id, snapshot_commit, checkpoints_json)`)
    } finally {
      raw.close()
    }
    const reopened = new Store(location)
    stores.push(reopened)
    expect(
      reopened.checkpointReferences().map((entry) => [entry.threadId, [...entry.commits]]),
    ).toEqual(expected)
  })
})

describe('keeping a chat active', () => {
  function failKeepActiveWrites(location: string) {
    const raw = new DatabaseSync(location)
    try {
      raw.exec(`CREATE TRIGGER fail_keep_active BEFORE UPDATE OF keep_active ON threads
        WHEN NEW.keep_active <> OLD.keep_active
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`)
    } finally {
      raw.close()
    }
  }

  it('leaves a settled chat settled when its keep-active write fails', () => {
    const { store, location } = setup()
    const settled = store.settleThread('thread', 'manual', 10)
    failKeepActiveWrites(location)

    expect(() => store.setThreadKeepActive('thread', true, 20)).toThrow('database or disk is full')
    expect(store.thread('thread')?.lifecycle).toEqual(settled)
    expect(store.sidebarThreads().find((thread) => thread.id === 'thread')?.lifecycle).toEqual(
      settled,
    )
    store.close()
    stores.splice(stores.indexOf(store), 1)
    const reopened = new Store(location)
    stores.push(reopened)
    expect(reopened.thread('thread')?.lifecycle).toEqual(settled)
  })

  it('wakes every earlier state and records the requested flag in the same write', () => {
    const { store, root, location } = setup()
    for (const id of ['active', 'settled', 'snoozed']) {
      store.addThread({ id, projectPath: root, provider: 'codex', title: id })
    }
    store.touchThread('active', false, 5)
    store.settleThread('settled', 'manual', 10)
    store.snoozeThread('snoozed', 100, 10)

    expect(store.setThreadKeepActive('active', true, 20)).toEqual({
      state: 'active',
      keepActive: true,
    })
    expect(store.setThreadKeepActive('settled', true, 20)).toEqual({
      state: 'active',
      keepActive: true,
      wokeAt: 20,
    })
    expect(store.setThreadKeepActive('snoozed', false, 30)).toEqual({
      state: 'active',
      keepActive: false,
      wokeAt: 30,
    })
    expect(store.setThreadKeepActive('settled', false, 40)).toEqual({
      state: 'active',
      keepActive: false,
      wokeAt: 20,
    })
    expect(() => store.setThreadKeepActive('missing', true, 50)).toThrow('thread not found')
    const expected = ['active', 'settled', 'snoozed'].map((id) => store.thread(id)?.lifecycle)
    expect(
      ['active', 'settled', 'snoozed'].map(
        (id) => store.sidebarThreads().find((thread) => thread.id === id)?.lifecycle,
      ),
    ).toEqual(expected)
    store.close()
    stores.splice(stores.indexOf(store), 1)
    const reopened = new Store(location)
    stores.push(reopened)
    expect(['active', 'settled', 'snoozed'].map((id) => reopened.thread(id)?.lifecycle)).toEqual(
      expected,
    )
  })
})
