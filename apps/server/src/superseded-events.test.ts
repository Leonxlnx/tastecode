import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DomainEvent, Subagent } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { compactHistoryReplay } from './history-replay.js'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function onDisk() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-superseded-'))
  roots.push(root)
  const file = path.join(root, 'tastecode.db')
  return { file, store: withChat(new Store(file)) }
}

function withChat(store: Store): Store {
  store.addThread({
    id: 'chat',
    projectPath: '/project',
    provider: 'codex',
    title: 'Chat',
    createdAt: 1,
  })
  return store
}

const started = (id: string): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'chat', status: 'running', createdAt: 1 },
})
const ended = (turnId: string): DomainEvent => ({
  type: 'turn.completed',
  turnId,
  status: 'completed',
})
const patch = (turnId: string, edits: number): DomainEvent => ({
  type: 'diff.updated',
  turnId,
  diff: `diff --git a/a.ts b/a.ts\n${'+line\n'.repeat(edits)}`,
})
const agentRow = (
  toolUses: number,
  state: Subagent['state'] = 'running',
  type: 'item.started' | 'item.completed' = 'item.completed',
): DomainEvent => ({
  type,
  item: {
    id: 'agent',
    turnId: 't1',
    type: 'tool_call',
    status: type === 'item.started' ? 'started' : 'completed',
    text: 'subagent',
    subagent: { id: 'a1', state, toolUses } as Subagent,
    createdAt: 1,
  },
})

const patches = (store: Store) =>
  store
    .history('chat')
    .flatMap(({ event }) =>
      event.type === 'diff.updated' ? [event.diff.split('+line').length - 1] : [],
    )
const agentRows = (store: Store) =>
  store
    .history('chat')
    .flatMap(({ event }) =>
      event.type === 'item.started' || event.type === 'item.completed'
        ? [event.item.subagent?.toolUses]
        : [],
    )

/** Writes rows as a release that kept every one did. */
function insertAll(file: string, events: DomainEvent[]) {
  const db = new DatabaseSync(file)
  const event = db.prepare('INSERT INTO events (thread_id, at, payload) VALUES (?, 1, ?)')
  const diff = db.prepare(
    'INSERT INTO turn_diff_events (event_seq, thread_id, turn_id) VALUES (?, ?, ?)',
  )
  db.exec("BEGIN; DELETE FROM app_settings WHERE key = 'superseded-events-cleanup'")
  for (const each of events) {
    const { lastInsertRowid } = event.run('chat', JSON.stringify(each))
    if (each.type === 'diff.updated') diff.run(lastInsertRowid, 'chat', each.turnId)
  }
  db.exec('COMMIT')
  db.close()
}

describe('a turn patch sent again after every edit', () => {
  it('is kept once, and the chat reads the same', () => {
    const store = withChat(new Store(':memory:'))
    const sent = [
      started('t1'),
      ...Array.from({ length: 50 }, (_, index) => patch('t1', index + 1)),
      ended('t1'),
      started('t2'),
      patch('t2', 7),
    ]
    let seq = 0
    const expected = compactHistoryReplay(sent.map((event) => ({ seq: ++seq, event })))
    for (const event of sent) store.append('chat', event)

    expect(patches(store)).toEqual([50, 7])
    expect(store.turnDiff('chat', 't1')).toBe((patch('t1', 50) as { diff: string }).diff)
    expect(compactHistoryReplay(store.history('chat')).map(({ event }) => event)).toEqual(
      expected.map(({ event }) => event),
    )
    store.close()
  })

  it('keeps the one a checkpoint lies behind', () => {
    const store = withChat(new Store(':memory:'))
    store.append('chat', started('t1'))
    store.append('chat', patch('t1', 1))
    const seq = store.append('chat', patch('t1', 2))
    store.addCheckpoint({ threadId: 'chat', seq, commit: 'abc', label: 'Before' })
    store.append('chat', patch('t1', 3))
    store.append('chat', patch('t1', 4))
    expect(patches(store)).toEqual([2, 4])
    store.close()
  })
})

describe("a sub-agent's row sent again at every step", () => {
  it('keeps the first, which holds its place, and the newest', () => {
    const store = withChat(new Store(':memory:'))
    store.append('chat', started('t1'))
    for (let uses = 0; uses < 20; uses += 1) store.append('chat', agentRow(uses))
    store.append('chat', ended('t1'))
    store.append('chat', agentRow(20, 'completed'))
    // Late, after its end: a chat ignores it.
    store.append('chat', agentRow(3, 'running', 'item.started'))

    expect(agentRows(store)).toEqual([0, 20, 3])
    const replay = compactHistoryReplay(store.history('chat'))
    expect(replay.map(({ event }) => event.type)).toEqual([
      'turn.started',
      'item.completed',
      'turn.completed',
    ])
    expect(replay[1]!.event).toMatchObject({ item: { subagent: { toolUses: 20 } } })
    store.close()
  })

  it('still ends as interrupted when the app went away while it ran', () => {
    const { file, store } = onDisk()
    store.append('chat', started('t1'))
    for (let uses = 0; uses < 5; uses += 1) store.append('chat', agentRow(uses))
    store.close()

    const reopened = new Store(file)
    reopened.recoverInterruptedThreads()
    expect(reopened.itemSnapshot('chat', 'agent')).toMatchObject({
      subagent: { state: 'interrupted', toolUses: 4 },
    })
    reopened.close()
  })
})

