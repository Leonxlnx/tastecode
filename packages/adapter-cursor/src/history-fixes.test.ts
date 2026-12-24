import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCursorHistorySource, CURSOR_QUIET_MS } from './history.js'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cursor-history-fixes-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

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

type ChatFixtureOptions = {
  archives?: Array<Array<Record<string, unknown>>>
  legacyArchive?: Array<Record<string, unknown>>
  walMode?: boolean
  ageMs?: number
  dropFirstArchive?: boolean
}

function writeChat(
  id: string,
  messages: Array<Record<string, unknown>>,
  options: ChatFixtureOptions = {},
): string {
  const directory = path.join(root, 'folderhash', id)
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true })
  const dbPath = path.join(directory, 'store.db')
  const db = new DatabaseSync(dbPath)
  db.exec(
    options.walMode
      ? 'PRAGMA journal_mode = WAL; BEGIN'
      : 'PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY; BEGIN',
  )
  db.exec(
    'CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);',
  )
  const insert = db.prepare('INSERT OR REPLACE INTO blobs VALUES (?, ?)')
  const put = (data: Buffer): Buffer => {
    const hash = createHash('sha256').update(data).digest()
    insert.run(hash.toString('hex'), data)
    return hash
  }
  const packMessages = (list: Array<Record<string, unknown>>): Buffer =>
    Buffer.concat(list.map((message) => field(1, put(Buffer.from(JSON.stringify(message))))))

  const archiveFields: Buffer[] = []
  for (const [index, archived] of (options.archives ?? []).entries()) {
    const archiveBlob = packMessages(archived)
    const archiveHash = createHash('sha256').update(archiveBlob).digest()
    if (!(options.dropFirstArchive && index === 0)) {
      insert.run(archiveHash.toString('hex'), archiveBlob)
    }
    archiveFields.push(field(13, archiveHash))
  }
  if (options.legacyArchive) {
    archiveFields.push(field(11, put(packMessages(options.legacyArchive))))
  }
  const rootId = put(Buffer.concat([packMessages(messages), ...archiveFields])).toString('hex')
  db.prepare(`INSERT INTO meta VALUES ('0', ?)`).run(
    Buffer.from(
      JSON.stringify({
        agentId: id,
        latestRootBlobId: rootId,
        name: 'New Agent',
        createdAt: 1000,
      }),
    ).toString('hex'),
  )
  db.exec('COMMIT')
  db.close()
  if (options.ageMs) {
    const at = (Date.now() - options.ageMs) / 1000
    utimesSync(dbPath, at, at)
  }
  return directory
}

async function readCompleted(source = createCursorHistorySource({ root })) {
  const [session] = await source.list()
  expect(session).toBeDefined()
  const events = await source.read(session!)
  return {
    session: session!,
    items: events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : [])),
  }
}

const sessionRef = (id: string, locator: string, title: string) => ({
  id,
  workspacePath: '/work/site',
  title,
  createdAt: 1000,
  updatedAt: 2000,
  revision: 'r4:1',
  locator,
})

const system = { role: 'system', content: 'You are…' }
const context = {
  role: 'user',
  content: '<user_info>\nOS Version: darwin\nWorkspace Path: /work/site\n</user_info>',
}
const query = (text: string) => ({
  role: 'user',
  content: [{ type: 'text', text: `<user_query>\n${text}\n</user_query>` }],
})
const reply = (text: string) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
})
const summary = (text: string) => ({
  role: 'user',
  content: `<user_query>\n${text}\n</user_query>`,
  providerOptions: { cursor: { isSummary: true } },
})
const turns = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => [
    query(`Question ${from + i}`),
    reply(`Answer ${from + i}`),
  ]).flat()

