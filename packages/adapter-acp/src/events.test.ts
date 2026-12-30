import { describe, expect, it, vi } from 'vitest'
import { Streamer } from './events.js'
import type { SessionUpdate } from './protocol.js'

/**
 * Fixtures are real frames captured from `gemini --experimental-acp`, not
 * hand-written guesses. Where a shape was invented for a test it is one the
 * schema permits but this agent happened not to emit.
 */

const chunk = (
  kind: 'agent_message_chunk' | 'agent_thought_chunk',
  text: string,
): SessionUpdate => ({
  sessionUpdate: kind,
  content: { type: 'text', text },
})

describe('Streamer', () => {
  it('folds consecutive text chunks into one growing item', () => {
    const streamer = new Streamer('t1')

    const first = streamer.translate(chunk('agent_message_chunk', 'hello'))
    const second = streamer.translate(chunk('agent_message_chunk', ' world'))

    expect(first[0]?.type).toBe('item.started')
    expect(second).toEqual([
      { type: 'item.delta', turnId: 't1', itemId: expect.any(String), textDelta: ' world' },
    ])
    // The delta must target the item the first chunk opened.
    const started = first[0]
    const delta = second[0]
    if (started?.type !== 'item.started' || delta?.type !== 'item.delta') throw new Error('shape')
    expect(delta.itemId).toBe(started.item.id)

    const completed = streamer.finish()[0]
    if (completed?.type !== 'item.completed') throw new Error('shape')
    expect(completed.item).toMatchObject({ status: 'completed', text: 'hello world' })
  })

  it('keeps thinking separate from the answer', () => {
    const streamer = new Streamer('t1')

    streamer.translate(chunk('agent_message_chunk', 'answer'))
    const thought = streamer.translate(chunk('agent_thought_chunk', 'reasoning'))

    // A thought must close the message and open its own item rather than
    // appending to the message.
    expect(thought.map((event) => event.type)).toEqual(['item.completed', 'item.started'])
    const event = thought[1]
    if (event?.type !== 'item.started') throw new Error('shape')
    expect(event.item.type).toBe('reasoning')
  })

  it('renders an execute tool call as a command', () => {
    const streamer = new Streamer('t1')

    const events = streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'run_shell_command-1785404820393',
      status: 'in_progress',
      title: 'node -v',
      kind: 'execute',
      content: [],
      locations: [],
    })

    const event = events[0]
    if (event?.type !== 'item.started') throw new Error('shape')
    expect(event.item.type).toBe('command')
    expect(event.item.command).toBe('node -v')
  })

  it('attaches tool output to the call that produced it', () => {
    const streamer = new Streamer('t1')

    const events = streamer.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'run_shell_command-1785404820393',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'v22.22.2' } }],
    })

    const event = events[0]
    if (event?.type !== 'item.completed') throw new Error('shape')
    expect(event.item.id).toBe('run_shell_command-1785404820393')
    expect(event.item.text).toContain('v22.22.2')
  })

  it('keeps a command a command when the completion frame omits its kind', () => {
    const streamer = new Streamer('t1')

    // Exactly what gemini-cli sends: the start carries kind and title, the
    // completion carries neither.
    streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'run_shell_command-1',
      status: 'in_progress',
      title: 'node -v',
      kind: 'execute',
    })
    const done = streamer.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'run_shell_command-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'v22.22.2' } }],
    })

    const event = done[0]
    if (event?.type !== 'item.completed') throw new Error('shape')
    // Without carrying the kind forward this arrives as an anonymous "tool"
    // and replaces the row that showed what was actually run.
    expect(event.item.type).toBe('command')
    expect(event.item.command).toBe('node -v')
  })

  it('takes a permissioned call’s identity from the permission request', () => {
    const streamer = new Streamer('t1')

    // Gemini describes a call needing permission only in the request, then
    // sends one completion update with neither kind nor title.
    streamer.note('run_shell_command-2', { kind: 'execute', title: 'rm -rf build' })
    const done = streamer.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'run_shell_command-2',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
    })

    const event = done[0]
    if (event?.type !== 'item.completed') throw new Error('shape')
    expect(event.item.type).toBe('command')
    expect(event.item.command).toBe('rm -rf build')
  })

  it('says that a picture or a file came instead of leaving it out', () => {
    const streamer = new Streamer('turn-1')
    const said = (content: Record<string, string>) => {
      const [event] = streamer.translate({ sessionUpdate: 'agent_message_chunk', content })
      return event?.type === 'item.delta' ? event.textDelta.trim() : undefined
    }
    streamer.translate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Here it is.' },
    })
    expect(said({ type: 'image', data: 'AAAA', mimeType: 'image/png' })).toBe(
      '(A picture came here, which can’t be shown yet.)',
    )
    expect(said({ type: 'resource_link', name: 'report.pdf', uri: 'file:///tmp/report.pdf' })).toBe(
      '[report.pdf](file:///tmp/report.pdf)',
    )
    // Only a plain address becomes a link.
    expect(said({ type: 'resource_link', name: 'x', uri: 'javascript:alert(1)' })).toBe(
      '(A file came here, which can’t be shown yet.)',
    )
    expect(
      streamer.translate({
        sessionUpdate: 'tool_call',
        toolCallId: 'shot',
        title: 'screenshot',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'image', data: 'AAAA' } }],
      }),
    ).toContainEqual({
      type: 'item.completed',
      item: expect.objectContaining({
        text: 'screenshot\n(A picture came here, which can’t be shown yet.)',
      }),
    })
  })

  it('starts a new paragraph after a tool call', () => {
    const streamer = new Streamer('t1')

    streamer.translate(chunk('agent_message_chunk', 'before'))
    const tool = streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'x',
      kind: 'execute',
      title: 'ls',
    })
    const after = streamer.translate(chunk('agent_message_chunk', 'after'))

    // Appending "after" to the "before" item would read as one thought.
    expect(tool[0]).toMatchObject({ type: 'item.completed', item: { text: 'before' } })
    expect(after[0]?.type).toBe('item.started')
  })

  it('turns an edit into a file change with its diff', () => {
    const streamer = new Streamer('t1')

    const events = streamer.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'edit-1',
      kind: 'edit',
      status: 'completed',
      content: [{ type: 'diff', path: '/repo/a.ts', oldText: 'old', newText: 'new' }],
    })

    const item = events.find((e) => e.type === 'item.completed')
    if (item?.type !== 'item.completed') throw new Error('shape')
    expect(item.item.type).toBe('file_change')
    expect(item.item.path).toBe('/repo/a.ts')
    expect(item.item.text).toContain('-old')
    expect(item.item.text).toContain('+new')
  })

  it('treats a new file as an addition rather than emitting a bare marker', () => {
    const streamer = new Streamer('t1')

    const events = streamer.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'edit-2',
      kind: 'edit',
      status: 'completed',
      content: [{ type: 'diff', path: '/repo/new.ts', oldText: null, newText: 'line' }],
    })

    const item = events.find((e) => e.type === 'item.completed')
    if (item?.type !== 'item.completed') throw new Error('shape')
    expect(item.item.text).toContain('+line')
    // Only the `--- /dev/null` header may start with a minus; there is nothing to remove.
    const removals = (item.item.text ?? '').split('\n').filter((line) => /^-[^-]/.test(line))
    expect(removals).toEqual([])
  })

  it('maps plan entries onto our own statuses', () => {
    const streamer = new Streamer('t1')

    const events = streamer.translate({
      sessionUpdate: 'plan',
      entries: [
        { content: 'done thing', status: 'completed' },
        { content: 'doing thing', status: 'in_progress' },
        { content: 'later thing', status: 'pending' },
      ],
    })

    const event = events[0]
    if (event?.type !== 'plan.updated') throw new Error('shape')
    expect(event.steps.map((s) => s.status)).toEqual(['done', 'running', 'pending'])
  })

  it('ignores updates it does not understand instead of throwing', () => {
    const streamer = new Streamer('t1')

    expect(
      streamer.translate({ sessionUpdate: 'current_mode_update', currentModeId: 'x' }),
    ).toEqual([])
    expect(streamer.translate({ sessionUpdate: 'something_new_in_2027' })).toEqual([])
    expect(streamer.translate({})).toEqual([])
  })

  it('does not emit an item for an empty chunk', () => {
    const streamer = new Streamer('t1')
    expect(streamer.translate(chunk('agent_message_chunk', ''))).toEqual([])
  })

  it('starts a fresh item after a reset, so turns do not bleed together', () => {
    const streamer = new Streamer('t1')

    streamer.translate(chunk('agent_message_chunk', 'turn one'))
    streamer.reset()
    const next = streamer.translate(chunk('agent_message_chunk', 'turn two'))

    expect(next[0]?.type).toBe('item.started')
  })

  it('settles a tool call the agent never finished when the turn ends', () => {
    const streamer = new Streamer('t1')
    streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'done',
      status: 'in_progress',
      title: 'node -v',
      kind: 'execute',
    })
    streamer.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'done',
      status: 'completed',
    })
    streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'open',
      status: 'in_progress',
      title: 'pnpm test',
      kind: 'execute',
    })

    // Only the call still running gets a terminal event, and it keeps the
    // identity it started with instead of turning into an anonymous row.
    expect(streamer.finish('failed')).toEqual([
      {
        type: 'item.completed',
        item: expect.objectContaining({ id: 'open', status: 'failed', command: 'pnpm test' }),
      },
    ])
    expect(streamer.finish('failed')).toEqual([])
  })

  it('completes a running tool call when the turn itself completed', () => {
    const streamer = new Streamer('t1')
    streamer.translate({ sessionUpdate: 'tool_call', toolCallId: 'open', status: 'pending' })

    expect(streamer.finish()).toEqual([
      {
        type: 'item.completed',
        item: expect.objectContaining({ id: 'open', status: 'completed' }),
      },
    ])
  })
})

