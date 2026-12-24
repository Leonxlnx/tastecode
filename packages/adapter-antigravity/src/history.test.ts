import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAntigravityHistorySource } from './history.js'

let root: string
/** An absolute folder on this platform (`/work/site` is not absolute on Windows), as Antigravity stores it. */
const WORKSPACE = path.resolve('/work/site')
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'antigravity-history-'))
  mkdirSync(path.join(root, 'conversations'))
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

// A protobuf writer for the fields the reader takes, as agy 1.x writes them.
type Value = number | string | Message
type Message = Array<[number, Value]>
function encode(message: Message): Buffer {
  const varint = (value: number) => {
    const out: number[] = []
    while (value >= 0x80) {
      out.push((value & 0x7f) | 0x80)
      value = Math.floor(value / 128)
    }
    out.push(value)
    return Buffer.from(out)
  }
  return Buffer.concat(
    message.map(([number, value]) => {
      if (typeof value === 'number') return Buffer.concat([varint(number * 8), varint(value)])
      const bytes = typeof value === 'string' ? Buffer.from(value) : encode(value)
      return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes])
    }),
  )
}
const at = (seconds: number): Message => [
  [
    1,
    [
      [1, seconds],
      [2, 0],
    ],
  ],
]
const prompt = (words: string, seconds: number) =>
  encode([
    [1, 14],
    [4, 3],
    [5, at(seconds)],
    [19, [[2, words]]],
  ])
const reply = (words: string, seconds: number, working?: string) =>
  encode([
    [1, 15],
    [4, 3],
    [5, at(seconds)],
    [20, [...(working ? [[3, working] as [number, Value]] : []), [1, words]]],
  ])
const tool = (name: string, args: object, output: string, seconds: number) =>
  encode([
    [1, 132],
    [4, 3],
    [
      5,
      [
        ...at(seconds),
        [
          4,
          [
            [1, 'call_1'],
            [2, name],
            [3, JSON.stringify(args)],
          ],
        ],
      ],
    ],
    [
      140,
      [
        [
          2,
          [
            [
              1,
              `Created At: 2026-11-20T22:07:04+01:00\nCompleted At: 2026-11-20T22:07:05+01:00\n${output}`,
            ],
          ],
        ],
      ],
    ],
  ])

const ID = '8900acdd-cf49-4a34-a974-d3c13113a0db'

/**
 * A fixture database written in one transaction without flushing to disk: every statement on
 * its own made SQLite create a journal and flush it, and those flushes stalled for seconds on
 * a busy Windows runner. The reader opens the finished file either way.
 */
function fixture(file: string, write: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY; BEGIN')
  write(db)
  db.exec('COMMIT')
  db.close()
}

function conversation(id: string, steps: Array<[number, Buffer]>) {
  fixture(path.join(root, 'conversations', `${id}.db`), (db) => {
    db.exec(
      'CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)',
    )
    const insert = db.prepare('INSERT INTO steps VALUES (?, ?, 3, ?)')
    steps.forEach(([type, payload], index) => insert.run(index, type, payload))
  })
}

function summaries(rows: Array<Record<string, unknown>>) {
  fixture(path.join(root, 'conversation_summaries.db'), (db) => writeSummaries(db, rows))
}

function writeSummaries(db: DatabaseSync, rows: Array<Record<string, unknown>>) {
  db.exec(`CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text, preview text,
    step_count integer, last_modified_time datetime, workspace_uris text, status text, not_fully_idle numeric,
    killed numeric, parent_conversation_id text, nesting_depth integer)`)
  const insert = db.prepare(
    'INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  for (const row of rows) {
    insert.run(
      String(row['id']),
      String(row['title'] ?? ''),
      String(row['preview'] ?? ''),
      Number(row['steps'] ?? 3),
      String(row['modified'] ?? '2026-11-20 21:36:27.617453+00:00'),
      JSON.stringify([pathToFileURL(WORKSPACE).href]),
      String(row['status'] ?? 'CASCADE_RUN_STATUS_IDLE'),
      Number(row['notIdle'] ?? 0),
      0,
      String(row['parent'] ?? ''),
      Number(row['depth'] ?? 0),
    )
  }
}

