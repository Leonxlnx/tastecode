import { createHash, type Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Item } from '@harness/contracts'
import {
  isPacked,
  noteUnreadable,
  plainPath,
  presentRollout,
  withoutTwins,
} from './compressed-rollout.js'
import { codexHistoryParser, recordWeight } from './history-transcript.js'
import { object, timestamp } from './history-values.js'
import { RolloutMiss } from './rollout-miss.js'
import { allowedFile, jsonLines, stateFiles } from './rollout-files.js'
import { scanTranscriptRecords } from './rollout-records.js'

type JsonObject = Record<string, unknown>
type Header = {
  cwd: string
  createdAt: number
  /** The first record of the sub-agent's own history; the records before it copy its parent's. */
  start: number
  /** "/root/read_first_line": the sub-agent's place in the agent tree. */
  path: string | undefined
}

/** Codex names threads with UUIDs and ends each rollout's file name with one. */
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The header is the first record; a few more allow for a partial write before it. */
const HEADER_RECORDS = 4
/** Where recently read sub-agents' rollouts are, so re-reads while one runs skip the search. */
const located = new Map<string, string>()
const LOCATED_LIMIT = 64
const missing = new Map<string, RolloutMiss>()
const locating = new Map<string, Promise<string | undefined>>()
/**
 * The detail asks again every few seconds while a sub-agent runs, so the items of an
 * unchanged rollout are answered from memory.
 */
type ChildParse = {
  header: Header
  recheckHeader?: boolean
  parser: ReturnType<typeof codexHistoryParser>
  index: number
  retainedBytes: number
  decodedBytes: number
  hash: Hash
}
type ChildRead = {
  file: string
  size: number
  identity: string
  revision: string
  items: Item[]
  /** How many older items were let go. */
  leftOut?: number
  checkpoint?: ChildParse
  skipCheckpoint?: boolean
}
const parsed = new Map<string, ChildRead>()
// A child with a large copied parent can still have a small graph of its own.
const MAX_CHILD_GRAPH_BYTES = 8 * 1024 * 1024
// Beyond about five skipped bytes per decoded byte, scanning beats validating the prefix.
const MIN_DECODED_FRACTION = 1 / 6
const PARSED_LIMIT = 8
/**
 * The most characters of a sub-agent's own work a read holds. Its session can grow to gigabytes
 * like any other, and the detail shows only the newest few hundred items.
 */
const HELD_CHARACTERS = 16_000_000
/** "Message Type: NEW_TASK\nTask name: …\nSender: /root\nPayload:\n<the message>" */
const PAYLOAD_MARKER = 'Payload:\n'

/**
 * The conversation of a sub-agent Codex ran itself, from the rollout Codex
 * keeps for the sub-agent's own thread in `home`: the task its parent sent,
 * its work and its answer. A spawned sub-agent's rollout opens with a copy of
 * its parent's history up to the spawn, which is left out. Empty when Codex
 * keeps no rollout for it there. `leftOut`: how many older items a long one has.
 */
export async function readCodexSubagentTranscript(
  home: string,
  threadId: string,
  held = HELD_CHARACTERS,
): Promise<{ items: Item[]; leftOut?: number | undefined }> {
  const none = { items: [] }
  // The id names a file, so only the shape Codex gives its threads is looked up.
  if (!THREAD_ID.test(threadId)) return none
  const file = await rolloutFile(home, threadId)
  if (!file) return none
  const before = await fileStamp(file)
  if (!before) return none
  const key = `${home}\0${threadId}`
  const known = parsed.get(key)
  const { identity, revision, size } = before
  const same = known?.file === file && known.identity === identity ? known : undefined
  if (same?.size === size && same.revision === revision)
    return { items: [...same.items], leftOut: same.leftOut }
  // The range ends at the original size. A later append belongs to the next poll,
  // which verifies this prefix before it reuses the parser.
  const previousHeader = same?.checkpoint?.header
  let stamp = before
  let read = await readTranscript(file, threadId, size, held, same)
  let after = await fileStamp(file)
  if (!after) return none
  if (after.identity !== identity) {
    stamp = after
    read = await readTranscript(file, threadId, stamp.size, held)
    after = await fileStamp(file)
    if (!after) return none
    if (after.identity !== stamp.identity) return read
  }
  // A cold read obtains the header separately. If a writer raced it, the hash may
  // cover a different header from the one used to select the child's records.
  if (
    read.checkpoint &&
    read.checkpoint.header !== previousHeader &&
    (stamp.revision !== after.revision || stamp.size !== after.size)
  ) {
    read.checkpoint.recheckHeader = true
  }
  parsed.delete(key)
  if (parsed.size >= PARSED_LIMIT) parsed.delete(parsed.keys().next().value!)
  parsed.set(key, { file, ...stamp, ...read })
  return { items: [...read.items], leftOut: read.leftOut }
}

