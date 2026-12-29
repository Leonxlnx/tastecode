import { expect, it, vi } from 'vitest'
import { Store } from '../store'

const fake = vi.hoisted(() => ({ request: vi.fn(), key: 'one', paired: [] as (() => void)[] }))
vi.mock('../state/app', async () => {
  const { Limits } = await import('../state/limits')
  const source = (provider: string, name: string, more = {}) => ({
    key: name,
    provider,
    name,
    ...more,
  })
  return {
    limits: new Limits({ request: fake.request } as never),
    pairing: {
      get: () => ({ key: fake.key }),
      subscribe: (listener: () => void) => fake.paired.push(listener),
    },
    catalog: {
      state: new Store({
        status: 'ready',
        sources: [
          source('claude-code', 'Claude Code (Work)', { accountId: 'work' }),
          source('antigravity', 'Antigravity'),
          source('grok', 'Grok'),
          source('acp', 'Demo', { agent: 'demo' }),
          source('api', 'My key', { connectionId: 'key' }),
        ],
      }),
    },
  }
})
import { actions, limitRows, start } from './limits'

it('sends each account in the order of the picker, without what has no plan', async () => {
  fake.request.mockImplementation(async (_: string, { provider }: { provider: string }) => {
    if (provider === 'grok') throw new Error('Offline')
    if (provider === 'antigravity')
      return {
        limitSource: { status: 'unavailable', reason: 'failed', error: 'Could not be read.' },
        limits: [],
      }
    const limits = [
      { label: 'Week', usedPercent: 99.9, resetsAt: 1900000000000 },
      { label: 'Fable weekly', usedPercent: 10, overall: false },
      { label: 'Credit', usedPercent: 0, valueLabel: '4 credits' },
    ]
    return { limitSource: { status: 'ready', checkedAt: Date.now(), limits }, limits }
  })
  const update = vi.fn()
  start(update)
  await actions['limits.show']!({ type: 'limits.show' })
  expect(fake.request.mock.calls.map(([, params]) => params.provider)).toEqual([
    'claude-code',
    'antigravity',
    'grok',
  ])
  const rows = limitRows()
  expect(update).toHaveBeenLastCalledWith('limits', rows)
  expect(rows).toMatchObject([
    {
      id: 'claude-code|work',
      title: 'Claude Code (Work)',
      offered: true,
      windows: [
        { value: '99%', overall: true, sentence: expect.stringContaining('Resets') },
        { value: '10%', overall: false },
        { value: '4 credits', fraction: null },
      ],
    },
    // Not zero usage: nobody knows.
    { title: 'Antigravity', windows: [], note: 'Could not be read.' },
    { title: 'Grok', windows: [], note: 'Offline' },
  ])
  fake.key = 'two'
  fake.paired.forEach((listener) => listener())
  expect(limitRows()).toEqual([])
})
