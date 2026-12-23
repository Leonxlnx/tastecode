import { describe, expect, it, vi } from 'vitest'
import { parseCodexHistory, parseCodexTurns } from './history-transcript.js'

describe('Codex history content deduplication', () => {
  it('keeps command output out of the content indexes', () => {
    const rows = Array.from({ length: 4096 }, (_, index) => ({
      index,
      record: {
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 'turn',
          item: {
            type: 'CommandExecution',
            id: String(index % 4095),
            command: ['run'],
            aggregated_output: 'output-' + index + 'x'.repeat(512),
          },
        },
      },
    }))
    const session = {
      id: 'history',
      workspacePath: '.',
      title: '',
      createdAt: 0,
      updatedAt: 0,
      revision: '',
    }
    let writes = 0
    const set = Map.prototype.set
    Map.prototype.set = function (key, value) {
      if (typeof key === 'string' && key.startsWith('command::output-')) writes++
      return set.call(this, key, value)
    }
    let events
    try {
      events = parseCodexHistory(rows, session)
    } finally {
      Map.prototype.set = set
    }
    const items = events.flatMap((e) => (e.type === 'item.completed' ? [e.item] : []))
    expect(items).toHaveLength(4095)
    expect(items[0]).toMatchObject({
      type: 'command',
      id: '0',
      text: rows.at(-1)!.record.payload.item.aggregated_output,
    })
    expect(items.at(-1)?.id).toBe('4094')
    expect(writes).toBe(0)
  })
})

describe('reading a long Codex session', () => {
  const session = {
    id: 'history',
    workspacePath: '.',
    title: '',
    createdAt: 0,
    updatedAt: 0,
    revision: '',
  }
  const command = (turn: number, output: string) => [
    { type: 'event_msg', payload: { type: 'task_started', turn_id: `turn-${turn}` } },
    {
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'shell',
        call_id: `call-${turn}`,
        arguments: '{"command":["ls"]}',
      },
    },
    {
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: `call-${turn}`, output },
    },
  ]
  const rows = (records: ReturnType<typeof command>) =>
    records.map((record, index) => ({ index, record }))

  it('hands out one turn at a time, so other work can run in between', () => {
    const records = rows(Array.from({ length: 5 }, (_, turn) => command(turn, 'done')).flat())
    const parts = [...parseCodexTurns(records, session)]
    expect(parts.map((events) => events.length)).toEqual([1, 3, 3, 3, 3, 3])
    expect(parts.flat()).toEqual(parseCodexHistory(records, session))
  })

  it('parses what a command printed only where that can be its result', () => {
    const parse = vi.spyOn(JSON, 'parse')
    try {
      const events = parseCodexHistory(
        rows([
          ...command(0, 'plain text'),
          ...command(1, ' {"output":"printed","metadata":{},"exit_code":1}'),
        ]),
        session,
      )
      expect(parse.mock.calls.map(([text]) => text)).not.toContain('plain text')
      expect(
        events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : [])),
      ).toMatchObject([{ text: 'plain text' }, { text: 'printed', exitCode: 1, status: 'failed' }])
    } finally {
      parse.mockRestore()
    }
  })
})
