import { mkdtempSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BackgroundCheckpoints, type Written } from './background-checkpoints.js'
import { DatabaseSync } from './sqlite.js'

describe('copying the write-ahead log beside long work', () => {
  let directory: string
  let location: string
  let db: InstanceType<typeof DatabaseSync>

  beforeEach(() => {
    directory = mkdtempSync(path.join(os.tmpdir(), 'checkpoints-'))
    location = path.join(directory, 'chats.db')
    db = new DatabaseSync(location)
    db.exec('PRAGMA journal_mode = WAL; CREATE TABLE lines (text TEXT)')
  })
  afterEach(() => {
    db.close()
    rmSync(directory, { recursive: true, maxRetries: 10, retryDelay: 100 })
  })

  /** After how many pages a commit here copies the log itself; 0 for never. */
  const ownLimit = () => Object.values(db.prepare('PRAGMA wal_autocheckpoint').get() ?? {})[0]
  const write = async (times: number, written: Written) => {
    const insert = db.prepare('INSERT INTO lines VALUES (?)')
    for (let index = 0; index < times; index += 1) {
      insert.run('x'.repeat(10_000))
      await written()
    }
    return ownLimit()
  }

  it('has a thread copy it, and SQLite again once the work is done', async () => {
    const checkpoints = new BackgroundCheckpoints(db, location, () => false)
    expect(await checkpoints.during((written) => write(12, written))).toBe(0)
    expect(ownLimit()).toBe(1_000)
    // SQLite itself would have left these 120 KB in the log.
    expect(statSync(location).size).toBeGreaterThan(100_000)
    expect(await checkpoints.during((written) => write(12, written))).toBe(0)
    expect(db.prepare('SELECT count(*) AS lines FROM lines').get()).toEqual({ lines: 24 })
  })

  it('leaves short work to SQLite', async () => {
    const checkpoints = new BackgroundCheckpoints(db, location, () => false)
    expect(await checkpoints.during((written) => write(3, written))).toBe(1_000)
  })

  it('goes on without the thread when that cannot open the database', async () => {
    const elsewhere = path.join(directory, 'gone', 'chats.db')
    const checkpoints = new BackgroundCheckpoints(db, elsewhere, () => false)
    expect(await checkpoints.during((written) => write(120, written))).toBe(1_000)
    expect(db.prepare('SELECT count(*) AS lines FROM lines').get()).toEqual({ lines: 120 })
  })
})
