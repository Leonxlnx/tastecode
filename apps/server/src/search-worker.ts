import { parentPort, workerData } from 'node:worker_threads'
import type { SearchAnswer, SearchRequest } from './search-thread.js'

type SqliteModule = typeof import('./sqlite.js')

const sourceExtension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
const { DatabaseSync }: SqliteModule = await import(`./sqlite.${sourceExtension}`)
const db = new DatabaseSync(workerData as string, { readOnly: true })

parentPort?.on('message', (request: SearchRequest | 'close') => {
  if (request === 'close') {
    db.close()
    parentPort?.close()
    return
  }
  let answer: SearchAnswer
  try {
    const row = db.prepare(request.sql).get(...request.parameters)
    answer = { id: request.id, rowIds: String(row?.['search_rowids'] ?? '[]') }
  } catch {
    answer = { id: request.id }
  }
  parentPort?.postMessage(answer)
})
