import type { Item } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import {
  ClaudeEventSchema,
  contextTokens,
  modelContextWindow,
  toDomainEvents,
  toolUseItemFields,
  toUsage,
  type ClaudeEvent,
} from './events.js'
import { historyItems } from './history-items.js'

/**
 * Fixtures captured from claude-code 2.1.220's actual output.
 *
 * This adapter reads a shape we do not control and no generator exists for, so
 * the tests are the contract. When the CLI changes, these are what tell us.
 */

describe('claude event translation', () => {
  it('turns an assistant text block into a message', () => {
    const events = toDomainEvents(
      {
        type: 'assistant',
        message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
      },
      't1',
    )
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'item.completed',
      item: { type: 'message', role: 'assistant', text: 'hi' },
    })
  })

  it('splits a message carrying text and a tool call into separate items', () => {
    // Claude Code batches where Codex streams: one envelope, several things.
    const events = toDomainEvents(
      {
        type: 'assistant',
        message: {
          id: 'msg_2',
          content: [
            { type: 'text', text: 'Checking.' },
            { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'node -v' } },
          ],
        },
      },
      't1',
    )
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({ item: { type: 'command', command: 'node -v' } })
  })

  it('keeps item identities unique when separate blocks reuse a message id', () => {
    // Captured from claude-code 2.1.222: it reused one message id for a
    // narration envelope and a later tool-use envelope, both at block index 0.
    const captured: ClaudeEvent[] = [
      {
        type: 'assistant',
        message: {
          id: 'msg_011CdwAM63bijViHvHrHysNR',
          role: 'assistant',
          content: [{ type: 'text', text: 'I will inspect the fixture.' }],
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'msg_011CdwAM63bijViHvHrHysNR',
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_018pJWfDcup4YmC285NtuAb5',
              name: 'Read',
              input: { file_path: 'inspection.txt' },
            },
          ],
        },
      },
    ]

    const translate = () => captured.flatMap((event) => toDomainEvents(event, 't1'))
    const first = translate()
    const replay = translate()
    const completedItemIds = (events: ReturnType<typeof translate>) =>
      events.flatMap((event) => (event.type === 'item.completed' ? [event.item.id] : []))
    const itemIds = completedItemIds(first)

    expect(itemIds).toEqual([
      'msg_011CdwAM63bijViHvHrHysNR-text-0',
      'toolu_018pJWfDcup4YmC285NtuAb5-call',
    ])
    expect(completedItemIds(replay)).toEqual(itemIds)
    expect(first).toMatchObject([
      { type: 'item.completed', item: { type: 'message', text: 'I will inspect the fixture.' } },
      {
        type: 'item.completed',
        item: { type: 'tool_call', text: 'Read\n{"file_path":"inspection.txt"}' },
      },
    ])
  })

  it('reads an edit tool as a file change, not a generic tool call', () => {
    const events = toDomainEvents(
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'src/app.ts' } }],
        },
      },
      't1',
    )
    expect(events[0]).toMatchObject({ item: { type: 'file_change', path: 'src/app.ts' } })
    expect(events[0]).not.toHaveProperty('item.text')
  })

  it('carries an edit as a unified diff with line counts', () => {
    const [edit] = toDomainEvents(
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              name: 'Edit',
              input: { file_path: 'src/app.ts', old_string: 'a\nb', new_string: 'a\nc\nd' },
            },
          ],
        },
      },
      't1',
    )
    expect(edit).toMatchObject({
      item: {
        type: 'file_change',
        path: 'src/app.ts',
        // "a" is kept: the change is one line replaced and one added, as the turn's own
        // change says afterwards (an approval card read +3 −2 where the row then read +2 −1).
        linesAdded: 2,
        linesRemoved: 1,
        text: [
          'diff --git a/src/app.ts b/src/app.ts',
          '--- a/src/app.ts',
          '+++ b/src/app.ts',
          '@@ -1,2 +1,3 @@',
          ' a',
          '-b',
          '+c',
          '+d',
        ].join('\n'),
      },
    })

    const [write] = toDomainEvents(
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Write', input: { file_path: 'notes.md', content: 'x\n' } },
          ],
        },
      },
      't1',
    )
    expect(write).toMatchObject({
      item: {
        type: 'file_change',
        linesAdded: 1,
        linesRemoved: 0,
        text: 'diff --git a/notes.md b/notes.md\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1,1 @@\n+x',
      },
    })
  })

  it('counts an edit by the lines it changes, as the file then shows', () => {
    const edit = (input: Record<string, unknown>) =>
      toDomainEvents(
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input }] } },
        't1',
      )[0]
    // A gate's turn: line 2 changed and line 4 added; the checkpoint said +2 −1.
    expect(
      edit({ file_path: 'notes.txt', old_string: 'two\nthree', new_string: 'Two\nthree\nfour' }),
    ).toMatchObject({ item: { linesAdded: 2, linesRemoved: 1 } })
    // A line only added in the middle removes nothing.
    expect(edit({ file_path: 'a.ts', old_string: 'a\nc', new_string: 'a\nb\nc' })).toMatchObject({
      item: { linesAdded: 1, linesRemoved: 0 },
    })
    // Nothing in common: every line goes and comes.
    expect(edit({ file_path: 'a.ts', old_string: 'x\ny', new_string: 'p\nq\nr' })).toMatchObject({
      item: { linesAdded: 3, linesRemoved: 2 },
    })
  })

  describe('a Write over a file that was there', () => {
    const write = (tools: Map<string, never>) =>
      toDomainEvents(
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'w1',
                name: 'Write',
                input: { file_path: 'C:\\work\\hello\\numbers.txt', content: '3\n7\n' },
              },
            ],
          },
        },
        't1',
        tools,
      )
    const result = (content: string, extra: Record<string, unknown> = {}) => ({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'w1', content, ...extra }] },
    })
    const oldSide = (events: ReturnType<typeof toDomainEvents>) =>
      String((events[0] as { item: { text?: string } }).item.text).split('\n')[1]

    it('names the file as the old side when the result says it was updated', () => {
      const tools = new Map()
      write(tools)
      const done = toDomainEvents(
        result(
          'The file C:\\work\\hello\\numbers.txt has been updated successfully. (file state is current in your context — no need to Read it back)',
        ),
        't1',
        tools,
      )
      expect(done).toMatchObject([
        { item: { id: 'w1-call', type: 'file_change', status: 'completed', linesAdded: 2 } },
      ])
      expect(oldSide(done)).toBe('--- a/C:\\work\\hello\\numbers.txt')
    })

    it('reads the structured result first', () => {
      const tools = new Map()
      write(tools)
      const updated = toDomainEvents(
        { ...result('ok'), tool_use_result: { type: 'update', filePath: 'numbers.txt' } },
        't1',
        tools,
      )
      expect(oldSide(updated)).toBe('--- a/C:\\work\\hello\\numbers.txt')
      write(tools)
      const created = toDomainEvents(
        {
          ...result('The file x has been updated successfully.'),
          tool_use_result: { type: 'create' },
        },
        't1',
        tools,
      )
      expect(oldSide(created)).toBe('--- /dev/null')
    })

    it('reads the same in saved history', () => {
      const tools = new Map()
      const call = {
        type: 'assistant',
        uuid: 'r1',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'w1',
              name: 'Write',
              input: { file_path: 'C:\\work\\hello\\numbers.txt', content: '3\n7\n' },
            },
          ],
        },
      }
      const answer = {
        type: 'user',
        uuid: 'r2',
        toolUseResult: { type: 'update', filePath: 'C:\\work\\hello\\numbers.txt' },
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'The file was written.' }],
        },
      }
      historyItems(call, 't1', 1, tools)
      const [item] = historyItems(answer, 't1', 2, tools)
      expect(item).toMatchObject({ type: 'file_change', status: 'completed' })
      expect(String(item?.text).split('\n')[1]).toBe('--- a/C:\\work\\hello\\numbers.txt')
    })

    it('stays new for a created file (claude 2.1.332 fixture words) and after a failure', () => {
      const tools = new Map()
      write(tools)
      // fixtures/plan-mode-claude-2.1.332.jsonl, line 18.
      const created = toDomainEvents(
        result(
          'File created successfully at: C:\\work\\hello\\numbers.txt (file state is current in your context — no need to Read it back)',
        ),
        't1',
        tools,
      )
      expect(oldSide(created)).toBe('--- /dev/null')
      write(tools)
      const failed = toDomainEvents(
        result('The file x has been updated successfully.', { is_error: true }),
        't1',
        tools,
      )
      expect(oldSide(failed)).toBe('--- /dev/null')
    })
  })

  it('lands a tool result on the call that produced it', () => {
    const tools = new Map()
    const [started] = toDomainEvents(
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'node --version' } },
            { type: 'tool_use', id: 'tu2', name: 'WebFetch', input: { url: 'https://x.test' } },
          ],
        },
      },
      't1',
      tools,
    )
    expect(started).toMatchObject({
      type: 'item.completed',
      item: { id: 'tu1-call', type: 'command', status: 'started', command: 'node --version' },
    })

    const results = toDomainEvents(
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu1', content: 'v22' },
            { type: 'tool_result', tool_use_id: 'tu2', content: 'timed out', is_error: true },
          ],
        },
      },
      't1',
      tools,
    )
    expect(results).toMatchObject([
      { item: { id: 'tu1-call', type: 'command', status: 'completed', text: 'v22' } },
      {
        item: {
          id: 'tu2-call',
          type: 'tool_call',
          status: 'failed',
          text: 'WebFetch\n{"url":"https://x.test"}\ntimed out',
        },
      },
    ])
    expect(tools.size).toBe(0)
  })

  it('maps thinking blocks to reasoning', () => {
    const events = toDomainEvents(
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hmm' }] } },
      't1',
    )
    expect(events[0]).toMatchObject({ item: { type: 'reasoning', text: 'hmm' } })
  })

  it('reads a failed tool result as an error rather than output', () => {
    const events = toDomainEvents(
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu1', content: 'not found', is_error: true },
          ],
        },
      },
      't1',
    )
    expect(events[0]).toMatchObject({ item: { type: 'error', text: 'not found' } })
  })

  it('flattens tool results that arrive as content blocks rather than a string', () => {
    const events = toDomainEvents(
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'v22' }] },
          ],
        },
      },
      't1',
    )
    expect(events[0]).toMatchObject({ item: { text: 'v22' } })
  })

  it('ignores envelopes it does not understand instead of throwing', () => {
    // The shape will change. A session must not die because of a new event.
    expect(toDomainEvents({ type: 'some_future_event' }, 't1')).toEqual([])
    expect(toDomainEvents({}, 't1')).toEqual([])
  })

  it('keeps the rest of a message when one block carries an unfamiliar content shape', () => {
    // Server tools such as web search report their errors as an object rather than the
    // string or block array a tool_result carries.
    const parsed = ClaudeEventSchema.safeParse({
      type: 'assistant',
      message: {
        id: 'msg_4',
        content: [
          {
            type: 'web_search_tool_result',
            tool_use_id: 'srvtoolu_1',
            content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' },
          },
          { type: 'text', text: 'Search is unavailable, so from memory:' },
        ],
      },
    })
    expect(parsed.success).toBe(true)
    expect(toDomainEvents(parsed.data!, 't1')).toMatchObject([
      { item: { type: 'message', text: 'Search is unavailable, so from memory:' } },
    ])
  })

  it('counts cached tokens, which dominate real usage', () => {
    const usage = toUsage({
      input_tokens: 2,
      output_tokens: 4,
      cache_read_input_tokens: 24787,
      cache_creation_input_tokens: 9297,
    })
    expect(usage).toMatchObject({ cachedInputTokens: 24787, totalTokens: 34090 })
  })

  it('keeps only cost reported by Claude Code', () => {
    expect(toUsage({ input_tokens: 2, output_tokens: 3 }, 0.04)).toEqual({
      inputTokens: 2,
      cachedInputTokens: 0,
      outputTokens: 3,
      reasoningTokens: 0,
      totalTokens: 5,
      costUsd: 0.04,
      inputIncludesCached: false,
    })
  })
})

