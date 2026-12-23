import type { DomainEvent } from '@harness/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NotSavedError, UnsavedEvents } from './unsaved-events.js'

const full = () =>
  new NotSavedError(Object.assign(new Error('database or disk is full'), { errcode: 13 }))
const ended = (turnId: string): DomainEvent => ({
  type: 'turn.completed',
  turnId,
  status: 'completed',
})
const text = (textDelta: string): DomainEvent => ({
  type: 'item.delta',
  turnId: 'turn',
  itemId: 'item',
  textDelta,
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup() {
  const saved: Array<[string, DomainEvent]> = []
  const state = { problem: undefined as (() => Error) | undefined }
  const logs: string[] = []
  const events = new UnsavedEvents({
    write: (threadId, event) => {
      if (state.problem && threadId === 'a') throw state.problem()
      saved.push([threadId, event])
    },
    onLog: (message) => logs.push(message),
  })
  return { events, saved, state, logs }
}

it('keeps the events of a chat in order until they can be saved, and holds up no other chat', () => {
  const { events, saved, state } = setup()
  state.problem = full
  events.write('a', ended('one'))
  events.write('a', text('two '))
  events.write('a', text('three'))
  events.write('b', ended('other'))
  vi.advanceTimersByTime(3_000)
  expect(saved).toEqual([['b', ended('other')]])
  state.problem = undefined
  events.write('a', ended('four'))
  expect(saved).toHaveLength(1)
  vi.advanceTimersByTime(1_000)
  expect(saved.slice(1)).toEqual([
    ['a', ended('one')],
    ['a', text('two three')],
    ['a', ended('four')],
  ])
  expect(vi.getTimerCount()).toBe(0)
})

it('saves what an event sets off right behind it', () => {
  const { saved } = setup()
  let broken = true
  const events: UnsavedEvents = new UnsavedEvents({
    write: (threadId, event) => {
      if (broken) throw full()
      saved.push([threadId, event])
      if (event.type === 'turn.completed' && event.turnId === 'one')
        events.run(threadId, () => {
          throw full()
        })
    },
    onLog: () => {},
  })
  events.write('a', ended('one'))
  events.write('a', ended('two'))
  broken = false
  vi.advanceTimersByTime(1_000)
  // Its own follow-up is not saved yet, so what came later still waits.
  expect(saved).toEqual([['a', ended('one')]])
  events.discard('a')
  expect(vi.getTimerCount()).toBe(0)
})

it('gives up on a row the database refuses, so that the chat goes on', () => {
  const { events, saved, state, logs } = setup()
  state.problem = () => new NotSavedError(new Error('constraint failed'))
  events.write('a', ended('one'))
  vi.advanceTimersByTime(3_000)
  events.write('a', ended('two'))
  vi.advanceTimersByTime(1_000)
  state.problem = undefined
  vi.advanceTimersByTime(1_000)
  expect(saved).toEqual([['a', ended('two')]])
  expect(logs.filter((line) => line.includes('cannot be saved'))).toHaveLength(1)
})

it('never ends a session for a full disk, but hands on any other failure of a saved event', () => {
  const { events, state } = setup()
  state.problem = () => Object.assign(new Error('database or disk is full'), { errcode: 13 })
  events.write('a', ended('one'))
  state.problem = () => new Error('listener failed')
  expect(() => events.write('a', ended('two'))).toThrow('listener failed')
  expect(vi.getTimerCount()).toBe(0)
})
