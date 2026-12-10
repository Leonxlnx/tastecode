import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createOpenCodeHistorySource } from './history.js'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'opencode-legacy-error-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

describe('history of a failed reply saved by OpenCode 1.x', () => {
  it('shows the provider error and marks the turn failed', async () => {
    const db = new DatabaseSync(path.join(root, 'opencode.db'))
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
      CREATE TABLE message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
        data TEXT NOT NULL);
      CREATE TABLE part (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, data TEXT NOT NULL);
    `)
    const cwd = path.resolve(root)
    db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
      'ses_a',
      cwd,
      'Fix it',
    )
    const message = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
    message.run('m1', 'ses_a', 1000, '{"role":"user"}')
    // Shape captured in fixtures/opencode-1.18.31-v1-turns.json (message.updated info.error).
    message.run(
      'm2',
      'ses_a',
      1100,
      JSON.stringify({
        role: 'assistant',
        time: { created: 1100, completed: 1200 },
        error: {
          name: 'APIError',
          data: { message: 'stub refused the request', statusCode: 400, isRetryable: false },
        },
      }),
    )
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
      'p1',
      'm1',
      'ses_a',
      JSON.stringify({ type: 'text', text: 'Fix it' }),
    )
    db.close()
    const source = createOpenCodeHistorySource({ root })
    const [session] = await source.list()
    const events = await source.read(session!)
    const items = events.flatMap((e) => (e.type === 'item.completed' ? [e.item] : []))
    expect(items.some((i) => i.type === 'error' && i.text === 'stub refused the request')).toBe(
      true,
    )
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'failed' })
  })
})
