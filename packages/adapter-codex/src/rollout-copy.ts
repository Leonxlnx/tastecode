import { randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, mkdir, open, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { packedPath, plainPath, isPacked, unpacked } from './compressed-rollout.js'
import { object } from './history-values.js'

const CHUNK_BYTES = 1024 * 1024
const LINE_FEED = 0x0a
const CLOSE_OBJECT = 0x7d

/**
 * Where the whole records of a rollout end, and whether a line feed ends the last one. `cut`:
 * more follows there, a record that is not whole.
 */
export type SavedEnd = { bytes: number; closed: boolean; cut?: true }

/**
 * The end of a rollout as far as it is whole. Codex stopped in the middle of a write leaves a
 * record cut short: a copy that kept it would get the next record appended to that broken line.
 */
export async function savedEnd(rollout: string): Promise<SavedEnd> {
  if (isPacked(rollout)) return (await packedEnd(rollout)).end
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
      : { bytes: end, closed: true, cut: true }
  } finally {
    await input.close()
  }
}

/** The end of a packed rollout, and the last of its bytes. */
type PackedEnd = { end: SavedEnd; tail: Buffer }
/**
 * Such a file has to be unpacked from its beginning for its end, which takes seconds for one of
 * gigabytes, so one that was not written since is asked once. It is checked on the way.
 */
const packedEnds = new Map<string, { stamp: string; end: Promise<PackedEnd> }>()

/** Lets go of the ends that were looked at. */
export const forgetEnds = (): void => packedEnds.clear()

async function packedEnd(rollout: string): Promise<PackedEnd> {
  const { size, mtimeMs } = await stat(rollout)
  const stamp = `${size}:${mtimeMs}`
  const known = packedEnds.get(rollout)
  if (known?.stamp === stamp) return known.end
  const end = readPackedEnd(rollout)
  packedEnds.set(rollout, { stamp, end })
  return end
}

async function readPackedEnd(rollout: string): Promise<PackedEnd> {
  const last: Buffer[] = []
  let bytes = 0
  let held = 0
  let lines = 0
  for await (const piece of unpacked(rollout)) {
    const at = piece.lastIndexOf(LINE_FEED)
    if (at !== -1) lines = bytes + at + 1
    bytes += piece.length
    last.push(piece)
    held += piece.length
    while (held - last[0]!.length >= TAIL_BYTES) held -= last.shift()!.length
  }
  const tail = Buffer.concat(last)
  if (lines === bytes) return { end: { bytes, closed: true }, tail }
  const record = bytes - lines
  if (record > tail.length) throw new Error('The end of the saved conversation cannot be read.')
  const end: SavedEnd = wholeRecord(tail.subarray(tail.length - record))
    ? { bytes, closed: false }
    : { bytes: lines, closed: true, cut: true }
  return { end, tail }
}

/** How many bytes a rollout holds, in whichever form it is. */
export async function rolloutBytes(rollout: string): Promise<number> {
  if (!isPacked(rollout)) return (await stat(rollout)).size
  const { end, tail } = await packedEnd(rollout)
  return end.cut ? end.bytes + tail.length - 1 - tail.lastIndexOf(LINE_FEED) : end.bytes
}

