// @vitest-environment happy-dom
import type { Agent, AgentAccount } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agents } from './agents'
import { AgentsCard } from './AgentsCard'

let clock = 1_000
let now: Agents = { known: true, agents: [] } as unknown as Agents

vi.mock('./agents', async (actual) => ({
  ...(await actual<typeof import('./agents')>()),
  useAgents: () => now,
  useNow: () => clock,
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
  clock = 1_000
  localStorage.clear()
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
    expect(host.querySelector('[aria-label="Dismiss"]')).toBeNull()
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

describe('a word before the limit', () => {
  const HOUR = 3_600_000
  const used = (percent: number, resetsAt = 2 * HOUR, id = 'five'): AgentAccount['limits'] => [
    { id, label: '5 hours', percent, resetsAt, kind: 'session' },
  ]
  const claude = (...accounts: Partial<AgentAccount>[]): Agent => ({
    ...agent('Claude', {}),
    accounts: accounts.map((change, at) =>
      account({ id: at ? `a${at}` : 'default', signedIn: true, standing: 'ready', ...change }),
    ),
  })
  const open = () => host.querySelector('.yl-agents')!.hasAttribute('data-open')
  const line = () => host.querySelector('.yl-agents__line')?.textContent
  const ok = () => act(() => host.querySelector<HTMLButtonElement>('.yl-agents__go')!.click())

  it('says once that the account in use nears its limit, and again when it fills anew', async () => {
    expect(await card([claude({ label: 'Work', limits: used(79) })])).toBeNull()
    expect(await card([claude({ label: 'Work', limits: used(82) })])).toBe(
      'Claude is near its limit',
    )
    expect(line()).toBe('Work has used 82% of its 5-hour limit. Resets in 2h 0m.')
    ok()
    expect(open()).toBe(false)
    // A reading later, a few seconds off, and after a restart of the window: still told.
    act(() => root.unmount())
    root = createRoot(host)
    await card([claude({ label: 'Work', limits: used(91, 2 * HOUR + 4_000) })])
    expect(open()).toBe(false)
    // The next five hours.
    clock = 3 * HOUR
    await card([claude({ label: 'Work', limits: used(85, 7 * HOUR) })])
    expect(open()).toBe(true)
  })

  it('stays quiet while another account has room, and says it when none has', async () => {
    const other = (percent: number, change: Partial<AgentAccount> = {}) =>
      card([claude({ limits: used(90) }, { limits: used(percent), ...change })])
    await other(20)
    expect(open()).toBe(false)
    await other(20, { signedIn: false, standing: 'off' })
    expect(open()).toBe(true)
    await other(88)
    expect(open()).toBe(true)
  })

  it('counts no limit of a single model, and none that has started over', async () => {
    const [limit] = used(95)
    await card([claude({ limits: [{ ...limit!, kind: 'model' }, ...used(99, 500, 'old')] })])
    expect(open()).toBe(false)
  })

  describe('at the limit', () => {
    const cross = () => host.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')
    const out = (until: number | undefined, id = 'default'): Agent => {
      const one = claude({ id, label: 'Work', standing: 'spent', limits: used(100, until), until })
      return { ...one, active: id }
    }

    it('stays closed until the limit starts over, over a restart too', async () => {
      expect(await card([out(48 * HOUR)])).toBe('Claude is at its limit')
      act(() => cross()!.click())
      expect(open()).toBe(false)
      act(() => root.unmount())
      root = createRoot(host)
      clock = 47 * HOUR
      await card([out(48 * HOUR + 4_000)])
      expect(open()).toBe(false)
      // Reached again, the week after.
      clock = 100 * HOUR
      await card([out(216 * HOUR)])
      expect(open()).toBe(true)
    })

    it('comes back for a longer hold and for another account', async () => {
      await card([out(5 * HOUR)])
      act(() => cross()!.click())
      await card([out(90 * HOUR)])
      expect(open()).toBe(true)
      act(() => cross()!.click())
      expect(open()).toBe(false)
      await card([out(90 * HOUR, 'second')])
      expect(open()).toBe(true)
    })

    it('closes for a day when the agent does not say when it is back', async () => {
      await card([out(undefined)])
      act(() => cross()!.click())
      await card([out(undefined)])
      expect(open()).toBe(false)
      clock = 25 * HOUR
      await card([out(undefined)])
      expect(open()).toBe(true)
    })

    it('says the next agent at its limit once the first is closed', async () => {
      const both = [out(9 * HOUR), { ...out(9 * HOUR), id: 'codex', name: 'Codex' }]
      await card(both)
      act(() => cross()!.click())
      expect(await card(both)).toBe('Codex is at its limit')
    })

    it('keeps the card when Accounts is pressed', async () => {
      await card([out(9 * HOUR)])
      ok()
      expect(open()).toBe(true)
    })
  })
})
