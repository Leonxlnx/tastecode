// @vitest-environment happy-dom
import type { Agent, AgentAccount } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'

// The spinner paints in a worker, which the test page has none of.
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { agentLine } = await import('./agent-line')

const NOW = 1_000_000
const account = (more: Partial<AgentAccount> = {}): AgentAccount => ({
  id: 'default',
  builtIn: true,
  signedIn: true,
  limits: [],
  standing: 'ready',
  ...more,
})
const agent = (accounts: AgentAccount[], more: Partial<Agent> = {}): Agent => ({
  id: 'any',
  name: 'Any agent',
  installed: true,
  active: 'default',
  chosen: 'default',
  login: 'browser',
  accounts,
  ...more,
})
const week = { id: 'week', label: 'Weekly', percent: 99, kind: 'week' as const }
const line = (one: Agent) => agentLine(one, NOW, 'used')

describe('what an agent’s row in the list says', () => {
  it('never says “No account yet” of an agent that is signed in', () => {
    // It is signed in, but does not say as whom.
    expect(line(agent([account()]))).toEqual({ about: 'Signed in', signsIn: false })
    expect(line(agent([account({ metered: true })]))).toEqual({
      about: 'Billed by use',
      signsIn: false,
    })
    expect(line(agent([account({ signedIn: null })]))).toEqual({
      about: 'Checking',
      signsIn: false,
    })
  })

  it('does not check for good an agent that has no sign-in of its own', () => {
    // One of your own, or a key's: nobody can be asked whether it is signed in.
    expect(line(agent([account({ signedIn: null })], { login: undefined }))).toEqual({
      about: 'Ready',
      signsIn: false,
    })
  })

  it('offers Sign in, and nothing beside it, where nobody is signed in', () => {
    expect(line(agent([account({ signedIn: false, standing: 'off' })]))).toEqual({
      about: 'No account yet',
      signsIn: true,
    })
  })

  it('does not say that nobody is signed in where the check itself failed', () => {
    const broken = account({ signedIn: null, problem: 'goose exited (code 1): config is broken' })
    expect(line(agent([broken]))).toEqual({ about: 'Couldn’t check sign-in', signsIn: true })
  })

  it('has who it is under the name and how that stands at the end', () => {
    expect(
      line(agent([account({ email: 'me@example.com', plan: 'pro', limits: [week] })])),
    ).toEqual({
      about: 'me@example.com · Pro',
      state: { text: '99% used', high: true },
      signsIn: false,
    })
    expect(line(agent([account({ limits: [week] })]))).toEqual({
      about: 'Signed in',
      state: { text: '99% used', high: true },
      signsIn: false,
    })
  })

  it('says a plan once where it is all that is known of an account', () => {
    expect(line(agent([account({ plan: 'max' })])).about).toBe('Max')
  })

  it('says a problem alone, not that it is signed in as well', () => {
    const broken = line(
      agent([account({ signedIn: null, problem: 'auth.status failed' })], { login: undefined }),
    )
    expect(broken.about).toBe('')
    expect(broken.state?.high).toBe(true)
  })
})