describe('Claude context readings', () => {
  it('counts everything one request read or wrote', () => {
    expect(
      contextTokens({
        input_tokens: 2,
        cache_creation_input_tokens: 3078,
        cache_read_input_tokens: 535,
        output_tokens: 4,
      }),
    ).toBe(3619)
    expect(contextTokens(undefined)).toBe(0)
  })

  it("finds the message model's window in a result's per-model usage", () => {
    const usage = {
      'claude-haiku-5-5': { contextWindow: 200_000 },
      'claude-opus-5-5[1m]': { contextWindow: 1_000_000 },
    }
    expect(modelContextWindow(usage, 'claude-opus-5-5')).toBe(1_000_000)
    expect(modelContextWindow(usage, 'claude-haiku-5-5-20261001')).toBe(200_000)
    // Two models and none of them named: there is no telling which one it was.
    expect(modelContextWindow(usage, undefined)).toBeUndefined()
    expect(
      modelContextWindow({ 'claude-sonnet-5-5': { contextWindow: 1_000_000 } }, 'sonnet'),
    ).toBe(1_000_000)
    expect(modelContextWindow({ 'claude-sonnet-5-5': { contextWindow: 0 } }, undefined)).toBe(
      undefined,
    )
    expect(modelContextWindow(undefined, 'claude-opus-5-5')).toBeUndefined()
  })
})

