// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AgentRun, AgentsSetup } from '@yolren/contracts'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
const done = vi.hoisted(() => [] as string[])
const setup = vi.hoisted(() => ({ now: {} as AgentsSetup }))
vi.mock('../features/agentset/store', () => ({
  canSetUp: () => true,
  useSetup: () => setup.now,
  installAgent: () => {},
  stopRun: (_agent: string, forget?: boolean) => done.push(forget ? 'forget' : 'stop'),
  updateAgent: () => done.push('update'),
}))

const { AgentRunRows } = await import('./InstallCard')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const agent: Agent = {
  id: 'any',
  name: 'Any agent',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [],
}
const blank: AgentsSetup = {
  known: true,
  roster: [],
  runs: [],
  updates: [],
  connections: null,
  found: [],
}
let page: HTMLElement
let root: Root
beforeEach(() => {
  done.length = 0
  setup.now = {
    ...blank,
    updates: [
      { agent: 'any', current: '1.0', latest: '1.1', canUpdate: true, url: 'https://example.com' },
    ],
  }
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})
const show = (brief: boolean) =>
  act(() => root.render(<AgentRunRows agent={agent} brief={brief} />))
const running = (phase: AgentRun['phase']) => {
  setup.now = { ...blank, runs: [{ agent: 'any', kind: 'update', phase, line: 'added 1 package' }] }
}

describe('a newer version of an agent', () => {
  it('is a quiet line of the agent’s own row in the list, no second row with a loud button', () => {
    show(true)
    const line = page.querySelector('.f-agentset-line')!
    expect(line.textContent).toBe('Version 1.1 is outUpdate')
    expect(page.querySelector('.yl-set__btn, [data-ink], [data-big]')).toBeNull()
    act(() => line.querySelector('button')!.click())
    expect(done).toEqual(['update'])
  })

  it('is a row like every other on the agent’s own page, with what is here now under it', () => {
    show(false)
    const row = page.querySelector('.f-agentset-run[data-big]')!
    expect(row.querySelector('.f-set__sign svg')).not.toBeNull()
    expect(row.querySelector('.yl-set__label')?.textContent).toBe('Version 1.1 is out')
    expect(row.querySelector('.yl-set__about')?.textContent).toBe('You have 1.0')
    expect(row.querySelector('[data-ink]')).toBeNull()
  })

  it('says how the update goes in the same place, and how it ended', () => {
    running('running')
    show(true)
    expect(page.querySelector('.f-agentset-line__said')?.textContent).toBe('added 1 package')
    expect([...page.querySelectorAll('button')].map((one) => one.textContent)).toEqual(['Stop'])
    running('failed')
    act(() => root.render(<AgentRunRows agent={{ ...agent }} brief />))
    expect(page.textContent).toContain('The update didn’t finish.')
    expect([...page.querySelectorAll('button')].map((one) => one.textContent)).toEqual([
      'OK',
      'Try again',
    ])
  })
})
