// @vitest-environment happy-dom
// Item E10 of run 7: sentences that said the wrong thing or carried a raw code.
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
  accounts: [
    account('default', { signedIn: false, standing: 'off' }),
    account('acc-2', { label: 'Work', signedIn: false, signingIn: 'starting' }),
  ],
}
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, complete: true, agents: [claude] }),
  refreshAgents: () => {},
}))

const { Settings } = await import('../Settings')
const { applies } = await import('./McpServers')
const { plainUpdateError } = await import('../updates')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

describe('Settings › Agents words', () => {
  let root: Root
  let page: HTMLElement
  beforeEach(() => {
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
  })
  afterEach(() => {
    act(() => root.unmount())
    page.remove()
  })
  const rows = () => [...page.querySelectorAll('.yl-set__account')]

  it('does not tell a signed-out own sign-in to sign out', () => {
    const notes = [...rows()[0]!.querySelectorAll('.yl-set__note')].map((one) => one.textContent)
    expect(notes).toContain('Claude Code’s own sign-in on this computer.')
    expect(notes.join(' ')).not.toContain('Sign it out')
  })

  it('says Signing in, not Starting, while a terminal sign-in runs', () => {
    expect(rows()[1]!.querySelector('.yl-set__state-text')!.textContent).toBe('Signing in')
  })
})

describe('Settings › Connections: what a change means for chats', () => {
  it('says chats go without a server that was removed or turned off', () => {
    expect(applies('new', true)).toBe('New and resumed chats go without it.')
    expect(applies('running', true)).toBe(
      'Running chats stop using it once they finish what they’re on.',
    )
    expect(applies('new')).toBe('New and resumed chats get it.')
  })
})

describe('Settings › About: a failed update', () => {
  it('leaves the network code out of the sentence', () => {
    expect(
      plainUpdateError(
        'GitHub could not be reached to check for updates (net::ERR_PROXY_CONNECTION_FAILED)',
      ),
    ).toBe('GitHub could not be reached to check for updates.')
    expect(plainUpdateError('net::ERR_INTERNET_DISCONNECTED')).toBe(
      'Check your connection, then try again.',
    )
    expect(plainUpdateError(undefined)).toBe('Check your connection, then try again.')
    expect(plainUpdateError('The download was cut off.')).toBe('The download was cut off.')
  })
})
