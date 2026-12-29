// @vitest-environment happy-dom
import type { Agent, AgentAccount } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const list = vi.hoisted(() => ({ agents: [] as unknown[] }))
vi.mock('../agents', async (actual) => ({
  ...(await actual<typeof import('../agents')>()),
  useAgents: () => ({ known: true, complete: true, agents: list.agents }),
}))
const { Notice } = await import('./items')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLElement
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

const account = (id: string, over: Partial<AgentAccount>): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  limits: [],
  standing: 'ready',
  ...over,
})
const line = (id: string, accounts: AgentAccount[]) => {
  list.agents = [{ id: 'codex', name: 'Codex', active: 'default', accounts } as unknown as Agent]
  act(() =>
    root.render(
      <Notice
        item={{
          id: 'n1',
          kind: 'notice',
          text: 'Switched account',
          account: { agent: 'codex', id },
        }}
      />,
    ),
  )
  return host.textContent
}

it('names the account a chat moved to as the chat box does', () => {
  const accounts = [
    account('default', { email: 'me@example.com' }),
    account('work', { label: 'Work', email: 'w@example.com' }),
  ]
  expect(line('work', accounts)).toBe('Switched account to Work')
  expect(line('default', accounts)).toBe('Switched account to me')
})

it('says only that it moved where the account is not there any more', () => {
  expect(line('gone', [account('default', {})])).toBe('Switched account')
})
