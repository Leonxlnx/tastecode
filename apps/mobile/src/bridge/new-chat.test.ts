import { describe, expect, it, vi } from 'vitest'
import type { ComposerDefaults } from '@harness/contracts'
import type { NewChatView } from '../view/types'

vi.mock('../../modules/tastecode-link', () => ({
  TasteLink: { readPreference: () => null, writePreference: () => undefined },
}))

vi.mock('../state/app', async () => {
  const { Store } = await import('../store')
  return {
    projects: {
      state: new Store({
        status: 'ready',
        error: undefined,
        activity: {},
        projects: [{ path: '/work/harness', name: 'harness', pinned: false, sessions: [] }],
      }),
    },
    catalog: {
      state: new Store({
        status: 'ready',
        sources: [
          {
            key: 'codex',
            provider: 'codex',
            name: 'Codex',
            capabilities: {
              streaming: true,
              tools: true,
              images: true,
              autoReview: false,
            },
            status: 'ready',
            models: [
              {
                id: 'gpt-5.4',
                displayName: 'GPT-5.4',
                isDefault: true,
                reasoningEfforts: ['medium', 'high'],
                defaultReasoningEffort: 'medium',
                serviceTiers: [],
              },
            ],
          },
          {
            key: 'claude-code',
            provider: 'claude-code',
            name: 'Claude Code',
            capabilities: {
              streaming: true,
              tools: true,
              images: true,
              autoReview: true,
            },
            status: 'ready',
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
          },
        ],
      }),
      defaults: new Store<ComposerDefaults | null>(null),
      hidden: new Store<ReadonlySet<string>>(new Set()),
      load: vi.fn(),
    },
    connection: {
      request: vi.fn(),
      on: () => () => undefined,
      onOpen: () => () => undefined,
    },
    sessions: { acquire: vi.fn(), release: vi.fn() },
  }
})

const { NewChat } = await import('./new-chat')
const app = await import('../state/app')

describe('NewChat shared desktop defaults', () => {
  it('follows the desktop’s latest model, effort, service tier, and permission', () => {
    const views: NewChatView[] = []
    const draft = new NewChat((view) => views.push(view))

    expect(draft.view().setup).toMatchObject({
      sourceKey: 'codex',
      model: 'gpt-5.4',
      access: 'ask',
    })

    app.catalog.defaults.set({
      provider: 'claude-code',
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      serviceTier: 'fast',
      approval: 'full',
    })

    expect(draft.view().setup).toMatchObject({
      sourceKey: 'claude-code',
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      tier: 'fast',
      access: 'full',
    })

    // User can still override locally inside New Chat.
    draft.set({ access: 'auto-review' })
    expect(draft.view().setup.access).toBe('auto-review')
  })
})