async function fileStamp(file: string) {
  try {
    const info = await stat(file, { bigint: true })
    return {
      identity: [info.dev, info.ino, info.birthtimeNs].join(':'),
      revision: [info.mtimeNs, info.ctimeNs].join(':'),
      size: Number(info.size),
    }
  } catch {
    return undefined
  }
}

// Neither inode nor head/seam samples detect an earlier overwritten row followed by an append.
// Verify the old bytes before reusing the graph. Only new bytes enter the JSONL parser.
async function matchesPrefix(file: string, length: number, previous: Hash): Promise<boolean> {
  const hash = createHash('sha256')
  const stream = createReadStream(file, { start: 0, end: length - 1, highWaterMark: 1024 * 1024 })
  try {
    for await (const chunk of stream) hash.update(chunk)
    return stream.bytesRead === length && hash.digest().equals(previous.copy().digest())
  } catch {
    return false
  } finally {
    stream.destroy()
  }
}

// An unterminated final row may already parse, but appending can still change its value.
async function endsAtNewline(file: string, size: number): Promise<boolean> {
  const handle = await open(file, 'r').catch(() => undefined)
  if (!handle) return false
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(1), 0, 1, size - 1)
    return bytesRead === 1 && buffer[0] === 0x0a
  } catch {
    return false
  } finally {
    await handle.close()
  }
}

async function readTranscript(
  file: string,
  threadId: string,
  size: number,
  held: number,
  same?: ChildRead,
): Promise<Pick<ChildRead, 'items' | 'leftOut' | 'checkpoint' | 'skipCheckpoint'>> {
  // A checkpoint is mutable. Take it before the first await so overlapping polls cannot share it.
  const previous = same && size > same.size ? same.checkpoint : undefined
  if (same) delete same.checkpoint
  if (!size) return { items: [] }
  // A packed one does not grow, so there is nothing to go on from.
  const canCheckpoint =
    !same?.skipCheckpoint && !isPacked(file) && (await endsAtNewline(file, size))
  const checkedHeader =
    canCheckpoint && previous?.recheckHeader ? await readHeader(file, threadId) : undefined
  let resume: ChildParse | undefined
  let start = 0
  if (
    canCheckpoint &&
    same &&
    previous &&
    (!previous.recheckHeader || isDeepStrictEqual(checkedHeader, previous.header)) &&
    (await matchesPrefix(file, same.size, previous.hash))
  ) {
    start = same.size
    resume = previous
  }
  const header = checkedHeader ?? resume?.header ?? (await readHeader(file, threadId))
  if (!header) return { items: [] }
  const parser =
    resume?.parser ??
    codexHistoryParser({
      id: threadId,
      workspacePath: header.cwd,
      title: '',
      createdAt: header.createdAt,
      updatedAt: header.createdAt,
      revision: '',
    })
  let hash = canCheckpoint ? (resume?.hash ?? createHash('sha256')) : undefined
  let last: number | undefined
  let consumed = start
  let retainedBytes = resume?.retainedBytes ?? 0
  let decodedBytes = resume?.decodedBytes ?? 0
  let index: number | undefined
  let leftOut = 0
  try {
    index = await scanTranscriptRecords(
      file,
      undefined,
      resume?.index ?? 0,
      (index, record, length) => {
        decodedBytes += length
        const ordinal = typeof record.ordinal === 'number' ? record.ordinal : index
        if (ordinal < header.start) return
        const own = ownRecord(record, header.path)
        if (own) {
          retainedBytes += length
          if (retainedBytes > MAX_CHILD_GRAPH_BYTES) hash = undefined
          parser.add(index, own, { weight: recordWeight(own, length) })
          // Down to half, or every further record would go through all of them again.
          if (parser.weight() > held) leftOut += parser.keepNewest(held / 2)
        }
      },
      {
        start,
        // Its size says nothing about how much there is to read.
        ...(isPacked(file) ? {} : { end: size - 1 }),
        observe: (chunk) => {
          hash?.update(chunk)
          consumed += chunk.length
          last = chunk.at(-1)
        },
      },
    )
  } catch (error) {
    noteUnreadable(error)
    // Match whole-read behavior for a file removed partway through the scan.
  }
  const items = parser.items().map(withoutInlineData)
  // Its parser misses what was let go, so the next read cannot go on with it.
  if (leftOut > 0) return { items, leftOut, skipCheckpoint: true }
  if (index === undefined || consumed !== size) return { items }
  if (retainedBytes > MAX_CHILD_GRAPH_BYTES || decodedBytes < size * MIN_DECODED_FRACTION) {
    return { items, skipCheckpoint: true }
  }
  if (!hash || last !== 0x0a) return { items }
  return { items, checkpoint: { header, parser, index, retainedBytes, decodedBytes, hash } }
}

