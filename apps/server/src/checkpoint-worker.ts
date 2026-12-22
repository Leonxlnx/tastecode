import { parentPort, workerData } from 'node:worker_threads'

type SqliteModule = typeof import('./sqlite.js')

const sourceExtension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
const { DatabaseSync }: SqliteModule = await import(`./sqlite.${sourceExtension}`)
const db = new DatabaseSync(workerData as string)

parentPort?.on('message', (request: 'copy' | 'close') => {
  if (request === 'close') {
    db.close()
    parentPort?.close()
    return
  }
  db.exec('PRAGMA wal_checkpoint(PASSIVE)')
  parentPort?.postMessage('copied')
})
