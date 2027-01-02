import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCursorHistorySource, CURSOR_QUIET_MS, protobufFields } from './history.js'
import { RECONNECT_PROMPT } from './reconnect.js'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cursor-history-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

/** A length-delimited protobuf field. */
function field(number: number, bytes: Buffer): Buffer {
  const varint = (value: number) => {
    const out: number[] = []
    while (value >= 0x80) {
      out.push((value & 0x7f) | 0x80)
      value = Math.floor(value / 128)
    }
    out.push(value)
    return Buffer.from(out)
  }
  return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes])
}

/** A chat store as cursor-agent writes it: messages as JSON blobs, listed in order by the root blob. */
function chat(
  id: string,
  messages: Array<Record<string, unknown>>,
  options: { name?: string; quietFor?: number } = {},
) {
  const directory = path.join(root, 'folderhash', id)
  mkdirSync(directory, { recursive: true })
  const db = new DatabaseSync(path.join(directory, 'store.db'))
  // One transaction and no flush to disk: every statement on its own made SQLite create a
  // journal and flush it, and those flushes stalled for seconds on a busy Windows runner.
  // The reader opens the finished file either way.
  db.exec('PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY; BEGIN')
  db.exec(
    'CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);',
  )
  const insert = db.prepare('INSERT INTO blobs VALUES (?, ?)')
  const ids = messages.map((message) => {
    const data = Buffer.from(JSON.stringify(message))
    const hash = createHash('sha256').update(data).digest()
    insert.run(hash.toString('hex'), data)
    return hash
  })
  const rootBlob = Buffer.concat(ids.map((hash) => field(1, hash)))
  const rootId = createHash('sha256').update(rootBlob).digest('hex')
  insert.run(rootId, rootBlob)
  const meta = {
    agentId: id,
    latestRootBlobId: rootId,
    name: options.name ?? 'New Agent',
    createdAt: 1000,
  }
  db.prepare(`INSERT INTO meta VALUES ('0', ?)`).run(
    Buffer.from(JSON.stringify(meta)).toString('hex'),
  )
  db.exec('COMMIT')
  db.close()
  if (options.quietFor) {
    const at = (Date.now() - options.quietFor) / 1000
    utimesSync(path.join(directory, 'store.db'), at, at)
  }
}

const context = {
  role: 'user',
  content: '<user_info>\nOS Version: darwin\nWorkspace Path: /work/site\n</user_info>',
}
const query = (text: string) => ({
  role: 'user',
  content: [{ type: 'text', text: `<user_query>\n${text}\n</user_query>` }],
})
const call = (toolCallId: string, toolName: string, args: Record<string, unknown>) => ({
  role: 'assistant',
  content: [{ type: 'tool-call', toolCallId, toolName, args }],
})
const result = (toolCallId: string, toolName: string, value: string) => ({
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId, toolName, result: value }],
})
const reply = (text: string) => ({
  role: 'assistant',
  content: [
    { type: 'redacted-reasoning', data: 'x' },
    { type: 'text', text },
  ],
})

