import { readFileSync } from 'node:fs'
import type { DomainEvent } from '@harness/contracts'
import type { JsonRpcValue } from '@harness/proc'
import { describe, expect, it } from 'vitest'
import { OpenCodeEventMapper, type OpenCodeWireEvent } from './events.js'

// SAFETY: Frames captured from opencode 1.18.31's v1 /event stream; `tool` is a bash call
// that is announced empty, then runs `echo stub-ran` and ends with exit code 0.
const CAPTURED = JSON.parse(
  readFileSync(new URL('./fixtures/opencode-1.18.31-v1-turns.json', import.meta.url), 'utf8'),
) as Record<'tool', OpenCodeWireEvent[]>

function replay(frames: OpenCodeWireEvent[]): DomainEvent[] {
  const mapper = new OpenCodeEventMapper('turn-1')
  return frames.flatMap((frame) => mapper.translate(frame))
}

function rows(events: DomainEvent[], type: 'command' | 'file_change' | 'tool_call') {
  return events.flatMap((event) =>
    (event.type === 'item.started' || event.type === 'item.completed') && event.item.type === type
      ? [event.item]
      : [],
  )
}

/** The captured call, with its last frame ending as given. */
function endingWith(state: Record<string, unknown>): OpenCodeWireEvent[] {
  return CAPTURED.tool.map((frame) => {
    if (frame.type !== 'message.part.updated' || !('properties' in frame)) return frame
    const part = frame.properties.part
    if (part.type !== 'tool' || part.state.status !== 'completed') return frame
    const { input, time } = part.state
    // SAFETY: The captured part with another end; `state` holds what the test is about.
    const ended = { ...part, state: { input, time, ...state } } as typeof part
    return { ...frame, properties: { ...frame.properties, part: ended } }
  })
}

