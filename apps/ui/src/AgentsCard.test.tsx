// @vitest-environment happy-dom
import type { Agent, AgentAccount } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agents } from './agents'
import { AgentsCard } from './AgentsCard'

let now: Agents = { known: true, agents: [] } as unknown as Agents

vi.mock('./agents', async (actual) => ({
  ...(await actual<typeof import('./agents')>()),
  useAgents: () => now,
  useNow: () => 1_000,
}))
vi.mock('./ProviderLogo', () => ({ ProviderLogo: () => null }))

const account = (change: Partial<AgentAccount>): AgentAccount => ({
  id: 'default',
  builtIn: true,
  signedIn: false,
  limits: [],
  standing: 'off',
  ...change,
})
const agent = (id: string, change: Partial<AgentAccount>, installed = true): Agent => ({
  id,
  name: id,
  installed,
  active: 'default',
  chosen: 'default',
  accounts: [account(change)],
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function card(agents: Agent[]) {
  now = { known: true, agents } as unknown as Agents
  act(() => root.render(<AgentsCard onOpen={() => {}} />))
  return host.querySelector('.yl-agents__title')?.textContent ?? null
}

describe('the "Connect your agents" card', () => {
  it('shows while no chat source can run', async () => {
    expect(await card([agent('codex', { signedIn: false }), agent('claude-code', {}, false)])).toBe(
      'Connect your agents',
    )
  })

  it('hides when a source whose sign-in its tool could not tell can run', async () => {
    // A custom harness or an agent whose check answered with a problem: the chat box offers it.
    expect(
      await card([
        agent('codex', { signedIn: false }),
        agent('codex:harness', { signedIn: null, problem: 'auth status failed' }),
      ]),
    ).toBeNull()
  })

  it('hides when a source is signed in (an API connection with its key)', async () => {
    expect(
      await card([agent('codex', { signedIn: false }), agent('api:one', { signedIn: true })]),
    ).toBeNull()
  })
})
