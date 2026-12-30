// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AgentAccount, AgentLimit } from '@yolren/contracts'

const NOW = new Date(2026, 11, 29, 12, 0).getTime()
const HOUR = 3_600_000
const limit = (label: string, more: Partial<AgentLimit> = {}): AgentLimit => ({
  id: label,
  label,
  percent: 45,
  kind: 'week',
  resetsAt: NOW + 11 * HOUR + 600_000,
  ...more,
})
const account = (id: string, more: Partial<AgentAccount>): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  limits: [limit('Weekly')],
  standing: 'ready',
  ...more,
})
const agent = (id: string, name: string, accounts: AgentAccount[]): Agent => ({
  id,
  name,
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts,
})
const state = vi.hoisted(() => ({ agents: [] as Agent[] }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, complete: true, agents: state.agents }),
  useNow: () => NOW,
  readLimits: () => {},
}))
vi.mock('../features/usage/usage', () => ({
  usageAvailable: true,
  useUsage: () => ({ period: '30d', reading: false, history: undefined }),
  watchUsage: () => {},
  unwatchUsage: () => {},
  refreshUsage: () => {},
  rebuildUsage: () => {},
}))

const { Usage } = await import('./Usage')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let page: HTMLElement
let root: Root
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})
/** A page of its own each time: what stands in for the agents tells nobody that they changed. */
const show = (agents: Agent[]) => {
  state.agents = agents
  act(() => root.unmount())
  root = createRoot(page)
  act(() => root.render(<Usage />))
}
const words = () =>
  [...page.querySelectorAll('.f-usage-plan > .yl-set__words')].map((one) =>
    [...one.querySelectorAll('.f-usage-plan__agent > span, .yl-set__about')].map(
      (part) => part.textContent,
    ),
  )

describe('Settings › Usage: the plans', () => {
  it('says the agent, its plan and the account apart, each in a place of its own', () => {
    show([
      agent('one', 'Agent one', [
        account('default', { email: 'a.long.address@example.com', plan: 'max_x20' }),
        account('second', { plan: 'pro' }),
      ]),
      agent('two', 'Agent two', [account('default', {})]),
    ])
    expect(words()).toEqual([
      ['Agent one', 'Max x20', 'a.long.address@example.com'],
      // Known by its plan alone: said once, and no empty line for a name.
      ['Agent one', 'Pro'],
      ['Agent two'],
    ])
    // Cut where there is no room, so it is said whole on hover.
    expect(page.querySelector('.f-usage-plan .yl-set__about')?.getAttribute('title')).toBe(
      'a.long.address@example.com',
    )
  })

  it('has a column for each limit of the account with the most, three at the most', () => {
    const columns = () =>
      page.querySelector<HTMLElement>('.f-usage-plans')!.style.getPropertyValue('--limits')
    const three = [limit('Session'), limit('Weekly'), limit('One model')]
    show([agent('one', 'Agent one', [account('default', {})])])
    expect(columns()).toBe('1')
    show([agent('one', 'Agent one', [account('default', {}), account('b', { limits: three })])])
    expect(columns()).toBe('3')
    show([
      agent('one', 'Agent one', [account('default', { limits: [...three, limit('Another')] })]),
    ])
    expect(columns()).toBe('3')
    expect(page.querySelectorAll('.f-ring')).toHaveLength(4)
  })

  it('says a family of models once, before the rings of its windows', () => {
    show([
      agent('one', 'Agent one', [
        account('default', {
          limits: [
            'Gemini 5 hours',
            'Gemini weekly',
            'Claude and GPT 5 hours',
            'Claude and GPT weekly',
          ].map((label) => limit(label)),
        }),
      ]),
      agent('two', 'Agent two', [
        account('default', { limits: [limit('5 hours'), limit('Weekly'), limit('Spark weekly')] }),
      ]),
    ])
    const [split, plain] = [...page.querySelectorAll('.f-usage-rings')].map((rings) =>
      [...rings.children].map((one) =>
        one.matches('.f-ring')
          ? one.querySelector('.f-ring__words > span')?.textContent
          : `# ${one.textContent}`,
      ),
    )
    expect(split).toEqual(['# Gemini', '5h', 'Weekly', '# Claude and GPT', '5h', 'Weekly'])
    expect(plain).toEqual(['5h', 'Weekly', 'Spark weekly'])
    // The family's column and one for each of its windows, so every family starts a line.
    expect(
      page.querySelector<HTMLElement>('.f-usage-plans')!.style.getPropertyValue('--limits'),
    ).toBe('3')
    // Said whole to who can't see which family a ring stands beside.
    expect(page.querySelectorAll('[role="progressbar"]')[3]?.getAttribute('aria-label')).toBe(
      'Agent one, Claude and GPT weekly',
    )
  })

  it('says under a ring when it starts anew, the whole sentence on hover', () => {
    show([
      agent('one', 'Agent one', [
        account('default', {
          limits: [
            limit('Weekly'),
            limit('Session', { resetsAt: NOW - 1 }),
            limit('No date', { resetsAt: undefined }),
          ],
        }),
      ]),
    ])
    const under = [...page.querySelectorAll('.f-ring__words')].map((one) =>
      [...one.children].slice(1).map((line) => [line.textContent, line.getAttribute('title')]),
    )
    expect(page.querySelector('.f-usage-plans')!.hasAttribute('data-short')).toBe(false)
    expect(under).toEqual([
      [['Resets in 11h 10m', 'Resets in 11h 10m']],
      [['Unknown', 'Its reset has passed. Refresh to read it.']],
      [],
    ])
  })
})

// happy-dom lays nothing out, so the rules themselves are read: a row that does not take the grid's
// own columns has its rings where its name happens to end, and a long address ran into the first one.
it('puts every row on the columns of one grid, and lets the name give way', () => {
  const css = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles/features/usage.css'),
    'utf8',
  )
  const rule = (selector: string) =>
    css.match(new RegExp(`${selector.replace(/[.+]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
  expect(rule('.f-set__body .f-usage-plans')).toMatch(/repeat\(var\(--limits\), auto\)/)
  expect(rule('.f-set__body .f-set__row.f-usage-plan')).toMatch(/grid-template-columns:\s*subgrid/)
  expect(rule('\n.f-usage-rings')).toMatch(/grid-template-columns:\s*subgrid/)
  expect(rule('.f-usage-plan__agent > span + span,\n.f-usage-plan .yl-set__about')).toMatch(
    /text-overflow:\s*ellipsis/,
  )
  // The column is as wide as the agent and its plan at least, and an address adds nothing to it.
  expect(rule('.f-set__body .f-usage-plans')).toMatch(/minmax\(min-content, 1fr\)/)
  expect(rule('\n.f-usage-plan .yl-set__about')).toMatch(/width:\s*0;\s*min-width:\s*100%/)
})
