import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { isRollout, noteUnreadable, rolloutStream } from './compressed-rollout.js'
import { object } from './history-values.js'

type JsonObject = Record<string, unknown>

/** A rollout in the store's own session folders; any other path is never opened. */
export async function allowedFile(home: string, file: string): Promise<boolean> {
  try {
    const canonical = await realpath(file)
    // Listing follows a linked sessions folder, so its target is the boundary.
    const folders = await Promise.all(
      ['sessions', 'archived_sessions'].map((name) =>
        realpath(path.join(home, name)).catch(() => undefined),
      ),
    )
    const inside = folders.some((folder) => {
      if (!folder) return false
      const relative = path.relative(folder, canonical)
      return (
        relative !== '' && !path.isAbsolute(relative) && !relative.split(path.sep).includes('..')
      )
    })
    return inside && isRollout(file) && (await stat(file)).isFile()
  } catch {
    return false
  }
}

/** Codex's state databases, newest schema first. */
export async function stateFiles(home: string): Promise<string[]> {
  try {
    const files = (await readdir(home)).filter((file) => /^state_\d+\.sqlite$/.test(file))
    return files.sort((a, b) => Number(b.match(/\d+/)?.[0]) - Number(a.match(/\d+/)?.[0]))
  } catch {
    return []
  }
}

/** Where a rollout ends for another one that goes on from it: that much of it is shared. */
export type RolloutEnd = { bytes?: number; ordinal?: number }

/**
 * The rollout this one goes on from. Codex 0.163 saves a fork, and 0.166 a chat whose earlier
 * prompt was edited, as a new file with only its own turns: `history_base` in its opening
 * `session_meta` names the file that holds the ones before, and how much of that file counts.
 */
export async function rolloutBase(
  file: string,
): Promise<{ rolloutId: string; end: RolloutEnd } | undefined> {
  let scanned = 0
  for await (const record of jsonLines(file)) {
    // The header is the first record; a few more allow for a partial write before it.
    if (++scanned > 4) break
    if (record.type !== 'session_meta') continue
    const base = object(object(record.payload).history_base)
    const { thread_id: rolloutId, end_byte_offset: bytes, end_ordinal_exclusive: ordinal } = base
    if (typeof rolloutId !== 'string' || !rolloutId) return undefined
    return {
      rolloutId,
      end: {
        ...(typeof bytes === 'number' && Number.isInteger(bytes) && bytes >= 0 ? { bytes } : {}),
        ...(typeof ordinal === 'number' && Number.isInteger(ordinal) ? { ordinal } : {}),
      },
    }
  }
  return undefined
}

export async function* jsonLines(file: string): AsyncGenerator<JsonObject> {
  const input = rolloutStream(file)
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      try {
        const value: unknown = JSON.parse(line)
        if (value !== null && typeof value === 'object' && !Array.isArray(value))
          yield value as JsonObject
      } catch {
        /* Partial trailing writes and malformed rows cannot hide the rest. */
      }
    }
  } catch (error) {
    noteUnreadable(error)
    /* Missing and concurrently removed history files are normal. */
  } finally {
    lines.close()
    input.destroy()
  }
}
