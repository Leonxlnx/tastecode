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
vi.mock('./AgentGroups', () => ({ AgentGroups: () => null, AccountGroups: () => null }))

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
const chosen = vi.hoisted(() => [] as [string, string][])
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
  chooseAccount: (agent: string, id: string) => {
    chosen.push([agent, id])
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
  chosen.length = 0
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Settings section="accounts" onClose={() => {}} />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

/** Puts these agents on the page in place of the ones before. */
const show = (agents: Agent[]) => {
  act(() => root.unmount())
  state.agents = agents
  root = createRoot(page)
  act(() => root.render(<Settings section="accounts" onClose={() => {}} />))
}
const rows = () => [...page.querySelectorAll<HTMLElement>('.f-acct')]
const buttonsOf = (row: Element | undefined) =>
  [...row!.querySelectorAll('.f-acct__row > button.yl-set__btn')].map((one) => one.textContent)
const limit = (id: string, label: string, percent: number, more: object = {}) => ({
  id,
  label,
  percent,
  kind: id === 'week' ? ('week' as const) : ('session' as const),
  ...more,
})

describe('Settings › Accounts: what each account offers', () => {
  it('has the one thing to do with an account on its row, and nothing while it is still looked at', () => {
    expect(rows().map((row) => buttonsOf(row))).toEqual([[], [], ['Look again'], ['Sign in']])
    // Work goes on with the one in use: signing in to another one is offered quietly.
    expect(page.querySelectorAll('.f-acct [data-ink]')).toHaveLength(0)
  })

  it('shows how much is used and when it starts over, in the same two places for every account', () => {
    show([
      {
        ...claude,
        accounts: [
          account('default', {
            email: 'me@example.com',
            limits: [
              limit('five_hour', '5 hours', 38, { resetsAt: state.now + 2 * 3_600_000 }),
              limit('week', 'Weekly', 61),
            ],
          }),
          account('acc-2', { label: 'Work', limits: [limit('five_hour', '5 hours', 4)] }),
        ],
      },
    ])
    const [first, second] = rows()
    expect([...first!.querySelectorAll('.f-meter')].map((one) => one.textContent)).toEqual([
      '38% used5h · resets in 2h 0m',
      '61% usedWeekly',
    ])
    expect(second!.querySelectorAll('.f-meter')).toHaveLength(1)
    expect(first!.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext')).toBe(
      '38% used',
    )
  })

  it('says when an account at its limit is back', () => {
    show([
      {
        ...claude,
        accounts: [
          account('default', {
            standing: 'held',
            until: state.now + 60_000,
            limits: [limit('five_hour', '5 hours', 100, { resetsAt: state.now + 60_000 })],
          }),
        ],
      },
    ])
    const meter = rows()[0]!.querySelector('.f-meter')!
    expect(meter.hasAttribute('data-high')).toBe(true)
    expect(meter.textContent).toMatch(/^100% used5h · back /)
  })

  it('shows limits that started over as not read, not as 0%', () => {
    show([
      {
        ...claude,
        accounts: [
          account('default', {
            standing: 'unknown',
            limits: [limit('week', 'Weekly', 20, { resetsAt: state.now - 10_000 })],
          }),
        ],
      },
    ])
    expect(rows()[0]!.querySelector('.f-meter')?.textContent).toBe('Weekly · started over')
  })

  it('lets one press pick the account new chats use, and says which one that is', () => {
    show([{ ...claude, accounts: [account('default', {}), account('acc-2', { label: 'Work' })] }])
    const radios = [...page.querySelectorAll<HTMLElement>('[role="radio"]')]
    expect(radios.map((one) => one.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect([...page.querySelectorAll('.yl-set__tag')].map((one) => one.textContent)).toEqual([
      'New chats',
    ])
    act(() => radios[1]!.click())
    expect(chosen).toEqual([['claude-code', 'acc-2']])
    // The arrow keys do the same.
    act(() => {
      radios[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(chosen).toHaveLength(2)
  })

  it('asks for no choice where there is one account', () => {
    show([{ ...claude, accounts: [account('default', { email: 'me@example.com' })] }])
    expect(page.querySelector('[role="radio"], .yl-set__tag')).toBeNull()
  })

  it('keeps the plan apart from the address, which may be cut', () => {
    show([{ ...claude, accounts: [account('default', { email: 'me@example.com', plan: 'max' })] }])
    const parts = rows()[0]!.querySelectorAll('.f-acct__about > span')
    expect([...parts].map((one) => one.textContent)).toEqual(['me@example.com', ' · Max'])
  })

  it('says a plan once where the account goes by it, and beside a name that was given', () => {
    show([
      {
        ...claude,
        accounts: [
          account('default', { plan: 'max' }),
          account('acc-2', { plan: 'max' }),
          account('acc-3', { plan: 'max', label: 'Work' }),
        ],
      },
    ])
    expect(
      rows().map((row) => [
        row.querySelector('.f-acct__name')?.textContent,
        row.querySelector('.f-acct__about')?.textContent,
      ]),
    ).toEqual([
      ['Max', undefined],
      ['Max 2', undefined],
      ['Work', 'Max'],
    ])
  })

  it('brings an agent’s accounts into view only when they were asked for', () => {
    const seen = vi.fn()
    const real = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      if (this.hasAttribute('data-agent')) seen(this.getAttribute('data-agent'))
    }
    try {
      const go = (find: () => HTMLElement | undefined) => act(() => find()!.click())
      const button = (text: RegExp) => () =>
        [...page.querySelectorAll<HTMLElement>('button, [role="tab"]')].find((one) =>
          text.test(one.getAttribute('aria-label') ?? one.textContent ?? ''),
        )
      go(button(/^Claude Code: models/))
      go(button(/^4 accounts/))
      expect(seen).toHaveBeenCalledExactlyOnceWith('claude-code')
      go(button(/^Usage$/))
      go(button(/^Accounts$/))
      expect(page.querySelector('[data-section]')?.getAttribute('data-section')).toBe('accounts')
      expect(seen).toHaveBeenCalledOnce()
    } finally {
      Element.prototype.scrollIntoView = real
    }
  })

  it('does not say an agent’s name twice where nothing else tells an account', () => {
    show([{ ...claude, accounts: [account('default', {})] }])
    expect(rows()[0]!.querySelector('.f-acct__name')?.textContent).toBe('Your account')
  })

  it('goes on to what the agent is and can, and has nothing of that itself', () => {
    act(() =>
      page
        .querySelector<HTMLElement>('[aria-label="Claude Code: models, connections and skills"]')!
        .click(),
    )
    const tabs = [...page.querySelectorAll('.f-set__tab')].map((one) => one.textContent)
    expect(tabs).toEqual(['Overview', 'Models', 'Connections', 'Skills'])
    // And back: the agent's page leads to its accounts.
    const back = [...page.querySelectorAll<HTMLElement>('.f-set__go')].find((one) =>
      one.textContent?.startsWith('4 accounts'),
    )
    act(() => back!.click())
    expect(page.querySelector('[data-section]')?.getAttribute('data-section')).toBe('accounts')
  })

  it('says a failed check in a sentence, keeping the raw failure on hover', () => {
    const about = rows()[2]!.querySelector('.yl-set__about')!
    expect(about.textContent).toBe('Couldn’t check sign-in. Claude Code did not answer.')
    expect(about.getAttribute('title')).toBe('auth.status failed')
  })

  it('says why an account could not be added under that agent’s accounts', () => {
    const agent = page.querySelector('.f-accts')!
    expect(agent.querySelector('button[aria-label="Add account to Claude Code"]')).not.toBeNull()
    expect(agent.querySelector('[role="alert"]')?.textContent).toBe(
      'Another account is already called “Work”.',
    )
  })

  it('requests a non-forced visible limit read once per signed-in account as it opens, even with partial limits (S089)', () => {
    expect(readLimitsCalls).toEqual([['claude-code', 'default']])
    act(() => root.render(<Settings section="accounts" onClose={() => {}} />))
    expect(readLimitsCalls).toEqual([['claude-code', 'default']])

    // Re-mounting with partial (5-hour only) limits still requests a visible read once.
    readLimitsCalls.length = 0
    show([
      {
        ...claude,
        accounts: [
          account('default', {
            email: 'me@example.com',
            limits: [limit('five_hour', 'Session', 12)],
          }),
          account('metered', { metered: true }),
          account('signed-out', { signedIn: false, standing: 'off' }),
        ],
      },
    ])
    expect(readLimitsCalls).toEqual([['claude-code', 'default']])
  })

  it('offers Sign in on a built-in account with an expired sign-in refusal and hides it for an external API key error (S086)', () => {
    show([
      {
        ...claude,
        accounts: [
          account('default', {
            email: 'me@example.com',
            problem: 'Sign-in expired. Sign in again.',
          }),
          account('ext', {
            label: 'Key',
            problem:
              'Claude Code could not authenticate with its external API key. Check ANTHROPIC_API_KEY.',
          }),
        ],
      },
    ])
    expect(buttonsOf(rows()[0])).toEqual(['Sign in'])
    // Nothing goes on without it.
    expect(rows()[0]!.querySelector('.yl-set__btn')!.hasAttribute('data-ink')).toBe(true)
    expect(rows()[0]!.textContent).toContain('Sign-in expired')
    expect(buttonsOf(rows()[1])).toEqual([])
    // A key that is refused can't be what new chats start on.
    expect(rows()[1]!.querySelector<HTMLButtonElement>('[role="radio"]')!.disabled).toBe(true)
    act(() => rows()[0]!.querySelector<HTMLElement>('.yl-set__btn')!.click())
    expect(signInCalls).toEqual([['claude-code', 'default']])
  })

  it('offers another sign-in in a built-in account’s menu (S086)', () => {
    show([{ ...claude, accounts: [account('default', { email: 'me@example.com' })] }])
    // Claude Code's own sign-in is signed in anew from the row's menu.
    act(() => rows()[0]!.querySelector<HTMLElement>('[aria-label^="More for"]')!.click())
    const again = [...page.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
      one.textContent?.includes('Switch account'),
    )
    act(() => again!.click())
    expect(signInCalls).toEqual([['claude-code', 'default']])
  })
})

describe('Settings › Accounts: agents nobody is signed in to', () => {
  const out = { signedIn: false, standing: 'off' as const }
  const goose = (more: Partial<Agent>, one: Partial<AgentAccount>): Agent => ({
    ...claude,
    id: 'goose',
    name: 'goose',
    login: 'cli',
    addProblem: undefined,
    ...more,
    accounts: [account('default', { standing: 'unknown', ...one })],
  })

  it('stand under the signed-in ones, a button each, and sign in where they stand', () => {
    show([{ ...claude, accounts: [account('default', {})] }, goose({}, out)])
    expect([...page.querySelectorAll('h2')].map((one) => one.textContent)).toContain(
      'Not signed in',
    )
    const row = page.querySelector('.f-acct[data-agent="goose"]')!
    expect(row.querySelector('.yl-set__about')?.textContent).toBe('Asks here or in your browser')
    act(() => row.querySelector<HTMLElement>('.yl-set__btn')!.click())
    expect(signInCalls).toEqual([['goose', 'default']])

    show([goose({}, { ...out, signingIn: 'browser' })])
    expect(page.querySelector('.f-acc-in')?.textContent).toContain(
      'Finish signing in in your browser',
    )
  })

  it('are how one begins while nobody is signed in at all', () => {
    show([goose({ loginOpensPage: true }, out)])
    expect([...page.querySelectorAll('h2')].map((one) => one.textContent)).toContain(
      'Sign in to begin',
    )
    // It promises a page in the browser only where one opens.
    expect(page.querySelector('.yl-set__about')?.textContent).toBe('Opens your browser')
    expect(page.querySelector('[aria-label^="Add account"]')).toBeNull()
  })

  it('say what is wrong with a program that breaks at the start, not “Sign in to it”', () => {
    show([goose({}, { signedIn: null, problem: 'goose exited (code 1): config is broken' })])
    const row = page.querySelector('.f-acct')!
    expect(row.querySelector('.yl-set__about')?.textContent).toBe(
      'Couldn’t check sign-in. goose says: config is broken',
    )
    expect(buttonsOf(row)).toEqual(['Look again', 'Sign in'])
  })

  it('leave out one that has nothing to sign in to', () => {
    show([goose({ login: undefined }, { signedIn: null })])
    expect(page.querySelector('.f-acct')).toBeNull()
    expect(page.textContent).toContain('No agent to sign in to yet')
  })
})
