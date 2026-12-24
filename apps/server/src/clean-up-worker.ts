import { parentPort, workerData } from 'node:worker_threads'
import type { CleanUpAnswer, CleanUpRequest } from './clean-up-thread.js'

type SqliteModule = typeof import('./sqlite.js')
type CleanUpsModule = typeof import('./clean-ups.js')

/** How long a step waits for a write of the server to end. */
const BUSY_MS = 30_000

const sourceExtension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
// The sources (in tests) name each other as the built files, which Node alone does not find.
if (sourceExtension === 'ts') (await import('tsx/esm/api')).register()
const { DatabaseSync }: SqliteModule = await import(`./sqlite.${sourceExtension}`)
const { CleanUps }: CleanUpsModule = await import(`./clean-ups.${sourceExtension}`)
const db = new DatabaseSync(workerData as string)
db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`)
db.exec('PRAGMA synchronous = NORMAL')
db.exec('PRAGMA foreign_keys = ON')
const cleanUps = new CleanUps(db, { readsAhead: true })

parentPort?.on('message', (request: CleanUpRequest) => {
  if (request === 'close') {
    db.close()
    parentPort?.close()
    return
  }
  let answer: CleanUpAnswer
  try {
    answer = cleanUps.step(request.name, request.chat)
  } catch (error) {
    answer = { error: error instanceof Error ? error.message : String(error) }
  }
  parentPort?.postMessage(answer)
})
