import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import {
  compactedLine,
  notCompactedLine,
  type DomainEvent,
  type Item,
  type ProviderHistorySession,
  type ProviderHistorySource,
  type ProviderLiveSession,
} from '@harness/contracts'
import { callText, exitCode, toolKind } from './events.js'

/**
 * OpenCode's chats live in `opencode.db`. 2.x writes `session_v2` and
 * `session_message`; older builds wrote `session`, `message` and `part`, and 2.x
 * keeps those beside the new ones. Both were read from a real database of
 * OpenCode 2.2.1. Tables it did not have before it migrated are simply absent.
 */
const DATABASE = 'opencode.db'

/**
 * How soon after a summary OpenCode puts the prompt below it that no longer fitted: it writes both
 * in one go. Nobody starts it again and types the prompt once more in that time.
 */
const REPEATED_WITHIN_MS = 1_000

/** Counted up when this reader reads more of a session, so chats read before are read again. */
const READER = 5

const SYSTEM_INSTRUCTIONS_OPEN = '<system-instructions>\n'
const SYSTEM_INSTRUCTIONS_CLOSE = '\n</system-instructions>\n\n'

function withoutSystemInstructions(value: string): string {
  if (!value.startsWith(SYSTEM_INSTRUCTIONS_OPEN)) return value
  const close = value.indexOf(SYSTEM_INSTRUCTIONS_CLOSE, SYSTEM_INSTRUCTIONS_OPEN.length)
  return close === -1 ? value : value.slice(close + SYSTEM_INSTRUCTIONS_CLOSE.length)
}

type Row = Record<string, unknown>
/** `open`: the turn has not ended; its last reply is unfinished or none came yet. */
type Turn = { id: string; createdAt: number; items: Item[]; failed: boolean; open: boolean }

/**
 * How long a session may go without writing before its unfinished turn counts as
 * stopped. OpenCode keeps no record of which sessions run, so a turn is running
 * while its last reply has not finished and OpenCode keeps writing. A tool that
 * runs silently for longer shows as stopped until OpenCode writes again; a CLI
 * that was killed mid-turn shows as running for this long.
 */
export const OPENCODE_QUIET_MS = 3 * 60_000
/** How long a session OpenCode marks busy may go without writing before it counts as stopped. */
const BUSY_QUIET_MS = 30 * 60_000
/** Sessions changed this long ago or longer are not looked at for a running turn. */
const LIVE_LOOKBACK_MS = 2 * 60 * 60_000

export type OpenCodeHistorySource = ProviderHistorySource & {
  present(): boolean
  /** `now` is the clock that decides what is recent; tests pass their own. */
  live(now?: number): Promise<ProviderLiveSession[]>
}

export function createOpenCodeHistorySource(
  options: { root?: string } = {},
): OpenCodeHistorySource {
  const root =
    options.root ??
    process.env['OPENCODE_DATA_DIR'] ??
    path.join(
      process.env['XDG_DATA_HOME'] ?? path.join(os.homedir(), '.local', 'share'),
      'opencode',
    )
  const file = path.join(root, DATABASE)
  const withDatabase = <T>(read: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
    try {
      return read(db)
    } finally {
      db.close()
    }
  }
  return {
    present: () => existsSync(file),
    // A chat TasteCode ran through OpenCode is named after its session: `opencode-<id>`.
    resolveSessionId: (threadId) =>
      threadId.startsWith('opencode-') ? threadId.slice('opencode-'.length) : threadId,
    async list() {
      if (!existsSync(file)) return []
      // A database whose 2.x table is still empty keeps its chats in the older ones,
      // as read() does for each session.
      return withDatabase((db) => {
        const v2 = hasTable(db, 'session_v2') && hasTable(db, 'session_message') ? listV2(db) : []
        return v2.length || !hasTable(db, 'session') ? v2 : listLegacy(db)
      })
    },
    async live(now: number = Date.now()) {
      if (!existsSync(file)) return []
      return withDatabase((db) => liveSessions(db, now))
    },
    async read(session) {
      if (!existsSync(file)) return []
      // 1.x builds already create an empty `session_message` and keep writing the older tables.
      const turns = withDatabase((db) => {
        const v2 = hasTable(db, 'session_message') ? readV2(db, session.id) : []
        return v2.length || !hasTable(db, 'message') ? v2 : readLegacy(db, session.id)
      })
      return transcriptEvents(session, turns)
    },
  }
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some(
    (row) => row['name'] === column,
  )
}

export function hasTable(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !==
    undefined
  )
}

