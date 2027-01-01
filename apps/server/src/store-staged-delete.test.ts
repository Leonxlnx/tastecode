import type { DomainEvent } from '@harness/contracts'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CleanUpThread } from './clean-up-thread.js'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'
import {
  THREAD_DELETE_STEP_TABLES,
  THREAD_DELETE_TURN_BUDGET,
  THREAD_OUTLIVING_TABLES,
  THREAD_ROW_TABLES,
  ThreadDeletes,
} from './thread-deletes.js'

const NOW = 1_800_000_000_000
const DELETED = ['gone', 'imported']
const GONE_TURNS = 60

const roots: string[] = []
beforeEach(() => {
  // Deletes stamp when a chat left its session; every copy gets the same time.
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  // Without its thread (clean-up-thread.test.ts) every turn runs here, where a test can hold it.
  vi.spyOn(CleanUpThread.prototype, 'step').mockResolvedValue(undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function folder() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-staged-delete-'))
  roots.push(root)
  return root
}

function turn(threadId: string, n: number, open = false, answer = 0): DomainEvent[] {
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
        text: `searchable answer ${threadId} ${n}${' word'.repeat(answer / 5)}`,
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

function chat(store: Store, id: string, turns: number) {
  const records: Array<{ threadId: string; event: DomainEvent }> = []
  for (let n = 0; n < turns; n++)
    for (const event of turn(id, n)) records.push({ threadId: id, event })
  store.appendBatchWithSerializedEvents(records)
}

/**
 * A neighbour that survives, a long chat with three sub-agent chats and a row
 * in every table that names a chat, an imported chat, a search row no event
 * names and a neighbour's row that points at a deleted event.
 */
function seed(location: string, root: string, turns = GONE_TURNS) {
  const store = new Store(location)
  store.addProject(root)
  for (const id of ['keep', 'gone']) {
    store.addThread({ id, projectPath: root, provider: 'codex', title: id })
    chat(store, id, id === 'gone' ? turns : 4)
    for (const event of turn(id, 99, true)) store.append(id, event)
    store.append(id, {
      type: 'approval.requested',
      request: { id: `${id}-approval`, kind: 'command', createdAt: 3 },
    })
    store.append(id, { type: 'diff.updated', turnId: `${id}-turn-99`, diff: 'patch' })
    store.append(id, { type: 'thread.error', threadId: id, message: 'failed' })
    store.addCheckpoint({ threadId: id, seq: 2, commit: `${id}-commit`, label: 'before' })
    store.setDiffDecision(id, `${id}-target`, 'accept')
    store.setDesignRun(id, { prompt: id })
    store.setThreadSettings(id, { model: `${id}-model` })
    store.setThreadApproval(id, 'full')
    store.saveThreadRuntimeState(id, { cursor: id })
    store.enqueueQueuedTurn({
      id: `${id}-queued`,
      threadId: id,
      clientSubmissionId: `${id}-queued`,
      text: 'later',
      attachments: [],
      options: {},
      createdAt: 5,
    })
    const entries = store.history(id)
    store.saveReplaySnapshot(id, entries.at(-1)!.seq, entries)
  }
  for (let agent = 1; agent <= 3; agent++) {
    const id = `gone-agent-${agent}`
    store.addThread({
      id,
      projectPath: root,
      provider: 'codex',
      title: id,
      ownerThreadId: 'gone',
    })
    chat(store, id, 2)
    store.subagents.add({
      itemId: `run-${agent}`,
      parentThreadId: 'gone',
      shortId: `a${agent}`,
      turnId: 'gone-turn-0',
      threadId: id,
      provider: 'codex',
      task: 'help',
      state: 'completed',
      snapshot: { id: `a${agent}`, state: 'completed', threadId: id, provider: 'codex' },
      createdAt: agent,
    })
  }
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
  store.close()
  const raw = new DatabaseSync(location)
  raw.exec('PRAGMA foreign_keys = ON')
  // A search row whose event is gone: the delete must still remove it. Its rowid
  // lies past every event and two search windows on, so the search pass reads
  // three windows to reach it (one turn each in small turns, not 500).
  raw
    .prepare(
      `INSERT INTO session_search (rowid, thread_id, event_seq, turn_id, created_at, text)
       VALUES (50000, 'gone', 50000, 'gone-turn-0', 1, 'searchable orphan')`,
    )
    .run()
  // A neighbour's open lifecycle that started on a deleted event loses that start.
  raw
    .prepare(
      `UPDATE recovery_lifecycles SET started_seq = (SELECT MIN(seq) FROM events WHERE thread_id = 'gone')
       WHERE thread_id = 'keep' AND terminal_seq IS NULL AND started_seq IS NOT NULL
         AND lifecycle_key = (SELECT MIN(lifecycle_key) FROM recovery_lifecycles
                              WHERE thread_id = 'keep' AND terminal_seq IS NULL
                                AND started_seq IS NOT NULL)`,
    )
    .run()
  raw.close()
}

/**
 * Every table, rows sorted. The search index is compared by what it holds,
 * every token of every row, after its own check against the content: its
 * segments, their ids and its structure record follow the transactions that
 * wrote it.
 */
function contents(location: string) {
  const db = new DatabaseSync(location)
  db.exec(`INSERT INTO session_search (session_search, rank) VALUES ('integrity-check', 1)`)
  db.exec(`CREATE VIRTUAL TABLE temp.search_tokens USING fts5vocab(main, session_search, instance)`)
  const tables = (
    db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         AND name NOT IN ('session_search', 'session_search_data', 'session_search_idx')`,
      )
      .all() as Array<{ name: string }>
  ).map(({ name }) => name)
  const rows = (sql: string) =>
    (db.prepare(sql).all() as object[])
      .map((row) =>
        JSON.stringify(row, (_, value) => (value instanceof Uint8Array ? [...value] : value)),
      )
      .sort()
  const result = Object.fromEntries(
    tables.sort().map((name) => [name, rows(`SELECT * FROM "${name}"`)]),
  )
  result['search tokens'] = rows(`SELECT * FROM temp.search_tokens`)
  db.close()
  return result
}

function count(location: string, sql: string): number {
  const db = new DatabaseSync(location)
  try {
    return Number((db.prepare(sql).get() as { n: number }).n)
  } finally {
    db.close()
  }
}

/** One copy deleted in one transaction per chat, as before; returns its contents. */
function deletedAtOnce(seeded: string, root: string) {
  const location = path.join(root, 'at-once.db')
  copyFileSync(seeded, location)
  const store = new Store(location)
  for (const id of DELETED) store.deleteThread(id, { keepSessionOut: true })
  store.close()
  return contents(location)
}

function prepare(turns?: number) {
  const root = folder()
  const seeded = path.join(root, 'seeded.db')
  seed(seeded, root, turns)
  const location = path.join(root, 'staged.db')
  copyFileSync(seeded, location)
  return { root, seeded, location }
}

/** Turns of at most `budget` cost units, so a small chat takes many of them. */
function smallTurns(budget: number) {
  const runTurn = ThreadDeletes.prototype.runTurn
  return vi.spyOn(ThreadDeletes.prototype, 'runTurn').mockImplementation(function (
    this: ThreadDeletes,
  ) {
    return runTurn.call(this, budget)
  })
}

it('deletes chats in bounded batches to the end state of one transaction', async () => {
  const { root, seeded, location } = prepare()
  const turns = smallTurns(400)
  const store = new Store(location)
  const before = count(location, `SELECT count(*) AS n FROM events WHERE thread_id = 'gone'`)
  for (const id of DELETED) store.beginThreadDelete(id, { keepSessionOut: true })
  await store.finishThreadDeletes()
  store.close()

  // 400 units remove at most a hundred events a turn: the long chat alone takes
  // several, each its own transaction on a slow disk too.
  expect(before).toBeGreaterThan(400)
  expect(turns.mock.calls.length).toBeGreaterThan(before / 100)
  const after = contents(location)
  expect(after).toEqual(deletedAtOnce(seeded, root))
  expect(after.threads!.map((row) => JSON.parse(row).id).sort()).toEqual(['keep'])
  expect(after.thread_deletions).toEqual([])
  expect(after.left_provider_sessions).toHaveLength(2)
})

it('takes what a restore put aside of a deleted chat off the disk', async () => {
  const { location } = prepare(10)
  const store = new Store(location)
  const aside = (id: string) =>
    count(
      location,
      `SELECT count(*) AS n FROM restore_undo_events WHERE payload LIKE '%answer ${id} %'`,
    )
  const restore = async (id: string) => {
    await store.indexHistory(id)
    return store.saveRestoreUndo(id, store.history(id)[6]!.seq, 'commit')
  }
  const kept = store.history('keep').length
  await restore('gone')
  const undo = await restore('keep')
  expect(aside('gone')).toBeGreaterThan(0)
  const others = aside('keep')
  expect(others).toBeGreaterThan(0)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  await store.finishThreadDeletes()
  expect(aside('gone')).toBe(0)
  // The other chat's restore can still be undone.
  expect(aside('keep')).toBe(others)
  store.applyRestoreUndo('keep', undo)
  expect(store.history('keep')).toHaveLength(kept)
  store.close()
})

it('hides a deleted chat from every reader from the first transaction on', async () => {
  const { root, seeded, location } = prepare()
  const reference = path.join(root, 'reference.db')
  copyFileSync(seeded, reference)
  const atOnce = new Store(reference)
  for (const id of DELETED) atOnce.deleteThread(id, { keepSessionOut: true })
  let staged = new Store(location)
  for (const id of DELETED) staged.beginThreadDelete(id, { keepSessionOut: true })
  expect(
    count(location, `SELECT count(*) AS n FROM events WHERE thread_id = 'gone'`),
  ).toBeGreaterThan(0)

  const read = async (store: Store, archive: string) => {
    store.exportHistory(path.join(root, archive))
    const readChat = async (id: string) => ({
      thread: store.thread(id),
      history: store.history(id),
      rows: store.historyRowsFrom(
        'newest',
        id,
        { from: 0, before: Number.MAX_SAFE_INTEGER },
        { rows: 50, characters: 1_000_000 },
      ),
      ranges: store.historyRanges(id),
      carry: store.historyCarryBefore(id, Number.MAX_SAFE_INTEGER),
      indexed: store.historyIndexed(id),
      keys: store.historyKeyFirstSeqs(id, [`i:${id}-turn-0-user`, `t:${id}-turn-0`]),
      local: await store.localHistory(id),
      lastSeq: store.lastSeq(id),
      replay: store.replaySnapshotBase(id),
      tail: store.tailReplaySnapshotForResponse(id),
      item: store.itemSnapshot(id, `${id}-turn-0-user`),
      checkpoints: store.checkpoints(id),
      diff: store.turnDiff(id, `${id}-turn-99`),
      decision: store.diffDecision(id, `${id}-target`),
      ended: store.threadHasEndedTurn(id),
      rewritten: store.historyRewrittenAfter(id, 1),
      queued: store.queuedTurns(id),
      settings: store.threadSettings(id),
      approval: store.threadApproval(id),
      runtime: store.threadRuntimeState(id),
      design: store.designRun(id),
      runs: store.subagents.ofParent(id),
      run: store.subagents.forThread(id),
    })
    const gone = await Promise.all(['gone', 'gone-agent-1', 'imported'].map(readChat))
    return {
      gone,
      threads: store.threads().map(({ id }) => id),
      sidebar: store.sidebarThreads().map(({ id }) => id),
      search: store.searchSessions({ query: 'searchable' }),
      orphan: store.searchSessions({ query: 'orphan' }),
      usage: store.usageEvents(),
      summary: store.usageSummary('keep', 0),
      inbox: [...store.inboxProjections().keys()],
      queuedIds: [...store.queuedThreadIds()],
      left: store.leftProviderSessions('codex'),
      native: store.nativeProviderThreads('codex').map(({ id }) => id),
      storage: { ...store.historyStorage(), databaseBytes: 0, walBytes: 0, reclaimableBytes: 0 },
      archive: readFileSync(path.join(root, archive), 'utf8').split('\n').slice(1).sort(),
    }
  }
  const expected = await read(atOnce, 'at-once.jsonl')
  expect(expected.search.results.map(({ threadId }) => threadId)).toContain('keep')
  expect(await read(staged, 'staged.jsonl')).toEqual(expected)
  staged.close()

  // The mark is durable: a restart before the rows are gone still hides them.
  staged = new Store(location)
  expect(await read(staged, 'restarted.jsonl')).toEqual(expected)
  // Restart recovery sees no open turn of a deleted chat either.
  expect(staged.recoverInterruptedThreads()).toEqual(atOnce.recoverInterruptedThreads())
  staged.close()
  atOnce.close()
  // About 0.3 s on a quiet machine, but it builds and reads three databases synchronously and
  // ran past 20 s on a hosted Windows runner whose disk was busy. Speed is not what it proves.
}, 60_000)

it('deletes no more in one turn than a slow disk lets it', async () => {
  const { location } = prepare(10)
  const store = new Store(location)
  const reader = new DatabaseSync(location)
  const rows = reader.prepare(`SELECT count(*) AS n FROM events WHERE thread_id = 'gone'`)
  const events = () => Number((rows.get() as { n: number }).n)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  // Every look at the clock finds that five more milliseconds went by. The rows of a chat were
  // counted, not timed: a thousand large ones were one transaction.
  let clock = 0
  const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5))
  const removed: number[] = []
  let before = events()
  expect(before).toBeGreaterThan(40)
  await store.finishThreadDeletes(async () => {
    const left = events()
    removed.push(before - left)
    before = left
  })
  now.mockRestore()
  expect(events()).toBe(0)
  reader.close()
  store.close()
  expect(Math.max(...removed)).toBeLessThanOrEqual(2)
})

it('lets a person who deletes a chat wait for no clean-up of a start', async () => {
  const { location } = prepare()
  const store = new Store(location)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  // While another chat streams, a pause of a start lasts up to two minutes.
  const slow = vi.fn(() => new Promise<void>(() => {}))
  smallTurns(40)
  const cleaning = store.finishThreadDeletes(slow)
  await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1))
  store.beginThreadDelete('imported', { keepSessionOut: true })
  await Promise.all([cleaning, store.finishThreadDeletes()])
  expect(slow).toHaveBeenCalledTimes(1)
  store.close()
  expect(count(location, 'SELECT count(*) AS n FROM thread_deletions')).toBe(0)
})

it('resumes a delete that a quit interrupted', async () => {
  const { root, seeded, location } = prepare()
  smallTurns(40)
  let store = new Store(location)
  for (const id of DELETED) store.beginThreadDelete(id, { keepSessionOut: true })
  const rows = () =>
    count(
      location,
      `SELECT ${[
        'events',
        'recovery_lifecycles',
        'user_submission_items',
        'history_keys',
        'history_runs',
      ]
        .map((table) => `(SELECT count(*) FROM ${table} WHERE thread_id = 'gone')`)
        .join(' + ')} AS n`,
    )
  const before = rows()
  const deleting = store.finishThreadDeletes()
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve))
  store.close()
  await expect(deleting).rejects.toThrow('The store closed before deleted chats were removed.')

  const left = rows()
  expect(left).toBeGreaterThan(0)
  expect(left).toBeLessThan(before)
  store = new Store(location)
  expect(store.thread('gone')).toBeUndefined()
  expect(store.history('gone')).toEqual([])
  await store.finishThreadDeletes()
  store.close()
  expect(contents(location)).toEqual(deletedAtOnce(seeded, root))
})

it('finishes once when a chat is deleted again while its rows go', async () => {
  const { root, seeded, location } = prepare()
  smallTurns(40)
  const store = new Store(location)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  const first = store.finishThreadDeletes()
  await new Promise((resolve) => setImmediate(resolve))
  store.beginThreadDelete('gone', { keepSessionOut: true })
  store.beginThreadDelete('imported', { keepSessionOut: true })
  await Promise.all([first, store.finishThreadDeletes()])
  store.close()
  expect(contents(location)).toEqual(deletedAtOnce(seeded, root))
})

it.each(['deleteThread', 'beginThreadDelete'] as const)(
  'releases chat flags for the parent and its children on %s',
  (remove) => {
    const store = new Store(':memory:')
    try {
      const projectPath = '/repo'
      store.addProject(projectPath)
      for (const id of ['parent', 'child', 'neighbour']) {
        store.addThread({
          id,
          projectPath,
          provider: 'codex',
          title: id,
          ...(id === 'child' ? { ownerThreadId: 'parent' } : {}),
        })
        store.markThreadThisRun(id, 'started')
        store.markThreadThisRun(id, 'fallbackTitled')
      }
      store.closeThread('parent')
      expect(store.threadMarkedThisRun('parent', 'started')).toBe(true)
      store[remove]('parent')
      // A late start reply cannot mark the missing row.
      store.markThreadThisRun('parent', 'started')
      for (const flag of ['started', 'fallbackTitled'] as const) {
        expect(
          ['parent', 'child', 'neighbour'].filter((id) => store.threadMarkedThisRun(id, flag)),
        ).toEqual(['neighbour'])
      }
      store.addThread({ id: 'parent', projectPath, provider: 'codex', title: 'Again' })
      expect(store.threadMarkedThisRun('parent', 'started')).toBe(false)
    } finally {
      store.close()
    }
    expect(store.threadMarkedThisRun('neighbour', 'started')).toBe(false)
  },
)

it('keeps the rows of a new chat that takes a deleted chat id', async () => {
  const { location, root } = prepare()
  smallTurns(40)
  const store = new Store(location)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  store.addThread({ id: 'gone', projectPath: root, provider: 'codex', title: 'again' })
  expect(store.history('gone')).toEqual([])
  store.append('gone', turn('gone', 0)[0]!)
  await store.finishThreadDeletes()
  expect(store.history('gone')).toHaveLength(1)
  expect(store.thread('gone')?.title).toBe('again')
  store.close()
  expect(count(location, `SELECT count(*) AS n FROM thread_deletions`)).toBe(0)
})

it('answers other work between turns of at most one budget', async () => {
  const { location } = prepare(500)
  const store = new Store(location)
  const events = (id: string) =>
    count(location, `SELECT count(*) AS n FROM events WHERE thread_id = '${id}'`)
  const removed: number[] = []
  const longest = { ms: 0 }
  const runTurn = ThreadDeletes.prototype.runTurn
  vi.spyOn(ThreadDeletes.prototype, 'runTurn').mockImplementation(function (
    this: ThreadDeletes,
    budget?: number,
  ) {
    const before = events('gone')
    const started = performance.now()
    try {
      return runTurn.call(this, budget)
    } finally {
      longest.ms = Math.max(longest.ms, performance.now() - started)
      removed.push(before - events('gone'))
    }
  })
  store.beginThreadDelete('gone', { keepSessionOut: true })
  let ticks = 0
  const ticking = setInterval(() => (ticks += 1), 0)
  await store.finishThreadDeletes()
  clearInterval(ticking)
  store.close()

  // An event costs four units: no turn removes more than a quarter budget of them.
  expect(Math.max(...removed)).toBeLessThanOrEqual(THREAD_DELETE_TURN_BUDGET / 4)
  expect(removed.filter((n) => n > 0).length).toBeGreaterThanOrEqual(3)
  expect(ticks).toBeGreaterThanOrEqual(2)
  // The bound on a turn is the budget above, in cost units. Wall time on a shared runner is
  // not a measure of it (one turn took 431 ms on a busy hosted runner): this only catches a
  // turn gone badly wrong. TASTECODE_DELETE_BENCH=1 below holds the 250 ms on a real library.
  expect(longest.ms).toBeLessThan(2_000)
})

// Building the chat takes a minute or two, so it runs on request: TASTECODE_DELETE_BENCH=1.
it.runIf(process.env['TASTECODE_DELETE_BENCH'] === '1')(
  'deletes a 100,000-event chat without holding the event loop for 250 ms',
  async () => {
    const root = folder()
    const location = path.join(root, 'long.db')
    let store = new Store(location)
    store.addProject(root)
    for (const id of ['long', 'keep']) {
      store.addThread({ id, projectPath: root, provider: 'codex', title: id })
    }
    let records: Array<{ threadId: string; event: DomainEvent }> = []
    for (let n = 0, events = 0; events < 100_000; n++) {
      for (const event of turn('long', n, false, 400 + ((n * 7919) % 4_000))) {
        records.push({ threadId: 'long', event })
        events += 1
      }
      if (records.length >= 5_000) {
        store.appendBatchWithSerializedEvents(records)
        records = []
      }
    }
    store.appendBatchWithSerializedEvents(records)
    chat(store, 'keep', 10)
    store.close()

    store = new Store(location)
    const durations: number[] = []
    const runTurn = ThreadDeletes.prototype.runTurn
    vi.spyOn(ThreadDeletes.prototype, 'runTurn').mockImplementation(function (
      this: ThreadDeletes,
      budget?: number,
    ) {
      const started = performance.now()
      try {
        return runTurn.call(this, budget)
      } finally {
        durations.push(performance.now() - started)
      }
    })
    const began = performance.now()
    store.beginThreadDelete('long', { keepSessionOut: true })
    const hidden = performance.now() - began
    await store.finishThreadDeletes()
    const total = performance.now() - began
    store.close()
    const longest = Math.max(...durations)
    console.log(
      JSON.stringify({
        hiddenMs: hidden,
        totalMs: total,
        turns: durations.length,
        longestMs: longest,
      }),
    )
    expect(count(location, `SELECT count(*) AS n FROM events WHERE thread_id = 'long'`)).toBe(0)
    expect(hidden).toBeLessThan(250)
    expect(longest).toBeLessThan(250)
  },
  600_000,
)

/** The Store's own connection, for what only a connection can set. */
function openWithHandle(location: string, beforeFirstStatement?: (db: DatabaseSync) => void) {
  const exec = DatabaseSync.prototype.exec
  const spy = vi.spyOn(DatabaseSync.prototype, 'exec')
  spy.mockImplementation(function (this: DatabaseSync, sql: string) {
    if (spy.mock.calls.length === 1) beforeFirstStatement?.(this)
    return exec.call(this, sql)
  })
  try {
    const store = new Store(location)
    return { store, db: spy.mock.contexts[0] as DatabaseSync }
  } catch (error) {
    ;(spy.mock.contexts[0] as DatabaseSync | undefined)?.close()
    throw error
  } finally {
    spy.mockRestore()
  }
}

/** No free page left and none to add, as on a full disk. */
function capPages(db: DatabaseSync) {
  const pages = (db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count
  db.exec(`PRAGMA max_page_count = ${pages}`)
}

// SQLite rolls a whole transaction back itself on some failures (a full disk at
// COMMIT, an I/O error); RAISE(ROLLBACK) does the same, at a chosen statement.
it.each([
  ['after the turn did everything but commit', 'thread_deletions'],
  ['in the middle of a turn', 'events'],
])('keeps the delete queue on the database when SQLite rolls a turn back %s', async (_, table) => {
  const { root, seeded, location } = prepare()
  const { store, db } = openWithHandle(location)
  for (const id of DELETED) store.beginThreadDelete(id, { keepSessionOut: true })
  db.exec(
    `CREATE TEMP TRIGGER fail_turn BEFORE DELETE ON main.${table}
     BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`,
  )
  await expect(store.finishThreadDeletes()).rejects.toThrow('database or disk is full')
  db.exec('DROP TRIGGER fail_turn')
  await store.finishThreadDeletes()
  store.close()
  expect(contents(location)).toEqual(deletedAtOnce(seeded, root))
})

it('reports why a new chat could not take a deleted chat id', () => {
  const { location, root } = prepare()
  const { store, db } = openWithHandle(location)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  db.exec(
    `CREATE TEMP TRIGGER fail_turn BEFORE DELETE ON main.events
     BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`,
  )
  const again = { id: 'gone', projectPath: root, provider: 'codex', title: 'again' } as const
  expect(() => store.addThread(again)).toThrow('database or disk is full')
  db.exec('DROP TRIGGER fail_turn')
  store.addThread(again)
  expect(store.history('gone')).toEqual([])
  store.close()
})

it('keeps a chat that an older build wrote under a deleted chat id', async () => {
  const { location } = prepare()
  let store = new Store(location)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  store.close()
  // What a build without the delete marks leaves when the chat is imported again.
  const raw = new DatabaseSync(location)
  raw.exec(`CREATE TEMP TABLE copy AS SELECT * FROM threads WHERE id = 'keep';
            UPDATE copy SET id = 'gone', title = 'imported again';
            INSERT INTO threads SELECT * FROM copy;`)
  const insert = raw.prepare(`INSERT INTO events (thread_id, at, payload) VALUES ('gone', 2, ?)`)
  const fresh = [0, 1, 2].map((n) => turn('gone', 1000 + n)[1]!)
  for (const event of fresh) insert.run(JSON.stringify(event))
  raw.close()

  store = new Store(location)
  expect(store.thread('gone')?.title).toBe('imported again')
  const events = () => store.history('gone').map(({ event }) => event)
  expect(events()).toEqual(expect.arrayContaining(fresh))
  await store.finishThreadDeletes()
  expect(events()).toEqual(expect.arrayContaining(fresh))
  store.close()
})

it('finishes a deleted chat again when taking its id was rolled back', async () => {
  const { location, root } = prepare()
  let store = new Store(location)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  const again = { id: 'gone', projectPath: root, provider: 'codex', title: 'again' } as const
  expect(() =>
    store.batchLifecycleUpdates(() => {
      store.addThread(again)
      throw new Error('import failed')
    }),
  ).toThrow('import failed')
  store.addThread(again)
  expect(store.history('gone')).toEqual([])
  store.append('gone', turn('gone', 0)[0]!)
  store.close()
  store = new Store(location)
  await store.finishThreadDeletes()
  expect(store.history('gone')).toHaveLength(1)
  store.close()
})

it('opens and deletes as one transaction when the delete marks cannot be created', async () => {
  const { root, seeded, location } = prepare()
  const raw = new DatabaseSync(location)
  raw.exec('DROP TABLE thread_deletions')
  // The derived usage index is rebuilt at this start, with the table missing.
  raw.exec(`DELETE FROM schema_migrations WHERE name = 'usage_events_v1'`)
  raw.exec('VACUUM')
  raw.close()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { store, db } = openWithHandle(location, capPages)
  expect(store.threads().map(({ id }) => id)).toContain('gone')
  db.exec('PRAGMA max_page_count = 1073741823')
  for (const id of DELETED) store.beginThreadDelete(id, { keepSessionOut: true })
  await store.finishThreadDeletes()
  expect(store.searchSessions({ query: 'searchable' }).results.length).toBeGreaterThan(0)
  expect(store.historyStorage().threads).toBe(1)
  expect(store.unnamedAttachments(['/data/attachments/a.png'])).toHaveLength(1)
  store.exportHistory(path.join(root, 'export.jsonl'))
  store.close()
  warn.mockRestore()
  const { thread_deletions: missing, ...after } = contents(location)
  const { thread_deletions: _empty, ...expected } = deletedAtOnce(seeded, root)
  expect(missing).toBeUndefined()
  expect(after).toEqual(expected)
})

it('confirms the chat id of a search row before it deletes a leftover', async () => {
  const { location } = prepare()
  new Store(location).close()
  const raw = new DatabaseSync(location)
  // A search table whose first column is not the chat id.
  raw.exec(`DROP TABLE session_search;
            CREATE VIRTUAL TABLE session_search USING fts5 (
              text, thread_id UNINDEXED, event_seq UNINDEXED, turn_id UNINDEXED,
              created_at UNINDEXED);
            INSERT INTO session_search (rowid, text, thread_id, event_seq, turn_id, created_at)
            VALUES (20000000, 'gone', 'keep', 20000000, 'keep-turn-0', 1);`)
  const deletes = new ThreadDeletes(raw)
  raw.exec('BEGIN IMMEDIATE')
  deletes.mark(['gone'], NOW)
  raw.exec('COMMIT')
  deletes.enqueue(['gone'])
  while (deletes.runTurn()) {}
  const left = raw.prepare(`SELECT thread_id FROM session_search WHERE rowid = 20000000`).get()
  raw.close()
  expect(left).toEqual({ thread_id: 'keep' })
})

it('searches past a deleted chat without reading its hits page by page', () => {
  const { location } = prepare()
  const store = new Store(location)
  store.beginThreadDelete('gone', { keepSessionOut: true })
  const statement = Object.getPrototypeOf(new DatabaseSync(':memory:').prepare('SELECT 1')) as {
    all: (...args: unknown[]) => unknown
  }
  const all = vi.spyOn(statement, 'all')
  // Only the deleted chat's answers name it.
  const page = store.searchSessions({ query: 'gone', limit: 1 })
  const pages = all.mock.contexts.filter((context) =>
    (context as { sourceSQL: string }).sourceSQL.includes('AS page'),
  )
  all.mockRestore()
  store.close()
  expect(page).toEqual({ results: [], nextCursor: null })
  expect(pages.length).toBeLessThanOrEqual(1)
})

it('removes every table that names a chat, in the hide or in a step', () => {
  const { location } = prepare()
  new Store(location).close()
  const raw = new DatabaseSync(location)
  const tables = (
    raw.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'`).all() as Array<{
      name: string
    }>
  ).map(({ name }) => name)
  const naming = tables.filter((table) =>
    (
      raw.prepare(`SELECT "table" FROM pragma_foreign_key_list(?)`).all(table) as Array<{
        table: string
      }>
    ).some((key) => key.table === 'threads'),
  )
  raw.close()
  expect(naming.length).toBeGreaterThan(0)
  const covered = new Set<string>([
    ...THREAD_ROW_TABLES,
    ...THREAD_DELETE_STEP_TABLES,
    ...THREAD_OUTLIVING_TABLES,
  ])
  expect(naming.filter((table) => !covered.has(table))).toEqual([])
})
