import { parentPort, workerData } from 'node:worker_threads'

type SqliteModule = typeof import('./sqlite.js')

/** What is read before the clean-up has its turn: more could leave memory before it is used. */
const ENOUGH_BYTES = 16 * 1024 * 1024

const sourceExtension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
const { DatabaseSync }: SqliteModule = await import(`./sqlite.${sourceExtension}`)
const db = new DatabaseSync(workerData as string, { readOnly: true })
// The length of a text is its characters, counted: every page of the row is read for it.
const read = db.prepare('SELECT length(payload) AS length FROM events WHERE seq = ?')

parentPort?.on('message', (request: number[] | 'close') => {
  if (request === 'close') {
    db.close()
    parentPort?.close()
    return
  }
  let rows = 0
  for (let bytes = 0; rows < request.length && bytes < ENOUGH_BYTES; rows += 1)
    bytes += Number((read.get(request[rows]!) as { length: unknown } | undefined)?.length ?? 0)
  parentPort?.postMessage(rows)
})
