// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import type { Agent, AgentAccount } from '@yolren/contracts'
import { agentOrder } from './order'

const agent = (id: string, signedIn: boolean | null, more: Partial<Agent> = {}): Agent => {
  const account: AgentAccount = {
    id: 'default',
    builtIn: true,
    signedIn,
    limits: [],
    standing: 'unknown',
  }
  return {
    id,
    name: id,
    installed: true,
    active: 'default',
    chosen: 'default',
    accounts: [account],
    login: 'browser',
    ...more,
  }
}
const missing = (id: string) => agent(id, null, { installed: false })
const ids = (agents: Agent[]) => agents.map((one) => one.id).join(' ')

beforeEach(() => localStorage.clear())

describe('the order the agents stand in', () => {
  it('lists the ready ones, then those to sign in to, then those not installed', () => {
    const order = agentOrder()
    const agents = [
      agent('claude-code', true),
      agent('codex', true),
      agent('grok', false),
      missing('opencode'),
      agent('cursor', false),
      agent('antigravity', true),
    ]
    expect(ids(order(agents, true))).toBe('claude-code codex antigravity grok cursor opencode')
  })

  it('counts an agent that can’t take a chat, or whose sign-in ran out, with those that wait', () => {
    const order = agentOrder()
    const expired = agent('claude-code', true)
    expired.accounts[0]!.problem = 'Sign-in expired. Sign in again.'
    const agents = [expired, agent('codex', true, { problem: 'Too old' }), agent('grok', true)]
    expect(ids(order(agents, true))).toBe('grok claude-code codex')
  })

  it('moves nobody while the first answers come in, then once', () => {
    const order = agentOrder()
    const seen = [
      order([agent('claude-code', null), agent('grok', null), agent('codex', null)], false),
      order([agent('claude-code', null), agent('grok', false), agent('codex', null)], false),
      order([agent('claude-code', true), agent('grok', false), agent('codex', null)], false),
      order([agent('claude-code', true), agent('grok', false), agent('codex', true)], true),
    ].map(ids)
    expect(seen).toEqual([
      'claude-code grok codex',
      'claude-code grok codex',
      'claude-code grok codex',
      'claude-code codex grok',
    ])
  })

  it('stands as it stood while an agent is read again, and at the next launch', () => {
    const order = agentOrder()
    order([agent('grok', false), agent('codex', true)], true)
    expect(ids(order([agent('grok', null), agent('codex', null)], true))).toBe('codex grok')
    const next = agentOrder()
    expect(ids(next([agent('grok', null), agent('codex', null)], false))).toBe('codex grok')
    // Signed in to since: up it goes, once that is known for all.
    expect(ids(next([agent('grok', true), agent('codex', true)], true))).toBe('grok codex')
  })

  it('hands back the very list where nothing has to move', () => {
    const agents = [agent('claude-code', true), agent('grok', false)]
    expect(agentOrder()(agents, true)).toBe(agents)
  })
})
