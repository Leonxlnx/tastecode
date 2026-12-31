// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UsageAgent, UsageHistory, UsageModel } from '@yolren/contracts'

const shown: { history?: UsageHistory } = {}
const known: { agents: unknown[] } = { agents: [] }
vi.mock('../agents', () => ({
  useAgents: () => ({ complete: true, agents: known.agents }),
  useNow: () => 0,
  nameOf: () => '',
  logoFor: () => null,
  planName: (plan: string) => plan,
  readLimits: () => {},
}))
vi.mock('../features/usage/usage', () => ({
  useUsage: () => ({ period: '30d', reading: false, history: shown.history }),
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

const model = (
  name: string,
  tokens: number,
  value: number,
  pricing: UsageModel['pricing'] = 'exact',
): UsageModel => ({ name, tokens, value, pricing, sessions: 1 })

const sum = (list: readonly { tokens: number; value: number }[]) => ({
  tokens: list.reduce((all, one) => all + one.tokens, 0),
  value: list.reduce((all, one) => all + one.value, 0),
})

/** An agent that used all of it on the first of two days, or as its days say. */
const agent = (
  id: string,
  name: string,
  models: UsageModel[],
  more: Partial<UsageAgent> = {},
): UsageAgent => ({
  id,
  name,
  sessions: 1618,
  activeDays: 1,
  slots: [sum(models), { tokens: 0, value: 0 }],
  models,
  ...sum(models),
  ...more,
})

const history = (agents: UsageAgent[], priced: number): UsageHistory => ({
  period: '30d',
  span: 1,
  startDate: '2026-12-29',
  endDate: '2026-12-30',
  days: 30,
  activeDays: 1,
  sessions: 1618,
  cacheSavings: 0,
  indexedAt: 1,
  files: 1,
  warnings: [],
  sources: [],
  slots: [
    { start: '2026-12-29', end: '2026-12-29', tokens: 0, value: 0 },
    { start: '2026-12-30', end: '2026-12-30', tokens: 0, value: 0 },
  ],
  agents,
  priced,
  ...sum(agents),
})

const show = (next: UsageHistory) => {
  shown.history = next
  act(() => root.render(<Usage />))
}
const text = (of: string) => host.querySelector(of)?.textContent
const rows = (table: string) =>
  [...host.querySelectorAll(`[role="table"][aria-label="${table}"] .f-usage-share`)].map((row) => ({
    name: row.querySelector('.f-usage-table__name')?.textContent,
    amount: row.querySelector('.f-usage-share__amount')?.textContent,
    width: row.querySelector<HTMLElement>('.f-usage-share__bar > i')?.style.width,
    quiet: row.querySelector('.f-usage-share__bar')?.hasAttribute('data-quiet'),
  }))
const bars = () => [...host.querySelectorAll<HTMLElement>('.f-usage-chart__bar')]

it('says the tokens where none of the models used has a price, never "$0.00"', () => {
  show(
    history(
      [
        agent('codex', 'Codex', [
          model('gpt-6.3-astra', 900_000_000, 0, 'unpriced'),
          model('gpt-next', 100_000_000, 0, 'unpriced'),
        ]),
      ],
      0,
    ),
  )
  expect(host.textContent).not.toContain('$')
  expect(text('.f-usage-head__words > b')).toBe('1B tokens')
  expect(text('.f-usage-totals')).toBe('No price known · 1,618 chats on 1 day')
  expect(text('.f-usage-agent__amount')).toBe('1B tokens')
  expect(rows('Codex')).toEqual([
    { name: 'gpt-6.3-astra', amount: '900M tokens', width: '90%', quiet: false },
    { name: 'gpt-next', amount: '100M tokens', width: '10%', quiet: false },
  ])
  // The chart is drawn by tokens, on an axis of tokens.
  expect(bars()[0]?.style.height).toBe('100%')
  expect(text('.f-usage-chart__lines i')).toBe('1B')
  // Nothing on the page is a cost, so nothing is explained about one.
  expect(host.textContent).not.toContain('Cost is at API prices')
  expect(host.textContent).not.toContain('0%')
})

it('keeps the cost of what has a price and says the rest in tokens beside it', () => {
  const priced = agent('claude-code', 'Claude Code', [model('claude-opus-5-6', 400_000, 10)])
  const mixed = agent('codex', 'Codex', [
    model('gpt-6.2-sol', 100_000, 2),
    model('gpt-6.3-astra', 500_000, 0, 'unpriced'),
  ])
  show(history([priced, mixed], 0.5))
  expect(text('.f-usage-head__words > b')).toBe('$12.00')
  expect(text('.f-usage-totals')).toBe('1M tokens · 1,618 chats on 1 day')
  // Half of all tokens: a longer bar than the sixth of the cost beside it, so it stands first.
  expect(rows('Codex')).toEqual([
    { name: 'gpt-6.3-astra', amount: '500K tokens', width: '50%', quiet: true },
    { name: 'gpt-6.2-sol', amount: '$2.00', width: '16.666666666666664%', quiet: false },
  ])
  const [claude, codex] = host.querySelectorAll('.f-usage-agent')
  expect(claude?.querySelector('.yl-set__about')?.textContent).toBe('1,618 chats')
  expect(codex?.querySelector('.yl-set__about')?.textContent).toBe(
    '1,618 chats · 500K tokens without a price',
  )
  expect(codex?.querySelector('.f-usage-agent__amount')?.textContent).toBe('$2.00')
})

it('shows a day and a sign-in whose models have no price as used', () => {
  const astra = model('gpt-6.3-astra', 500_000, 0, 'unpriced')
  show(
    history(
      [
        agent('claude-code', 'Claude Code', [model('claude-opus-5-6', 500_000, 10)], {
          slots: [
            { tokens: 500_000, value: 10 },
            { tokens: 0, value: 0 },
          ],
        }),
        agent('codex', 'Codex', [astra], {
          slots: [
            { tokens: 0, value: 0 },
            { tokens: 500_000, value: 0 },
          ],
          accounts: [
            { id: 'default', label: 'Default', sessions: 1, tokens: 400_000, value: 0 },
            { id: 'work', label: 'Work', sessions: 1, tokens: 60_000, value: 0 },
            { id: 'acc-2', label: 'Account 2', sessions: 1, tokens: 40_000, value: 0 },
          ],
        }),
      ],
      0.5,
    ),
  )
  expect(rows('By account')).toEqual([
    // None of them is signed in here any more: each goes by what tells it, never by a number.
    { name: 'Codex', amount: '400K tokens', width: '40%', quiet: true },
    { name: 'Work', amount: '60K tokens', width: '6%', quiet: true },
    { name: 'Removed Codex account', amount: '40K tokens', width: '4%', quiet: true },
  ])
  expect(bars().map((bar) => bar.hasAttribute('data-none'))).toEqual([false, false])
  const plot = host.querySelector<HTMLElement>('.f-usage-chart__plot')!
  act(() => plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })))
  expect(text('.f-usage-head__words > b')).toBe('500K tokens')
})

it('says $0.00 for a model that is free, and the cost an agent itself reported', () => {
  show(
    history(
      [
        agent('opencode', 'OpenCode', [
          model('a-paid-one', 1_000, 3, 'unpriced'),
          model('a-free-one', 5_000, 0),
        ]),
      ],
      1,
    ),
  )
  expect(rows('OpenCode').map(({ name, amount }) => [name, amount])).toEqual([
    ['a-paid-one', '$3.00'],
    ['a-free-one', '$0.00'],
  ])
})

it('names the models of agents counted together as their agents do', () => {
  const models = [{ id: 'deep-2', name: 'Deep 2' }]
  known.agents = [{ id: 'acp:kiro', name: 'Kiro', models, accounts: [] }]
  show(history([agent('acp', 'Other agents', [model('deep-2', 900_000_000, 0, 'unpriced')])], 0))
  expect(rows('Other agents').map((row) => row.name)).toEqual(['Deep 2 · Kiro'])
  known.agents = []
})
