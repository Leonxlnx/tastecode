import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DomainEventSchema, type DomainEvent } from '@harness/contracts'
import { createCodexHistorySource } from './history.js'

const roots: string[] = []
const at = '2026-09-15T10:00:00.000Z'
const record = (type: string, payload: unknown, timestamp = at) => ({ type, timestamp, payload })
const response = (payload: unknown) => record('response_item', payload)
const event = (payload: unknown) => record('event_msg', payload)
const rich = (item: unknown, turn_id = 'turn-one') =>
  event({ type: 'item_completed', turn_id, item, started_at_ms: Date.parse(at) })
const items = (events: DomainEvent[]) =>
  events.flatMap((entry) => (entry.type === 'item.completed' ? [entry.item] : []))

async function store(records: unknown[], archived = false) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codex-history-'))
  roots.push(root)
  const directory = path.join(root, archived ? 'archived_sessions' : 'sessions', '2026', '09', '15')
  await mkdir(directory, { recursive: true })
  const file = path.join(directory, 'rollout-native-session.jsonl')
  await writeFile(
    file,
    [record('session_meta', { id: 'native-session', cwd: '/project', timestamp: at }), ...records]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n',
  )
  return { root, file, source: createCodexHistorySource({ codexHome: root }) }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('native Codex history', () => {
  it.each([false, true])(
    'identifies internal reviewers from rollout metadata (indexed: %s)',
    async (indexed) => {
      const { root, file, source } = await store([])
      const content =
        [
          record('session_meta', {
            id: 'native-session',
            cwd: '/project',
            timestamp: at,
            source: { subagent: { other: 'guardian' } },
            parent_thread_id: 'user-chat',
          }),
          event({ type: 'user_message', message: 'Assess this command' }),
        ]
          .map((line) => JSON.stringify(line))
          .join('\n') + '\n'
      await writeFile(file, content)
      if (indexed) {
        const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
        db.exec(
          'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, created_at INTEGER, updated_at INTEGER)',
        )
        db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run(
          'native-session',
          file,
          '/project',
          'Codex chat',
          1,
          2,
        )
        db.close()
      }
      const session = (await source.list())[0]!
      expect(session.internal).toBe(true)
      expect((await source.list())[0]?.internal).toBe(true)
      expect(await source.read(session)).toEqual([])
      expect(await readFile(file, 'utf8')).toBe(content)
      const normal = await store([
        event({ type: 'user_message', message: 'Explain the guardian subagent' }),
      ])
      const userSession = (await normal.source.list())[0]!
      expect(userSession.internal).toBeUndefined()
      expect(items(await normal.source.read(userSession))[0]?.text).toBe(
        'Explain the guardian subagent',
      )
    },
  )

  it('takes thread sources from the index instead of opening each rollout', async () => {
    const { root, file, source } = await store([])
    // Headers that cannot be parsed prove the listing did not depend on them.
    await writeFile(file, 'not a rollout header\n')
    const userFile = path.join(path.dirname(file), 'rollout-user-session.jsonl')
    await writeFile(userFile, 'not a rollout header\n')
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)')
    insert.run('reviewer', file, '/project', 'Review', '{"subagent":{"other":"guardian"}}', 1, 2)
    insert.run('user-chat', userFile, '/project', 'Fix the build', 'vscode', 1, 3)
    db.close()

    const listed = new Map((await source.list()).map((session) => [session.id, session]))

    expect(listed.get('reviewer')?.internal).toBe(true)
    expect(listed.get('user-chat')).toMatchObject({ title: 'Fix the build', locator: userFile })
    expect(listed.get('user-chat')?.internal).toBeUndefined()
  })

  // Windows compares paths without case; elsewhere another case is another file.
  it.runIf(process.platform === 'win32')(
    'takes the index entry of a rollout Codex recorded in another case',
    async () => {
      const { root, file, source } = await store([])
      // A header that cannot be parsed proves the session came from the index.
      await writeFile(file, 'not a rollout header\n')
      const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
      db.exec(
        'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, created_at INTEGER, updated_at INTEGER)',
      )
      db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        'user-chat',
        file.toLowerCase(),
        '/project',
        'Fix the build',
        'vscode',
        1,
        3,
      )
      db.close()

      expect(await source.list()).toEqual([
        expect.objectContaining({ id: 'user-chat', title: 'Fix the build' }),
      ])
    },
  )

  it('reuses unchanged sessions between listings and rebuilds changed ones', async () => {
    const { root, file, source } = await store([])
    const database = path.join(root, 'state_5.sqlite')
    const db = new DatabaseSync(database)
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'native-session',
      file,
      '/project',
      'First title',
      'cli',
      1,
      2,
    )
    db.close()
    const [first] = await source.list()

    expect((await source.list())[0]).toBe(first)

    const update = new DatabaseSync(database)
    update.prepare('UPDATE threads SET title = ? WHERE id = ?').run('Index title', 'native-session')
    update.close()
    const [indexed] = await source.list()
    expect(indexed).not.toBe(first)
    expect(indexed?.title).toBe('Index title')

    await writeFile(
      path.join(root, 'session_index.jsonl'),
      JSON.stringify({ id: 'native-session', thread_name: 'Renamed', updated_at: at }) + '\n',
    )
    expect((await source.list())[0]?.title).toBe('Renamed')
  })

  it('reads the index again after a rewrite that kept its size and modification time', async () => {
    const { root, file, source } = await store([])
    const database = path.join(root, 'state_5.sqlite')
    const db = new DatabaseSync(database)
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, name TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'native-session',
      file,
      '/project',
      'Prompt',
      'First name',
      1,
      2,
    )
    // Both commits fall into one timestamp tick, so the second keeps this mtime.
    const tick = new Date(Math.floor(Date.now() / 1000) * 1000)
    await utimes(database, tick, tick)
    const now = vi.spyOn(Date, 'now').mockReturnValue(tick.getTime() + 100)
    try {
      expect((await source.list())[0]?.title).toBe('First name')
      db.prepare('UPDATE threads SET name = ?').run('Other name')
      await utimes(database, tick, tick)
      now.mockReturnValue(tick.getTime() + 5_000)

      const renamed = (await source.list())[0]

      expect(renamed?.title).toBe('Other name')
      // An index older than one tick is trusted without reading it again.
      expect((await source.list())[0]).toBe(renamed)
    } finally {
      now.mockRestore()
      db.close()
    }
  })

  it('checks indexed rollouts again when the index changes or a minute has passed', async () => {
    const { root, file, source } = await store([])
    const database = path.join(root, 'state_5.sqlite')
    const db = new DatabaseSync(database)
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'native-session',
      file,
      '/project',
      'Title',
      'cli',
      1,
      2,
    )
    // The mocked clock cannot tell a recent write, so the same-size update
    // below must not share the insert's timestamp tick.
    await utimes(database, new Date(at), new Date(at))
    const append = async (message: string) =>
      writeFile(
        file,
        `${await readFile(file, 'utf8')}${JSON.stringify(event({ type: 'agent_message', message }))}\n`,
      )
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      const first = (await source.list())[0]!
      await append('Two')
      expect((await source.list())[0]).toBe(first)
      now.mockReturnValue(1_060_000)
      const second = (await source.list())[0]!
      expect(second.revision).not.toBe(first.revision)
      await append('Three')
      db.prepare('UPDATE threads SET updated_at = 3').run()
      expect((await source.list())[0]!.revision).not.toBe(second.revision)
    } finally {
      now.mockRestore()
      db.close()
    }
  })

  it('skips turns already stored locally without parsing their payloads', async () => {
    const screenshot = `data:image/png;base64,${'iVBORw0KGgo'.repeat(20_000)}`
    const outsideTurn = (events: DomainEvent[]) =>
      events.filter((entry) =>
        entry.type === 'turn.started'
          ? entry.turn.id === 'outside-turn'
          : entry.type === 'item.completed'
            ? entry.item.turnId === 'outside-turn'
            : 'turnId' in entry && entry.turnId === 'outside-turn',
      )
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'local-turn' }),
      response({
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: 'Local prompt' },
          { type: 'input_image', image_url: screenshot },
        ],
      }),
      response({
        type: 'custom_tool_call_output',
        call_id: 'crop',
        output: [{ type: 'input_image', image_url: screenshot }],
      }),
      event({ type: 'user_message', message: 'Local prompt' }),
      event({ type: 'agent_message', message: 'Local answer' }),
      event({ type: 'task_complete', turn_id: 'local-turn' }),
      record('compacted', { message: 'Summary', replacement_history: [screenshot] }),
      event({ type: 'task_started', turn_id: 'outside-turn' }),
      response({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Outside prompt' }],
      }),
      event({ type: 'user_message', message: 'Outside prompt' }),
      event({ type: 'agent_message', message: 'Outside answer' }),
      event({ type: 'task_complete', turn_id: 'outside-turn' }),
    ])
    const session = (await source.list())[0]!
    const full = await source.read(session)
    const parse = vi.spyOn(JSON, 'parse')

    const skipped = await source.read(session, { localTurnIds: new Set(['local-turn']) })

    const longest = Math.max(...parse.mock.calls.map(([text]) => String(text).length))
    parse.mockRestore()
    expect(longest).toBeLessThan(screenshot.length)
    expect(outsideTurn(skipped)).toEqual(outsideTurn(full))
    expect(items(outsideTurn(skipped)).map((item) => item.text)).toEqual([
      'Outside prompt',
      'Outside answer',
    ])
  })

  it('keeps inline tool images out of imported tool calls', async () => {
    const data = 'iVBORw0KGgo'.repeat(5_000)
    const { source } = await store([
      event({ type: 'user_message', message: 'Crop the frames' }),
      rich({
        type: 'McpToolCall',
        id: 'mcp-image',
        server: 'node_repl',
        tool: 'js',
        arguments: { code: 'crop()' },
        result: { content: [{ type: 'image', data, mimeType: 'image/png' }] },
      }),
    ])

    const item = items(await source.read((await source.list())[0]!)).find(
      (entry) => entry.id === 'mcp-image',
    )

    expect(item).toMatchObject({
      text: expect.stringMatching(/^node_repl\.js\n[\s\S]*"code": "crop\(\)"[\s\S]*\n\n\[image]$/),
    })
    expect(item?.attachments).toBeUndefined()
    expect(item?.text).not.toContain(data)
  })

  it('bounds native prompt previews and hashes revisions without truncating chat content', async () => {
    const prompt = 'Full user prompt '.repeat(7000)
    const { root, file, source } = await store([event({ type: 'user_message', message: prompt })])
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, preview TEXT, name TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'native-session',
      file,
      '/project',
      prompt,
      `Current preview ${prompt}`,
      null,
      1,
      2,
    )
    db.close()
    const session = (await source.list())[0]!
    expect(session.title).toBe(`Current preview ${prompt}`.slice(0, 200).trim())
    expect(session.revision).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(session).length).toBeLessThan(1200)
    expect(items(await source.read(session))[0]?.text).toBe(prompt)
  })

  it('keeps indexed titles after the Codex home was copied to another folder', async () => {
    const { root, file } = await store([event({ type: 'user_message', message: 'Prompt' })])
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run(
      'native-session',
      file,
      '/project',
      'Invented indexed title',
      1,
      2,
    )
    db.close()
    // The rows still name the rollouts at the old place, as after a copy or restore.
    const copy = await mkdtemp(path.join(os.tmpdir(), 'codex-history-copy-'))
    roots.push(copy)
    await cp(root, copy, { recursive: true })
    const [session] = await createCodexHistorySource({ codexHome: copy }).list()
    expect(session).toMatchObject({ title: 'Invented indexed title' })
    expect(session?.locator).toBe(path.join(copy, path.relative(root, file)))
  })

  it('uses current native names and newer sidecar renames instead of prompt titles', async () => {
    const { root, file, source } = await store([])
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, name TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    const now = Date.parse(at)
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'native-session',
      file,
      '/project',
      'Original user prompt',
      'Current native name',
      now / 1000,
      now / 1000 + 20,
    )
    const sidecar = (thread_name: string, offset: number) =>
      JSON.stringify({
        id: 'native-session',
        thread_name,
        updated_at: new Date(now + offset).toISOString(),
      })
    await writeFile(path.join(root, 'session_index.jsonl'), `${sidecar('Old index name', 10000)}\n`)
    const initial = (await source.list())[0]!
    expect(initial.title).toBe('Current native name')
    db.prepare('UPDATE threads SET name = ?').run('Renamed in the provider')
    const renamed = (await source.list())[0]!
    expect(renamed.title).toBe('Renamed in the provider')
    expect(renamed.revision).not.toBe(initial.revision)
    await writeFile(
      path.join(root, 'session_index.jsonl'),
      `${sidecar('New index name', 30000)}\n${sidecar('Stale appended name', 5000)}\n`,
    )
    expect((await source.list())[0]!.title).toBe('New index name')
    db.prepare('UPDATE threads SET name = NULL, updated_at = ?').run(now / 1000 + 40)
    expect((await source.list())[0]!.title).toBe('New index name')
    db.close()
  })

  it('uses the name index with older schemas and bounds metadata-only fallback titles', async () => {
    const { root, file, source } = await store([])
    const db = new DatabaseSync(path.join(root, 'state_4.sqlite'))
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run(
      'native-session',
      file,
      '/project',
      'Prompt text '.repeat(5000),
      1,
      9999999999,
    )
    db.close()
    await writeFile(
      path.join(root, 'session_index.jsonl'),
      `${JSON.stringify({ id: 'native-session', thread_name: 'User chosen name', updated_at: at })}\n`,
    )
    expect((await source.list())[0]!.title).toBe('User chosen name')
    await rm(path.join(root, 'state_4.sqlite'))
    await rm(path.join(root, 'session_index.jsonl'))
    await writeFile(
      file,
      `${JSON.stringify(record('session_meta', { id: 'native-session', cwd: '/project', title: 'Header preview '.repeat(5000), timestamp: at }))}\n`,
    )
    const fallback = (await source.list())[0]!
    expect(fallback.title.length).toBeLessThanOrEqual(200)
    expect(fallback.revision.length).toBe(64)
  })

  it('discovers active, archived, indexed, and unindexed sessions without changing the native store', async () => {
    const { root, file, source } = await store([], true)
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'native-session',
      file,
      '/project',
      'Saved title',
      1,
      2,
      Date.parse(at),
      Date.parse(at) + 7,
    )
    db.close()
    const before = await readFile(path.join(root, 'state_5.sqlite'))
    const session = (await source.list())[0]
    expect(session).toMatchObject({
      id: 'native-session',
      title: 'Saved title',
      archived: true,
      createdAt: Date.parse(at),
    })
    expect(await readFile(path.join(root, 'state_5.sqlite'))).toEqual(before)
    expect(await source.read({ ...session!, locator: '/etc/passwd' })).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'thread.started' })]),
    )
    expect(await source.read({ ...session!, id: 'not-discovered', locator: file })).toEqual([])

    const directory = path.join(root, 'sessions')
    await mkdir(directory)
    await writeFile(
      path.join(directory, 'extra.jsonl'),
      JSON.stringify(record('session_meta', { id: 'unindexed', cwd: '/another', timestamp: at })),
    )
    expect((await source.list()).map((entry) => entry.id).sort()).toEqual([
      'native-session',
      'unindexed',
    ])
  })

  it('preserves native rich messages, reasoning, command output, files, tools, images, and turn IDs once', async () => {
    const markdown = '  # Hello\n\n```ts\nconst x = 1\n```\n'
    const image = 'data:image/png;base64,iVBORw0KGgo='
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      response({
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: 'private configuration' }],
      }),
      response({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'injected environment' }],
      }),
      event({ type: 'user_message', message: 'Actual user', local_images: ['/project/shot.png'] }),
      rich({
        type: 'UserMessage',
        id: 'user-one',
        content: [
          { type: 'text', text: 'Actual user' },
          { type: 'image', image_url: image },
        ],
      }),
      rich({
        type: 'Reasoning',
        id: 'reasoning-one',
        summary_text: ['A thought\n\n'],
        raw_content: [],
      }),
      response({
        type: 'reasoning',
        id: 'reasoning-one',
        summary: [{ type: 'summary_text', text: 'A thought\n\n' }],
        encrypted_content: 'opaque',
      }),
      response({
        type: 'function_call',
        call_id: 'command-one',
        name: 'exec_command',
        arguments: '{"cmd":"pwd"}',
      }),
      rich({
        type: 'CommandExecution',
        id: 'command-one',
        command: ['pwd'],
        aggregated_output: '/project\n',
        exit_code: 0,
        duration: { secs: 1, nanos: 500000000 },
      }),
      response({
        type: 'function_call_output',
        call_id: 'command-one',
        output: 'duplicate output',
      }),
      rich({
        type: 'FileChange',
        id: 'files-one',
        changes: {
          'a.ts': { type: 'update', unified_diff: '@@ -1 +1 @@\n-old\n+new\n' },
          'b.ts': { type: 'add', content: 'new file\n' },
        },
      }),
      rich({
        type: 'McpToolCall',
        id: 'mcp-one',
        server: 'images',
        tool: 'preview',
        arguments: { size: 1 },
        result: {
          content: [
            { type: 'text', text: 'tool result\n' },
            { type: 'image', data: 'YWJj', mimeType: 'image/png' },
          ],
        },
      }),
      response({
        type: 'message',
        id: 'answer-one',
        role: 'assistant',
        phase: 'final_answer',
        content: [{ type: 'output_text', text: markdown }],
      }),
      rich({
        type: 'AgentMessage',
        id: 'answer-one',
        phase: 'final_answer',
        content: [{ type: 'text', text: markdown }],
      }),
      event({ type: 'agent_message', phase: 'final_answer', message: markdown }),
      event({ type: 'task_complete', turn_id: 'turn-one', completed_at: Date.parse(at) + 3000 }),
    ])
    const session = (await source.list())[0]!
    const events = await source.read(session)
    events.forEach((entry) => expect(DomainEventSchema.safeParse(entry).success).toBe(true))
    expect(events).toEqual(await source.read(session))
    expect(items(events).filter((entry) => entry.type === 'message')).toEqual([
      expect.objectContaining({ id: 'user-one', text: 'Actual user', attachments: [image] }),
      expect.objectContaining({ id: 'answer-one', text: markdown, phase: 'final_answer' }),
    ])
    expect(items(events).filter((entry) => entry.type === 'reasoning')).toHaveLength(1)
    expect(items(events).filter((entry) => entry.type === 'command')).toEqual([
      expect.objectContaining({
        command: 'pwd',
        text: '/project\n',
        exitCode: 0,
        durationMs: 1500,
      }),
    ])
    expect(items(events).filter((entry) => entry.type === 'file_change')).toHaveLength(2)
    expect(items(events).find((entry) => entry.id === 'mcp-one')).toMatchObject({
      text: expect.stringContaining('tool result\n'),
    })
    expect(items(events).find((entry) => entry.id === 'mcp-one')?.attachments).toBeUndefined()
    expect(events.find((entry) => entry.type === 'diff.updated')).toMatchObject({
      diff: expect.stringContaining('-old\n+new\n'),
    })
    expect(events.at(-1)).toEqual({
      type: 'turn.completed',
      turnId: 'turn-one',
      status: 'completed',
      completedAt: Date.parse(at) + 3000,
    })
  })

  it('reads older response/event transcripts and preserves repeated messages and separate turns', async () => {
    const { source } = await store([
      response({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'First' }] }),
      record('turn_context', { turn_id: 'old-turn' }),
      event({ type: 'user_message', message: 'First', local_images: ['/project/image.png'] }),
      response({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Same' }],
      }),
      event({ type: 'agent_message', message: 'Same' }),
      response({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Same' }],
      }),
      event({ type: 'agent_message', message: 'Same' }),
      response({
        type: 'function_call',
        call_id: 'shell',
        name: 'functions.exec_command',
        arguments: '{"cmd":"false"}',
      }),
      response({
        type: 'function_call_output',
        call_id: 'shell',
        output: '{"output":"failed\\n","exit_code":1}',
      }),
      event({ type: 'task_complete', turn_id: 'old-turn' }),
      event({ type: 'task_started', turn_id: 'second-turn' }),
      event({ type: 'user_message', message: 'Next' }),
      event({ type: 'agent_reasoning', text: 'Open thought' }),
      event({ type: 'turn_aborted', turn_id: 'second-turn' }),
    ])
    const events = await source.read((await source.list())[0]!)
    expect(
      events.filter((entry) => entry.type === 'turn.started').map((entry) => entry.turn.id),
    ).toEqual(['old-turn', 'second-turn'])
    expect(items(events).filter((entry) => entry.text === 'Same')).toHaveLength(2)
    expect(items(events).find((entry) => entry.text === 'First')).toMatchObject({
      attachments: ['/project/image.png'],
    })
    expect(items(events).find((entry) => entry.type === 'command')).toMatchObject({
      text: 'failed\n',
      exitCode: 1,
      status: 'failed',
    })
    expect(events.at(-1)).toMatchObject({ turnId: 'second-turn', status: 'interrupted' })
  })

  describe('a rollout of a Codex before 0.100, which marks no turns', () => {
    const said = (role: 'user' | 'assistant', text: string) =>
      response({
        type: 'message',
        role,
        content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
      })
    /** One turn as Codex 0.80 to 0.98 saved it: the prompt twice, and no turn records. */
    const turnOf = (prompt: string, answer: string) => [
      said('user', '<environment_context>\n  <cwd>/project</cwd>\n</environment_context>'),
      said('user', prompt),
      event({ type: 'user_message', message: prompt }),
      response({ type: 'ghost_snapshot', ghost_commit: { id: 'abc' } }),
      record('turn_context', { cwd: '/project', model: 'gpt-5' }),
      event({ type: 'agent_reasoning', text: `Thinking about ${prompt}` }),
      said('assistant', answer),
      event({ type: 'agent_message', message: answer }),
    ]
    const shape = (events: DomainEvent[]) => {
      const turns: Array<{ said: string[]; status?: string }> = []
      for (const entry of events) {
        if (entry.type === 'turn.started') turns.push({ said: [] })
        else if (entry.type === 'item.completed' && entry.item.type === 'message')
          turns.at(-1)!.said.push(entry.item.text ?? '')
        else if (entry.type === 'turn.completed') turns.at(-1)!.status = entry.status
      }
      return turns
    }

    it('gives each prompt a turn of its own', async () => {
      const { source } = await store([
        ...turnOf('First', 'One'),
        ...turnOf('Second', 'Two'),
        ...turnOf('Second', 'Again two'),
      ])
      const events = await source.read((await source.list())[0]!)
      expect(shape(events)).toEqual([
        { said: ['First', 'One'], status: 'completed' },
        { said: ['Second', 'Two'], status: 'completed' },
        { said: ['Second', 'Again two'], status: 'completed' },
      ])
      expect(items(events).filter((entry) => entry.type === 'unknown')).toEqual([])
    })

    it('says a turn was stopped where the rollout says so', async () => {
      const { source } = await store([
        ...turnOf('First', 'One'),
        event({ type: 'turn_aborted', reason: 'interrupted' }),
        ...turnOf('Second', 'Two'),
      ])
      expect(shape(await source.read((await source.list())[0]!))).toEqual([
        { said: ['First', 'One'], status: 'interrupted' },
        { said: ['Second', 'Two'], status: 'completed' },
      ])
    })

    it('keeps the turns apart that a newer Codex added to it, and a steer inside its turn', async () => {
      const { source } = await store([
        ...turnOf('First', 'One'),
        event({ type: 'task_started', turn_id: 'named' }),
        said('user', 'Second'),
        event({ type: 'user_message', message: 'Second' }),
        said('assistant', 'Working'),
        said('user', 'Also this'),
        event({ type: 'user_message', message: 'Also this' }),
        said('assistant', 'Two'),
        event({ type: 'task_complete', turn_id: 'named' }),
      ])
      expect(shape(await source.read((await source.list())[0]!))).toEqual([
        { said: ['First', 'One'], status: 'completed' },
        { said: ['Second', 'Working', 'Also this', 'Two'], status: 'completed' },
      ])
    })

    it('leaves out the turns the user took back', async () => {
      const { source } = await store([
        ...turnOf('First', 'One'),
        ...turnOf('Wrong ask', 'Discarded'),
        ...turnOf('Wrong again', 'Discarded too'),
        event({ type: 'thread_rolled_back', num_turns: 2 }),
        ...turnOf('Right ask', 'Kept'),
      ])
      expect(shape(await source.read((await source.list())[0]!)).map(({ said }) => said)).toEqual([
        ['First', 'One'],
        ['Right ask', 'Kept'],
      ])
    })
  })

  it('leaves out turns with ids that the user took back, also beside turns stored locally', async () => {
    const turnOf = (id: string, prompt: string) => [
      event({ type: 'task_started', turn_id: id }),
      event({ type: 'user_message', message: prompt }),
      event({ type: 'agent_message', message: `${prompt}: done` }),
      event({ type: 'task_complete', turn_id: id }),
    ]
    const { source } = await store([
      ...turnOf('a', 'Kept'),
      ...turnOf('b', 'Withdrawn'),
      event({ type: 'thread_rolled_back', num_turns: 1 }),
      ...turnOf('c', 'After'),
    ])
    const session = (await source.list())[0]!
    for (const localTurnIds of [undefined, new Set(['b'])])
      expect(
        items(await source.read(session, localTurnIds ? { localTurnIds } : undefined)).map(
          ({ text }) => text,
        ),
      ).toEqual(['Kept', 'Kept: done', 'After', 'After: done'])
  })

  describe('a rollout that goes on from another one', () => {
    const [PARENT, CHILD, EDITED] = [
      '01a1a489-6770-7312-b2bc-dd7f815b0180',
      '01a1a48a-599f-7510-a828-7657da72f6a9',
      '01a1a48b-10de-77a0-a232-646b9eae9da4',
    ]
    const turnOf = (id: string, prompt: string) => [
      event({ type: 'task_started', turn_id: id }),
      event({ type: 'user_message', message: prompt }),
      event({ type: 'agent_message', message: `${prompt}: done` }),
      event({ type: 'task_complete', turn_id: id }),
    ]
    /** Writes one rollout under its own id; the thread it belongs to can be another. */
    async function save(
      root: string,
      day: string,
      rolloutId: string,
      meta: Record<string, unknown>,
      records: unknown[],
    ) {
      const directory = path.join(root, 'sessions', '2026', '11', day)
      await mkdir(directory, { recursive: true })
      const file = path.join(directory, `rollout-2026-11-${day}T10-00-00-${rolloutId}.jsonl`)
      const lines = [
        record('session_meta', { id: rolloutId, cwd: '/project', timestamp: at, ...meta }),
        ...records,
      ].map((line, ordinal) => JSON.stringify({ ordinal, ...(line as object) }))
      await writeFile(file, lines.join('\n') + '\n')
      /** Where the file ends after so many records, its header included. */
      const end = (count: number) => ({
        end_ordinal_exclusive: count,
        end_byte_offset: Buffer.byteLength(lines.slice(0, count).join('\n') + '\n'),
      })
      return { file, end }
    }
    const home = async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'codex-history-'))
      roots.push(root)
      return root
    }
    const prompts = async (root: string, id: string) => {
      const source = createCodexHistorySource({ codexHome: root })
      const session = (await source.list()).find((one) => one.id === id)!
      return items(await source.read(session)).flatMap((item) =>
        item.role === 'user' ? [item.text] : [],
      )
    }

    it('shows a fork with the conversation before it, up to where it left', async () => {
      const root = await home()
      const parent = await save(root, '01', PARENT, {}, [
        ...turnOf('a', 'One'),
        ...turnOf('b', 'Two'),
        ...turnOf('c', 'Only in the first chat'),
      ])
      await save(
        root,
        '02',
        CHILD,
        { forked_from_id: PARENT, history_base: { thread_id: PARENT, ...parent.end(9) } },
        turnOf('d', 'After the fork'),
      )
      expect(await prompts(root, CHILD)).toEqual(['One', 'Two', 'After the fork'])
      expect(await prompts(root, PARENT)).toEqual(['One', 'Two', 'Only in the first chat'])
    })

    it('shows an edited chat without the turns after the edited prompt', async () => {
      const root = await home()
      const first = await save(root, '01', PARENT, {}, [
        ...turnOf('a', 'One'),
        ...turnOf('b', 'Edited away'),
      ])
      // The new rollout has an id of its own and stays in the thread.
      await save(
        root,
        '02',
        EDITED,
        { id: PARENT, history_base: { thread_id: PARENT, ...first.end(5) } },
        turnOf('c', 'Edited'),
      )
      expect(await prompts(root, PARENT)).toEqual(['One', 'Edited'])
    })

    it('shows what is there when the rollout it goes on from is gone', async () => {
      const root = await home()
      await save(
        root,
        '02',
        CHILD,
        { history_base: { thread_id: PARENT, end_ordinal_exclusive: 9, end_byte_offset: 900 } },
        turnOf('d', 'After the fork'),
      )
      expect(await prompts(root, CHILD)).toEqual(['After the fork'])
    })

    it('ends at rollouts that name each other', async () => {
      const root = await home()
      const end = { end_ordinal_exclusive: 100 }
      await save(
        root,
        '01',
        PARENT,
        { history_base: { thread_id: CHILD, ...end } },
        turnOf('a', 'One'),
      )
      await save(
        root,
        '02',
        CHILD,
        { history_base: { thread_id: PARENT, ...end } },
        turnOf('b', 'Two'),
      )
      expect(await prompts(root, CHILD)).toEqual(['One', 'Two'])
    })
  })

  it('shows a prompt without the context the Codex app or an editor put above it', async () => {
    const files = [
      '# Files mentioned by the user:',
      '',
      '## plan.md: /project/docs/plan.md',
      '## shot 1.png: C:\\shots\\shot 1.png',
      '',
      '## My request for Codex:',
      'Read both',
      '',
    ].join('\n')
    const editor = [
      '# Context from my IDE setup:',
      '',
      '## Active file: src/app.ts',
      '',
      '## Open tabs:',
      '- app.ts: /project/src/app.ts',
      '',
      '## My request for Codex:',
      'Fix it. ## My request for Codex: is a line I typed',
    ].join('\n')
    const typed = 'Explain this:\n## My request for Codex:\nwhat is it?'
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      event({ type: 'user_message', message: files, local_images: ['C:\\shots\\shot 1.png'] }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
      event({ type: 'task_started', turn_id: 'turn-two' }),
      rich(
        { type: 'UserMessage', id: 'u2', content: [{ type: 'text', text: editor }] },
        'turn-two',
      ),
      event({ type: 'task_complete', turn_id: 'turn-two' }),
      event({ type: 'task_started', turn_id: 'turn-three' }),
      event({ type: 'user_message', message: typed }),
      event({ type: 'task_complete', turn_id: 'turn-three' }),
    ])
    const said = items(await source.read((await source.list())[0]!))
    expect(said.map(({ text, attachments }) => ({ text, attachments }))).toEqual([
      { text: 'Read both', attachments: ['C:\\shots\\shot 1.png', '/project/docs/plan.md'] },
      { text: 'Fix it. ## My request for Codex: is a line I typed', attachments: undefined },
      { text: typed, attachments: undefined },
    ])
  })

  it('shows a command the user ran in Codex as a command, once', async () => {
    const shell = (command: string, code: number, output: string) =>
      response({
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: `<user_shell_command>\n<command>\n${command}\n</command>\n<result>\nExit code: ${code}\nDuration: 0.1 seconds\nOutput:\n${output}\n</result>\n</user_shell_command>`,
          },
        ],
      })
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      shell('git status', 0, 'clean'),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
      event({ type: 'task_started', turn_id: 'turn-two' }),
      rich(
        {
          type: 'CommandExecution',
          id: 'own',
          command: ['bash', '-lc', 'false'],
          aggregated_output: 'no',
          exit_code: 1,
        },
        'turn-two',
      ),
      shell('false', 1, 'no'),
      event({ type: 'task_complete', turn_id: 'turn-two' }),
    ])
    const read = items(await source.read((await source.list())[0]!))
    expect(read).toEqual([
      expect.objectContaining({
        type: 'command',
        command: 'git status',
        text: 'clean',
        exitCode: 0,
        status: 'completed',
      }),
      expect.objectContaining({ type: 'command', command: 'bash -lc false', exitCode: 1 }),
    ])
  })

  it('names reviews, searches, pictures and calls to other agents instead of showing their data', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({ type: 'EnteredReviewMode', id: '1', user_facing_hint: 'current changes' }),
      rich({ type: 'ExitedReviewMode', id: '2', review_output: { findings: [{ title: 'P1' }] } }),
      rich({ type: 'WebSearch', id: '3', query: 'horsetail fall', action: { type: 'search' } }),
      rich({ type: 'ImageGeneration', id: '4', status: 'completed', result: 'aGVsbG8=' }),
      rich({
        type: 'CollabAgentToolCall',
        id: '5',
        tool: 'spawn_agent',
        status: 'completed',
        sender_thread_id: 'main',
        receiver_thread_ids: ['helper'],
        prompt: 'Read the docs',
        agents_states: { helper: 'pending_init' },
      }),
      rich({
        type: 'CollabAgentToolCall',
        id: '6',
        tool: 'wait',
        status: 'completed',
        receiver_thread_ids: ['helper'],
        agents_states: { helper: { completed: 'All read' } },
      }),
      rich({ type: 'CollabAgentToolCall', id: '7', tool: 'future_tool', status: 'completed' }),
      rich({ type: 'ContextCompaction', id: '8' }),
    ])
    const read = items(await source.read((await source.list())[0]!))
    expect(read.map((item) => [item.type, item.text?.split('\n')[0]])).toEqual([
      ['tool_call', 'enter review mode'],
      ['tool_call', 'exit review mode'],
      ['tool_call', 'Web search'],
      ['tool_call', 'Image generated'],
      ['tool_call', 'Spawned a subagent'],
      ['tool_call', 'Subagent finished'],
      ['unknown', expect.stringContaining('{')],
      ['notice', 'Compacted the conversation'],
    ])
  })

  it('opens sessions listed from a linked sessions folder', async () => {
    const { root, source } = await store([event({ type: 'user_message', message: 'Linked chat' })])
    const elsewhere = await mkdtemp(path.join(os.tmpdir(), 'codex-history-linked-'))
    roots.push(elsewhere)
    await rename(path.join(root, 'sessions'), path.join(elsewhere, 'sessions'))
    // A junction needs no privilege on Windows; other systems ignore the type.
    await symlink(path.join(elsewhere, 'sessions'), path.join(root, 'sessions'), 'junction')

    const session = (await source.list())[0]!

    expect(items(await source.read(session)).map((entry) => entry.text)).toEqual(['Linked chat'])
  })

  it('isolates corrupt rows, corrupt indexes, missing stores, and unfinished writes', async () => {
    const { root, file, source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      event({ type: 'user_message', message: 'Keep this' }),
      response({ type: 'reasoning', encrypted_content: 'not readable' }),
    ])
    await writeFile(path.join(root, 'state_99.sqlite'), 'not sqlite')
    await writeFile(
      file,
      `${await readFile(file, 'utf8')}malformed row\n${JSON.stringify(event({ type: 'agent_message', message: 'Still readable' }))}\n{"partial":`,
    )
    await writeFile(path.join(root, 'sessions', 'bad.jsonl'), 'broken')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const listed = await source.list()
    expect(listed).toHaveLength(1)
    // The unreadable index is named in the server log instead of silently dropping titles.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('state_99.sqlite'))
    warn.mockRestore()
    const events = await source.read(listed[0]!)
    expect(items(events).map((entry) => entry.text)).toEqual(['Keep this', 'Still readable'])
    expect(events.at(-1)).toMatchObject({ status: 'interrupted' })
    expect(
      await createCodexHistorySource({ codexHome: path.join(root, 'missing') }).list(),
    ).toEqual([])
  })

  it('refreshes changed transcripts and sidecar names while retaining earlier item IDs', async () => {
    const { root, file, source } = await store([event({ type: 'user_message', message: 'One' })])
    await writeFile(
      path.join(root, 'session_index.jsonl'),
      `${JSON.stringify({ id: 'native-session', thread_name: 'Named chat', updated_at: at })}\n`,
    )
    const first = (await source.list())[0]!
    const previous = items(await source.read(first))[0]!
    await writeFile(
      file,
      `${await readFile(file, 'utf8')}${JSON.stringify(event({ type: 'agent_message', message: 'Two' }))}\n`,
    )
    const second = (await source.list())[0]!
    expect(second.title).toBe('Named chat')
    expect(second.revision).not.toBe(first.revision)
    expect(items(await source.read(second))[0]!.id).toBe(previous.id)
  })

  it('shows multi-part reasoning once although Codex also writes each part as an event', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      event({ type: 'user_message', message: 'Plan it' }),
      response({
        type: 'reasoning',
        id: 'reasoning-one',
        summary: [
          { type: 'summary_text', text: 'First' },
          { type: 'summary_text', text: 'Second' },
        ],
      }),
      event({ type: 'agent_reasoning', text: 'First' }),
      event({ type: 'agent_reasoning', text: 'Second' }),
      rich({
        type: 'Reasoning',
        id: 'reasoning-two',
        summary_text: ['Third'],
        raw_content: ['Raw'],
      }),
      event({ type: 'agent_reasoning', text: 'Third' }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const events = await source.read((await source.list())[0]!)
    expect(
      items(events)
        .filter((entry) => entry.type === 'reasoning')
        .map((entry) => entry.text),
    ).toEqual(['First\n\nSecond', 'Third\n\nRaw'])
  })

  it('does not let malformed rich items hide other messages and preserves unknown future items', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({ type: 'FutureActivity', description: 'Future details' }),
      response({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Keep this answer' }],
      }),
      rich({ type: 'Reasoning', id: 'reasoning', summary_text: ['First', 'Second'] }),
      rich({
        type: 'FileChange',
        id: 'added',
        changes: { 'new.ts': { type: 'add', content: 'one\ntwo\n' } },
      }),
    ])
    const events = await source.read((await source.list())[0]!)
    expect(items(events).find((entry) => entry.type === 'message')?.text).toBe('Keep this answer')
    expect(items(events).find((entry) => entry.type === 'unknown')?.text).toContain(
      'Future details',
    )
    expect(items(events).find((entry) => entry.type === 'reasoning')?.text).toBe('First\n\nSecond')
    expect(items(events).find((entry) => entry.type === 'file_change')).toMatchObject({
      linesAdded: 2,
      text: '@@ -0,0 +1,2 @@\n+one\n+two\n',
    })
  })

  it('reads web searches and sleeps that Codex records as extensions, and skips its tool list and settings', async () => {
    // Shapes captured from Codex 0.166 rollouts.
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      response({
        type: 'additional_tools',
        id: 'at_1',
        role: 'developer',
        tools: [{ type: 'namespace', name: 'functions', description: '', tools: [] }],
      }),
      response({ type: 'configuration_update', reasoning: { effort: 'low' } }),
      rich({
        type: 'Extension',
        kind: 'web.search',
        id: 'exec-search',
        query: 'Yosemite Horsetail Fall February',
        action: { type: 'search', query: 'Yosemite Horsetail Fall February', queries: null },
        results: [{ type: 'text_result', title: 'Horsetail Fall', url: 'https://www.nps.gov/' }],
      }),
      rich({ type: 'Extension', kind: 'clock.sleep', id: 'call_sleep', durationMs: 45_000 }),
      rich({ type: 'Extension', kind: 'future.tool', id: 'exec-future', detail: 'Keep me' }),
      response({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Done' }],
      }),
    ])
    const read = items(await source.read((await source.list())[0]!))

    expect(read.map((entry) => [entry.type, entry.text.split('\n')[0]])).toEqual([
      ['tool_call', 'Web search'],
      ['tool_call', 'Sleep'],
      ['unknown', expect.stringContaining('{')],
      ['message', 'Done'],
    ])
    expect(read[0]?.text).toBe('Web search\nYosemite Horsetail Fall February')
    expect(read[1]).toMatchObject({ durationMs: 45_000 })
    expect(read[2]?.text).toContain('Keep me')
  })

  it('joins the file patches of an imported turn without a blank line between them', async () => {
    const edit = (id: string, file: string, from: string, to: string) =>
      rich({
        type: 'FileChange',
        id,
        changes: {
          [file]: { type: 'update', unified_diff: `@@ -1,2 +1,2 @@\n ${from}\n-old\n+${to}\n` },
        },
      })
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      edit('edit-a', '/project/a.txt', 'a', 'A'),
      edit('edit-b', '/project/b.txt', 'b', 'B'),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const events = await source.read((await source.list())[0]!)
    const file = (name: string, to: string) => [
      `diff --git a/${name} b/${name}`,
      `--- a/${name}`,
      `+++ b/${name}`,
      '@@ -1,2 +1,2 @@',
      ` ${name[0]}`,
      '-old',
      `+${to}`,
    ]
    expect(events.find((entry) => entry.type === 'diff.updated')).toMatchObject({
      diff: [...file('a.txt', 'A'), ...file('b.txt', 'B'), ''].join('\n'),
    })
  })

  it('keeps an empty created file as a patch with only its header', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({
        type: 'FileChange',
        id: 'files',
        changes: {
          '/project/__init__.py': { type: 'add', content: '' },
          '/project/a.txt': { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+A\n' },
        },
      }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const events = await source.read((await source.list())[0]!)
    expect(items(events).find((entry) => entry.path === '/project/__init__.py')).toMatchObject({
      text: 'add /project/__init__.py',
      linesAdded: 0,
    })
    const diff = events.find((entry) => entry.type === 'diff.updated')
    expect(diff?.type === 'diff.updated' && diff.diff).toBe(
      'diff --git a/__init__.py b/__init__.py\nnew file mode 100644\n' +
        'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+A\n',
    )
  })

  it('marks imported file creations and deletions so Git does not read /dev/null as a path', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({
        type: 'FileChange',
        id: 'files',
        changes: {
          '/project/new.txt': { type: 'add', content: 'fresh\n' },
          '/project/old.txt': { type: 'delete', content: 'gone\n' },
        },
      }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const events = await source.read((await source.list())[0]!)
    const diff = events.find((entry) => entry.type === 'diff.updated')
    expect(diff?.type === 'diff.updated' && diff.diff).toBe(
      [
        'diff --git a/new.txt b/new.txt',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new.txt',
        '@@ -0,0 +1,1 @@',
        '+fresh',
        'diff --git a/old.txt b/old.txt',
        'deleted file mode 100644',
        '--- a/old.txt',
        '+++ /dev/null',
        '@@ -1,1 +0,0 @@',
        '-gone',
        '',
      ].join('\n'),
    )
  })

  it('leaves out huge file contents, which Undo then refuses to touch', async () => {
    const huge = 'QUJD'.repeat(300_000)
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({
        type: 'FileChange',
        id: 'files',
        changes: {
          '/project/chunk.b64': { type: 'add', content: huge },
          '/project/old.b64': { type: 'delete', content: `${huge}\n${huge}\n` },
          '/project/a.txt': { type: 'add', content: 'small\n' },
        },
      }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const events = await source.read((await source.list())[0]!)
    expect(items(events)).toMatchObject([
      { text: 'add /project/chunk.b64\n1.2 MB, too large to show', linesAdded: 1, linesRemoved: 0 },
      {
        text: 'delete /project/old.b64\n2.4 MB, too large to show',
        linesAdded: 0,
        linesRemoved: 2,
      },
      { path: '/project/a.txt', linesAdded: 1 },
    ])
    expect(JSON.stringify(events).length).toBeLessThan(5_000)

    const diff = events.find((entry) => entry.type === 'diff.updated')
    const repo = await mkdtemp(path.join(os.tmpdir(), 'codex-history-repo-'))
    roots.push(repo)
    execFileSync('git', ['init', '--quiet', repo])
    await writeFile(path.join(repo, 'chunk.b64'), huge)
    await writeFile(path.join(repo, 'a.txt'), 'small\n')
    expect(() =>
      execFileSync('git', ['apply', '--reverse', '--binary', '--recount', '-'], {
        cwd: repo,
        input: diff?.type === 'diff.updated' ? diff.diff : '',
        stdio: 'pipe',
      }),
    ).toThrow('cannot apply binary patch')
    expect(await readFile(path.join(repo, 'chunk.b64'), 'utf8')).toBe(huge)
    expect(existsSync(path.join(repo, 'a.txt'))).toBe(true)
  })

  it('keeps the pictures of a large prompt and only a mark for those of a tool', async () => {
    const picture = `data:image/png;base64,${'A'.repeat(100_000)}`
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      event({ type: 'user_message', message: 'Look', images: [picture] }),
      response({ type: 'custom_tool_call', call_id: 'shot', name: 'browser', input: 'shoot()' }),
      response({
        type: 'custom_tool_call_output',
        call_id: 'shot',
        output: [{ type: 'input_image', image_url: picture }],
      }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const [prompt, tool] = items(await source.read((await source.list())[0]!))
    expect(prompt?.attachments).toEqual([picture])
    expect(tool?.text).toBe('browser\n\nshoot()\n\n[image]')
  })

  it('keeps the destination of imported renames so Undo moves the files back', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({
        type: 'FileChange',
        id: 'moved',
        changes: {
          'old.txt': {
            type: 'update',
            unified_diff: '@@ -1 +1 @@\n-one\n+two\n',
            move_path: 'new.txt',
          },
        },
      }),
      rich({
        type: 'FileChange',
        id: 'renamed',
        changes: [{ path: 'a.txt', kind: { type: 'update', move_path: 'b.txt' }, diff: '' }],
      }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const events = await source.read((await source.list())[0]!)
    const diff = events.find((entry) => entry.type === 'diff.updated')
    const repo = await mkdtemp(path.join(os.tmpdir(), 'codex-history-repo-'))
    roots.push(repo)
    execFileSync('git', ['init', '--quiet', repo])
    await writeFile(path.join(repo, 'new.txt'), 'two\n')
    await writeFile(path.join(repo, 'b.txt'), 'same\n')

    execFileSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--reverse', '--binary', '--recount', '-'],
      { cwd: repo, input: diff?.type === 'diff.updated' ? diff.diff : '' },
    )

    expect(await readFile(path.join(repo, 'old.txt'), 'utf8')).toBe('one\n')
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('same\n')
    expect(existsSync(path.join(repo, 'new.txt'))).toBe(false)
    expect(existsSync(path.join(repo, 'b.txt'))).toBe(false)
  })

  it('names imported Windows files in Git headers relative to the project with / separators', async () => {
    const { file, source } = await store([])
    await writeFile(
      file,
      [
        record('session_meta', { id: 'native-session', cwd: 'C:\\proj', timestamp: at }),
        event({ type: 'task_started', turn_id: 'turn-one' }),
        rich({
          type: 'FileChange',
          id: 'files',
          changes: {
            'C:\\proj\\src\\a.ts': {
              type: 'update',
              unified_diff: '@@ -1 +1 @@\n-a\n+A\n',
              move_path: 'C:\\proj\\src\\b.ts',
            },
            'D:\\elsewhere\\c.ts': { type: 'add', content: 'c\n' },
          },
        }),
        event({ type: 'task_complete', turn_id: 'turn-one' }),
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    )
    const events = await source.read((await source.list())[0]!)
    const diff = events.find((entry) => entry.type === 'diff.updated')
    expect(diff?.type === 'diff.updated' && diff.diff).toBe(
      [
        'diff --git a/src/a.ts b/src/b.ts',
        'rename from src/a.ts',
        'rename to src/b.ts',
        '--- a/src/a.ts',
        '+++ b/src/b.ts',
        '@@ -1 +1 @@',
        '-a',
        '+A',
        'diff --git a/D:/elsewhere/c.ts b/D:/elsewhere/c.ts',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/D:/elsewhere/c.ts',
        '@@ -0,0 +1,1 @@',
        '+c',
        '',
      ].join('\n'),
    )
    expect(items(events).map((entry) => entry.path)).toEqual([
      'C:\\proj\\src\\a.ts',
      'D:\\elsewhere\\c.ts',
    ])
  })

  it('marks an imported file content without a final newline', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({
        type: 'FileChange',
        id: 'files',
        changes: { '/project/new.txt': { type: 'add', content: 'one\ntwo' } },
      }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const events = await source.read((await source.list())[0]!)
    expect(items(events).find((entry) => entry.type === 'file_change')).toMatchObject({
      linesAdded: 2,
      text: '@@ -0,0 +1,2 @@\n+one\n+two\n\\ No newline at end of file\n',
    })
  })

  it('counts imported lines that start with ++ or --', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({
        type: 'FileChange',
        id: 'files',
        changes: {
          '/project/old.sql': { type: 'delete', content: '-- setup\nselect 1;\n' },
          '/project/new.c': { type: 'add', content: '++count;\n' },
        },
      }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
    ])
    const events = await source.read((await source.list())[0]!)
    expect(items(events).filter((entry) => entry.type === 'file_change')).toMatchObject([
      { path: '/project/old.sql', linesAdded: 0, linesRemoved: 2 },
      { path: '/project/new.c', linesAdded: 1, linesRemoved: 0 },
    ])
  })

  it("reads a review as the one turn it ran in, without the reviewer's turn or messages", async () => {
    // codex-cli 0.166.0's rollout of an inline /review: the reviewer's turn starts inside
    // the review turn and never ends, and its prompt and the review handed back to the
    // model are messages of their own.
    const review = '01a1a489-9d1d-7c53-8998-4f58dcc550c7'
    const reviewer = '01a1a48a-599f-7510-a828-7657da72f6a9'
    const rollout = await readFile(
      new URL('./fixtures/review-rollout-codex-0.166.jsonl', import.meta.url),
      'utf8',
    )
    const { source } = await store(
      rollout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as unknown),
    )
    const session = (await source.list())[0]!
    const turnIds = (events: DomainEvent[]) =>
      new Set(
        events.flatMap((entry) =>
          entry.type === 'turn.started'
            ? [entry.turn.id]
            : entry.type === 'item.completed'
              ? [entry.item.turnId]
              : 'turnId' in entry
                ? [entry.turnId]
                : [],
        ),
      )

    const events = await source.read(session)
    expect(turnIds(events)).toEqual(new Set([review]))
    expect(events.filter((entry) => entry.type === 'turn.completed')).toEqual([
      expect.objectContaining({ turnId: review, status: 'completed' }),
    ])
    expect(items(events).filter((item) => item.type === 'message')).toEqual([
      expect.objectContaining({
        role: 'assistant',
        text: expect.stringContaining('[P1] Preserve the empty-list result'),
      }),
    ])
    expect(items(events).map((item) => item.command)).toContainEqual(
      expect.stringContaining('git status --short'),
    )
    expect(items(events).filter((item) => item.type === 'unknown')).toEqual([])

    // The chat that ran the review has that turn; nothing else is left to import, and the
    // review's own records are skipped without being parsed.
    const parse = vi.spyOn(JSON, 'parse')
    const skipped = await source.read(session, { localTurnIds: new Set([review]) })
    const parsed = parse.mock.calls.map(([text]) => String(text))
    parse.mockRestore()
    expect([...turnIds(skipped)].filter((id) => id !== review)).toEqual([])
    expect(turnIds(skipped)).not.toContain(reviewer)
    expect(parsed.some((text) => text.includes('<user_action>'))).toBe(false)
  })

  describe('a session Codex continued in a second rollout', () => {
    const turnOf = (id: string, text: string, when: string) => [
      record('event_msg', { type: 'task_started', turn_id: id }, when),
      record(
        'event_msg',
        {
          type: 'item_completed',
          turn_id: id,
          item: { type: 'AgentMessage', id: `${id}-m`, content: [{ type: 'Text', text }] },
        },
        when,
      ),
      record('event_msg', { type: 'task_complete', turn_id: id }, when),
    ]
    async function split(first: unknown[], second: unknown[]) {
      const { root, file } = await store([])
      await rm(file)
      const directory = path.dirname(file)
      const names = [
        'rollout-2026-09-11T21-50-48-native-session.jsonl',
        'rollout-2026-09-17T22-37-00-native-session.jsonl',
      ]
      for (const [at, records] of [first, second].entries())
        await writeFile(
          path.join(directory, names[at]!),
          [
            record('session_meta', {
              id: 'native-session',
              cwd: '/project',
              timestamp: `2026-09-1${at === 0 ? 1 : 7}T20:00:00.000Z`,
            }),
            ...records,
          ]
            .map((line) => JSON.stringify(line))
            .join('\n') + '\n',
        )
      return { root, files: names.map((name) => path.join(directory, name)) }
    }
    const texts = (events: DomainEvent[]) => items(events).map((item) => item.text)

    it('lists one chat and reads both parts in order, whichever file was touched last', async () => {
      const { root, files } = await split(
        turnOf('t1', 'first', '2026-09-11T20:01:00.000Z'),
        turnOf('t2', 'second', '2026-09-17T20:38:00.000Z'),
      )
      const seen = new Set<string>()
      for (const [older, newer] of [
        [1_000, 2_000],
        [2_000, 1_000],
        [1_000, 1_000],
      ] as const) {
        await utimes(files[0]!, older, older)
        await utimes(files[1]!, newer, newer)
        const source = createCodexHistorySource({ codexHome: root })
        const sessions = await source.list()
        expect(sessions).toHaveLength(1)
        expect(sessions[0]!.locator).toBe(files[1])
        const events = await source.read(sessions[0]!)
        expect(texts(events)).toEqual(['first', 'second'])
        expect(events.filter((entry) => entry.type === 'thread.started')).toHaveLength(1)
        seen.add(JSON.stringify(events.map((entry) => entry.type)))
      }
      expect(seen.size).toBe(1)
    })

    it('keeps its revision while nothing changes and changes it when either part does', async () => {
      const { root, files } = await split(
        turnOf('t1', 'first', '2026-09-11T20:01:00.000Z'),
        turnOf('t2', 'second', '2026-09-17T20:38:00.000Z'),
      )
      const source = createCodexHistorySource({ codexHome: root })
      const [before] = await source.list()
      const [again] = await source.list()
      expect(again).toBe(before)
      await writeFile(
        files[1]!,
        turnOf('t3', 'third', '2026-09-18T08:00:00.000Z')
          .map((line) => JSON.stringify(line))
          .join('\n') + '\n',
        { flag: 'a' },
      )
      const [after] = await source.list()
      expect(after!.revision).not.toBe(before!.revision)
      expect(texts(await source.read(after!))).toEqual(['first', 'second', 'third'])
    })

    it('shows a turn both files hold once, as the later file has it', async () => {
      const { root } = await split(
        [
          ...turnOf('t1', 'first', '2026-09-11T20:01:00.000Z'),
          ...turnOf('t2', 'cut off', '2026-09-11T21:00:00.000Z'),
        ],
        [
          ...turnOf('t2', 'whole', '2026-09-11T21:00:00.000Z'),
          ...turnOf('t3', 'third', '2026-09-17T20:38:00.000Z'),
        ],
      )
      const source = createCodexHistorySource({ codexHome: root })
      const [session] = await source.list()
      expect(texts(await source.read(session!))).toEqual(['first', 'whole', 'third'])
    })
  })
  it('keeps late native activities in their completed turn without duplicating the turn', async () => {
    const { source } = await store([
      event({ type: 'task_started', turn_id: 'turn-one' }),
      rich({ type: 'UserMessage', id: 'user', content: [{ type: 'text', text: 'Start' }] }),
      event({ type: 'task_complete', turn_id: 'turn-one' }),
      rich({ type: 'SubAgentActivity', id: 'late', kind: 'interacted' }),
      event({ type: 'user_message', message: 'Next turn' }),
      record('turn_context', { turn_id: 'turn-two' }),
    ])
    const events = await source.read((await source.list())[0]!)
    expect(
      events.filter((entry) => entry.type === 'turn.started').map((entry) => entry.turn.id),
    ).toEqual(['turn-one', 'turn-two'])
    expect(items(events).find((entry) => entry.id === 'late')?.turnId).toBe('turn-one')
  })

  it.each([true, false])(
    'keeps the next turn in its own turn after a late item of an earlier one (ended: %s)',
    async (ended) => {
      const { source } = await store([
        event({ type: 'task_started', turn_id: 'turn-one' }),
        event({ type: 'user_message', message: 'Question one' }),
        ...(ended ? [event({ type: 'task_complete', turn_id: 'turn-one' })] : []),
        event({ type: 'task_started', turn_id: 'turn-two' }),
        event({ type: 'user_message', message: 'Question two' }),
        rich({ type: 'SubAgentActivity', id: 'late', kind: 'interacted' }),
        event({ type: 'agent_message', message: 'Answer two' }),
        response({
          type: 'function_call',
          call_id: 'list',
          name: 'exec_command',
          arguments: '{"cmd":"ls"}',
        }),
        event({ type: 'task_complete', turn_id: 'turn-two' }),
      ])
      const session = (await source.list())[0]!
      const placed = (events: DomainEvent[]) =>
        items(events).map((entry) => `${entry.turnId}: ${entry.command ?? entry.text}`)
      const turnTwo = ['turn-two: Question two', 'turn-two: Answer two', 'turn-two: ls']

      expect(placed(await source.read(session))).toEqual([
        'turn-one: Question one',
        'turn-one: Subagent interacted\n',
        ...turnTwo,
      ])
      const skipped = await source.read(session, { localTurnIds: new Set(['turn-one']) })
      expect(placed(skipped).filter((entry) => entry.startsWith('turn-two'))).toEqual(turnTwo)
    },
  )
})
