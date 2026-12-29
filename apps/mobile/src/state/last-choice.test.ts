import { beforeEach, expect, it, vi } from 'vitest'
import type { ComposerDefaults } from '@harness/contracts'

const fake = vi.hoisted(() => ({
  defaults: null as ComposerDefaults | null,
  phase: 'open',
  key: 'mac',
  open: [] as (() => void)[],
  request: vi.fn(async (_method: string, _params: unknown) => ({})),
}))
vi.mock('./app', () => ({
  catalog: {
    defaults: {
      get: () => fake.defaults,
      set: (next: ComposerDefaults | null) => (fake.defaults = next),
    },
  },
  connection: {
    get pairing() {
      return { key: fake.key }
    },
    status: { get: () => ({ phase: fake.phase }) },
    onOpen: (listener: () => void) => fake.open.push(listener),
    request: fake.request,
  },
}))
const { shareChoice } = await import('./last-choice')

const last = (): unknown => fake.request.mock.lastCall?.[1]
beforeEach(() => {
  fake.request.mockClear()
  fake.phase = 'open'
  fake.key = 'mac'
  fake.defaults = {
    provider: 'antigravity',
    model: 'gemini',
    effort: 'xhigh',
    serviceTier: 'fast',
    approval: 'full',
  }
})

it('makes a model picked here the next chat’s on the computer, keeping effort and access', () => {
  shareChoice({ source: { provider: 'claude-code', accountId: 'team' }, model: 'opus' })
  expect(fake.request).toHaveBeenCalledWith('composer.setDefaults', {
    defaults: {
      provider: 'claude-code',
      accountId: 'team',
      model: 'opus',
      effort: 'xhigh',
      approval: 'full',
    },
  })
})

it('builds one pick on the one before it, without waiting for the computer', () => {
  shareChoice({ source: { provider: 'codex' }, model: 'astra' })
  shareChoice({ effort: 'low' })
  shareChoice({ approval: 'ask' })
  expect(last()).toEqual({
    defaults: { provider: 'codex', model: 'astra', effort: 'low', approval: 'ask' },
  })
})

it('sets the standard speed, and keeps the speed when only the effort changes', () => {
  shareChoice({ effort: 'low' })
  expect(last()).toMatchObject({ defaults: { serviceTier: 'fast' } })
  shareChoice({ serviceTier: null })
  expect(last()).not.toHaveProperty('defaults.serviceTier')
})

it('tells an offline pick once the same computer is back, and never another one', () => {
  fake.phase = 'waiting'
  shareChoice({ effort: 'low' })
  shareChoice({ effort: 'medium' })
  expect(fake.request).not.toHaveBeenCalled()
  fake.phase = 'open'
  for (const listener of fake.open) listener()
  expect(fake.request).toHaveBeenCalledTimes(1)
  expect(last()).toMatchObject({ defaults: { effort: 'medium' } })

  fake.phase = 'waiting'
  shareChoice({ effort: 'low' })
  fake.phase = 'open'
  fake.key = 'other'
  for (const listener of fake.open) listener()
  expect(fake.request).toHaveBeenCalledTimes(1)
})

it('has nothing to say about an effort before any model was ever picked', () => {
  fake.defaults = null
  shareChoice({ effort: 'low' })
  expect(fake.request).not.toHaveBeenCalled()
})

it('keeps the local pick when an older computer rejects composer.setDefaults', async () => {
  fake.request.mockRejectedValueOnce(new Error('unknown method'))
  shareChoice({ source: { provider: 'claude-code', accountId: 'team' }, model: 'haiku' })
  await Promise.resolve()
  expect(fake.defaults).toMatchObject({
    provider: 'claude-code',
    accountId: 'team',
    model: 'haiku',
  })
})
