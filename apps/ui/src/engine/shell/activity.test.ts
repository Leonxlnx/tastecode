import { describe, expect, it } from 'vitest'
import type { Live } from '../chat/summary'
import { activityField, activityOf } from './activity'

const live = (change: Partial<Live> = {}): Live => ({
  running: false,
  starting: false,
  stopping: false,
  failed: false,
  approvals: new Set(),
  inputs: new Set(),
  ...change,
})

describe('activityOf', () => {
  it('says starting while a message of yours is on its way', () => {
    expect(activityOf({ status: 'idle', running: false }, live({ starting: true }))).toBe(
      'starting',
    )
    expect(
      activityOf({ status: 'idle', running: false }, live({ starting: true, running: true })),
    ).toBe('working')
    // Stop pressed for it: at rest at once.
    expect(
      activityOf({ status: 'idle', running: false }, live({ running: true, stopping: true })),
    ).toBeUndefined()
  })

  it('takes the server’s sidebar status as it is', () => {
    for (const status of ['starting', 'working', 'queued', 'approval', 'input', 'failed'] as const)
      expect(activityOf({ status, running: false }, undefined)).toBe(status)
  })

  it('says nothing for a chat at rest', () => {
    expect(activityOf({ status: 'ready', running: false }, undefined)).toBeUndefined()
    expect(activityOf({ status: 'idle', running: false }, undefined)).toBeUndefined()
    expect(activityOf({ running: false }, undefined)).toBeUndefined()
  })

  it('falls back on the turn flag when the server has no status', () => {
    expect(activityOf({ running: true }, undefined)).toBe('working')
    expect(activityOf({ running: false, runningElsewhere: true }, undefined)).toBe('working')
  })

  it('believes what happened since the list was read, what waits for you first', () => {
    const session = { status: 'idle' as const, running: false }
    expect(activityOf(session, live({ running: true }))).toBe('working')
    expect(activityOf(session, live({ running: true, approvals: new Set(['a']) }))).toBe('approval')
    expect(activityOf(session, live({ running: true, inputs: new Set(['q']) }))).toBe('input')
    expect(activityOf(session, live({ approvals: new Set(['a']), inputs: new Set(['q']) }))).toBe(
      'approval',
    )
    expect(activityOf(session, live({ failed: true }))).toBe('failed')
    expect(activityOf({ status: 'working', running: true }, live())).toBeUndefined()
  })

  it('adds no field for a chat at rest', () => {
    expect(activityField({ status: 'idle', running: false }, undefined)).toEqual({})
    expect(activityField({ status: 'queued', running: false }, undefined)).toEqual({
      activity: 'queued',
    })
  })
})
