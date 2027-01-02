import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  DomainEvent,
  Item,
  ProviderHistorySession,
  ProviderHistorySource,
  ProviderLiveSession,
} from '@harness/contracts'
import { RECONNECT_PROMPT } from './reconnect.js'

/**
 * Cursor's CLI keeps each chat in `~/.cursor/chats/<folder hash>/<chat id>/store.db`.
 * Its `meta` row `0` holds the chat as hex-encoded JSON (name, time, the root blob);
 * the root blob is a protobuf message whose field 1 lists the chat's message blobs in
 * order, and each message blob is a JSON message (`role`, `content` parts, as the AI
 * SDK writes them). Read from cursor-agent's stores of 2026-05 to 2026-11.
 */
type Row = Record<string, unknown>
type Message = { id?: string; role: string; content: unknown }

/**
 * How long a chat may go without writing before its unfinished turn counts as
 * stopped. Cursor keeps no record of which chats run, so a turn is running while
 * it has not ended and Cursor keeps writing. A tool that runs silently for longer
 * shows as stopped until Cursor writes again; a CLI that was killed mid-turn
 * shows as running for this long.
 */
export const CURSOR_QUIET_MS = 3 * 60_000

export type CursorHistorySource = ProviderHistorySource & {
  /** `now` is the clock that decides what is recent; tests pass their own. */
  live(now?: number): Promise<ProviderLiveSession[]>
}

export function createCursorHistorySource(options: { root?: string } = {}): CursorHistorySource {
  const root = path.resolve(options.root ?? path.join(homedir(), '.cursor', 'chats'))
  const listed = new Map<string, { key: string; session: ProviderHistorySession | null }>()
  const live = new Map<string, { key: string; open: boolean }>()
  let known: ProviderHistorySession[] = []
  return {
    // The store keeps no times.
    timesEstimated: true,
    // A chat TasteCode ran through Cursor is named after its session: `cursor-<id>`.
    resolveSessionId: (threadId) =>
      threadId.startsWith('cursor-') ? threadId.slice('cursor-'.length) : threadId,
    async list(listOptions) {
      const found: ProviderHistorySession[] = []
      const present = new Set<string>()
      for (const folder of await directories(root)) {
        for (const chat of await directories(path.join(root, folder))) {
          const directory = path.join(root, folder, chat)
          const written = await revision(directory)
          if (!written) continue
          present.add(directory)
          let entry = listed.get(directory)
          if (entry?.key !== written.key) {
            const stored = listOptions?.cached?.(directory, written.key)
            let session: ProviderHistorySession | null
            if (stored !== undefined) session = stored
            else {
              try {
                session = describe(directory, written)
              } catch {
                // A store Cursor is writing, or one of a shape not read yet; listed when it reads.
                continue
              }
              listOptions?.remember?.(directory, written.key, session)
            }
            entry = { key: written.key, session }
            listed.set(directory, entry)
          } else if (listOptions?.cached?.(directory, written.key) === undefined) {
            listOptions?.remember?.(directory, written.key, entry.session)
          }
          if (entry.session) found.push(entry.session)
        }
      }
      for (const directory of listed.keys()) if (!present.has(directory)) listed.delete(directory)
      known = found
      return [...found].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    },
    async read(session) {
      const directory = session.locator
      if (!directory || !inside(root, directory)) return []
      const exists = await stat(path.join(directory, 'store.db'))
        .then((entry) => entry.isFile())
        .catch(() => false)
      if (!exists) return []
      try {
        return cursorHistoryEvents(
          session,
          withStore(directory, (db) => messages(db)),
        )
      } catch (error) {
        if (isIncompleteHistoryError(error)) throw error
        throw incompleteHistoryError(error)
      }
    },
    async live(now: number = Date.now()) {
      const running: ProviderLiveSession[] = []
      const seen = new Set<string>()
      for (const session of known) {
        // A listing can be two minutes old; a chat it saw idle may have started since.
        if (!session.locator || now - session.updatedAt > CURSOR_QUIET_MS + 5 * 60_000) continue
        const written = await revision(session.locator)
        if (!written || now - written.mtimeMs > CURSOR_QUIET_MS) continue
        seen.add(session.locator)
        let entry = live.get(session.locator)
        if (entry?.key !== written.key) {
          let open = false
          try {
            open = lastTurnOpen(withStore(session.locator, (db) => messages(db)))
          } catch {
            // Mid-write; asked again at the next poll.
          }
          entry = { key: written.key, open }
          live.set(session.locator, entry)
        }
        if (entry.open) running.push({ id: session.id, fingerprint: written.key })
      }
      for (const directory of live.keys()) if (!seen.has(directory)) live.delete(directory)
      return running
    },
    dispose() {
      listed.clear()
      live.clear()
      known = []
    },
  }
}