describe('Cursor history', () => {
  it('lists chats with a prompt, in the folder Cursor told the model it works in', async () => {
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52af', [
      { role: 'system', content: 'You are…' },
      context,
      query('Fix the footer'),
      reply('Fixed.'),
    ])
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52b0', [{ role: 'system', content: 'You are…' }, context])
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52b1', [context, query('Rename it')], {
      name: 'Footer rename',
    })
    const sessions = await createCursorHistorySource({ root }).list()
    expect(
      sessions
        .map(({ title, workspacePath, named }) => ({ title, workspacePath, named }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    ).toEqual([
      { title: 'Fix the footer', workspacePath: '/work/site', named: undefined },
      { title: 'Footer rename', workspacePath: '/work/site', named: true },
    ])
  })

  it('keeps what came after a lost connection in the turn of the prompt before', async () => {
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52af', [
      context,
      query('Fix the footer'),
      reply('On it.'),
      query(RECONNECT_PROMPT),
      reply('Fixed.'),
    ])
    const source = createCursorHistorySource({ root })
    const [listed] = await source.list()
    const events = await source.read(listed!)
    const items = events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))
    expect(items.map((item) => item.text)).toEqual(['Fix the footer', 'On it.', 'Fixed.'])
    expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(1)
  })

  it('reads prompts, commands with their output, edits and replies', async () => {
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52af', [
      context,
      query('Fix the footer'),
      call('t1', 'Shell', { command: 'rg footer' }),
      result('t1', 'Shell', 'footer.css:3'),
      call('t2', 'StrReplace', { path: '/work/site/footer.css' }),
      result('t2', 'StrReplace', 'Updated'),
      reply('Fixed.'),
    ])
    const source = createCursorHistorySource({ root })
    const [listed] = await source.list()
    const events = await source.read(listed!)
    const items = events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))
    expect(items.map((item) => [item.type, item.role ?? item.command ?? item.path])).toEqual([
      ['message', 'user'],
      ['command', 'rg footer'],
      ['file_change', '/work/site/footer.css'],
      ['message', 'assistant'],
    ])
    expect(items[1]?.text).toBe('footer.css:3')
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'completed' })
  })

  it('runs while its last turn waits on tools and Cursor keeps writing', async () => {
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52af', [
      context,
      query('Go'),
      call('t1', 'Shell', { command: 'sleep 9' }),
    ])
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52b0', [context, query('Go'), reply('Done')])
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52b1', [context, query('Go'), call('t1', 'Shell', {})], {
      quietFor: CURSOR_QUIET_MS + 60_000,
    })
    const source = createCursorHistorySource({ root })
    await source.list()
    expect((await source.live()).map((entry) => entry.id)).toEqual([
      '00ac17b7-53f0-4a02-bdae-eb25c8ab52af',
    ])
    const [running] = (await source.list()).filter((session) => session.id.endsWith('2af'))
    const ends = (await source.read(running!)).flatMap((event) =>
      event.type === 'turn.completed' ? [event.status] : [],
    )
    expect(ends).toEqual(['interrupted'])
  })

  it('reads the root blob a protobuf message keeps its list in', () => {
    const hash = createHash('sha256').update('x').digest()
    const [only, ...rest] = protobufFields(field(1, hash))
    expect(rest).toEqual([])
    expect(only?.number).toBe(1)
    expect(Buffer.from(only!.bytes!).toString('hex')).toBe(hash.toString('hex'))
  })

  it('reads a first prompt TasteCode sent with its instructions as the words the user typed', async () => {
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52af', [
      context,
      query(
        '<system-instructions>\nWrite like a clear, capable teammate.\n</system-instructions>\n\nFix the footer',
      ),
      reply('Fixed.'),
      query('<system-instructions> is a tag I want explained'),
      reply('It is…'),
    ])
    const source = createCursorHistorySource({ root })
    const [listed] = await source.list()
    expect(listed?.title).toBe('Fix the footer')
    const prompts = (await source.read(listed!)).flatMap((event) =>
      event.type === 'item.completed' && event.item.role === 'user' ? [event.item.text] : [],
    )
    // The server drops a saved turn as TasteCode's own only when its words match the stored ones.
    expect(prompts).toEqual(['Fix the footer', '<system-instructions> is a tag I want explained'])
  })

  it('reads the files TasteCode named at the end of a prompt as its attachments', async () => {
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52af', [
      context,
      query('Read this\n\nAttached files:\n- E:\\work\\plan.md\n- /work/notes.txt'),
      reply('Done.'),
      query('Attached files:\n- /work/only.txt'),
      reply('Read.'),
      query('Make a list:\n\nAttached files:\n- the first\n- the second'),
    ])
    const source = createCursorHistorySource({ root })
    const [listed] = await source.list()
    expect(listed?.title).toBe('Read this')
    const prompts = (await source.read(listed!)).flatMap((event) =>
      event.type === 'item.completed' && event.item.role === 'user'
        ? [{ text: event.item.text, attachments: event.item.attachments }]
        : [],
    )
    expect(prompts).toEqual([
      { text: 'Read this', attachments: ['E:\\work\\plan.md', '/work/notes.txt'] },
      { text: '', attachments: ['/work/only.txt'] },
      // Written by the user: no list of paths.
      {
        text: 'Make a list:\n\nAttached files:\n- the first\n- the second',
        attachments: undefined,
      },
    ])
  })

  it('dates the first prompt at the chat start, even in a store written to for weeks', async () => {
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52af', [
      { role: 'system', content: 'You are…' },
      context,
      query('Fix the footer'),
      reply('Fixed.'),
    ])
    const source = createCursorHistorySource({ root })
    const [listed] = await source.list()
    // The store was written to last now; the chat's meta says it began at 1000.
    const user = (await source.read(listed!)).find(
      (event) => event.type === 'item.completed' && event.item.role === 'user',
    )
    expect(user?.type === 'item.completed' && user.item.createdAt).toBe(1000)
  })

  it('gives a store a revision no older reader gave it, so chats imported twice are read again', async () => {
    chat('00ac17b7-53f0-4a02-bdae-eb25c8ab52af', [context, query('Fix the footer')])
    const [listed] = await createCursorHistorySource({ root }).list()
    // Readers before 2026-12-09 keyed a store by `<size>:<mtime>:<wal size>:<wal mtime>`.
    expect(listed?.revision).toMatch(/^r4:/)
  })

  it('resolves a chat TasteCode ran through Cursor to its session', () => {
    expect(createCursorHistorySource({ root }).resolveSessionId?.('cursor-abc')).toBe('abc')
  })
})
