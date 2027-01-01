import type { DomainEvent, ProviderId } from '@harness/contracts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CleanUpThread } from './clean-up-thread.js'
import { CleanUps } from './clean-ups.js'
import { runHistoryCli } from './history-cli.js'
import { readHistoryPage } from './history-tail.js'
import { compactHistoryReplay } from './history-replay.js'
import { importedEvents } from './provider-history.js'
import { orderProviderHistory } from './provider-history-order.js'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

const stores: Store[] = []
const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const store of stores.splice(0)) store.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const CHAT = 'external:codex:first'
const WHOLE = { bytes: 100_000_000, rows: 128 }

/** `more`: what the agent said in the turn after its answer. */
type Turn = { id: string; prompt: string; answer: string; at: number; more?: string }
const turn = (id: string, at: number, answer = `${id} answer`): Turn => ({
  id,
  at,
  prompt: `${id} prompt`,
  answer,
})

/** What a provider's history source says of a saved session: its title, and when it began. */
type Saved = { title?: string; createdAt?: number }

/** What a provider's history source returns for a saved session. */
function transcript(
  provider: ProviderId,
  turns: Turn[],
  { title = 'Saved', createdAt = 1 }: Saved = {},
): DomainEvent[] {
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: { id: 'saved', provider, workspacePath: '/project', title, createdAt },
    },
  ]
  for (const { id, prompt, answer, at, more } of turns) {
    const item = { turnId: id, type: 'message', status: 'completed', createdAt: at } as const
    events.push(
      { type: 'turn.started', turn: { id, threadId: 'saved', status: 'running', createdAt: at } },
      { type: 'item.completed', item: { ...item, id: `${id}-u`, role: 'user', text: prompt } },
      { type: 'item.completed', item: { ...item, id: `${id}-a`, role: 'assistant', text: answer } },
      ...(more === undefined
        ? []
        : [
            {
              type: 'item.completed' as const,
              item: { ...item, id: `${id}-m`, role: 'assistant' as const, text: more },
            },
          ]),
      {
        type: 'usage.updated',
        usage: {
          inputTokens: at,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: at,
        },
      },
      { type: 'turn.completed', turnId: id, status: 'completed' },
    )
  }
  return events
}
const entriesOf = (provider: ProviderId, turns: Turn[]) =>
  importedEvents(transcript(provider, turns), CHAT, [])

/** The parts of a build up to 0.5.1 that leave rows hidden, as that build wrote them. */
class ReleasedBuild {
  constructor(readonly db: InstanceType<typeof DatabaseSync>) {}

  read(provider: ProviderId, turns: Turn[], saved?: Saved): void {
    const entries = importedEvents(transcript(provider, turns, saved), CHAT, [])
    const db = this.db
    type Row = { event_key: string; payload: string; active: number }
    const previous = new Map(
      (
        db
          .prepare(
            `SELECT p.event_key, p.active, e.payload FROM provider_history_events p
             JOIN events e ON e.seq = p.event_seq WHERE p.thread_id = ? ORDER BY p.event_seq`,
          )
          .all(CHAT) as Row[]
      ).map((row) => [row.event_key, row]),
    )
    const restoredAt = db
      .prepare('SELECT restored_at AS at FROM threads WHERE id = ?')
      .get(CHAT)?.at
    db.exec('BEGIN')
    const retired = db
      .prepare(
        `UPDATE provider_history_events SET active = 0 WHERE thread_id = ? AND active = 1
         AND event_key NOT IN (SELECT value FROM json_each(?))`,
      )
      .run(CHAT, JSON.stringify(entries.map(({ key }) => key))).changes
    let turnAt = 1
    for (const { key, event } of entries) {
      const payload = JSON.stringify(event)
      const existing = previous.get(key)
      if (event.type === 'turn.started') turnAt = event.turn.createdAt
      if (
        !(retired && event.type === 'thread.started') &&
        ((existing?.active && existing.payload === payload) ||
          (restoredAt != null && turnAt <= Number(restoredAt)))
      )
        continue
      db.prepare(
        'UPDATE provider_history_events SET active = 0 WHERE thread_id = ? AND event_key = ?',
      ).run(CHAT, key)
      const seq = db
        .prepare('INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)')
        .run(CHAT, turnAt, payload).lastInsertRowid
      db.prepare(
        'INSERT INTO provider_history_events (thread_id, event_key, event_seq) VALUES (?, ?, ?)',
      ).run(CHAT, key, seq)
      if (event.type === 'usage.updated')
        db.prepare(
          'INSERT INTO usage_events (event_seq, thread_id, at, payload) VALUES (?, ?, 1, ?)',
        ).run(seq, CHAT, payload)
      if (event.type === 'turn.completed')
        db.prepare('INSERT INTO history_state_events VALUES (?, ?, ?)').run(CHAT, event.type, seq)
    }
    db.exec(
      `DELETE FROM usage_events WHERE event_seq IN
         (SELECT event_seq FROM provider_history_events WHERE active = 0)`,
    )
    db.exec('COMMIT')
  }

  move(provider: ProviderId, session: string): void {
    this.db
      .prepare(
        `INSERT INTO left_provider_sessions (provider, session_id, thread_id, left_at)
         SELECT provider, provider_session_id, id, 1 FROM threads WHERE id = ?`,
      )
      .run(CHAT)
    this.db
      .prepare('UPDATE threads SET provider = ?, provider_session_id = ? WHERE id = ?')
      .run(provider, session, CHAT)
    this.db.prepare('DELETE FROM provider_history WHERE thread_id = ?').run(CHAT)
  }

