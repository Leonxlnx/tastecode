import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DomainEventSchema, type DomainEvent } from '@harness/contracts'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { createGrokHistorySource } from './history.js'
import { withInstructions } from './prompt-instructions.js'

const canSymlink = canCreateSymlinks()

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
const start = 1_787_396_400_000

async function fixture(id = 'saved-session') {
  const root = await mkdtemp(path.join(tmpdir(), 'grok-history-'))
  roots.push(root)
  const workspace = path.join(root, 'project with spaces')
  const directory = path.join(root, 'sessions', encodeURIComponent(workspace), id)
  await mkdir(directory, { recursive: true })
  await writeFile(
    path.join(directory, 'summary.json'),
    JSON.stringify({
      info: { id, cwd: workspace },
      generated_title: 'Native Grok chat',
      created_at: new Date(start).toISOString(),
      updated_at: new Date(start + 10_000).toISOString(),
    }),
  )
  const source = createGrokHistorySource({ root })
  return { root, directory, source, workspace }
}

function update(sessionUpdate: string, values = {}, tick = 0, promptId?: string) {
  return {
    timestamp: start / 1000 + tick,
    method: 'session/update',
    params: {
      sessionId: 'saved-session',
      update: { sessionUpdate, ...values },
      _meta: {
        eventId: `event-${tick}-${sessionUpdate}`,
        agentTimestampMs: start + tick * 1000,
        ...(promptId ? { promptId } : {}),
      },
    },
  }
}

async function save(directory: string, filename: string, rows: unknown[]) {
  await writeFile(
    path.join(directory, filename),
    rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
  )
}

function items(events: DomainEvent[]) {
  return events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))
}