describe('tool results meant only for the model', () => {
  const call = (name: string, input: Record<string, unknown>) => ({
    type: 'assistant',
    uuid: 'a1',
    message: { content: [{ type: 'tool_use', id: 'q1', name, input }] },
  })
  const result = (content: string, isError = false) => ({
    type: 'user',
    uuid: 'a2',
    message: {
      content: [{ type: 'tool_result', tool_use_id: 'q1', content, is_error: isError }],
    },
  })
  const answered =
    'Your questions have been answered: "What should the website be for?"="Personal portfolio". You can now continue with these answers in mind.'
  const asked = call('AskUserQuestion', { questions: [{ question: 'What should it be for?' }] })
  const textOf = (events: ReturnType<typeof toDomainEvents>) =>
    String((events.at(-1) as { item: { text?: string } }).item.text)

  it("leaves out an answered question's echo, live and in saved history", () => {
    const tools = new Map()
    toDomainEvents(asked, 't1', tools)
    const live = textOf(toDomainEvents(result(answered), 't1', tools))
    expect(live).not.toContain('You can now continue')
    expect(live.split('\n')[0]).toBe('AskUserQuestion')

    const saved = new Map()
    historyItems(asked, 't1', 1, saved)
    const [item] = historyItems(result(answered), 't1', 2, saved)
    expect(item?.text).not.toContain('You can now continue')
    expect(item?.status).toBe('completed')
  })

  it('leaves out "Launching skill" and keeps what follows it', () => {
    const tools = new Map()
    toDomainEvents(call('Skill', { skill: 'design-taste-frontend' }), 't1', tools)
    expect(
      textOf(toDomainEvents(result('Launching skill: design-taste-frontend'), 't1', tools)),
    ).not.toContain('Launching skill')
    toDomainEvents(call('Skill', { skill: 'x' }), 't1', tools)
    expect(
      textOf(toDomainEvents(result('Launching skill: x\nLoaded 3 files'), 't1', tools)),
    ).toMatch(/\nLoaded 3 files$/)
  })

  it("keeps a failure's words and every other tool's result", () => {
    const tools = new Map()
    toDomainEvents(asked, 't1', tools)
    expect(textOf(toDomainEvents(result(answered, true), 't1', tools))).toContain(
      'You can now continue',
    )
    toDomainEvents(call('Grep', { pattern: 'x' }), 't1', tools)
    expect(textOf(toDomainEvents(result('Launching skill: kept'), 't1', tools))).toContain(
      'Launching skill: kept',
    )
  })
})

