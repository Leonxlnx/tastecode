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
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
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
      ).toEqual([{ event_key: 'new', active: 1 }])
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
    /** An older build kept every replaced entry, marked inactive. */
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
          raw.prepare("INSERT INTO user_submission_items VALUES ('thread', ?, ?)").run(text, seq)
          raw.prepare("INSERT INTO turn_diff_events VALUES (?, 'thread', 'turn')").run(seq)
          raw
            .prepare(
              "INSERT INTO provider_history_events (thread_id, event_key, event_seq, active) VALUES ('thread', 'a', ?, 0)",
            )
            .run(seq)
        }
      } finally {
        raw.close()
      }
    }

    it('removes what a later read replaced, with everything built from it', () => {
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
      const raw = new DatabaseSync(location)
      try {
        const count = (sql: string) => Number(Object.values(raw.prepare(sql).get() ?? {})[0])
        expect(count("SELECT COUNT(*) FROM events WHERE thread_id = 'thread'")).toBe(10)
        expect(count('SELECT COUNT(*) FROM provider_history_events')).toBe(10)
        expect(count('SELECT COUNT(*) FROM session_search')).toBe(10)
      } finally {
        raw.close()
      }
      expect(store.history('thread').map(({ event }) => event)).toEqual(
        all.slice(30).map(([, text]) => message(text)),
      )
    })

    it('leaves no row behind that names a removed event', () => {
      const { store, root, location } = setup()
      imported(store, root)
      const turn = (answer: string): DomainEvent[] => [
        {
          type: 'turn.started',
          turn: { id: 'turn', threadId: 'thread', status: 'running', createdAt: 1 },
        },
        {
          type: 'item.completed',
          item: { ...userItem, text: `${answer} asked for` },
        },
        { type: 'item.completed', item: { ...userItem, id: 'a', role: 'assistant', text: answer } },
        { type: 'diff.updated', turnId: 'turn', diff: `+${answer}` },
        {
          type: 'usage.updated',
          usage: {
            inputTokens: answer.length,
            cachedInputTokens: 0,
            outputTokens: 0,
            reasoningTokens: 0,
            totalTokens: answer.length,
          },
        },
        {
          type: 'turn.completed',
          turnId: 'turn',
          status: 'failed',
          completedAt: answer.length,
        },
      ]
      const userItem = {
        id: 'u',
        turnId: 'turn',
        type: 'message' as const,
        role: 'user' as const,
        status: 'completed' as const,
        createdAt: 1,
      }
      const entries = (answer: string) =>
        turn(answer).map((event, index) => ({ key: `k${index}`, event }))
      store.mergeProviderHistory('thread', 'r1', entries('short'))
      store.mergeProviderHistory('thread', 'r2', entries('much longer'))
      const raw = new DatabaseSync(location)
      try {
        const referring = raw
          .prepare(
            `SELECT m.name AS name, f."from" AS seq FROM sqlite_schema m
             JOIN pragma_foreign_key_list(m.name) f
             WHERE m.type = 'table' AND f."table" = 'events' ORDER BY 1, 2`,
          )
          .all()
          .map(({ name, seq }) => `${String(name)}.${String(seq)}`)
        // A table that joins this list has to join the deletes in the store as well.
        expect(referring).toEqual([
          'inbox_events.event_seq',
          'provider_history_events.event_seq',
          'recovery_errors.event_seq',
          'recovery_lifecycles.started_seq',
          'recovery_lifecycles.terminal_seq',
          'turn_diff_events.event_seq',
          'usage_events.event_seq',
          'user_submission_items.event_seq',
        ])
        expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([])
        expect(raw.prepare('SELECT count(*) AS rows FROM events').get()).toEqual({ rows: 6 })
        expect(
          raw
            .prepare(
              'SELECT count(*) AS rows FROM history_state_events WHERE seq NOT IN (SELECT seq FROM events)',
            )
            .get(),
        ).toEqual({ rows: 0 })
      } finally {
        raw.close()
      }
      expect(store.usageEvents().map(({ usage }) => usage.inputTokens)).toEqual([11])
      // Deleting without the check does not turn it off for anything else.
      expect(() => store.append('no such chat', turn('x').at(-1)!)).toThrow('FOREIGN KEY')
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
      expect(links(location)).toEqual(['a:1', 'b:1'])
      const raw = new DatabaseSync(location)
      expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      expect(raw.prepare('SELECT count(*) AS rows FROM history_state_events').get()).toEqual({
        rows: 0,
      })
      raw.close()
      expect(store.history('thread').map(({ event }) => event)).toEqual([
        message('current'),
        message('also current'),
      ])
    })

    it('answers others between two rows while each takes long to remove', async () => {
      const { store, root, location } = setup()
      imported(store, root)('r1', [['a', 'current']])
      replacedRows(
        location,
        Array.from({ length: 30 }, (_, index) => `${index}`.padEnd(200_000, 'x')),
      )
      // A slow disk: every look at the clock finds that five more milliseconds went by.
      let clock = 0
      const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5))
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
      }
      stores.splice(stores.indexOf(store), 1)
      const next = new Store(location)
      stores.push(next)
      expect(await next.removeReplacedImports()).toBeGreaterThan(5)
      expect(links(location)).toEqual(['a:1'])
    })

    it('removes what reads replaced in a chat that moves before the clean-up', async () => {
      const { store, root, location } = setup()
      imported(store, root)('r1', [['a', 'current']])
      replacedRows(location, ['replaced'])
      store.moveThreadToProvider('thread', { provider: 'grok', providerSessionId: 'next' })
      expect(await store.removeReplacedImports()).toBe(1)
      expect(store.history('thread').map(({ event }) => event)).toEqual([message('current')])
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

    it('keeps the same active links through revisions, repeats, retirement and return', () => {
      const { store, root, location } = setup()
      const merge = imported(store, root)
      const first: Array<[string, string]> = [
        ['a', 'a1'],
        ['b', 'b1'],
        ['c', 'c1'],
      ]
      expect(merge('r1', first)).toBe(true)
      // The same entries again change nothing.
      expect(merge('r1', first)).toBe(false)
      // a revised twice across refreshes, b dropped, c unchanged.
      for (const [revision, a] of [
        ['r2', 'a2'],
        ['r3', 'a3'],
      ] as const)
        expect(
          merge(revision, [
            ['a', a],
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
    ).toEqual([1])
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
