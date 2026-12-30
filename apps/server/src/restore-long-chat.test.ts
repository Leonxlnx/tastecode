import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DomainEventSchema, type DomainEvent } from '@harness/contracts'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { importedEvents } from './provider-history.js'
import type { WriteEvent } from './restore-scope.js'
import { DatabaseSync } from './sqlite.js'
import { Store, type RanCommandRow } from './store.js'

const root = mkdtempSync(path.join(os.tmpdir(), 'harness-restore-long-'))
afterEach(() => vi.restoreAllMocks())
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

/** Numbers that are the same in every run. */
function random(seed: number) {
  let state = seed
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
    return Math.floor((state / 2 ** 32) * below)
  }
}

const item = (
  type: 'item.started' | 'item.completed',
  id: string,
  turnId: string,
  more: Partial<Extract<DomainEvent, { type: 'item.completed' }>['item']> = {},
): DomainEvent => ({
  type,
  item: {
    id,
    turnId,
    type: 'command',
    status: type === 'item.started' ? 'started' : 'completed',
    createdAt: 1,
    ...more,
  },
})
const review = (
  type: 'approval.review.started' | 'approval.review.completed',
  id: string,
  turnId: string,
): DomainEvent => ({
  type,
  review: {
    id,
    turnId,
    status: type === 'approval.review.started' ? 'in_progress' : 'approved',
    description: 'A command',
    startedAt: 1,
  },
})

/** Whatever a chat's log can hold of things that begin and end, in any order. */
function anything(next: (below: number) => number): DomainEvent {
  const turnId = `turn-${next(4)}`
  const id = `n${next(5)}`
  const subagent = { id: 'helper', state: next(2) ? ('running' as const) : ('completed' as const) }
  const choices: Array<() => DomainEvent> = [
    () => ({
      type: 'turn.started',
      turn: { id: turnId, threadId: 'long', status: 'running', createdAt: 1 },
    }),
    () => ({ type: 'turn.completed', turnId, status: next(2) ? 'completed' : 'failed' }),
    () => item('item.started', id, turnId, { command: `run ${id}` }),
    () =>
      item('item.completed', id, turnId, {
        command: `run ${id}`,
        text: `"${turnId}" and "${id}"`,
        exitCode: next(2),
      }),
    () => item('item.started', `agent-${next(2)}`, turnId, { type: 'tool_call', subagent }),
    () => item('item.completed', `agent-${next(2)}`, turnId, { type: 'tool_call', subagent }),
    () => ({
      type: 'approval.requested',
      request: { id, kind: 'command', command: 'x', createdAt: 1 },
    }),
    () => ({ type: 'approval.resolved', id }),
    () => ({
      type: 'user_input.requested',
      request: {
        id,
        turnId,
        questions: [
          { id: 'q', header: 'h', question: 'q', allowOther: false, secret: false, options: null },
        ],
        autoResolutionMs: null,
        createdAt: 1,
      },
    }),
    () => ({ type: 'user_input.resolved', id }),
    // All rows of a review name the turn it is in.
    () => review('approval.review.started', `${turnId}-${id}`, turnId),
    () => review('approval.review.completed', `${turnId}-${id}`, turnId),
    () => ({ type: 'thread.error', threadId: 'long', message: `Error ${next(3)}` }),
    () => ({ type: 'item.delta', turnId, itemId: id, textDelta: 'more' }),
  ]
  return DomainEventSchema.parse(choices[next(choices.length)]!())
}

/** What the tables that a restore brings up to date hold of the chat. */
function derived(file: string) {
  const db = new DatabaseSync(file)
  try {
    return {
      // A lifecycle none of whose rows is left says nothing.
      lifecycles: db
        .prepare(
          `SELECT lifecycle_key, event_type, started_seq, terminal_seq, payload FROM recovery_lifecycles
           WHERE started_seq IS NOT NULL OR terminal_seq IS NOT NULL ORDER BY lifecycle_key`,
        )
        .all(),
      errors: db.prepare('SELECT * FROM recovery_errors').all(),
      inbox: db.prepare('SELECT * FROM inbox_events ORDER BY event_seq').all(),
    }
  } finally {
    db.close()
  }
}
const withStore = <T>(file: string, work: (store: Store) => T): T => {
  const store = new Store(file)
  try {
    return work(store)
  } finally {
    store.close()
  }
}

