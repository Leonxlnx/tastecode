import { describe, it, expect } from 'vitest'
import type { Schedule } from '@harness/contracts'
import { ruleFor, scheduleSave, selectionId, type Selection } from './schedules'
import { scheduleView } from '../view/schedules'

const old: Schedule = {
  id: 'one',
  name: 'Morning',
  prompt: 'Read changes',
  provider: 'codex',
  model: 'kept',
  accountId: 'team',
  serviceTier: 'priority',
  effort: 'high',
  projectPath: 'folder',
  approval: 'ask',
  paused: false,
  createdAt: 1,
  rule: { kind: 'weekdays', time: '09:00', days: [1, 3, 5] },
  steps: [
    {
      name: 'Review',
      prompt: 'Review it',
      ask: true,
      provider: 'api',
      connectionId: 'remote',
      model: 'm',
      effort: 'low',
    },
  ],
}
const choice: Selection = {
  provider: 'api',
  connectionId: 'local',
  model: 'model',
  access: ['ask', 'full'],
}
const options = new Map([[selectionId(choice), choice]])
describe('schedule rules', () => {
  it('names the saved account and step without changing the saved selection', () => {
    const scheduled = scheduleView(old, [
      {
        provider: 'codex',
        name: 'Personal',
        status: 'ready',
        models: [{ id: 'kept', displayName: 'Wrong' }],
      },
      {
        provider: 'codex',
        accountId: 'team',
        name: 'Team',
        status: 'ready',
        models: [{ id: 'kept', displayName: 'Atlas' }],
      },
      {
        provider: 'api',
        connectionId: 'remote',
        name: 'Cloud',
        status: 'ready',
        models: [{ id: 'm', displayName: 'Swift' }],
      },
    ])
    expect(scheduled.modelLabel).toBe('Atlas · Team')
    expect(scheduled.steps[0]?.modelLabel).toBe('Swift · Cloud')
    expect(scheduled.choice).toBe(selectionId(old))
    expect(scheduleView({ ...old, model: 'retired-model' }).modelLabel).toBe(
      'Retired Model · Codex (unavailable)',
    )
  })
  it('preserves floating clock readings even on daylight saving boundaries', () => {
    for (const date of ['2028-02-29', '2026-03-29', '2026-10-25']) {
      const draft = { kind: 'once', date, time: '02:30' }
      expect(ruleFor(draft)).toEqual(draft)
    }
    expect(ruleFor({ kind: 'daily', time: '00:00', date: 'invalid' })).toEqual({
      kind: 'daily',
      time: '00:00',
    })
    expect(ruleFor({ kind: 'webhook', days: [], time: '25:00' })).toEqual({ kind: 'webhook' })
    expect(ruleFor({ kind: 'weekdays', days: [0, 6], time: '23:59' })).toEqual({
      kind: 'weekdays',
      days: [0, 6],
      time: '23:59',
    })
  })
  it('rejects invalid local dates, clocks and weekdays', () => {
    for (const date of ['2026-02-29', '2026-06-31', '2026-01-00', '01/02/2026'])
      expect(() => ruleFor({ kind: 'once', time: '01:00', date })).toThrow()
    for (const time of ['1:00', '24:00', '09:60', false])
      expect(() => ruleFor({ kind: 'daily', time })).toThrow()
    for (const days of [[], [1, 1], [7], ['1'], [-1], [0.2]])
      expect(() => ruleFor({ kind: 'weekdays', days, time: '01:00' })).toThrow()
  })
  it('round-trips an unavailable model and every hidden setting without run metadata', () => {
    const draft = scheduleView(old)
    const result = scheduleSave(draft, new Map(), old)
    const { id, createdAt: _createdAt, paused: _paused, ...setup } = old
    expect(JSON.parse(JSON.stringify(result))).toEqual({ id, setup })
    expect(draft.detail).toContain('Mon, Wed, Fri at 09:00 on your computer')
  })
  it('removes a step prompt gate explicitly and drops old account, tier and effort when changing model', () => {
    const draft = scheduleView(old)
    draft.steps[0]!.ask = false
    const { setup } = scheduleSave({ ...draft, choice: selectionId(choice) }, options, old)
    expect(setup.steps?.[0]).toMatchObject({ effort: 'low', ask: undefined })
    expect(setup.connectionId).toBe('local')
    expect([setup.accountId, setup.effort, setup.serviceTier]).toEqual([
      undefined,
      undefined,
      undefined,
    ])
  })
  it('requires fresh full permission and rejects stale choices and incomplete steps', () => {
    const input = { ...scheduleView(old), choice: selectionId(choice), approval: 'full', steps: [] }
    for (const confirmFullAccess of [false, undefined, 'true', 1])
      expect(() => scheduleSave({ ...input, confirmFullAccess }, options)).toThrow(/full access/)
    const draft = { ...input, confirmFullAccess: true }
    expect(scheduleSave(draft, options)).toMatchObject({
      confirmFullAccess: true,
      setup: { approval: 'full', provider: 'api', connectionId: 'local' },
    })
    expect(() => scheduleSave(draft, new Map())).toThrow()
    expect(() => scheduleSave({ ...draft, steps: [{ name: ' ', prompt: 'x' }] }, options)).toThrow()
    expect(() =>
      scheduleSave(
        { ...draft, steps: Array(10).fill({ choice: '', name: 'x', prompt: 'x', ask: false }) },
        options,
      ),
    ).toThrow()
  })
  it('labels skips and manual runs in the phone zone without moving the rule', () => {
    const skip = scheduleView({
      ...old,
      nextRunAt: Date.UTC(2026, 1, 1),
      lastRun: { outcome: 'skipped', reason: 'limit', dueAt: 1, at: 1 },
    })
    expect(skip.detail).toMatch(/Next run.*\nSkipped .*at its limit/)
    expect(skip.detail).toContain('09:00 on your computer')
    expect(
      scheduleView({
        ...old,
        lastRun: { outcome: 'started', at: 10, dueAt: 1, threadId: 't', manual: true },
      }).detail,
    ).toContain('by hand')
  })
})