/**
 * Which reading of a store a revision stands for. A new value makes the server list and
 * read every saved chat once more, so what an older reader got wrong is replaced: 2 took
 * TasteCode's instructions off first prompts and dated them at the chat's start, 3 took
 * the list of attached files off prompts, without which Cursor turns showed twice, and 4
 * reads compacted summary archives, ignores empty WAL files, and keys turns by blob hash.
 */
const READER = 4

/**
 * The store's size and time, with its write-ahead log's, which Cursor writes first.
 * Opening a closed WAL store read-only makes SQLite leave behind a 0-byte `-wal` file
 * with the current time; ignore a 0-byte `-wal` so reading a chat never looks like a
 * write by Cursor.
 */
async function revision(directory: string): Promise<{ key: string; mtimeMs: number } | undefined> {
  const [db, walStat] = await Promise.all([
    stat(path.join(directory, 'store.db')).catch(() => undefined),
    stat(path.join(directory, 'store.db-wal')).catch(() => undefined),
  ])
  if (!db?.isFile()) return undefined
  const wal = walStat?.isFile() && walStat.size > 0 ? walStat : undefined
  return {
    key: `r${READER}:${db.size}:${db.mtimeMs}:${wal?.size ?? 0}:${wal?.mtimeMs ?? 0}`,
    mtimeMs: Math.max(db.mtimeMs, wal?.mtimeMs ?? 0),
  }
}

function withStore<T>(directory: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path.join(directory, 'store.db'), {
    readOnly: true,
    allowExtension: false,
  })
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function describe(
  directory: string,
  written: { key: string; mtimeMs: number },
): ProviderHistorySession | null {
  return withStore(directory, (db) => {
    const meta = chatMeta(db)
    const id = text(meta['agentId']) ?? path.basename(directory)
    const chat = messages(db, meta)
    const prompts = chat.flatMap((message) => (message.role === 'user' ? [prompt(message)] : []))
    const asked = prompts.find((value) => value?.words) ?? prompts.find((value) => value)
    const first = asked?.words || (asked?.files[0] && lastSegment(asked.files[0]))
    if (!first) return null
    const workspacePath = chat.map(workspaceOf).find((value) => value)
    if (!workspacePath || !path.isAbsolute(workspacePath)) return null
    const name = text(meta['name'])
    const named = name !== undefined && name !== 'New Agent'
    return {
      id,
      workspacePath,
      title: named ? name : title(first),
      ...(named ? { named: true } : {}),
      createdAt: number(meta['createdAt']) ?? written.mtimeMs,
      updatedAt: written.mtimeMs,
      revision: written.key,
      locator: directory,
    }
  })
}

function chatMeta(db: DatabaseSync): Row {
  const row = db.prepare(`SELECT value FROM meta WHERE key = '0'`).get() as Row | undefined
  const value = text(row?.['value'])
  if (!value) return {}
  try {
    return record(JSON.parse(Buffer.from(value, 'hex').toString('utf8')))
  } catch {
    return {}
  }
}

/**
 * The chat's messages in chronological order, from its root blob: compacted
 * `summary_archives` (field 13, or legacy field 11 `summary_archive`) first,
 * then `root_prompt_messages_json` (field 1). Throws INCOMPLETE_PROVIDER_HISTORY
 * if any referenced root, archive, or message blob is missing so callers keep
 * the previous import instead of dropping history on a mid-write read.
 */
