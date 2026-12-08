/**
 * The least of a roster the chat half can run on: the server's providers (`providers.list`)
 * as sources, each with what it can do. No agents of a provider, no API connections, no
 * models and no accounts: the agents half's `roster.ts` has those and takes this one's place.
 * It stays for the chat half's tests and for a build without the agents half.
 */
import type { ProviderStatus } from './dev'
import { sourceId } from './sources'
import type { Connection, RosterStore, Source } from './types'

const sourceOf = (provider: ProviderStatus): Source => ({
  id: sourceId({ provider: provider.id }),
  ref: { provider: provider.id },
  name: provider.displayName,
  installed: provider.installed,
  version: provider.version,
  auth: provider.auth,
  capabilities: provider.capabilities,
  models: [],
  modelsState: 'ready',
})

export function createStubRoster(connection: Connection): RosterStore {
  const listeners = new Set<() => void>()
  let known = false
  let sources: Source[] = []
  let reading: Promise<void> | undefined

  const read = () =>
    (reading ??= connection
      .request('providers.list', {})
      .then(({ providers }) => {
        known = true
        sources = providers.map(sourceOf)
        for (const listener of listeners) listener()
      })
      .catch(() => {
        // Not read: the next reconnect asks again.
      })
      .finally(() => {
        reading = undefined
      }))

  void read()
  connection.onResync(() => void read())

  return {
    get known() {
      return known
    },
    sources: () => sources,
    source: (id) => sources.find((source) => source.id === id),
    defaults() {
      const first =
        sources.find((source) => source.installed && source.auth === 'authenticated') ??
        sources.find((source) => source.installed)
      return first ? { source: first.id, model: '' } : undefined
    },
    activeAccount: () => undefined,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
