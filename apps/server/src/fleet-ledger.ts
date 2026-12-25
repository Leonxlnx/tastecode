import { z } from 'zod'
import {
  FleetJobSchema,
  FleetShareSchema,
  FleetWorkflowSchema,
  type FleetJob,
  type FleetShare,
  type FleetWorkflow,
} from '@harness/contracts'
import { DatabaseSync } from './sqlite.js'
import type { DeviceSnapshot } from './device-snapshot.js'

// A damaged ledger must never launch a job. Leave it intact for recovery.
const SavedStep = z.object({
  job: FleetJobSchema,
  version: z.string(),
  group: z.number().int().nonnegative(),
  ask: z.boolean(),
  approved: z.boolean().optional(),
  minutes: FleetShareSchema.shape.minutes,
  /** Set before a submit leaves this process. A missing reply requires reconciliation. */
  submitted: z.boolean().optional(),
  remoteId: z.string().optional(),
  deadline: z.number().optional(),
})
export type Entry = z.infer<typeof SavedStep>
const SavedRun = z.object({
  id: z.string(),
  request: z.string(),
  intent: z.string(),
  steps: SavedStep.array().min(1).max(12),
})
export type Run = z.infer<typeof SavedRun>

export function finished(job: FleetJob) {
  return (
    job.state === 'passed' ||
    job.state === 'failed' ||
    job.state === 'cancelled' ||
    job.state === 'unknown'
  )
}

/** A local ledger for the lifetime of the app profile. A run and the exact code
 * it will send become durable together. Pairing keys never enter this database. */
export class FleetLedger {
  readonly db: DatabaseSync
  readonly runs: Run[]
  shares: FleetShare[]
  workflows: FleetWorkflow[]

  constructor(file: string) {
    this.db = new DatabaseSync(file, { allowExtension: false })
    try {
      this.db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,request TEXT NOT NULL UNIQUE,intent TEXT NOT NULL,data TEXT NOT NULL,input TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS results(job TEXT PRIMARY KEY,run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,patch TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(request TEXT PRIMARY KEY,created INTEGER NOT NULL);`)
      this.runs = this.db
        .prepare('SELECT data FROM runs ORDER BY rowid DESC')
        .all()
        .map((row) => SavedRun.parse(JSON.parse(String(row['data']))))
      this.shares = FleetShareSchema.array().parse(JSON.parse(this.read('shares') ?? '[]'))
      this.workflows = FleetWorkflowSchema.array().parse(JSON.parse(this.read('workflows') ?? '[]'))
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  read(key: string): string | undefined {
    return this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.['value'] as
      string | undefined
  }
  write(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key, value)
  }
  insert(run: Run, snapshot: DeviceSnapshot) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO receipts VALUES (?,?)').run(run.request, Date.now())
      this.db
        .prepare('INSERT INTO runs VALUES (?,?,?,?,?)')
        .run(run.id, run.request, run.intent, JSON.stringify(run), JSON.stringify(snapshot))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.runs.unshift(run)
    // Keep completed results and patches bounded without expiring an active job.
    let steps = 0
    const expired = this.runs.filter((old) => {
      steps += old.steps.length
      return steps > 60 && old !== run && old.steps.every(({ job }) => finished(job))
    })
    for (const old of expired) {
      this.db.prepare('DELETE FROM runs WHERE id=?').run(old.id)
      this.runs.splice(this.runs.indexOf(old), 1)
    }
  }
  seen(request: string) {
    return !!this.db.prepare('SELECT 1 FROM receipts WHERE request=?').get(request)
  }
  lookup(request: string, intent: string) {
    const previous = this.runs.find((run) => run.request === request)
    if (previous && previous.intent !== intent)
      throw new Error('This request already has different inputs.')
    if (!previous && this.seen(request)) throw new Error('This run has expired. Start a new run.')
    return previous
  }
  update(run: Run) {
    this.db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(run), run.id)
  }
  snapshot(run: Run): DeviceSnapshot {
    const row = this.db.prepare('SELECT input FROM runs WHERE id=?').get(run.id)
    if (!row) throw new Error('This snapshot has expired.')
    return JSON.parse(String(row['input'])) as DeviceSnapshot
  }
  keepPatch(job: FleetJob, patch: string) {
    this.db.prepare('INSERT OR REPLACE INTO results VALUES(?,?,?)').run(job.id, job.runId, patch)
    job.hasPatch = true
  }
  patch(job: FleetJob) {
    const value = this.db.prepare('SELECT patch FROM results WHERE job=?').get(job.id)?.['patch']
    if (typeof value !== 'string') throw new Error('No patch for this job.')
    return value
  }
}
