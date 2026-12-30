import type { ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { doingNow, KEEP_LINES, lastLines, runningCommands, stepOf } from './taskSteps'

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

describe('what a chat’s steps know of its tasks', () => {
  it('finds the commands of the turn under way that run for a while', () => {
    const items = [
      run('before'),
      said('u1'),
      run('server'),
      { id: 't', kind: 'text', text: 'Now the tests.' } as ChatItem,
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
    expect(stepOf(items, 'b1')?.id).toBe('call1')
    expect(stepOf(items, 'b')).toBeUndefined()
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