function messages(db: DatabaseSync, meta: Row = chatMeta(db)): Message[] {
  const rootId = text(meta['latestRootBlobId'])
  if (!rootId) return []
  const blob = db.prepare('SELECT data FROM blobs WHERE id = ?')
  const read = (id: string): Uint8Array | undefined => {
    const row = blob.get(id) as Row | undefined
    return row?.['data'] instanceof Uint8Array ? row['data'] : undefined
  }
  const root = read(rootId)
  if (!root) throw incompleteHistoryError()
  const rootFields = protobufFields(root)
  const blobIds: string[] = []
  const multiArchives = rootFields.filter(
    (field) => field.number === 13 && field.bytes?.length === 32,
  )
  const archiveFields =
    multiArchives.length > 0
      ? multiArchives
      : rootFields.filter((field) => field.number === 11 && field.bytes?.length === 32)
  for (const field of archiveFields) {
    const archive = read(Buffer.from(field.bytes!).toString('hex'))
    if (!archive) throw incompleteHistoryError()
    for (const archivedField of protobufFields(archive)) {
      if (archivedField.number === 1 && archivedField.bytes?.length === 32) {
        blobIds.push(Buffer.from(archivedField.bytes).toString('hex'))
      }
    }
  }
  for (const field of rootFields) {
    if (field.number === 1 && field.bytes?.length === 32) {
      blobIds.push(Buffer.from(field.bytes).toString('hex'))
    }
  }
  const result: Message[] = []
  for (const id of blobIds) {
    const data = read(id)
    if (!data) throw incompleteHistoryError()
    try {
      const message = record(JSON.parse(Buffer.from(data).toString('utf8')))
      if (typeof message['role'] === 'string' && !isSummaryMessage(message)) {
        result.push({ id, role: message['role'], content: message['content'] })
      }
    } catch {
      /* A blob that is no JSON message is skipped. */
    }
  }
  return result
}

function isSummaryMessage(message: Row): boolean {
  const providerOptions = record(message['providerOptions'])
  const cursor = record(providerOptions['cursor'])
  return cursor['isSummary'] === true
}

function incompleteHistoryError(cause?: unknown): Error {
  return Object.assign(
    new Error('Saved Cursor chat is incomplete', cause === undefined ? undefined : { cause }),
    { code: 'INCOMPLETE_PROVIDER_HISTORY' },
  )
}

function isIncompleteHistoryError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'INCOMPLETE_PROVIDER_HISTORY'
}

type Field = { number: number; bytes?: Uint8Array; value?: number }

/** The top-level fields of a protobuf message; enough to read the root's list of blobs. */
export function protobufFields(data: Uint8Array): Field[] {
  const fields: Field[] = []
  let at = 0
  const varint = (): number => {
    let result = 0
    let shift = 0
    for (;;) {
      if (at >= data.length) throw new Error('truncated')
      const byte = data[at++]!
      result += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) return result
      shift += 7
    }
  }
  try {
    while (at < data.length) {
      const key = varint()
      const number = Math.floor(key / 8)
      const wire = key % 8
      if (wire === 0) fields.push({ number, value: varint() })
      else if (wire === 2) {
        const length = varint()
        if (at + length > data.length) throw new Error('truncated')
        fields.push({ number, bytes: data.subarray(at, at + length) })
        at += length
      } else if (wire === 1) at += 8
      else if (wire === 5) at += 4
      else break
    }
  } catch {
    /* A cut-off message keeps the fields read before the cut. */
  }
  return fields
}

type Prompt = { words: string; files: string[] }

/** A prompt the user typed, from Cursor's `<user_query>` wrapper: its words and files. */
function prompt(message: Message): Prompt | undefined {
  const words = contentText(message.content)
  const match = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(words)
  const asked = withoutFiles(
    withoutInterruptedPriorMessages(withoutInstructions(match?.[1]?.trim() ?? '')),
  )
  return asked.words || asked.files.length ? asked : undefined
}

/**
 * The adapter names a prompt's files in a list at its end (adapter.ts); they are its
 * attachments. A list with anything but whole paths in it is the user's own.
 */