describe('the time a command gets', () => {
  it('is the one its call names, else its setting; none where neither says', () => {
    const command = 'pnpm test'
    expect(toolUseItemFields('Bash', { command, timeout: 600_000 })).toMatchObject({
      timeoutMs: 600_000,
    })
    // Claude's own settings file can say something else than its documented two minutes.
    expect(toolUseItemFields('Bash', { command })).toEqual({ type: 'command', command })
    vi.stubEnv('BASH_DEFAULT_TIMEOUT_MS', '300000')
    expect(toolUseItemFields('Bash', { command })).toMatchObject({ timeoutMs: 300_000 })
    vi.unstubAllEnvs()
    const behind = { command, run_in_background: true }
    expect(toolUseItemFields('Bash', behind)).not.toHaveProperty('timeoutMs')
  })
})

describe('what a command is for', () => {
  it('is said as Claude says it with the call', () => {
    const command = 'cd web && pnpm vitest run tasks 2>&1 | tail -20'
    const description = 'Run the tests of the task list'
    expect(toolUseItemFields('Bash', { command, description })).toMatchObject({
      command,
      purpose: description,
    })
    expect(
      toolUseItemFields('PowerShell', { command, description, run_in_background: true }),
    ).toMatchObject({ purpose: description, background: true })
    expect(toolUseItemFields('Bash', { command })).not.toHaveProperty('purpose')
    expect(toolUseItemFields('Bash', { command, description: ' ' })).not.toHaveProperty('purpose')
  })
})

