// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Roster = { agents: Agent[]; known: boolean; complete: boolean }
const roster: { now: Roster } = { now: { agents: [], known: true, complete: true } }
vi.mock('../../agents', async (original) => ({
  ...(await original<object>()),
  agentsNow: () => roster.now,
  logoFor: () => undefined,
}))

const { chosenModel, fixedNow, onFixed, setFixed, startChoices, startOn, startSetup } =
  await import('./fixed')
const { loadChoices, saveChoices } = await import('../../chat/outgoing')
const { rememberChatModel } = await import('../../models')

const agent = (
  id: string,
  models: Partial<NonNullable<Agent['models']>[number]>[],
  over = {},
): Agent =>
  ({
    id,
    name: id,
    installed: true,
    active: 'default',
    chosen: 'default',
    accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
    models: models.map((one) => ({ name: one.id, efforts: ['low', 'high'], ...one })),
    modes: ['ask', 'auto', 'full'],
    ...over,
  }) as unknown as Agent
const claude = agent('claude-code', [
  { id: 'opus', name: 'Opus', default: true, efforts: ['low', 'high', 'max'] },
  { id: 'haiku', name: 'Haiku', efforts: [] },
])
const codex = agent('codex', [{ id: 'gpt-a', name: 'GPT A', default: true }], {
  modes: ['ask', 'full'],
})
const signedOut = (one: Agent): Agent =>
  ({
    ...one,
    accounts: [{ ...one.accounts[0], signedIn: false, standing: 'signed-out' }],
  }) as unknown as Agent
const here = (agents: Agent[], over: Partial<Roster> = {}) =>
  (roster.now = { agents, known: true, complete: true, ...over })

const CODEX = { key: 'codex:gpt-a', name: 'GPT A' }

beforeEach(() => {
  localStorage.clear()
  here([claude, codex])
})

describe('with nothing chosen', () => {
  it('a new chat starts on what was picked last', () => {
    expect(fixedNow()).toEqual({})
    expect(chosenModel()).toBeNull()
    expect(startOn()).toBe('claude-code:opus')
    rememberChatModel('codex:gpt-a')
    saveChoices({ effort: 'low', mode: 'full', questions: false, wait: 5 })
    expect(startOn()).toBe('codex:gpt-a')
    expect(startChoices()).toEqual(loadChoices())
    expect(startSetup()).toEqual({
      agent: 'codex',
      model: 'gpt-a',
      effort: 'low',
      mode: 'full',
      questions: false,
      wait: 5,
    })
  })

  it('or where the kept choice cannot be read', () => {
    for (const kept of [
      '{',
      '7',
      'null',
      '{"model":"x","mode":"root","place":"moon","effort":4}',
    ]) {
      localStorage.setItem('yolren.chat.starts', kept)
      expect(fixedNow()).toEqual({})
    }
  })
})