describe('Grok native history', () => {
  it('rejects an unreadable primary transcript rather than replacing it with fallback history', async () => {
    const { source, directory } = await fixture()
    await save(directory, 'updates.jsonl', [
      update('user_message_chunk', { content: { type: 'text', text: 'Original' } }),
    ])
    await save(directory, 'chat_history.jsonl', [{ type: 'user', content: 'Incomplete fallback' }])
    const [session] = await source.list()
    await rm(path.join(directory, 'updates.jsonl'))
    await mkdir(path.join(directory, 'updates.jsonl'))
    await expect(source.read(session!)).rejects.toThrow('not a file')
  })

  it.each([false, true])(
    'returns no replacement when a listed transcript disappears (fallback: %s)',
    async (fallback) => {
      const { source, directory } = await fixture()
      await save(directory, 'updates.jsonl', [
        update('user_message_chunk', { content: { type: 'text', text: 'Original' } }),
      ])
      if (fallback)
        await save(directory, 'chat_history.jsonl', [{ type: 'user', content: 'Fallback' }])
      const [session] = await source.list()
      await rm(path.join(directory, 'updates.jsonl'))
      expect(await source.read(session!)).toEqual([])
    },
  )

  it('replays the first prompt as the user sent it, without TasteCode instructions', async () => {
    const { source, directory } = await fixture()
    const block = withInstructions('Read the README', 'Use TasteCode conventions.')
    await save(directory, 'updates.jsonl', [
      // The CLI may split the prompt anywhere, the block included.
      update('user_message_chunk', { content: { type: 'text', text: block.slice(0, 30) } }, 1),
      update('user_message_chunk', { content: { type: 'text', text: block.slice(30) } }, 2),
      update('agent_message_chunk', { content: { type: 'text', text: 'Done.' } }, 3),
      update('turn_completed', { stop_reason: 'end_turn' }, 4),
    ])
    await save(directory, 'chat_history.jsonl', [{ type: 'user', content: block }])
    const [session] = await source.list()
    const user = items(await source.read(session!)).filter((item) => item.role === 'user')
    expect(user.map((item) => item.text)).toEqual(['Read the README'])
  })

  it('replays chat-history prompts without TasteCode instructions too', async () => {
    const { source, directory } = await fixture()
    await save(directory, 'chat_history.jsonl', [
      { type: 'user', content: withInstructions('hello', 'Be brief.'), prompt_index: 0 },
      { type: 'assistant', content: 'Hi.' },
    ])
    const [session] = await source.list()
    const user = items(await source.read(session!)).filter((item) => item.role === 'user')
    expect(user.map((item) => item.text)).toEqual(['hello'])
  })

  it('keeps reused native tool ids and late background results distinct', async () => {
    const { source, directory } = await fixture()
    await save(directory, 'updates.jsonl', [
      update('tool_call', { toolCallId: 'reused', rawInput: { command: 'first' } }, 1, 'turn'),
      update('task_backgrounded', { tool_call_id: 'reused', task_id: 'task' }, 2),
      update('tool_call_update', { toolCallId: 'reused', status: 'completed' }, 3, 'turn'),
      update('tool_call', { toolCallId: 'reused', rawInput: { command: 'second' } }, 4, 'turn'),
      update(
        'tool_call_update',
        { toolCallId: 'reused', status: 'completed', rawOutput: 'second output' },
        5,
        'turn',
      ),
      update(
        'task_completed',
        { task_snapshot: { task_id: 'task', output: 'first output', exit_code: 0 } },
        6,
      ),
      update('turn_completed', { stop_reason: 'end_turn' }, 7),
    ])
    const [session] = await source.list()
    const commands = items(await source.read(session!)).filter((item) => item.type === 'command')
    expect(commands).toMatchObject([
      { command: 'first', text: 'first output' },
      { command: 'second', text: 'second output' },
    ])
    expect(commands[0]!.id).not.toBe(commands[1]!.id)
  })

  it.skipIf(!canSymlink)(
    'does not read transcript files linked outside their session folder',
    async () => {
      const { source, directory, root } = await fixture()
      const outside = path.join(root, 'outside.jsonl')
      await save(root, 'outside.jsonl', [
        update('user_message_chunk', { content: { type: 'text', text: 'Outside content' } }),
      ])
      await symlink(outside, path.join(directory, 'updates.jsonl'))
      const [session] = await source.list()
      expect(session).toBeDefined()
      const events = await source.read(session!)
      expect(items(events)).toEqual([])
      expect(JSON.stringify(events)).not.toContain('Outside content')
    },
  )

  it('discovers all workspace stores, retains metadata, and isolates incomplete summaries', async () => {
    const { source, directory, root, workspace } = await fixture()
    await save(directory, 'updates.jsonl', [
      update('user_message_chunk', { content: { type: 'text', text: 'hello' } }),
    ])
    const second = path.join(
      root,
      'sessions',
      encodeURIComponent(path.join(root, 'other')),
      'other-session',
    )
    await mkdir(second, { recursive: true })
    await writeFile(path.join(second, 'summary.json'), '{partial')
    await save(second, 'chat_history.jsonl', [{ type: 'user', content: 'Saved elsewhere' }])
    const sessions = await source.list()
    expect(sessions).toHaveLength(2)
    expect(sessions.find((s) => s.id === 'saved-session')).toMatchObject({
      title: 'Native Grok chat',
      workspacePath: workspace,
      createdAt: start,
    })
    const oldRevision = sessions.find((s) => s.id === 'saved-session')!.revision
    await save(directory, 'updates.jsonl', [
      update('user_message_chunk', { content: { type: 'text', text: 'longer changed content' } }),
    ])
    expect((await source.list()).find((s) => s.id === 'saved-session')!.revision).not.toBe(
      oldRevision,
    )
  })

  it('keeps listing every session when one summary cannot be read', async () => {
    const { source, directory, root } = await fixture()
    await save(directory, 'updates.jsonl', [
      update('user_message_chunk', { content: { type: 'text', text: 'hello' } }),
    ])
    const other = path.join(root, 'other')
    const broken = path.join(root, 'sessions', encodeURIComponent(other), 'broken-session')
    await mkdir(path.join(broken, 'summary.json'), { recursive: true })
    await save(broken, 'chat_history.jsonl', [{ type: 'user', content: 'Saved elsewhere' }])

    const sessions = await source.list()
    expect(sessions.map(({ id }) => id).sort()).toEqual(['broken-session', 'saved-session'])
    expect(sessions.find(({ id }) => id === 'broken-session')).toMatchObject({
      title: 'Grok chat',
      workspacePath: other,
    })
  })

  it('leaves out a session nobody wrote in, such as a command and MCP probe', async () => {
    const { source, directory, root } = await fixture()
    await save(directory, 'updates.jsonl', [
      update('user_message_chunk', { content: { type: 'text', text: 'hello' } }),
    ])
    // grok 1.0.62 writes this for session/new without a prompt; its chat
    // history holds only the system prompt and the skills reminder.
    const probe = path.join(root, 'sessions', encodeURIComponent(root), 'probe-session')
    await mkdir(probe, { recursive: true })
    await writeFile(
      path.join(probe, 'summary.json'),
      JSON.stringify({ info: { id: 'probe-session', cwd: root }, num_messages: 0 }),
    )
    await save(probe, 'chat_history.jsonl', [{ type: 'system', content: 'You are Grok.' }])
    expect((await source.list()).map(({ id }) => id)).toEqual(['saved-session'])
    await writeFile(
      path.join(probe, 'summary.json'),
      JSON.stringify({ info: { id: 'probe-session', cwd: root }, num_messages: 12 }),
    )
    expect((await source.list()).map(({ id }) => id).sort()).toEqual([
      'probe-session',
      'saved-session',
    ])
  })

  it('reads a session summary again only after it changes', async () => {
    const { source, directory } = await fixture()
    await save(directory, 'updates.jsonl', [
      update('user_message_chunk', { content: { type: 'text', text: 'hello' } }),
    ])
    expect((await source.list())[0]).toMatchObject({ title: 'Native Grok chat', named: true })
    const summary = path.join(directory, 'summary.json')
    await writeFile(summary, JSON.stringify({ generated_title: 'Renamed Grok chat' }))
    expect((await source.list())[0]?.title).toBe('Renamed Grok chat')
    await rm(summary)
    const [unnamed] = await source.list()
    expect(unnamed?.title).toBe('Grok chat')
    expect(unnamed?.named).toBeUndefined()
  })

  it('replays exact Markdown, thought text, tools, command output, diffs, images and turns', async () => {
    const { source, directory, workspace } = await fixture()
    const markdown = '  # Heading\n\n```ts\nconst n = 1\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n'
    const attachment = path.join(workspace, 'screen.png')
    const rows = [
      update('user_message_chunk', {
        content: { type: 'text', text: 'Use this\n\n' },
        _meta: { promptIndex: 0 },
      }),
      update(
        'user_message_chunk',
        {
          content: { type: 'resource_link', uri: pathToFileURL(attachment).href },
          _meta: { promptIndex: 0 },
        },
        1,
      ),
      update(
        'agent_thought_chunk',
        { content: { type: 'text', text: '  Think\n\ncarefully.  ' } },
        2,
        'native-turn-1',
      ),
      update(
        'tool_call',
        {
          toolCallId: 'command',
          title: 'Run checks',
          rawInput: { command: 'node check.mjs' },
          _meta: { 'x.ai/tool': { name: 'run_terminal_command', kind: 'execute' } },
        },
        3,
        'native-turn-1',
      ),
      update(
        'tool_call_update',
        {
          toolCallId: 'command',
          status: 'completed',
          rawOutput: { type: 'Bash', output: [...Buffer.from('  output\n\n')], exit_code: 7 },
        },
        4,
        'native-turn-1',
      ),
      update(
        'tool_call',
        {
          toolCallId: 'edit',
          title: 'Edit file',
          rawInput: { file_path: 'app.ts' },
          _meta: { 'x.ai/tool': { name: 'search_replace', kind: 'edit' } },
        },
        5,
        'native-turn-1',
      ),
      update(
        'tool_call_update',
        {
          toolCallId: 'edit',
          kind: 'edit',
          content: [{ type: 'diff', path: 'app.ts', oldText: 'old\n', newText: 'new\nmore\n' }],
        },
        6,
        'native-turn-1',
      ),
      update('tool_call_update', { toolCallId: 'edit', status: 'completed' }, 7, 'native-turn-1'),
      update(
        'plan',
        { entries: [{ content: 'Do the work', status: 'completed' }] },
        8,
        'native-turn-1',
      ),
      update(
        'agent_message_chunk',
        { content: { type: 'text', text: markdown.slice(0, 15) } },
        9,
        'native-turn-1',
      ),
      update(
        'agent_message_chunk',
        { content: { type: 'text', text: markdown.slice(15) } },
        10,
        'native-turn-1',
      ),
      update('turn_completed', { prompt_id: 'native-turn-1', stop_reason: 'end_turn' }, 11),
      update(
        'user_message_chunk',
        { content: { type: 'text', text: 'Again' }, _meta: { promptIndex: 1 } },
        12,
      ),
      update(
        'agent_message_chunk',
        { content: { type: 'text', text: 'Done.' } },
        13,
        'native-turn-2',
      ),
      update('turn_completed', { prompt_id: 'native-turn-2', stop_reason: 'end_turn' }, 14),
    ]
    await save(directory, 'updates.jsonl', rows)
    const before = await readFile(path.join(directory, 'updates.jsonl'), 'utf8')
    const [session] = await source.list()
    const events = await source.read(session!)
    events.forEach((event) => expect(DomainEventSchema.safeParse(event).success).toBe(true))
    expect(items(events)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'user', text: 'Use this\n\n', attachments: [attachment] }),
        expect.objectContaining({ type: 'reasoning', text: '  Think\n\ncarefully.  ' }),
        expect.objectContaining({
          type: 'command',
          command: 'node check.mjs',
          text: '  output\n\n',
          exitCode: 7,
          status: 'failed',
          durationMs: 1000,
        }),
        expect.objectContaining({
          type: 'file_change',
          path: 'app.ts',
          text: '--- a/app.ts\n+++ b/app.ts\n@@ -1,1 +1,2 @@\n-old\n+new\n+more',
          linesAdded: 2,
          linesRemoved: 1,
        }),
        expect.objectContaining({
          role: 'assistant',
          text: markdown,
          phase: 'final_answer',
          turnId: 'native-turn-1',
        }),
      ]),
    )
    expect(events.filter((e) => e.type === 'turn.started')).toHaveLength(2)
    expect(events.filter((e) => e.type === 'turn.completed')).toHaveLength(2)
    expect(events).toContainEqual({
      type: 'plan.updated',
      turnId: 'native-turn-1',
      steps: [{ text: 'Do the work', status: 'done' }],
    })
    expect(await source.read(session!)).toEqual(events)
    expect(await readFile(path.join(directory, 'updates.jsonl'), 'utf8')).toBe(before)
  })

  it('lets other work run while it reads a long session', async () => {
    const { source, directory } = await fixture()
    await save(
      directory,
      'updates.jsonl',
      Array.from({ length: 100 }, (_, index) => [
        update('user_message_chunk', { content: { type: 'text', text: 'Go' } }, index, `p${index}`),
        update(
          'agent_message_chunk',
          { content: { type: 'text', text: 'Done' } },
          index,
          `p${index}`,
        ),
      ]).flat(),
    )
    const [saved] = await source.list()
    // Every look at the clock is a slice later, so each line is a slice of its own.
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1_000))
    const parse = JSON.parse
    let inOneGo = 0
    let longest = 0
    vi.spyOn(JSON, 'parse').mockImplementation((value, reviver) => {
      longest = Math.max(longest, ++inOneGo)
      return parse(value, reviver)
    })
    let reading = true
    const otherWork = () => {
      inOneGo = 0
      if (reading) setImmediate(otherWork)
    }
    setImmediate(otherWork)
    const events = await source.read(saved!).finally(() => {
      reading = false
      vi.restoreAllMocks()
    })
    expect(events.filter((event) => event.type === 'item.completed')).toHaveLength(200)
    expect(longest).toBeLessThan(10)
  })

  it('ignores corrupt lines and duplicate events and marks unfinished saved work interrupted', async () => {
    const { source, directory } = await fixture()
    const message = update(
      'agent_message_chunk',
      { content: { type: 'text', text: 'One copy' } },
      1,
      'native-partial',
    )
    await writeFile(
      path.join(directory, 'updates.jsonl'),
      [
        JSON.stringify(update('user_message_chunk', { content: { type: 'text', text: 'Hi' } })),
        '{broken}',
        JSON.stringify(message),
        JSON.stringify(message),
        '{unfinished',
      ].join('\n'),
    )
    const [session] = await source.list()
    const events = await source.read(session!)
    expect(
      items(events)
        .filter((item) => item.role === 'assistant')
        .map((item) => item.text),
    ).toEqual(['One copy'])
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'interrupted' })
  })

  it('keeps each turn although every grok process numbers its events from the start', async () => {
    const { source, directory } = await fixture()
    // Captured from grok 1.0.x print mode: each turn is a new process, whose
    // event ids start again at `<session>-2`.
    const event = (id: number, ...values: Parameters<typeof update>) => {
      const row = update(...values)
      return {
        ...row,
        params: { ...row.params, _meta: { ...row.params._meta, eventId: `saved-session-${id}` } },
      }
    }
    const turn = (tick: number, prompt: string, answer: string, promptId: string) => [
      event(2, 'background_tasks', {}, tick),
      event(4, 'user_message_chunk', { content: { type: 'text', text: prompt } }, tick + 1),
      event(
        9,
        'agent_message_chunk',
        { content: { type: 'text', text: answer } },
        tick + 2,
        promptId,
      ),
      event(10, 'turn_completed', { prompt_id: promptId, stop_reason: 'end_turn' }, tick + 3),
    ]
    await save(directory, 'updates.jsonl', [
      ...turn(1, 'Page phase', '{"version":1}', 'page'),
      ...turn(5, 'Review phase', '{"version":1,"verdict":"pass"}', 'review'),
    ])
    const [session] = await source.list()
    expect(
      items(await source.read(session!)).map(({ turnId, role, text }) => [turnId, role, text]),
    ).toEqual([
      ['page', 'user', 'Page phase'],
      ['page', 'assistant', '{"version":1}'],
      ['review', 'user', 'Review phase'],
      ['review', 'assistant', '{"version":1,"verdict":"pass"}'],
    ])
  })

  it('keeps tool input and late background output on the original tool item', async () => {
    const { source, directory } = await fixture()
    await save(directory, 'updates.jsonl', [
      update('user_message_chunk', { content: { type: 'text', text: 'Check it' } }),
      update(
        'tool_call',
        { toolCallId: 'search', title: 'Search', rawInput: { pattern: 'needle' } },
        1,
        'turn',
      ),
      update(
        'tool_call_update',
        {
          toolCallId: 'search',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: '  match\n' } }],
        },
        2,
        'turn',
      ),
      update(
        'tool_call',
        { toolCallId: 'background', rawInput: { command: 'node slow.mjs' } },
        3,
        'turn',
      ),
      update('task_backgrounded', { tool_call_id: 'background', task_id: 'task-1' }, 4),
      update(
        'tool_call_update',
        {
          toolCallId: 'background',
          status: 'completed',
          content: [{ type: 'text', text: 'Running in background' }],
        },
        5,
        'turn',
      ),
      update('turn_completed', { prompt_id: 'turn', stop_reason: 'end_turn' }, 6),
      update(
        'task_completed',
        { task_snapshot: { task_id: 'task-1', output: '  final stdout\n', exit_code: 0 } },
        7,
      ),
    ])
    const [session] = await source.list()
    const events = await source.read(session!)
    expect(items(events)).toContainEqual(
      expect.objectContaining({
        type: 'tool_call',
        text: 'Search\n{\n  "pattern": "needle"\n}\n  match\n',
      }),
    )
    expect(items(events).filter((item) => item.type === 'command')).toEqual([
      expect.objectContaining({
        command: 'node slow.mjs',
        text: '  final stdout\n',
        exitCode: 0,
        durationMs: 4000,
      }),
    ])
  })

  it('uses native model history when UI updates are missing without exposing system context or encrypted reasoning', async () => {
    const { source, directory } = await fixture()
    await save(directory, 'chat_history.jsonl', [
      { type: 'system', content: 'internal system text' },
      { type: 'user', content: [{ type: 'text', text: 'injected context' }] },
      {
        type: 'user',
        content: [{ type: 'text', text: 'synthetic reminder' }],
        synthetic_reason: 'system_reminder',
      },
      { type: 'user', content: [{ type: 'text', text: '  User\n\n' }], prompt_index: 0 },
      {
        type: 'reasoning',
        summary: [{ type: 'summary_text', text: 'Thought\n' }],
        encrypted_content: 'encrypted-private-state',
      },
      {
        type: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'native-tool',
            name: 'run_terminal_command',
            arguments: JSON.stringify({ command: 'node file.mjs' }),
          },
        ],
      },
      { type: 'tool_result', tool_call_id: 'native-tool', content: '  stdout\n' },
      {
        type: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'write',
            name: 'write',
            arguments: JSON.stringify({ file_path: 'new.ts', content: 'const x = 1\n' }),
          },
        ],
      },
      { type: 'tool_result', tool_call_id: 'write', content: 'Saved' },
      { type: 'assistant', content: '**Finished**\n\n' },
    ])
    const [session] = await source.list()
    const events = await source.read(session!)
    expect(items(events)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'user', text: '  User\n\n' }),
        expect.objectContaining({ type: 'reasoning', text: 'Thought\n' }),
        expect.objectContaining({
          type: 'command',
          command: 'node file.mjs',
          text: '  stdout\n',
          status: 'completed',
        }),
        expect.objectContaining({
          type: 'file_change',
          path: 'new.ts',
          text: '--- a/new.ts\n+++ b/new.ts\n@@ -1,0 +1,1 @@\n+const x = 1\nSaved',
        }),
        expect.objectContaining({
          role: 'assistant',
          text: '**Finished**\n\n',
          phase: 'final_answer',
        }),
      ]),
    )
    expect(JSON.stringify(events)).not.toMatch(
      /internal system text|injected context|synthetic reminder|encrypted-private-state/,
    )
  })

  it('returns empty for absent stores and refuses locators outside the provider store', async () => {
    const { source, directory, root } = await fixture()
    await save(directory, 'updates.jsonl', [
      update('user_message_chunk', { content: { type: 'text', text: 'Hello' } }),
    ])
    const [session] = await source.list()
    expect(await createGrokHistorySource({ root: path.join(root, 'missing') }).list()).toEqual([])
    expect(await source.read({ ...session!, locator: root })).toEqual([])
  })

  it('resolves a chat TasteCode ran over ACP to its session', () => {
    const source = createGrokHistorySource({ root: path.join(tmpdir(), 'no-such-grok') })
    expect(source.resolveSessionId?.('acp-grok-01a2583e-880e-7881-b9ca-961d6dfa8ae2')).toBe(
      '01a2583e-880e-7881-b9ca-961d6dfa8ae2',
    )
    expect(source.resolveSessionId?.('01a2583e-880e-7881')).toBe('01a2583e-880e-7881')
    expect(source.resolveSessionId?.('acp-kimi-abc')).toBe('acp-kimi-abc')
  })

  it('keeps references but not inline images on an imported tool result', async () => {
    const { source, directory, workspace } = await fixture()
    const shot = path.join(workspace, 'shot.png')
    const rows = [
      update('user_message_chunk', {
        content: { type: 'text', text: 'Check it' },
        _meta: { promptIndex: 0 },
      }),
      update(
        'tool_call',
        {
          toolCallId: 'look',
          title: 'Look',
          _meta: { 'x.ai/tool': { name: 'screenshot', kind: 'read' } },
        },
        1,
        'native-turn-1',
      ),
      update(
        'tool_call_update',
        {
          toolCallId: 'look',
          status: 'completed',
          content: [
            { type: 'content', content: { type: 'text', text: 'Captured' } },
            { type: 'content', content: { type: 'image', data: 'AA==', mimeType: 'image/png' } },
            { type: 'content', content: { type: 'resource_link', uri: pathToFileURL(shot).href } },
          ],
        },
        2,
        'native-turn-1',
      ),
      update('turn_completed', { prompt_id: 'native-turn-1', stop_reason: 'end_turn' }, 3),
    ]
    await save(directory, 'updates.jsonl', rows)
    const [session] = await source.list()
    const tool = items(await source.read(session!)).find((item) => item.text?.includes('Captured'))
    // The transcript never shows a tool's attachments, and the live item carries none.
    expect(tool?.attachments).toEqual([shot])
  })
})