function listV2(db: DatabaseSync): ProviderHistorySession[] {
  const rows = db
    .prepare(
      `SELECT s.id, s.directory, s.title, s.time_created, s.time_updated, s.time_archived,
              (SELECT COUNT(*) FROM session_message m
                WHERE m.session_id = s.id AND m.type = 'user') AS prompts
         FROM session_v2 s WHERE s.parent_id IS NULL`,
    )
    .all() as Row[]
  return rows.flatMap(savedSession)
}

function listLegacy(db: DatabaseSync): ProviderHistorySession[] {
  const rows = db
    .prepare(
      `SELECT s.id, s.directory, s.title, s.time_created, s.time_updated, s.time_archived,
              (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) AS prompts
         FROM session s WHERE s.parent_id IS NULL`,
    )
    .all() as Row[]
  return rows.flatMap(savedSession)
}

/** A child session is a sub-agent's run; it belongs to its parent's chat, not the list. */
function savedSession(row: Row): ProviderHistorySession[] {
  const id = text(row['id'])
  const workspacePath = text(row['directory'])
  const createdAt = number(row['time_created'])
  const prompts = number(row['prompts'])
  if (!id || !workspacePath || !path.isAbsolute(workspacePath)) return []
  if (createdAt === undefined || !prompts) return []
  const updatedAt = number(row['time_updated']) ?? createdAt
  return [
    {
      id,
      workspacePath,
      title: text(row['title']) ?? '',
      createdAt,
      updatedAt,
      revision: `${READER}:${updatedAt}:${prompts}`,
      ...(row['time_archived'] === null || row['time_archived'] === undefined
        ? {}
        : { archived: true }),
    },
  ]
}

function readV2(db: DatabaseSync, sessionId: string): Turn[] {
  const rows = db
    .prepare(
      `SELECT id, type, time_created, data FROM session_message
        WHERE session_id = ? ORDER BY seq, id`,
    )
    .all(sessionId) as Row[]
  // 2.4 keeps a reply's text and tools in `session_part`, its message's `content` empty;
  // 2.2 kept them in `content`.
  const parts = new Map<string, Row[]>()
  if (hasTable(db, 'session_part')) {
    const order = hasColumn(db, 'session_part', 'ordinal') ? 'ordinal' : 'rowid'
    for (const row of db
      .prepare(`SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY ${order}`)
      .all(sessionId) as Row[]) {
      const owner = text(row['message_id'])
      const part = parsed(row['data'])
      if (owner && part) parts.set(owner, [...(parts.get(owner) ?? []), part])
    }
  }
  const turns: Turn[] = []
  for (const row of rows) {
    const id = text(row['id'])
    const data = parsed(row['data'])
    if (!id || !data) continue
    const createdAt = number(row['time_created']) ?? 0
    if (row['type'] === 'user') {
      const files = Array.isArray(data['files']) ? (data['files'] as Array<Row | null>) : []
      const prompt = promptItem(
        id,
        withoutSystemInstructions(text(data['text']) ?? ''),
        files,
        createdAt,
      )
      if (prompt) turns.push({ id, createdAt, items: [prompt], failed: false, open: true })
    } else if (row['type'] === 'assistant') {
      const turn = turns.at(-1)
      if (!turn) continue
      turn.open = replyUnfinished(data)
      const content =
        Array.isArray(data['content']) && data['content'].length
          ? data['content']
          : (parts.get(id) ?? [])
      for (const [index, value] of content.entries()) {
        const part = value as Row
        const partId = text(part['id']) ?? `${id}-${index}`
        const at = number((part['time'] as Row | undefined)?.['created']) ?? createdAt
        if (part['type'] === 'text' && text(part['text'])) {
          turn.items.push(message(`${id}-${partId}`, turn.id, 'assistant', text(part['text'])!, at))
        } else if (part['type'] === 'reasoning' && text(part['text'])) {
          turn.items.push({
            id: `${id}-${partId}`,
            turnId: turn.id,
            type: 'reasoning',
            status: 'completed',
            text: text(part['text'])!,
            createdAt: at,
          })
        } else if (part['type'] === 'tool') {
          const state = (part['state'] ?? {}) as Row
          turn.items.push(
            toolItem(`${id}-${partId}`, turn.id, text(part['name']) ?? 'tool', state, at, {
              output: contentText(state['content']),
            }),
          )
        }
      }
      const failure = errorMessage(data['error'])
      if (failure) {
        turn.failed = true
        turn.items.push(errorItem(`${id}-error`, turn.id, failure, createdAt))
      }
    } else if (row['type'] === 'idle') {
      // 2.4 writes the end of a turn as its own row.
      const turn = turns.at(-1)
      if (turn) turn.open = false
    }
  }
  return turns.filter((turn) => turn.items.length)
}

