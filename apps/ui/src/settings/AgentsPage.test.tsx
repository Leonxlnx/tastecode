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
const readLimitsCalls = vi.hoisted(() => [] as [string, string][])
const signInCalls = vi.hoisted(() => [] as [string, string][])
const state = vi.hoisted(() => ({ agents: [] as Agent[], now: 1_000_000 }))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, complete: true, agents: state.agents }),
  useNow: () => state.now,
  readLimits: (agent: string, id: string) => {
    readLimitsCalls.push([agent, id])
  },
  signIn: (agent: string, id: string) => {
    signInCalls.push([agent, id])
  },
}))

const { Settings } = await import('../Settings')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
beforeEach(() => {
  state.agents = [claude]
  state.now = 1_000_000
  readLimitsCalls.length = 0
  signInCalls.length = 0
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Settings section="agents" onClose={() => {}} />))
  act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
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
    // Work goes on with the one in use: signing in to another one is offered quietly.
    expect(page.querySelectorAll('.yl-set__account [data-ink]')).toHaveLength(0)
  })

  it('puts an arrow only on an account that has something to open, its place kept free on the others', () => {
    const lines = [...page.querySelectorAll('.yl-set__account > .yl-set__line')]
    // Signed in, being checked, a failure that is said in full, and signed out: nothing more to say.
    expect(lines.map((line) => !!line.querySelector('[aria-expanded] > .yl-dd__chevron'))).toEqual([
      true,
      false,
      true,
      false,
    ])
    expect(lines.every((line) => line.hasAttribute('data-arrow-free'))).toBe(true)
  })

  it('names the account in use only where there is another one, and which limit apart from its share', () => {
    const tags = () => [...page.querySelectorAll('.yl-set__tag')].map((one) => one.textContent)
    expect(tags()).toEqual(['In use'])
    act(() => root.unmount())
    state.agents = [
      {
        ...claude,
        accounts: [
          account('default', {
            limits: [{ id: 'week', label: 'Weekly limit', percent: 61, kind: 'week' }],
          }),
        ],
      },
    ]
    root = createRoot(page)
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
    act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
    expect(tags()).toEqual([])
    // Alone, its limits are right under it, so the row doesn't say one of them again.
    expect(page.querySelector('.yl-set__state-text')).toBeNull()
    expect(page.querySelector('.yl-limit')?.textContent).toContain('61% used')
    act(() => root.unmount())
    const limits = [{ id: 'week', label: 'Weekly limit', percent: 61, kind: 'week' as const }]
    state.agents = [
      { ...claude, accounts: [account('default', { limits }), account('other', { limits })] },
    ]
    root = createRoot(page)
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
    act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
    // A narrow window hides the second part (styles/desktop.css), never the share.
    expect(page.querySelector('.yl-set__state-text')?.textContent).toBe('61% used · Weekly')
    expect(page.querySelector('.yl-set__state-of')?.textContent).toBe(' · Weekly')
    expect(page.querySelector('.yl-set__state')?.getAttribute('title')).toBe('61% used · Weekly')
  })

  it('says a failed check in a sentence, keeping the raw failure on hover and in the detail', () => {
    const stateEl = page.querySelectorAll('.yl-set__account')[2]!.querySelector('.yl-set__state')!
    expect(stateEl.textContent).toBe('Couldn’t check sign-in')
    expect(stateEl.getAttribute('title')).toBe('auth.status failed')
    const notes = [
      ...page.querySelectorAll('.yl-set__account')[2]!.querySelectorAll('.yl-set__note'),
    ]
    expect(notes.map((note) => note.textContent)).toContain('auth.status failed')
  })

  const first = (more: Partial<Agent>, one: Partial<AgentAccount>) => {
    act(() => root.unmount())
    state.agents = [{ ...claude, name: 'goose', login: 'cli', ...more }]
    state.agents[0]!.accounts = [account('default', { standing: 'unknown', ...one })]
    root = createRoot(page)
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
    act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
    const box = page.querySelector('.f-acc-first')!
    return {
      title: box.querySelector('b')?.textContent,
      says: box.querySelector('b + span')?.textContent,
      buttons: [...box.querySelectorAll('button')].map((button) => button.textContent),
    }
  }

  it('says what is wrong with a program that breaks at the start, not “Sign in to it”', () => {
    expect(
      first({}, { signedIn: null, problem: 'goose exited (code 1): config is broken' }),
    ).toEqual({
      title: 'Couldn’t check sign-in',
      says: 'goose says: config is broken',
      buttons: ['Look again', 'Sign in'],
    })
  })

  it('promises a page in the browser only where one opens', () => {
    const out = { signedIn: false, standing: 'off' as const }
    expect(first({ loginOpensPage: true }, out).says).toContain('Your browser opens.')
    expect(first({}, out)).toMatchObject({
      title: 'Sign in to goose',
      says: 'Follow what goose asks, here or in your browser.',
      buttons: ['Sign in'],
    })
  })

  it('says why an account could not be added under that agent’s accounts', () => {
    const agent = page.querySelector('.f-set-agent')!
    expect(agent.querySelector('button[aria-label="Add account to Claude Code"]')).not.toBeNull()
    expect(agent.querySelector('[role="alert"]')?.textContent).toBe(
      'Another account is already called “Work”.',
    )
  })

  it('requests a non-forced visible limit read once per signed-in account as it opens, even with partial limits (S089)', () => {
    expect(readLimitsCalls).toEqual([['claude-code', 'default']])
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
    expect(readLimitsCalls).toEqual([['claude-code', 'default']])

    // Re-mounting with partial (5-hour only) limits still requests a visible read once.
    act(() => root.unmount())
    readLimitsCalls.length = 0
    state.agents = [
      {
        ...claude,
        accounts: [
          account('default', {
            email: 'me@example.com',
            limits: [{ id: 'five_hour', label: 'Session', percent: 12, kind: 'session' }],
          }),
          account('metered', { metered: true }),
          account('signed-out', { signedIn: false, standing: 'off' }),
        ],
      },
    ]
    root = createRoot(page)
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
    act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
    expect(readLimitsCalls).toEqual([['claude-code', 'default']])
  })

  it('offers Sign in on a built-in account with an expired sign-in refusal and hides it for an external API key error (S086)', () => {
    act(() => root.unmount())
    state.agents = [
      {
        ...claude,
        accounts: [
          account('default', {
            email: 'me@example.com',
            signedIn: true,
            problem: 'Sign-in expired. Sign in again.',
          }),
          account('ext', {
            label: 'Key',
            signedIn: true,
            problem:
              'Claude Code could not authenticate with its external API key. Check ANTHROPIC_API_KEY.',
          }),
        ],
      },
    ]
    root = createRoot(page)
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
    act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
    // Default built-in account with expired refusal gets Sign in and drops the "In use" tag.
    expect(lineButtons()[0]).toEqual(['Sign in'])
    // Nothing goes on without it.
    expect(page.querySelector('.yl-set__account .yl-set__btn')!.hasAttribute('data-ink')).toBe(true)
    expect(page.querySelectorAll('.yl-set__account')[0]!.querySelector('.yl-set__tag')).toBeNull()
    // External API key problem does not offer Sign in.
    expect(lineButtons()[1]).not.toContain('Sign in')

    // Clicking Sign in triggers signIn for the built-in account.
    const btn = page
      .querySelectorAll('.yl-set__account')[0]!
      .querySelector<HTMLButtonElement>(':scope > .yl-set__line > button.yl-set__btn')!
    act(() => btn.click())
    expect(signInCalls).toEqual([['claude-code', 'default']])
  })

  it('is nothing but the way in while nobody is signed in, then says what to do in the browser', () => {
    const only = (extra: Parameters<typeof account>[1]) => {
      act(() => root.unmount())
      state.agents = [{ ...claude, accounts: [account('default', extra)] }]
      root = createRoot(page)
      act(() => root.render(<Settings section="agents" onClose={() => {}} />))
      act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
    }
    only({ signedIn: false, standing: 'off' })
    const first = page.querySelector('.f-acc-first')!
    expect(first.textContent).toContain('Sign in to Claude Code')
    expect(page.querySelector('[aria-label="Add account to Claude Code"]')).toBeNull()
    act(() => first.querySelector('button')!.click())
    expect(signInCalls).toEqual([['claude-code', 'default']])

    only({ signedIn: false, standing: 'off', signingIn: 'browser' })
    expect(page.querySelector('.f-acc-first')).toBeNull()
    expect(page.querySelector('.f-acc-in')?.textContent).toContain(
      'Finish signing in in your browser',
    )
  })

  it('offers another sign-in in a built-in account’s menu and shows elapsed limits as unknown instead of 0% (S086, S089)', () => {
    act(() => root.unmount())
    state.agents = [
      {
        ...claude,
        accounts: [
          account('default', {
            email: 'me@example.com',
            signedIn: true,
            standing: 'unknown',
            limits: [
              {
                id: 'seven_day',
                label: 'Weekly',
                percent: 20,
                resetsAt: state.now - 10_000,
                kind: 'week',
              },
            ],
          }),
        ],
      },
    ]
    root = createRoot(page)
    act(() => root.render(<Settings section="agents" onClose={() => {}} />))
    act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
    const row = page.querySelector('.yl-set__account')!
    expect(row.querySelector('.yl-limit__value')?.textContent).toBe('Unknown')
    expect(row.querySelector('.yl-limit__resets')?.textContent).toBe(
      'Reset passed · refresh to read',
    )
    // Claude Code's own sign-in is signed in anew from the row's menu.
    act(() => row.querySelector<HTMLElement>('[aria-label^="More for"]')!.click())
    const again = [...page.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
      one.textContent?.includes('Switch account'),
    )
    act(() => again!.click())
    expect(signInCalls).toEqual([['claude-code', 'default']])
  })
})
