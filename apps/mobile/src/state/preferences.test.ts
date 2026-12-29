import { expect, it, vi } from 'vitest'
import type { Connection } from '../link/connection'
import { preferences, watchPreferences, whileWorking } from './preferences'
import { Store } from '../store'

it('follows Send, ignores a late read, and clears the previous computer on disconnect', async () => {
  const status = new Store({ phase: 'open' })
  const on = vi.fn()
  const gap = vi.fn()
  const request = vi
    .fn()
    .mockResolvedValueOnce({ whileWorking: 'queue' })
    .mockResolvedValueOnce({ whileWorking: 'now' })
  watchPreferences({ status, on, onGap: gap, onOpen: vi.fn(), request } as unknown as Connection)
  on.mock.calls[0]![1]({ whileWorking: 'now' })
  await Promise.resolve()
  expect(whileWorking()).toBe('now')
  status.set({ phase: 'waiting' })
  expect(preferences.get()).toBeNull()
  expect(whileWorking()).toBe('queue')
  status.set({ phase: 'open' })
  gap.mock.calls[0]![0]()
  await Promise.resolve()
  expect(whileWorking()).toBe('now')
})