describe('S114: compacted Cursor chats preserve archived messages and stable turn/item IDs', () => {
  it('reads field 13 summary_archives in order before field 1 and keeps turn/item IDs identical across compaction', async () => {
    const id = '11ac17b7-53f0-4a02-bdae-eb25c8ab52af'
    const source = createCursorHistorySource({ root })
    const readRows = async () =>
      (await readCompleted(source)).items.map((item) => [item.turnId, item.id, item.text])

    // Before compaction: 5 turns live in root_prompt_messages_json.
    writeChat(id, [system, context, ...turns(1, 5)])
    const beforeTurns = await readRows()
    expect(beforeTurns).toHaveLength(10)

    // After first compaction: turns 1-4 move into field 13 archive 0, a summary is
    // inserted in field 1, turn 5 stays in field 1, and turn 6 is added.
    writeChat(id, [system, context, summary('Summary of turns 1-4'), ...turns(5, 6)], {
      archives: [turns(1, 4)],
    })
    const afterOneTurns = await readRows()
    expect(afterOneTurns).toHaveLength(12)
    // Every single pre-compaction turn and item (including surviving turn 5!) kept its exact ID.
    expect(afterOneTurns.slice(0, 10)).toEqual(beforeTurns)
    expect(afterOneTurns.slice(10).map((row) => row[2])).toEqual(['Question 6', 'Answer 6'])

    // After a second compaction: archive 0 holds turns 1-4, archive 1 holds turns 5-6,
    // and field 1 holds the new summary plus turn 7.
    writeChat(id, [system, context, summary('Summary of turns 1-6'), ...turns(7, 7)], {
      archives: [turns(1, 4), turns(5, 6)],
    })
    const afterTwoTurns = await readRows()
    expect(afterTwoTurns).toHaveLength(14)
    expect(afterTwoTurns.slice(0, 12)).toEqual(afterOneTurns)
    expect(afterTwoTurns.slice(12).map((row) => row[2])).toEqual(['Question 7', 'Answer 7'])
  })

  it('gives identical repeated prompts distinct occurrence-numbered IDs that survive compaction', async () => {
    const id = '22ac17b7-53f0-4a02-bdae-eb25c8ab52af'
    const repeated = [query('Continue'), reply('Step 1'), query('Continue'), reply('Step 2')]
    const source = createCursorHistorySource({ root })
    const readUserIds = async () =>
      (await readCompleted(source)).items
        .filter((item) => item.role === 'user')
        .map((item) => item.id)

    writeChat(id, [system, context, ...repeated, query('Continue'), reply('Step 3')])
    const beforeUserIds = await readUserIds()
    expect(new Set(beforeUserIds).size).toBe(3)
    expect(beforeUserIds[1]).toBe(`${beforeUserIds[0]}:2`)
    expect(beforeUserIds[2]).toBe(`${beforeUserIds[0]}:3`)

    // Move first two repeated prompts into field 13 archive.
    writeChat(id, [system, context, summary('Earlier steps'), query('Continue'), reply('Step 3')], {
      archives: [repeated],
    })
    expect(await readUserIds()).toEqual(beforeUserIds)
  })

  it('reads legacy field 11 summary_archive when field 13 is absent', async () => {
    const id = '33ac17b7-53f0-4a02-bdae-eb25c8ab52af'
    writeChat(id, [system, context, query('Later question'), reply('Later answer')], {
      legacyArchive: [query('Earlier question'), reply('Earlier answer')],
    })
    const { items } = await readCompleted()
    expect(items.map((item) => item.text)).toEqual([
      'Earlier question',
      'Earlier answer',
      'Later question',
      'Later answer',
    ])
  })

  it('throws INCOMPLETE_PROVIDER_HISTORY when an archive or message blob is missing', async () => {
    const id = '44ac17b7-53f0-4a02-bdae-eb25c8ab52af'
    const directory = writeChat(id, [system, context, query('Recent'), reply('Ok')], {
      archives: [[query('Archived'), reply('Old')]],
      dropFirstArchive: true,
    })
    const source = createCursorHistorySource({ root })
    await expect(source.read(sessionRef(id, directory, 'Test'))).rejects.toMatchObject({
      code: 'INCOMPLETE_PROVIDER_HISTORY',
    })
  })

  it('returns empty array when store.db was removed', async () => {
    const id = '55ac17b7-53f0-4a02-bdae-eb25c8ab52af'
    const directory = path.join(root, 'folderhash', id)
    mkdirSync(directory, { recursive: true })
    const source = createCursorHistorySource({ root })
    await expect(source.read(sessionRef(id, directory, 'Gone'))).resolves.toEqual([])
  })
})

