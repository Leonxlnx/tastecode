import { describe, expect, it } from 'vitest'
// The classic client's reducer, long tested against every provider's streams: the same log
// through it and through the mirror must give the same messages with the same words.
import { emptyThread, reduceEventLog, threadItems } from '../../../../web/src/thread-store.js'
import type { DomainEvent, Item } from '../core/dev'
import { ChatMirror, type Entry } from './mirror'

const turn = (id: string, createdAt = 1000): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th', status: 'running', createdAt },
})
const item = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): Item => ({
  turnId: 't1',
  status: 'completed',
  createdAt: 1000,
  ...over,
})
const start = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.started',
  item: item({ status: 'started', ...over }),
})
const end = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.completed',
  item: item(over),
})
const delta = (itemId: string, textDelta: string, turnId = 't1'): DomainEvent => ({
  type: 'item.delta',
  turnId,
  itemId,
  textDelta,
})
const assistant = { type: 'message' as const, role: 'assistant' as const }

const LOGS: Record<string, DomainEvent[]> = {
  'a streamed answer': [
    turn('t1'),
    end({ id: 'u1', type: 'message', role: 'user', text: 'hi' }),
    start({ id: 'm1', ...assistant }),
    delta('m1', 'Hel'),
    delta('m1', 'lo '),
    delta('m1', 'there'),
    end({ id: 'm1', ...assistant, text: 'Hello there' }),
    { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 2000 },
  ],
  'an end with no text keeps what streamed': [
    turn('t1'),
    start({ id: 'm1', ...assistant }),
    delta('m1', 'kept '),
    delta('m1', 'words'),
    end({ id: 'm1', ...assistant }),
  ],
  'text before its item is announced': [
    turn('t1'),
    delta('m1', 'early '),
    start({ id: 'm1', ...assistant }),
    delta('m1', 'and late'),
  ],
  'a start after the end': [
    turn('t1'),
    end({ id: 'm1', ...assistant, text: 'final' }),
    start({ id: 'm1', ...assistant, text: 'stale' }),
  ],
  'two answers streaming in turn': [
    turn('t1'),
    start({ id: 'm1', ...assistant }),
    start({ id: 'm2', ...assistant }),
    delta('m1', 'a'),
    delta('m2', 'x'),
    delta('m1', 'b'),
    delta('m2', 'y'),
    end({ id: 'm1', ...assistant, text: 'ab' }),
  ],
  'a command between two answers, still running': [
    turn('t1'),
    end({ id: 'm1', ...assistant, text: 'Let me check.' }),
    start({ id: 'c1', type: 'command', command: 'ls' }),
    delta('c1', 'a.ts\n'),
    delta('c1', 'b.ts\n'),
  ],
  'a second turn after an interrupted one': [
    turn('t1'),
    start({ id: 'm1', ...assistant }),
    delta('m1', 'cut sh'),
    { type: 'turn.completed', turnId: 't1', status: 'interrupted' },
    turn('t2', 5000),
    end({ id: 'm2', ...assistant, text: 'again', turnId: 't2' }),
    { type: 'turn.completed', turnId: 't2', status: 'completed', completedAt: 6000 },
  ],
}

describe('the mirror and the classic reducer', () => {
  for (const [name, events] of Object.entries(LOGS)) {
    it(`agree on ${name}`, () => {
      const entries: Entry[] = events.map((event, index) => ({ seq: index + 1, event }))
      const theirs = threadItems(reduceEventLog(emptyThread, entries))
      const mirror = new ChatMirror({
        cwd: '',
        setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
      })
      mirror.replay(entries)
      const ours = new Map(mirror.history().items.map((row) => [row.id, row]))

      for (const one of theirs) {
        const row = ours.get(one.id)
        if (one.type === 'message' && one.role === 'assistant') {
          expect(row, one.id).toMatchObject({ kind: 'text', text: one.text ?? '' })
        } else if (one.type === 'message') {
          expect(row, one.id).toMatchObject({ kind: 'user', parts: [{ text: one.text ?? '' }] })
        } else if (one.type === 'command') {
          expect(row, one.id).toMatchObject({ kind: 'tool', tool: 'run' })
          const output = (one.text ?? '').trim()
          if (output) expect(row).toMatchObject({ output })
        }
      }
      // And nothing the reducer doesn't have, beside the rows for turns' ends.
      const extra = [...ours.keys()].filter(
        (id) => !id.startsWith('turn:') && !theirs.some((one) => one.id === id),
      )
      expect(extra).toEqual([])
    })
  }

  it('agree live, event by event', () => {
    const events = LOGS['a streamed answer']!
    const mirror = new ChatMirror({
      cwd: '',
      setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
    })
    let state = emptyThread
    for (const [index, event] of events.entries()) {
      state = reduceEventLog(state, [{ seq: index + 1, event }])
      mirror.apply(event, index + 1)
      const text = threadItems(state).find((one) => one.id === 'm1')?.text
      const row = mirror.history().items.find((one) => one.id === 'm1')
      if (text !== undefined) expect(row).toMatchObject({ text })
    }
  })
})
