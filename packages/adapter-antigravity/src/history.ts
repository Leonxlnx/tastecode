import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import type {
  DomainEvent,
  Item,
  ProviderHistorySession,
  ProviderHistorySource,
  ProviderLiveSession,
} from '@harness/contracts'

/**
 * Antigravity saves each conversation as `conversations/<id>.db`, one protobuf step
 * per row of `steps`, and lists them in `conversation_summaries.db` with their run
 * status. The CLI (agy) keeps its own folder of the same shape beside the app's.
 *
 * Steps were read from agy 1.x and the app of 2026-11; their schema is not
 * published, so only these fields are read:
 * - every step: 1 its type, 5.1 when it was made (seconds, nanoseconds);
 * - type 14, a prompt: 19.2 its words;
 * - type 15, a reply: 20.1 its words, 20.3 what the agent says while it works;
 * - type 132, a tool: 5.4 the call (1 id, 2 name, 3 arguments as JSON), and in
 *   the first field from 100 up, .2.1 the tool's output.
 */
type Row = Record<string, unknown>

const PROMPT = 14
const REPLY = 15
const TOOL = 132
const READER = 2
const RUNNING = 'CASCADE_RUN_STATUS_RUNNING'
/** How long a conversation marked running may go without a change before it counts as stopped. */
export const ANTIGRAVITY_QUIET_MS = 30 * 60_000

export type AntigravityHistorySource = ProviderHistorySource & {
  /**
   * Antigravity type 14 steps do not always persist attachment paths/metadata
   * alongside the prompt text. When a saved prompt carries no attachments,
   * the server may match it against one nearby local turn by exact sent text.
   */
  readonly omitsAttachments: true
  /** `now` is the clock that decides what is recent; tests pass their own. */
  live(now?: number): Promise<ProviderLiveSession[]>
}

const ACP_THREAD_PREFIX = 'acp-antigravity-'

export function createAntigravityHistorySource(
  options: { roots?: string[] } = {},
): AntigravityHistorySource {
  const roots = (
    options.roots ?? [
      path.join(homedir(), '.gemini', 'antigravity'),
      path.join(homedir(), '.gemini', 'antigravity-cli'),
    ]
  ).map((root) => path.resolve(root))
  /** Each conversation's first prompt and time, kept while its summary stays the same. */
  const opened = new Map<string, { key: string; first: { words: string; at: number } | null }>()
  return {
    omitsAttachments: true,
    // agy acp's session id is the conversation's id; TasteCode prefixes it.
    resolveSessionId: (threadId) =>
      threadId.startsWith(ACP_THREAD_PREFIX) ? threadId.slice(ACP_THREAD_PREFIX.length) : threadId,
    async list() {
      const found: ProviderHistorySession[] = []
      const present = new Set<string>()
      for (const root of roots) {
        for (const row of summaries(root)) {
          const id = text(row['conversation_id'])
          if (!id || !/^[0-9a-f-]{36}$/i.test(id)) continue
          // A sub-agent's or the browser's conversation belongs to the one that started it.
          if (text(row['parent_conversation_id']) || (number(row['nesting_depth']) ?? 0) > 0)
            continue
          const file = path.join(root, 'conversations', `${id}.db`)
          if (!existsSync(file)) continue
          const workspacePath = workspaceOf(row['workspace_uris'])
          if (!workspacePath) continue
          const updatedAt = time(row['last_modified_time']) ?? 0
          const key = `r${READER}:${String(row['last_modified_time'])}:${String(row['step_count'])}`
          present.add(file)
          let entry = opened.get(file)
          if (entry?.key !== key) {
            let first: { words: string; at: number } | null = null
            try {
              first = withDatabase(file, firstPrompt)
            } catch {
              continue
            }
            entry = { key, first }
            opened.set(file, entry)
          }
          if (!entry.first) continue
          const named = text(row['title'])
          found.push({
            id,
            workspacePath,
            title: named ?? title(preview(row['preview']) ?? entry.first.words),
            ...(named ? { named: true } : {}),
            createdAt: entry.first.at,
            updatedAt,
            revision: key,
            locator: file,
          })
        }
      }
      for (const file of opened.keys()) if (!present.has(file)) opened.delete(file)
      return found.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    },
    async read(session) {
      const file = session.locator
      if (!file || !roots.some((root) => path.dirname(file) === path.join(root, 'conversations')))
        return []
      try {
        return antigravityHistoryEvents(session, withDatabase(file, steps))
      } catch {
        return []
      }
    },
    async live(now: number = Date.now()) {
      const running = new Map<string, ProviderLiveSession>()
      for (const root of roots) {
        for (const row of summaries(root)) {
          const id = text(row['conversation_id'])
          if (!id || row['killed'] === 1 || Number(row['killed']) === 1) continue
          const busy = row['status'] === RUNNING || Number(row['not_fully_idle']) === 1
          const changed = time(row['last_modified_time']) ?? 0
          if (!busy || now - changed > ANTIGRAVITY_QUIET_MS) continue
          running.set(id, {
            id,
            fingerprint: `${String(row['last_modified_time'])}:${String(row['step_count'])}:${walKey(root, id)}`,
          })
        }
      }
      return [...running.values()]
    },
  }
}

