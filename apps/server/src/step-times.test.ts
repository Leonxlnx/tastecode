import type { DomainEvent, Item } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { StepTimes } from './step-times.js'

let now = 0
const times = () => {
  now = 1_000
  return new StepTimes(() => now)
}
const step = (id: string, status: Item['status'], more: Partial<Item> = {}): DomainEvent => ({
  type: status === 'started' ? 'item.started' : 'item.completed',
  item: { id, turnId: 't1', type: 'command', command: 'pnpm test', status, createdAt: 1, ...more },
})
const ask = (id: string): DomainEvent => ({
  type: 'approval.requested',
  request: { id, kind: 'command', command: 'pnpm test', createdAt: 1 },
})
const took = (event: DomainEvent) =>
  event.type === 'item.completed' ? event.item.durationMs : undefined

describe('how long a step took', () => {
  it('is said on a finished step, from its first start on', () => {
    const chat = times()
    chat.timed('a', step('s1', 'started', { command: '' }))
    now += 2_000
    // Its command arrived: the same step, told again.
    chat.timed('a', step('s1', 'started'))
    now += 5_000
    expect(took(chat.timed('a', step('s1', 'completed')))).toBe(7_000)
    chat.timed('a', step('s2', 'started'))
    now += 100
    expect(took(chat.timed('a', step('s2', 'failed')))).toBe(100)
  })

  it('stays the same for an event that comes again because it could not be saved', () => {
    const chat = times()
    chat.timed('a', step('s1', 'started'))
    now += 2_000
    const end = step('s1', 'completed')
    chat.timed('a', end)
    now += 60_000
    expect(took(chat.timed('a', end))).toBe(2_000)
  })

  it('leaves out what the chat waited for the user', () => {
    const chat = times()
    chat.timed('a', step('s1', 'started'))
    chat.timed('a', step('s2', 'started'))
    now += 1_000
    chat.timed('a', ask('q1'))
    chat.timed('a', ask('q2'))
    now += 60_000
    chat.timed('a', { type: 'approval.resolved', id: 'q1' })
    now += 60_000
    // Finished while the other one still waits.
    expect(took(chat.timed('a', step('s2', 'completed')))).toBe(1_000)
    chat.timed('a', { type: 'approval.resolved', id: 'q2' })
    now += 3_000
    expect(took(chat.timed('a', step('s1', 'completed')))).toBe(4_000)
  })

  it('says when an approval was answered', () => {
    const chat = times()
    chat.timed('a', step('s1', 'started'))
    chat.timed('a', ask('q1'))
    now += 60_000
    const answer: DomainEvent = { type: 'approval.resolved', id: 'q1', by: 'mode', mode: 'auto' }
    expect(chat.timed('a', answer)).toEqual({ ...answer, resolvedAt: 61_000 })
    // One the server did not hear asked (it has started again since), too.
    expect(chat.timed('b', { type: 'approval.resolved', id: 'q2' })).toMatchObject({
      resolvedAt: 61_000,
    })
  })

  it('keeps what the agent says itself, and says nothing it does not know', () => {
    const chat = times()
    chat.timed('a', step('s1', 'started'))
    now += 9_000
    expect(took(chat.timed('a', step('s1', 'completed', { durationMs: 40 })))).toBe(40)
    expect(took(chat.timed('a', step('never-started', 'completed')))).toBeUndefined()
    chat.timed('a', step('s2', 'started'))
    // Another chat's step of the same name.
    expect(took(chat.timed('b', step('s2', 'completed')))).toBeUndefined()
    const words: DomainEvent = step('m1', 'completed', { type: 'message', role: 'assistant' })
    expect(chat.timed('a', words)).toBe(words)
  })

  it('starts each turn anew', () => {
    const chat = times()
    chat.timed('a', step('s1', 'started'))
    chat.timed('a', { type: 'turn.completed', turnId: 't1', status: 'completed' })
    now += 9_000
    expect(took(chat.timed('a', step('s1', 'completed')))).toBeUndefined()
  })
})
