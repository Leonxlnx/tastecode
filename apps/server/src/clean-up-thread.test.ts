import type { DomainEvent } from '@harness/contracts'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CleanUpThread } from './clean-up-thread.js'
import { CleanUps, type CleanUpName } from './clean-ups.js'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'
import { ThreadDeletes } from './thread-deletes.js'

const roots: string[] = []
const stores: Store[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const store of stores.splice(0)) store.close()
  // Removing the folder fails on Windows while a thread still has the database open.
  for (const root of roots.splice(0)) rmSync(root, { recursive: true })
})

function open(location: string): Store {
  const store = new Store(location)
  stores.push(store)
  return store
}

const large = 'x'.repeat(300_000)
const message = (id: string, text: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId: 'turn',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    text,
    createdAt: 1,
  },
})

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'clean-up-'))
  roots.push(root)
  const location = path.join(root, 'tastecode.db')
  const store = open(location)
  store.addProject(root)
  for (const id of ['kept', 'gone', 'gone-too'])
    store.addThread({ id, projectPath: root, provider: 'codex', title: id })
  store.append('kept', message('kept-1', 'stays'))
  return { store, root, location }
}

/** Rows as an older build left them. */
function older(location: string, write: (db: InstanceType<typeof DatabaseSync>) => void) {
  const db = new DatabaseSync(location)
  try {
    write(db)
  } finally {
    db.close()
  }
}

/** Twenty replaced versions of an imported entry, turn patches and queue changes each. */
function olderRows(location: string) {
  older(location, (db) => {
    const event = db.prepare("INSERT INTO events (thread_id, at, payload) VALUES ('kept', 1, ?)")
    const version = db.prepare(
      `INSERT INTO provider_history_events (thread_id, event_key, event_seq, active)
       VALUES ('kept', 'a', ?, ?)`,
    )
    const patch = db.prepare(
      "INSERT INTO turn_diff_events (event_seq, thread_id, turn_id) VALUES (?, 'kept', 'turn')",
    )
    for (let index = 0; index < 20; index += 1) {
      version.run(event.run(JSON.stringify(message('imported', large))).lastInsertRowid, 0)
      const diff: DomainEvent = { type: 'diff.updated', turnId: 'turn', diff: `patch ${index}` }
      patch.run(event.run(JSON.stringify(diff)).lastInsertRowid)
      db.exec(`INSERT INTO queued_turn_events (thread_id, queue_id, at, mutation, payload)
               VALUES ('kept', 'queued', 1, 'enqueue', '{}')`)
    }
    version.run(event.run(JSON.stringify(message('imported', 'current'))).lastInsertRowid, 1)
    db.exec("DELETE FROM app_settings WHERE key = 'superseded-events-cleanup'")
  })
}

/** The steps the server's own thread did. */
function ownSteps() {
  const step = vi.spyOn(CleanUps.prototype, 'step')
  return (name: CleanUpName) => step.mock.calls.filter(([called]) => called === name).length
}

it('does every clean-up of a start in a thread of its own', async () => {
  const { store, location } = setup()
  olderRows(location)
  const own = ownSteps()
  const reads = vi.spyOn(ThreadDeletes.prototype, 'followMarks')
  const written: number[] = []
  // The server writes while the thread does: neither fails for the other.
  const pause = async () => {
    written.push(store.append('kept', { type: 'thread.error', threadId: 'kept', message: 'now' }))
  }
  expect(await store.removeReplacedImports(pause)).toBe(20)
  await store.cleanUpSupersededEvents(pause)
  await store.removeQueuedTurnLog(pause)
  expect(own('replacedImports') + own('supersededEvents') + own('queuedTurnLog')).toBe(0)
  expect(reads).not.toHaveBeenCalled()
  expect(written.length).toBeGreaterThan(1)
  expect(store.history('kept').map(({ event }) => event)).toEqual([
    message('kept-1', 'stays'),
    { type: 'diff.updated', turnId: 'turn', diff: 'patch 19' },
    message('imported', 'current'),
    ...written.map(() => ({ type: 'thread.error', threadId: 'kept', message: 'now' })),
  ])
  older(location, (db) => {
    const rows = (table: string) => db.prepare(`SELECT count(*) AS rows FROM ${table}`).get()
    expect(rows('provider_history_events')).toEqual({ rows: 1 })
    expect(rows('queued_turn_events')).toEqual({ rows: 0 })
    expect(rows('turn_diff_events')).toEqual({ rows: 1 })
  })
})

it('removes deleted chats in the thread, but not a chat whose id is in use again', async () => {
  const { store, root, location } = setup()
  for (const id of ['gone', 'gone-too'])
    for (let index = 0; index < 60; index += 1) store.append(id, message(`${id}-${index}`, large))
  store.beginThreadDelete('gone')
  store.beginThreadDelete('gone-too')
  const own = ownSteps()
  let again = false
  await store.finishThreadDeletes(async () => {
    // Between two steps a new chat takes the id of one whose rows are still going.
    if (again) return
    again = true
    store.addThread({ id: 'gone-too', projectPath: root, provider: 'codex', title: 'New' })
    store.append('gone-too', message('new', 'a new chat'))
  })
  expect(again).toBe(true)
  expect(own('deletedChats')).toBe(0)
  expect(store.history('gone-too').map(({ event }) => event)).toEqual([
    message('new', 'a new chat'),
  ])
  older(location, (db) => {
    expect(
      db.prepare("SELECT count(*) AS rows FROM events WHERE thread_id = 'gone'").get(),
    ).toEqual({ rows: 0 })
    expect(db.prepare('SELECT count(*) AS rows FROM thread_deletions').get()).toEqual({ rows: 0 })
  })
})

it('reads no rows ahead on the thread that answers requests', async () => {
  const { store, location } = setup()
  olderRows(location)
  for (let index = 0; index < 20; index += 1) store.append('gone', message(`gone-${index}`, large))
  store.beginThreadDelete('gone')
  vi.spyOn(CleanUpThread.prototype, 'step').mockResolvedValue(undefined)
  const own = ownSteps()
  const statement = Object.getPrototypeOf(new DatabaseSync(':memory:').prepare('SELECT 1')) as {
    get: (...args: unknown[]) => unknown
  }
  const get = vi.spyOn(statement, 'get')
  await store.finishThreadDeletes()
  expect(await store.removeReplacedImports()).toBe(20)
  await store.cleanUpSupersededEvents(async () => {})
  const read = get.mock.contexts.map((context) => (context as { sourceSQL: string }).sourceSQL)
  get.mockRestore()
  for (const name of ['deletedChats', 'replacedImports', 'supersededEvents'] as const)
    expect(own(name)).toBeGreaterThan(0)
  expect(read.filter((sql) => sql.includes('length(payload)'))).toEqual([])
  older(location, (db) => {
    expect(
      db.prepare("SELECT count(*) AS rows FROM events WHERE thread_id = 'gone'").get(),
    ).toEqual({ rows: 0 })
    expect(db.prepare('SELECT count(*) AS rows FROM turn_diff_events').get()).toEqual({ rows: 1 })
  })
})

it('leaves the step to the caller when there is no thread', async () => {
  expect(await new CleanUpThread(':memory:').step('queuedTurnLog')).toBeUndefined()
  const { location } = setup()
  const thread = new CleanUpThread(path.join(path.dirname(location), 'gone', 'tastecode.db'))
  expect(await thread.step('queuedTurnLog')).toBeUndefined()
  expect(await thread.step('queuedTurnLog')).toBeUndefined()
  await thread.stop()
})