describe('Antigravity history', () => {
  it('lists top-level conversations, titled by their name or first prompt', async () => {
    conversation(ID, [
      [
        14,
        prompt(
          '<system-instructions>\nBe brief.\n</system-instructions>\nFix the footer',
          1795208819,
        ),
      ],
    ])
    conversation('8900acdd-cf49-4a34-a974-d3c13113a0dc', [[14, prompt('Look it up', 1795208819)]])
    summaries([
      { id: ID, preview: '<system-instructions>' },
      { id: '8900acdd-cf49-4a34-a974-d3c13113a0dc', parent: ID, depth: 1 },
    ])
    const sessions = await createAntigravityHistorySource({ roots: [root] }).list()
    expect(
      sessions.map(({ id, title, workspacePath, createdAt }) => ({
        id,
        title,
        workspacePath,
        createdAt,
      })),
    ).toEqual([
      { id: ID, title: 'Fix the footer', workspacePath: WORKSPACE, createdAt: 1795208819000 },
    ])
  })

  it('reads prompts, what the agent says while it works, commands with their output and replies', async () => {
    conversation(ID, [
      [14, prompt('Fix the footer', 1795208819)],
      [15, reply('', 1795208820, 'Looking at the footer')],
      [132, tool('run_command', { CommandLine: 'rg footer' }, 'footer.css:3', 1795208821)],
      [132, tool('edit_file', { Path: '/work/site/footer.css' }, 'Made 1 replacement', 1795208822)],
      [15, reply('Fixed.', 1795208823)],
    ])
    summaries([{ id: ID, title: 'Footer fix' }])
    const source = createAntigravityHistorySource({ roots: [root] })
    const [listed] = await source.list()
    expect(listed).toMatchObject({ title: 'Footer fix', named: true })
    const events = await source.read(listed!)
    const items = events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))
    expect(
      items.map((item) => [item.type, item.role ?? item.command ?? item.path, item.text]),
    ).toEqual([
      ['message', 'user', 'Fix the footer'],
      ['reasoning', undefined, 'Looking at the footer'],
      ['command', 'rg footer', 'footer.css:3'],
      ['file_change', '/work/site/footer.css', undefined],
      ['message', 'assistant', 'Fixed.'],
    ])
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'completed' })
  })

  it('ends a turn whose last step is a tool as interrupted', async () => {
    conversation(ID, [
      [14, prompt('Go', 1795208819)],
      [132, tool('run_command', { CommandLine: 'sleep 9' }, '', 1795208821)],
    ])
    summaries([{ id: ID }])
    const source = createAntigravityHistorySource({ roots: [root] })
    const [listed] = await source.list()
    expect((await source.read(listed!)).at(-1)).toMatchObject({ status: 'interrupted' })
  })

  it('runs while Antigravity marks the conversation running', async () => {
    conversation(ID, [[14, prompt('Go', 1795208819)]])
    const idle = '8900acdd-cf49-4a34-a974-d3c13113a0dd'
    conversation(idle, [[14, prompt('Go', 1795208819)]])
    const now = Date.parse('2026-11-20T21:40:00Z')
    summaries([
      {
        id: ID,
        status: 'CASCADE_RUN_STATUS_RUNNING',
        notIdle: 1,
        modified: '2026-11-20 21:39:50.1+00:00',
      },
      { id: idle, modified: '2026-11-20 21:39:50.1+00:00' },
      {
        id: '8900acdd-cf49-4a34-a974-d3c13113a0de',
        status: 'CASCADE_RUN_STATUS_RUNNING',
        modified: '2026-11-20 19:00:00.1+00:00',
      },
    ])
    writeFileSync(path.join(root, 'conversations', `${ID}.db-wal`), 'x')
    const live = await createAntigravityHistorySource({ roots: [root] }).live(now)
    expect(live.map((entry) => entry.id)).toEqual([ID])
  })

  it('resolves a chat TasteCode ran through agy acp to its conversation', () => {
    expect(
      createAntigravityHistorySource({ roots: [root] }).resolveSessionId?.(`acp-antigravity-${ID}`),
    ).toBe(ID)
  })

  it('extracts attachment paths and inline media metadata from type 14 steps (S122)', async () => {
    const file = path.join(WORKSPACE, 'shot.png')
    const promptWithAttachments = encode([
      [1, 14],
      [4, 3],
      [5, at(1795208819)],
      [
        19,
        [
          [2, 'Check this screenshot'],
          [3, [[1, pathToFileURL(file).href]]],
          [4, [[1, 'image/png']]],
        ],
      ],
    ])
    conversation(ID, [
      [14, promptWithAttachments],
      [15, reply('Looks good.', 1795208820)],
    ])
    summaries([{ id: ID }])
    const source = createAntigravityHistorySource({ roots: [root] })
    expect(source.omitsAttachments).toBe(true)
    const [listed] = await source.list()
    const events = await source.read(listed!)
    const userItem = events.find(
      (event) => event.type === 'item.completed' && event.item.role === 'user',
    )
    expect(userItem).toMatchObject({
      type: 'item.completed',
      item: {
        role: 'user',
        text: 'Check this screenshot',
        attachments: [file, 'data:image/png;base64,'],
      },
    })
  })

  it('preserves trailing spaces in user prompts so echo matching does not duplicate them (S122)', async () => {
    conversation(ID, [
      [
        14,
        prompt(
          '<system-instructions>\nBe brief.\n</system-instructions>\n\nCheck spacing  ',
          1795208819,
        ),
      ],
      [15, reply('Checked.', 1795208820)],
    ])
    summaries([{ id: ID }])
    const source = createAntigravityHistorySource({ roots: [root] })
    const [listed] = await source.list()
    const events = await source.read(listed!)
    const userItem = events.find(
      (event) => event.type === 'item.completed' && event.item.role === 'user',
    )
    expect(userItem).toMatchObject({
      type: 'item.completed',
      item: {
        role: 'user',
        text: 'Check spacing  ',
      },
    })
  })
})