  /** Takes out what follows `seq`, as a restore does, so that it can be undone. */
  restoreTo(seq: number): void {
    const rows = this.db
      .prepare(
        `SELECT e.*, p.event_key, p.active FROM events e
         LEFT JOIN provider_history_events p ON p.event_seq = e.seq
         WHERE e.thread_id = ? AND e.seq > ? ORDER BY e.seq`,
      )
      .all(CHAT, seq)
    this.db
      .prepare(
        `INSERT INTO restore_undos
           (token, thread_id, checkpoint_seq, snapshot_commit, events_json, checkpoints_json)
         VALUES ('undo', ?, ?, 'commit', ?, '[]')`,
      )
      .run(CHAT, seq, JSON.stringify(rows))
    this.db.prepare('DELETE FROM events WHERE thread_id = ? AND seq > ?').run(CHAT, seq)
  }

  /** Goes back to a point after everything that was read so far. */
  restoredAt(at: number): void {
    this.db.prepare('UPDATE threads SET restored_at = ? WHERE id = ?').run(at, CHAT)
  }

  /** Builds between 0.5.1 and 0.6.4 made what the chat showed its own as it moved. */
  moveKeepingTurns(provider: ProviderId, session: string): void {
    this.move(provider, session)
    this.db.exec('DELETE FROM provider_history_events WHERE active = 1')
  }
}

/** A database as `written` by the released build, not opened by this one yet. */
function written(write: (released: ReleasedBuild) => void): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-moved-imports-'))
  roots.push(root)
  const location = path.join(root, 'tastecode.db')
  const before = new Store(location)
  before.addProject(root)
  before.addProviderThread(CHAT, 'codex', {
    id: 'first',
    workspacePath: root,
    title: 'Saved',
    createdAt: 1,
    updatedAt: 2,
    revision: '1',
  })
  before.close()
  const raw = new DatabaseSync(location)
  // The released build opened this database last, so nothing has looked for hidden rows.
  raw.prepare("DELETE FROM app_settings WHERE key = 'unsearched_moves_v1'").run()
  write(new ReleasedBuild(raw))
  raw.close()
  return location
}

function opened(write: (released: ReleasedBuild) => void) {
  const location = written(write)
  return { store: open(location), location }
}

function open(location: string): Store {
  const store = new Store(location)
  stores.push(store)
  return store
}

function close(store: Store): void {
  store.close()
  stores.splice(stores.indexOf(store), 1)
}

/** The messages a window shows, in its order. */
const shown = (store: Store): string[] =>
  orderProviderHistory(compactHistoryReplay(store.history(CHAT))).flatMap(({ event }) =>
    event.type === 'item.completed' && event.item.type === 'message' ? [event.item.text ?? ''] : [],
  )

/** The same as the newest page of the chat gives it, which goes by the index. */
const paged = async (store: Store): Promise<string[]> =>
  (await readHistoryPage(store, CHAT, { turnLimit: 100 }, WHOLE)).events.flatMap(({ event }) =>
    event.type === 'item.completed' && event.item.type === 'message' ? [event.item.text ?? ''] : [],
  )

/** What the database holds, read through a connection of its own. */
function stored<T>(location: string, sql: string): T[] {
  const raw = new DatabaseSync(location)
  try {
    return raw.prepare(sql).all() as T[]
  } finally {
    raw.close()
  }
}

/** Imported rows that are stored but not shown, by the text they hold. */
const hidden = (location: string): string[] =>
  stored<{ text: string }>(
    location,
    `SELECT json_extract(e.payload, '$.item.text') AS text FROM provider_history_events p
     JOIN events e ON e.seq = p.event_seq WHERE p.active = 0 AND text IS NOT NULL ORDER BY e.seq`,
  ).map(({ text }) => text)
const unsearched = (location: string) =>
  stored<{ value: string }>(
    location,
    "SELECT value FROM app_settings WHERE key = 'unsearched_moves_v1'",
  )[0]?.value

const both = (...ids: string[]) => ids.flatMap((id) => [`${id} prompt`, `${id} answer`])

/** Read from Codex, moved to Claude and read there. */
const movedOnce = (released: ReleasedBuild) => {
  released.read('codex', [turn('one', 10), turn('two', 20)])
  released.move('claude-code', 'second')
  released.read('claude-code', [turn('three', 30)])
}

