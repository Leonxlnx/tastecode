import type { ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import {
  cutOff,
  doingNow,
  KEEP_LINES,
  lastLines,
  runningCommands,
  stepOf,
  type Step,
} from './taskSteps'

const run = (id: string, more: object = {}): ChatItem =>
  ({
    id,
    kind: 'tool',
    tool: 'run',
    name: 'shell',
    title: 'Run',
    state: 'running',
    at: 0,
    ...more,
  }) as ChatItem
const said = (id: string, queued?: boolean): ChatItem => ({
  id,
  kind: 'user',
  at: 0,
  parts: [{ text: 'go' }],
  ...(queued ? { queued } : {}),
})

const turn = (id: string, state: 'done' | 'stopped'): ChatItem => ({
  id,
  kind: 'turn',
  state,
  ms: 1,
  files: [],
})

describe('what a chat’s steps know of its tasks', () => {
  it('finds the commands of the turn under way that run for a while', () => {
    const items = [
      run('before'),
      turn('t1', 'done'),
      said('u1'),
      run('server'),
      // Sent to the agent meanwhile: the turn goes on.
      said('steer'),
      { id: 'text', kind: 'text', text: 'Now the tests.' } as ChatItem,
      run('done', { state: 'done' }),
      run('read', { tool: 'read' }),
      run('helper', { parent: 'agent' }),
      run('young', { at: 55_000 }),
      run('tests'),
      said('u2', true),
    ]
    expect(runningCommands(items, 60_000).map((one) => one.id)).toEqual(['tests', 'server'])
  })

  it('knows a task by its step, or by the step that says it left it running', () => {
    const left = run('call1', {
      state: 'done',
      output: 'Command running in background with ID: b1. Output is being written to: b1.output',
    })
    const items = [left, run('b12', { output: 'b1' }), run('own')]
    expect(stepOf(items, 'own')?.id).toBe('own')
    // One that was asked first keeps the ask's row and names its own step beside it.
    expect(stepOf([run('ask:1', { step: 'own' })], 'own')?.id).toBe('ask:1')
    expect(stepOf(items, 'b1')?.id).toBe('call1')
    expect(stepOf(items, 'b')).toBeUndefined()
    // What was read for that name before is not read again; the step itself is always found.
    expect(stepOf(items, 'b1', 1)).toBeUndefined()
    expect(stepOf(items, 'call1', 3)?.id).toBe('call1')
  })

  it('tells a step cut off with its turn from one that ended by itself', () => {
    const [ended, failed] = [run('a', { state: 'done' }), run('b', { state: 'failed' })] as Step[]
    const stopped = turn('t', 'stopped')
    expect(cutOff([ended!, stopped], ended!)).toBe(true)
    // The turn before was stopped, not the one it is in (an agent that names no length).
    expect(cutOff([stopped, ended!], ended!)).toBe(false)
    expect(cutOff([ended!, turn('t', 'done')], ended!)).toBe(false)
    // Still open as its turn ended, the chat has it as failed, with no code and no reason.
    expect(cutOff([failed!, turn('t', 'done')], failed!)).toBe(true)
    const why = { ...failed!, why: 'no such file' }
    expect(cutOff([why, turn('t', 'done')], why)).toBe(false)
  })

  it('keeps the last lines, and says the last one that has words', () => {
    const lines = lastLines(`${Array.from({ length: 90 }, (_, n) => `line ${n}`).join('\n')}\n\n`)
    expect(lines).toHaveLength(KEEP_LINES)
    expect(lines.at(-1)).toBe('line 89')
    expect(doingNow([...lines, '-----', ''])).toBe('line 89')
    expect(lastLines(undefined)).toEqual([])
    expect(doingNow([])).toBe('')
  })
})
