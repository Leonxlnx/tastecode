import { describe, expect, it, vi } from 'vitest'
import { emptyThread, reduce, reduceDeltas, type ThreadState } from './thread-store.js'
import { ThreadFrameStore } from './thread-frame-store.js'

describe('ThreadFrameStore', () => {
  it('notifies subscribers only when the snapshot identity changes', () => {
    const store = new ThreadFrameStore(emptyThread)
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    const next = { ...emptyThread, itemVersion: 1 }

    store.publish(emptyThread)
    store.publish(next)
    store.publish(next)

    expect(store.getSnapshot()).toBe(next)
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
    store.publish({ ...next, itemVersion: 2 })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('routes text-only frames to the changed row without invalidating structure', () => {
    const item = {
      id: 'answer-1',
      turnId: 'turn-1',
      type: 'message' as const,
      role: 'assistant' as const,
      status: 'started' as const,
      text: '',
      createdAt: 1,
    }
    const initial = { ...emptyThread, items: [item], running: true }
    const store = new ThreadFrameStore(initial)
    const fullListener = vi.fn()
    const structureListener = vi.fn()
    const firstRowListener = vi.fn()
    const otherRowListener = vi.fn()
    store.subscribe(fullListener)
    store.subscribeStructure(structureListener)
    store.subscribeItems([0], firstRowListener)
    store.subscribeItems([1], otherRowListener)

    const live = {
      ...initial,
      liveItems: new Map([
        [
          0,
          {
            item: { ...item, text: 'Hello' },
            version: 1,
            textUpdate: { kind: 'append' as const, text: 'Hello' },
          },
        ],
      ]),
      itemVersion: 1,
    }
    store.publish(live)

    expect(store.getSnapshot()).toBe(live)
    expect(store.getStructureSnapshot()).toBe(initial)
    expect(fullListener).toHaveBeenCalledTimes(1)
    expect(firstRowListener).toHaveBeenCalledTimes(1)
    expect(otherRowListener).not.toHaveBeenCalled()
    expect(structureListener).not.toHaveBeenCalled()

    const completed = {
      ...live,
      items: [{ ...item, status: 'completed' as const, text: 'Hello' }],
      liveItems: new Map(),
      running: false,
    }
    store.publish(completed)

    expect(store.getStructureSnapshot()).toBe(completed)
    expect(firstRowListener).toHaveBeenCalledTimes(2)
    expect(structureListener).toHaveBeenCalledTimes(1)
  })

  it('routes several changed rows through one contiguous range subscription', () => {
    const items = Array.from({ length: 4 }, (_, index) => ({
      id: `item-${index}`,
      turnId: 'turn-1',
      type: 'tool_call' as const,
      status: 'started' as const,
      text: '',
      createdAt: index,
    }))
    const initial = { ...emptyThread, items, running: true }
    const store = new ThreadFrameStore(initial)
    const rangeListener = vi.fn()
    const outsideListener = vi.fn()
    const unsubscribe = store.subscribeItemRange(0, 2, rangeListener)
    store.subscribeItemRange(3, 3, outsideListener)

    store.publish({
      ...initial,
      liveItems: new Map(
        [0, 2].map((index) => [
          index,
          {
            item: { ...items[index]!, text: 'changed' },
            version: 1,
            textUpdate: { kind: 'append' as const, text: 'changed' },
          },
        ]),
      ),
      itemVersion: 1,
    })

    expect(rangeListener).toHaveBeenCalledTimes(1)
    expect(outsideListener).not.toHaveBeenCalled()
    unsubscribe()
    store.publish(initial)
    expect(rangeListener).toHaveBeenCalledTimes(1)
  })

  it('counts every publish, also one that changes nothing', () => {
    const store = new ThreadFrameStore(emptyThread)
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.publishes).toBe(0)
    store.publish(emptyThread)
    expect(store.publishes).toBe(1)
    expect(listener).not.toHaveBeenCalled()
    store.publish({ ...emptyThread, running: true })
    expect(store.publishes).toBe(2)
    expect(listener).toHaveBeenCalledOnce()
  })

  it('draws a reasoning row’s first words as structure and its later words as text', () => {
    const turnId = 'turn-1'
    let state: ThreadState = [
      {
        type: 'turn.started' as const,
        turn: { id: turnId, threadId: 'thread-1', status: 'running' as const, createdAt: 1 },
      },
      {
        type: 'item.started' as const,
        item: {
          id: 'think',
          turnId,
          type: 'reasoning' as const,
          status: 'started' as const,
          createdAt: 2,
        },
      },
    ].reduce(reduce, emptyThread)
    const store = new ThreadFrameStore(state)
    const structure = vi.fn()
    const row = vi.fn()
    store.subscribeStructure(structure)
    store.subscribeItems([0], row)
    const words = (textDelta: string) => {
      state = reduceDeltas(state, [{ type: 'item.delta', turnId, itemId: 'think', textDelta }])
      store.publish(state)
    }

    words('Reading')
    expect(structure).toHaveBeenCalledOnce()

    for (let frame = 0; frame < 100; frame += 1) words(' more')
    expect(structure).toHaveBeenCalledOnce()
    expect(row).toHaveBeenCalledTimes(100)
    expect(store.getStructureSnapshot().items[0]?.text).toBe('Reading')
    expect(store.getSnapshot().liveItems.get(0)?.item.text).toBe(`Reading${' more'.repeat(100)}`)
  })
})