function readLegacy(db: DatabaseSync, sessionId: string): Turn[] {
  const messages = db
    .prepare(
      `SELECT id, time_created, data FROM message
        WHERE session_id = ? ORDER BY time_created, id`,
    )
    .all(sessionId) as Row[]
  const parts = db
    .prepare(`SELECT id, message_id, data FROM part WHERE session_id = ? ORDER BY id`)
    .all(sessionId) as Row[]
  const byMessage = new Map<string, Row[]>()
  for (const part of parts) {
    const owner = text(part['message_id'])
    if (owner) byMessage.set(owner, [...(byMessage.get(owner) ?? []), part])
  }
  const turns: Turn[] = []
  /** The words of the last prompt, whether a compaction runs that it no longer fitted in, and
      when one was over. */
  let asked = ''
  let tooLarge = false
  let summedUpAt: number | undefined
  for (const row of messages) {
    const id = text(row['id'])
    const data = parsed(row['data'])
    if (!id || !data) continue
    const createdAt = number(row['time_created']) ?? 0
    const owned = byMessage.get(id) ?? []
    if (data['role'] === 'user') {
      const sent = owned.flatMap((part): Row[] => {
        const value = parsed(part['data'])
        return value && !addedByOpenCode(value) ? [value] : []
      })
      const compaction = sent.find((part) => part['type'] === 'compaction')
      if (compaction) {
        tooLarge = compaction['overflow'] === true
        summedUpAt = undefined
        continue
      }
      const words = sent.flatMap((part): string[] =>
        part['type'] === 'text' && text(part['text']) ? [text(part['text'])!] : [],
      )
      const files = sent.filter((part) => part['type'] === 'file')
      const since = summedUpAt === undefined ? -1 : createdAt - summedUpAt
      const again =
        since >= 0 && since < REPEATED_WITHIN_MS && withoutAttachedNames(words) === asked
      tooLarge = false
      summedUpAt = undefined
      if (again) continue
      asked = withoutAttachedNames(words)
      // One OpenCode wrote itself (what a sub-agent's end is told with) starts no turn: the
      // reply to it goes on with the one before.
      const prompt = promptItem(id, words.join('\n'), files, createdAt)
      if (prompt) turns.push({ id, createdAt, items: [prompt], failed: false, open: true })
      continue
    }
    const turn = turns.at(-1)
    if (!turn) continue
    turn.open = replyUnfinished(data)
    // The reply that sums a chat up is what OpenCode goes on with, not an answer.
    if (data['summary'] === true) {
      const line = compactionItem(`${id}-compaction`, turn, data, createdAt)
      if (line) turn.items.push(line)
      if (tooLarge && line?.text === compactedLine())
        summedUpAt = number((data['time'] as Row | undefined)?.['completed'])
      continue
    }
    for (const part of owned) {
      const partId = text(part['id'])
      const value = parsed(part['data'])
      if (!partId || !value) continue
      if (value['type'] === 'text' && text(value['text'])) {
        turn.items.push(message(partId, turn.id, 'assistant', text(value['text'])!, createdAt))
      } else if (value['type'] === 'reasoning' && text(value['text'])) {
        turn.items.push({
          id: partId,
          turnId: turn.id,
          type: 'reasoning',
          status: 'completed',
          text: text(value['text'])!,
          createdAt,
        })
      } else if (value['type'] === 'tool') {
        const state = (value['state'] ?? {}) as Row
        turn.items.push(
          toolItem(partId, turn.id, text(value['tool']) ?? 'tool', state, createdAt, {
            output: text(state['output']) ?? text(state['error']) ?? '',
          }),
        )
      }
    }
    const failure = errorMessage(data['error'])
    if (failure) {
      turn.failed = true
      turn.items.push(errorItem(`${id}-error`, turn.id, failure, createdAt))
    }
  }
  return turns.filter((turn) => turn.items.length)
}

/** The line of a compaction by its summary; none for one that was stopped or never ended. */
function compactionItem(id: string, turn: Turn, data: Row, createdAt: number): Item | undefined {
  const line = (value: string): Item => ({
    id,
    turnId: turn.id,
    type: 'notice',
    status: 'completed',
    text: value,
    createdAt,
  })
  const error = data['error'] as Row | null | undefined
  if (error?.['name'] === 'MessageAbortedError') turn.open = true
  else if (error) {
    turn.failed = true
    return line(notCompactedLine(errorMessage(error)?.split('\n', 1)[0]))
  }
  return turn.open ? undefined : line(compactedLine())
}

