import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ReadAhead } from './read-ahead.js'
import { Store } from './store.js'

const roots: string[] = []
afterEach(() => {
  // Removing the folder fails on Windows while a thread still has the database open.
  for (const root of roots.splice(0)) rmSync(root, { recursive: true })
})

function database(texts: readonly string[]) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'read-ahead-'))
  roots.push(root)
  const location = path.join(root, 'tastecode.db')
  const store = new Store(location)
  store.addProject(root)
  store.addThread({ id: 'thread', projectPath: root, provider: 'codex', title: 'Saved' })
  const seqs = texts.map((text) =>
    store.append('thread', { type: 'thread.error', threadId: 'thread', message: text }),
  )
  return { store, location, seqs }
}

it('reads the rows a clean-up is about to delete, as many as fit', async () => {
  const large = 'x'.repeat(9_000_000)
  const { store, location, seqs } = database([large, large, 'small', 'small'])
  const ahead = new ReadAhead(location)
  // Two large ones are enough for now.
  expect(await ahead.events(seqs)).toBe(2)
  expect(await ahead.events(seqs.slice(1))).toBe(1)
  expect(await ahead.events(seqs.slice(2))).toBe(2)
  expect(await ahead.events([])).toBe(0)
  await ahead.stop()
  store.close()
})

it('lets the clean-up go on without the thread', async () => {
  expect(await new ReadAhead(':memory:').events([1, 2, 3])).toBe(3)
  const { store, location, seqs } = database(['small', 'small'])
  const ahead = new ReadAhead(path.join(path.dirname(location), 'gone', 'tastecode.db'))
  expect(await ahead.events(seqs)).toBe(2)
  expect(await ahead.events(seqs)).toBe(2)
  await ahead.stop()
  store.close()
})
