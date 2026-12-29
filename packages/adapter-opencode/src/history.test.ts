import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createOpenCodeHistorySource } from './history.js'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'opencode-history-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

/**
 * Test rows need no durability. A synced commit per insert took seconds on a busy
 * windows-latest runner and ran these tests past their time limit.
 */
function open() {
  const db = new DatabaseSync(path.join(root, 'opencode.db'))
  db.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF')
  return db
}

/** The tables OpenCode 2.2.1 writes, narrowed to what the reader uses. */
function database() {
  const db = open()
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL, data TEXT NOT NULL);
  `)
  return db
}

/** The tables builds before 2.x wrote. */
function legacyDatabase() {
  const db = open()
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
  return db
}

const items = (
  events: Awaited<ReturnType<ReturnType<typeof createOpenCodeHistorySource>['read']>>,
) => events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))

describe('OpenCode history', () => {
  it('is absent until OpenCode has a database here', async () => {
    const source = createOpenCodeHistorySource({ root })
    expect(source.present()).toBe(false)
    await expect(source.list()).resolves.toEqual([])
  })

  it('lists top-level chats with a prompt and leaves out sub-agent runs', async () => {
    const db = database()
    const insert = db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, 1000, 2000, ?)')
    insert.run('ses_a', null, '/work/site', 'Fix the footer', null)
    insert.run('ses_child', 'ses_a', '/work/site', 'Sub-agent', null)
    insert.run('ses_blank', null, '/work/site', 'Never used', null)
    insert.run('ses_old', null, '/work/site', 'Archived', 3000)
    const message = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, 1000, ?)')
    message.run('m1', 'ses_a', 'user', 1, '{"text":"Hello"}')
    message.run('m2', 'ses_child', 'user', 1, '{"text":"Task"}')
    message.run('m3', 'ses_old', 'user', 1, '{"text":"Old"}')
    db.close()

    const sessions = await createOpenCodeHistorySource({ root }).list()
    expect(sessions.map(({ id, archived }) => [id, archived])).toEqual([
      ['ses_a', undefined],
      ['ses_old', true],
    ])
  })

  it('maps the parts of a 2.x conversation to transcript items', async () => {
    const db = database()
    db.prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
      'ses_a',
      '/work/site',
      'Fix the footer',
    )
    const message = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
    message.run('s0', 'ses_a', 'system', 0, 900, '{"text":"You are a coding agent"}')
    message.run('m1', 'ses_a', 'user', 1, 1000, '{"text":"Fix the footer"}')
    message.run(
      'm2',
      'ses_a',
      'assistant',
      2,
      1100,
      JSON.stringify({
        content: [
          { type: 'reasoning', text: 'Looking at it', time: { created: 1101 } },
          {
            id: 'call_1',
            type: 'tool',
            name: 'bash',
            time: { created: 1102 },
            state: {
              status: 'completed',
              input: { command: 'pnpm test' },
              content: [{ type: 'text', text: 'passed' }],
              metadata: { truncated: false, exit: 0 },
            },
          },
          {
            id: 'call_2',
            type: 'tool',
            name: 'edit',
            state: { status: 'completed', input: { filePath: 'src/footer.tsx' }, content: [] },
          },
          {
            id: 'call_3',
            type: 'tool',
            name: 'grep',
            state: {
              status: 'error',
              input: { pattern: 'footer' },
              content: [{ type: 'text', text: 'no matches' }],
            },
          },
          { type: 'text', text: 'Fixed it.' },
        ],
      }),
    )
    message.run(
      'm3',
      'ses_a',
      'assistant',
      3,
      1200,
      JSON.stringify({ content: [], error: { message: 'Rate limited', type: 'api' } }),
    )
    db.close()

    const source = createOpenCodeHistorySource({ root })
    const [session] = await source.list()
    const events = await source.read(session!)
    expect(events[0]).toMatchObject({ type: 'thread.started', thread: { provider: 'opencode' } })
    expect(items(events)).toMatchObject([
      { type: 'message', role: 'user', text: 'Fix the footer' },
      { type: 'reasoning', text: 'Looking at it' },
      {
        type: 'command',
        command: 'pnpm test',
        text: 'passed',
        exitCode: 0,
        status: 'completed',
      },
      { type: 'file_change', path: 'src/footer.tsx' },
      { type: 'tool_call', status: 'failed', text: 'grep\n{"pattern":"footer"}\nno matches' },
      { type: 'message', role: 'assistant', text: 'Fixed it.' },
      { type: 'error', text: 'Rate limited' },
    ])
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'failed' })
  })

  it('reads the tables of a build from before 2.x', async () => {
    const db = legacyDatabase()
    db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
      'ses_a',
      '/work/site',
      'Fix the footer',
    )
    const message = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
    message.run('m1', 'ses_a', 1000, '{"role":"user"}')
    message.run('m2', 'ses_a', 1100, '{"role":"assistant"}')
    const part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)')
    part.run('p1', 'm1', 'ses_a', '{"type":"text","text":"Fix the footer"}')
    part.run('p2', 'm2', 'ses_a', '{"type":"step-start"}')
    part.run(
      'p3',
      'm2',
      'ses_a',
      JSON.stringify({
        type: 'tool',
        tool: 'bash',
        state: {
          status: 'completed',
          input: { command: 'ls' },
          output: 'src',
          metadata: { exit: 2 },
        },
      }),
    )
    part.run('p4', 'm2', 'ses_a', '{"type":"text","text":"Done."}')
    db.close()

    const source = createOpenCodeHistorySource({ root })
    const [session] = await source.list()
    expect(items(await source.read(session!))).toMatchObject([
      { type: 'message', role: 'user', text: 'Fix the footer' },
      { type: 'command', command: 'ls', text: 'src', exitCode: 2 },
      { type: 'message', role: 'assistant', text: 'Done.' },
    ])
  })

  it('shows what was typed and attached, not what OpenCode added to the prompt', async () => {
    const notes = path.join(root, 'my notes.md')
    const picture = 'data:image/png;base64,AAAA'
    const db = legacyDatabase()
    db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
      'ses_a',
      root,
      'Notes',
    )
    const message = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
    const part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)')
    const write = (id: string, at: number, role: string, parts: object[]) => {
      message.run(id, 'ses_a', at, JSON.stringify({ role }))
      for (const [index, data] of parts.entries())
        part.run(`${id}-${index}`, id, 'ses_a', JSON.stringify(data))
    }
    write('m1', 1000, 'user', [
      { type: 'text', text: 'Sum up @notes' },
      { type: 'text', text: 'Called the Read tool with the following input', synthetic: true },
      { type: 'text', text: 'everything in the file', synthetic: true },
      { type: 'file', mime: 'text/plain', url: `${pathToFileURL(notes).href}?start=1&end=9` },
      { type: 'text', text: 'a note for the reader', ignored: true },
      { type: 'file', mime: 'text/plain', url: 'mcp://somewhere/else' },
    ])
    write('m2', 1100, 'assistant', [{ type: 'text', text: 'Short notes.' }])
    write('m3', 1200, 'user', [{ type: 'text', text: 'Go on with the task.', synthetic: true }])
    write('m4', 1300, 'assistant', [{ type: 'text', text: 'Went on.' }])
    write('m5', 1400, 'user', [{ type: 'file', mime: 'image/png', url: picture }])
    db.close()

    const source = createOpenCodeHistorySource({ root })
    const [session] = await source.list()
    const events = await source.read(session!)
    expect(
      items(events).map(({ role, text, turnId, attachments }) => [role, text, turnId, attachments]),
    ).toEqual([
      ['user', 'Sum up @notes', 'm1', [notes]],
      ['assistant', 'Short notes.', 'm1', undefined],
      ['assistant', 'Went on.', 'm1', undefined],
      ['user', '', 'm5', [picture]],
    ])
    expect(events.filter(({ type }) => type === 'turn.started')).toHaveLength(2)
  })

  describe('a chat OpenCode 1.x compacted', () => {
    type Saved = { role: string; [more: string]: unknown }
    const typed = (text: string) => ({ type: 'text', text })
    const compaction = (more = {}) => ({ type: 'compaction', auto: true, ...more })
    const summary = (more = {}): Saved => ({
      role: 'assistant',
      summary: true,
      mode: 'compaction',
      time: { created: 1, completed: 2 },
      ...more,
    })
    /** The lines of a chat saved in this order, `gap` milliseconds apart, each turn's under its
        prompt. */
    const read = async (rows: Array<[Saved, ...object[]]>, gap = 1) => {
      const db = legacyDatabase()
      db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
        'ses_a',
        root,
        'Long',
      )
      const message = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
      const part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)')
      for (const [index, [data, ...parts]] of rows.entries()) {
        message.run(`m${index}`, 'ses_a', 1000 + index * gap, JSON.stringify(data))
        for (const [at, one] of parts.entries())
          part.run(`m${index}-${at}`, `m${index}`, 'ses_a', JSON.stringify(one))
      }
      db.close()
      const source = createOpenCodeHistorySource({ root })
      const events = await source.read((await source.list())[0]!)
      return events.flatMap((event) =>
        event.type === 'item.completed'
          ? [`${event.item.role ?? event.item.type}: ${event.item.text}`]
          : event.type === 'turn.completed'
            ? [event.status]
            : [],
      )
    }

    it('has one line for it where it happened, not the summary as an answer', async () => {
      expect(
        await read([
          [{ role: 'user' }, typed('Build it')],
          [{ role: 'assistant' }, typed('Halfway.')],
          [{ role: 'user' }, compaction()],
          [summary(), { type: 'reasoning', text: 'What matters' }, typed('## Goal: build it')],
          [{ role: 'user' }, { ...typed('Continue if you have next steps'), synthetic: true }],
          [{ role: 'assistant' }, typed('Done.')],
        ]),
      ).toEqual([
        'user: Build it',
        'assistant: Halfway.',
        'notice: Compacted the conversation',
        'assistant: Done.',
        'completed',
      ])
    })

    // opencode 1.18 puts a prompt that no longer fitted below the summary again, a picture in it
    // as words.
    it('shows a prompt once that was put below the summary again', async () => {
      const picture = {
        type: 'file',
        mime: 'image/png',
        filename: 'a.png',
        url: 'data:image/png,A',
      }
      expect(
        await read([
          [{ role: 'user' }, typed('Hello')],
          [{ role: 'assistant' }, typed('Hi.')],
          [{ role: 'user' }, typed('Build it'), picture],
          [{ role: 'user' }, compaction({ overflow: true })],
          [summary({ time: { created: 1004, completed: 1005 } }), typed('## Goal: build it')],
          [{ role: 'user' }, typed('Build it'), typed('[Attached image/png: a.png]')],
          [{ role: 'assistant' }, typed('Done.')],
          [{ role: 'user' }, typed('Build it')],
          [{ role: 'assistant' }, typed('Again.')],
        ]),
      ).toEqual([
        'user: Hello',
        'assistant: Hi.',
        'completed',
        'user: Build it',
        'notice: Compacted the conversation',
        'assistant: Done.',
        'completed',
        'user: Build it',
        'assistant: Again.',
        'completed',
      ])
    })

    // OpenCode was closed before it put the prompt there, or the prompt was typed meanwhile.
    it('keeps a prompt that can have been typed again after the summary', async () => {
      for (const completed of [5_000, 6_500]) {
        expect(
          await read(
            [
              [{ role: 'user' }, typed('Hello')],
              [{ role: 'assistant' }, typed('Hi.')],
              [{ role: 'user' }, typed('Build it')],
              [{ role: 'user' }, compaction({ overflow: true })],
              [summary({ time: { created: 5_000, completed } }), typed('## Goal: build it')],
              [{ role: 'user' }, typed('Build it')],
              [{ role: 'assistant' }, typed('Done.')],
            ],
            1_000,
          ),
        ).toEqual([
          'user: Hello',
          'assistant: Hi.',
          'completed',
          'user: Build it',
          'notice: Compacted the conversation',
          'completed',
          'user: Build it',
          'assistant: Done.',
          'completed',
        ])
        rmSync(path.join(root, 'opencode.db'))
      }
    })

    it('says that it failed, and keeps the prompt that was typed again after it', async () => {
      const failed = (name: string, message: string) =>
        summary({ error: { name, data: { message } } })
      expect(
        await read([
          [{ role: 'user' }, typed('Hello')],
          [{ role: 'user' }, typed('Build it')],
          [{ role: 'user' }, compaction({ overflow: true })],
          [
            failed('ContextOverflowError', 'Conversation history too large to compact'),
            typed('##'),
          ],
          [{ role: 'user' }, typed('Build it')],
          [{ role: 'user' }, compaction({ overflow: true })],
          [failed('MessageAbortedError', 'Aborted'), typed('##')],
          [{ role: 'user' }, typed('Build it')],
          [{ role: 'assistant' }, typed('Done.')],
        ]),
      ).toEqual([
        'user: Hello',
        'interrupted',
        'user: Build it',
        'notice: The conversation could not be compacted: Conversation history too large to compact',
        'failed',
        'user: Build it',
        'interrupted',
        'user: Build it',
        'assistant: Done.',
        'completed',
      ])
    })
  })

  it('reads the older tables of a 1.x build that already has an empty session_message', async () => {
    const db = legacyDatabase()
    // OpenCode 1.14.19 on Windows: the 2.x table exists, but every message is in the old ones.
    db.exec(`
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
        time_created INTEGER NOT NULL, data TEXT NOT NULL);
    `)
    db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
      'ses_a',
      '/work/site',
      'Fix the footer',
    )
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
      'm1',
      'ses_a',
      1000,
      '{"role":"user"}',
    )
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
      'p1',
      'm1',
      'ses_a',
      '{"type":"text","text":"Fix the footer"}',
    )
    db.close()

    const source = createOpenCodeHistorySource({ root })
    const [session] = await source.list()
    expect(items(await source.read(session!))).toMatchObject([
      { type: 'message', role: 'user', text: 'Fix the footer' },
    ])
  })

  it('lists the older tables of a database whose session_v2 is still empty', async () => {
    const db = legacyDatabase()
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
    `)
    db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
      'ses_a',
      '/work/site',
      'Fix the footer',
    )
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
      'm1',
      'ses_a',
      1000,
      '{"role":"user"}',
    )
    db.close()

    const sessions = await createOpenCodeHistorySource({ root }).list()
    expect(sessions.map(({ id }) => id)).toEqual(['ses_a'])
  })

  it('returns nothing for a session that is gone', async () => {
    database().close()
    const source = createOpenCodeHistorySource({ root })
    await expect(
      source.read({
        id: 'ses_gone',
        workspacePath: '/work/site',
        title: '',
        createdAt: 1,
        updatedAt: 1,
        revision: '1',
      }),
    ).resolves.toEqual([])
  })
})
