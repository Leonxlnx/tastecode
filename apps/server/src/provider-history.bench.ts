import { afterAll, bench, describe } from 'vitest'
import type { ProviderHistorySession, ProviderHistorySource } from '@harness/contracts'
import { ProviderHistory } from './provider-history.js'
import { Store } from './store.js'

const SESSION_COUNT = 4_000
const OPTIONS = { iterations: 40, time: 0, warmupIterations: 5, warmupTime: 0 }
const store = new Store(':memory:')
store.addProject(process.cwd())
const sessions: ProviderHistorySession[] = Array.from({ length: SESSION_COUNT }, (_, index) => ({
  id: `session-${index}`,
  workspacePath: process.cwd(),
  title: `Saved session ${index}`,
  createdAt: 1_000 + index,
  updatedAt: 2_000 + index,
  revision: '1',
}))
const source: ProviderHistorySource = { list: async () => sessions, read: async () => [] }
const history = new ProviderHistory(store, [{ provider: 'codex', history: source }], {
  isBusy: () => false,
  changed: () => {},
  log: () => {},
})
// The first scan imports every session as a chat. The scans measured below find
// nothing new, which is what the server's background refresh does every 15 seconds.
await history.refresh()

describe('provider history refresh', () => {
  bench(
    `rescans ${SESSION_COUNT} imported sessions that did not change`,
    async () => {
      await history.refresh()
    },
    OPTIONS,
  )
})

afterAll(async () => {
  await history.close()
  store.close()
})
