import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

/** What each database lacks that a store of today writes. */
const WITHOUT_LAST_LINES = `ALTER TABLE threads DROP COLUMN last_said;
  DROP TABLE seen_changes;`
const WITHOUT_GOING_ON = `ALTER TABLE subagent_runs DROP COLUMN options_json;
  ALTER TABLE subagent_runs DROP COLUMN restarts;`
const ORIGINS = {
  'the release 0.5.1': `${WITHOUT_LAST_LINES} ${WITHOUT_GOING_ON}
    DROP TABLE run_group_runs; DROP TABLE run_groups; DROP TABLE history_runs;
    DROP TABLE thread_deletions; DROP TABLE withdrawn_prompts;
    ALTER TABLE subagent_runs DROP COLUMN follow_up;
    ALTER TABLE threads DROP COLUMN worktree_removal;
    ALTER TABLE threads DROP COLUMN checkout_project_chat;
    ALTER TABLE usage_events DROP COLUMN provider;
    ALTER TABLE usage_events DROP COLUMN account_id;`,
  'the test builds 0.6.4 to 0.6.10': WITHOUT_GOING_ON,
  'dev of 2026-12-24': WITHOUT_LAST_LINES,
}

let folder: string
beforeEach(() => (folder = mkdtempSync(path.join(os.tmpdir(), 'store-origins-'))))
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const said = (store: Store, id: string, text: string) =>
  store.append(id, {
    type: 'item.completed',
    item: {
      id: `item-${text}`,
      turnId: 'turn-1',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      text,
      createdAt: 0,
    },
  })

it.each(Object.entries(ORIGINS))('opens a database of %s and keeps what is in it', (_, older) => {
  const file = path.join(folder, 'store.db')
  const run = {
    itemId: 'run-1',
    parentThreadId: 'main',
    shortId: 'a1',
    turnId: 'turn-1',
    provider: 'codex' as const,
    task: 'Write the tests',
    state: 'completed' as const,
    snapshot: { id: 'a1', state: 'completed' as const, provider: 'codex' as const },
    createdAt: 10,
    finishedAt: 20,
  }
  const first = new Store(file)
  first.addProject('/repo')
  first.addThread({ id: 'main', projectPath: '/repo', provider: 'codex', title: 'Main' })
  said(first, 'main', 'Before.')
  first.subagents.add(run)
  first.close()
  const raw = new DatabaseSync(file)
  raw.exec(older)
  raw.close()

  // Opened twice: the second start finds everything there already.
  for (const round of [1, 2]) {
    const store = new Store(file)
    try {
      expect(store.history('main')).toHaveLength(round)
      expect(store.subagents.get('run-1')).toMatchObject({ task: 'Write the tests' })
      said(store, 'main', `Round ${round}.`)
      expect(store.sidebarThreads()[0]?.lastSaid).toBe(`Round ${round}.`)
      const next = { ...run, itemId: `next-${round}`, shortId: `b${round}`, restarts: 1 }
      store.subagents.add({ ...next, options: { effort: 'high' } })
      expect(store.subagents.get(next.itemId)).toMatchObject({
        restarts: 1,
        options: { effort: 'high' },
      })
    } finally {
      store.close()
    }
  }
  const after = new DatabaseSync(file)
  const tables = after.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all()
  after.close()
  expect(tables.map((table) => (table as { name: string }).name)).toEqual(
    expect.arrayContaining(['seen_changes', 'run_groups', 'history_runs', 'thread_deletions']),
  )
})
