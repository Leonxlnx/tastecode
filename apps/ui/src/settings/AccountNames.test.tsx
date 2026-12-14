// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AgentAccount } from '@yolren/contracts'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./AgentGroups', () => ({ AgentGroups: () => null }))
vi.mock('./AddAgents', () => ({ AddAgentsTool: () => null }))
vi.mock('./InstallCard', () => ({ AgentRunRows: () => null }))

const renamed = vi.hoisted(() => [] as [string, string, string][])
vi.mock('../features/agentset/store', async (original) => ({
  ...(await original<object>()),
  renameAccount: async (agent: string, account: string, name: string) => {
    renamed.push([agent, account, name])
    return undefined
  },
}))

const account = (id: string, more: Partial<AgentAccount>): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  plan: 'Pro',
  limits: [],
  standing: 'ready',
  ...more,
})
const codex: Agent = {
  id: 'codex',
  name: 'Codex',
  installed: true,
  version: '0.80.0',
  active: 'default',
  chosen: 'default',
  can: { accounts: true },
  accounts: [
    account('default', { email: 'me@example.com' }),
    account('acc-2', { label: 'Work', email: 'work@example.com' }),
    account('acc-3', { label: 'Ultra2' }),
    account('acc-4', {}),
  ],
}
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, agents: [codex] }),
}))

const { Settings } = await import('../Settings')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// happy-dom has no popovers; the headings' tips only need the calls to exist.
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
beforeEach(() => {
  renamed.length = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Settings section="agents" onClose={() => {}} />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const rows = () => [...page.querySelectorAll('.yl-set__account')] as HTMLElement[]
const names = () => rows().map((row) => row.querySelector('.yl-set__name')?.textContent)
const field = () => page.querySelector<HTMLInputElement>('input[aria-label="Account name"]')
const renameOn = (row: HTMLElement) =>
  [...row.querySelectorAll('button')].find((one) => one.textContent === 'Rename')!
const type = (input: HTMLInputElement, value: string, key: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
}

describe('Settings › Agents: account names', () => {
  it('names each account by its label, else its address or plan, and two Pros apart', () => {
    expect(names()).toEqual(['me@example.com', 'Work', 'Ultra2', 'Pro'])
    // The address of a named account stays in its detail.
    expect(rows()[1]!.querySelector('.yl-set__detail')?.textContent).toContain('work@example.com')
  })

  it('renames in place on the row, and nothing typed takes the name away', async () => {
    act(() => renameOn(rows()[1]!).click())
    expect(field()?.value).toBe('Work')
    await act(async () => type(field()!, '  Team  ', 'Enter'))
    expect(field()).toBeNull()
    expect(renamed).toEqual([['codex', 'acc-2', 'Team']])

    act(() => renameOn(rows()[2]!).click())
    await act(async () => type(field()!, '', 'Enter'))
    expect(renamed.at(-1)).toEqual(['codex', 'acc-3', ''])

    // Escape, or the same name again, changes nothing; the default account can be named too.
    act(() => renameOn(rows()[0]!).click())
    expect(field()?.placeholder).toBe('me@example.com')
    await act(async () => type(field()!, 'Personal', 'Escape'))
    act(() => renameOn(rows()[1]!).click())
    await act(async () => type(field()!, 'Work', 'Enter'))
    expect(renamed).toHaveLength(2)
  })
})