describe('what a restore removed', () => {
  const undoRows = (file: string) => {
    const db = new DatabaseSync(file)
    const { rows } = db.prepare('SELECT count(*) AS rows FROM restore_undos').get() as {
      rows: number
    }
    db.close()
    return rows
  }
  const restored = () => {
    const context = onDisk()
    const seq = context.store.append('chat', started('t1'))
    context.store.append('chat', ended('t1'))
    const token = context.store.saveRestoreUndo('chat', seq, 'abc')
    return { ...context, seq, token }
  }

  it('goes when the next turn starts, whatever started it', () => {
    const { file, store, token } = restored()
    expect(undoRows(file)).toBe(1)
    store.append('chat', started('t2'))
    expect(undoRows(file)).toBe(0)
    expect(store.restoreUndo('chat', token)).toBeUndefined()
    store.close()
  })

  it('goes with the clean-up when an earlier release kept it, unless Undo still works', async () => {
    const passed = restored()
    passed.store.close()
    insertAll(passed.file, [started('t2')])
    const reopened = new Store(passed.file)
    await reopened.cleanUpSupersededEvents(async () => {})
    expect(undoRows(passed.file)).toBe(0)
    reopened.close()

    const waiting = restored()
    await waiting.store.cleanUpSupersededEvents(async () => {})
    waiting.store.applyRestoreUndo('chat', waiting.token)
    expect(waiting.store.history('chat')).toHaveLength(2)
    waiting.store.close()
  })
})

describe('what an earlier release kept', () => {
  it('goes in short steps, which a quit only interrupts', async () => {
    const { file, store } = onDisk()
    store.close()
    insertAll(file, [
      started('t1'),
      ...Array.from({ length: 500 }, (_, index) => patch('t1', index + 1)),
      ended('t1'),
      started('t2'),
      patch('t2', 3),
      patch('t2', 0),
    ])

    const first = new Store(file)
    // Nothing is rewritten while the store opens.
    expect(patches(first)).toHaveLength(502)
    let steps = 0
    await first.cleanUpSupersededEvents(async () => {
      steps += 1
      first.close()
    })
    expect(steps).toBe(1)

    const second = new Store(file)
    const left = patches(second).length
    expect(left).toBeGreaterThan(2)
    expect(left).toBeLessThan(502)
    await second.cleanUpSupersededEvents(async () => {})
    expect(patches(second)).toEqual([500, 0])
    second.close()
  })

  it('goes with "history compact", sub-agent rows included, but for what is still needed', () => {
    const { file, store } = onDisk()
    store.close()
    insertAll(file, [
      started('t1'),
      patch('t1', 1),
      patch('t1', 2),
      patch('t1', 3),
      agentRow(0, 'running', 'item.started'),
      agentRow(1),
      agentRow(2),
      agentRow(3, 'completed'),
      ended('t1'),
    ])
    const db = new DatabaseSync(file)
    const seqOf = (text: string) =>
      (
        db.prepare('SELECT seq FROM events WHERE instr(payload, ?) > 0').get(text) as {
          seq: number
        }
      ).seq
    // A provider's own history holds the first patch.
    db.prepare(
      'INSERT INTO provider_history_events (thread_id, event_key, event_seq) VALUES (?, ?, ?)',
    ).run('chat', 'patch', seqOf('diff.updated'))
    db.close()

    const reopened = new Store(file)
    reopened.addCheckpoint({
      threadId: 'chat',
      seq: seqOfRow(reopened, 1),
      commit: 'abc',
      label: 'While it ran',
    })
    expect(reopened.removeSupersededEvents()).toEqual({ turnDiffs: 1, subagentUpdates: 1 })
    expect(patches(reopened)).toEqual([1, 3])
    expect(agentRows(reopened)).toEqual([0, 1, 3])
    expect(reopened.removeSupersededEvents()).toEqual({ turnDiffs: 0, subagentUpdates: 0 })
    reopened.close()
  })
})

function seqOfRow(store: Store, toolUses: number): number {
  return store
    .history('chat')
    .find(
      ({ event }) => event.type === 'item.completed' && event.item.subagent?.toolUses === toolUses,
    )!.seq
}