describe('turns that moving an imported chat hid', () => {
  it('returns them once, in their order and to every index, in the clean-up thread', async () => {
    const { store, location } = opened(movedOnce)
    const own = vi.spyOn(CleanUps.prototype, 'step')
    // Whoever opens the chat first gets what it shows without waiting for the rest.
    expect(await paged(store)).toEqual(both('three'))
    expect(unsearched(location)).toBe(JSON.stringify([CHAT]))
    const seen = store.lastSeq(CHAT)
    const returned = vi.fn()
    store.onTurnsReturned(returned)
    await store.returnHiddenImports()

    expect(own).not.toHaveBeenCalled()
    expect(returned.mock.calls).toEqual([[CHAT]])
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
    expect(await paged(store)).toEqual(both('one', 'two', 'three'))
    // A window that showed the chat before is told to load it again, and only once.
    expect(store.historyRewrittenAfter(CHAT, seen)).toBe(true)
    expect(store.historyRewrittenAfter(CHAT, store.lastSeq(CHAT))).toBe(false)
    expect(store.searchSessions({ query: 'two' }).results).toHaveLength(2)
    expect(store.usageEvents().map(({ usage, provider }) => [provider, usage.inputTokens])).toEqual(
      [
        ['codex', 10],
        ['codex', 20],
        ['claude-code', 30],
      ],
    )
    expect(hidden(location)).toEqual([])
    expect(unsearched(location)).toBe('[]')
    expect(stored(location, 'PRAGMA foreign_key_check')).toEqual([])

    close(store)
    const next = open(location)
    next.onTurnsReturned(returned)
    await next.returnHiddenImports()
    await next.removeReplacedImports()
    expect(returned).toHaveBeenCalledTimes(1)
    expect(shown(next)).toEqual(both('one', 'two', 'three'))
  })

  it('does the same on its own thread when no other one starts', async () => {
    vi.spyOn(CleanUpThread.prototype, 'step').mockResolvedValue(undefined)
    const { store, location } = opened(movedOnce)
    await store.returnHiddenImports()
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
    expect(hidden(location)).toEqual([])
  })

  it('returns only the newest version of an entry, and removes the older ones', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10, 'draft')])
      released.read('codex', [turn('one', 10, 'final'), turn('two', 20)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('three', 30)])
    })
    await store.returnHiddenImports()
    expect(shown(store)).toEqual(['one prompt', 'final', ...both('two', 'three')])
    expect(hidden(location)).toEqual(['draft'])
    // The older version is known to be replaced, so the clean-up may take it.
    await store.removeReplacedImports()
    expect(hidden(location)).toEqual([])
    expect(shown(store)).toEqual(['one prompt', 'final', ...both('two', 'three')])
  })

  it('never returns what a later read of the same session took out', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('kept', 10), turn('withdrawn', 20)])
      // Taken back in Codex. From here on nothing says which of the older rows went with it.
      released.read('codex', [turn('kept', 10), turn('again', 30)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('three', 40)])
    })
    await store.returnHiddenImports()
    expect(shown(store)).toEqual(both('again', 'three'))
    expect(hidden(location)).toEqual(both('kept', 'withdrawn'))
    // What cannot be told apart stays stored.
    await store.removeReplacedImports()
    expect(hidden(location)).toEqual(both('kept', 'withdrawn'))
  })

  it('keeps hidden turns stored when the clean-up runs without having looked for them', async () => {
    const { store, location } = opened(movedOnce)
    expect(await store.removeReplacedImports()).toBe(0)
    expect(hidden(location)).toEqual(both('one', 'two'))
  })

  it('returns nothing after a move between two accounts, whose session can hold a copy', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10)])
      released.move('codex', 'fork')
      released.read('codex', [{ ...turn('one', 10), id: 'one-copy' }, turn('two', 20)])
    })
    const returned = vi.fn()
    store.onTurnsReturned(returned)
    await store.returnHiddenImports()
    expect(returned).not.toHaveBeenCalled()
    expect(shown(store)).toEqual(both('one', 'two'))
    await store.removeReplacedImports()
    expect(hidden(location)).toEqual(both('one'))
  })

  it('returns a chat whose title changed between two reads, whole', async () => {
    const { store, location } = opened((released) => {
      released.read('claude-code', [turn('one', 10), turn('two', 20)])
      // The title is part of what a read begins with, so that is stored again without any loss.
      const longer = { ...turn('two', 20), more: 'the rest' }
      released.read('claude-code', [turn('one', 10), longer], { title: 'Named since' })
      released.read('claude-code', [turn('one', 10), longer], { title: 'Named again' })
      released.move('codex', 'second')
      released.read('codex', [turn('three', 30)])
    })
    await store.returnHiddenImports()
    const texts = [...both('one', 'two'), 'the rest', ...both('three')]
    expect(shown(store)).toEqual(texts)
    expect(await paged(store)).toEqual(texts)
    expect(hidden(location)).toEqual([])
  })

  it('returns a turn that went on after a read took something out, and those before it', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10), turn('two', 20), turn('withdrawn', 30)])
      const longer = { ...turn('two', 20), more: 'the rest' }
      released.read('codex', [turn('one', 10), longer, turn('again', 40)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('three', 50)])
    })
    await store.returnHiddenImports()
    expect(shown(store)).toEqual([...both('one', 'two'), 'the rest', ...both('again', 'three')])
    expect(hidden(location)).toEqual(both('withdrawn'))
  })

  it('returns a turn once that Codex named after its place before it had an id', async () => {
    for (const title of ['Saved', 'Named since']) {
      const { store, location } = opened((released) => {
        const unnamed = { ...turn('two', 20, 'two so far'), id: 'first:turn:1' }
        released.read('codex', [turn('one', 10), unnamed])
        released.read('codex', [turn('one', 10), turn('two', 20)], { title })
        released.move('claude-code', 'second')
        released.read('claude-code', [turn('three', 30)])
      })
      await store.returnHiddenImports()
      expect(shown(store)).toEqual(both('one', 'two', 'three'))
      expect(hidden(location)).toEqual(['two prompt', 'two so far'])
    }
  })

  it('returns what a chat said before it moved to a new session of its provider', async () => {
    for (const provider of ['codex', 'grok'] as const) {
      const { store, location } = opened((released) => {
        released.read(provider, [turn('one', 10), turn('two', 20)])
        released.move(provider, 'second')
        released.read(provider, [turn('three', 30)], { createdAt: 25 })
      })
      await store.returnHiddenImports()
      expect(shown(store)).toEqual(both('one', 'two', 'three'))
      expect(await paged(store)).toEqual(both('one', 'two', 'three'))
      expect(hidden(location)).toEqual([])
    }
    // Another provider's session in between was never read.
    const { store } = opened((released) => {
      released.read('codex', [turn('one', 10), turn('two', 20)])
      released.move('claude-code', 'second')
      released.move('codex', 'third')
      released.read('codex', [turn('three', 30)], { createdAt: 25 })
    })
    await store.returnHiddenImports()
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
  })

  it('tells a copied session from a new one by its prompts and their order', async () => {
    const copy = (id: string, at: number) => ({ ...turn(id, at), id: `${id}-copy` })
    const copied = opened((released) => {
      released.read('codex', [turn('one', 10), turn('two', 20)])
      released.move('codex', 'fork')
      const turns = [copy('one', 11), copy('two', 21), turn('three', 30)]
      released.read('codex', turns, { createdAt: 25 })
      released.move('claude-code', 'third')
      released.read('claude-code', [turn('four', 40)])
    })
    await copied.store.returnHiddenImports()
    expect(shown(copied.store)).toEqual(both('one', 'two', 'three', 'four'))
    expect(hidden(copied.location)).toEqual(both('one', 'two'))

    const asked = opened((released) => {
      released.read('codex', [turn('one', 10), turn('two', 20)])
      released.move('codex', 'new')
      released.read('codex', [copy('two', 30), copy('one', 40)], { createdAt: 25 })
    })
    await asked.store.returnHiddenImports()
    expect(shown(asked.store)).toEqual(both('one', 'two', 'two', 'one'))

    // The same words, answered anew.
    const again = opened((released) => {
      released.read('codex', [turn('one', 10)])
      released.move('codex', 'new')
      released.read('codex', [{ ...copy('one', 30), answer: 'another answer' }], { createdAt: 25 })
    })
    await again.store.returnHiddenImports()
    expect(shown(again.store)).toEqual([...both('one'), 'one prompt', 'another answer'])
  })

  it('returns a turn once that was copied under its name first, and then under another', async () => {
    const { store } = opened((released) => {
      released.read('codex', [turn('one', 10)])
      released.move('codex', 'carried')
      released.read('codex', [turn('one', 10), turn('two', 20)], { createdAt: 15 })
      released.move('codex', 'fork')
      const copies = ['one', 'two'].map((id, index) => ({
        ...turn(id, 11 + 10 * index),
        id: `${id}-copy`,
      }))
      released.read('codex', [...copies, turn('three', 30)], { createdAt: 25 })
      released.move('claude-code', 'last')
      released.read('claude-code', [turn('four', 40)])
    })
    await store.returnHiddenImports()
    expect(shown(store)).toEqual(both('one', 'two', 'three', 'four'))
  })

  it('knows a session carried under its names after a read that brought nothing new', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10), turn('withdrawn', 20)])
      released.read('codex', [turn('one', 10)])
      released.move('codex', 'carried')
      const longer = { ...turn('one', 10), more: 'the rest' }
      released.read('codex', [longer, turn('two', 30)], { createdAt: 25 })
      released.move('claude-code', 'last')
      released.read('claude-code', [turn('three', 40)])
    })
    await store.returnHiddenImports()
    expect(shown(store)).toEqual([...both('one'), 'the rest', ...both('two', 'three')])
    expect(hidden(location)).toEqual(both('withdrawn'))
  })

  it('returns the turns a copied session went on with under their names', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10), turn('two', 20)])
      released.move('codex', 'copy')
      const longer = { ...turn('two', 20), more: 'the rest' }
      released.read('codex', [turn('one', 10), longer, turn('three', 30)], { createdAt: 25 })
      released.move('claude-code', 'third')
      released.read('claude-code', [turn('four', 40)])
    })
    await store.returnHiddenImports()
    const texts = [...both('one', 'two'), 'the rest', ...both('three', 'four')]
    expect(shown(store)).toEqual(texts)
    expect(hidden(location)).toEqual([])
  })

  it('returns what the read hid that a restore took back out', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10), turn('two', 20)])
      const last = released.db.prepare('SELECT MAX(seq) AS seq FROM events').get()!
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('three', 30)])
      released.restoreTo(Number(last.seq))
    })
    expect(shown(store)).toEqual([])
    await store.returnHiddenImports()
    expect(shown(store)).toEqual(both('one', 'two'))
    expect(hidden(location)).toEqual([])
    store.applyRestoreUndo(CHAT, 'undo')
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
    expect(await paged(store)).toEqual(both('one', 'two', 'three'))
  })

  it('returns the turns of every provider a chat moved on from, also when it moved back', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('two', 20)])
      released.move('codex', 'third')
      released.read('codex', [turn('three', 30)])
    })
    await store.returnHiddenImports()
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
    expect(hidden(location)).toEqual([])
  })

  it('leaves a chat alone that moved but was not read since', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10, 'draft')])
      released.read('codex', [turn('one', 10)])
      released.move('claude-code', 'second')
    })
    const returned = vi.fn()
    store.onTurnsReturned(returned)
    await store.returnHiddenImports()
    await store.removeReplacedImports()
    expect(returned).not.toHaveBeenCalled()
    expect(shown(store)).toEqual(both('one'))
    expect(hidden(location)).toEqual([])
  })

  it('leaves a chat alone that never moved, and keeps what its reads took out', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10), turn('changed', 15, 'draft')])
      released.read('codex', [turn('changed', 15, 'final'), turn('two', 20)])
    })
    expect(unsearched(location)).toBe('[]')
    await store.returnHiddenImports()
    const texts = ['changed prompt', 'final', ...both('two')]
    expect(shown(store)).toEqual(texts)
    expect(hidden(location)).toEqual([...both('one'), 'draft'])
    await store.removeReplacedImports()
    // Only for the draft is there a newer version.
    expect(hidden(location)).toEqual(both('one'))
    expect(shown(store)).toEqual(texts)
  })

  it('shows the half of a restored chat again that a read of its other file hid', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10), turn('two', 20)])
      released.restoredAt(50)
      // That build read one of the session's two files at a time, and both are older.
      released.read('codex', [turn('three', 30)])
    })
    expect(shown(store)).toEqual([])
    await store.returnHiddenImports()
    await store.removeReplacedImports()
    expect(hidden(location)).toEqual(both('one', 'two'))

    const seen = store.lastSeq(CHAT)
    const whole = entriesOf('codex', [turn('one', 10), turn('two', 20), turn('three', 30)])
    expect(store.mergeProviderHistory(CHAT, '2', whole)).toBe(true)
    expect(shown(store)).toEqual(both('one', 'two'))
    expect(await paged(store)).toEqual(both('one', 'two'))
    expect(hidden(location)).toEqual([])
    expect(store.historyRewrittenAfter(CHAT, seen)).toBe(true)
    expect(store.historyRewrittenAfter(CHAT, store.lastSeq(CHAT))).toBe(false)
    expect(store.searchSessions({ query: 'two' }).results).toHaveLength(2)
    expect(store.usageEvents().map(({ usage }) => usage.inputTokens)).toEqual([10, 20])
    expect(store.mergeProviderHistory(CHAT, '2', whole)).toBe(false)
  })

  it('keeps the rows of a chat whose turns a newer reader tells apart', async () => {
    // Codex before 0.100 saved no turns, and builds up to 0.5.1 took such a session for one.
    const session = (split: boolean, last = 'two answer') => {
      const events = transcript('codex', [])
      const turnIds = split ? ['S:turn:0', 'S:turn:1'] : ['S:turn:0', 'S:turn:0']
      for (const [index, name] of ['one', 'two'].entries()) {
        const at = 10 * (index + 1)
        const id = turnIds[index]!
        if (split || index === 0)
          events.push({
            type: 'turn.started',
            turn: { id, threadId: 'saved', status: 'running', createdAt: at },
          })
        const texts = [`${name} prompt`, 'src', index === 0 ? 'one answer' : last]
        for (const [step, text] of texts.entries())
          events.push({
            type: 'item.completed',
            item: {
              id: `${id}:item:${index * 3 + step}`,
              turnId: id,
              status: 'completed',
              createdAt: at + step,
              ...(step === 1
                ? ({ type: 'command', command: 'ls', text } as const)
                : ({ type: 'message', role: step === 0 ? 'user' : 'assistant', text } as const)),
            },
          })
        if (split || index === 1)
          events.push({ type: 'turn.completed', turnId: id, status: 'completed' })
      }
      return importedEvents(events, CHAT, [])
    }
    const rows = (location: string) =>
      stored<{ active: number; count: number }>(
        location,
        'SELECT active, count(*) AS count FROM provider_history_events GROUP BY active',
      )
    const asOne = (store: Store) => store.mergeProviderHistory(CHAT, '1', session(false, 'draft'))

    const plain = opened(() => {})
    asOne(plain.store)
    // An older version of an entry, as an older build left it.
    const raw = new DatabaseSync(plain.location)
    const answer = "event_key = 'item:import:S:turn:0:item:5'"
    raw.exec(`
      INSERT INTO events (thread_id, at, payload) SELECT events.thread_id, at, payload FROM events
        JOIN provider_history_events ON seq = event_seq WHERE ${answer};
      INSERT INTO provider_history_events (thread_id, event_key, event_seq)
        SELECT '${CHAT}', event_key, (SELECT MAX(seq) FROM events)
        FROM provider_history_events WHERE ${answer};
      UPDATE provider_history_events SET active = 0
        WHERE ${answer} AND event_seq < (SELECT MAX(seq) FROM events)`)
    raw.close()
    plain.store.mergeProviderHistory(CHAT, '2', session(true, 'draft'))
    expect(shown(plain.store)).toEqual(['one prompt', 'one answer', 'two prompt', 'draft'])
    expect(await paged(plain.store)).toEqual(['one prompt', 'one answer', 'two prompt', 'draft'])
    expect(plain.store.searchSessions({ query: 'answer' }).results).toHaveLength(1)
    expect(await plain.store.removeReplacedImports()).toBe(1)
    expect(rows(plain.location)).toEqual([{ active: 1, count: session(true).length }])
    expect(plain.store.mergeProviderHistory(CHAT, '2', session(true, 'draft'))).toBe(false)

    // What a read really lacks is still only hidden.
    plain.store.mergeProviderHistory(CHAT, '3', session(false))
    expect(hidden(plain.location)).toEqual(['draft'])

    // A restore keeps out what was said before it, so nothing new takes the place of these.
    const restored = opened(() => {})
    asOne(restored.store)
    const other = new DatabaseSync(restored.location)
    new ReleasedBuild(other).restoredAt(50)
    other.close()
    restored.store.mergeProviderHistory(CHAT, '2', session(true, 'draft'))
    expect(shown(restored.store)).toEqual(['one prompt', 'one answer', 'two prompt', 'draft'])
    expect(hidden(restored.location)).toEqual([])
  })

  it('looks through the rows of a chat again only once it has a newer one', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('gone', 5), turn('one', 10, 'draft')])
      released.read('codex', [turn('one', 10, 'final')])
    })
    const looks = () => {
      const db = new DatabaseSync(location)
      const prepare = db.prepare.bind(db)
      let pages = 0
      let removed = 0
      vi.spyOn(db, 'prepare').mockImplementation((sql) => {
        const statement = prepare(sql)
        const all = statement.all.bind(statement) as (...args: unknown[]) => never
        if (sql.includes('ORDER BY event_seq DESC'))
          statement.all = ((...args: unknown[]) => {
            pages += 1
            return all(...args)
          }) as never
        return statement
      })
      const cleanUps = new CleanUps(db)
      for (let more = true; more;) {
        const step = cleanUps.step('replacedImports')
        removed += step.removed
        more = step.more
      }
      db.close()
      return { pages, removed }
    }
    expect(looks()).toEqual({ pages: 1, removed: 2 })
    expect(hidden(location)).toEqual(both('gone'))
    expect(looks()).toEqual({ pages: 0, removed: 0 })

    const raw = new DatabaseSync(location)
    new ReleasedBuild(raw).read('codex', [turn('gone', 5), turn('one', 10, 'final')])
    raw.close()
    expect(looks()).toMatchObject({ pages: 1 })
    expect(hidden(location)).toEqual([])
    expect(shown(store)).toEqual([...both('gone'), 'one prompt', 'final'])

    // A move marks what is replaced, whatever is new in the chat.
    const again = new DatabaseSync(location)
    again.exec(`UPDATE provider_history_events SET active = 0, event_key = 'replaced'
      WHERE event_key = 'item:import:gone-u'`)
    again.close()
    expect(looks()).toEqual({ pages: 1, removed: 1 })
  })

  it('shows what a restore left of an entry, until the restore is undone', async () => {
    let checkpoint = 0
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10, 'draft')])
      const last = released.db.prepare('SELECT MAX(seq) AS seq FROM events').get()!
      checkpoint = Number(last.seq)
      released.read('codex', [turn('one', 10, 'final')])
    })
    // That build stored the newer version after the point the chat goes back to.
    const undo = store.saveRestoreUndo(CHAT, checkpoint, 'commit')
    expect(shown(store)).toEqual(['one prompt'])
    const entries = entriesOf('codex', [turn('one', 10, 'final')])
    expect(store.mergeProviderHistory(CHAT, '2', entries)).toBe(true)
    expect(shown(store)).toEqual(['one prompt', 'draft'])
    expect(await paged(store)).toEqual(['one prompt', 'draft'])
    store.applyRestoreUndo(CHAT, undo)
    expect(shown(store)).toEqual(['one prompt', 'final'])
    expect(await paged(store)).toEqual(['one prompt', 'final'])
    expect(hidden(location)).toEqual(['draft'])
    await store.removeReplacedImports()
    expect(hidden(location)).toEqual([])
  })

  it('shows what a read of a cut file hid in its old place, before what was said since', async () => {
    const { store, location } = opened((released) =>
      released.read('codex', [turn('one', 10), turn('two', 20, 'draft')]),
    )
    const whole = [turn('one', 10), turn('two', 20, 'final')]
    const first = store.usageEvents().length
    store.mergeProviderHistory(CHAT, '2', entriesOf('codex', [turn('one', 10)]))
    expect(shown(store)).toEqual(both('one'))
    expect(await paged(store)).toEqual(both('one'))
    expect(store.searchSessions({ query: 'draft' }).results).toEqual([])
    expect(store.usageEvents()).toHaveLength(first - 1)
    expect(hidden(location)).toEqual(['two prompt', 'draft'])

    const checkpoint = store.lastSeq(CHAT)
    store.append(CHAT, { type: 'thread.error', threadId: CHAT, message: 'said since' })
    await store.mergeProviderHistoryInSlices(CHAT, '3', entriesOf('codex', whole), {
      proceed: () => true,
    })
    const texts = [...both('one'), 'two prompt', 'final']
    expect(shown(store)).toEqual(texts)
    expect(await paged(store)).toEqual(texts)
    expect(store.usageEvents()).toHaveLength(first)
    expect(hidden(location)).toEqual([])
    // So a restore to that point takes none of it out.
    store.saveRestoreUndo(CHAT, checkpoint, 'commit')
    expect(shown(store)).toEqual(texts)
    expect(stored(location, 'PRAGMA foreign_key_check')).toEqual([])
  })

  it('brings no older version back in a chat whose turns became its own as it moved', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10, 'draft'), turn('withdrawn', 15)])
      released.read('codex', [turn('one', 10, 'final'), turn('two', 20)])
      released.read('codex', [turn('one', 10, 'final'), turn('two', 20, 'longer')])
      released.moveKeepingTurns('claude-code', 'second')
      released.read('claude-code', [turn('three', 30)])
    })
    const tokens = store.usageEvents().length
    const returned = vi.fn()
    store.onTurnsReturned(returned)
    await store.returnHiddenImports()
    expect(returned).not.toHaveBeenCalled()
    const now = ['one prompt', 'final', 'two prompt', 'longer', ...both('three')]
    expect(shown(store)).toEqual(now)
    expect(store.usageEvents()).toHaveLength(tokens)
    await store.removeReplacedImports()
    expect(shown(store)).toEqual(now)
    expect(hidden(location)).toEqual(both('withdrawn'))
  })

  it('goes on with a database whose hidden rows are gone, wholly or in part', async () => {
    for (const gone of ['active = 0', "active = 0 AND event_key LIKE '%one%'"]) {
      const { store, location } = opened((released) => {
        movedOnce(released)
        released.db.exec(
          `DELETE FROM events WHERE seq IN
             (SELECT event_seq FROM provider_history_events WHERE ${gone})`,
        )
      })
      await store.returnHiddenImports()
      await store.removeReplacedImports()
      expect(unsearched(location)).toBe('[]')
      expect(hidden(location)).toEqual([])
      expect(shown(store)).toEqual(gone === 'active = 0' ? both('three') : both('two', 'three'))
    }
  })

  it('searches nothing another build has searched, and goes on with what it left', async () => {
    const done = opened((released) => {
      movedOnce(released)
      released.db.exec("INSERT INTO app_settings VALUES ('unsearched_moves_v1', '[]')")
    })
    await done.store.returnHiddenImports()
    expect(shown(done.store)).toEqual(both('three'))
    await done.store.removeReplacedImports()
    expect(hidden(done.location)).toEqual(both('one', 'two'))

    // Closed in the middle: the older version is marked, and the newest turn is back.
    const half = opened((released) => {
      released.read('codex', [turn('one', 10, 'draft'), turn('two', 20)])
      released.read('codex', [turn('one', 10, 'final'), turn('two', 20)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('three', 30)])
      const rows = (like: string) => `SELECT event_seq FROM provider_history_events
        JOIN events ON seq = event_seq WHERE payload LIKE '%${like}%'`
      released.db.exec(`
        INSERT INTO app_settings VALUES ('unsearched_moves_v1', '["${CHAT}"]');
        UPDATE provider_history_events SET event_key = 'replaced'
          WHERE event_seq IN (${rows('draft')});
        DELETE FROM provider_history_events WHERE event_seq IN (${rows('import:two')})`)
    })
    await half.store.returnHiddenImports()
    expect(shown(half.store)).toEqual(['one prompt', 'final', ...both('two', 'three')])
    expect(hidden(half.location)).toEqual(['draft'])
  })

  it('goes on where a quit stopped it, without returning an older version', async () => {
    // Steps here, where the clock can be slowed: each look at it finds a step's time used up.
    vi.spyOn(CleanUpThread.prototype, 'step').mockResolvedValue(undefined)
    const turns = Array.from({ length: 6 }, (_, index) => turn(`t${index}`, 10 + index))
    const { store, location } = opened((released) => {
      released.read(
        'codex',
        turns.map((each) => ({ ...each, answer: 'draft' })),
      )
      released.read('codex', turns)
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('last', 100)])
    })
    let clock = 0
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 50))
    const returned = vi.fn()
    store.onTurnsReturned(returned)
    await store.returnHiddenImports(async () => {
      const back = hidden(location).filter((text) => text !== 'draft').length < 8
      // What the server kept of the chat in memory must not outlive this.
      store.saveReplaySnapshot(CHAT, store.lastSeq(CHAT), store.history(CHAT))
      if (back) store.close()
    })
    expect(returned).not.toHaveBeenCalled()
    stores.splice(stores.indexOf(store), 1)

    const next = open(location)
    next.onTurnsReturned(returned)
    expect(next.replaySnapshotBase(CHAT)).toBeUndefined()
    // Every older version is marked by then, and some of the newest are back.
    expect(shown(next).length).toBeGreaterThan(2)
    expect(shown(next).length).toBeLessThan(14)
    await next.returnHiddenImports()
    now.mockRestore()
    expect(returned.mock.calls).toEqual([[CHAT]])
    expect(shown(next)).toEqual(both(...turns.map(({ id }) => id), 'last'))
    expect(await paged(next)).toEqual(both(...turns.map(({ id }) => id), 'last'))
    expect(next.usageEvents()).toHaveLength(7)
    expect(hidden(location)).toEqual(turns.map(() => 'draft'))
  })

  it('returns them before a read or a restore changes the rows it goes by', async () => {
    const earlier = (released: ReleasedBuild) => {
      released.read('codex', [turn('one', 10)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('two', 20), turn('three', 30)])
    }
    const entries = entriesOf('claude-code', [turn('two', 20)])
    const read = opened(earlier).store
    expect(read.mergeProviderHistory(CHAT, '2', entries)).toBe(true)
    expect(shown(read)).toEqual(both('one', 'two'))

    const sliced = opened(earlier).store
    const returned = vi.fn()
    sliced.onTurnsReturned(returned)
    await sliced.mergeProviderHistoryInSlices(CHAT, '2', entries, { proceed: () => true })
    expect(returned.mock.calls).toEqual([[CHAT]])
    expect(shown(sliced)).toEqual(both('one', 'two'))

    const restored = opened(earlier).store
    const answer = restored
      .history(CHAT)
      .find(({ event }) => event.type === 'item.completed' && event.item.text === 'two answer')!
    const undo = restored.saveRestoreUndo(CHAT, answer.seq, 'commit')
    expect(shown(restored)).toEqual(both('one', 'two'))
    restored.applyRestoreUndo(CHAT, undo)
    expect(shown(restored)).toEqual(both('one', 'two', 'three'))
  })

  it('leaves a restore made before the update undoable', async () => {
    const { store } = opened((released) => {
      movedOnce(released)
      const { seq } = released.db.prepare('SELECT MAX(seq) AS seq FROM events').get() as {
        seq: number
      }
      released.read('claude-code', [turn('three', 30), turn('four', 40)])
      released.restoreTo(seq)
    })
    const seen = store.lastSeq(CHAT)
    await store.returnHiddenImports()
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
    expect(store.historyRewrittenAfter(CHAT, seen)).toBe(true)
    store.applyRestoreUndo(CHAT, 'undo')
    expect(shown(store)).toEqual(both('one', 'two', 'three', 'four'))
    expect(await paged(store)).toEqual(both('one', 'two', 'three', 'four'))
  })

  it('returns them before `harness history` writes an export or an archive', async () => {
    const exported = written(movedOnce)
    const folder = path.dirname(exported)
    const env = { HARNESS_DATA_DIR: folder }
    const archive = (name: string): string => path.join(folder, name)
    /** The messages an archive holds, and which of its rows are not shown. */
    const saved = (name: string) => {
      const lines = readFileSync(archive(name), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { table?: string; row: Record<string, unknown> })
      const texts = lines
        .filter(({ table }) => table === 'events')
        .map(({ row }) => JSON.parse(String(row.payload)) as DomainEvent)
        .flatMap((event) =>
          event.type === 'item.completed' && event.item.type === 'message' ? [event.item.text] : [],
        )
      const links = lines.filter(({ table }) => table === 'provider_history_events')
      const hidden = links.filter(({ row }) => row.active === 0).map(({ row }) => row.event_key)
      return { texts, hidden: hidden.filter((key) => key !== 'replaced' && key !== 'thread') }
    }
    await runHistoryCli(['export', '--output', archive('all.ndjson')], env, () => {})
    expect(saved('all.ndjson')).toEqual({ texts: both('one', 'two', 'three'), hidden: [] })

    const pruned = written(movedOnce)
    const closing = open(pruned)
    closing.closeThread(CHAT)
    close(closing)
    env.HARNESS_DATA_DIR = path.dirname(pruned)
    await runHistoryCli(
      ['prune', '--before', '2099-01-01', '--archive', archive('old.ndjson'), '--apply'],
      env,
      () => {},
    )
    expect(saved('old.ndjson')).toEqual({ texts: both('one', 'two', 'three'), hidden: [] })
    // Two databases, an export and an archive: 2 s, and over 20 on a runner with a slow disk.
  }, 60_000)

  it('still finds them after the chat moved on or its session changed first', async () => {
    const moved = opened(movedOnce).store
    moved.moveThreadToProvider(CHAT, { provider: 'grok', providerSessionId: 'third' })
    await moved.returnHiddenImports()
    expect(shown(moved)).toEqual(both('one', 'two', 'three'))

    const session = {
      workspacePath: '/project',
      title: 'Saved',
      createdAt: 1,
      updatedAt: 2,
      revision: '1',
    }
    const rotated = opened(movedOnce).store
    rotated.linkProviderHistory('claude-code', CHAT, { ...session, id: 'second' })
    rotated.linkProviderHistory('claude-code', CHAT, { ...session, id: 'second-b' })
    await rotated.returnHiddenImports()
    expect(shown(rotated)).toEqual(both('one', 'two', 'three'))
  })

  it('works beside a search of the same chat, and answers who opens it', async () => {
    const { store, location } = opened(movedOnce)
    const returned = vi.fn()
    store.onTurnsReturned(returned)
    await Promise.all([
      store.returnHiddenImports(),
      store.returnHiddenImportsOf(CHAT),
      store.returnHiddenImportsOf(CHAT),
      store.returnHiddenImportsOf('another chat'),
    ])
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
    // On a slow disk each of the two brings a part of it back, and says so.
    expect(new Set(returned.mock.calls.flat())).toEqual(new Set([CHAT]))
    expect(unsearched(location)).toBe('[]')
  })

  it('goes past a chat that was deleted, and one that cannot be searched', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { store, location } = opened((released) => {
      movedOnce(released)
      const other = released.db.prepare(
        `INSERT INTO threads (id, project_path, provider, title, created_at, last_active_at)
         SELECT ?, project_path, provider, title, created_at, last_active_at FROM threads LIMIT 1`,
      )
      for (const id of ['a-broken', 'b-deleted']) other.run(id)
      // Nothing can write to the broken chat's rows.
      released.db.exec(`
        INSERT INTO events (thread_id, at, payload)
          SELECT 'a-broken', at, payload FROM events ORDER BY seq;
        INSERT INTO provider_history_events (thread_id, event_key, event_seq, active)
          SELECT 'a-broken', p.event_key, copy.seq, p.active FROM provider_history_events p
          JOIN events e ON e.seq = p.event_seq
          JOIN events copy ON copy.thread_id = 'a-broken'
            AND copy.seq - e.seq = (SELECT count(*) FROM events WHERE thread_id = '${CHAT}');
        CREATE TRIGGER broken BEFORE DELETE ON provider_history_events
          WHEN OLD.thread_id = 'a-broken' BEGIN SELECT RAISE(ABORT, 'broken'); END;
        INSERT INTO app_settings
          VALUES ('unsearched_moves_v1', '["a-broken","b-deleted","${CHAT}"]')`)
    })
    store.deleteThread('b-deleted')
    await store.returnHiddenImports()
    expect(error.mock.calls.map(([line]) => line)).toEqual([
      '[store] hidden turns of chat a-broken were not returned',
    ])
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
    // The next start tries it again.
    expect(unsearched(location)).toBe('["a-broken"]')
  })

  it('marks what reads replaced before a chat that never moved leaves its session', async () => {
    const twice = (released: ReleasedBuild) => {
      released.read('codex', [turn('one', 10, 'draft')])
      released.read('codex', [turn('one', 10, 'final')])
    }
    const moved = opened(twice)
    moved.store.moveThreadToProvider(CHAT, { provider: 'grok', providerSessionId: 'next' })
    expect(hidden(moved.location)).toEqual(['draft'])
    await moved.store.removeReplacedImports()
    expect(hidden(moved.location)).toEqual([])
    expect(shown(moved.store)).toEqual(['one prompt', 'final'])
  })
})
