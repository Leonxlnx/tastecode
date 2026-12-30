// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// No agents heard from: the chat box's helpers only read and write what's kept.
vi.mock('../../agents', () => ({
  agentsNow: () => ({ agents: [], known: true, complete: true }),
  logoFor: () => undefined,
}))

const { readComposerDefaults, resetComposerDefaults } = await import('../../engine/agents/defaults')
const { choseNothing, onChoicesSeeded, ownDefaults, seedChoices, seededOf, shareChoices } =
  await import('./choices')
const { loadChoices, saveChoices } = await import('../../chat/outgoing')
const { loadRecent, rememberChatModel, rememberModel } = await import('../../models')
const { setFast } = await import('../agentset/fast')
const { setFixed } = await import('./fixed')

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

  it('applies a live phone change even when startup found local choices', async () => {
    saveChoices({ effort: 'high', mode: 'ask', questions: false, wait: null })
    const on = vi.fn()
    const changed = vi.fn()
    const stop = onChoicesSeeded(changed)
    await readComposerDefaults({ on, request: async () => ({ defaults: null }) } as never)
    const [channel, notify] = on.mock.calls[0]!
    expect(channel).toBe('composer.defaults')
    notify({ defaults: leons })
    expect(changed).toHaveBeenCalledWith({
      model: 'claude-code:haiku',
      effort: 'low',
      mode: 'review',
      fast: false,
    })
    expect(loadChoices()).toMatchObject({ effort: 'low', mode: 'review', questions: false })
    stop()
  })

  /** A server that pushes every change back to the window, as the real one does. */
  async function server(kept: unknown) {
    let push = (_: unknown) => {}
    const saved: unknown[] = []
    await readComposerDefaults({
      on: (_channel: string, listener: typeof push) => (push = listener),
      request: async (method: string, params: { defaults?: unknown }) => {
        if (method === 'composer.defaults') return { defaults: kept }
        saved.push(params.defaults)
        push({ defaults: { ...(params.defaults as object), accountId: 'active' } })
        return {}
      },
    } as never)
    return { saved, push: (defaults: unknown) => push({ defaults }) }
  }
  const mine = { provider: 'codex', model: 'gpt-a', effort: 'high', approval: 'full' } as const
  const pickMine = () => {
    rememberChatModel('codex:gpt-a')
    saveChoices({ effort: 'high', mode: 'full', questions: true, wait: null })
  }

  it('tell the server what is picked here, once, and not as another device’s change', async () => {
    const { saved } = await server(null)
    const heard = vi.fn()
    const stop = onChoicesSeeded(heard)
    pickMine()
    expect(ownDefaults()).toEqual(mine)
    shareChoices()
    shareChoices()
    expect(saved).toEqual([mine])
    expect(heard).not.toHaveBeenCalled()
    stop()
  })

  it('end on the pick the server took last when a phone picks at the same moment', async () => {
    let push = (_: unknown) => {}
    let answered = (_: unknown) => {}
    await readComposerDefaults({
      on: (_channel: string, listener: typeof push) => (push = listener),
      request: (method: string) =>
        method === 'composer.defaults'
          ? Promise.resolve({ defaults: null })
          : new Promise((resolve) => (answered = resolve)),
    } as never)
    pickMine()
    shareChoices()
    push({ defaults: leons })
    expect(loadRecent()[0]).toBe('claude-code:haiku')
    push({ defaults: mine })
    answered({})
    expect(loadRecent()[0]).toBe('codex:gpt-a')
    expect(ownDefaults()).toEqual(mine)
  })

  it('bring the server up to date with a window that chose before it was told', async () => {
    pickMine()
    expect((await server(leons)).saved).toEqual([mine])
    expect(loadRecent()[0]).toBe('codex:gpt-a')
  })

  it('take up what a phone picked while the window was closed', async () => {
    pickMine()
    await server(mine)
    resetComposerDefaults()
    const { saved } = await server(leons)
    expect(saved).toEqual([])
    expect(loadRecent()[0]).toBe('claude-code:haiku')
    expect(loadChoices()).toMatchObject({ effort: 'low', mode: 'review' })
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

  describe('with something chosen for every new chat', () => {
    const phones = { ...leons, model: 'opus' } as const

    it('say so at once, and again where a phone picks something else', async () => {
      pickMine()
      const { saved, push } = await server(mine)
      setFixed({ effort: 'low' })
      const wanted = { ...mine, effort: 'low' }
      expect(saved).toEqual([wanted])
      const heard = vi.fn()
      const stop = onChoicesSeeded(heard)
      push(phones)
      // Kept as the last pick, with the chosen effort in its place.
      expect(loadRecent()[0]).toBe('claude-code:opus')
      expect(loadChoices()).toMatchObject({ effort: 'low', mode: 'review' })
      expect(heard).toHaveBeenLastCalledWith({
        model: 'claude-code:opus',
        effort: 'low',
        mode: 'review',
        fast: false,
      })
      stop()
      push({ ...phones, effort: 'max' })
      expect(saved.at(-1)).toMatchObject({ model: 'opus', effort: 'low', approval: 'auto-review' })
    })

    it('hand a phone the chosen permissions back, whatever it picked', async () => {
      pickMine()
      const { saved, push } = await server(mine)
      setFixed({ mode: 'ask' })
      saved.length = 0
      push(phones)
      expect(saved).toEqual([
        { provider: 'claude-code', model: 'opus', effort: 'low', approval: 'ask' },
      ])
    })

    it('answer the same pick once in a while: two computers never go on for ever', async () => {
      pickMine()
      const { saved, push } = await server(mine)
      setFixed({ mode: 'ask' })
      saved.length = 0
      const theirs = { ...phones, effort: 'high' }
      for (let i = 0; i < 5; i += 1) push(theirs)
      expect(saved).toHaveLength(1)
    })

    it('go back to the last pick on the server too', async () => {
      pickMine()
      const { saved } = await server(mine)
      setFixed({ mode: 'ask' })
      setFixed({ mode: undefined })
      expect(saved.at(-1)).toEqual(mine)
    })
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
