import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, open, rename, rm, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { object } from './history-values.js'

const CHUNK_BYTES = 1024 * 1024
const LINE_FEED = 0x0a
const CLOSE_OBJECT = 0x7d

/** Where the whole records of a rollout end, and whether a line feed ends the last one. */
export type SavedEnd = { bytes: number; closed: boolean }

/**
 * The end of a rollout as far as it is whole. Codex stopped in the middle of a write leaves a
 * record cut short: a copy that kept it would get the next record appended to that broken line.
 */
export async function savedEnd(rollout: string): Promise<SavedEnd> {
  const input = await open(rollout, 'r')
  try {
    const { size } = await input.stat()
    const last: Buffer[] = []
    let end = size
    while (end > 0) {
      const start = Math.max(0, end - CHUNK_BYTES)
      const chunk = await readRange(input, start, end)
      const at = chunk.lastIndexOf(LINE_FEED)
      last.unshift(chunk.subarray(at + 1))
      end = at === -1 ? start : start + at + 1
      if (at !== -1) break
    }
    if (end === size) return { bytes: size, closed: true }
    return wholeRecord(Buffer.concat(last))
      ? { bytes: size, closed: false }
      : { bytes: end, closed: true }
  } finally {
    await input.close()
  }
}

/** How many bytes the first `limit` of two files have in common from their beginning. */
export async function sharedBytes(left: string, right: string, limit: number): Promise<number> {
  const [a, b] = [await open(left, 'r'), await open(right, 'r').catch(() => undefined)]
  try {
    if (!b) return 0
    // The same two for the whole of it: a rollout has hundreds of these.
    const [into, intoOther] = [Buffer.allocUnsafe(CHUNK_BYTES), Buffer.allocUnsafe(CHUNK_BYTES)]
    for (let start = 0; start < limit; start += CHUNK_BYTES) {
      const end = Math.min(start + CHUNK_BYTES, limit)
      const [one, other] = await Promise.all([
        readRange(a, start, end, into),
        readRange(b, start, end, intoOther),
      ])
      if (one.equals(other)) continue
      let same = 0
      while (one[same] === other[same]) same++
      return start + same
    }
    return limit
  } finally {
    await a.close()
    await b?.close()
  }
}

/**
 * Copies a rollout up to `end`, whatever Codex writes to it meanwhile. It is written beside its
 * final name, so Codex never reads half of it, and nothing of it stays when this rejects.
 */
export async function copyRollout(source: string, target: string, end: SavedEnd): Promise<void> {
  const partial = `${target}.${randomUUID()}.partial`
  await mkdir(path.dirname(target), { recursive: true })
  try {
    await copyFile(source, partial, constants.COPYFILE_FICLONE)
    const copy = await open(partial, 'r+')
    try {
      const { size } = await copy.stat()
      if (size < end.bytes)
        throw new Error('The saved conversation was changed while it was copied.')
      if (size > end.bytes) await copy.truncate(end.bytes)
      if (!end.closed) await copy.write('\n', end.bytes)
    } finally {
      await copy.close()
    }
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined)
    throw error
  }
}

/** The header is the first record; a few more allow for a partial write before it. */
const HEADER_RECORDS = 4
const HEADER_BYTES = 32 * 1024 * 1024

/** What a rollout's opening `session_meta` record says, or undefined when it cannot be read. */
export async function sessionMeta(rollout: string): Promise<Record<string, unknown> | undefined> {
  const input = await open(rollout, 'r')
  try {
    let held: Buffer = Buffer.alloc(0)
    let position = 0
    for (let records = 0; records < HEADER_RECORDS && held.length < HEADER_BYTES;) {
      const chunk = await readRange(input, position, position + CHUNK_BYTES)
      if (chunk.length === 0) return metaOf(held)
      position += chunk.length
      held = Buffer.concat([held, chunk])
      // Split on line feeds only: instructions in the header may hold U+2028 as it is.
      for (let at = held.indexOf(LINE_FEED); at !== -1; at = held.indexOf(LINE_FEED)) {
        const meta = metaOf(held.subarray(0, at))
        if (meta || ++records === HEADER_RECORDS) return meta
        held = held.subarray(at + 1)
      }
    }
    return undefined
  } finally {
    await input.close()
  }
}

/** What follows the end of a turn in a rollout is small, unless another turn has run since. */
const TAIL_BYTES = 8 * 1024 * 1024
const TURN_ENDS = ['task_complete', 'turn_aborted', 'task_failed'].map((type) =>
  Buffer.from(`"type":"${type}"`),
)

/** Whether a rollout says, in a record that is written to its end, that this turn is over. */
export async function holdsTurnEnd(rollout: string, turnId: string): Promise<boolean> {
  const input = await open(rollout, 'r')
  let tail: Buffer
  try {
    const { size } = await input.stat()
    tail = await readRange(input, Math.max(0, size - TAIL_BYTES), size)
  } finally {
    await input.close()
  }
  // Text that quotes such a record has its quotes escaped, so only the field itself is found.
  const turn = Buffer.from(`"turn_id":"${turnId}"`)
  let at = tail.lastIndexOf(turn)
  while (at !== -1) {
    const start = tail.lastIndexOf(LINE_FEED, at) + 1
    const end = tail.indexOf(LINE_FEED, at)
    const line = tail.subarray(start, end === -1 ? start : end)
    if (TURN_ENDS.some((type) => line.includes(type))) return true
    at = start === 0 ? -1 : tail.lastIndexOf(turn, start - 1)
  }
  return false
}

async function readRange(
  input: FileHandle,
  start: number,
  end: number,
  into: Buffer = Buffer.allocUnsafe(end - start),
): Promise<Buffer> {
  const bytes = into.subarray(0, end - start)
  let length = 0
  while (length < bytes.length) {
    const { bytesRead } = await input.read(bytes, length, bytes.length - length, start + length)
    if (bytesRead === 0) break
    length += bytesRead
  }
  return bytes.subarray(0, length)
}

function metaOf(line: Buffer): Record<string, unknown> | undefined {
  try {
    const record = object(JSON.parse(line.toString('utf8')))
    return record['type'] === 'session_meta' ? object(record['payload']) : undefined
  } catch {
    return undefined
  }
}

function wholeRecord(line: Buffer): boolean {
  if (line.at(-1) !== CLOSE_OBJECT) return false
  try {
    JSON.parse(line.toString('utf8'))
    return true
  } catch {
    return false
  }
}
