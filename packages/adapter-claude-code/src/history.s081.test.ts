import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { createClaudeHistorySource } from './history.js'

const dirs: string[] = []
const SESSION_ID = '11223344-5566-4777-8888-99aabbccddee'

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function readTranscript(rows: unknown[]): Promise<{
  revision: string
  events: DomainEvent[]
  items: Item[]
}> {
  const configDir = mkdtempSync(path.join(tmpdir(), 'harness-claude-s081-'))
  dirs.push(configDir)
  const project = path.join(configDir, 'projects', '-repo')
  mkdirSync(project, { recursive: true })
  const file = path.join(project, `${SESSION_ID}.jsonl`)
  writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
  const source = createClaudeHistorySource({ configDir })
  const [session] = await source.list()
  expect(session).toBeDefined()
  const events = await source.read(session!)
  const items = events.flatMap((event) =>
    event.type === 'item.completed' || event.type === 'item.started' ? [event.item] : [],
  )
  return { revision: session!.revision, events, items }
}

describe('S081: mid-turn queued_command messages in Claude history', () => {
  it('includes a delivered queued_command with source_uuid inside the running turn with its timestamp', async () => {
    const steerAt = '2026-11-01T10:00:05.000Z'
    const { revision, events, items } = await readTranscript([
      {
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:00.000Z',
        message: { role: 'user', content: 'Fix the parser.' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:02.000Z',
        message: {
          id: 'm1',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo ok' } }],
        },
      },
      {
        type: 'user',
        uuid: 'u2',
        parentUuid: 'a1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:03.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }],
        },
      },
      {
        type: 'attachment',
        uuid: 'att1',
        parentUuid: 'u2',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: steerAt,
        attachment: {
          type: 'queued_command',
          prompt: 'Also update the README please',
          source_uuid: 'src-steer-1',
        },
      },
      {
        type: 'assistant',
        uuid: 'a2',
        parentUuid: 'att1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:08.000Z',
        message: {
          id: 'm2',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Updated both the parser and README.' }],
        },
      },
    ])

    expect(revision.startsWith('8:')).toBe(true)

    // Still one single completed turn (steer stayed inside the running turn).
    const started = events.filter((event) => event.type === 'turn.started')
    const completed = events.filter((event) => event.type === 'turn.completed')
    expect(started).toHaveLength(1)
    expect(completed).toHaveLength(1)
    expect(completed[0]?.type === 'turn.completed' && completed[0].status).toBe('completed')

    const userMessages = items.filter((item) => item.type === 'message' && item.role === 'user')
    expect(
      userMessages.map((item) => ({
        id: item.id,
        text: item.text,
        turnId: item.turnId,
        createdAt: item.createdAt,
      })),
    ).toEqual([
      {
        id: 'u1',
        text: 'Fix the parser.',
        turnId: `${SESSION_ID}:u1`,
        createdAt: Date.parse('2026-11-01T10:00:00.000Z'),
      },
      {
        id: 'src-steer-1',
        text: 'Also update the README please',
        turnId: `${SESSION_ID}:u1`,
        createdAt: Date.parse(steerAt),
      },
    ])
  })

  it('includes a delivered queued_command without source_uuid (using attachment uuid) and starts a new turn for a later normal prompt', async () => {
    const steerAt = '2026-11-01T10:00:04.000Z'
    const { events, items } = await readTranscript([
      {
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:00.000Z',
        message: { role: 'user', content: 'First task' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:01.000Z',
        message: {
          id: 'm1',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }],
        },
      },
      {
        type: 'user',
        uuid: 'u2',
        parentUuid: 'a1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:02.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: 'README.md' }],
        },
      },
      {
        type: 'attachment',
        uuid: 'att-no-src',
        parentUuid: 'u2',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: steerAt,
        attachment: {
          type: 'queued_command',
          prompt: [{ type: 'text', text: 'Make it blue instead' }],
        },
      },
      {
        type: 'assistant',
        uuid: 'a2',
        parentUuid: 'att-no-src',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:06.000Z',
        message: {
          id: 'm2',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Made it blue.' }],
        },
      },
      {
        type: 'user',
        uuid: 'u3',
        parentUuid: 'a2',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:01:00.000Z',
        message: { role: 'user', content: 'Second turn' },
      },
      {
        type: 'assistant',
        uuid: 'a3',
        parentUuid: 'u3',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:01:02.000Z',
        message: {
          id: 'm3',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Second answer.' }],
        },
      },
    ])

    const started = events.filter((event) => event.type === 'turn.started')
    expect(started).toHaveLength(2)

    const userMessages = items.filter((item) => item.type === 'message' && item.role === 'user')
    expect(userMessages.map((item) => [item.id, item.turnId, item.text, item.createdAt])).toEqual([
      ['u1', `${SESSION_ID}:u1`, 'First task', Date.parse('2026-11-01T10:00:00.000Z')],
      ['att-no-src', `${SESSION_ID}:u1`, 'Make it blue instead', Date.parse(steerAt)],
      ['u3', `${SESSION_ID}:u3`, 'Second turn', Date.parse('2026-11-01T10:01:00.000Z')],
    ])
  })

  it('keeps filters for duplicate deliveries, internal meta rows, and task notifications', async () => {
    const { items } = await readTranscript([
      {
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:00.000Z',
        message: { role: 'user', content: 'Start work' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:01.000Z',
        message: {
          id: 'm1',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'true' } }],
        },
      },
      {
        type: 'user',
        uuid: 'u2',
        parentUuid: 'a1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:02.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: '' }],
        },
      },
      // Duplicate of already-present user row u1: must not appear twice.
      {
        type: 'attachment',
        uuid: 'att-dup',
        parentUuid: 'u2',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:03.000Z',
        attachment: {
          type: 'queued_command',
          prompt: 'Start work',
          source_uuid: 'u1',
        },
      },
      // Meta attachment: must stay hidden.
      {
        type: 'attachment',
        uuid: 'att-meta',
        parentUuid: 'att-dup',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:04.000Z',
        attachment: {
          type: 'queued_command',
          prompt: 'Internal meta steer',
          isMeta: true,
        },
      },
      // Task notification via commandMode: must stay hidden.
      {
        type: 'attachment',
        uuid: 'att-task',
        parentUuid: 'att-meta',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:05.000Z',
        attachment: {
          type: 'queued_command',
          prompt: '<task-notification>done</task-notification>',
          commandMode: 'task-notification',
        },
      },
      // Genuine user steer: must be shown.
      {
        type: 'attachment',
        uuid: 'att-real',
        parentUuid: 'att-task',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:06.000Z',
        attachment: {
          type: 'queued_command',
          prompt: 'Keep this real steer',
          source_uuid: 'real-steer',
        },
      },
      {
        type: 'assistant',
        uuid: 'a2',
        parentUuid: 'att-real',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:07.000Z',
        message: {
          id: 'm2',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Done.' }],
        },
      },
    ])

    const userTexts = items
      .filter((item) => item.type === 'message' && item.role === 'user')
      .map((item) => item.text)
    expect(userTexts).toEqual(['Start work', 'Keep this real steer'])
  })

  it('preserves queued_command steers both before and after a compact_boundary', async () => {
    const { items } = await readTranscript([
      {
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:00.000Z',
        message: { role: 'user', content: 'Turn before compact' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:01.000Z',
        message: {
          id: 'm1',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo 1' } }],
        },
      },
      {
        type: 'user',
        uuid: 'u1-r',
        parentUuid: 'a1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:02.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: '1' }],
        },
      },
      {
        type: 'attachment',
        uuid: 'att-before',
        parentUuid: 'u1-r',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:03.000Z',
        attachment: {
          type: 'queued_command',
          prompt: 'Steer before compact',
          source_uuid: 'src-before',
        },
      },
      {
        type: 'assistant',
        uuid: 'a1-done',
        parentUuid: 'att-before',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:00:04.000Z',
        message: {
          id: 'm1-done',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Finished before compact.' }],
        },
      },
      {
        type: 'system',
        subtype: 'compact_boundary',
        uuid: 'cb1',
        parentUuid: null,
        logicalParentUuid: 'a1-done',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:01:00.000Z',
      },
      {
        type: 'user',
        uuid: 'u2',
        parentUuid: 'cb1',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:02:00.000Z',
        message: { role: 'user', content: 'Turn after compact' },
      },
      {
        type: 'assistant',
        uuid: 'a2',
        parentUuid: 'u2',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:02:01.000Z',
        message: {
          id: 'm2',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'echo 2' } }],
        },
      },
      {
        type: 'user',
        uuid: 'u2-r',
        parentUuid: 'a2',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:02:02.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't2', content: '2' }],
        },
      },
      {
        type: 'attachment',
        uuid: 'att-after',
        parentUuid: 'u2-r',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:02:03.000Z',
        attachment: {
          type: 'queued_command',
          prompt: 'Steer after compact',
          source_uuid: 'src-after',
        },
      },
      {
        type: 'assistant',
        uuid: 'a2-done',
        parentUuid: 'att-after',
        cwd: '/repo',
        sessionId: SESSION_ID,
        timestamp: '2026-11-01T10:02:04.000Z',
        message: {
          id: 'm2-done',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Finished after compact.' }],
        },
      },
    ])

    const userTexts = items
      .filter((item) => item.type === 'message' && item.role === 'user')
      .map((item) => item.text)
    expect(userTexts).toEqual([
      'Turn before compact',
      'Steer before compact',
      'Turn after compact',
      'Steer after compact',
    ])
  })
})