function withoutFiles(words: string): Prompt {
  const list = /(?:^|\n\n)Attached files:\n((?:- [^\n]+(?:\n|$))+)$/.exec(words)
  const files =
    list?.[1]
      ?.trimEnd()
      .split('\n')
      .map((line) => line.slice(2)) ?? []
  if (!list || !files.every((file) => path.posix.isAbsolute(file) || path.win32.isAbsolute(file)))
    return { words, files: [] }
  return { words: words.slice(0, list.index).trim(), files }
}

function lastSegment(file: string): string {
  return file.split(/[\\/]/).at(-1) || file
}

const INSTRUCTIONS_OPEN = '<system-instructions>\n'
const INSTRUCTIONS_CLOSE = '\n</system-instructions>\n\n'
const INTERRUPTED_PRIOR_OPEN = '<interrupted-prior-messages>\n'
const INTERRUPTED_PRIOR_CLOSE = '\n</interrupted-prior-messages>\n\n'

/**
 * The prompt without the instructions block the adapter puts in front of a chat's first
 * prompt (adapter.ts): Cursor saves it inside the user's query. Left on, the saved turn
 * matched no turn TasteCode stored, so the chat showed it a second time with the
 * instructions in it, and a listed chat was titled after them.
 */
function withoutInstructions(words: string): string {
  if (!words.startsWith(INSTRUCTIONS_OPEN)) return words
  const end = words.indexOf(INSTRUCTIONS_CLOSE, INSTRUCTIONS_OPEN.length)
  return end === -1 ? words : words.slice(end + INSTRUCTIONS_CLOSE.length).trim()
}

/**
 * The prompt without the pre-init interrupted-messages context block the adapter puts
 * in front of a follow-up prompt when an earlier turn stopped before Cursor established
 * a session id.
 */
function withoutInterruptedPriorMessages(words: string): string {
  if (!words.startsWith(INTERRUPTED_PRIOR_OPEN)) return words
  const end = words.indexOf(INTERRUPTED_PRIOR_CLOSE, INTERRUPTED_PRIOR_OPEN.length)
  return end === -1 ? words : words.slice(end + INTERRUPTED_PRIOR_CLOSE.length).trim()
}

/** The folder Cursor tells the model it works in, in the context it sends first. */
function workspaceOf(message: Message): string | undefined {
  if (message.role !== 'user') return undefined
  return /Workspace Path:\s*(\S[^\n]*)/.exec(contentText(message.content))?.[1]?.trim()
}

/** Whether the chat's last turn has not ended: no reply yet, or a reply still running tools. */
export function lastTurnOpen(chat: Message[]): boolean {
  for (const message of [...chat].reverse()) {
    if (message.role === 'system') continue
    if (message.role === 'tool') return true
    if (message.role === 'user') return prompt(message) !== undefined
    if (message.role === 'assistant')
      return parts(message).some((part) => part['type'] === 'tool-call')
  }
  return false
}

type Turn = { id: string; createdAt: number; items: Item[]; tools: Map<string, Item> }