/**
 * A prompt's words as they were typed. One that no longer fitted is put below the summary once
 * more by OpenCode itself, with `[Attached image/png: a.png]` where a picture was.
 */
function withoutAttachedNames(words: readonly string[]): string {
  return words.filter((one) => !/^\[Attached [^\s:]+: .*\]$/u.test(one)).join('\n')
}

/**
 * Whether a reply leaves its turn unfinished: it is still being written (no
 * `time.completed`), or it ended to run tools and the next step has not begun.
 * Captured from OpenCode 1.18.31 (older tables) and 2.4.1; 2.2 replies had no
 * `time` and count as finished.
 */
function replyUnfinished(data: Row): boolean {
  if (data['error'] !== undefined && data['error'] !== null) return false
  const time = data['time'] as Row | undefined
  if (time && typeof time === 'object' && number(time['completed']) === undefined) return true
  return data['finish'] === 'tool-calls'
}

/**
 * Sessions with a turn running now. OpenCode 2.4 records it itself: a session is
 * busy from `time_busy` until a later `time_idle`; one written to within the last
 * half hour counts, so a CLI that crashed mid-turn does not run forever. Builds
 * without that record count a session written within the quiet time whose last
 * message is a prompt with no reply yet or an unfinished reply. The fingerprint
 * changes as OpenCode writes the reply.
 */
function liveSessions(db: DatabaseSync, now: number): ProviderLiveSession[] {
  const since = now - LIVE_LOOKBACK_MS
  const v2 = hasTable(db, 'session_v2') && hasTable(db, 'session_message')
  if (v2 && hasColumn(db, 'session_v2', 'time_busy') && hasColumn(db, 'session_v2', 'time_idle'))
    return busySessions(db, now)
  // Builds that write a row's time again as they add to it; the others only when they made it.
  const written = (table: string) =>
    hasColumn(db, table, 'time_updated') ? 'time_updated' : 'time_created'
  const rows = (
    v2
      ? db.prepare(
          `SELECT s.id,
                  (SELECT type FROM session_message m WHERE m.session_id = s.id
                    ORDER BY seq DESC LIMIT 1) AS last_type,
                  (SELECT data FROM session_message m WHERE m.session_id = s.id
                    ORDER BY seq DESC LIMIT 1) AS last_data,
                  (SELECT MAX(${written('session_message')}) FROM session_message m
                    WHERE m.session_id = s.id) AS active,
                  (SELECT COUNT(*) FROM session_message m WHERE m.session_id = s.id) AS written
             FROM session_v2 s WHERE s.parent_id IS NULL AND s.time_updated >= ?`,
        )
      : db.prepare(
          `SELECT s.id,
                  (SELECT data FROM message m WHERE m.session_id = s.id
                    ORDER BY time_created DESC, id DESC LIMIT 1) AS last_data,
                  MAX(IFNULL((SELECT MAX(${written('message')}) FROM message m
                               WHERE m.session_id = s.id), 0),
                      IFNULL((SELECT MAX(${hasColumn(db, 'part', 'time_updated') ? 'time_updated' : '0'})
                               FROM part p WHERE p.session_id = s.id), 0)) AS active,
                  (SELECT COUNT(*) FROM part p WHERE p.session_id = s.id) AS written
             FROM session s WHERE s.parent_id IS NULL AND s.time_updated >= ?`,
        )
  ).all(since) as Row[]
  return rows.flatMap((row) => {
    const id = text(row['id'])
    const active = number(row['active'])
    const last = parsed(row['last_data'])
    if (!id || active === undefined || !last || now - active > OPENCODE_QUIET_MS) return []
    const prompt = v2 ? row['last_type'] === 'user' : last['role'] === 'user'
    if (!prompt && (v2 || !replyUnfinished(last))) return []
    return [{ id, fingerprint: `${active}:${String(number(row['written']) ?? 0)}` }]
  })
}

/** Sessions OpenCode 2.4 marks busy, written to within the last half hour. */
function busySessions(db: DatabaseSync, now: number): ProviderLiveSession[] {
  const parts = hasTable(db, 'session_part') && hasColumn(db, 'session_part', 'time_updated')
  const rows = db
    .prepare(
      `SELECT s.id,
              MAX(IFNULL((SELECT MAX(time_updated) FROM session_message m
                           WHERE m.session_id = s.id), 0),
                  ${
                    parts
                      ? `IFNULL((SELECT MAX(time_updated) FROM session_part p
                                  WHERE p.session_id = s.id), 0)`
                      : '0'
                  }, s.time_busy) AS active,
              (SELECT COUNT(*) FROM session_message m WHERE m.session_id = s.id)
                ${parts ? '+ (SELECT COUNT(*) FROM session_part p WHERE p.session_id = s.id)' : ''}
                AS written
         FROM session_v2 s
        WHERE s.parent_id IS NULL AND s.time_busy IS NOT NULL
          AND (s.time_idle IS NULL OR s.time_busy > s.time_idle)`,
    )
    .all() as Row[]
  return rows.flatMap((row) => {
    const id = text(row['id'])
    const active = number(row['active'])
    if (!id || active === undefined || now - active > BUSY_QUIET_MS) return []
    return [{ id, fingerprint: `${active}:${String(number(row['written']) ?? 0)}` }]
  })
}

