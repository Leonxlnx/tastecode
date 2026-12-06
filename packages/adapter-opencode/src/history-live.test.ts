import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createOpenCodeHistorySource, OPENCODE_QUIET_MS } from './history.js'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'opencode-live-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const NOW = 10_000_000

/** The tables OpenCode 1.18.31 writes, with the times it updates as a reply grows. */
function database() {
  const db = new DatabaseSync(path.join(root, 'opencode.db'))
  db.exec(`
    PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF;
    CREATE TABLE session (
      id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
    CREATE TABLE message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE part (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
  `)
  return db
}

/** A chat whose last reply is `reply` (absent: the prompt waits for one), written at `at`. */
function chat(db: DatabaseSync, id: string, reply: Record<string, unknown> | undefined, at = NOW) {
  db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, ?, ?, NULL)').run(
    id,
    '/work/site',
    id,
    at - 5000,
    at,
  )
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(
    `${id}-u`,
    id,
    at - 4000,
    at - 4000,
    JSON.stringify({ role: 'user' }),
  )
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run(
    `${id}-p`,
    `${id}-u`,
    id,
    at - 4000,
    at - 4000,
    JSON.stringify({ type: 'text', text: 'Fix it' }),
  )
  if (!reply) return
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(
    `${id}-a`,
    id,
    at - 3000,
    at,
    JSON.stringify({ role: 'assistant', ...reply }),
  )
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run(
    `${id}-t`,
    `${id}-a`,
    id,
    at - 3000,
    at,
    JSON.stringify({ type: 'text', text: 'On it' }),
  )
}

