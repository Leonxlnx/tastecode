import { describe, expect, it } from 'vitest'
import { askLost, composerNote } from './composerNote'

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

  // S03-09: Ask first on an agent that can't ask silently showed Auto-approve.
  it('says the agent cannot ask first, below every other note', () => {
    expect(composerNote({ ...ready, cantAsk: true })).toBe('cant-ask')
    expect(composerNote({ ...ready, cantAsk: true, example: true })).toBe('example')
    expect(composerNote({ ...ready, cantAsk: true, agent: false })).toBe('cant-run')
    expect(composerNote({ ...ready, cantAsk: true, switchFailed: true })).toBe('switch-failed')
  })
})

describe('an agent this build does not offer', () => {
  // QA round 10, bug 4.
  it('says so when no agent of the build is named for the model', () => {
    expect(composerNote({ ...ready, agent: false, runner: false, notInBuild: true })).toBe(
      'not-in-build',
    )
    expect(
      composerNote({ ...ready, agent: false, runner: false, notInBuild: true, switchFailed: true }),
    ).toBe('switch-failed')
  })
})

describe('askLost', () => {
  it('is true only when Ask first was chosen and the chat runs in another mode', () => {
    expect(askLost('ask', 'auto', false)).toBe(true)
    expect(askLost('ask', 'ask', false)).toBe(false)
    expect(askLost('auto', 'auto', false)).toBe(false)
    expect(askLost('full', 'auto', false)).toBe(false)
  })

  it('says nothing while the chip shows Plan', () => {
    expect(askLost('ask', 'auto', true)).toBe(false)
  })
})
