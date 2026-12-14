import { describe, expect, it } from 'vitest'
import { parseCodexHistory } from './history-transcript.js'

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
