import type { DomainEvent } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { AppAskRefusedError, AppAsks } from './app-asks.js'

function fixture() {
  const events: Array<{ threadId: string; event: DomainEvent }> = []
  return { events, asks: new AppAsks((threadId, event) => events.push({ threadId, event })) }
}

describe('questions the app asks for itself', () => {
  it('may be allowed only at the computer, and declined from anywhere', async () => {
    const { asks, events } = fixture()
    const first = asks.ask('chat', 'Save a schedule?')
    expect(events[0]).toMatchObject({
      threadId: 'chat',
      event: { type: 'approval.requested', request: { id: first.id, reason: 'Save a schedule?' } },
    })
    for (const client of ['phone', 'unknown'] as const)
      expect(() => asks.answer('chat', first.id, 'approve', client)).toThrow(AppAskRefusedError)
    expect(events).toHaveLength(1)
    expect(asks.answer('chat', first.id, 'approve', 'desktop')).toBe(true)
    await expect(first.answered).resolves.toBe(true)
    expect(events[1]?.event).toEqual({ type: 'approval.resolved', id: first.id })

    const second = asks.ask('chat', 'Again?')
    expect(asks.answer('chat', second.id, 'deny', 'phone')).toBe(true)
    await expect(second.answered).resolves.toBe(false)
  })

  it('are taken back with their chat, and leave other approvals to its agent', async () => {
    const { asks, events } = fixture()
    const mine = asks.ask('chat', 'One?')
    const other = asks.ask('other', 'Two?')
    asks.withdrawAll('chat')
    await expect(mine.answered).resolves.toBe(false)
    expect(events.filter(({ event }) => event.type === 'approval.resolved')).toHaveLength(1)
    // A late answer goes nowhere, and one for another chat's question changes nothing.
    expect(asks.answer('chat', mine.id, 'approve', 'desktop')).toBe(true)
    expect(asks.answer('chat', other.id, 'approve', 'desktop')).toBe(true)
    expect(events.filter(({ event }) => event.type === 'approval.resolved')).toHaveLength(1)
    expect(asks.answer('chat', 'agent-approval', 'approve', 'desktop')).toBe(false)
  })
})
