import type { DomainEvent } from '@harness/contracts'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

// Indexes on the columns that reference events(seq). Without them every deleted
// event row scans each of these tables for the foreign-key check.
const EVENT_REFERENCE_INDEXES = [
  'recovery_lifecycles_started_seq',
  'recovery_lifecycles_terminal_seq',
  'user_submission_items_event_seq',
  'recovery_errors_event_seq',
]

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function folder() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-store-delete-'))
  roots.push(root)
  return root
}

function turn(threadId: string, n: number, open = false): DomainEvent[] {
  const turnId = `${threadId}-turn-${n}`
  const item = (id: string, extra: object) =>
    ({ id: `${turnId}-${id}`, turnId, createdAt: n, ...extra }) as never
  const events: DomainEvent[] = [
    { type: 'turn.started', turn: { id: turnId, threadId, status: 'running', createdAt: n } },
    {
      type: 'item.completed',
      item: item('user', { type: 'message', role: 'user', status: 'completed', text: `ask ${n}` }),
    },
    {
      type: 'item.started',
      item: item('command', { type: 'command', status: 'started', command: 'pnpm test' }),
    },
  ]
  if (open) return events
  events.push(
    {
      type: 'item.completed',
      item: item('command', { type: 'command', status: 'completed', command: 'pnpm test' }),
    },
    {
      type: 'item.completed',
      item: item('answer', {
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: `searchable answer ${threadId} ${n}`,
      }),
    },
    {
      type: 'usage.updated',
      usage: {
        inputTokens: 10 + n,
        cachedInputTokens: 0,
        outputTokens: n,
        reasoningTokens: 0,
        totalTokens: 10 + 2 * n,
        costUsd: 0.01,
      },
    },
    { type: 'turn.completed', turnId, status: 'completed' } as DomainEvent,
  )
  return events
}

function seed(location: string, root: string) {
  const store = new Store(location)
  store.addProject(root)
  for (const id of ['keep', 'gone']) {
    store.addThread({ id, projectPath: root, provider: 'codex', title: id })
    for (let n = 0; n < 4; n++) for (const event of turn(id, n)) store.append(id, event)
    for (const event of turn(id, 9, true)) store.append(id, event)
  }
  store.addThread({
    id: 'gone-agent',
    projectPath: root,
    provider: 'codex',
    title: 'sub-agent',
    ownerThreadId: 'gone',
  })
  for (const event of turn('gone-agent', 0)) store.append('gone-agent', event)
  const session = {
    id: 'session-imported',
    workspacePath: root,
    title: 'imported',
    createdAt: 1,
    updatedAt: 2,
    revision: 'r1',
  }
  store.addProviderThread('imported', 'codex', session)
  store.saveProviderHistory('codex', 'imported', session)
  store.mergeProviderHistory(
    'imported',
    'r1',
    [...turn('imported', 0), ...turn('imported', 1)].map((event, i) => ({ key: `k${i}`, event })),
  )
  for (const id of ['keep', 'gone', 'imported']) {
    const entries = store.history(id)
    store.saveReplaySnapshot(id, entries.at(-1)!.seq, entries)
  }
  store.close()
}

function contents(location: string) {
  const db = new DatabaseSync(location)
  const tables = (
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{
      name: string
    }>
  ).map(({ name }) => name)
  const result = Object.fromEntries(
    tables
      .sort()
      .map((name) => [
        name,
        (db.prepare(`SELECT * FROM "${name}"`).all() as object[])
          .map((row) =>
            JSON.stringify(row, (_, value) => (value instanceof Uint8Array ? [...value] : value)),
          )
          .sort(),
      ]),
  )
  db.close()
  return result
}

it('deletes a chat with the event-reference indexes exactly as without them', () => {
  const root = folder()
  const indexed = path.join(root, 'indexed.db')
  const plain = path.join(root, 'plain.db')
  seed(indexed, root)
  copyFileSync(indexed, plain)

  const withIndexes = new Store(indexed)
  const without = new Store(plain)
  // The database as the previous schema left it: a second connection drops the indexes.
  const raw = new DatabaseSync(plain)
  for (const name of EVENT_REFERENCE_INDEXES) raw.exec(`DROP INDEX ${name}`)
  raw.close()

  // The delete stamps when the chat left its session; both copies get the same time.
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  for (const store of [withIndexes, without]) store.deleteThread('gone', { keepSessionOut: true })
  now.mockRestore()
  const query = (store: Store) => ({
    search: store.searchSessions({ query: 'searchable' }),
    usage: ['keep', 'imported'].map((id) => store.usageSummary(id, 0)),
    events: store.usageEvents(),
  })
  expect(query(withIndexes)).toEqual(query(without))
  expect(query(withIndexes).search.results.length).toBeGreaterThan(0)
  withIndexes.close()
  without.close()

  const after = contents(indexed)
  expect(after).toEqual(contents(plain))
  expect(after.threads.map((row) => JSON.parse(row).id).sort()).toEqual(['imported', 'keep'])
  expect(after.events.length).toBeGreaterThan(0)
})

it('adds the event-reference indexes to a database written without them', () => {
  const root = folder()
  const location = path.join(root, 'older.db')
  seed(location, root)
  const raw = new DatabaseSync(location)
  for (const name of EVENT_REFERENCE_INDEXES) raw.exec(`DROP INDEX ${name}`)
  raw.close()

  new Store(location).close()

  const db = new DatabaseSync(location)
  const plan = (sql: string) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(1) as Array<{ detail: string }>)
      .map(({ detail }) => detail)
      .join(' ')
  expect(plan('SELECT 1 FROM recovery_lifecycles WHERE started_seq = ?')).toContain(
    'recovery_lifecycles_started_seq',
  )
  expect(plan('SELECT 1 FROM recovery_lifecycles WHERE terminal_seq = ?')).toContain(
    'recovery_lifecycles_terminal_seq',
  )
  expect(plan('SELECT 1 FROM user_submission_items WHERE event_seq = ?')).toContain(
    'user_submission_items_event_seq',
  )
  expect(plan('SELECT 1 FROM recovery_errors WHERE event_seq = ?')).toContain(
    'recovery_errors_event_seq',
  )
  db.close()
})

