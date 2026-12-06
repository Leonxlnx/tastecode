import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectFolders } from './provider-history.js'
import { Store } from './store.js'

// Pass-through spies: the file system answers as usual, and the test counts the stats.
vi.mock('node:fs', { spy: true })

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('stats the folders of sessions that are no project once across history refreshes', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tastecode-project-folders-'))
  roots.push(root)
  const folder = (name: string) => {
    const created = path.join(root, name)
    mkdirSync(created)
    return created
  }
  const store = new Store(':memory:')
  try {
    store.addProject(folder('project'))
    const elsewhere = ['one', 'two', 'three'].map(folder)
    // Each refresh asks a new ProjectFolders.
    const first = new ProjectFolders(store)
    for (const session of elsewhere) expect(first.project(session)).toBeUndefined()
    expect(vi.mocked(statSync)).toHaveBeenCalled()

    vi.mocked(statSync).mockClear()
    const next = new ProjectFolders(store)
    for (const session of elsewhere) expect(next.project(session)).toBeUndefined()
    expect(vi.mocked(statSync)).not.toHaveBeenCalled()
  } finally {
    store.close()
  }
})