function summaries(root: string): Row[] {
  const file = path.join(root, 'conversation_summaries.db')
  if (!existsSync(file)) return []
  try {
    return withDatabase(
      file,
      (db) =>
        db
          .prepare(
            `SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris,
                  status, not_fully_idle, killed, parent_conversation_id, nesting_depth
             FROM conversation_summaries`,
          )
          .all() as Row[],
    )
  } catch {
    return []
  }
}

/** The conversation's write-ahead log, which grows while a turn writes its steps. */
function walKey(root: string, id: string): string {
  try {
    const info = statSync(path.join(root, 'conversations', `${id}.db-wal`))
    return `${info.size}:${info.mtimeMs}`
  } catch {
    return '-'
  }
}

function withDatabase<T>(file: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
  try {
    return read(db)
  } finally {
    db.close()
  }
}

type Step = { index: number; type: number; payload: Uint8Array }

function steps(db: DatabaseSync): Step[] {
  return (
    db.prepare('SELECT idx, step_type, step_payload FROM steps ORDER BY idx').all() as Row[]
  ).flatMap((row) =>
    row['step_payload'] instanceof Uint8Array
      ? [
          {
            index: Number(row['idx']),
            type: Number(row['step_type']),
            payload: row['step_payload'],
          },
        ]
      : [],
  )
}

function firstPrompt(db: DatabaseSync): { words: string; at: number } | null {
  const row = db
    .prepare('SELECT step_payload FROM steps WHERE step_type = ? ORDER BY idx LIMIT 1')
    .get(PROMPT) as Row | undefined
  const payload = row?.['step_payload']
  if (!(payload instanceof Uint8Array)) return null
  const words = unwrapped(string(payload, [19, 2]) ?? '')
  return words.trim() ? { words, at: stepTime(payload) ?? 0 } : null
}

export function antigravityHistoryEvents(
  session: ProviderHistorySession,
  saved: Step[],
): DomainEvent[] {
  type Turn = { id: string; createdAt: number; items: Item[]; ended: boolean }
  const turns: Turn[] = []
  for (const step of saved) {
    const at = stepTime(step.payload) ?? session.createdAt
    const id = `${session.id}:${step.index}`
    if (step.type === PROMPT) {
      const words = unwrapped(string(step.payload, [19, 2]) ?? '')
      const attachments = promptAttachments(step.payload)
      if (!words.trim() && attachments.length === 0) continue
      const user = message(id, id, 'user', words, at)
      turns.push({
        id,
        createdAt: at,
        ended: false,
        items: [attachments.length ? { ...user, attachments } : user],
      })
      continue
    }
    const turn = turns.at(-1)
    if (!turn) continue
    if (step.type === REPLY) {
      const working = string(step.payload, [20, 3])?.trim()
      const words = string(step.payload, [20, 1])?.trim()
      if (working)
        turn.items.push({
          id: `${id}-working`,
          turnId: turn.id,
          type: 'reasoning',
          status: 'completed',
          text: working,
          createdAt: at,
        })
      if (words) turn.items.push(message(id, turn.id, 'assistant', words, at))
      // A reply that asks for no tool is the turn's last.
      turn.ended = Boolean(words) && !has(step.payload, [20, 7])
    } else if (step.type === TOOL) {
      const call = submessage(step.payload, [5, 4])
      const name = (call && string(call, [2])) ?? 'tool'
      let args: Row = {}
      try {
        args = record(JSON.parse((call && string(call, [3])) ?? '{}'))
      } catch {
        /* Arguments that are no JSON are left out. */
      }
      turn.items.push(toolItem(id, turn.id, name, args, toolOutput(step.payload), at))
      turn.ended = false
    }
  }
  if (!turns.length) return []
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: {
        id: session.id,
        provider: 'antigravity',
        workspacePath: session.workspacePath,
        title: session.title,
        createdAt: session.createdAt,
      },
    },
  ]
  for (const turn of turns) {
    events.push({
      type: 'turn.started',
      turn: { id: turn.id, threadId: session.id, status: 'running', createdAt: turn.createdAt },
    })
    for (const item of turn.items) events.push({ type: 'item.completed', item })
    events.push({
      type: 'turn.completed',
      turnId: turn.id,
      status: turn.ended ? 'completed' : 'interrupted',
    })
  }
  return events
}