const OLD_SEARCH_DELETE = 'DELETE FROM session_search WHERE thread_id = ?'
const isSearchDelete = (sql: string) => /^\s*DELETE FROM session_search\b/i.test(sql)

it.each(['deleteThread', 'pruneHistory'] as const)(
  '%s removes exactly the same search rows as the thread predicate',
  (method) => {
    const root = folder()
    const indexed = path.join(root, 'indexed.db')
    const plain = path.join(root, 'plain.db')
    seed(indexed, root)
    const raw = new DatabaseSync(indexed)
    // A lookup through events would miss an orphan and delete the survivor
    // whose rowid happens to be a non-searchable event in the departing chat.
    raw.exec(`
      UPDATE threads SET closed_at = 4 WHERE id = 'gone';
      INSERT INTO session_search (rowid, thread_id, event_seq, turn_id, created_at, text)
        VALUES (1000001, 'gone', 1000001, 'orphan', 1, 'needle orphan');
      INSERT INTO session_search (rowid, thread_id, event_seq, turn_id, created_at, text)
        SELECT seq, 'keep', seq, 'survivor', 1, 'needle survivor' FROM events
        WHERE thread_id = 'gone' AND seq NOT IN (SELECT rowid FROM session_search)
        ORDER BY seq LIMIT 1;
    `)
    raw.close()
    copyFileSync(indexed, plain)

    const withIndex = new Store(indexed)
    const without = new Store(plain)
    const oldSchema = new DatabaseSync(plain)
    oldSchema.exec('DROP INDEX IF EXISTS session_search_content_by_thread')
    oldSchema.close()
    const remove = (store: Store, archive: string) => {
      if (method === 'deleteThread') store.deleteThread('gone', { keepSessionOut: true })
      else expect(store.pruneHistory(5, path.join(root, archive))).toBe(1)
    }
    const search = (store: Store, query: string) => store.searchSessions({ query, limit: 100 })
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    try {
      expect(search(withIndex, 'needle').results).toHaveLength(2)
      remove(withIndex, 'indexed.jsonl')
      // Run the same Store transaction on the copy with just the old search DELETE.
      const prepare = DatabaseSync.prototype.prepare
      const old = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
        this: DatabaseSync,
        sql,
      ) {
        return prepare.call(this, isSearchDelete(sql) ? OLD_SEARCH_DELETE : sql)
      })
      try {
        remove(without, 'plain.jsonl')
      } finally {
        old.mockRestore()
      }
      for (const query of ['needle', 'searchable', 'ask']) {
        expect(search(withIndex, query)).toEqual(search(without, query))
      }
      expect(search(withIndex, 'needle').results.map((hit) => hit.threadId)).toEqual(['keep'])
    } finally {
      now.mockRestore()
      withIndex.close()
      without.close()
    }
    const after = contents(indexed)
    expect(after).toEqual(contents(plain))
    expect(after.threads.map((row) => JSON.parse(row).id).sort()).toEqual(['imported', 'keep'])
  },
)

it('visits only matching FTS rows after opening a database without the content index', () => {
  const file = path.join(folder(), 'older.db')
  new Store(file).close()
  const setup = new DatabaseSync(file)
  setup.exec(`
    DROP INDEX IF EXISTS session_search_content_by_thread;
    WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 515)
    INSERT INTO session_search (rowid, thread_id, event_seq, turn_id, created_at, text)
      SELECT i, CASE WHEN i % 150 = 0 THEN 'target' ELSE 'other' END, i, 'turn', 1, 'word' FROM n;
  `)
  setup.close()

  const store = new Store(file)
  const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
  let actual: string | undefined
  try {
    store.deleteThread('missing')
    actual = prepare.mock.calls.map(([sql]) => sql).find(isSearchDelete)
  } finally {
    prepare.mockRestore()
    store.close()
  }
  expect(actual).toBeDefined()
  const db = new DatabaseSync(file)
  try {
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${actual}`).all('target') as { detail: string }[])
      .map(({ detail }) => detail)
      .join(' ')
    expect(plan).toContain('USING COVERING INDEX session_search_content_by_thread')
    expect(plan).toMatch(/VIRTUAL TABLE INDEX \d+:=/)

    let visits = 0
    db.function('visit', () => ++visits)
    const countVisits = (sql: string) => {
      visits = 0
      db.exec('SAVEPOINT count_visits')
      // The first conjunct counts each candidate before SQLite tests the thread.
      const counted = sql.replace(/\bWHERE\b/i, 'WHERE visit() AND')
      expect(db.prepare(counted).run('target').changes).toBe(3)
      db.exec('ROLLBACK TO count_visits; RELEASE count_visits')
      return visits
    }
    expect(countVisits(OLD_SEARCH_DELETE)).toBe(515)
    expect(countVisits(actual!)).toBe(3)

    // A search-version migration drops and recreates FTS5 and its content table.
    db.exec("DELETE FROM schema_migrations WHERE name = 'session_search_v2'")
    new Store(file).close()
    expect(
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'session_search_content_by_thread'")
        .get(),
    ).toBeDefined()
  } finally {
    db.close()
  }
})
