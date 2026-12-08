// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DomainEvent } from '@harness/contracts'
import { TestTransport } from '../../../../ui/src/engine/lib/test-transport.js'
import { threadItems } from '../../../../ui/src/engine/lib/thread-store.js'
import { useChildTranscript } from './child-transcript.js'

const step = (index: number, status: 'started' | 'completed'): DomainEvent => ({
  type: status === 'started' ? 'item.started' : 'item.completed',
  item: {
    id: `tool-${index}`,
    turnId: 'turn',
    type: 'tool_call',
    status,
    text: '',
    createdAt: index,
  },
})
const message: DomainEvent = {
  type: 'item.started',
  item: {
    id: 'message',
    turnId: 'turn',
    type: 'message',
    role: 'assistant',
    status: 'started',
    text: '',
    createdAt: 0,
  },
}
const delta: DomainEvent = { type: 'item.delta', itemId: 'message', turnId: 'turn', textDelta: 'x' }
const approval: DomainEvent = {
  type: 'approval.requested',
  request: { id: 'approval', kind: 'command', createdAt: 1 },
}

/** Frames run only when the test says so, as in a window that is drawing. */
function fakeFrames() {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set((next += 1), callback)
    return next
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  return {
    get waiting() {
      return frames.size
    },
    run() {
      const due = [...frames.values()]
      frames.clear()
      for (const frame of due) frame(0)
    },
  }
}

async function open(resolver: ConstructorParameters<typeof TestTransport>[0] = () => ({})) {
  const transport = new TestTransport((method, params) =>
    method === 'thread.history' ? { events: [], running: true } : resolver!(method, params),
  )
  const hook = renderHook(() => useChildTranscript(transport, 'child'))
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  const store = hook.result.current.frameStore
  const structure = vi.fn()
  store.subscribeStructure(structure)
  let seq = 0
  const emit = (event: DomainEvent) =>
    transport.emit('subagent.event', {
      threadId: 'child',
      parentThreadId: 'parent',
      event,
      seq: (seq += 1),
    })
  return { transport, store, structure, emit }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a sub-agent transcript', () => {
  it('draws a burst of tool steps once per frame', async () => {
    const frames = fakeFrames()
    const { store, structure, emit } = await open()
    act(() => {
      for (let index = 0; index < 100; index += 1) {
        emit(step(index, 'started'))
        emit(step(index, 'completed'))
      }
    })
    expect(structure).not.toHaveBeenCalled()
    expect(frames.waiting).toBe(1)
    act(() => frames.run())
    expect(structure).toHaveBeenCalledOnce()
    expect(store.getStructureSnapshot().items).toHaveLength(100)
    expect(store.getStructureSnapshot().items.every((item) => item.status === 'completed')).toBe(
      true,
    )
  })

  it('shows an approval and the text streamed around it in the same frame, in order', async () => {
    const frames = fakeFrames()
    const { store, structure, emit } = await open()
    act(() => {
      emit(message)
      emit(delta)
      emit(approval)
      emit(delta)
    })
    expect(store.getSnapshot().items).toHaveLength(0)
    act(() => frames.run())
    expect(store.getSnapshot().approvals.map((request) => request.id)).toEqual(['approval'])
    expect(threadItems(store.getSnapshot())[0]?.text).toBe('xx')
    expect(structure).toHaveBeenCalledOnce()
  })

  it('draws events before the answer to a request sent after them', async () => {
    fakeFrames()
    const { transport, store, emit } = await open(() => ({ items: [], canSteer: false }))
    const answer = transport.request('thread.queue', { threadId: 'child' })
    act(() => emit(step(0, 'started')))
    expect(store.getStructureSnapshot().items).toHaveLength(0)
    await act(() => answer)
    expect(store.getStructureSnapshot().items).toHaveLength(1)
  })

  it('draws within 50 ms in a hidden window, which gets no frames', async () => {
    const frames = fakeFrames()
    const { structure, emit } = await open()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    act(() => {
      emit(step(0, 'started'))
      emit(step(0, 'completed'))
    })
    act(() => void vi.advanceTimersByTime(49))
    expect(structure).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(1))
    expect(structure).toHaveBeenCalledOnce()
    expect(frames.waiting).toBe(0)
    act(() => void vi.advanceTimersByTime(1_000))
    expect(structure).toHaveBeenCalledOnce()
  })
})