/** As the live adapter shows agy's tools: commands, file changes, and other calls. */
function toolItem(
  id: string,
  turnId: string,
  name: string,
  args: Row,
  output: string,
  createdAt: number,
): Item {
  const base = { id, turnId, status: 'completed' as const, createdAt }
  if (name === 'run_command') {
    return {
      ...base,
      type: 'command',
      command: text(args['CommandLine']) ?? name,
      ...(output ? { text: output } : {}),
    }
  }
  const file = text(args['Path']) ?? text(args['TargetFile']) ?? text(args['AbsolutePath'])
  if (/write|edit|replace/i.test(name) && file) return { ...base, type: 'file_change', path: file }
  return {
    ...base,
    type: 'tool_call',
    text: `${name}\n${JSON.stringify(args)}${output ? `\n${output}` : ''}`,
  }
}

/** A tool's output, without the times agy puts before it. */
function toolOutput(payload: Uint8Array): string {
  const field = fields(payload).find((entry) => entry.number >= 100 && entry.bytes)
  const raw = field?.bytes ? string(field.bytes, [2, 1]) : undefined
  return (raw ?? '').replace(/^(Created|Completed) At: [^\n]*\n/gm, '').trim()
}

function stepTime(payload: Uint8Array): number | undefined {
  const stamp = submessage(payload, [5, 1])
  if (!stamp) return undefined
  const seconds = integer(stamp, [1])
  if (seconds === undefined) return undefined
  return seconds * 1000 + Math.floor((integer(stamp, [2]) ?? 0) / 1_000_000)
}

function message(
  id: string,
  turnId: string,
  role: 'user' | 'assistant',
  value: string,
  createdAt: number,
): Item {
  return { id, turnId, type: 'message', role, status: 'completed', text: value, createdAt }
}

/**
 * Attachment paths or inline media markers stored alongside the prompt text in a
 * type 14 (`CortexStepUserInput`) step's field 19, excluding field 19.2 (the text).
 */
const MEDIA_MIME = /^(?:image\/[a-z0-9.+-]+|application\/pdf)$/i

function promptAttachments(payload: Uint8Array): string[] {
  const userInput = submessage(payload, [19])
  if (!userInput) return []
  const attachments: string[] = []
  const seenPaths = new Set<string>()
  for (const entry of fields(userInput)) {
    if (entry.number === 2 || !entry.bytes) continue
    const found = scanAttachmentSubmessage(entry.bytes, 0)
    if (found.paths.length > 0) {
      for (const file of found.paths) {
        if (!seenPaths.has(file)) {
          seenPaths.add(file)
          attachments.push(file)
        }
      }
    } else if (found.mime) {
      attachments.push(`data:${found.mime.toLowerCase()};base64,`)
    }
  }
  return attachments
}

type ScannedAttachments = { paths: string[]; mime?: string }