describe('S115: reading closed WAL stores does not refresh updatedAt or mark old chats live', () => {
  it('ignores 0-byte store.db-wal files left by read-only opens for both revision and updatedAt', async () => {
    const id = '66ac17b7-53f0-4a02-bdae-eb25c8ab52af'
    const directory = writeChat(id, [context, query('Unanswered prompt')], {
      walMode: true,
      ageMs: 30 * 24 * 60 * 60 * 1000,
    })
    const dbMtime = statSync(path.join(directory, 'store.db')).mtimeMs

    const source = createCursorHistorySource({ root })
    const [scan1] = await source.list()
    expect(scan1?.updatedAt).toBe(dbMtime)

    // Opening the WAL store read-only leaves a 0-byte store.db-wal with current mtime.
    // Ensure a 0-byte -wal exists with current mtime even on platforms where SQLite cleans up.
    const walPath = path.join(directory, 'store.db-wal')
    writeFileSync(walPath, Buffer.alloc(0))
    expect(statSync(walPath).size).toBe(0)

    // Second scan must NOT bump updatedAt to now, must NOT change the revision key,
    // and must NOT mark the unanswered 30-day-old chat as live.
    const [scan2] = await source.list()
    expect(scan2!.updatedAt).toBe(dbMtime)
    expect(scan2!.revision).toBe(scan1!.revision)
    expect(await source.live()).toEqual([])
  })

  it('still tracks non-empty store.db-wal writes as active updates and live turns', async () => {
    const id = '77ac17b7-53f0-4a02-bdae-eb25c8ab52af'
    const directory = writeChat(id, [context, query('Still running')], {
      walMode: true,
      ageMs: CURSOR_QUIET_MS + 10 * 60_000,
    })
    const source = createCursorHistorySource({ root })
    const [before] = await source.list()
    expect(await source.live()).toEqual([])

    // Simulate Cursor actively writing WAL frames (> 0 bytes) now.
    const walPath = path.join(directory, 'store.db-wal')
    writeFileSync(walPath, Buffer.alloc(64, 1))
    const walMtime = statSync(walPath).mtimeMs

    const [after] = await source.list()
    expect(after!.revision).not.toBe(before!.revision)
    expect(after!.updatedAt).toBe(walMtime)
    expect((await source.live()).map((entry) => entry.id)).toEqual([id])
  })
})

describe('S021 history compatibility: strips pre-init interrupted-messages wrapper', () => {
  it('extracts the actual user prompt and title when an interrupted-prior-messages block precedes it', async () => {
    writeChat('88ac17b7-53f0-4a02-bdae-eb25c8ab52af', [
      context,
      query(
        '<system-instructions>\nReply briefly.\n</system-instructions>\n\n' +
          '<interrupted-prior-messages>\nThe user sent the following message(s) earlier:\n- Build with Vue\n</interrupted-prior-messages>\n\n' +
          'No wait, use React',
      ),
      reply('Using React.'),
      query('<interrupted-prior-messages> is a tag I want explained'),
      reply('Sure.'),
    ])
    const { session, items } = await readCompleted()
    expect(session.title).toBe('No wait, use React')
    expect(items.filter((item) => item.role === 'user').map((item) => item.text)).toEqual([
      'No wait, use React',
      '<interrupted-prior-messages> is a tag I want explained',
    ])
  })
})
