// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The agents as the window last heard them: each test sets its own roster.
const roster = vi.hoisted(() => ({ agents: [] as Agent[], known: true, complete: false }))
vi.mock('./agents', () => ({
  agentsNow: () => roster,
  logoFor: () => '',
}))

const {
  loadRecent,
  modelById,
  modelEntries,
  rememberChatModel,
  rememberModel,
  startModel,
  usable,
} = await import('./models')
const { runs } = await import('./chat/outgoing')
const about = await import('./features/agentset/about')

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

describe('the shared model roster', () => {
  it('shares the roster without formatting the model facts again', ({ onTestFinished }) => {
    const facts = vi.spyOn(about, 'factsOf')
    onTestFinished(() => facts.mockRestore())
    const one = agent('a', true, ['m'])
    one.models![0]!.released = '2026-09-22'
    roster.agents = [one]
    roster.complete = true

    const providers = usable(roster.agents, true)
    const entries = modelEntries(providers)
    const entry = modelById('a:m')
    expect(entry.provider).toBe(providers[0])
    expect(entry.facts).toContainEqual({
      id: 'released',
      label: 'Released',
      value: 'September 2026',
    })
    expect(usable(roster.agents, true)).toBe(providers)
    expect(modelEntries(providers)).toBe(entries)
    expect(modelById('a:m')).toBe(entry)
    expect(facts).toHaveBeenCalledTimes(1)
  })

  it('updates prices and hidden models with the next agent and drops signed-out accounts', () => {
    roster.complete = true
    const one = agent('a', true, ['new', 'old'])
    roster.agents = [one]
    const before = usable(roster.agents, true)
    const old = modelById('a:old')
    const changed = {
      ...one,
      models: one.models!.map((model) => ({
        ...model,
        hidden: model.id === 'new',
        price: { input: 1, output: 20 },
      })),
    }
    roster.agents = [changed]
    const after = usable(roster.agents, true)
    expect(after).not.toBe(before)
    expect(after[0]!.models.map((model) => model.id)).toEqual(['a:old'])
    expect(modelById('a:old')).not.toBe(old)
    expect(modelById('a:old').facts).toContainEqual({ id: 'cost', label: 'Cost', bars: 4 })
    expect(modelById('a:new').id).toBe('a:new')
    roster.agents = [{ ...changed, accounts: [account(false)] }]
    expect(usable(roster.agents, true)).toEqual([])
  })

  it('checks the active account until the full roster arrives', () => {
    const one = agent('a', true, ['m'])
    one.accounts.push({ ...account(false), id: 'other', builtIn: false })
    expect(usable([one], true, false)).toHaveLength(1)
    const switched = [{ ...one, active: 'other' }]
    expect(usable(switched, true, false)).toEqual([])
    expect(usable(switched, true, true)).toHaveLength(1)
    expect(usable(switched, false)).toEqual([])
  })
})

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

  it('stays the chat box’s own when a side chat or a schedule picks another', () => {
    // Kept before the chat box's own was: the newest of the recent ones was it.
    lastUsed('claude-code:sonnet')
    rememberModel('codex:gpt-b')
    expect(startModel()).toBe('claude-code:sonnet')
    expect(loadRecent()[0]).toBe('codex:gpt-b')
    rememberChatModel('claude-code:opus')
    rememberModel('codex:gpt-b')
    expect(startModel()).toBe('claude-code:opus')
    // Nothing picked for a chat yet: the default, not the side chat's.
    localStorage.clear()
    rememberModel('codex:gpt-b')
    expect(startModel()).toBe('codex:gpt-a')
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

describe('older generations', () => {
  const lineage = (id: string, family?: string, isDefault = false) => ({
    id,
    name: id,
    efforts: [],
    ...(family ? { family } : {}),
    ...(isDefault ? { default: true } : {}),
  })
  const older = (models: ReturnType<typeof lineage>[]) => {
    roster.complete = true
    roster.agents = [{ ...agent('x', true, []), models }]
    return usable(roster.agents, true)[0]!
      .models.filter((m) => m.older)
      .map((m) => m.model)
  }

  it('folds what the Claude Code adapter lists behind its current generation', () => {
    // The families and order of the adapter's live fixture (adapter-claude-code adapter.test.ts).
    expect(
      older([
        lineage('claude-fable-5-1[1m]', 'claude-fable'),
        lineage('claude-opus-5-5', 'claude-opus', true),
        lineage('claude-sonnet-5-5', 'claude-sonnet'),
        lineage('claude-haiku-5-5', 'claude-haiku'),
        lineage('claude-fable-5[1m]', 'claude-fable'),
        lineage('opus[1m]', 'claude-opus'),
        lineage('sonnet', 'claude-sonnet'),
        lineage('claude-opus-4-8', 'claude-opus'),
        lineage('claude-opus-4-7', 'claude-opus'),
        lineage('claude-opus-4-6', 'claude-opus'),
        lineage('claude-sonnet-4-6', 'claude-sonnet'),
        lineage('claude-opus-4-5', 'claude-opus'),
        lineage('haiku', 'claude-haiku'),
      ]),
    ).toEqual([
      'claude-fable-5[1m]',
      'opus[1m]',
      'sonnet',
      'claude-opus-4-8',
      'claude-opus-4-7',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
      'claude-opus-4-5',
      'haiku',
    ])
  })

  it('folds what the Codex adapter lists (codex-cli 0.163)', () => {
    expect(
      older([
        lineage('gpt-6-astra', 'gpt-astra'),
        lineage('gpt-6.1-sol', 'gpt-sol', true),
        lineage('gpt-5.6-terra', 'gpt-terra'),
        lineage('gpt-6-luna', 'gpt-luna'),
        lineage('gpt-6-sol', 'gpt-sol'),
        lineage('gpt-5.6-sol', 'gpt-sol'),
        lineage('gpt-5.6-luna', 'gpt-luna'),
        lineage('codex-auto'),
      ]),
    ).toEqual(['gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-luna'])
  })

  it('folds what the Grok adapter lists', () => {
    expect(
      older([
        lineage('grok-4.7', 'grok', true),
        lineage('grok-4.7-build-fast', 'grok-build-fast'),
        lineage('grok-4.6', 'grok'),
        lineage('grok-4.5', 'grok'),
      ]),
    ).toEqual(['grok-4.6', 'grok-4.5'])
  })

  it('keeps every model of an agent that names no families, and the default', () => {
    expect(older([lineage('a'), lineage('b'), lineage('c')])).toEqual([])
    expect(older([lineage('new', 'f'), lineage('old', 'f', true)])).toEqual([])
  })
})
