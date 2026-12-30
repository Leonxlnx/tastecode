import { Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  appendFile,
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ItemSchema, type Item, type ProviderHistorySession } from '@harness/contracts'
import { createCodexHistorySource } from './history.js'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) }
})

// Shapes from a codex 0.166 multi-agent v2 rollout of a spawned subagent, texts replaced:
// its own session_meta, then a copy of the parent's, the parent's history up to the spawn,
// and from `subagent_history_start_ordinal` on the subagent's own turn.
const child = '01a14938-3aa8-7d40-b113-7f848c86d071'
const parent = '01a14936-90eb-7c63-88ad-0dc9d0ad3bda'
const at = '2026-10-17T11:35:00.000Z'
const task = 'Read notes.txt in the current folder and reply with only its first line.'
const roots: string[] = []

const line = (ordinal: number, type: string, payload: unknown) => ({
  timestamp: at,
  ordinal,
  type,
  payload,
})
const provenance = (type: string) => ({
  turn_id: 'child-turn',
  content_item_metadata: [{ provenance: { type } }],
})
const taskContent = (payload: unknown) => [
  {
    type: 'input_text',
    text: 'Message Type: NEW_TASK\nTask name: /root/read_first_line\nSender: /root\nPayload:\n',
  },
  payload,
]

function rollout(taskPayload: unknown = { type: 'input_text', text: task }) {
  return [
    line(0, 'session_meta', {
      id: child,
      forked_from_id: parent,
      parent_thread_id: parent,
      timestamp: at,
      cwd: 'C:\\project',
      source: {
        subagent: {
          thread_spawn: {
            parent_thread_id: parent,
            depth: 1,
            agent_path: '/root/read_first_line',
            agent_nickname: 'Locke',
            agent_role: null,
          },
        },
      },
      thread_source: 'subagent',
      agent_path: '/root/read_first_line',
      subagent_history_start_ordinal: 6,
      multi_agent_version: 'v2',
    }),
    line(1, 'session_meta', { id: parent, timestamp: at, cwd: 'C:\\project', source: 'vscode' }),
    line(2, 'event_msg', { type: 'task_started', turn_id: 'parent-turn' }),
    line(3, 'response_item', {
      type: 'message',
      id: 'parent-prompt',
      role: 'user',
      content: [{ type: 'input_text', text: 'Use a subagent to read notes.txt' }],
      internal_chat_message_metadata_passthrough: provenance('user'),
    }),
    line(4, 'response_item', {
      type: 'function_call',
      name: 'spawn_agent',
      namespace: 'collaboration',
      call_id: 'call_62a5',
      arguments: JSON.stringify({ task_name: 'read_first_line', message: task }),
    }),
    line(5, 'event_msg', { type: 'turn_aborted', turn_id: 'parent-turn', reason: 'interrupted' }),
    line(6, 'event_msg', { type: 'task_started', turn_id: 'child-turn' }),
    line(7, 'response_item', {
      type: 'message',
      role: 'developer',
      content: [{ type: 'input_text', text: 'private configuration' }],
    }),
    line(8, 'response_item', {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: '# AGENTS.md instructions' }],
      internal_chat_message_metadata_passthrough: provenance('agents_md'),
    }),
    line(9, 'turn_context', { turn_id: 'child-turn', cwd: 'C:\\project', model: 'gpt-6-luna' }),
    line(10, 'inter_agent_communication_metadata', { trigger_turn: true }),
    line(11, 'response_item', {
      type: 'agent_message',
      id: 'amsg_task',
      author: '/root',
      recipient: '/root/read_first_line',
      content: taskContent(taskPayload),
    }),
    line(12, 'event_msg', {
      type: 'item_completed',
      thread_id: child,
      turn_id: 'child-turn',
      item: {
        type: 'CommandExecution',
        id: 'exec-c003',
        command: ['pwsh', '-Command', 'Get-Content notes.txt -TotalCount 1'],
        aggregated_output: 'Tiny scratch project for a subagent capture.\r\n',
        exit_code: 0,
        duration: { secs: 0, nanos: 806000000 },
      },
      started_at_ms: Date.parse(at),
    }),
    line(13, 'event_msg', {
      type: 'item_completed',
      thread_id: child,
      turn_id: 'child-turn',
      item: {
        type: 'AgentMessage',
        id: 'msg_answer',
        content: [{ type: 'Text', text: 'Tiny scratch project for a subagent capture.' }],
        phase: 'final_answer',
      },
      started_at_ms: Date.parse(at) + 1000,
    }),
    line(14, 'response_item', {
      type: 'message',
      id: 'msg_answer',
      role: 'assistant',
      phase: 'final_answer',
      content: [{ type: 'output_text', text: 'Tiny scratch project for a subagent capture.' }],
    }),
    line(15, 'event_msg', { type: 'task_complete', turn_id: 'child-turn' }),
  ]
}

