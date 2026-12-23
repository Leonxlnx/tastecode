import { createRequire } from 'node:module'

export type { SQLInputValue, StatementSync } from 'node:sqlite'
export type DatabaseSync = import('node:sqlite').DatabaseSync

function loadSqlite(): typeof import('node:sqlite') {
  const emitWarning = process.emitWarning
  // SQLite is an intentional dependency. Filter only its import-time notice,
  // and restore the warning handler before any application code can run.
  process.emitWarning = (warning, ...args) => {
    if (
      warning === 'SQLite is an experimental feature and might change at any time' &&
      args[0] === 'ExperimentalWarning'
    ) {
      return
    }
    Reflect.apply(emitWarning, process, [warning, ...args])
  }
  try {
    return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
  } finally {
    process.emitWarning = emitWarning
  }
}

export const { DatabaseSync } = loadSqlite()

const SQLITE_FULL = 13
/** BUSY, LOCKED, READONLY, IOERR, FULL and CANTOPEN: the disk's trouble, not the statement's. */
const STORAGE_CODES = new Set([5, 6, 8, 10, SQLITE_FULL, 14])

/** SQLite's own code for a failure, without the detail its upper bits add. */
function resultCode(error: unknown): number | undefined {
  const code = error instanceof Error && 'errcode' in error ? error.errcode : undefined
  return typeof code === 'number' ? code & 0xff : undefined
}

/** Whether the same write may succeed later, as once a full disk has space again. */
export function isStorageFailure(error: unknown): boolean {
  const code = resultCode(error)
  return code !== undefined && STORAGE_CODES.has(code)
}

export const isDiskFull = (error: unknown): boolean => resultCode(error) === SQLITE_FULL
