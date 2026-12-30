import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DomainEvent } from '@harness/contracts'
import { importedEvents } from './provider-history.js'
import { Store } from './store.js'

const THREAD = 'external:codex:long'
const stores: Store[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

const turnEvents = (id: string, at: number, text: string, failed = false): DomainEvent[] => [
  { type: 'turn.started', turn: { id, threadId: 'long', status: 'running', createdAt: at } },
  {
    type: 'item.completed',
    item: {
      id: `${id}-step`,
      turnId: id,
      type: 'command',
      status: 'completed',
      text,
      createdAt: at,
    },
  },
  { type: 'turn.completed', turnId: id, status: failed ? 'failed' : 'completed' },
]

/** A chat of ten turns with a step of a thousand characters each. */
function longChat(failed?: string): Store {
  const store = new Store(':memory:')
  stores.push(store)
  store.addProject('/repo')
  store.addThread({ id: THREAD, projectPath: '/repo', provider: 'codex', title: 'Long' })
  const events = Array.from({ length: 10 }, (_, at) =>
    turnEvents(`t${at}`, 1000 * (at + 1), 'x'.repeat(1000), failed === `t${at}`),
  ).flat()
  store.mergeProviderHistory(THREAD, 'r1', importedEvents(events, THREAD, []))
  return store
}
const started = (rows: Array<{ event: DomainEvent }>) =>
  rows.flatMap(({ event }) => (event.type === 'turn.started' ? [event.turn.id] : []))

describe('a chat too long to hold at once', () => {
  it('names the row its newest whole turns begin after', () => {
    const store = longChat()
    expect(store.historyWithin(THREAD, 0, 1_000_000)).toBe(0)
    const after = store.historyWithin(THREAD, 0, 5_000)
    const rows = store.history(THREAD, after)
    expect(rows[0]?.event.type).toBe('turn.started')
    expect(started(rows)).toEqual(['import:t7', 'import:t8', 'import:t9'])
    // Rows a reader already has do not count.
    const last = store.lastSeq(THREAD)
    expect(store.historyWithin(THREAD, last - 1, 5_000)).toBe(last - 1)
  })

  it('gives one turn, or the newest one, without the others', () => {
    const store = longChat()
    expect(store.turnHistory(THREAD, 'import:t4').map(({ event }) => event)).toEqual(
      store
        .history(THREAD)
        .slice(4 * 3, 5 * 3)
        .map(({ event }) => event),
    )
    expect(started(store.newestTurnHistory(THREAD))).toEqual(['import:t9'])
  })

  it('looks at no more rows than it takes to find one', () => {
    const store = longChat()
    const test = vi.fn((event: DomainEvent) => event.type === 'item.completed')
    expect(store.someEvent(THREAD, test)).toBe(true)
    expect(test).toHaveBeenCalledTimes(2)
    expect(store.someEvent(THREAD, () => false)).toBe(false)
  })

  it('knows how the chat stands in the list as a look at all chats does', () => {
    const store = longChat('t9')
    expect(store.inboxProjection(THREAD)).toEqual({ last: 'failed' })
    expect(store.inboxProjection(THREAD)).toEqual(store.inboxProjections().get(THREAD))
    expect(longChat('t3').inboxProjection(THREAD)).toBeUndefined()
  })
})
