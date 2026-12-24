// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import { commandsFor, ownCommand } from './chat/commands'
import {
  canRun,
  carryEffort,
  effortName,
  keepLevelUnder,
  modelKey,
  modelsNamed,
  parseModelKey,
} from './models'
import type { Model } from './models'

// models.ts reads the agents store, and that store (through the chat store) starts the
// designer's demo chats when there is no host, with timers that start at once. This file ends
// within milliseconds, so those timers could fire after its environment is torn down
// ("window is not defined" from chat/demo.ts on a slow CI runner). The functions tested here
// take their agent as an argument, so the store is left out.
vi.mock('./agents', () => ({
  agentsNow: () => ({ known: false, complete: false, agents: [] }),
  logoFor: () => '',
}))

const scale = (efforts: string[], effort?: string): Model => ({
  id: 'x',
  model: 'x',
  name: 'X',
  efforts,
  ...(effort ? { effort } : {}),
})

const agent = (over: Partial<Agent> = {}): Agent => ({
  id: 'codex',
  name: 'Codex',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [
    { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', efforts: [] },
    { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', efforts: [] },
  ],
  ...over,
})

describe('the picker’s models', () => {
  it('keys a model by its agent and its own id, as the classic client does', () => {
    expect(modelKey('acp:gemini', 'gemini-2.5-pro')).toBe('acp:gemini:gemini-2.5-pro')
    expect(parseModelKey('acp:gemini:gemini-2.5-pro')).toEqual({
      agent: 'acp:gemini',
      model: 'gemini-2.5-pro',
    })
    expect(modelKey('pi:h', 'a/b:c')).toBe('pi:h:a%2Fb%3Ac')
    expect(parseModelKey('pi:h:a%2Fb%3Ac')).toEqual({ agent: 'pi:h', model: 'a/b:c' })
    // The agent's default when it lists no models.
    expect(parseModelKey(modelKey('cursor', ''))).toEqual({ agent: 'cursor', model: '' })
    expect(parseModelKey('nothing')).toBeNull()
  })

  it('carries the effort to another model as the classic client does', () => {
    const four = scale(['low', 'medium', 'high', 'xhigh'], 'medium')
    const three = scale(['low', 'medium', 'high'], 'medium')
    const ultra = scale(['low', 'high', 'max', 'ultra'], 'high')
    // The top stays the top.
    expect(carryEffort('xhigh', four, three)).toBe('high')
    expect(carryEffort('high', three, ultra)).toBe('ultra')
    // A level both have stays.
    expect(carryEffort('medium', four, three)).toBe('medium')
    // Else the same place on the new scale.
    expect(carryEffort('medium', three, ultra)).toBe('max')
    // None to carry, or a model without levels.
    expect(carryEffort('', four, three)).toBe('medium')
    expect(carryEffort('high', four, scale([]))).toBe('')
    expect(carryEffort('weird', undefined, three)).toBe('medium')
  })

  it('carries Persistent only to a model that has it, and no level into it', () => {
    const three = scale(['low', 'medium', 'high'], 'medium')
    const astra = scale(['low', 'medium', 'high', 'ultra', 'persistent'], 'medium')
    // The top is the highest level, never the mode after it.
    expect(carryEffort('high', three, astra)).toBe('ultra')
    expect(carryEffort('ultra', astra, three)).toBe('high')
    expect(carryEffort('persistent', astra, astra)).toBe('persistent')
    // It gives way to the level under it, or to the model's own before there was one.
    expect(carryEffort('persistent', astra, three)).toBe('medium')
    keepLevelUnder('low')
    expect(carryEffort('persistent', astra, three)).toBe('low')
    expect(carryEffort('persistent', undefined, three)).toBe('low')
  })

  it('names levels the box knows and any other readably', () => {
    expect(effortName('xhigh')).toBe('Extra high')
    expect(effortName('minimal')).toBe('Minimal')
    expect(effortName('extra_high')).toBe('Extra High')
    expect(effortName('')).toBe('Default')
  })

  it('finds a model by its id, its name, or a part only it has', () => {
    const codex = agent()
    const named = (typed: string) => modelsNamed(codex, typed).map((one) => one.id)
    expect(named('gpt-5.6-sol')).toEqual(['gpt-5.6-sol'])
    expect(named('GPT-5.6 Terra')).toEqual(['gpt-5.6-terra'])
    expect(named('terra')).toEqual(['gpt-5.6-terra'])
    expect(named('gpt').length).toBeGreaterThan(1)
    expect(named('  ')).toEqual([])
  })

  it('counts an agent as usable while its sign-in is being read', () => {
    expect(canRun(agent())).toBe(true)
    expect(canRun(agent({ installed: false }))).toBe(false)
    expect(canRun(agent({ problem: 'Broken' }))).toBe(false)
    const out = agent().accounts.map((account) => ({ ...account, signedIn: false }))
    expect(canRun(agent({ accounts: out }))).toBe(false)
    const reading = agent().accounts.map((account) => ({ ...account, signedIn: null }))
    expect(canRun(agent({ accounts: reading }))).toBe(true)
  })
})

describe('the chat box’s own commands', () => {
  const names = (list: { name: string }[]) => list.map((one) => one.name)

  it('leaves /fork out where the chat can’t be forked', () => {
    expect(names(commandsFor([], true))).toContain('fork')
    expect(names(commandsFor([], true, { fork: false }))).not.toContain('fork')
    expect(ownCommand('/fork', true, { fork: false })).toBeNull()
    expect(ownCommand('/fork', true)).toEqual({ name: 'fork', rest: '' })
  })

  it("hints the agent in use's models and levels, never another agent's", () => {
    const own = commandsFor([], false, {
      models: ['A', 'B', 'C', 'D', 'E'],
      efforts: ['low', 'medium', 'high'],
    })
    expect(own.find((one) => one.name === 'model')?.hint).toBe('A | B | C | D | …')
    expect(own.find((one) => one.name === 'effort')?.hint).toBe('low … high')
    const plain = commandsFor([], false)
    expect(plain.find((one) => one.name === 'model')?.hint).toBe('<model>')
    // A model with no levels to choose between has no /effort.
    expect(names(commandsFor([], false, { efforts: [] }))).not.toContain('effort')
  })
})
