import { describe, expect, it } from 'vitest'
import { channels, methods } from './protocol.js'
import { ScheduleRuleSchema, ScheduleSchema, ScheduleSetupSchema } from './schedules.js'

const setup = {
  projectPath: 'C:\\work\\app',
  name: 'Morning review',
  prompt: 'Review the open pull requests.',
  provider: 'codex',
  approval: 'ask',
  rule: { kind: 'daily', time: '09:00' },
} as const

describe('schedule contracts', () => {
  it('accepts the three time rules and refuses malformed times', () => {
    expect(
      ScheduleRuleSchema.safeParse({ kind: 'once', date: '2026-12-18', time: '07:30' }).success,
    ).toBe(true)
    expect(ScheduleRuleSchema.safeParse({ kind: 'daily', time: '23:59' }).success).toBe(true)
    expect(
      ScheduleRuleSchema.safeParse({ kind: 'weekdays', days: [1, 3, 5], time: '00:00' }).success,
    ).toBe(true)
    expect(ScheduleRuleSchema.safeParse({ kind: 'daily', time: '24:00' }).success).toBe(false)
    expect(ScheduleRuleSchema.safeParse({ kind: 'daily', time: '9:00' }).success).toBe(false)
    expect(
      ScheduleRuleSchema.safeParse({ kind: 'once', date: '2026-13-01', time: '07:30' }).success,
    ).toBe(false)
    expect(
      ScheduleRuleSchema.safeParse({ kind: 'weekdays', days: [], time: '09:00' }).success,
    ).toBe(false)
    expect(
      ScheduleRuleSchema.safeParse({ kind: 'weekdays', days: [1, 1], time: '09:00' }).success,
    ).toBe(false)
    expect(
      ScheduleRuleSchema.safeParse({ kind: 'weekdays', days: [7], time: '09:00' }).success,
    ).toBe(false)
  })

  it('needs a connection exactly for the api provider', () => {
    expect(ScheduleSetupSchema.safeParse(setup).success).toBe(true)
    expect(ScheduleSetupSchema.safeParse({ ...setup, provider: 'api' }).success).toBe(false)
    expect(
      ScheduleSetupSchema.safeParse({ ...setup, provider: 'api', connectionId: 'local-llm' })
        .success,
    ).toBe(true)
    expect(ScheduleSetupSchema.safeParse({ ...setup, connectionId: 'local-llm' }).success).toBe(
      false,
    )
  })

  it('refuses an empty name or prompt', () => {
    expect(ScheduleSetupSchema.safeParse({ ...setup, name: '  ' }).success).toBe(false)
    expect(ScheduleSetupSchema.safeParse({ ...setup, prompt: '' }).success).toBe(false)
  })

  it('carries the next and the last run of a schedule', () => {
    const schedule = {
      ...setup,
      id: 's1',
      paused: false,
      createdAt: 1,
      nextRunAt: 2,
      lastRun: { outcome: 'skipped', dueAt: 1, at: 1, reason: 'late' },
    }
    expect(ScheduleSchema.parse(schedule)).toEqual(schedule)
    expect(
      ScheduleSchema.safeParse({
        ...schedule,
        lastRun: { outcome: 'started', dueAt: 1, at: 1, threadId: 't1' },
      }).success,
    ).toBe(true)
    const over = { outcome: 'started', dueAt: 1, at: 1, threadId: 't1', over: true }
    expect(ScheduleSchema.parse({ ...schedule, lastRun: over }).lastRun).toEqual(over)
    expect(
      ScheduleSchema.safeParse({ ...schedule, lastRun: { outcome: 'started', dueAt: 1, at: 1 } })
        .success,
    ).toBe(false)
  })

  it('declares the methods and the change push', () => {
    expect(
      methods['schedules.save'].params.safeParse({ setup, confirmFullAccess: true }).success,
    ).toBe(true)
    for (const method of [
      'schedules.list',
      'schedules.save',
      'schedules.setPaused',
      'schedules.remove',
      'schedules.runNow',
    ] as const) {
      expect(methods[method]).toBeDefined()
    }
    expect(channels['schedules.changed'].safeParse({ schedules: [] }).success).toBe(true)
  })
})
