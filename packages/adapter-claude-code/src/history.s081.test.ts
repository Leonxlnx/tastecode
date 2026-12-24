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

const ts = (time: string) => `2026-11-01T${time}.000Z`

const rowBase = (uuid: string, parentUuid: string | null, time: string) => ({
  uuid,
  parentUuid,
  cwd: '/repo',
  sessionId: SESSION_ID,
  timestamp: ts(time),
})

const userRow = (uuid: string, parentUuid: string | null, time: string, content: unknown) => ({
  ...rowBase(uuid, parentUuid, time),
  type: 'user',
  message: { role: 'user', content },
})

const assistantRow = (
  uuid: string,
  parentUuid: string,
  time: string,
  id: string,
  text: string,
) => ({
  ...rowBase(uuid, parentUuid, time),
  type: 'assistant',
  message: { id, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] },
})

const toolStep = (
  aUuid: string,
  parentUuid: string,
  aTime: string,
  msgId: string,
  toolId: string,
  command: string,
  rUuid: string,
  rTime: string,
  output: string,
) => [
  {
    ...rowBase(aUuid, parentUuid, aTime),
    type: 'assistant',
    message: {
      id: msgId,
      role: 'assistant',
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command } }],
    },
  },
  userRow(rUuid, aUuid, rTime, [{ type: 'tool_result', tool_use_id: toolId, content: output }]),
]

const queuedRow = (
  uuid: string,
  parentUuid: string,
  time: string,
  attachment: Record<string, unknown>,
) => ({
  ...rowBase(uuid, parentUuid, time),
  type: 'attachment',
  attachment: { type: 'queued_command', ...attachment },
})

async function readTranscript(rows: unknown[]): Promise<{
  revision: string
  events: DomainEvent[]
  userMessages: Array<Extract<Item, { type: 'message' }>>
}> {
  const configDir = mkdtempSync(path.join(tmpdir(), 'harness-claude-s081-'))
  dirs.push(configDir)
  const project = path.join(configDir, 'projects', '-repo')
  mkdirSync(project, { recursive: true })
  writeFileSync(
    path.join(project, `${SESSION_ID}.jsonl`),
    `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`,
  )
  const source = createClaudeHistorySource({ configDir })
  const [session] = await source.list()
  expect(session).toBeDefined()
  const events = await source.read(session!)
  const userMessages = events.flatMap((event) =>
    (event.type === 'item.completed' || event.type === 'item.started') &&
    event.item.type === 'message' &&
    event.item.role === 'user'
      ? [event.item]
      : [],
  )
  return { revision: session!.revision, events, userMessages }
}

