// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// No agents heard from: the chat box's helpers only read and write what's kept.
vi.mock('../../agents', () => ({
  agentsNow: () => ({ agents: [], known: true, complete: true }),
  logoFor: () => undefined,
}))

const { readComposerDefaults, resetComposerDefaults } = await import('../../engine/agents/defaults')
const { choseNothing, onChoicesSeeded, seedChoices, seededOf } = await import('./choices')
const { loadChoices, saveChoices } = await import('../../chat/outgoing')
const { loadRecent, rememberModel } = await import('../../models')
const { setFast } = await import('../agentset/fast')

/** Leon's, as 0.5.1 left them on the server. */
const leons = {
  provider: 'claude-code',
  accountId: 'ultra2-be3acd',
  model: 'haiku',
  effort: 'low',
  approval: 'auto-review',
} as const

const fastOn = () => localStorage.getItem('yolren.models.fast') === 'on'

beforeEach(() => {
  localStorage.clear()
  resetComposerDefaults()
})

describe('composer defaults', () => {
  it("start a window that chose nothing where 0.5.1's new chats did", () => {
    expect(choseNothing()).toBe(true)
    expect(seedChoices(leons)).toEqual({
      model: 'claude-code:haiku',
      effort: 'low',
      mode: 'review',
      fast: false,
    })
    expect(loadRecent()[0]).toBe('claude-code:haiku')
    expect(loadChoices()).toEqual({ effort: 'low', mode: 'review', questions: true, wait: null })
    expect(fastOn()).toBe(false)
    expect(choseNothing()).toBe(false)
  })

  it("leave a window's own choices alone", () => {
    saveChoices({ effort: 'max', mode: 'full', questions: false, wait: null })
    expect(seedChoices(leons)).toBeNull()
    expect(loadChoices()).toEqual({ effort: 'max', mode: 'full', questions: false, wait: null })
    expect(localStorage.getItem('yolren.models.recent')).toBeNull()
  })

  it("name an agent's, a connection's and the provider's default model, and the fast tier", () => {
    expect(
      seededOf({
        provider: 'acp',
        agent: 'kimi',
        model: 'kimi-code/k3',
        approval: 'full',
      }),
    ).toEqual({ model: 'acp:kimi:kimi-code%2Fk3', mode: 'full', fast: false })
    expect(
      seededOf({ provider: 'api', connectionId: 'c1', model: 'gpt-x', approval: 'ask' }).model,
    ).toBe('api:c1:gpt-x')
    expect(seededOf({ provider: 'codex', approval: 'auto', serviceTier: 'priority' })).toEqual({
      model: 'codex:automatic',
      mode: 'auto',
      fast: true,
    })
    seedChoices({
      provider: 'codex',
      model: 'gpt-6.1-sol',
      approval: 'auto',
      serviceTier: 'priority',
    })
    expect(fastOn()).toBe(true)
  })

  it('are read from the server once and told to an open box, only when they were kept', async () => {
    const heard: unknown[] = []
    const stop = onChoicesSeeded((seeded) => heard.push(seeded))
    const request = vi.fn(async () => ({ defaults: leons }))
    await readComposerDefaults({ request } as never)
    expect(request).toHaveBeenCalledWith('composer.defaults', {})
    expect(heard).toEqual([
      { model: 'claude-code:haiku', effort: 'low', mode: 'review', fast: false },
    ])
    // The next launch: the window has its own choices now.
    resetComposerDefaults()
    await readComposerDefaults({ request } as never)
    expect(heard).toHaveLength(1)
    stop()
  })

  it('come to nothing where the server keeps none or cannot say', async () => {
    const heard: unknown[] = []
    onChoicesSeeded((seeded) => heard.push(seeded))
    await readComposerDefaults({ request: async () => ({ defaults: null }) } as never)
    await readComposerDefaults({
      request: async () => {
        throw new Error('unknown method')
      },
    } as never)
    expect(heard).toEqual([])
    expect(choseNothing()).toBe(true)
  })

  it('know where each of the chat box helpers keeps its choice', () => {
    rememberModel('codex:gpt-a')
    expect(choseNothing()).toBe(false)
    localStorage.clear()
    saveChoices({ effort: 'high', mode: 'ask', questions: true, wait: null })
    expect(choseNothing()).toBe(false)
    localStorage.clear()
    setFast(false)
    expect(choseNothing()).toBe(false)
  })
})
