// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const model = (name: string, tokens: number) => ({ name, tokens, value: 1, pricing: 'listed' })
vi.mock('../agents', () => ({
  useAgents: () => ({
    complete: true,
    agents: [
      { id: 'codex', accounts: [], models: [{ id: 'gpt-5.5', name: 'GPT-5.5' }] },
      { id: 'claude', accounts: [], models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }] },
    ],
  }),
  useNow: () => 0,
  nameOf: () => '',
  logoFor: () => null,
  planName: (plan: string) => plan,
  readLimits: () => {},
}))
vi.mock('../features/usage/UsageChart', () => ({ UsageChart: () => null }))
vi.mock('../features/usage/usage', () => ({
  useUsage: () => ({
    period: '30d',
    reading: false,
    history: {
      period: '30d',
      span: 1,
      startDate: '2026-11-26',
      endDate: '2026-12-25',
      days: 30,
      activeDays: 2,
      sessions: 3,
      tokens: 30,
      value: 2,
      cacheSavings: 1,
      indexedAt: 1,
      warnings: [],
      sources: ['Codex'],
      slots: [{ start: '2026-12-25', end: '2026-12-25' }],
      agents: [
        {
          id: 'codex',
          name: 'Codex',
          sessions: 3,
          tokens: 30,
          value: 2,
          slots: [],
          models: [model('gpt-5.5', 20), model('gpt-of-old', 10)],
        },
        {
          // The histories name this agent in the long way, the model menu in the short one.
          id: 'claude-code',
          name: 'Claude Code',
          sessions: 0,
          tokens: 5,
          value: 1,
          slots: [],
          models: [model('claude-opus-5-5', 5)],
        },
      ],
    },
  }),
  watchUsage: () => {},
  unwatchUsage: () => {},
  refreshUsage: () => {},
  rebuildUsage: () => {},
}))

const { Usage } = await import('./Usage')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it('calls a model what the picker calls it, and one the agent no longer lists by its id', () => {
  act(() => root.render(<Usage />))
  const of = (agent: string) =>
    [...host.querySelectorAll(`[role="table"][aria-label="${agent}"] .f-usage-table__name`)].map(
      (one) => one.textContent,
    )
  expect(of('Codex')).toEqual(['GPT-5.5', 'gpt-of-old'])
  expect(of('Claude Code')).toEqual(['Opus 5.5'])
  expect(host.querySelector('.f-usage-totals')?.textContent).toContain('3 chats')
})
