import { expect, it, vi } from 'vitest'
import { actions } from './automation'
vi.mock('../../modules/tastecode-link', () => ({ TasteLink: {} }))
vi.mock('../state/app', () => ({
  catalog: {
    state: {
      get: () => ({
        sources: [
          {
            status: 'ready',
            provider: 'codex',
            name: 'Agent',
            models: [
              { id: 'retired', displayName: 'Retired', deprecated: true },
              { id: 'active', displayName: 'Active' },
            ],
          },
        ],
      }),
    },
    hidden: { get: () => new Set(['unrelated']) },
  },
}))
it('never offers retired models when another model is hidden', () => {
  expect(actions['automation.options']!({ type: 'automation.options' })).toEqual([
    expect.objectContaining({ title: 'Active' }),
  ])
})