export function cursorHistoryEvents(
  session: ProviderHistorySession,
  chat: Message[],
): DomainEvent[] {
  const turns: Turn[] = []
  // The store keeps no times; the turns are spread over the chat's life in order, the first
  // prompt at its start. The server dates them itself (`timesEstimated`).
  const at = (index: number) =>
    session.createdAt +
    Math.round(((session.updatedAt - session.createdAt) * index) / Math.max(chat.length, 1))
  // Derive turn/item ids from each message's blob hash plus its occurrence count
  // so compaction (which moves older messages to summary_archives and inserts a
  // summary in root_prompt_messages_json) never renumbers surviving turns, while
  // identical repeated prompts still keep distinct ids.
  const seen = new Map<string, number>()
  const nextId = (message: Message): string => {
    const hash =
      message.id ??
      createHash('sha256')
        .update(JSON.stringify({ role: message.role, content: message.content }))
        .digest('hex')
    const count = (seen.get(hash) ?? 0) + 1
    seen.set(hash, count)
    return count === 1 ? `${session.id}:${hash}` : `${session.id}:${hash}:${count}`
  }
  chat.forEach((message, index) => {
    const time = message.role === 'user' && turns.length === 0 ? session.createdAt : at(index)
    if (message.role === 'user') {
      const asked = prompt(message)
      // Nobody typed that one: what came after a lost connection belongs to the turn before.
      if (!asked || asked.words === RECONNECT_PROMPT) return
      const id = nextId(message)
      const item = chatMessage(id, id, 'user', asked.words, time)
      turns.push({
        id,
        createdAt: time,
        items: [asked.files.length ? { ...item, attachments: asked.files } : item],
        tools: new Map(),
      })
      return
    }
    const turn = turns.at(-1)
    if (!turn) return
    if (message.role === 'assistant') {
      const id = nextId(message)
      parts(message).forEach((part, partIndex) => {
        const partId = `${id}-${partIndex}`
        if (part['type'] === 'text' && text(part['text'])) {
          turn.items.push(
            chatMessage(partId, turn.id, 'assistant', text(part['text'])!.trim(), time),
          )
        } else if (part['type'] === 'reasoning' && text(part['text'])) {
          turn.items.push({
            id: partId,
            turnId: turn.id,
            type: 'reasoning',
            status: 'completed',
            text: text(part['text'])!,
            createdAt: time,
          })
        } else if (part['type'] === 'tool-call') {
          const item = toolItem(
            partId,
            turn.id,
            text(part['toolName']) ?? 'tool',
            record(part['args']),
            time,
          )
          turn.items.push(item)
          const call = text(part['toolCallId'])
          if (call) turn.tools.set(call, item)
        }
      })
    } else if (message.role === 'tool') {
      for (const part of parts(message)) {
        if (part['type'] !== 'tool-result') continue
        const item = turn.tools.get(text(part['toolCallId']) ?? '')
        const output = typeof part['result'] === 'string' ? part['result'] : ''
        if (item && output)
          item.text = item.type === 'tool_call' ? `${item.text ?? ''}\n${output}` : output
      }
    }
  })
  if (!turns.length) return []
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: {
        id: session.id,
        provider: 'cursor',
        workspacePath: session.workspacePath,
        title: session.title,
        createdAt: session.createdAt,
      },
    },
  ]
  const open = lastTurnOpen(chat)
  turns.forEach((turn, index) => {
    events.push({
      type: 'turn.started',
      turn: { id: turn.id, threadId: session.id, status: 'running', createdAt: turn.createdAt },
    })
    for (const item of turn.items) events.push({ type: 'item.completed', item })
    // Cursor saves no end for a turn; only the last can still be under way.
    events.push({
      type: 'turn.completed',
      turnId: turn.id,
      status: open && index === turns.length - 1 ? 'interrupted' : 'completed',
    })
  })
  return events
}

/** As the live adapter shows Cursor's tools: commands, file changes, and other calls. */
function toolItem(id: string, turnId: string, name: string, args: Row, createdAt: number): Item {
  const base = { id, turnId, status: 'completed' as const, createdAt }
  if (/shell|terminal|command/i.test(name)) {
    const cwd = text(args['workingDirectory'])
    return {
      ...base,
      type: 'command',
      command: text(args['command']) ?? name,
      ...(cwd ? { cwd } : {}),
    }
  }
  if (/write|edit|delete|move|replace/i.test(name)) {
    const file = text(args['path']) ?? text(args['file_path']) ?? text(args['filePath'])
    if (file) return { ...base, type: 'file_change', path: file }
  }
  return { ...base, type: 'tool_call', text: `${name}\n${JSON.stringify(args)}` }
}

function chatMessage(
  id: string,
  turnId: string,
  role: 'user' | 'assistant',
  value: string,
  createdAt: number,
): Item {
  return { id, turnId, type: 'message', role, status: 'completed', text: value, createdAt }
}

function parts(message: Message): Row[] {
  return Array.isArray(message.content) ? message.content.map(record) : []
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .flatMap((part) => {
      const entry = record(part)
      return entry['type'] === 'text' && text(entry['text']) ? [text(entry['text'])!] : []
    })
    .join('\n')
}

function title(words: string): string {
  const line = words.split('\n').find((value) => value.trim()) ?? words
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line.trim()
}

async function directories(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

function inside(folder: string, directory: string): boolean {
  const relative = path.relative(folder, directory)
  return (
    !relative.startsWith('..') &&
    !path.isAbsolute(relative) &&
    relative.split(path.sep).length === 2
  )
}

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