describe('the row of a call OpenCode runs', () => {
  it('names the command while it runs and shows what it printed when it ends', () => {
    const shown = rows(replay(CAPTURED.tool), 'command')

    expect(shown.map((item) => [item.status, item.command, item.text, item.exitCode])).toEqual([
      ['started', 'bash', undefined, undefined],
      ['started', 'echo stub-ran', undefined, undefined],
      ['completed', 'echo stub-ran', 'stub-ran\n', 0],
    ])
    expect(new Set(shown.map((item) => item.id)).size).toBe(1)
    // The row keeps its place: it was made when the call was announced.
    expect(shown[1]!.createdAt).toBe(shown[0]!.createdAt)
  })

  it('carries the exit code of a command that failed', () => {
    const ended = endingWith({
      status: 'completed',
      title: 'echo stub-ran',
      output: '1 failed\n',
      metadata: { output: '1 failed\n', exit: 1 },
    })

    expect(rows(replay(ended), 'command').at(-1)).toMatchObject({ text: '1 failed\n', exitCode: 1 })
  })

  it('shows why a command was refused or cut off, after what it had printed', () => {
    const refused = endingWith({ status: 'error', error: 'The user rejected permission' })
    expect(rows(replay(refused), 'command').at(-1)).toMatchObject({
      status: 'failed',
      command: 'echo stub-ran',
      text: 'The user rejected permission',
    })

    const cut = endingWith({
      status: 'error',
      error: 'Tool execution aborted',
      metadata: { output: 'half' },
    })
    expect(rows(replay(cut), 'command').at(-1)).toMatchObject({
      status: 'failed',
      text: 'half\nTool execution aborted',
    })
  })

  /** The states of one call, in the captured part's shape. */
  function partFrames(tool: string, states: object[]): OpenCodeWireEvent[] {
    const part = { id: 'part-1', sessionID: 's', messageID: 'm', type: 'tool', callID: 'call-1' }
    // SAFETY: The captured part's shape for another tool.
    return states.map((state) => ({
      type: 'message.part.updated',
      properties: { part: { ...part, tool, state } },
    })) as unknown as OpenCodeWireEvent[]
  }

  it('names the file of an edit as soon as OpenCode does', () => {
    const states = [
      { status: 'pending', input: {}, raw: '' },
      { status: 'running', input: { filePath: '/repo/a.ts' }, time: { start: 1 } },
      { status: 'running', input: { filePath: '/repo/a.ts' }, time: { start: 1 } },
    ]

    expect(
      rows(replay(partFrames('edit', states)), 'file_change').map((item) => item.path),
    ).toEqual([undefined, '/repo/a.ts'])
  })

  it('keeps the name and input of another tool above its answer', () => {
    const input = { filePath: '/repo/a.ts' }
    const time = { start: 1, end: 2 }
    const pending = { status: 'pending', input: {}, raw: '' }
    const texts = (last: object) =>
      rows(replay(partFrames('read', [pending, last])), 'tool_call').map((item) => item.text)

    expect(texts({ status: 'running', input, time })).toEqual([
      'read',
      'read\n{"filePath":"/repo/a.ts"}',
    ])
    // OpenCode's title for it is the file alone, which says nothing of what was done.
    expect(
      texts({ status: 'completed', input, title: 'a.ts', output: 'let a = 1', metadata: {}, time }),
    ).toEqual(['read', 'read\n{"filePath":"/repo/a.ts"}\nlet a = 1'])
    expect(texts({ status: 'error', input, error: 'File not found', time }).at(-1)).toBe(
      'read\n{"filePath":"/repo/a.ts"}\nFile not found',
    )

    const call = { sessionID: 's', assistantMessageID: 'm', id: 'call-1' }
    expect(
      rows(
        replay([
          { type: 'session.tool.input.started', data: { ...call, name: 'read' } },
          { type: 'session.tool.called', data: { ...call, input: { path: 'a.ts' } } },
          {
            type: 'session.tool.success',
            data: { ...call, content: [{ type: 'text', text: 'let a = 1' }] },
          },
        ]),
        'tool_call',
      ).map((item) => item.text),
    ).toEqual(['read\n{"path":"a.ts"}', 'read\n{"path":"a.ts"}\nlet a = 1'])
  })

  // OpenCode 2.x: `session.tool.success` and `session.tool.failed` carry the printed text as
  // content and the exit code in the metadata (schema of v2.6.7).
  it('shows output and exit code of a v2 command', () => {
    const call = { sessionID: 's', assistantMessageID: 'm', id: 'call-1' }
    const run = (type: string, data: Record<string, JsonRpcValue>) =>
      rows(
        replay([
          { type: 'session.tool.input.started', data: { ...call, name: 'shell' } },
          { type: 'session.tool.called', data: { ...call, input: { command: 'npm test' } } },
          { type, data: { ...call, ...data } },
        ]),
        'command',
      ).at(-1)

    expect(
      run('session.tool.success', {
        content: [{ type: 'text', text: '1 failed' }],
        metadata: { truncated: false, exit: 1 },
      }),
    ).toMatchObject({ command: 'npm test', text: '1 failed', exitCode: 1 })
    expect(
      run('session.tool.failed', { error: { type: 'unknown', message: 'Command cancelled' } }),
    ).toMatchObject({ status: 'failed', text: 'Command cancelled' })
  })
})

