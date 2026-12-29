import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComposerDefaults } from '@harness/contracts'
import type { Connection } from '../link/connection'
import type { NewChatView } from '../view/types'

const state = vi.hoisted(() => {
  const openListeners = new Set<() => void>()
  const channels = new Map<string, Set<(data: unknown) => void>>()
  let serverDefaults: ComposerDefaults | null = null
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  let failStart = false

  return {
    openListeners,
    channels,
    requests,
    get serverDefaults() {
      return serverDefaults
    },
    set serverDefaults(value: ComposerDefaults | null) {
      serverDefaults = value
    },
    get failStart() {
      return failStart
    },
    set failStart(value: boolean) {
      failStart = value
    },
    reopen() {
      for (const listener of openListeners) listener()
    },
    push(channel: string, data: unknown) {
      for (const listener of channels.get(channel) ?? []) listener(data)
    },
    reset() {
      requests.length = 0
      failStart = false
    },
  }
})

vi.mock('../../modules/tastecode-link', () => ({
  TasteLink: { readPreference: () => null, writePreference: () => undefined },
}))

vi.mock('../state/app', async () => {
  const { Store } = await import('../store')
  const { Catalog } = await import('../state/catalog')
  const fakeConnection = {
    request: vi.fn(async (method: string, params: Record<string, unknown>) => {
      state.requests.push({ method, params })
      if (method === 'composer.defaults') {
        // Return a fresh object every time, just like JSON.parse on reconnect.
        return { defaults: state.serverDefaults ? { ...state.serverDefaults } : null }
      }
      if (method === 'models.hidden') return { keys: [] }
      if (method === 'providers.roster') return { keys: ['codex', 'claude-code'] }
      if (method === 'accounts.list') return { accounts: [], active: {} }
      if (method === 'providers.list') {
        return {
          providers: [
            {
              id: 'codex',
              displayName: 'Codex',
              installed: true,
              auth: 'authenticated',
              capabilities: { streaming: true, tools: true, images: true, autoReview: false },
            },
            {
              id: 'claude-code',
              displayName: 'Claude Code',
              installed: true,
              auth: 'authenticated',
              capabilities: { streaming: true, tools: true, images: true, autoReview: true },
            },
          ],
        }
      }
      if (method === 'models.list') {
        if (params['provider'] === 'codex') {
          return {
            models: [
              {
                id: 'gpt-5.4-small',
                displayName: 'GPT-5.4 Small',
                isDefault: true,
                reasoningEfforts: ['low', 'medium', 'high'],
                defaultReasoningEffort: 'medium',
                serviceTiers: [{ id: 'fast', label: 'Fast' }],
              },
              {
                id: 'gpt-5.4-big',
                displayName: 'GPT-5.4 Big',
                isDefault: false,
                reasoningEfforts: ['low', 'medium', 'high'],
                defaultReasoningEffort: 'high',
                serviceTiers: [{ id: 'fast', label: 'Fast' }],
              },
            ],
          }
        }
        return {
          models: [
            {
              id: 'claude-opus-5-5',
              displayName: 'Opus 5.5',
              isDefault: true,
              reasoningEfforts: ['medium', 'high', 'xhigh'],
              defaultReasoningEffort: 'high',
              serviceTiers: [{ id: 'fast', label: 'Fast' }],
            },
          ],
        }
      }
      if (method === 'thread.start') {
        if (state.failStart) throw new Error('start refused')
        return { threadId: 'thread-started' }
      }
      if (method === 'composer.setDefaults') return {}
      if (method === 'thread.rename' || method === 'backgroundModel.generateTitle') return {}
      throw new Error(`unexpected method: ${method}`)
    }),
    on: (channel: string, listener: (data: unknown) => void) => {
      const set = state.channels.get(channel) ?? new Set()
      set.add(listener)
      state.channels.set(channel, set)
      return () => set.delete(listener)
    },
    onOpen: (listener: () => void) => {
      state.openListeners.add(listener)
      return () => state.openListeners.delete(listener)
    },
    onGap: () => () => undefined,
    pairing: { key: 'mac' },
    status: { get: () => ({ phase: 'open' }) },
  } as unknown as Connection

  const catalog = new Catalog(fakeConnection)
  return {
    connection: fakeConnection,
    catalog,
    projects: {
      state: new Store({
        status: 'ready',
        error: undefined,
        activity: {},
        projects: [{ path: '/work/harness', name: 'harness', pinned: false, sessions: [] }],
      }),
      touch: vi.fn(),
      refreshSoon: vi.fn(),
    },
    sessions: {
      acquire: () => ({
        addLocalMessage: () => 'local:1',
        send: vi.fn(async () => undefined),
      }),
      release: vi.fn(),
    },
  }
})

const { NewChat } = await import('./new-chat')
const app = await import('../state/app')

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const desktopDefaults: ComposerDefaults = {
  provider: 'claude-code',
  model: 'claude-opus-5-5',
  effort: 'xhigh',
  serviceTier: 'fast',
  approval: 'full',
}

