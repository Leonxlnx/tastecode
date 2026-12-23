import type { DomainEvent, ProviderId } from '@harness/contracts'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

type Turn = { id: string; prompt: string; answer: string; at: number }
const turn = (id: string, at: number, answer = `${id} answer`): Turn => ({
  id,
  at,
  prompt: `${id} prompt`,
  answer,
})

/** What a provider's history source returns for a saved session. */
function transcript(provider: ProviderId, turns: Turn[], title = 'Saved'): DomainEvent[] {
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: { id: 'saved', provider, workspacePath: '/project', title, createdAt: 1 },
    },
  ]
  for (const { id, prompt, answer, at } of turns) {
    const item = { turnId: id, type: 'message', status: 'completed', createdAt: at } as const
    events.push(
      { type: 'turn.started', turn: { id, threadId: 'saved', status: 'running', createdAt: at } },
      { type: 'item.completed', item: { ...item, id: `${id}-u`, role: 'user', text: prompt } },
      { type: 'item.completed', item: { ...item, id: `${id}-a`, role: 'assistant', text: answer } },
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

/** The parts of a build up to 0.5.1 that leave rows hidden, as that build wrote them. */
class ReleasedBuild {
  constructor(private db: InstanceType<typeof DatabaseSync>) {}

  read(provider: ProviderId, turns: Turn[], title?: string): void {
    const entries = importedEvents(transcript(provider, turns, title), CHAT, [])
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
    db.exec('BEGIN')
    const retired = db
      .prepare(
        `UPDATE provider_history_events SET active = 0 WHERE thread_id = ? AND active = 1
         AND event_key NOT IN (SELECT value FROM json_each(?))`,
      )
      .run(CHAT, JSON.stringify(entries.map(({ key }) => key))).changes
    for (const { key, event } of entries) {
      const payload = JSON.stringify(event)
      const existing = previous.get(key)
      if (
        !(retired && event.type === 'thread.started') &&
        existing?.active &&
        existing.payload === payload
      )
        continue
      db.prepare(
        'UPDATE provider_history_events SET active = 0 WHERE thread_id = ? AND event_key = ?',
      ).run(CHAT, key)
      const seq = db
        .prepare('INSERT INTO events (thread_id, at, payload) VALUES (?, 1, ?)')
        .run(CHAT, payload).lastInsertRowid
      db.prepare(
        'INSERT INTO provider_history_events (thread_id, event_key, event_seq) VALUES (?, ?, ?)',
      ).run(CHAT, key, seq)
      if (event.type === 'usage.updated')
        db.prepare(
          'INSERT INTO usage_events (event_seq, thread_id, at, payload) VALUES (?, ?, 1, ?)',
        ).run(seq, CHAT, payload)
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
}

/** A database as `written` by the released build, opened by this one. */
function opened(written: (released: ReleasedBuild) => void) {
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
  written(new ReleasedBuild(raw))
  raw.close()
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

/** Imported rows that are stored but not shown, by the text they hold. */
function hidden(location: string): string[] {
  const raw = new DatabaseSync(location)
  try {
    return (
      raw
        .prepare(
          `SELECT json_extract(e.payload, '$.item.text') AS text FROM provider_history_events p
           JOIN events e ON e.seq = p.event_seq WHERE p.active = 0 AND text IS NOT NULL
           ORDER BY e.seq`,
        )
        .all() as Array<{ text: string }>
    ).map(({ text }) => text)
  } finally {
    raw.close()
  }
}

const both = (...ids: string[]) => ids.flatMap((id) => [`${id} prompt`, `${id} answer`])

describe('turns that moving an imported chat hid', () => {
  it('returns them once, in their order and to every index', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10), turn('two', 20)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('three', 30)])
    })
    expect(shown(store)).toEqual(both('three'))
    const seen = store.lastSeq(CHAT)
    const returned = vi.fn()
    await store.returnHiddenImports(returned)

    expect(returned.mock.calls).toEqual([[CHAT]])
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
    // A window that showed the chat before is told to load it again.
    expect(store.providerHistoryChangedAfter(CHAT, seen)).toBe(true)
    expect(store.providerHistoryChangedAfter(CHAT, store.lastSeq(CHAT))).toBe(false)
    expect(store.searchSessions({ query: 'two' }).results).toHaveLength(2)
    expect(store.usageEvents().map(({ usage }) => usage.inputTokens)).toEqual([10, 20, 30])
    expect(hidden(location)).toEqual([])

    close(store)
    const next = open(location)
    await next.returnHiddenImports(returned)
    expect(returned).toHaveBeenCalledTimes(1)
    expect(shown(next)).toEqual(both('one', 'two', 'three'))
  })

  it('returns only the newest version of an entry, and leaves the older ones out', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10, 'draft')])
      released.read('codex', [turn('one', 10, 'final'), turn('two', 20)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('three', 30)])
    })
    await store.returnHiddenImports(vi.fn())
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
    await store.returnHiddenImports(vi.fn())
    expect(shown(store)).toEqual(both('again', 'three'))
    expect(hidden(location)).toEqual(both('kept', 'withdrawn'))
    // What cannot be told apart stays stored.
    expect(await store.removeReplacedImports()).toBe(0)
    expect(hidden(location)).toEqual(both('kept', 'withdrawn'))
  })

  it('keeps hidden turns stored when the clean-up runs without having looked for them', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('two', 20)])
    })
    expect(await store.removeReplacedImports()).toBe(0)
    expect(hidden(location)).toEqual(both('one'))
  })

  it('returns nothing after a move within one provider, whose session can hold a copy', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10)])
      released.move('codex', 'fork')
      released.read('codex', [{ ...turn('one', 10), id: 'one-copy' }, turn('two', 20)])
    })
    const returned = vi.fn()
    await store.returnHiddenImports(returned)
    expect(returned).not.toHaveBeenCalled()
    expect(shown(store)).toEqual(both('one', 'two'))
    await store.removeReplacedImports()
    expect(hidden(location)).toEqual(both('one'))
  })

  it('returns the turns of every provider a chat moved on from', async () => {
    const { store } = opened((released) => {
      released.read('codex', [turn('one', 10)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('two', 20)])
      released.move('grok', 'third')
      released.read('grok', [turn('three', 30)])
    })
    await store.returnHiddenImports(vi.fn())
    expect(shown(store)).toEqual(both('one', 'two', 'three'))
  })

  it('leaves a chat alone that never moved, whatever its reads replaced', async () => {
    const { store, location } = opened((released) => {
      released.read('codex', [turn('one', 10)])
      released.read('codex', [turn('two', 20)])
    })
    const returned = vi.fn()
    await store.returnHiddenImports(returned)
    expect(returned).not.toHaveBeenCalled()
    expect(shown(store)).toEqual(both('two'))
    expect(hidden(location)).toEqual(both('one'))
    await store.removeReplacedImports()
    expect(hidden(location)).toEqual([])
    expect(shown(store)).toEqual(both('two'))
  })

  it('goes on where a quit stopped it, without returning an older version', async () => {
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
    // Every look at the clock finds a step's time used up, so each step takes one row.
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 50))
    let pauses = 0
    const returned = vi.fn()
    await store.returnHiddenImports(returned, async () => {
      pauses += 1
      if (pauses === 20) store.close()
    })
    expect(pauses).toBe(20)
    expect(returned).not.toHaveBeenCalled()
    stores.splice(stores.indexOf(store), 1)

    const next = open(location)
    // Every older version is marked by then, and some of the newest are back.
    expect(shown(next).length).toBeGreaterThan(2)
    expect(shown(next).length).toBeLessThan(14)
    await next.returnHiddenImports(returned)
    expect(returned.mock.calls).toEqual([[CHAT]])
    expect(shown(next)).toEqual(both(...turns.map(({ id }) => id), 'last'))
    expect(hidden(location)).toEqual(turns.map(() => 'draft'))
  })

  it('returns them before a read or another move changes the rows it goes by', async () => {
    const written = (released: ReleasedBuild) => {
      released.read('codex', [turn('one', 10)])
      released.move('claude-code', 'second')
      released.read('claude-code', [turn('two', 20), turn('three', 30)])
    }
    const read = opened(written).store
    const entries = importedEvents(transcript('claude-code', [turn('two', 20)]), CHAT, [])
    expect(read.mergeProviderHistory(CHAT, '2', entries)).toBe(true)
    expect(shown(read)).toEqual(both('one', 'two'))
    const returned = vi.fn()
    await read.returnHiddenImports(returned)
    expect(returned.mock.calls).toEqual([[CHAT]])
    expect(shown(read)).toEqual(both('one', 'two'))

    const moved = opened(written).store
    moved.moveThreadToProvider(CHAT, { provider: 'grok', providerSessionId: 'third' })
    expect(shown(moved)).toEqual(both('one', 'two', 'three'))
  })
})
