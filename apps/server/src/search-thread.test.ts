import type { DomainEvent } from '@harness/contracts'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SearchThread } from './search-thread.js'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

const roots: string[] = []
const stores: Store[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const store of stores.splice(0)) {
    store.close()
    await store.stopSearches()
  }
  // Removing the folder fails on Windows while a thread still has the database open.
  for (const root of roots.splice(0)) rmSync(root, { recursive: true })
})

const message = (id: string, text: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId: `turn-${id}`,
    type: 'message',
    role: 'assistant',
    status: 'completed',
    text,
    createdAt: 1,
  },
})

function setup(location?: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'search-thread-'))
  roots.push(root)
  const store = new Store(location ?? path.join(root, 'tastecode.db'))
  stores.push(store)
  store.addProject(root)
  store.addThread({ id: 'chat', projectPath: root, provider: 'codex', title: 'chat' })
  for (let n = 0; n < 40; n += 1)
    store.append('chat', message(`m${n}`, `common words, number ${n}`))
  return store
}

/** The rankings this thread ran itself. */
function rankingsHere(): () => number {
  const statement = new DatabaseSync(':memory:').prepare('SELECT 1')
  const get = vi.spyOn(Object.getPrototypeOf(statement) as { get: () => unknown }, 'get')
  return () =>
    get.mock.contexts.filter((context) =>
      (context as { sourceSQL: string }).sourceSQL.includes('AS search_rowids'),
    ).length
}

it('ranks beside the server and gives the page the server would have ranked', async () => {
  const store = setup()
  const here = rankingsHere()
  const page = await store.searchSessionsAside({ query: 'common', limit: 10 })
  expect(page.results).toHaveLength(10)
  // The next page, and the same words again, come from what is kept.
  const next = await store.searchSessionsAside({
    query: 'common',
    limit: 10,
    cursor: page.nextCursor!,
  })
  expect(next.results).toHaveLength(10)
  await store.searchSessionsAside({ query: 'common', limit: 10 })
  expect(here()).toBe(0)

  // A message that came since is found, as it asks anew.
  store.append('chat', message('later', 'common words, the latest'))
  const again = await store.searchSessionsAside({
    query: 'latest',
    projectPath: store.projects()[0]!.path,
  })
  expect(again.results.map((result) => result.turnId)).toEqual(['turn-later'])
  expect(here()).toBe(0)
  const ids = (results: typeof page.results) => results.map((result) => result.resultId)
  expect(ids((await store.searchSessionsAside({ query: 'common' })).results)).toEqual(
    ids(store.searchSessions({ query: 'common' }).results),
  )
})

it('ranks itself for a database in memory and where the thread cannot open it', async () => {
  const store = setup(':memory:')
  const here = rankingsHere()
  expect((await store.searchSessionsAside({ query: 'common', limit: 5 })).results).toHaveLength(5)
  expect(here()).toBe(1)
  const nowhere = new SearchThread(path.join(os.tmpdir(), 'no such folder', 'no.db'))
  await expect(nowhere.rank('SELECT 1 AS search_rowids', [])).resolves.toBeUndefined()
  await nowhere.stop()
})

it('asks nothing for words that hold none, and ends a search the server closes under', async () => {
  const store = setup()
  expect(await store.searchSessionsAside({ query: ' ... ' })).toEqual({
    results: [],
    nextCursor: null,
  })
  const asked = store.searchSessionsAside({ query: 'common' })
  store.close()
  await expect(asked).rejects.toThrow('The search was stopped.')
  stores.length = 0
  await store.stopSearches()
})
