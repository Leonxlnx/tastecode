import { randomUUID } from 'node:crypto'
import { open, rename, rm, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { LineSplitter } from './history.js'
import { CARRIED_FROM } from './usage-history.js'

const CHUNK_BYTES = 1024 * 1024
/** How often a file that lacks its end is looked at again: soon at first, then less often. */
const FIRST_LOOK_MS = 25
const LAST_LOOK_MS = 500

const LINE_FEED = Buffer.from('\n')
const QUOTE = 0x22
const BACKSLASH = 0x5c
const OPEN_LIST = 0x5b
const CLOSE_LIST = 0x5d
const OPEN_OBJECT = 0x7b
const CLOSE_OBJECT = 0x7d
const ASSISTANT = Buffer.from('"type":"assistant"')
const CARRIED = Buffer.from(`"${CARRIED_FROM}":`)

/**
 * Rewrites a saved record for the session it is copied into: its own `sessionId` names that
 * one, and an answer is marked with the session it was given in. Everything else keeps its
 * bytes, also text or a nested field that holds the same id. Resolves the record in pieces.
 *
 * The record is not parsed: a transcript reaches hundreds of megabytes and one record many of
 * them, and this runs where other chats stream. Inside a JSON string every quote is escaped,
 * so a field searched for with its quotes is only ever found as a field.
 */
export function recordCarrier(
  sessionId: string,
  carriedAs: string,
): (line: Buffer) => readonly Buffer[] {
  const from = Buffer.from(`"sessionId":"${sessionId}"`)
  const to = Buffer.from(`"sessionId":"${carriedAs}"`)
  const mark = Buffer.from(`,"${CARRIED_FROM}":"${sessionId}"`)
  return (line) => {
    // A record cut short by a crash stays as it is; Claude Code skips it.
    if (line[0] !== OPEN_OBJECT || line.at(-1) !== CLOSE_OBJECT) return [line]
    const at = ownField(line, from)
    if (at === -1) return [line]
    const before = line.subarray(0, at)
    const after = line.subarray(at + from.length)
    // One marked before keeps its mark: that session is where its usage counts.
    if (ownField(line, ASSISTANT) === -1 || ownField(line, CARRIED) !== -1)
      return [before, to, after]
    return [before, to, after.subarray(0, -1), mark, after.subarray(-1)]
  }
}

/** Where a record holds this field itself, rather than in something nested in it; or -1. */
export function ownField(line: Buffer, field: Buffer): number {
  // From the end: Claude Code writes a record's own fields after the message.
  let at = line.lastIndexOf(field)
  while (at !== -1 && depthAt(line, at) !== 1) at = at === 0 ? -1 : line.lastIndexOf(field, at - 1)
  return at
}

/** How many objects and lists enclose the field at `at`, counted from the nearer end. */
function depthAt(line: Buffer, at: number): number {
  let depth = 0
  let quoted = false
  if (at < line.length - at) {
    for (let index = 0; index < at; index++) {
      const byte = line[index]
      if (quoted) {
        if (byte === BACKSLASH) index++
        else if (byte === QUOTE) quoted = false
      } else if (byte === QUOTE) quoted = true
      else if (byte === OPEN_OBJECT || byte === OPEN_LIST) depth++
      else if (byte === CLOSE_OBJECT || byte === CLOSE_LIST) depth--
    }
    return depth
  }
  for (let index = line.length - 1; index >= at; index--) {
    const byte = line[index]
    if (byte === QUOTE) {
      if (!quoted || !escaped(line, index)) quoted = !quoted
    } else if (quoted) continue
    else if (byte === CLOSE_OBJECT || byte === CLOSE_LIST) depth++
    else if (byte === OPEN_OBJECT || byte === OPEN_LIST) depth--
  }
  return depth
}

function escaped(line: Buffer, at: number): boolean {
  let backslashes = 0
  while (line[at - 1 - backslashes] === BACKSLASH) backslashes++
  return backslashes % 2 === 1
}

/** What a copy has to hold before it is whole, and until when the source may still get it. */
export type AwaitedRecord = {
  /** The `uuid` a record of the source has, or a queued prompt's `source_uuid`. */
  uuid: string
  /** By `performance.now()`. */
  deadline: number
}

const RECORD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** What the ids of one record's messages share (see `awaitedField`). */
const SHARED_ID_LENGTH = 24

/**
 * The field that names an awaited record. Claude Code streams a message with several content
 * blocks as one message each, whose ids differ from the saved record's only in the last group
 * (Agent SDK 0.3.296: "multi-block messages carry per-block derived uuids").
 */
function awaitedField(uuid: string): Buffer {
  return Buffer.from(
    RECORD_ID.test(uuid) ? `uuid":"${uuid.slice(0, SHARED_ID_LENGTH)}` : `uuid":"${uuid}"`,
  )
}

/**
 * Copies the records of a file Claude Code may still be writing, each as `carry` makes it and
 * on a line of its own. It ends where the file does once `awaited` was in it, and waits for
 * more until then; what never comes rejects. A last record that is not whole is left out: the
 * next one would be appended to a file with a broken line in it. No part of the copy is left
 * when this rejects.
 */
export async function copyRecords(
  source: string,
  target: string,
  carry: (line: Buffer) => readonly Buffer[],
  awaited?: AwaitedRecord,
): Promise<void> {
  const field = awaited && awaitedField(awaited.uuid)
  let complete = field === undefined
  const lines = new LineSplitter()
  const take = (line: Buffer, pieces: Buffer[]): void => {
    complete ||= line.includes(field!)
    pieces.push(...carry(line), LINE_FEED)
  }
  const input = await open(source, 'r')
  try {
    await writeBeside(target, async (output) => {
      let position = 0
      let pause = FIRST_LOOK_MS
      for (;;) {
        const chunk = Buffer.allocUnsafe(CHUNK_BYTES)
        const { bytesRead } = await input.read(chunk, 0, chunk.length, position)
        if (bytesRead > 0) {
          position += bytesRead
          const pieces: Buffer[] = []
          for (const line of lines.push(chunk.subarray(0, bytesRead))) take(line, pieces)
          if (pieces.length > 0) await output.appendFile(Buffer.concat(pieces))
          continue
        }
        if ((await input.stat()).size < position)
          throw new Error('The saved conversation was changed while it was copied.')
        if (complete || performance.now() >= awaited!.deadline) break
        await delay(pause)
        pause = Math.min(pause * 2, LAST_LOOK_MS)
      }
      for (const last of lines.end()) {
        if (!wholeRecord(last)) continue
        const pieces: Buffer[] = []
        take(last, pieces)
        await output.appendFile(Buffer.concat(pieces))
      }
      if (!complete) throw new Error('Claude Code has not saved the end of the conversation.')
    })
  } finally {
    await input.close()
  }
}

/** Writes a file beside its final name, so a reader never meets half of it. */
export async function writeBeside(
  target: string,
  write: (output: FileHandle) => Promise<void>,
): Promise<void> {
  const partial = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomUUID()}.partial`,
  )
  try {
    const output = await open(partial, 'wx', 0o600)
    try {
      await write(output)
    } finally {
      // A full disk can also show only here.
      await output.close()
    }
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined)
    throw error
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
