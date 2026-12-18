import { describe, expect, it } from 'vitest'
import { CapabilitiesSchema, DomainEventSchema, PlanModeSchema } from './domain.js'
import { methods, QueuedTurnSchema } from './protocol.js'

const capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: true,
  images: false,
}

describe('plan mode', () => {
  it('names the two ways an engine can plan', () => {
    expect(PlanModeSchema.options).toEqual(['native', 'instructed'])
  })

  it('is a capability an engine may declare, and absent when it cannot plan', () => {
    expect(CapabilitiesSchema.parse({ ...capabilities, plan: 'native' }).plan).toBe('native')
    expect(CapabilitiesSchema.parse({ ...capabilities, plan: 'instructed' }).plan).toBe(
      'instructed',
    )
    expect(CapabilitiesSchema.parse(capabilities).plan).toBeUndefined()
    expect(CapabilitiesSchema.safeParse({ ...capabilities, plan: true }).success).toBe(false)
  })

  it('asks for a plan turn on thread.sendTurn and keeps old requests valid', () => {
    expect(
      methods['thread.sendTurn'].params.parse({ threadId: 'th1', text: 'Plan it', plan: true }),
    ).toEqual({ threadId: 'th1', text: 'Plan it', plan: true })
    expect(methods['thread.sendTurn'].params.parse({ threadId: 'th1', text: 'go' })).toEqual({
      threadId: 'th1',
      text: 'go',
    })
    expect(
      methods['thread.sendTurn'].params.safeParse({ threadId: 'th1', text: 'x', plan: 'yes' })
        .success,
    ).toBe(false)
  })

  it('marks a queued prompt that goes as a plan turn', () => {
    const queued = { id: 'q1', text: 'Plan it', attachments: [], createdAt: 1 }
    expect(QueuedTurnSchema.parse({ ...queued, plan: true }).plan).toBe(true)
    expect(QueuedTurnSchema.parse(queued).plan).toBeUndefined()
  })

  it('marks the turn that planned on turn.started, and old turns parse unchanged', () => {
    const turn = { id: 't1', threadId: 'th1', status: 'running', createdAt: 1 }
    expect(
      DomainEventSchema.parse({ type: 'turn.started', turn: { ...turn, plan: 'instructed' } }),
    ).toEqual({ type: 'turn.started', turn: { ...turn, plan: 'instructed' } })
    expect(DomainEventSchema.parse({ type: 'turn.started', turn })).toEqual({
      type: 'turn.started',
      turn,
    })
    expect(
      DomainEventSchema.safeParse({ type: 'turn.started', turn: { ...turn, plan: 'other' } })
        .success,
    ).toBe(false)
  })
})