/** How many bytes the first `limit` of two files have in common from their beginning. */
export async function sharedBytes(left: string, right: string, limit: number): Promise<number> {
  if (isPacked(left) || isPacked(right)) return sharedPieces(left, right, limit)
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

/** The same where one of them is packed, piece by piece. */
async function sharedPieces(left: string, right: string, limit: number): Promise<number> {
  const [a, b] = [left, right].map((file) =>
    (isPacked(file)
      ? unpacked(file)
      : (createReadStream(file, { highWaterMark: CHUNK_BYTES }) as AsyncIterable<Buffer>))[
      Symbol.asyncIterator
    ](),
  ) as [AsyncIterator<Buffer>, AsyncIterator<Buffer>]
  const nothing = Buffer.alloc(0)
  let [one, other]: Buffer[] = [nothing, nothing]
  let shared = 0
  try {
    while (shared < limit) {
      if (one!.length === 0) one = (await a.next()).value ?? nothing
      if (other!.length === 0) other = (await b.next()).value ?? nothing
      const length = Math.min(one!.length, other!.length, limit - shared)
      if (length === 0) break
      if (!one!.subarray(0, length).equals(other!.subarray(0, length))) {
        let same = 0
        while (one![same] === other![same]) same++
        return shared + same
      }
      shared += length
      one = one!.subarray(length)
      other = other!.subarray(length)
    }
    return shared
  } finally {
    await a.return?.()
    await b.return?.()
  }
}

/**
 * Copies a rollout up to `end`, whatever Codex writes to it meanwhile. It is written beside its
 * final name, so Codex never reads half of it, and nothing of it stays when this rejects.
 *
 * A packed one is copied as it is: Codex finds a thread by the packed file as well, reads it, and
 * unpacks it itself before it goes on in it. Only one whose last record is not whole is
 * unpacked here, because nothing can be taken from its end otherwise. Codex goes by the plain
 * file where both are there, so the form that is not written now is taken away.
 *
 * `target` is the plain name.
 */
export async function copyRollout(source: string, target: string, end: SavedEnd): Promise<void> {
  const packed = isPacked(source)
  if (packed && end.closed && !end.cut) {
    await replace(packedPath(target), (partial) => copyFile(source, partial))
    try {
      return await rm(target, { force: true })
    } catch (error) {
      // In use there: it stays what counts, and nothing is left beside it.
      await rm(packedPath(target), { force: true }).catch(() => undefined)
      throw error
    }
  }
  await replace(target, async (partial) => {
    if (packed) return unpackTo(source, partial, end)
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
  })
  await rm(packedPath(target), { force: true })
}

async function unpackTo(source: string, target: string, end: SavedEnd): Promise<void> {
  const copy = await open(target, 'wx')
  try {
    let left = end.bytes
    for await (const piece of unpacked(source)) {
      const part = piece.subarray(0, left)
      await copy.writeFile(part)
      left -= part.length
      if (left === 0) break
    }
    if (!end.closed) await copy.writeFile('\n')
  } finally {
    await copy.close()
  }
}

/** Puts a file in its place once `write` has written all of it. */
async function replace(target: string, write: (partial: string) => Promise<void>): Promise<void> {
  const partial = `${target}.${randomUUID()}.partial`
  await mkdir(path.dirname(target), { recursive: true })
  try {
    await write(partial)
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined)
    throw error
  }
}

/** The header is the first record; a few more allow for a partial write before it. */
const HEADER_RECORDS = 4
const HEADER_BYTES = 32 * 1024 * 1024
const HEADER_CHUNK_BYTES = 128 * 1024

/** What a rollout's opening `session_meta` record says, or undefined when it cannot be read. */
export async function sessionMeta(rollout: string): Promise<Record<string, unknown> | undefined> {
  let held: Buffer = Buffer.alloc(0)
  let records = 0
  const chunks: AsyncIterable<Buffer> = isPacked(rollout)
    ? unpacked(rollout, HEADER_CHUNK_BYTES)
    : createReadStream(rollout, { highWaterMark: CHUNK_BYTES })
  for await (const chunk of chunks) {
    held = Buffer.concat([held, chunk])
    // Split on line feeds only: instructions in the header may hold U+2028 as it is.
    for (let at = held.indexOf(LINE_FEED); at !== -1; at = held.indexOf(LINE_FEED)) {
      const meta = metaOf(held.subarray(0, at))
      if (meta || ++records === HEADER_RECORDS) return meta
      held = held.subarray(at + 1)
    }
    if (held.length >= HEADER_BYTES) return undefined
  }
  return metaOf(held)
}

/** What follows the end of a turn in a rollout is small, unless another turn has run since. */
const TAIL_BYTES = 8 * 1024 * 1024
const TURN_ENDS = ['task_complete', 'turn_aborted', 'task_failed'].map((type) =>
  Buffer.from(`"type":"${type}"`),
)

/** Whether a rollout says, in a record that is written to its end, that this turn is over. */
export async function holdsTurnEnd(rollout: string, turnId: string): Promise<boolean> {
  const tail = isPacked(rollout) ? (await packedEnd(rollout)).tail : await plainTail(rollout)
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

async function plainTail(rollout: string): Promise<Buffer> {
  const input = await open(rollout, 'r')
  try {
    const { size } = await input.stat()
    return await readRange(input, Math.max(0, size - TAIL_BYTES), size)
  } finally {
    await input.close()
  }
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
