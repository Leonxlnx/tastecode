// @vitest-environment happy-dom
import type { Agent, AgentAccount, AgentLimit } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { nameOf, resets, shortNameOf, tightest, when } from './agents'

const account = (id: string, change: Partial<AgentAccount> = {}): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  plan: 'Max',
  limits: [],
  standing: 'ready',
  ...change,
})

const agent = (accounts: AgentAccount[]): Agent => ({
  id: 'claude-code',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts,
})

const names = (one: Agent) => one.accounts.map((each) => nameOf(one, each))

describe('nameOf', () => {
  it('numbers the second and later unnamed accounts on one plan', () => {
    expect(names(agent([account('default'), account('a2'), account('a3')]))).toEqual([
      'Max',
      'Max 2',
      'Max 3',
    ])
  })

  it('lets a name or an address win, and numbers only those that still read alike', () => {
    const one = agent([
      account('default'),
      account('a2', { label: 'Work' }),
      account('a3', { email: 'me@example.com' }),
      account('a4'),
    ])
    expect(names(one)).toEqual(['Max', 'Work', 'me@example.com', 'Max 2'])
  })

  it('keeps a single account and different plans unnumbered', () => {
    expect(names(agent([account('default')]))).toEqual(['Max'])
    expect(names(agent([account('default'), account('a2', { plan: 'Pro' })]))).toEqual([
      'Max',
      'Pro',
    ])
  })

  it('counts in the order of the list, whichever account is in use', () => {
    const one = agent([account('default'), account('a2'), account('a3')])
    const later = { ...one, active: 'a3' }
    expect(nameOf(later, later.accounts[2]!)).toBe('Max 3')
    // The first takes a name: the other two are the plan's first and second.
    const named = agent([account('default', { label: 'Home' }), account('a2'), account('a3')])
    expect(names(named)).toEqual(['Home', 'Max', 'Max 2'])
  })

  it('numbers accounts not signed in the same way', () => {
    const one = agent([
      account('default', { signedIn: false, plan: undefined }),
      account('a2', { signedIn: false, plan: undefined }),
      account('a3', { signedIn: false, plan: undefined }),
    ])
    expect(names(one)).toEqual(['Claude Code', 'New account', 'New account 2'])
  })
})

describe('the limit an account is told by', () => {
  const limit = (label: string, percent: number, kind: AgentLimit['kind']): AgentLimit => ({
    id: label,
    label,
    percent,
    kind,
  })
  const told = (limits: AgentLimit[]) => tightest(account('default', { limits }))?.label

  it('is the fullest that every model shares, never the limit of one model', () => {
    expect(
      told([
        limit('Session', 10, 'session'),
        limit('Weekly', 40, 'week'),
        limit('Opus weekly', 90, 'model'),
      ]),
    ).toBe('Weekly')
  })

  it('is the fullest of all where the plan is split by family', () => {
    expect(
      told([
        limit('Gemini 5 hours', 0, 'session'),
        limit('Gemini weekly', 1, 'week'),
        limit('Claude and GPT 5 hours', 0, 'model'),
        limit('Claude and GPT weekly', 7, 'model'),
      ]),
    ).toBe('Claude and GPT weekly')
  })

  it('is the one the account is back with, where several are full', () => {
    const at = (hours: number) => Date.now() + hours * 3_600_000
    const limits = (session: number, week: number): AgentLimit[] => [
      { ...limit('Session', 100, 'session'), resetsAt: at(session) },
      { ...limit('Weekly', 100, 'week'), resetsAt: at(week) },
    ]
    const back = (limits: AgentLimit[]) =>
      tightest(
        account('default', { limits, until: Math.max(...limits.map((one) => one.resetsAt!)) }),
      )?.label
    expect(back(limits(2, 77))).toBe('Weekly')
    expect(back(limits(4, 1))).toBe('Session')
    // No time known for one of them, so none for the account: the first, as ever.
    expect(told(limits(2, 77))).toBe('Session')
  })
})

describe('shortNameOf', () => {
  const short = (accounts: AgentAccount[]) =>
    accounts.map((each) => shortNameOf(agent(accounts), each))

  it('leaves out the end of an address while the accounts still read apart', () => {
    expect(
      short([
        account('default', { email: 'sam@work.example' }),
        account('a2', { email: 'kim@home.example' }),
      ]),
    ).toEqual(['sam', 'kim'])
  })

  it('keeps the whole address when two signed-in accounts would read the same', () => {
    expect(
      short([
        account('default', { email: 'sam@work.example' }),
        account('a2', { email: 'Sam@home.example' }),
      ]),
    ).toEqual(['sam@work.example', 'Sam@home.example'])
    // Neither with an account that took the short name for itself.
    expect(
      short([account('default', { email: 'sam@work.example' }), account('a2', { label: 'Sam' })]),
    ).toEqual(['sam@work.example', 'Sam'])
  })

  it('needs no whole address beside a signed-out account or one with the same address', () => {
    expect(
      short([
        account('default', { email: 'sam@work.example' }),
        account('a2', { email: 'sam@home.example', signedIn: false }),
      ])[0],
    ).toBe('sam')
    expect(
      short([
        account('default', { email: 'sam@work.example' }),
        account('a2', { email: 'sam@work.example' }),
      ]),
    ).toEqual(['sam', 'sam'])
  })

  it('never cuts a name the user gave', () => {
    expect(short([account('default', { label: 'team@night', email: 'sam@work.example' })])).toEqual(
      ['team@night'],
    )
  })
})

describe('when', () => {
  const now = new Date(2026, 11, 23, 15, 0).getTime()
  const inDays = (days: number, hour = 14) => new Date(2026, 11, 23 + days, hour, 0)
  const weekday = (date: Date) => new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(date)
  const clock = (date: Date) =>
    new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date)
  const dayMonth = (date: Date) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      day: 'numeric',
      month: 'short',
    }).formatToParts(date)
    return parts.filter((part) => part.type !== 'literal').map((part) => part.value)
  }

  it('says the clock today and the weekday in the days after', () => {
    expect(when(inDays(0, 18).getTime(), now)).toBe(clock(inDays(0, 18)))
    for (const days of [1, 5])
      expect(when(inDays(days).getTime(), now)).toBe(
        `${weekday(inDays(days))} ${clock(inDays(days))}`,
      )
  })

  it('says the date once a weekday would read as this week', () => {
    for (const days of [6, 7, 28]) {
      const said = when(inDays(days).getTime(), now)
      expect(said).not.toContain(weekday(inDays(days)))
      for (const part of dayMonth(inDays(days))) expect(said).toContain(part)
      expect(resets(inDays(days).getTime(), now)).toBe(`Resets ${said}`)
    }
  })

  it('names days and months in English, whatever the computer speaks', () => {
    expect(when(inDays(2).getTime(), now)).toMatch(/^Friday /)
    expect(when(inDays(8).getTime(), now)).toMatch(/^Dec 31, /)
  })
})
