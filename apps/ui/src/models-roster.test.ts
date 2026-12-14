// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The agents as the window last heard them: each test sets its own roster.
const roster = vi.hoisted(() => ({ agents: [] as Agent[], known: true, complete: false }))
vi.mock('./agents', () => ({
  agentsNow: () => roster,
  logoFor: () => '',
}))

const { modelById, startModel, usable } = await import('./models')
const { runs } = await import('./chat/outgoing')

const account = (signedIn: boolean | null): Agent['accounts'][number] => ({
  id: 'default',
  builtIn: true,
  signedIn,
  limits: [],
  standing: 'ready',
})
const agent = (id: string, signedIn: boolean | null, models: string[]): Agent => ({
  id,
  name: id,
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [account(signedIn)],
  models: models.map((model, at) => ({
    id: model,
    name: model.toUpperCase(),
    efforts: ['low', 'high'],
    ...(at === 0 ? { default: true } : {}),
  })),
})

beforeEach(() => {
  localStorage.clear()
  roster.known = true
  roster.complete = false
  // The roster's order: OpenCode first (its list is the quickest to come), signed out.
  roster.agents = [
    agent('opencode', false, ['big-pickle']),
    agent('codex', true, ['gpt-a', 'gpt-b']),
    agent('claude-code', true, ['opus', 'sonnet']),
  ]
})

const lastUsed = (key: string) =>
  localStorage.setItem('yolren.models.recent', JSON.stringify([key]))

describe('the chat box before the first full roster', () => {
  it('sends nothing and picks no model while no sign-in has answered, even with models listed', () => {
    // Sign-ins not answered yet: every agent's state is still unknown.
    roster.agents = roster.agents.map((one) => ({ ...one, accounts: [account(null)] }))
    lastUsed('codex:gpt-a')
    expect(startModel()).toBe('')
    expect(runs('codex:gpt-a')).toBeNull()
    expect(runs('')).toBeNull()
    // The chip's look while nothing is known: no name, no agent (so no "not signed in" note).
    expect(modelById('codex:gpt-a')).toMatchObject({ name: '', provider: { id: '' } })
    expect(usable(roster.agents, roster.known, roster.complete)).toEqual([])
  })

  it('starts at once on the model used last when its agent has answered signed in and lists it', () => {
    // Claude Code's sign-in hasn't answered; Codex's has: used last, Codex's GPT-B.
    roster.agents = roster.agents.map((one) =>
      one.id === 'claude-code' ? { ...one, accounts: [account(null)] } : one,
    )
    lastUsed('codex:gpt-b')
    expect(startModel()).toBe('codex:gpt-b')
    expect(runs('codex:gpt-b')).toEqual({ agent: 'codex', model: 'gpt-b' })
    expect(modelById('codex:gpt-b')).toMatchObject({ name: 'GPT-B', provider: { id: 'codex' } })
    // The picker fills in with the agents already known to be ready, and only those.
    expect(usable(roster.agents, roster.known, roster.complete).map((one) => one.id)).toEqual([
      'codex',
    ])
    // One whose sign-in hasn't answered can't be sent to yet.
    expect(runs('claude-code:opus')).toBeNull()
  })

  it('still waits when the agent used last is signed out, gone, or doesn’t list that model', () => {
    // Codex is ready, but it wasn't used last: the box doesn't start on it before the roster.
    for (const key of ['opencode:big-pickle', 'cursor:composer', 'codex:retired']) {
      lastUsed(key)
      expect(startModel()).toBe('')
      expect(runs(key)).toBeNull()
    }
    // Nothing used yet: waits for the roster too.
    localStorage.clear()
    expect(startModel()).toBe('')
  })

  it('still waits when the agent used last hasn’t answered its sign-in', () => {
    roster.agents = roster.agents.map((one) =>
      one.id === 'claude-code' ? { ...one, accounts: [account(null)] } : one,
    )
    lastUsed('claude-code:opus')
    expect(startModel()).toBe('')
    expect(runs('claude-code:opus')).toBeNull()
  })

  it('sends once it is in', () => {
    roster.agents = roster.agents.map((one) => ({ ...one, accounts: [account(null)] }))
    roster.complete = true
    expect(runs('codex:gpt-a')).toEqual({ agent: 'codex', model: 'gpt-a' })
    expect(modelById('codex:gpt-a')).toMatchObject({ name: 'GPT-A', provider: { id: 'codex' } })
  })
})

describe('the model a new box starts on', () => {
  beforeEach(() => {
    roster.complete = true
  })

  it('is the one used last when its agent can run', () => {
    lastUsed('claude-code:sonnet')
    expect(startModel()).toBe('claude-code:sonnet')
  })

  it('is that agent’s default when the model used last is gone', () => {
    lastUsed('claude-code:retired')
    expect(startModel()).toBe('claude-code:opus')
  })

  it('is never another agent’s because its list came first: the first that can run, in order', () => {
    // Used last: OpenCode, signed out. Not OpenCode's model, and not by whose list came first.
    lastUsed('opencode:big-pickle')
    expect(startModel()).toBe('codex:gpt-a')
    // Nothing used yet: the first agent that can run, in the roster's order.
    localStorage.clear()
    expect(startModel()).toBe('codex:gpt-a')
  })

  it('keeps the one used last when no agent can run (the box says why)', () => {
    roster.agents = roster.agents.map((one) => ({ ...one, accounts: [account(false)] }))
    lastUsed('claude-code:opus')
    expect(startModel()).toBe('claude-code:opus')
    expect(runs(startModel())).toBeNull()
  })
})

describe('an agent that never reports its sign-in', () => {
  it('is not held back for good once the roster is in', () => {
    roster.agents = [agent('acp:gemini', null, ['gemini-pro'])]
    lastUsed('acp:gemini:gemini-pro')
    expect(runs('acp:gemini:gemini-pro')).toBeNull()
    roster.complete = true
    expect(startModel()).toBe('acp:gemini:gemini-pro')
    expect(runs('acp:gemini:gemini-pro')).toEqual({ agent: 'acp:gemini', model: 'gemini-pro' })
  })

  it('one that says it is signed out is still held back', () => {
    roster.complete = true
    expect(runs('opencode:big-pickle')).toBeNull()
  })
})