async function home(records: unknown[], options: { indexed?: boolean; name?: string } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codex-subagent-'))
  roots.push(root)
  const directory = path.join(root, 'sessions', '2026', '10', '17')
  await mkdir(directory, { recursive: true })
  const file = path.join(directory, options.name ?? `rollout-2026-10-17T11-35-00-${child}.jsonl`)
  await writeFile(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n')
  if (options.indexed) {
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT)')
    db.prepare('INSERT INTO threads VALUES (?, ?)').run(child, file)
    db.close()
  }
  return { root, file }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// The parent chat's saved session; Codex finds a subagent by its own thread id instead.
const parentSession: ProviderHistorySession = {
  id: parent,
  workspacePath: 'C:\\project',
  title: 'Parent',
  createdAt: Date.parse(at),
  updatedAt: Date.parse(at),
  revision: '',
}
const spawnRow = (subagent: Partial<NonNullable<Item['subagent']>> = {}): Item => ({
  id: 'call_62a5',
  turnId: 'parent-turn',
  type: 'tool_call',
  status: 'completed',
  text: 'Subagent started',
  createdAt: Date.parse(at),
  subagent: { id: child, state: 'completed', ...subagent },
})
const transcript = (root: string, row = spawnRow()) =>
  createCodexHistorySource({ codexHome: root }).readSubagentTranscript!(parentSession, row)

describe('a Codex subagent’s own transcript', () => {
  it('shows the task its parent sent, its work and its answer, without the parent’s copy', async () => {
    const records = rollout()
    const { root, file } = await home(records)
    const items = await transcript(root)

    for (const item of items) expect(ItemSchema.safeParse(item).success).toBe(true)
    expect(items.map(({ type, role, text }) => ({ type, role, text }))).toEqual([
      { type: 'message', role: 'user', text: task },
      {
        type: 'command',
        role: undefined,
        text: 'Tiny scratch project for a subagent capture.\r\n',
      },
      {
        type: 'message',
        role: 'assistant',
        text: 'Tiny scratch project for a subagent capture.',
      },
    ])
    expect(items[0]).toMatchObject({ id: 'amsg_task', turnId: 'child-turn' })
    expect(items[1]).toMatchObject({ exitCode: 0, durationMs: 806 })
    expect(items[2]).toMatchObject({ id: 'msg_answer', phase: 'final_answer' })
    // Reading never changes Codex's own file.
    expect(await readFile(file, 'utf8')).toBe(
      records.map((record) => JSON.stringify(record)).join('\n') + '\n',
    )
  })

  it('keeps the plain notice of a task Codex stored encrypted', async () => {
    const { root } = await home(
      rollout({ type: 'encrypted_content', encrypted_content: 'gAAAAABopaque' }),
    )
    const items = await transcript(root)
    expect(items.filter((item) => item.role === 'user')).toEqual([])
    expect(items[0]).toMatchObject({
      type: 'tool_call',
      text: expect.stringContaining('Message Type: NEW_TASK'),
    })
    expect(items.at(-1)?.text).toBe('Tiny scratch project for a subagent capture.')
  })

  it('reads a rollout without a start mark whole', async () => {
    const records = rollout().filter((record) => record.ordinal === 0 || record.ordinal >= 6)
    const meta = records[0]!.payload as Record<string, unknown>
    delete meta['subagent_history_start_ordinal']
    const { root } = await home(records)
    const items = await transcript(root)
    expect(items.map((item) => item.text)).toEqual([
      task,
      'Tiny scratch project for a subagent capture.\r\n',
      'Tiny scratch project for a subagent capture.',
    ])
  })

  it('finds the rollout through Codex’s state index', async () => {
    // A name without the thread id proves the index, not the search, found it.
    const { root } = await home(rollout(), { indexed: true, name: 'rollout-indexed.jsonl' })
    const items = await transcript(root)
    expect(items.at(-1)?.text).toBe('Tiny scratch project for a subagent capture.')
  })

  it('opens nothing outside Codex’s session folders', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'codex-outside-'))
    roots.push(outside)
    const stray = path.join(outside, `rollout-${child}.jsonl`)
    await writeFile(
      stray,
      rollout()
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    )
    const root = await mkdtemp(path.join(os.tmpdir(), 'codex-subagent-'))
    roots.push(root)
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT)')
    db.prepare('INSERT INTO threads VALUES (?, ?)').run(child, stray)
    db.close()

    expect(await transcript(root)).toEqual([])
    expect(await transcript(root, spawnRow({ id: '../../etc/passwd' }))).toEqual([])
    expect(
      await transcript(root, spawnRow({ id: '01a14938-0000-7000-8000-000000000000' })),
    ).toEqual([])
  })

  it('answers an unchanged rollout from memory and re-reads it once it grows', async () => {
    const records = rollout()
    const { root, file } = await home(records)
    const first = await transcript(root)
    expect(await transcript(root)).toEqual(first)

    const more = [
      line(16, 'event_msg', { type: 'task_started', turn_id: 'child-turn-2' }),
      line(17, 'response_item', {
        type: 'agent_message',
        id: 'amsg_more',
        author: '/root',
        recipient: '/root/read_first_line',
        content: taskContent({ type: 'input_text', text: 'Now the second line.' }),
      }),
      line(18, 'event_msg', { type: 'task_complete', turn_id: 'child-turn-2' }),
    ]
    await writeFile(file, [...records, ...more].map((record) => JSON.stringify(record)).join('\n'))
    const second = await transcript(root)
    expect(second.slice(0, first.length)).toEqual(first)
    expect(second.at(-1)).toMatchObject({ role: 'user', text: 'Now the second line.' })
  })

  it('reuses child parser state only after verifying the complete previous prefix', async () => {
    const inherited = Array.from({ length: 256 }, () =>
      line(1, 'event_msg', {
        type: 'agent_message',
        message: 'discard-parent-marker' + 'p'.repeat(256),
      }),
    )
    const seed = [rollout()[0], ...inherited, ...rollout().slice(6)]
    const { root, file } = await home(seed)
    const source = () => transcript(root)
    const original = await source()
    const reads = vi.mocked(createReadStream).mockClear()
    const parse = vi.spyOn(JSON, 'parse')
    let fileBytes = 0
    let repeats = 0
    try {
      for (let i = 0; i < 4; i++) {
        await appendFile(
          file,
          JSON.stringify({
            type: 'event_msg',
            payload: { type: 'agent_message', message: 'child-' + i },
          }) + '\r\n',
        )
        fileBytes += (await stat(file)).size
        expect((await source()).at(-1)?.text).toBe('child-' + i)
      }
      repeats = parse.mock.calls.filter(([text]) => text.includes('discard-parent-marker')).length
    } finally {
      parse.mockRestore()
    }
    const readBytes = reads.mock.results.reduce(
      (sum, result) => sum + (result.type === 'return' ? result.value.bytesRead : 0),
      0,
    )
    expect(
      repeats,
      `four polls delivered ${readBytes} bytes for ${fileBytes} total snapshot bytes`,
    ).toBe(0)
    expect(readBytes).toBe(fileBytes)

    const last = JSON.stringify(
      line(400, 'event_msg', { type: 'agent_message', message: 'torn €' }),
    )
    const bytes = Buffer.from(last)
    const split = bytes.indexOf(Buffer.from('€')) + 1
    await appendFile(file, bytes.subarray(0, split))
    expect((await source()).at(-1)?.text).toBe('child-3')
    await appendFile(file, bytes.subarray(split))
    expect((await source()).at(-1)?.text).toBe('torn €')
    await appendFile(file, '\r\n')
    const compareCold = async () => {
      const cold = await home([])
      await writeFile(cold.file, await readFile(file))
      expect(await source()).toEqual(await transcript(cold.root))
    }
    await compareCold()
    // Both the head and the old seam can survive a rewrite from zero. Make an inherited
    // item eligible by changing its explicit ordinal deep inside those matching bytes.
    const all = await readFile(file, 'utf8')
    const target = all.indexOf('"ordinal":1', 8192)
    const changed = all.slice(0, target) + all.slice(target).replace('"ordinal":1', '"ordinal":9')
    await writeFile(file, changed + last + '\n')
    await compareCold()
    expect((await source()).some((item) => item.text?.includes('discard-parent-marker'))).toBe(true)
    const replacement = await home(rollout({ type: 'input_text', text: 'replacement prompt' }))
    await rename(replacement.file, file)
    await compareCold()
    expect((await source())[0]?.text).not.toBe(original[0]?.text)
    await writeFile(file, '{}\n')
    expect(await source()).toEqual([])
  })

  it('keeps the ranged snapshot when a child appends during the suffix read', async () => {
    const inherited = line(1, 'event_msg', { type: 'agent_message', message: 'parent-marker' })
    const { root, file } = await home([
      line(0, 'session_meta', { id: child, subagent_history_start_ordinal: 300 }),
      ...Array.from({ length: 256 }, () => inherited),
    ])
    const message = (ordinal: number) =>
      JSON.stringify(
        line(ordinal, 'event_msg', { type: 'agent_message', message: String(ordinal) }),
      ) + '\n'
    await transcript(root)
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    const decoded: number[] = []
    const parse = vi.spyOn(JSON, 'parse')
    try {
      for (let poll = 0; poll < 4; poll++) {
        const ordinal = 300 + 2 * poll
        await appendFile(file, message(ordinal))
        parse.mockClear()
        let raced = false
        await vi.mocked(createReadStream).withImplementation(
          (name, options) => {
            if (poll === 1 && !raced && typeof options === 'object' && options.start) {
              fs.appendFileSync(file, message(ordinal + 1))
              raced = true
            }
            return fs.createReadStream(name, options)
          },
          async () => {
            expect((await transcript(root)).at(-1)?.text).toBe(String(ordinal))
          },
        )
        expect(raced).toBe(poll === 1)
        decoded.push(parse.mock.calls.filter(([text]) => text.includes('parent-marker')).length)
      }
    } finally {
      parse.mockRestore()
    }
    const cold = await home([])
    await writeFile(cold.file, await readFile(file))
    expect(await transcript(root)).toEqual(await transcript(cold.root))
    expect(decoded).toEqual([0, 0, 0, 0])
  })

  it('caches the fresh snapshot when the rollout is replaced during a suffix read', async () => {
    const { root, file } = await home(rollout())
    const replacement = await home(rollout({ type: 'input_text', text: 'new task' }))
    const expected = await transcript(replacement.root)
    await transcript(root)
    await appendFile(file, '{}\n')
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    const streams = vi.mocked(createReadStream)
    let replaced = false
    await streams.withImplementation(
      (name, options) => {
        if (!replaced && typeof options === 'object' && options.start) {
          fs.renameSync(replacement.file, file)
          replaced = true
        }
        return fs.createReadStream(name, options)
      },
      async () => {
        expect(await transcript(root)).toEqual(expected)
      },
    )
    expect(replaced).toBe(true)
    streams.mockClear()
    expect(await transcript(root)).toEqual(expected)
    expect(streams).not.toHaveBeenCalled()
  })

  it('skips hashing on changed polls after the child graph exceeds the checkpoint cap', async () => {
    const { root, file } = await home([
      ...rollout(),
      line(16, 'event_msg', {
        type: 'task_started',
        turn_id: 'large-turn',
        padding: 'x'.repeat(8 * 1024 * 1024),
      }),
    ])
    await transcript(root)
    const update = vi.spyOn(Hash.prototype, 'update')
    try {
      for (const ordinal of [17, 18]) {
        const message = 'after cap ' + ordinal
        await appendFile(
          file,
          JSON.stringify(line(ordinal, 'event_msg', { type: 'agent_message', message })) + '\n',
        )
        expect((await transcript(root)).at(-1)?.text).toBe(message)
      }
      expect(update.mock.calls.length).toBe(0)
    } finally {
      update.mockRestore()
    }
  })

  it('holds only the newest work of a very long one, and tells how much is older', async () => {
    const steps = Array.from({ length: 200 }, (_, at) => at)
    const step = (at: number, output = `${at} ${'x'.repeat(2_000)}`) => [
      // One turn, and the next, and a word in between that is saved in two ways.
      ...(at === 90 ? [line(0, 'event_msg', { type: 'task_started', turn_id: 'next' })] : []),
      line(0, 'response_item', {
        type: 'function_call',
        call_id: `c${at}`,
        name: 'exec_command',
        arguments: '{"cmd":"x"}',
      }),
      line(0, 'response_item', { type: 'function_call_output', call_id: `c${at}`, output }),
      ...(at % 10 === 0
        ? [
            line(0, 'event_msg', { type: 'agent_message', message: `Step ${at}` }),
            line(0, 'response_item', {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: `Step ${at}` }],
            }),
          ]
        : []),
    ]
    const records = [...rollout(), ...steps.flatMap((at) => step(at))].map((record, ordinal) => ({
      ...(record as object),
      ordinal,
    }))
    const { root, file } = await home(records)
    const source = createCodexHistorySource({ codexHome: root, heldCharacters: 60_000 })
    const read = async () => {
      let older = 0
      const items = await source.readSubagentTranscript!(parentSession, spawnRow(), (count) => {
        older = count
      })
      return { items, older }
    }
    const all = await transcript((await home(records)).root)
    expect(all.length).toBeGreaterThan(200)

    const first = await read()
    expect(JSON.stringify(first.items).length).toBeLessThan(120_000)
    expect(first.items.length + first.older).toBe(all.length)
    const newest = first.items.filter(({ role }) => role !== 'user')
    expect(newest.length).toBeGreaterThan(10)
    expect(newest).toEqual(all.slice(-newest.length))
    // An unchanged file is answered from memory, and one that grew is read anew.
    expect(await read()).toEqual(first)
    const more = step(200).map((record, at) => ({ ...(record as object), ordinal: 9_000 + at }))
    await appendFile(file, more.map((record) => `${JSON.stringify(record)}\n`).join(''))
    const next = await read()
    expect(next.items.at(-1)?.text).toBe('Step 200')
    expect(next.items.length + next.older).toBe(all.length + 2)
  })

  it('skips hashing a snapshot with an unterminated final row', async () => {
    const { root, file } = await home(rollout())
    await transcript(root)
    await appendFile(
      file,
      JSON.stringify(line(16, 'event_msg', { type: 'agent_message', message: 'tail' })),
    )
    const update = vi.spyOn(Hash.prototype, 'update')
    try {
      expect((await transcript(root)).at(-1)?.text).toBe('tail')
      expect(update.mock.calls.length).toBe(0)
    } finally {
      update.mockRestore()
    }
  })

  it('skips hashing on polls dominated by prefix-rejected compaction bytes', async () => {
    const { root, file } = await home([
      ...rollout(),
      line(16, 'compacted', { message: 'x'.repeat(2 * 1024 * 1024) }),
    ])
    await transcript(root)
    await appendFile(
      file,
      JSON.stringify(
        line(17, 'event_msg', { type: 'agent_message', message: 'after compaction' }),
      ) + '\n',
    )
    const update = vi.spyOn(Hash.prototype, 'update')
    try {
      expect((await transcript(root)).at(-1)?.text).toBe('after compaction')
      expect(update.mock.calls.length).toBe(0)
    } finally {
      update.mockRestore()
    }
  })

  it('rechecks the header if it changes between a cold header read and the hashed scan', async () => {
    const meta = (start: number) =>
      line(0, 'session_meta', { id: child, subagent_history_start_ordinal: start })
    const message = (ordinal: number) =>
      line(ordinal, 'event_msg', { type: 'agent_message', message: String(ordinal) })
    const { root, file } = await home([meta(9), message(5), message(10)])
    const replacement = [meta(3), message(5), message(10), message(11)]
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    let changed = false
    await vi.mocked(createReadStream).withImplementation(
      (name, options) => {
        if (!changed && typeof options === 'object' && options.end !== undefined) {
          fs.writeFileSync(
            file,
            replacement.map((record) => JSON.stringify(record)).join('\n') + '\n',
          )
          changed = true
        }
        return fs.createReadStream(name, options)
      },
      async () => {
        await transcript(root)
      },
    )
    expect(changed).toBe(true)
    const cold = await home(replacement)
    expect(await transcript(root)).toEqual(await transcript(cold.root))
  })

  it('detects a same-size replacement with the same modification time', async () => {
    const first = await home(rollout({ type: 'input_text', text: 'first!' }))
    const second = await home(rollout({ type: 'input_text', text: 'second' }))
    const fixed = new Date(at)
    await utimes(first.file, fixed, fixed)
    await utimes(second.file, fixed, fixed)
    expect((await stat(first.file)).size).toBe((await stat(second.file)).size)
    expect((await transcript(first.root))[0]?.text).toBe('first!')
    await rename(second.file, first.file)
    expect((await transcript(first.root))[0]?.text).toBe('second')
  })

  it('replaces a screenshot’s inline data with a short note', async () => {
    const image =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='
    const records = [
      ...rollout(),
      line(16, 'event_msg', { type: 'task_started', turn_id: 'child-turn-2' }),
      line(17, 'response_item', {
        type: 'message',
        id: 'msg_shot',
        role: 'user',
        content: [
          { type: 'input_text', text: 'The page now:' },
          { type: 'input_image', image_url: image },
          { type: 'input_image', image_url: 'C:\\project\\shot.png' },
        ],
        internal_chat_message_metadata_passthrough: provenance('user'),
      }),
      line(18, 'event_msg', { type: 'task_complete', turn_id: 'child-turn-2' }),
    ]
    const { root } = await home(records)
    const items = await transcript(root)
    const shot = items.find((item) => item.id === 'msg_shot')
    expect(shot).toMatchObject({
      text: 'The page now:\n[Screenshot]',
      attachments: ['C:\\project\\shot.png'],
    })
    expect(JSON.stringify(items)).not.toContain('base64')
  })

  it('reads by the provider reference when the row carries one', async () => {
    const { root } = await home(rollout())
    const other = '01a14938-0000-7000-8000-000000000000'
    const items = await transcript(root, spawnRow({ id: other, transcriptId: child }))
    expect(items.at(-1)?.text).toBe('Tiny scratch project for a subagent capture.')
    const { subagent: _none, ...plainRow } = spawnRow()
    expect(await transcript(root, plainRow)).toEqual([])
  })
})
