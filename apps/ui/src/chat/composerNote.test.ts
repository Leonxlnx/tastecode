import { describe, expect, it } from 'vitest'
import { composerNote } from './composerNote'

const ready = { agent: true, runner: true, example: false, switchFailed: false }

describe('composerNote', () => {
  it('says nothing when the box can send and nothing failed', () => {
    expect(composerNote(ready)).toBeNull()
  })

  it('says why the model cannot run once its agent is named', () => {
    expect(composerNote({ ...ready, agent: false })).toBe('cant-run')
    expect(composerNote({ ...ready, agent: false, runner: false })).toBeNull()
  })

  it('names an example project', () => {
    expect(composerNote({ ...ready, example: true })).toBe('example')
  })

  it("shows git's reason for a refused branch switch when the box can send", () => {
    expect(composerNote({ ...ready, switchFailed: true })).toBe('switch-failed')
  })

  // QA round 3, bug 34: signed out, a refused branch switch showed no reason at all.
  it("shows git's reason for a refused branch switch over the other notes", () => {
    expect(composerNote({ ...ready, agent: false, switchFailed: true })).toBe('switch-failed')
    expect(composerNote({ ...ready, agent: false, runner: false, switchFailed: true })).toBe(
      'switch-failed',
    )
    expect(composerNote({ ...ready, example: true, switchFailed: true })).toBe('switch-failed')
  })
})
