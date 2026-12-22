import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DomainEvent } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

type Completed = Extract<DomainEvent, { type: 'item.completed' }>

type Kind = 'message' | 'command' | 'tool_call' | 'error'

function item(id: string, kind: Kind, text: string, createdAt: number): Completed {
  const base = { id, turnId: `turn-${id}`, status: 'completed' as const, text, createdAt }
  if (kind === 'message') {
    return { type: 'item.completed', item: { ...base, type: 'message', role: 'assistant' } }
  }
  if (kind === 'command') {
    return { type: 'item.completed', item: { ...base, type: 'command', command: 'npm test' } }
  }
  return { type: 'item.completed', item: { ...base, type: kind } }
}

function chat(store: Store, id: string): void {
  if (!store.project('/repo')) store.addProject('/repo')
  store.addThread({ id, projectPath: '/repo', provider: 'codex', title: id })
}

/** A store on disk, so a test can put rows into its index as an older build wrote them. */
function onDisk() {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'harness-search-tools-'))
  folders.push(folder)
  const file = path.join(folder, 'harness.db')
  return { file, store: new Store(file) }
}

type IndexedRow = { seq: number; item: Completed['item'] }

/** Appends items in one transaction and returns each with its sequence number. */
function appendAll(store: Store, threadId: string, events: Completed[]): IndexedRow[] {
  return store
    .appendBatchWithSerializedEvents(events.map((event) => ({ threadId, event })))
    .map(({ seq }, index) => ({ seq, item: events[index]!.item }))
}

/** Appends items and indexes their text the way builds before this change did. */
function appendIndexedAsBefore(
  store: Store,
  file: string,
  threadId: string,
  events: Completed[],
): void {
  indexAsBefore(file, threadId, appendAll(store, threadId, events))
}

/** Indexes rows' text the way builds before this change did, through one second connection. */
function indexAsBefore(file: string, threadId: string, rows: IndexedRow[]): void {
  const raw = new DatabaseSync(file)
  try {
    const insert = raw.prepare(
      `INSERT INTO session_search (rowid, thread_id, event_seq, turn_id, created_at, text)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    raw.exec('BEGIN')
    for (const { seq, item } of rows) {
      insert.run(seq, threadId, seq, item.turnId, item.createdAt ?? 0, item.text ?? null)
    }
    raw.exec('COMMIT')
  } finally {
    raw.close()
  }
}

describe('search leaves tool calls and errors out', () => {
  it('finds no message in a chat whose only hit is a tool call or an error', () => {
    const store = new Store(':memory:')
    try {
      chat(store, 'tools')
      store.append('tools', item('call', 'tool_call', '{"path":"src/zebra.ts","zebra":true}', 1))
      store.append('tools', item('failed', 'error', 'zebra tool failed: ENOENT', 2))

      expect(store.searchSessions({ query: 'zebra' })).toEqual({ results: [], nextCursor: null })
    } finally {
      store.close()
    }
  })

  it('still finds messages and commands', () => {
    const store = new Store(':memory:')
    try {
      chat(store, 'mixed')
      store.append('mixed', item('call', 'tool_call', '{"needle":1}', 1))
      store.append('mixed', item('said', 'message', 'The needle is in src/index.ts.', 2))
      store.append('mixed', item('ran', 'command', 'needle tests passed', 3))

      const turns = store
        .searchSessions({ query: 'needle' })
        .results.map((result) => result.turnId)
        .sort()
      expect(turns).toEqual(['turn-ran', 'turn-said'])
    } finally {
      store.close()
    }
  })

  it('hides tool output an older build indexed, without rebuilding the index', () => {
    const { file, store } = onDisk()
    chat(store, 'old')
    appendIndexedAsBefore(store, file, 'old', [
      item('call', 'tool_call', '{"walrus":true}', 1),
      item('failed', 'error', 'walrus failed', 2),
    ])
    store.append('old', item('said', 'message', 'A walrus in plain words.', 3))
    store.close()

    const reopened = new Store(file)
    try {
      const page = reopened.searchSessions({ query: 'walrus' })
      expect(page.results.map((result) => result.turnId)).toEqual(['turn-said'])
      expect(page.nextCursor).toBeNull()
    } finally {
      reopened.close()
    }
  })

  it('pages through messages past long runs of old tool output, each once', () => {
    const { file, store } = onDisk()
    chat(store, 'long')
    const messages: string[] = []
    const oldToolRows: IndexedRow[] = []
    // One transaction per run and one second connection for every old row: a
    // commit per row took 20 s and more on a slow CI disk.
    for (let run = 0; run < 30; run += 1) {
      const index = run * 20
      messages.push(`turn-m${index}`)
      // Many repeats rank these old rows ahead of the messages.
      const tools = Array.from({ length: 19 }, (_, offset) => {
        const at = index + offset + 1
        return item(`t${at}`, 'tool_call', JSON.stringify({ otter: 'otter '.repeat(30), at }), at)
      })
      const [, ...toolRows] = appendAll(store, 'long', [
        item(`m${index}`, 'message', `otter message ${index}`, index),
        ...tools,
      ])
      oldToolRows.push(...toolRows)
    }
    indexAsBefore(file, 'long', oldToolRows)

    const seen: string[] = []
    let cursor: string | undefined
    for (let pages = 0; pages < 10; pages += 1) {
      const page = store.searchSessions({ query: 'otter', limit: 7, ...(cursor ? { cursor } : {}) })
      seen.push(...page.results.map((result) => result.turnId))
      if (page.nextCursor === null) break
      cursor = page.nextCursor
    }
    store.close()

    expect(seen.length).toBe(messages.length)
    expect([...seen].sort()).toEqual([...messages].sort())
  })
})
