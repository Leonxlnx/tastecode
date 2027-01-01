// @vitest-environment happy-dom
import type { ClientMessage, HostMessage, MemoriesState } from '@yolren/contracts'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const wire = vi.hoisted(() => ({
  sent: [] as unknown[],
  listen: undefined as ((message: unknown) => void) | undefined,
}))
vi.mock('../../host', () => ({
  host: {
    engine: {},
    on: (listener: (message: unknown) => void) => (wire.listen = listener),
    send: (message: unknown) => wire.sent.push(message),
  },
}))
const memories = await import('./memories')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const LIST = [
  { id: 1, text: 'Keep answers short.' },
  { id: 2, text: 'No em dashes.', project: 'E:/app' },
  { id: 3, text: 'Calm words.', project: 'E:/site' },
]
const tell = (state: Partial<MemoriesState>) =>
  act(() =>
    wire.listen!({
      type: 'memories.state',
      memories: { known: true, available: true, on: true, list: LIST, ...state },
    } satisfies HostMessage),
  )
const sent = () => (wire.sent as ClientMessage[]).filter(({ type }) => type !== 'memories.watch')

let seen: { held: number | null; two: string | undefined; leaving: number[] }
function Look() {
  const held = memories.useHeldIn('E:/app')
  const two = memories.useMemory(2)?.text
  const leaving = [...memories.useMemories().leaving]
  seen = { held, two, leaving }
  return null
}
let end: () => void
beforeEach(() => {
  vi.useFakeTimers()
  wire.sent.length = 0
  const root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Look)))
  end = () => act(() => root.unmount())
  tell({})
})
afterEach(() => {
  act(() => memories.finishRemoving())
  tell({ list: [] })
  end()
  vi.useRealTimers()
})

it('counts what holds in a chat: what is for every project, and for its own', () => {
  expect(seen.held).toBe(2)
  tell({ on: false })
  expect(seen.held).toBeNull()
})

it('takes a removed one out of sight at once, and tells the server when Undo is over', () => {
  act(() => memories.removeWithUndo(2, () => false))
  expect(seen).toEqual({ held: 1, two: undefined, leaving: [2] })
  expect(sent()).toEqual([])
  act(() => memories.undoRemoving(2))
  expect(seen).toEqual({ held: 2, two: 'No em dashes.', leaving: [] })
  act(() => vi.advanceTimersByTime(memories.UNDO_MS * 2))
  expect(sent()).toEqual([])

  act(() => memories.removeWithUndo(2, () => false))
  act(() => vi.advanceTimersByTime(memories.UNDO_MS))
  expect(sent()).toEqual([{ type: 'memories.remove', memory: 2 }])
  // Too late.
  act(() => memories.undoRemoving(2))
  expect(seen.two).toBeUndefined()
})

it('waits with it while someone is at its Undo, and not once the page is left', () => {
  act(() => memories.removeWithUndo(3, () => true))
  act(() => vi.advanceTimersByTime(memories.UNDO_MS + 5000))
  expect(sent()).toEqual([])
  act(() => memories.finishRemoving())
  expect(sent()).toEqual([{ type: 'memories.remove', memory: 3 }])
})

it('makes room before it keeps a new one', () => {
  act(() => memories.removeWithUndo(3, () => false))
  act(() => memories.saveMemory({ text: 'Use pnpm.', project: 'E:/site' }))
  expect(sent()).toEqual([
    { type: 'memories.remove', memory: 3 },
    { type: 'memories.save', memory: { text: 'Use pnpm.', project: 'E:/site' } },
  ])
})

it('shows one again that the server could not remove', () => {
  act(() => memories.removeWithUndo(2, () => false))
  act(() => memories.finishRemoving())
  tell({ failed: { what: 'remove', id: 2, why: 'The database is busy.' } })
  expect(seen.two).toBe('No em dashes.')
  expect(seen.leaving).not.toContain(2)
})

it('leads to a project once', () => {
  expect(memories.takeMemoryAsked()).toBeUndefined()
  act(() => memories.showMemoryOf('E:/app'))
  expect(memories.takeMemoryAsked()?.project).toBe('E:/app')
  expect(memories.takeMemoryAsked()).toBeUndefined()
})

it('leaves one alone that is removed again after that failed, whatever else is told', () => {
  const failed = { what: 'remove' as const, id: 2, why: 'The database is busy.' }
  act(() => memories.removeWithUndo(2, () => false))
  act(() => memories.finishRemoving())
  tell({ failed })
  act(() => memories.removeWithUndo(2, () => false))
  // Another window kept one meanwhile: what failed last is still said with it.
  tell({ failed, list: [...LIST, { id: 4, text: 'Use pnpm.' }] })
  expect(seen.two).toBeUndefined()
  act(() => memories.undoRemoving(2))
  expect(seen.two).toBe('No em dashes.')
})

it('ends no Undo but that of what would stand beside the one it keeps', () => {
  act(() => memories.removeWithUndo(3, () => false))
  act(() => memories.saveMemory({ id: 2, text: 'No dashes.', project: 'E:/app' }))
  act(() => memories.saveMemory({ text: 'Use pnpm.', project: 'E:/app' }))
  act(() => memories.undoRemoving(3))
  expect(sent().map(({ type }) => type)).toEqual(['memories.save', 'memories.save'])
  expect(seen.leaving).not.toContain(3)
  // In one place two can't have the same words: the one that goes is gone first.
  act(() => memories.removeWithUndo(3, () => false))
  act(() => memories.saveMemory({ text: 'Calm words.', project: 'E:/site' }))
  expect(sent()[2]).toEqual({ type: 'memories.remove', memory: 3 })
})
