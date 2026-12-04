import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

type SettingsFile = {
  newest: string | undefined
  written: string | undefined
  queued: number
  tail: Promise<void>
}

const files = new Map<string, SettingsFile>()

/**
 * Queues `text` as the next content of a small settings file and returns at once,
 * so Electron's main loop never waits on storage for it. Writes to one file run
 * one at a time in the order they were asked for; a value that a newer one
 * overtook before its turn is skipped, and one already on disk is not written
 * again, so the file always ends with the newest value.
 */
export function saveSettingsFile(
  filePath: string,
  text: string,
  onError: (error: unknown) => void = () => undefined,
): void {
  let file = files.get(filePath)
  if (!file) {
    file = { newest: undefined, written: undefined, queued: 0, tail: Promise.resolve() }
    files.set(filePath, file)
  }
  const entry = file
  entry.newest = text
  entry.queued += 1
  entry.tail = entry.tail.then(async () => {
    try {
      if (text !== entry.newest || text === entry.written) return
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
      await writeFile(filePath, text, { encoding: 'utf8', mode: 0o600 })
      entry.written = text
    } catch (error) {
      // A failed write can leave anything on disk; the next value is written again.
      entry.written = undefined
      onError(error)
    } finally {
      entry.queued -= 1
    }
  })
  // An onError that throws must not stop later values of this file.
  entry.tail = entry.tail.catch(() => undefined)
}

/** Whether a queued settings value has not reached disk (or failed) yet. */
export function settingsFilesPending(): boolean {
  for (const file of files.values()) if (file.queued > 0) return true
  return false
}

/** Resolves once every queued settings value has been written or has failed. */
export async function flushSettingsFiles(): Promise<void> {
  while (settingsFilesPending()) await Promise.all([...files.values()].map((file) => file.tail))
}