describe('OpenCode chats running now', () => {
  it('are those whose last reply is unfinished, or whose prompt waits for one', async () => {
    const db = database()
    chat(db, 'streaming', { time: { created: NOW - 3000 } })
    chat(db, 'between-steps', { time: { created: 1, completed: 2 }, finish: 'tool-calls' })
    chat(db, 'waiting', undefined)
    chat(db, 'done', { time: { created: 1, completed: 2 }, finish: 'stop' })
    chat(db, 'failed', { time: { created: 1 }, error: { name: 'MessageAbortedError' } })
    chat(db, 'quiet', { time: { created: 1 } }, NOW - OPENCODE_QUIET_MS - 1000)
    db.close()
    const live = await createOpenCodeHistorySource({ root }).live(NOW)
    expect(live.map((session) => session.id).sort()).toEqual([
      'between-steps',
      'streaming',
      'waiting',
    ])
  })

  it('change their fingerprint as the reply is written', async () => {
    const db = database()
    chat(db, 'streaming', { time: { created: NOW - 3000 } })
    const source = createOpenCodeHistorySource({ root })
    const [before] = await source.live(NOW)
    db.prepare('UPDATE part SET time_updated = ? WHERE id = ?').run(NOW + 500, 'streaming-t')
    db.close()
    const [after] = await source.live(NOW + 500)
    expect(after?.fingerprint).not.toBe(before?.fingerprint)
  })

  it('end an unfinished turn as interrupted when read, and a finished one as completed', async () => {
    const db = database()
    chat(db, 'streaming', { time: { created: NOW - 3000 } })
    chat(db, 'done', { time: { created: 1, completed: 2 }, finish: 'stop' })
    db.close()
    const source = createOpenCodeHistorySource({ root })
    const ends = async (id: string) =>
      (
        await source.read({
          id,
          workspacePath: '/work/site',
          title: id,
          createdAt: 1,
          updatedAt: 1,
          revision: '1',
        })
      ).flatMap((event) => (event.type === 'turn.completed' ? [event.status] : []))
    expect(await ends('streaming')).toEqual(['interrupted'])
    expect(await ends('done')).toEqual(['completed'])
  })

  it('in 2.2 tables, which record no running state, are only those whose prompt waits for its reply', async () => {
    const db = new DatabaseSync(path.join(root, 'opencode.db'))
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
        time_created INTEGER NOT NULL, data TEXT NOT NULL);
    `)
    const session = db.prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, ?, ?, NULL)')
    const message = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
    session.run('waiting', '/work/site', 'Waiting', NOW - 1000, NOW)
    message.run('w1', 'waiting', 'user', 1, NOW, '{"text":"Hello"}')
    session.run('answered', '/work/site', 'Answered', NOW - 1000, NOW)
    message.run('a1', 'answered', 'user', 1, NOW - 500, '{"text":"Hello"}')
    message.run('a2', 'answered', 'assistant', 2, NOW, '{"content":[]}')
    db.close()
    const live = await createOpenCodeHistorySource({ root }).live(NOW)
    expect(live.map((entry) => entry.id)).toEqual(['waiting'])
  })
})

describe('OpenCode sessions TasteCode ran itself', () => {
  it('resolve from the chat id TasteCode gave them', () => {
    const source = createOpenCodeHistorySource({ root })
    expect(source.resolveSessionId?.('opencode-ses_abc')).toBe('ses_abc')
    expect(source.resolveSessionId?.('ses_abc')).toBe('ses_abc')
  })
})

/** The tables OpenCode 2.4.1 writes: a reply's parts apart, and the session's busy and idle times. */
function database24() {
  const db = new DatabaseSync(path.join(root, 'opencode.db'))
  db.exec(`
    PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF;
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_busy INTEGER,
      time_idle INTEGER, idle_outcome TEXT, time_archived INTEGER);
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE session_part (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL, type TEXT NOT NULL, call_id TEXT, time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL, data TEXT NOT NULL);
  `)
  return db
}

/** A chat as 2.4.1 saves it, while its turn runs (`busy`) or after it ended. */
function chat24(db: DatabaseSync, id: string, busy: boolean, at = NOW) {
  db.prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL)').run(
    id,
    '/work/site',
    id,
    at - 5000,
    at,
    at - 4000,
    busy ? at - 9000 : at,
    busy ? null : 'succeeded',
  )
  const message = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)')
  message.run(
    `${id}-u`,
    id,
    'user',
    1,
    at - 4000,
    at - 4000,
    JSON.stringify({ time: { created: at - 4000 }, text: 'Fix it' }),
  )
  message.run(
    `${id}-a`,
    id,
    'assistant',
    2,
    at - 3000,
    at,
    JSON.stringify({
      time: busy ? { created: at - 3000 } : { created: at - 3000, completed: at },
      content: [],
    }),
  )
  const part = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  part.run(
    `${id}-p1`,
    `${id}-a`,
    id,
    1,
    'tool',
    'call',
    at - 2500,
    at - 2000,
    JSON.stringify({
      type: 'tool',
      id: 'call',
      name: 'shell',
      state: {
        status: 'completed',
        input: { command: 'npm test' },
        content: [{ type: 'text', text: 'passed' }],
      },
    }),
  )
  part.run(
    `${id}-p2`,
    `${id}-a`,
    id,
    2,
    'text',
    null,
    at - 1000,
    at,
    JSON.stringify({ type: 'text', text: 'Fixed.' }),
  )
  if (!busy)
    message.run(
      `${id}-i`,
      id,
      'idle',
      3,
      at,
      at,
      JSON.stringify({ time: { created: at }, outcome: 'succeeded' }),
    )
}

describe('OpenCode 2.4 chats', () => {
  it('run while OpenCode marks them busy and keeps writing', async () => {
    const db = database24()
    chat24(db, 'running', true)
    chat24(db, 'finished', false)
    chat24(db, 'crashed', true, NOW - 31 * 60_000)
    db.close()
    const live = await createOpenCodeHistorySource({ root }).live(NOW)
    expect(live.map((entry) => entry.id)).toEqual(['running'])
  })

  it('read their replies and tools from their parts, and end with the idle row', async () => {
    const db = database24()
    chat24(db, 'running', true)
    chat24(db, 'finished', false)
    db.close()
    const source = createOpenCodeHistorySource({ root })
    const read = (id: string) =>
      source.read({
        id,
        workspacePath: '/work/site',
        title: id,
        createdAt: 1,
        updatedAt: 1,
        revision: '1',
      })
    const finished = await read('finished')
    expect(
      finished.flatMap((event) =>
        event.type === 'item.completed'
          ? [[event.item.type, event.item.text ?? event.item.command]]
          : [],
      ),
    ).toEqual([
      ['message', 'Fix it'],
      ['command', 'passed'],
      ['message', 'Fixed.'],
    ])
    const ends = (events: typeof finished) =>
      events.flatMap((event) => (event.type === 'turn.completed' ? [event.status] : []))
    expect(ends(finished)).toEqual(['completed'])
    expect(ends(await read('running'))).toEqual(['interrupted'])
  })
})
