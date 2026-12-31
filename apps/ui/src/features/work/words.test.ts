// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { ChatHelper, ChatWorkflow, ChatWorkflowAgent } from '@yolren/contracts'
import {
  agentsDone,
  doingOf,
  failureOf,
  helperFacts,
  helperKind,
  helperTitle,
  lasted,
  taskEnd,
  taskKind,
} from './words'

const helper = (more: Partial<ChatHelper> = {}): ChatHelper => ({
  item: 'a',
  at: 0,
  state: 'running',
  ...more,
})
const agent = (id: string, state: ChatWorkflowAgent['state'], phase?: number) => ({
  id,
  state,
  ...(phase === undefined ? {} : { phase }),
})
const flow = (more: Partial<ChatWorkflow> = {}): ChatWorkflow => ({
  total: 22,
  ended: 7,
  failed: 0,
  ...more,
})

describe('a subagent', () => {
  it('says what it is, always in the same order, and nothing that is not known', () => {
    const one = helper({
      task: 'Review the menu',
      type: 'code-reviewer',
      model: 'claude-opus-5-6',
      modelName: 'Opus 5.6',
      effort: 'xhigh',
      tools: 12,
    })
    expect([helperTitle(one), helperKind(one)]).toEqual(['Review the menu', 'Subagent'])
    expect(helperFacts(one)).toEqual(['Code reviewer', 'Opus 5.6', 'Extra high', '12 steps'])
    expect(helperFacts(helper({ task: 'Look', tools: 1 }))).toEqual(['1 step'])
    expect(helperFacts(helper())).toEqual([])
  })

  it('goes by its name where it was given no task, and says the name once', () => {
    expect(helperTitle(helper({ name: 'general-purpose' }))).toBe('General purpose')
    expect(helperFacts(helper({ name: 'general-purpose' }))).toEqual([])
    expect(helperFacts(helper({ task: 'Look', name: 'Euclid' }))).toEqual(['Euclid'])
    expect(helperTitle(helper())).toBe('No title given')
    expect(helperFacts(helper({ name: 'explore', type: 'explore' }))).toEqual([])
    expect(helperFacts(helper({ task: 'explore', type: 'explore' }))).toEqual([])
  })

  it('says its sort without the plugin it comes from, and never so long that its model goes', () => {
    const sort = (type: string) => helperFacts(helper({ task: 'Look', type }))[0]!
    expect(sort('feature-dev:code-reviewer')).toBe('Code reviewer')
    expect(sort('agent-creator-with-a-very-long-type-name')).toBe('Agent creator with a very long…')
  })

  it('says what it does by its own words, else by its tool', () => {
    expect(doingOf(helper({ report: '\n Reading rows.ts\nmore', now: 'Read' }))).toBe(
      'Reading rows.ts',
    )
    expect(doingOf(helper({ now: 'Searching' }))).toBe('Searching')
    // A command by what it does, not as it is written.
    expect(doingOf(helper({ now: 'Running pnpm test menus' }))).toBe('Running tests')
    expect(doingOf(helper({ now: 'Running node scripts/shoot.mjs --all' }))).toBe(
      'Running shoot.mjs',
    )
    expect(doingOf(helper())).toBe('')
  })

  it('says why it failed by the first line of its report', () => {
    const report = '\n  Rate limit reached.  \nTry again at 14:00.\n'
    expect(failureOf(helper({ state: 'failed', report }))).toEqual({
      line: 'Rate limit reached.',
      whole: 'Rate limit reached.  \nTry again at 14:00.',
    })
    expect(failureOf(helper({ state: 'failed', report: ' \n ' }))).toBeUndefined()
    expect(failureOf(helper({ state: 'done', report }))).toBeUndefined()
  })

  it('says an error as a service sent it in plain words', () => {
    const line = (report: string) => failureOf(helper({ state: 'failed', report }))?.line
    const sent = (status: number, type: string, message: string) =>
      `API Error: ${status} ${JSON.stringify({ type: 'error', error: { type, message } })}`
    expect(line(sent(529, 'overloaded_error', 'Overloaded'))).toBe(
      'The model is very busy right now.',
    )
    expect(line(sent(400, 'invalid_request_error', 'The image is "too" big'))).toBe(
      'The image is "too" big',
    )
    // Words of its own stay as they are, whatever they name.
    expect(line('The connection was closed twice, see a.ts')).toBe(
      'The connection was closed twice, see a.ts',
    )
  })
})

describe('a workflow', () => {
  it('goes by its own name and counts its agents', () => {
    const one = helper({ name: 'Workflow', task: 'Look at it all', workflow: flow() })
    expect(helperTitle(one)).toBe('Look at it all')
    const named = helper({ ...one, workflow: flow({ name: 'review-the-window', failed: 2 }) })
    expect([helperTitle(named), helperKind(named)]).toEqual(['Review the window', 'Workflow'])
    expect(helperFacts(named)).toEqual(['7 of 22 agents done', '2 failed'])
    expect(agentsDone(flow({ ended: 22 }))).toEqual(['22 agents'])
    expect(agentsDone(flow({ total: 0, ended: 0 }))).toEqual([])
  })

  it('says the phase that is at work, else the next', () => {
    const phases = ['Map', 'Review', 'Verify']
    const agents = [agent('a', 'done', 0), agent('b', 'queued', 2), agent('c', 'running', 1)]
    const now = (more: Partial<ChatWorkflow>) => doingOf(helper({ workflow: flow(more) }))
    expect(now({ phases, agents })).toBe('Phase 2 of 3 · Review')
    expect(now({ phases, agents: agents.slice(0, 2) })).toBe('Phase 3 of 3 · Verify')
    expect(
      now({
        phases: ['Look'],
        agents: agents.slice(0, 1).map((one) => ({ ...one, state: 'running' as const })),
      }),
    ).toBe('Look')
    expect(doingOf(helper({ workflow: flow({ phases }), report: 'Starting' }))).toBe('Starting')
  })

  it('is told apart in a row of before its agents were known', () => {
    const old = helper({ name: 'Workflow', task: 'Look at it all', tools: 9 })
    expect(helperKind(old)).toBe('Workflow')
    expect(helperFacts(old)).toEqual(['9 steps'])
  })
})

it('says a task’s kind and end, and no more than is known', () => {
  expect([taskKind({ kind: 'command' }), taskKind({ kind: 'monitor' }), taskKind({})]).toEqual([
    'Command',
    'Watch',
    'Background task',
  ])
  expect([taskEnd({ status: 'done' }), taskEnd({ status: 'ended' })]).toEqual(['Done', 'Ended'])
})

it('says how long as exactly as that matters', () => {
  const M = 60_000
  expect([0, 900, 48_000, 3 * M, 3 * M + 5_000, 12 * M + 20_000, 125 * M].map(lasted)).toEqual([
    '',
    '',
    '48s',
    '3m',
    '3m 5s',
    '12m',
    '2h 5m',
  ])
  expect(lasted(undefined)).toBe('')
})