describe('streamed tool output', () => {
  const output = (text: string, status: 'in_progress' | 'completed' = 'in_progress') =>
    ({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-1',
      status,
      content: [{ type: 'content', content: { type: 'text', text } }],
    }) satisfies SessionUpdate
  const running = () => {
    const streamer = new Streamer('t1')
    streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-1',
      status: 'in_progress',
      title: 'build',
      kind: 'execute',
    })
    return streamer
  }

  it('shows output that is repeated from the start with every update only once', () => {
    const streamer = running()

    // Grok sends everything the command has printed so far with each update. Only what is
    // new goes on, else every update of a long build stores the whole output once more.
    expect(streamer.translate(output('one\n'))).toEqual([
      { type: 'item.delta', turnId: 't1', itemId: 'cmd-1', textDelta: 'one' },
    ])
    expect(streamer.translate(output('one\ntwo\n'))).toEqual([
      { type: 'item.delta', turnId: 't1', itemId: 'cmd-1', textDelta: '\ntwo' },
    ])
    expect(streamer.translate(output('one\ntwo\n'))).toEqual([])

    expect(streamer.translate(output('one\ntwo\nthree\n', 'completed'))).toEqual([
      {
        type: 'item.completed',
        item: expect.objectContaining({
          id: 'cmd-1',
          command: 'build',
          text: 'one\ntwo\nthree',
        }),
      },
    ])
  })

  it('keeps the output when the completion carries none', () => {
    const streamer = running()
    streamer.translate(output('one\n'))
    const done = streamer.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-1',
      status: 'completed',
    })
    expect(done).toEqual([
      { type: 'item.completed', item: expect.objectContaining({ command: 'build', text: 'one' }) },
    ])
  })

  it('does not send an output the agent keeps cutting at the start again each time', () => {
    vi.useFakeTimers()
    try {
      const streamer = running()
      streamer.translate(output('line 1\nline 2'))
      const at = (line: number) => streamer.translate(output(`line ${line}\nline ${line + 1}`))

      expect(Array.from({ length: 40 }, (_, step) => at(step + 2)).flat()).toEqual([])
      vi.advanceTimersByTime(5_000)
      expect(at(42)).toEqual([
        {
          type: 'item.started',
          item: expect.objectContaining({ id: 'cmd-1', text: 'line 42\nline 43' }),
        },
      ])
      expect(at(43)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not split the answer when a call running beside it prints something', () => {
    const streamer = running()
    streamer.translate(chunk('agent_message_chunk', 'While that '))
    streamer.translate(output('one\n'))
    const next = streamer.translate(chunk('agent_message_chunk', 'runs'))
    expect(next).toEqual([expect.objectContaining({ type: 'item.delta', textDelta: 'runs' })])
  })

  it('folds id-less frames into one shared slot instead of one row per frame', () => {
    const streamer = new Streamer('t1')
    const first = streamer.translate({
      sessionUpdate: 'tool_call',
      status: 'in_progress',
      title: 'anonymous work',
      kind: 'execute',
      content: [],
      locations: [],
    })
    const second = streamer.translate({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: [],
    })

    const startedItem = first.find((entry) => entry.type === 'item.started')
    const completedItem = second.find((entry) => entry.type === 'item.completed')
    if (startedItem?.type !== 'item.started' || completedItem?.type !== 'item.completed') {
      throw new Error('shape')
    }
    // Same id: the call and its completion are one item, not a started row
    // that spins forever next to a finished duplicate.
    expect(completedItem.item.id).toBe(startedItem.item.id)
  })

  it('gives the NEXT id-less call its own item instead of the finished one', () => {
    const streamer = new Streamer('t1')
    const run = (title: string, output: string) => {
      streamer.translate({
        sessionUpdate: 'tool_call',
        status: 'in_progress',
        title,
        kind: 'execute',
        content: [],
        locations: [],
      })
      return streamer.translate({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: output } }],
        locations: [],
      })
    }
    const first = run('first command', 'first output')
    const second = run('second command', 'second output')

    const firstDone = first.find((entry) => entry.type === 'item.completed')
    const secondDone = second.find((entry) => entry.type === 'item.completed')
    if (firstDone?.type !== 'item.completed' || secondDone?.type !== 'item.completed') {
      throw new Error('shape')
    }
    // Distinct identities, and the second call must not inherit — or render —
    // the first call's accumulated output.
    expect(secondDone.item.id).not.toBe(firstDone.item.id)
    expect(secondDone.item.text ?? secondDone.item.command ?? '').not.toContain('first output')
  })

  it('gives a call that reuses a finished call’s id its own item', () => {
    const streamer = new Streamer('t1')
    // Grok reuses tool call ids one call after another.
    const run = (command: string, output: string) => [
      ...streamer.translate({
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        status: 'in_progress',
        title: command,
        kind: 'execute',
      }),
      ...streamer.translate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: output } }],
      }),
    ]
    const first = run('echo first', 'first output')
    const second = run('echo second', 'second output')

    const firstDone = first.find((entry) => entry.type === 'item.completed')
    const [secondStarted, secondDone] = second
    if (
      firstDone?.type !== 'item.completed' ||
      secondStarted?.type !== 'item.started' ||
      secondDone?.type !== 'item.completed'
    ) {
      throw new Error('shape')
    }
    expect(firstDone.item.id).toBe('tool-1')
    expect(secondStarted.item.id).not.toBe(firstDone.item.id)
    expect(secondDone.item.id).toBe(secondStarted.item.id)
    expect(secondStarted.item.text).toBeUndefined()
    expect(secondDone.item).toMatchObject({ command: 'echo second', text: 'second output' })
  })

  it('gives a permissioned call that reuses a finished call’s id its own item', () => {
    const streamer = new Streamer('t1')
    const first = streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-1',
      status: 'completed',
      title: 'echo first',
      kind: 'execute',
      content: [{ type: 'content', content: { type: 'text', text: 'first output' } }],
    })
    streamer.note('tool-1', { kind: 'edit', title: 'notes.md' })
    const second = streamer.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'completed',
    })

    const firstDone = first.find((entry) => entry.type === 'item.completed')
    const secondDone = second.find((entry) => entry.type === 'item.completed')
    if (firstDone?.type !== 'item.completed' || secondDone?.type !== 'item.completed') {
      throw new Error('shape')
    }
    expect(secondDone.item.id).not.toBe(firstDone.item.id)
    expect(secondDone.item).toMatchObject({ type: 'file_change', path: 'notes.md' })
    expect(secondDone.item.text).toBeUndefined()
  })

  it('starts a new thought after a tool call instead of joining the first', () => {
    const streamer = new Streamer('t1')
    const first = streamer.translate(chunk('agent_thought_chunk', 'plan A'))
    const tool = streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      kind: 'read',
      title: 'Read a.ts',
      status: 'completed',
    })
    const second = streamer.translate(chunk('agent_thought_chunk', 'plan B'))

    const opened = first[0]
    if (opened?.type !== 'item.started') throw new Error('shape')
    // The first thought ends before the tool, so it renders above it.
    expect(tool[0]).toMatchObject({
      type: 'item.completed',
      item: { id: opened.item.id, text: 'plan A' },
    })
    expect(second[0]?.type).toBe('item.started')
    const next = second[0]
    if (next?.type !== 'item.started') throw new Error('shape')
    expect(next.item.id).not.toBe(opened.item.id)
  })

  it('starts a new message after a thought instead of joining the first', () => {
    const streamer = new Streamer('t1')
    const first = streamer.translate(chunk('agent_message_chunk', 'first'))
    streamer.translate(chunk('agent_thought_chunk', 'think'))
    const second = streamer.translate(chunk('agent_message_chunk', 'second'))

    const opened = first[0]
    if (opened?.type !== 'item.started') throw new Error('shape')
    expect(second.map((event) => event.type)).toEqual(['item.completed', 'item.started'])
    const [closed, next] = second
    if (closed?.type !== 'item.completed' || next?.type !== 'item.started') {
      throw new Error('shape')
    }
    expect(closed.item).toMatchObject({ type: 'reasoning', text: 'think' })
    // How long it thought is said with it, so a chat read back later knows.
    expect(closed.item.durationMs).toBeGreaterThanOrEqual(0)
    expect(next.item.id).not.toBe(opened.item.id)
    expect(next.item.text).toBe('second')
  })
})