function scanAttachmentSubmessage(bytes: Uint8Array, depth: number): ScannedAttachments {
  const paths: string[] = []
  let mime: string | undefined
  const utf8 = Buffer.from(bytes).toString('utf8')
  const asPath = fileUriPath(utf8)
  if (asPath) return { paths: [asPath] }
  if (MEDIA_MIME.test(utf8)) return { paths: [], mime: utf8 }
  if (depth >= 4) return { paths }
  for (const field of fields(bytes)) {
    if (!field.bytes) continue
    const child = scanAttachmentSubmessage(field.bytes, depth + 1)
    paths.push(...child.paths)
    if (!mime && child.mime) mime = child.mime
  }
  return mime ? { paths, mime } : { paths }
}

function fileUriPath(value: string): string | undefined {
  if (!value.startsWith('file://') || /[\r\n\0]/.test(value)) return undefined
  try {
    const resolved = fileURLToPath(value)
    return path.isAbsolute(resolved) ? resolved : undefined
  } catch {
    return undefined
  }
}

/**
 * The summary's preview of the first prompt. It is cut short, so one that begins
 * inside TasteCode's instructions holds none of the user's words.
 */
function preview(value: unknown): string | undefined {
  const words = unwrapped(text(value) ?? '').trim()
  return words && !words.startsWith('<system-instructions>') ? words : undefined
}

/**
 * A prompt's words, without the instructions TasteCode puts before them.
 * Preserves the user's own leading and trailing whitespace so echo matching
 * against local submissions does not duplicate prompts with trailing spaces.
 */
function unwrapped(words: string): string {
  return words.replace(/^<system-instructions>[\s\S]*?<\/system-instructions>(?:\r?\n)+/, '')
}

function title(words: string): string {
  const line = words.split('\n').find((value) => value.trim()) ?? words
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line.trim()
}

function workspaceOf(value: unknown): string | undefined {
  try {
    const uris: unknown = JSON.parse(String(value))
    const first = Array.isArray(uris)
      ? uris.find((uri) => typeof uri === 'string' && uri.startsWith('file://'))
      : undefined
    const folder = typeof first === 'string' ? fileURLToPath(first) : undefined
    return folder && path.isAbsolute(folder) ? folder : undefined
  } catch {
    return undefined
  }
}

/** SQLite's `YYYY-MM-DD HH:MM:SS.ffffff+00:00`, as Antigravity writes its times. */
function time(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const parsed = Date.parse(value.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1'))
  return Number.isFinite(parsed) ? parsed : undefined
}

// A protobuf reader for the few fields named above.

type Field = { number: number; bytes?: Uint8Array; value?: number }

export function fields(data: Uint8Array): Field[] {
  const result: Field[] = []
  let at = 0
  const varint = (): number => {
    let value = 0
    let shift = 0
    for (;;) {
      if (at >= data.length) throw new Error('truncated')
      const byte = data[at++]!
      value += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) return value
      shift += 7
    }
  }
  try {
    while (at < data.length) {
      const key = varint()
      const number = Math.floor(key / 8)
      const wire = key % 8
      if (number === 0) break
      if (wire === 0) result.push({ number, value: varint() })
      else if (wire === 2) {
        const length = varint()
        if (at + length > data.length) break
        result.push({ number, bytes: data.subarray(at, at + length) })
        at += length
      } else if (wire === 1) at += 8
      else if (wire === 5) at += 4
      else break
    }
  } catch {
    /* A cut-off message keeps the fields read before the cut. */
  }
  return result
}

function submessage(data: Uint8Array, pathOf: number[]): Uint8Array | undefined {
  let current: Uint8Array | undefined = data
  for (const number of pathOf) {
    current = current ? fields(current).find((field) => field.number === number)?.bytes : undefined
  }
  return current
}

function has(data: Uint8Array, pathOf: number[]): boolean {
  return submessage(data, pathOf) !== undefined
}

function string(data: Uint8Array, pathOf: number[]): string | undefined {
  const bytes = submessage(data, pathOf)
  return bytes ? Buffer.from(bytes).toString('utf8') : undefined
}

function integer(data: Uint8Array, pathOf: number[]): number | undefined {
  const parent = pathOf.length > 1 ? submessage(data, pathOf.slice(0, -1)) : data
  return parent ? fields(parent).find((field) => field.number === pathOf.at(-1))?.value : undefined
}

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function number(value: unknown): number | undefined {
  const parsed = typeof value === 'bigint' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}