async function rolloutFile(home: string, threadId: string): Promise<string | undefined> {
  const key = `${home}\0${threadId}`
  const pending = locating.get(key)
  if (pending) return pending
  const search = locate(home, threadId, key).finally(() => locating.delete(key))
  locating.set(key, search)
  return search
}

async function locate(home: string, threadId: string, key: string): Promise<string | undefined> {
  const known = located.get(key)
  if (known && (await allowedFile(home, known))) return known
  located.delete(key)
  const previous = missing.get(key)
  if (previous && (await previous.unchanged())) return undefined
  missing.delete(key)
  const miss = new RolloutMiss()
  await miss.observe(home)
  const file =
    (await indexedRollout(home, threadId, miss)) ?? (await searchedRollout(home, threadId, miss))
  if (!file) {
    if (miss.active) {
      if (missing.size >= LOCATED_LIMIT) missing.delete(missing.keys().next().value!)
      missing.set(key, miss)
    }
    return undefined
  }
  if (located.size >= LOCATED_LIMIT) located.delete(located.keys().next().value!)
  located.set(key, file)
  return file
}

/** Codex's state index names each thread's rollout. */
async function indexedRollout(
  home: string,
  threadId: string,
  miss: RolloutMiss,
): Promise<string | undefined> {
  for (const name of await stateFiles(home)) {
    const database = path.join(home, name)
    for (const suffix of ['', '-wal', '-shm', '-journal']) await miss.observe(database + suffix)
    let file: unknown
    let db: import('node:sqlite').DatabaseSync | undefined
    try {
      const { DatabaseSync } = await import('node:sqlite')
      db = new DatabaseSync(database, { readOnly: true })
      file = db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(threadId)?.rollout_path
    } catch {
      miss.discard()
      /* An older, locked or unreadable index leaves the search through the folders. */
    } finally {
      db?.close()
    }
    if (typeof file === 'string') {
      // Codex keeps the plain name here for one it packed.
      const present = await presentRollout(file)
      if (await allowedFile(home, present)) return present
      // The target or a linked ancestor can appear without changing the index.
      miss.discard()
    }
  }
  return undefined
}