describe('S099: NewChat preserves user picks across reconnects', () => {
  beforeEach(async () => {
    state.reset()
    state.serverDefaults = { ...desktopDefaults }
    app.catalog.defaults.set(null)
    state.reopen()
    await settle()
  })

  it('keeps picked model, effort, standard tier, and ask access after reconnect', async () => {
    const views: NewChatView[] = []
    const draft = new NewChat((view) => views.push(view))
    draft.open('/work/harness')

    expect(draft.view().setup).toMatchObject({
      sourceKey: 'claude-code',
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      tier: 'fast',
      access: 'full',
    })

    draft.set({ sourceKey: 'codex', model: 'gpt-5.4-small' })
    draft.set({ effort: 'low' })
    draft.set({ tier: null })
    draft.set({ access: 'ask' })

    const pushesBeforeReconnect = views.length
    state.reopen()
    await settle()

    expect(draft.view().setup).toMatchObject({
      sourceKey: 'codex',
      model: 'gpt-5.4-small',
      effort: 'low',
      tier: null,
      access: 'ask',
    })
    // Reconnect re-read identical defaults and should not have overwritten the draft.
    expect(views.slice(pushesBeforeReconnect).every((v) => v.setup.access === 'ask')).toBe(true)

    await draft.start('Hello', [])
    const startReq = state.requests.find((r) => r.method === 'thread.start')
    expect(startReq?.params).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.4-small',
      effort: 'low',
      approval: 'ask',
    })
    expect(startReq?.params['serviceTier']).toBeUndefined()
  })

  it('applies genuinely changed desktop defaults only to untouched fields', async () => {
    const draft = new NewChat(() => undefined)
    draft.open('/work/harness')

    // User overrides only access level; model/source/effort/tier stay untouched.
    draft.set({ access: 'ask' })

    state.push('composer.defaults', {
      defaults: {
        provider: 'codex',
        model: 'gpt-5.4-big',
        effort: 'medium',
        approval: 'full',
      },
    })

    expect(draft.view().setup).toMatchObject({
      sourceKey: 'codex',
      model: 'gpt-5.4-big',
      effort: 'medium',
      tier: null,
      access: 'ask',
    })
  })

  it('does not let another default model overwrite effort or tier on a picked model', () => {
    const draft = new NewChat(() => undefined)
    draft.open('/work/harness')

    draft.set({ sourceKey: 'codex', model: 'gpt-5.4-small' })
    expect(draft.view().setup).toMatchObject({
      sourceKey: 'codex',
      model: 'gpt-5.4-small',
      effort: 'medium',
      tier: 'fast',
      access: 'full',
    })

    // Desktop changes defaults to a different provider/model with effort 'high' and no tier.
    state.push('composer.defaults', {
      defaults: {
        provider: 'claude-code',
        model: 'claude-opus-5-5',
        effort: 'high',
        approval: 'auto',
      },
    })

    expect(draft.view().setup).toMatchObject({
      sourceKey: 'codex',
      model: 'gpt-5.4-small',
      effort: 'medium',
      tier: 'fast',
      access: 'auto',
    })
  })

  it('starts the next new chat on the last pick, whichever device made it', () => {
    const draft = new NewChat(() => undefined)
    draft.open('/work/harness')
    draft.set({ sourceKey: 'codex', model: 'gpt-5.4-small' })
    expect(state.requests.at(-1)).toMatchObject({
      method: 'composer.setDefaults',
      params: { defaults: { provider: 'codex', model: 'gpt-5.4-small' } },
    })
    const mac = { provider: 'claude-code', model: 'claude-opus-5-5', effort: 'high' } as const
    state.push('composer.defaults', { defaults: { ...mac, approval: 'auto' } })
    // What was picked in this new chat stays while it is open.
    expect(draft.view().setup).toMatchObject({ sourceKey: 'codex', model: 'gpt-5.4-small' })

    draft.open('/work/harness')
    expect(draft.view().setup).toMatchObject({
      sourceKey: 'claude-code',
      model: 'claude-opus-5-5',
      access: 'auto',
    })
  })

  it('keeps picks made before initial shared defaults arrive on first connect', async () => {
    app.catalog.defaults.set(null)
    const draft = new NewChat(() => undefined)
    draft.open('/work/harness')

    draft.set({ sourceKey: 'codex', model: 'gpt-5.4-small' })
    draft.set({ access: 'ask' })

    // First connection now delivers desktop defaults.
    state.reopen()
    await settle()

    expect(draft.view().setup).toMatchObject({
      sourceKey: 'codex',
      model: 'gpt-5.4-small',
      access: 'ask',
    })
  })

  it('clears picked tracking on a fresh draft or successful start, but not on failed start', async () => {
    const draft = new NewChat(() => undefined)
    draft.open('/work/harness')
    draft.set({ access: 'ask' })

    // Failed start keeps the current draft's picked protection intact.
    state.failStart = true
    await expect(draft.start('Oops', [])).rejects.toThrow('start refused')
    state.push('composer.defaults', {
      defaults: {
        provider: 'codex',
        model: 'gpt-5.4-big',
        effort: 'high',
        approval: 'full',
      },
    })
    expect(draft.view().setup.access).toBe('ask')

    // Successful start clears picked tracking for the next draft.
    state.failStart = false
    await draft.start('Ship it', [])

    // A reconnect with identical defaults still does not clobber the draft.
    state.serverDefaults = {
      provider: 'codex',
      model: 'gpt-5.4-big',
      effort: 'high',
      approval: 'full',
    }
    state.reopen()
    await settle()
    expect(draft.view().setup.access).toBe('ask')

    // Starting a fresh draft allows genuinely new desktop defaults to take effect.
    draft.open('/work/harness')
    state.push('composer.defaults', {
      defaults: {
        provider: 'claude-code',
        model: 'claude-opus-5-5',
        effort: 'xhigh',
        serviceTier: 'fast',
        approval: 'auto',
      },
    })
    expect(draft.view().setup).toMatchObject({
      sourceKey: 'claude-code',
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      tier: 'fast',
      access: 'auto',
    })
  })
})
