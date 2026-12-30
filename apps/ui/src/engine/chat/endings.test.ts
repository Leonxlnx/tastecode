import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '../core/dev'
import { createEndings, firstSentence } from './endings'

const started = (id: string): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th', status: 'running', createdAt: 1 },
})
const completed = (
  turnId: string,
  status: 'completed' | 'failed' | 'interrupted' = 'completed',
): DomainEvent => ({ type: 'turn.completed', turnId, status })
const item = (turnId: string, over: Partial<Item>): DomainEvent => ({
  type: 'item.completed',
  item: {
    id: crypto.randomUUID(),
    turnId,
    type: 'message',
    status: 'completed',
    createdAt: 1,
    ...over,
  },
})
const you = (turnId: string) => item(turnId, { role: 'user', text: 'Fix it' })
const agent = (turnId: string, text: string) => item(turnId, { role: 'assistant', text })

function after(...events: DomainEvent[]) {
  const endings = createEndings()
  for (const event of events) endings.heard('th', event)
  return endings.of('th')
}

describe('how a turn ended', () => {
  it('is news where results of sub-agents started it: the answer you waited for', () => {
    const events = [started('t2'), agent('t2', 'Both agree on the fix.'), completed('t2')]
    expect(after(...events)).toEqual({ said: 'Both agree on the fix.', minor: true })
    const results = item('t2', { id: 'subagents-done-1', type: 'notice', text: '2 finished' })
    expect(after(events[0]!, results, ...events.slice(1))).toEqual({
      said: 'Both agree on the fix.',
    })
    // So is one that went on after a crash.
    const wentOn = item('t2', { id: 'went-on-1', type: 'notice', text: 'Went on' })
    expect(after(events[0]!, wentOn, ...events.slice(1))).toEqual({
      said: 'Both agree on the fix.',
    })
  })

  it('is the first sentence of its last answer', () => {
    expect(
      after(
        started('t1'),
        you('t1'),
        agent('t1', 'On it.'),
        agent('t1', 'The login works again. I ran the tests.'),
        completed('t1'),
      ),
    ).toEqual({ said: 'The login works again.' })
  })

  it('is minor when the agent began the turn itself and changed no file', () => {
    const own = [started('t2'), agent('t2', 'The build is still running.')]
    expect(after(started('t1'), you('t1'), completed('t1'), ...own, completed('t2'))).toEqual({
      said: 'The build is still running.',
      minor: true,
    })
    const edit = item('t2', { type: 'file_change', path: 'a.ts' })
    expect(after(...own, edit, completed('t2'))?.minor).toBeUndefined()
  })

  it('says that it was stopped or failed', () => {
    const events = [started('t1'), you('t1'), agent('t1', 'On it.')]
    for (const status of ['failed', 'interrupted'] as const)
      expect(after(...events, completed('t1', status))).toEqual({ said: 'On it.', cut: true })
  })

  it('counts a message as yours whichever of it and the turn comes first', () => {
    expect(after(you('t1'), started('t1'), completed('t1'))?.minor).toBeUndefined()
    // It was sent for the next turn, while the one before was still ending.
    const twice = [started('t1'), you('t1'), you('t2'), completed('t1'), started('t2')]
    expect(after(...twice, completed('t2'))?.minor).toBeUndefined()
  })

  it('goes when the next turn begins, and says nothing of a turn heard from its middle', () => {
    expect(after(started('t1'), completed('t1'), started('t2'))).toBeUndefined()
    expect(after(agent('t1', 'Half of it'), completed('t1'))).toBeUndefined()
  })
})

describe('firstSentence', () => {
  it('reads prose, not code, tables, headings or marks', () => {
    expect(
      firstSentence(
        '## Summary\n\n```ts\nconst a = 1\n```\n| a | b |\n\n- **The `login`** works in [Safari](https://a.example) too. More.',
      ),
    ).toBe('The login works in Safari too.')
    expect(firstSentence('It is in snake_case_name now, *really*.')).toBe(
      'It is in snake_case_name now, really.',
    )
    expect(firstSentence('```\nonly code\n```')).toBeUndefined()
    // A bold line alone is a heading too, unless there is nothing else.
    expect(firstSentence('## 0.5.0\n\n**New**\n- Agents show their steps.')).toBe(
      'Agents show their steps.',
    )
    expect(firstSentence('**Done**')).toBe('Done')
    expect(firstSentence('')).toBeUndefined()
  })

  it('takes the next sentence with a very short one, and cuts a long one at a word', () => {
    expect(firstSentence('Done. All 12 tests pass. Bye.')).toBe('Done. All 12 tests pass.')
    const long = firstSentence('word '.repeat(100))!
    expect(long.length).toBeLessThanOrEqual(140)
    expect(long.endsWith('word…')).toBe(true)
  })
})