/** Without an index entry, the rollout is the one whose name ends with the thread's id. */
async function searchedRollout(
  home: string,
  threadId: string,
  miss: RolloutMiss,
): Promise<string | undefined> {
  const suffix = `-${threadId.toLowerCase()}.jsonl`
  async function search(directory: string): Promise<string | undefined> {
    await miss.observe(directory)
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') miss.discard()
      return undefined
    }
    for (const entry of withoutTwins(entries, ({ name }) => name)) {
      const file = path.join(directory, entry.name)
      if (entry.isFile() && plainPath(entry.name).toLowerCase().endsWith(suffix)) return file
    }
    // Codex files sessions by date, so the newest folders are searched first.
    const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    for (const name of folders.sort().reverse()) {
      const file = await search(path.join(directory, name))
      if (file) return file
    }
    return undefined
  }
  for (const folder of ['sessions', 'archived_sessions']) {
    const file = await search(path.join(home, folder))
    if (file) {
      if (await allowedFile(home, file)) return file
      miss.discard()
    }
  }
  return undefined
}

async function readHeader(file: string, threadId: string): Promise<Header | undefined> {
  let scanned = 0
  for await (const record of jsonLines(file)) {
    if (++scanned > HEADER_RECORDS) break
    const payload = object(record.payload)
    if (record.type !== 'session_meta' || payload.id !== threadId) continue
    const spawn = object(object(object(payload.source).subagent).thread_spawn)
    const agentPath = payload.agent_path ?? spawn.agent_path
    const start = payload.subagent_history_start_ordinal
    return {
      cwd: typeof payload.cwd === 'string' ? payload.cwd : '',
      createdAt: timestamp(payload.timestamp ?? record.timestamp, 0),
      start: typeof start === 'number' && Number.isInteger(start) && start > 0 ? start : 0,
      path: typeof agentPath === 'string' && agentPath ? agentPath : undefined,
    }
  }
  return undefined
}

/**
 * A record as the sub-agent's conversation shows it. Messages its parent sent
 * it are its prompts. Text the harness adds in the user's place, such as the
 * project instructions, is left out: here no user typed anything.
 */
function ownRecord(record: JsonObject, agentPath: string | undefined): JsonObject | undefined {
  if (record.type !== 'response_item') return record
  const payload = object(record.payload)
  if (payload.type === 'message' && payload.role === 'user') {
    return fromUser(payload) ? record : undefined
  }
  if (payload.type !== 'agent_message' || !agentPath) return record
  const parentPath = agentPath.slice(0, agentPath.lastIndexOf('/'))
  if (payload.recipient !== agentPath || !parentPath || payload.author !== parentPath) return record
  const task = messageText(payload.content)
  // Codex can keep the message itself encrypted; its plain notice row stays then.
  if (!task) return record
  return {
    ...record,
    payload: {
      type: 'message',
      ...(typeof payload.id === 'string' ? { id: payload.id } : {}),
      role: 'user',
      content: [{ type: 'input_text', text: task }],
    },
  }
}

/**
 * An item with inline file data replaced by a short note. A screenshot Codex looked at
 * comes back as a data URL of several MB, and the detail asks again every few seconds.
 */
function withoutInlineData(item: Item): Item {
  const inline = item.attachments?.filter((reference) => reference.startsWith('data:')) ?? []
  if (!inline.length) return item
  const { attachments, ...rest } = item
  const kept = attachments!.filter((reference) => !reference.startsWith('data:'))
  const notes = inline.map((reference) =>
    reference.startsWith('data:image/') ? '[Screenshot]' : '[Attached file]',
  )
  return {
    ...rest,
    text: [item.text, ...notes].filter(Boolean).join('\n'),
    ...(kept.length ? { attachments: kept } : {}),
  }
}

/** Codex marks where each part of a prompt came from; parts from the user have `user`. */
function fromUser(payload: JsonObject): boolean {
  const parts = object(payload.internal_chat_message_metadata_passthrough).content_item_metadata
  if (!Array.isArray(parts) || parts.length === 0) return true
  return parts.some((part) => object(object(part).provenance).type === 'user')
}

function messageText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const text = content
    .map((part) => {
      const value = object(part)
      return value.type === 'input_text' && typeof value.text === 'string' ? value.text : ''
    })
    .join('')
  const marker = text.indexOf(PAYLOAD_MARKER)
  const body = (marker === -1 ? text : text.slice(marker + PAYLOAD_MARKER.length)).trim()
  return body || undefined
}
