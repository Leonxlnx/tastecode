// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Agent, AgentAccount, ChatInfo } from '@yolren/contracts'

const calls = vi.hoisted(() => [] as unknown[][])
vi.mock('../../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../agents', async (original) => ({
  ...(await original<object>()),
  useNow: () => 1_000_000,
  readLimits: (...what: string[]) => calls.push(['read', ...what]),
}))
vi.mock('../../chat/store', () => ({
  setChatSetup: (...what: unknown[]) => calls.push(['setup', ...what]),
}))

const { InfoAccount } = await import('./InfoAccount')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}
Element.prototype.animate ??= (() => ({
  finished: Promise.resolve(),
  cancel: () => {},
})) as unknown as typeof Element.prototype.animate

const account = (id: string, more: Partial<AgentAccount> = {}): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  limits: [],
  standing: 'ready',
  ...more,
})
const agent = (accounts: AgentAccount[]): Agent => ({
  id: 'claude-code',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  login: 'browser',
  can: { accounts: true },
  accounts,
})
const both = [account('default', { email: 'me@example.com' }), account('work', { label: 'Work' })]

let root: Root
let host: HTMLElement
beforeEach(() => {
  calls.length = 0
  host = document.createElement('div')
  // Where a menu hangs in the window.
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const show = (
  accounts: AgentAccount[],
  info: Partial<ChatInfo> = {},
  working = false,
  leaving = false,
) =>
  act(() =>
    root.render(
      <InfoAccount
        chat="chat-1"
        agent={agent(accounts)}
        info={{ account: 'default', ...info } as ChatInfo}
        working={working}
        leaving={leaving}
      />,
    ),
  )
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]

it('is only told where there is no other to go to', () => {
  show([both[0]!, account('work', { label: 'Work', signedIn: false })])
  expect(host.textContent).toBe('me@example.com')
  expect(host.querySelector('button')).toBeNull()
})

it('opens the others with one press, reads what they have left, and goes to the one picked', () => {
  show(both)
  expect(host.textContent).toBe('me')
  expect(calls).toEqual([])
  act(() => host.querySelector('button')!.click())
  expect(rows().map((row) => row.getAttribute('aria-selected'))).toEqual(['true', 'false'])
  expect(calls).toEqual([
    ['read', 'claude-code', 'default'],
    ['read', 'claude-code', 'work'],
  ])
  calls.length = 0
  act(() => rows()[0]!.click())
  expect(calls).toEqual([])
  act(() => host.querySelector('button')!.click())
  calls.length = 0
  act(() => rows()[1]!.click())
  expect(calls).toEqual([['setup', 'chat-1', { account: 'work' }]])
})

it('says that a picked one takes over after the turn, and offers it now', () => {
  show(both, { nextAccount: 'work' }, true)
  expect(host.querySelector('button')?.textContent).toBe('Work after this turn')
  act(() => host.querySelector('button')!.click())
  expect(document.body.textContent).toContain('Takes over after this turn')
  calls.length = 0
  const now = [...document.querySelectorAll<HTMLElement>('.yl-dd__item')].find((one) =>
    one.textContent?.includes('Stop this turn and switch now'),
  )
  act(() => now!.click())
  expect(calls).toEqual([['setup', 'chat-1', { account: 'work', accountWhen: 'now' }]])
})

it('names the account of the agent the chat goes to next, not the one it is on', () => {
  show(both, { account: 'work' }, true, true)
  expect(host.querySelector('button')?.textContent).toBe('me')
  show(both, { account: 'default', nextAccount: 'work' }, true, true)
  expect(host.querySelector('button')?.textContent).toBe('Work')
})