describe('lines of what OpenCode does by itself', () => {
  const notices = (events: DomainEvent[]) =>
    events.flatMap((event) =>
      (event.type === 'item.started' || event.type === 'item.completed') &&
      event.item.type === 'notice'
        ? [event.item]
        : [],
    )

  /**
   * Frames in the order opencode 1.18 writes them: the summary is a reply of its own, `summary`
   * from the first one on.
   */
  const reply = (
    id: string,
    time: { created: number; completed?: number },
    error?: { name: 'ContextOverflowError' | 'MessageAbortedError'; data: { message: string } },
  ) =>
    // SAFETY: only what the mapper reads of a reply; the SDK does not name every error yet.
    ({
      type: 'message.updated',
      properties: {
        info: {
          id,
          sessionID: 's',
          role: 'assistant',
          summary: true,
          mode: 'compaction',
          modelID: 'model',
          providerID: 'stub',
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time,
          ...(error ? { error } : {}),
        },
      },
    }) as unknown as OpenCodeWireEvent
  const text = (messageID: string, words: string): OpenCodeWireEvent => ({
    type: 'message.part.updated',
    properties: {
      part: { id: `${messageID}-text`, messageID, sessionID: 's', type: 'text', text: words },
    },
  })

  it('tells a compaction as one line, not as an answer with the summary in it', () => {
    const events = replay([
      reply('sum', { created: 5 }),
      text('sum', '## Goal'),
      text('sum', '## Goal\nBuild the site'),
      reply('sum', { created: 5, completed: 9 }),
      reply('sum', { created: 5, completed: 9 }),
      text('next', 'On with it.'),
    ])
    expect(notices(events)).toEqual([
      {
        id: 'turn-1-sum-compaction',
        turnId: 'turn-1',
        type: 'notice',
        status: 'started',
        text: 'Compacting the conversation',
        createdAt: 5,
      },
      expect.objectContaining({ status: 'completed', text: 'Compacted the conversation' }),
    ])
    expect(JSON.stringify(events)).not.toContain('## Goal')
    expect(JSON.stringify(events)).toContain('On with it.')
  })

  it('says of the same line that a compaction failed, also after it was closed', () => {
    const lines = notices(
      replay([
        reply('sum', { created: 5 }),
        reply('sum', { created: 5, completed: 9 }),
        reply(
          'sum',
          { created: 5, completed: 9 },
          { name: 'ContextOverflowError', data: { message: 'Session too large to compact' } },
        ),
      ]),
    )
    expect(new Set(lines.map((item) => item.id)).size).toBe(1)
    expect(lines.at(-1)).toMatchObject({
      status: 'completed',
      text: 'The conversation could not be compacted: Session too large to compact',
    })
  })

  it('has no line for a compaction that was stopped, or that the turn ended in', () => {
    const stopped = replay([
      reply('sum', { created: 5 }),
      reply(
        'sum',
        { created: 5, completed: 9 },
        { name: 'MessageAbortedError', data: { message: 'Aborted' } },
      ),
    ])
    expect(notices(stopped).at(-1)?.status).toBe('failed')

    const mapper = new OpenCodeEventMapper('turn-1')
    mapper.translate(reply('sum', { created: 5 }))
    expect(notices(mapper.finish('failed')).map((item) => item.status)).toEqual(['failed'])
  })

  it('no longer waits for a compaction once the answer goes on, and does not say it worked', () => {
    const mapper = new OpenCodeEventMapper('turn-1')
    mapper.translate(reply('sum', { created: 5 }))
    expect(notices(mapper.translate(text('sum', '## Goal')))).toEqual([])
    const events = mapper.translate(text('next', 'On with it.'))
    expect(events.map((event) => event.type).slice(0, 2)).toEqual([
      'item.completed',
      'item.started',
    ])
    expect(notices(events).map((item) => item.status)).toEqual(['failed'])
    expect(notices(mapper.translate(text('next', 'On with it. And on.')))).toEqual([])
    // OpenCode says it later after all: of the same line.
    expect(notices(mapper.translate(reply('sum', { created: 5, completed: 9 })))).toMatchObject([
      { id: 'turn-1-sum-compaction', status: 'completed', text: 'Compacted the conversation' },
    ])
    expect(notices(mapper.finish())).toEqual([])
  })

  it('gives every wait for the service a line of its own', () => {
    const asked = (attempt: number): OpenCodeWireEvent => ({
      type: 'session.status',
      properties: {
        sessionID: 's',
        status: { type: 'retry', attempt, message: 'Too many requests.', next: Date.now() + 1_000 },
      },
    })
    const lines = notices(
      replay([asked(1), asked(2), text('one', 'First'), asked(1), text('two', 'Second')]),
    )
    expect(lines.map((item) => [item.id, item.status])).toEqual([
      ['turn-1-retry', 'started'],
      ['turn-1-retry', 'started'],
      ['turn-1-retry', 'completed'],
      ['turn-1-retry-2', 'started'],
      ['turn-1-retry-2', 'completed'],
    ])
    expect(lines[2]?.text).toBe('Too many requests. It answered on try 2.')
  })
})
