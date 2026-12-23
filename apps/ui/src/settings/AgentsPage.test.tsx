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

const account = (id: string, more: Partial<AgentAccount>): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  limits: [],
  standing: 'ready',
  ...more,
})
const claude: Agent = {
  id: 'claude-code',
  name: 'Claude Code',
  installed: true,
  version: '2.1.0',
  active: 'default',
  chosen: 'default',
  login: 'browser',
  can: { accounts: true },
  addProblem: 'Another account is already called “Work”.',
  accounts: [
    account('default', { email: 'me@example.com' }),
    // Its sign-in is still being checked.
    account('acc-2', { label: 'Work', signedIn: null, standing: 'unknown' }),
    // Checking failed: Sign in stays, it may be the way out.
    account('acc-3', { label: 'Broken', signedIn: null, problem: 'auth.status failed' }),
    account('acc-4', { label: 'Out', signedIn: false, standing: 'off' }),
  ],
}
const refreshed = vi.hoisted(() => ({ count: 0 }))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, complete: true, agents: [claude] }),
  refreshAgents: () => {
    refreshed.count += 1
  },
}))

const { Settings } = await import('../Settings')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
beforeEach(() => {
  refreshed.count = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Settings section="agents" onClose={() => {}} />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const lineButtons = () =>
  [...page.querySelectorAll('.yl-set__account')].map((row) =>
    [...row.querySelectorAll(':scope > .yl-set__line > button.yl-set__btn')].map(
      (button) => button.textContent,
    ),
  )

describe('Settings › Agents: what each account offers', () => {
  it('offers no Sign in or Use while an account’s sign-in is still being checked', () => {
    expect(lineButtons()).toEqual([[], [], ['Sign in'], ['Sign in']])
  })

  it('says a failed check in a sentence, keeping the raw failure on hover and in the detail', () => {
    const state = page.querySelectorAll('.yl-set__account')[2]!.querySelector('.yl-set__state')!
    expect(state.textContent).toBe('Couldn’t check sign-in')
    expect(state.getAttribute('title')).toBe('auth.status failed')
    const notes = [
      ...page.querySelectorAll('.yl-set__account')[2]!.querySelectorAll('.yl-set__note'),
    ]
    expect(notes.map((note) => note.textContent)).toContain('auth.status failed')
  })

  it('says why an account could not be added next to Add account', () => {
    const add = page.querySelector('.yl-set__add')!
    expect(add.nextElementSibling?.textContent).toBe('Another account is already called “Work”.')
    expect(add.nextElementSibling?.getAttribute('role')).toBe('alert')
  })

  it('reads limits once as it opens when a signed-in account shows none yet', () => {
    expect(refreshed.count).toBe(1)
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
    expect(refreshed.count).toBe(1)
  })
})
