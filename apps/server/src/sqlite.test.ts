import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { DatabaseSync, isDiskFull, isStorageFailure } from './sqlite.js'

describe('SQLite startup', () => {
  it('loads SQLite quietly, restores the warning handler, and keeps other warnings visible', () => {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `
          import assert from 'node:assert/strict'
          const emitWarning = process.emitWarning
          const { DatabaseSync } = await import(${JSON.stringify(new URL('./sqlite.ts', import.meta.url).href)})
          assert.equal(process.emitWarning, emitWarning)
          const db = new DatabaseSync(':memory:')
          try {
            db.exec('CREATE TABLE probe (value TEXT)')
            db.prepare('INSERT INTO probe VALUES (?)').run('saved')
            assert.equal(db.prepare('SELECT value FROM probe').get().value, 'saved')
          } finally {
            db.close()
          }
          process.emitWarning('Other experimental feature', 'ExperimentalWarning')
          process.emitWarning('Other warning')
        `,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
    )
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).not.toContain('SQLite is an experimental feature')
    expect(result.stderr).toContain('ExperimentalWarning: Other experimental feature')
    expect(result.stderr).toContain('Warning: Other warning')
  })
})

describe('SQLite failures', () => {
  const failure = (run: () => void): unknown => {
    try {
      run()
    } catch (error) {
      return error
    }
    throw new Error('nothing failed')
  }

  it('tells a full disk from a statement the database refuses', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE note (id INTEGER PRIMARY KEY, text TEXT NOT NULL)')
      const refused = failure(() => db.exec('INSERT INTO note (text) VALUES (NULL)'))
      expect([isStorageFailure(refused), isDiskFull(refused)]).toEqual([false, false])

      db.exec('PRAGMA max_page_count = 2')
      const full = failure(() => db.exec('INSERT INTO note (text) VALUES (zeroblob(100000))'))
      expect([isStorageFailure(full), isDiskFull(full)]).toEqual([true, true])
    } finally {
      db.close()
    }
    expect(isStorageFailure(new Error('database or disk is full'))).toBe(false)
  })
})
