import { createHash, type Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Item, ProviderHistorySession } from '@harness/contracts'
import { codexHistoryParser } from './history-transcript.js'
import { object, timestamp } from './history-values.js'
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
/**
 * The detail asks again every few seconds while a sub-agent runs, so the items of an
 * unchanged rollout are answered from memory.
 */
type ChildParse = {
  header: Header
  parser: ReturnType<typeof codexHistoryParser>
  index: number
  retainedBytes: number
  hash: Hash
}
type ChildRead = {
  file: string
  size: number
  identity: string
  revision: string
  items: Item[]
  checkpoint?: ChildParse
}
const parsed = new Map<string, ChildRead>()
// A child with a large copied parent can still have a small graph of its own.
const MAX_CHILD_GRAPH_BYTES = 8 * 1024 * 1024
const PARSED_LIMIT = 8
/** "Message Type: NEW_TASK\nTask name: …\nSender: /root\nPayload:\n<the message>" */
const PAYLOAD_MARKER = 'Payload:\n'

/**
 * The conversation of a sub-agent Codex ran itself, from the rollout Codex
 * keeps for the sub-agent's own thread in `home`: the task its parent sent,
 * its work and its answer. A spawned sub-agent's rollout opens with a copy of
 * its parent's history up to the spawn, which is left out. Empty when Codex
 * keeps no rollout for it there.
 */
export async function readCodexSubagentTranscript(home: string, threadId: string): Promise<Item[]> {
  // The id names a file, so only the shape Codex gives its threads is looked up.
  if (!THREAD_ID.test(threadId)) return []
  const file = await rolloutFile(home, threadId)
  if (!file) return []
  const before = await fileStamp(file)
  if (!before) return []
  const key = `${home}\0${threadId}`
  const known = parsed.get(key)
  const { identity, revision, size } = before
  const same = known?.file === file && known.identity === identity ? known : undefined
  if (same?.size === size && same.revision === revision) return [...same.items]
  // A checkpoint is mutable. Consume it once, so overlapping polls cannot advance the same graph.
  const prior = same && size > same.size ? same.checkpoint : undefined
  if (same) delete same.checkpoint
  // The range ends at the original size. A later append belongs to the next poll,
  // which verifies this prefix before it reuses the parser.
  let stamp = before
  let read = await readTranscript(file, threadId, size, prior, same?.size ?? 0)
  const after = await fileStamp(file)
  if (!after) return []
  if (after.identity !== identity) {
    stamp = after
    read = await readTranscript(file, threadId, stamp.size, undefined, 0)
    const latest = await fileStamp(file)
    if (!latest) return []
    if (latest.identity !== stamp.identity) return read.items
  }
  parsed.delete(key)
  if (parsed.size >= PARSED_LIMIT) parsed.delete(parsed.keys().next().value!)
  parsed.set(key, { file, ...stamp, ...read })
  return [...read.items]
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

async function readTranscript(
  file: string,
  threadId: string,
  size: number,
  previous: ChildParse | undefined,
  oldSize: number,
): Promise<Pick<ChildRead, 'items' | 'checkpoint'>> {
  if (!size) return { items: [] }
  let state: ChildParse | undefined
  let start = 0
  if (previous && (await matchesPrefix(file, oldSize, previous.hash))) {
    start = oldSize
    state = previous
  } else {
    const header = await readHeader(file, threadId)
    if (!header) return { items: [] }
    const session: ProviderHistorySession = {
      id: threadId,
      workspacePath: header.cwd,
      title: '',
      createdAt: header.createdAt,
      updatedAt: header.createdAt,
      revision: '',
    }
    state = {
      header,
      parser: codexHistoryParser(session),
      index: 0,
      retainedBytes: 0,
      hash: createHash('sha256'),
    }
  }
  const { header, parser, hash } = state
  let last: number | undefined
  let consumed = start
  let retainedBytes = state.retainedBytes
  let index: number | undefined
  const added: Array<{ index: number; record: JsonObject; length: number }> = []
  try {
    index = await scanTranscriptRecords(
      file,
      undefined,
      state.index,
      (index, record, length) => {
        const ordinal = typeof record.ordinal === 'number' ? record.ordinal : index
        if (ordinal >= header.start) added.push({ index, record, length })
      },
      {
        start,
        end: size - 1,
        observe: (chunk) => {
          hash.update(chunk)
          consumed += chunk.length
          last = chunk.at(-1)
        },
      },
    )
  } catch {
    // Match whole-read behavior for a file removed partway through the scan.
  }
  for (const row of added) {
    const own = ownRecord(row.record, header.path)
    if (own) {
      retainedBytes += row.length
      parser.add(row.index, own)
    }
  }
  const items = parser.items().map(withoutInlineData)
  // An unterminated JSON value can already be visible but can still change on the next append.
  if (
    index === undefined ||
    last !== 0x0a ||
    consumed !== size ||
    retainedBytes > MAX_CHILD_GRAPH_BYTES
  )
    return { items }
  return { items, checkpoint: { header, parser, index, retainedBytes, hash } }
}

async function rolloutFile(home: string, threadId: string): Promise<string | undefined> {
  const key = `${home}\0${threadId}`
  const known = located.get(key)
  if (known && (await allowedFile(home, known))) return known
  located.delete(key)
  const file = (await indexedRollout(home, threadId)) ?? (await searchedRollout(home, threadId))
  if (!file) return undefined
  if (located.size >= LOCATED_LIMIT) located.delete(located.keys().next().value!)
  located.set(key, file)
  return file
}

/** Codex's state index names each thread's rollout. */
async function indexedRollout(home: string, threadId: string): Promise<string | undefined> {
  for (const name of await stateFiles(home)) {
    let file: unknown
    let db: import('node:sqlite').DatabaseSync | undefined
    try {
      const { DatabaseSync } = await import('node:sqlite')
      db = new DatabaseSync(path.join(home, name), { readOnly: true })
      file = db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(threadId)?.rollout_path
    } catch {
      /* An older, locked or unreadable index leaves the search through the folders. */
    } finally {
      db?.close()
    }
    if (typeof file === 'string' && (await allowedFile(home, file))) return file
  }
  return undefined
}

/** Without an index entry, the rollout is the one whose name ends with the thread's id. */
async function searchedRollout(home: string, threadId: string): Promise<string | undefined> {
  const suffix = `-${threadId.toLowerCase()}.jsonl`
  async function search(directory: string): Promise<string | undefined> {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return undefined
    }
    for (const entry of entries) {
      const file = path.join(directory, entry.name)
      if (entry.isFile() && entry.name.toLowerCase().endsWith(suffix)) return file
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
    if (file && (await allowedFile(home, file))) return file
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