describe('S081: mid-turn queued_command messages in Claude history', () => {
  it('includes a delivered queued_command with source_uuid inside the running turn with its timestamp', async () => {
    const steerAt = ts('10:00:05')
    const { revision, events, userMessages } = await readTranscript([
      userRow('u1', null, '10:00:00', 'Fix the parser.'),
      ...toolStep('a1', 'u1', '10:00:02', 'm1', 't1', 'echo ok', 'u2', '10:00:03', 'ok'),
      queuedRow('att1', 'u2', '10:00:05', {
        prompt: 'Also update the README please',
        source_uuid: 'src-steer-1',
      }),
      assistantRow('a2', 'att1', '10:00:08', 'm2', 'Updated both the parser and README.'),
    ])

    expect(revision.startsWith('8:')).toBe(true)

    // Still one single completed turn (steer stayed inside the running turn).
    const started = events.filter((event) => event.type === 'turn.started')
    const completed = events.filter((event) => event.type === 'turn.completed')
    expect(started).toHaveLength(1)
    expect(completed).toHaveLength(1)
    expect(completed[0]?.type === 'turn.completed' && completed[0].status).toBe('completed')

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
        createdAt: Date.parse(ts('10:00:00')),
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
    const steerAt = ts('10:00:04')
    const { events, userMessages } = await readTranscript([
      userRow('u1', null, '10:00:00', 'First task'),
      ...toolStep('a1', 'u1', '10:00:01', 'm1', 't1', 'ls', 'u2', '10:00:02', 'README.md'),
      queuedRow('att-no-src', 'u2', '10:00:04', {
        prompt: [{ type: 'text', text: 'Make it blue instead' }],
      }),
      assistantRow('a2', 'att-no-src', '10:00:06', 'm2', 'Made it blue.'),
      userRow('u3', 'a2', '10:01:00', 'Second turn'),
      assistantRow('a3', 'u3', '10:01:02', 'm3', 'Second answer.'),
    ])

    expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(2)
    expect(userMessages.map((item) => [item.id, item.turnId, item.text, item.createdAt])).toEqual([
      ['u1', `${SESSION_ID}:u1`, 'First task', Date.parse(ts('10:00:00'))],
      ['att-no-src', `${SESSION_ID}:u1`, 'Make it blue instead', Date.parse(steerAt)],
      ['u3', `${SESSION_ID}:u3`, 'Second turn', Date.parse(ts('10:01:00'))],
    ])
  })

  it('keeps filters for duplicate deliveries, internal meta rows, and task notifications', async () => {
    const { userMessages } = await readTranscript([
      userRow('u1', null, '10:00:00', 'Start work'),
      ...toolStep('a1', 'u1', '10:00:01', 'm1', 't1', 'true', 'u2', '10:00:02', ''),
      // Duplicate of already-present user row u1: must not appear twice.
      queuedRow('att-dup', 'u2', '10:00:03', { prompt: 'Start work', source_uuid: 'u1' }),
      // Meta attachment: must stay hidden.
      queuedRow('att-meta', 'att-dup', '10:00:04', { prompt: 'Internal meta steer', isMeta: true }),
      // Task notification via commandMode: must stay hidden.
      queuedRow('att-task', 'att-meta', '10:00:05', {
        prompt: '<task-notification>done</task-notification>',
        commandMode: 'task-notification',
      }),
      // Genuine user steer: must be shown.
      queuedRow('att-real', 'att-task', '10:00:06', {
        prompt: 'Keep this real steer',
        source_uuid: 'real-steer',
      }),
      assistantRow('a2', 'att-real', '10:00:07', 'm2', 'Done.'),
    ])

    expect(userMessages.map((item) => item.text)).toEqual(['Start work', 'Keep this real steer'])
  })

  it('preserves queued_command steers both before and after a compact_boundary', async () => {
    const { userMessages } = await readTranscript([
      userRow('u1', null, '10:00:00', 'Turn before compact'),
      ...toolStep('a1', 'u1', '10:00:01', 'm1', 't1', 'echo 1', 'u1-r', '10:00:02', '1'),
      queuedRow('att-before', 'u1-r', '10:00:03', {
        prompt: 'Steer before compact',
        source_uuid: 'src-before',
      }),
      assistantRow('a1-done', 'att-before', '10:00:04', 'm1-done', 'Finished before compact.'),
      {
        ...rowBase('cb1', null, '10:01:00'),
        type: 'system',
        subtype: 'compact_boundary',
        logicalParentUuid: 'a1-done',
      },
      userRow('u2', 'cb1', '10:02:00', 'Turn after compact'),
      ...toolStep('a2', 'u2', '10:02:01', 'm2', 't2', 'echo 2', 'u2-r', '10:02:02', '2'),
      queuedRow('att-after', 'u2-r', '10:02:03', {
        prompt: 'Steer after compact',
        source_uuid: 'src-after',
      }),
      assistantRow('a2-done', 'att-after', '10:02:04', 'm2-done', 'Finished after compact.'),
    ])

    expect(userMessages.map((item) => item.text)).toEqual([
      'Turn before compact',
      'Steer before compact',
      'Turn after compact',
      'Steer after compact',
    ])
  })
})