/**
 * OpenCode puts what it read of a mentioned file into the prompt as more text (`synthetic`),
 * and keeps notes the model never gets (`ignored`). Neither is what was typed.
 */
function addedByOpenCode(part: Row): boolean {
  return part['synthetic'] === true || part['ignored'] === true
}

/** What was typed, with the files that went with it; undefined for neither. */
function promptItem(
  id: string,
  words: string,
  files: ReadonlyArray<Row | null>,
  createdAt: number,
): Item | undefined {
  const attachments = files.flatMap((file) => attachedFile(file) ?? [])
  if (!words && !attachments.length) return undefined
  const prompt = message(id, id, 'user', words, createdAt)
  return attachments.length ? { ...prompt, attachments } : prompt
}

/** Where an attached file is; a picture OpenCode read already is a data URL in its place. */
function attachedFile(file: Row | null): string | undefined {
  const url = text(file?.['url']) ?? text(file?.['uri'])
  if (url?.startsWith('data:')) return url
  if (!url?.startsWith('file:')) return undefined
  try {
    return fileURLToPath(url)
  } catch {
    return undefined
  }
}

function message(
  id: string,
  turnId: string,
  role: 'user' | 'assistant',
  value: string,
  createdAt: number,
): Item {
  return { id, turnId, type: 'message', status: 'completed', role, text: value, createdAt }
}

function errorItem(id: string, turnId: string, value: string, createdAt: number): Item {
  return { id, turnId, type: 'error', status: 'failed', text: value, createdAt }
}

function toolItem(
  id: string,
  turnId: string,
  name: string,
  state: Row,
  createdAt: number,
  { output }: { output: string },
): Item {
  const input = (state['input'] ?? {}) as Row
  const status = state['status'] === 'error' ? 'failed' : 'completed'
  const kind = toolKind(name)
  if (kind === 'command') {
    return {
      id,
      turnId,
      type: 'command',
      status,
      command: text(input['command']) ?? text(input['cmd']) ?? name,
      ...(output ? { text: output } : {}),
      ...exitCode(state['metadata']),
      createdAt,
    }
  }
  if (kind === 'file_change') {
    return {
      id,
      turnId,
      type: 'file_change',
      status,
      path: text(input['filePath']) ?? text(input['path']) ?? name,
      createdAt,
    }
  }
  return {
    id,
    turnId,
    type: 'tool_call',
    status,
    text: callText(name, input, output),
    createdAt,
  }
}

function contentText(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value
    .flatMap((entry) => {
      const part = entry as Row | null
      return part?.['type'] === 'text' && text(part['text']) ? [text(part['text'])!] : []
    })
    .join('\n')
}

function transcriptEvents(session: ProviderHistorySession, turns: Turn[]): DomainEvent[] {
  if (!turns.length) return []
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: {
        id: session.id,
        provider: 'opencode',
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
    // An unfinished turn ended where the saved session stops, as the other readers end one.
    events.push({
      type: 'turn.completed',
      turnId: turn.id,
      status: turn.failed ? 'failed' : turn.open ? 'interrupted' : 'completed',
    })
  }
  return events
}

function parsed(value: unknown): Row | undefined {
  try {
    const result: unknown = JSON.parse(text(value) ?? 'null')
    return result !== null && typeof result === 'object' ? (result as Row) : undefined
  } catch {
    return undefined
  }
}

/**
 * The text of a reply's saved error. 2.x rows keep it as `{ message }`; 1.x rows keep
 * it as `{ name, data: { message } }`, captured in fixtures/opencode-1.18.31-v1-turns.json.
 */
function errorMessage(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const row = error as Row
  const data = row['data']
  return (
    text(row['message']) ??
    (typeof data === 'object' && data !== null ? text((data as Row)['message']) : undefined)
  )
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function number(value: unknown): number | undefined {
  const parsedValue = typeof value === 'bigint' ? Number(value) : value
  return typeof parsedValue === 'number' && Number.isFinite(parsedValue) ? parsedValue : undefined
}