describe('going back in a long chat', () => {
  it('leaves the same state as a look at every row that is left', () => {
    let removed = 0
    for (let seed = 1; seed <= 20; seed += 1) {
      const next = random(seed)
      const file = path.join(root, `random-${seed}.db`)
      withStore(file, (store) => {
        store.addProject(root)
        store.addThread({ id: 'long', projectPath: root, provider: 'codex', title: 'Long' })
        // One in five has turns of a saved session in it.
        if (seed % 5 === 0) {
          const saved: DomainEvent[] = [
            {
              type: 'turn.started',
              turn: { id: 's', threadId: 'long', status: 'running', createdAt: 1 },
            },
            item('item.completed', 'saved', 's', { command: 'saved' }),
            { type: 'turn.completed', turnId: 's', status: 'completed' },
          ]
          store.mergeProviderHistory('long', 'r1', importedEvents(saved, 'long', []))
        }
        for (let round = 0; round < 3; round += 1) {
          for (let row = 0; row < 40; row += 1) store.append('long', anything(next))
          const seq = store.lastSeq('long') - next(35)
          removed += store.lastSeq('long') - seq
          store.saveRestoreUndo('long', seq, 'a'.repeat(40))
        }
      })
      const after = derived(file)
      const db = new DatabaseSync(file)
      db.exec(`DELETE FROM recovery_lifecycles; DELETE FROM recovery_errors; DELETE FROM inbox_events;
        DELETE FROM schema_migrations WHERE name IN ('recovery_lifecycles_v3', 'inbox_events_v2')`)
      db.close()
      withStore(file, () => undefined)
      expect(after, `seed ${seed}`).toEqual(derived(file))
      expect(after.inbox.length + after.lifecycles.length).toBeGreaterThan(0)
    }
    expect(removed).toBeGreaterThan(400)
  })

  it('leaves a turn that runs elsewhere to whoever runs it', () => {
    const file = path.join(root, 'elsewhere.db')
    const turns = () => derived(file).lifecycles.map((row) => row.lifecycle_key)
    let undo = ''
    withStore(file, (store) => {
      store.addProject(root)
      store.addThread({ id: 'long', projectPath: root, provider: 'codex', title: 'Long' })
      const turn = (id: string): DomainEvent => ({
        type: 'turn.started',
        turn: { id, threadId: 'long', status: 'running', createdAt: 1 },
      })
      store.mergeProviderHistory('long', 'r1', importedEvents([turn('open')], 'long', []))
      store.append('long', turn('kept'))
      const seq = store.lastSeq('long')
      store.append('long', turn('gone'))
      store.mergeProviderHistory(
        'long',
        'r2',
        importedEvents([turn('open'), turn('late')], 'long', []),
      )
      undo = store.saveRestoreUndo('long', seq, 'a'.repeat(40))
    })
    expect(turns()).toEqual(['turn:kept'])
    withStore(file, (store) => store.applyRestoreUndo('long', undo))
    expect(turns()).toEqual(['turn:gone', 'turn:kept'])
  })

  it.each([
    ['', false],
    [' that has turns of a saved session', true],
  ])('takes a short turn back without reading the chat before it%s', (_what, saved) => {
    withStore(path.join(root, `short-${saved}.db`), (store) => {
      store.addProject(root)
      store.addThread({ id: 'long', projectPath: root, provider: 'codex', title: 'Long' })
      const turn = (id: string, steps: number): DomainEvent[] => [
        { type: 'turn.started', turn: { id, threadId: 'long', status: 'running', createdAt: 1 } },
        ...Array.from({ length: steps }, (_, at) => [
          item('item.started', `${id}-${at}`, id, { command: 'x' }),
          item('item.completed', `${id}-${at}`, id, { command: 'x', text: 'y'.repeat(100) }),
        ]).flat(),
        { type: 'turn.completed', turnId: id, status: 'completed' },
      ]
      if (saved)
        store.mergeProviderHistory('long', 'r1', importedEvents(turn('saved', 100), 'long', []))
      for (const event of turn('old', 500)) store.append('long', event)
      const seq = store.lastSeq('long')
      for (const event of turn('new', 3)) store.append('long', event)
      const parse = vi.spyOn(JSON, 'parse')
      store.saveRestoreUndo('long', seq, 'a'.repeat(40))
      // The last rows are read again for what the list says of the chat, at most 200 of them.
      expect(parse.mock.calls.length).toBeLessThan(250)
      expect(store.lastSeq('long')).toBe(seq)
    })
  })

  it('keeps what it took out without one text for all of it', () => {
    const file = path.join(root, 'undo.db')
    const removed = () => {
      const db = new DatabaseSync(file)
      const { rows } = db.prepare('SELECT COUNT(*) AS rows FROM restore_undo_events').get() as {
        rows: number
      }
      db.close()
      return rows
    }
    withStore(file, (store) => {
      store.addProject(root)
      store.addThread({ id: 'long', projectPath: root, provider: 'codex', title: 'Long' })
      const saved = importedEvents(
        [
          {
            type: 'turn.started',
            turn: { id: 's', threadId: 'long', status: 'running', createdAt: 1 },
          },
          item('item.completed', 'saved', 's', { command: 'saved' }),
          { type: 'turn.completed', turnId: 's', status: 'completed' },
        ],
        'long',
        [],
      )
      store.append('long', item('item.completed', 'kept', 'turn', { command: 'x' }))
      const seq = store.lastSeq('long')
      store.mergeProviderHistory('long', 'r1', saved)
      for (let at = 0; at < 50; at += 1)
        store.append('long', item('item.completed', `i${at}`, 'turn', { text: 'y'.repeat(10_000) }))
      const before = store.history('long')
      const write = vi.spyOn(JSON, 'stringify')
      const undo = store.saveRestoreUndo('long', seq, 'a'.repeat(40))
      const longest = write.mock.results.map(({ value }) => String(value).length)
      expect(Math.max(0, ...longest)).toBeLessThan(1000)
      write.mockRestore()
      expect(store.lastSeq('long')).toBe(seq)
      expect(removed()).toBe(before.length - 1)

      store.applyRestoreUndo('long', undo)
      expect(store.history('long')).toEqual(before)
      // Nothing of it is left behind, either after the Undo or once the chat goes on.
      expect(removed()).toBe(0)
      store.saveRestoreUndo('long', seq, 'a'.repeat(40))
      store.append('long', {
        type: 'turn.started',
        turn: { id: 'next', threadId: 'long', status: 'running', createdAt: 2 },
      })
      expect(removed()).toBe(0)
    })
  })

  it('leaves alone what turns from before the message did elsewhere', async () => {
    const store = new Store(':memory:')
    try {
      store.addProject(root)
      store.addThread({ id: 'long', projectPath: root, provider: 'codex', title: 'Long' })
      const session = { id: 'long', workspacePath: root, title: 'Long', updatedAt: 1 }
      store.linkProviderHistory('codex', 'long', { ...session, createdAt: 1, revision: '1' })
      const turn = (id: string, createdAt: number): DomainEvent[] => [
        { type: 'turn.started', turn: { id, threadId: 'long', status: 'running', createdAt } },
        item('item.completed', `${id}-ran`, id, { command: `run ${id}`, createdAt }),
        item('item.completed', `${id}-agent`, id, {
          type: 'tool_call',
          subagent: { id: 'helper', state: 'completed' },
          createdAt,
        }),
        { type: 'turn.completed', turnId: id, status: 'completed' },
      ]
      const seq = store.lastSeq('long')
      for (const event of turn('own', 50_000)) store.append('long', event)
      // Read in long after the chat's own turn, one from before it and one from after.
      const saved = [...turn('old', 10_000), ...turn('new', 90_000)]
      store.mergeProviderHistory('long', 'r1', importedEvents(saved, 'long', []))
      await store.indexHistory('long')

      const ran: string[] = []
      await store.readWrites('long', seq, (event) => {
        if (event.type !== 'diff.updated') ran.push(event.item.id)
      })
      expect(ran).toEqual(['own-ran', 'import:new-ran'])
      const { itemIds, turnIds } = store.subagentRunsAfter('long', seq)
      expect([...itemIds]).toEqual(['own-agent', 'import:new-agent'])
      expect([...turnIds]).toEqual(['own', 'import:new'])
      store.saveRestoreUndo('long', seq, 'a'.repeat(40))
      const left = store.history('long').map(({ event }) => event)
      expect(left).toEqual(
        importedEvents(turn('old', 10_000), 'long', []).map(({ event }) => event),
      )
    } finally {
      store.close()
    }
  })

  it('takes back more sub-agents than a call takes arguments', async () => {
    const store = new Store(':memory:')
    try {
      store.addProject(root)
      store.addThread({ id: 'long', projectPath: root, provider: 'codex', title: 'Long' })
      store.append('long', item('item.completed', 'step', 'turn', { command: 'x' }))
      await store.indexHistory('long')
      const seq = store.lastSeq('long')
      const subagent = { id: 'helper', state: 'completed' as const }
      store.append('long', item('item.completed', 'agent', 'turn', { type: 'tool_call', subagent }))
      // Writing that many rows would take the test half a minute.
      const began = Array.from({ length: 200_000 }, (_, at) => [`i:${at}`, seq + 1 + at] as const)
      vi.spyOn(store, 'historyKeyFirstSeqs').mockReturnValue(new Map(began))
      expect(store.subagentRunsAfter('long', seq).itemIds).toEqual(new Set(['agent']))
    } finally {
      store.close()
    }
  })

  it('reads what the agent ran and wrote a few rows at a time', async () => {
    const store = new Store(':memory:')
    try {
      store.addProject(root)
      store.addThread({ id: 'long', projectPath: root, provider: 'codex', title: 'Long' })
      const next = random(7)
      for (let row = 0; row < 300; row += 1) store.append('long', anything(next))
      const middle = store.lastSeq('long') - 120
      const completed = store
        .history('long')
        .flatMap(({ seq, event }) =>
          event.type === 'item.completed' && event.item.command && seq <= middle
            ? [event.item]
            : [],
        )
      const written = store
        .history('long', middle)
        .flatMap(({ event }) =>
          (event.type === 'item.started' || event.type === 'item.completed') &&
          event.item.type === 'command'
            ? [event]
            : [],
        )
      // Every row takes longer than one slice may.
      let now = 0
      vi.spyOn(performance, 'now').mockImplementation(() => (now += 5))
      let others = 0
      const other = setInterval(() => (others += 1), 0)
      const ran: RanCommandRow[] = []
      await store.readCommands('long', middle, (row) => ran.push(row))
      const writes: WriteEvent[] = []
      await store.readWrites('long', middle, (event) => writes.push(event))
      clearInterval(other)

      expect(others).toBeGreaterThan(1)
      expect(completed.length).toBeGreaterThan(10)
      expect(ran).toEqual(
        completed.map(({ id, command, status, exitCode, text }) => ({
          id,
          command,
          cwd: null,
          status,
          exitCode,
          background: null,
          answered: text,
        })),
      )
      expect(writes).toEqual(written)
    } finally {
      store.close()
    }
  })
})