describe('a chosen model', () => {
  it('holds whatever is picked in another chat', () => {
    setFixed({ model: CODEX })
    rememberChatModel('claude-code:opus')
    expect(chosenModel()).toEqual({ id: 'codex:gpt-a' })
    expect(startOn()).toBe('codex:gpt-a')
    expect(startSetup()).toMatchObject({ agent: 'codex', model: 'gpt-a' })
  })

  it('goes back to the last one used', () => {
    rememberChatModel('claude-code:opus')
    setFixed({ model: CODEX, effort: 'low' })
    setFixed({ model: undefined })
    expect(fixedNow()).toEqual({ effort: 'low' })
    expect(startOn()).toBe('claude-code:opus')
  })

  it('is the same one under another id of its agent', () => {
    here([claude, agent('codex', [{ id: 'gpt-b' }, { id: 'openai/gpt-a', name: 'GPT A' }])])
    setFixed({ model: CODEX })
    expect(chosenModel()).not.toBe('gone')
    expect(startOn()).toMatch(/^codex:.*gpt-a$/)
  })

  it.each([
    ['its agent is signed out', () => here([claude, signedOut(codex)])],
    ['its agent is not installed', () => here([claude, { ...codex, installed: false } as Agent])],
    ['its agent is not there at all', () => here([claude])],
    ['its agent lists it no more', () => here([claude, agent('codex', [{ id: 'gpt-b' }])])],
    [
      'it was hidden from the picker',
      () => here([claude, agent('codex', [{ id: 'gpt-a', hidden: true }, { id: 'gpt-b' }])]),
    ],
  ])('gives way to the last one used when %s, and comes back', (_, leave) => {
    rememberChatModel('claude-code:haiku')
    setFixed({ model: CODEX })
    leave()
    expect(chosenModel()).toBe('gone')
    expect(startOn()).toBe('claude-code:haiku')
    expect(startSetup()).toMatchObject({ agent: 'claude-code', model: 'haiku' })
    expect(fixedNow().model).toEqual(CODEX)
    here([claude, codex])
    expect(startOn()).toBe('codex:gpt-a')
  })

  it('is waited for while the agents are asked: no other for a moment', () => {
    rememberChatModel('claude-code:opus')
    setFixed({ model: CODEX })
    here([], { known: false, complete: false })
    expect(chosenModel()).toBe('waiting')
    expect(startOn()).toBe('')
    here([claude], { complete: false })
    expect(startOn()).toBe('')
    // Its own agent has answered: no need for the others.
    here([codex], { complete: false })
    expect(startOn()).toBe('codex:gpt-a')
  })
})

describe('a chosen effort and permissions', () => {
  it('hold whatever is picked in another chat, each on its own', () => {
    setFixed({ effort: 'max' })
    saveChoices({ effort: 'low', mode: 'auto', questions: true, wait: null })
    expect(startChoices()).toEqual({ effort: 'max', mode: 'auto', questions: true, wait: null })
    setFixed({ mode: 'full' })
    expect(startSetup()).toEqual({
      agent: 'claude-code',
      model: 'opus',
      effort: 'max',
      mode: 'full',
    })
    setFixed({ effort: undefined, mode: undefined })
    expect(startChoices()).toEqual(loadChoices())
  })

  it('leave the last pick as it is', () => {
    saveChoices({ effort: 'low', mode: 'auto', questions: true, wait: null })
    setFixed({ effort: 'max', mode: 'full' })
    expect(loadChoices()).toMatchObject({ effort: 'low', mode: 'auto' })
  })

  it('are only ever what the model has and its agent can do', () => {
    setFixed({ model: CODEX, effort: 'max', mode: 'auto' })
    const setup = startSetup()
    expect(['low', 'high']).toContain(setup.effort)
    expect(setup.mode).toBe('ask')
    setFixed({ model: { key: 'claude-code:haiku', name: 'Haiku' } })
    expect(startSetup().effort).toBe('')
  })
})

describe('where it is kept', () => {
  it('is on the disk at once, so a restart finds it', async () => {
    const keepStorage = vi.fn<() => void>()
    vi.stubGlobal('harness', { keepStorage })
    setFixed({ model: CODEX, effort: 'low', mode: 'full', place: 'worktree' })
    expect(keepStorage).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
    vi.resetModules()
    const again = await import('./fixed')
    expect(again.fixedNow()).toEqual({
      model: CODEX,
      effort: 'low',
      mode: 'full',
      place: 'worktree',
    })
  })

  it('is told to who listens, also when another window chose', () => {
    const heard = vi.fn<() => void>()
    const stop = onFixed(heard)
    setFixed({ mode: 'full' })
    expect(heard).toHaveBeenCalledTimes(1)
    localStorage.setItem('yolren.chat.starts', '{"mode":"auto"}')
    window.dispatchEvent(new StorageEvent('storage', { key: 'yolren.chat.starts' }))
    expect(heard).toHaveBeenCalledTimes(2)
    expect(fixedNow()).toEqual({ mode: 'auto' })
    window.dispatchEvent(new StorageEvent('storage', { key: 'something.else' }))
    expect(heard).toHaveBeenCalledTimes(2)
    stop()
    setFixed({ mode: undefined })
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('is one object until something changes, for a page that draws it', () => {
    setFixed({ mode: 'full' })
    expect(fixedNow()).toBe(fixedNow())
  })
})