describe('a command in the background', () => {
  const run = (input: Record<string, unknown>, toolUseResult: unknown) => {
    const tools = new Map<string, Item>()
    const call = { type: 'tool_use', id: 'c1', name: 'Bash', input }
    toDomainEvents({ type: 'assistant', message: { id: 'm1', content: [call] } }, 't1', tools)
    const block = { type: 'tool_result', tool_use_id: 'c1', content: 'ok' }
    const [done] = toDomainEvents(
      { type: 'user', message: { content: [block] }, tool_use_result: toolUseResult },
      't1',
      tools,
    )
    return done?.type === 'item.completed' ? done.item : undefined
  }

  it('says so when it was sent there, and when it was moved there while it ran', () => {
    const command = 'cd web && pnpm dev'
    expect(run({ command, run_in_background: true }, undefined)).toMatchObject({ background: true })
    // `backgroundTaskId` as in the SDK's BashOutput (0.3.296).
    expect(run({ command }, { stdout: '', backgroundTaskId: 'b1' })).toMatchObject({
      background: true,
    })
    expect(run({ command }, { stdout: 'ok' })).not.toHaveProperty('background')
  })
})

describe('a command that failed', () => {
  const result = (content: string, is_error: boolean) => {
    const tools = new Map<string, Item>()
    const input = { command: 'pnpm test' }
    const call = { type: 'tool_use', id: 'c1', name: 'Bash', input }
    toDomainEvents({ type: 'assistant', message: { id: 'm1', content: [call] } }, 't1', tools)
    const block = { type: 'tool_result', tool_use_id: 'c1', content, is_error }
    const [done] = toDomainEvents({ type: 'user', message: { content: [block] } }, 't1', tools)
    return done?.type === 'item.completed' ? done.item : undefined
  }

  it('says the exit code its result starts with', () => {
    expect(result('Exit code 127\nnope: command not found', true)).toMatchObject({
      status: 'failed',
      exitCode: 127,
      text: 'Exit code 127\nnope: command not found',
    })
    expect(result('Exit code 1', true)).toMatchObject({ exitCode: 1 })
  })

  it('says none where the result names none, or only prints one', () => {
    expect(result('The user stopped it', true)).not.toHaveProperty('exitCode')
    expect(result('Exit code 1\nis what the script printed', false)).not.toHaveProperty('exitCode')
  })
})

describe('a shell call that has not brought its command yet', () => {
  it('has no command, never the tool name in its place', () => {
    // Streamed, content_block_start carries `input: {}`; the command follows.
    expect(toolUseItemFields('Bash', {})).toEqual({ type: 'command', command: '' })
    expect(toolUseItemFields('PowerShell', { command: 'Get-ChildItem' })).toEqual({
      type: 'command',
      command: 'Get-ChildItem',
    })
  })
})
