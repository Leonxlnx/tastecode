import { constants, existsSync, lstatSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { ProviderIdSchema, type DomainEvent, type Item, type ProviderId } from '@harness/contracts'
import {
  UNAVAILABLE_ATTACHMENT,
  type ChatImportReader,
  type SavedChat,
  type SavedProject,
} from './chat-import.js'
import { DatabaseSync } from './sqlite.js'
import { MAX_ATTACHMENT_BYTES } from './uploaded-attachment.js'

/**
 * T3 Code keeps its chats in one SQLite database under `~/.t3/userdata`:
 * `statev2.sqlite` on current builds, `state.sqlite` on older ones. Current
 * builds migrate the older file and leave it behind, so the newer one wins.
 * The legacy projections and v2 payloads store sidebar state in different places.
 */
const V2_FILE = 'statev2.sqlite'
const LEGACY_FILE = 'state.sqlite'
/** What SQLite says of a file without the tables (1), a damaged one (11) and no database (26). */
const UNREADABLE_DATABASE = new Set([1, 11, 26])
/** What a tool step keeps. A preview tool saved whole screenshots as text. */
const TOOL_TEXT_CHARACTERS = 64_000
/** How much of that is its end, where a failed build says why. */
const TOOL_TEXT_END_CHARACTERS = 24_000
const ATTACHMENT_EXTENSIONS = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/avif', '.avif'],
  ['application/json', '.json'],
  ['application/pdf', '.pdf'],
  ['application/zip', '.zip'],
  ['application/octet-stream', '.bin'],
  ['text/plain', '.txt'],
  ['text/markdown', '.md'],
  ['text/csv', '.csv'],
  ['audio/wav', '.wav'],
  ['audio/mpeg', '.mp3'],
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
])

type Row = Record<string, unknown>
type Turn = {
  id: string
  createdAt: number
  items: Item[]
  status: 'failed' | 'interrupted' | 'completed'
  completedAt?: number
}
/** Where files are kept, and those a read found that still need copying there, by their name there. */
type Attachments = {
  saved: string
  from: string
  copies: Map<string, { file: string; label: string }>
}

export function createT3CodeReader(options: {
  /** Attachments are copied here, so a chat keeps them if T3 Code is removed later. */
  attachmentsDir: string
  root?: string
}): ChatImportReader {
  const userData = path.join(
    options.root ?? process.env['T3CODE_HOME'] ?? path.join(os.homedir(), '.t3'),
    'userdata',
  )
  const open = (file: string) =>
    new DatabaseSync(path.join(userData, file), { readOnly: true, allowExtension: false })
  /** A newer file that is damaged, or that the chats never moved to, must not hide the older one. */
  const holdsChats = () => {
    try {
      const db = open(V2_FILE)
      try {
        return (
          db.prepare('SELECT 1 FROM orchestration_v2_projection_threads LIMIT 1').get() !==
          undefined
        )
      } finally {
        db.close()
      }
    } catch (error) {
      // One in use or out of reach for a moment is no reason to list what is older.
      const code = Number((error as { errcode?: unknown }).errcode)
      if (UNREADABLE_DATABASE.has(code & 0xff)) return false
      throw error
    }
  }
  const find = () => {
    const legacy = existsSync(path.join(userData, LEGACY_FILE))
    if (existsSync(path.join(userData, V2_FILE)) && (!legacy || holdsChats()))
      return { file: V2_FILE, v2: true }
    return legacy ? { file: LEGACY_FILE, v2: false } : undefined
  }
  /** The file whose chats were listed: each is read from there. */
  let listed: ReturnType<typeof find>
  return {
    id: 't3-code',
    name: 'T3 Code',
    present: () => [V2_FILE, LEGACY_FILE].some((file) => existsSync(path.join(userData, file))),
    projects() {
      const found = find()
      if (!found) return []
      const db = open(found.file)
      try {
        return listProjects(db)
      } finally {
        db.close()
      }
    },
    async list() {
      const found = (listed = find())
      if (!found) return []
      const db = open(found.file)
      try {
        return found.v2 ? listV2(db) : listLegacy(db)
      } finally {
        db.close()
      }
    },
    async read(chat) {
      const found = listed ?? find()
      if (!found) return []
      const files: Attachments = {
        saved: path.join(options.attachmentsDir, 't3-code'),
        from: path.join(userData, 'attachments'),
        copies: new Map(),
      }
      const db = open(found.file)
      let turns: Turn[]
      try {
        turns = found.v2 ? await readV2(db, chat.id, files) : readLegacy(db, chat.id, files)
      } finally {
        db.close()
      }
      withoutLost(turns, await copyAttachments(files))
      return transcriptEvents(chat, turns)
    },
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !==
    undefined
  )
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Row[]
  return new Set(rows.flatMap((row) => (typeof row['name'] === 'string' ? [row['name']] : [])))
}

type ProviderThreadInfo = {
  providerThreadId: string
  threadId: string | undefined
  nativeId: string | undefined
  provider: ProviderId | undefined
}

/** A project can be empty, archived, or have a name unrelated to its folder. */
function listProjects(db: DatabaseSync): SavedProject[] {
  const columns = tableColumns(db, 'projection_projects')
  const fields = ['workspace_root', 'title', 'created_at', 'pinned_at', 'archived_at'].filter(
    (name) => columns.has(name),
  )
  const live = columns.has('deleted_at') ? ' WHERE deleted_at IS NULL' : ''
  const rows = db.prepare(`SELECT ${fields.join(', ')} FROM projection_projects${live}`).all()
  return rows.flatMap((row) => {
    const folder = text(row['workspace_root'])
    if (!folder || !path.isAbsolute(folder) || folder.includes('\0')) return []
    return [
      {
        path: folder,
        name: text(row['title'])?.trim() || path.basename(folder) || folder,
        createdAt: time(row['created_at']),
        pinned: !!row['pinned_at'],
        archivedAt: time(row['archived_at']),
      },
    ]
  })
}

function readProviderThreads(db: DatabaseSync): Map<string, ProviderThreadInfo> {
  const byId = new Map<string, ProviderThreadInfo>()
  if (!hasTable(db, 'orchestration_v2_projection_provider_threads')) return byId
  const cols = tableColumns(db, 'orchestration_v2_projection_provider_threads')
  const select = [
    'provider_thread_id',
    cols.has('thread_id') ? 'thread_id' : 'NULL AS thread_id',
    cols.has('provider') ? 'provider' : 'NULL AS provider',
    cols.has('driver') ? 'driver' : 'NULL AS driver',
    'payload_json',
  ].join(', ')
  const rows = db
    .prepare(`SELECT ${select} FROM orchestration_v2_projection_provider_threads`)
    .all() as Row[]
  for (const row of rows) {
    const providerThreadId = text(row['provider_thread_id'])
    if (!providerThreadId) continue
    const payload = json(row['payload_json'])
    const nativeRef = json(payload?.['nativeThreadRef'])
    const driver =
      text(row['driver']) ??
      text(payload?.['driver']) ??
      text(row['provider']) ??
      text(payload?.['provider']) ??
      text(payload?.['driverKind']) ??
      text(payload?.['providerName']) ??
      text(nativeRef?.['driverKind']) ??
      text(nativeRef?.['provider'])
    byId.set(providerThreadId, {
      providerThreadId,
      threadId:
        text(row['thread_id']) ?? text(payload?.['appThreadId']) ?? text(payload?.['threadId']),
      nativeId: text(nativeRef?.['nativeId']),
      provider: driver ? providerOf(driver) : undefined,
    })
  }
  return byId
}

type HandoffSummary = {
  /** Thread ids that have at least one context handoff. */
  threads: Set<string>
  /** Active provider_thread_ids that received a context handoff. */
  toProviderThreads: Set<string>
  /** All provider_thread_ids connected to a given thread or target provider thread. */
  linkedByThread: Map<string, Set<string>>
  linkedByTarget: Map<string, Set<string>>
}

function readContextHandoffs(db: DatabaseSync): HandoffSummary {
  const summary: HandoffSummary = {
    threads: new Set(),
    toProviderThreads: new Set(),
    linkedByThread: new Map(),
    linkedByTarget: new Map(),
  }
  if (!hasTable(db, 'orchestration_v2_projection_context_handoffs')) return summary
  const cols = tableColumns(db, 'orchestration_v2_projection_context_handoffs')
  // Handoff bodies can contain the whole transcript. Only their links are needed here.
  const value = (column: string, key: string) => {
    const payload = cols.has('payload_json')
      ? `CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.${key}') END`
      : 'NULL'
    return cols.has(column) ? `COALESCE(${column}, ${payload})` : payload
  }
  const rows = db
    .prepare(
      `SELECT ${value('thread_id', 'threadId')} AS thread_id,
          ${value('to_provider_thread_id', 'toProviderThreadId')} AS to_provider_thread_id,
          ${value('from_provider_thread_ids_json', 'fromProviderThreadIds')} AS from_provider_thread_ids_json
          FROM orchestration_v2_projection_context_handoffs`,
    )
    .all()
  const link = (map: Map<string, Set<string>>, key: string, ids: readonly string[]) => {
    let set = map.get(key)
    if (!set) map.set(key, (set = new Set()))
    for (const id of ids) set.add(id)
  }
  for (const row of rows) {
    const threadId = text(row['thread_id'])
    const toId = text(row['to_provider_thread_id'])
    const rawFrom = list(row['from_provider_thread_ids_json'])
    const fromIds = rawFrom.flatMap((v) => {
      const id = text(v)
      return id ? [id] : []
    })
    const allIds = [...fromIds, ...(toId ? [toId] : [])]
    if (threadId) {
      summary.threads.add(threadId)
      if (allIds.length) link(summary.linkedByThread, threadId, allIds)
    }
    if (toId) {
      summary.toProviderThreads.add(toId)
      if (allIds.length) link(summary.linkedByTarget, toId, allIds)
    }
  }
  return summary
}

function listV2(db: DatabaseSync): SavedChat[] {
  const projects = tableColumns(db, 'projection_projects')
  const threads = tableColumns(db, 'orchestration_v2_projection_threads')
  const runtime = tableColumns(db, 'provider_session_runtime').has('resume_cursor_json')
  const messages = hasTable(db, 'orchestration_v2_projection_messages')
    ? 'orchestration_v2_projection_messages'
    : 'orchestration_v2_projection_turn_items'
  const messageColumns = tableColumns(db, messages)
  const dated = messageColumns.has('updated_at') && messageColumns.has('created_at')
  const providerThreads = readProviderThreads(db)
  const handoffs = readContextHandoffs(db)
  const providerThreadsByThread = new Map<string, Set<string>>()
  for (const info of providerThreads.values()) {
    if (!info.threadId) continue
    let set = providerThreadsByThread.get(info.threadId)
    if (!set) providerThreadsByThread.set(info.threadId, (set = new Set()))
    set.add(info.providerThreadId)
  }

  const rows = db
    .prepare(
      `SELECT t.thread_id, t.title, t.default_provider, t.active_provider_thread_id,
              t.created_at, t.updated_at, t.archived_at, t.payload_json,
              ${threads.has('pinned_at') ? 't.pinned_at,' : ''}
              ${threads.has('pin_order_key') ? 't.pin_order_key,' : ''}
              p.workspace_root, ${runtime ? 'r.resume_cursor_json,' : ''}
              ${
                dated
                  ? `(SELECT MAX(m.updated_at) FROM ${messages} m WHERE m.thread_id = t.thread_id) AS last_message_at,
              (SELECT MAX(m.created_at) FROM ${messages} m WHERE m.thread_id = t.thread_id) AS last_started_at,`
                  : ''
              }
              EXISTS (SELECT 1 FROM ${messages} m
                WHERE m.thread_id = t.thread_id) AS has_messages
         FROM orchestration_v2_projection_threads t
         JOIN projection_projects p ON p.project_id = t.project_id
         ${runtime ? 'LEFT JOIN provider_session_runtime r ON r.thread_id = t.thread_id' : ''}
        WHERE t.deleted_at IS NULL
          ${projects.has('deleted_at') ? 'AND p.deleted_at IS NULL' : ''}`,
    )
    .all() as Row[]
  return rows.flatMap((row) => {
    const threadId = text(row['thread_id'])
    const payload = json(row['payload_json'])
    if (json(payload?.['lineage'])?.['relationshipToParent'] === 'subagent') return []
    const activeProviderThreadId = text(row['active_provider_thread_id'])
    const active = activeProviderThreadId ? providerThreads.get(activeProviderThreadId) : undefined
    row['native_id'] = active?.nativeId
    const defaultProvider = active?.provider ?? providerOf(text(row['default_provider']))
    row['driver'] = defaultProvider
    row['pinned_at'] ??= payload?.['pinnedAt'] ?? payload?.['pinned']
    row['pin_order_key'] ??= payload?.['pinOrderKey']
    row['model_selection_json'] = payload?.['modelSelection']
    const related = new Set<string>(threadId ? (providerThreadsByThread.get(threadId) ?? []) : [])
    if (activeProviderThreadId) related.add(activeProviderThreadId)
    if (threadId) {
      for (const id of handoffs.linkedByThread.get(threadId) ?? []) related.add(id)
    }
    if (activeProviderThreadId) {
      for (const id of handoffs.linkedByTarget.get(activeProviderThreadId) ?? []) related.add(id)
    }
    const hasHandoff =
      (threadId !== undefined && handoffs.threads.has(threadId)) ||
      (activeProviderThreadId !== undefined &&
        handoffs.toProviderThreads.has(activeProviderThreadId))
    const isMultiSession = hasHandoff || related.size > 1
    if (!isMultiSession) return savedChat(row)

    const merged: Array<{ provider: ProviderId; sessionId: string }> = []
    const seen = new Set<string>()
    const addMerged = (provider: ProviderId, sessionId: string | undefined) => {
      if (!sessionId) return
      const key = `${provider}:${sessionId}`
      if (seen.has(key)) return
      seen.add(key)
      merged.push({ provider, sessionId })
    }
    for (const ptId of related) {
      const info = providerThreads.get(ptId)
      if (!info?.nativeId) continue
      addMerged(info.provider ?? defaultProvider, info.nativeId)
    }
    addMerged(
      defaultProvider,
      text(row['native_id']) ?? resumeCursorSession(row['resume_cursor_json']),
    )
    return savedChat(row, merged)
  })
}

function listLegacy(db: DatabaseSync): SavedChat[] {
  const projects = tableColumns(db, 'projection_projects')
  const runtime = tableColumns(db, 'provider_session_runtime')
  const cols = tableColumns(db, 'projection_threads')
  const extra = ['pinned_at', 'pin_order_key', 'model_selection_json']
    .filter((name) => cols.has(name))
    .map((name) => `t.${name},`)
    .join(' ')
  const rows = db
    .prepare(
      `SELECT t.thread_id, t.title, ${runtime.has('provider_name') ? 'r.provider_name AS default_provider,' : ''} t.created_at,
              t.updated_at, t.archived_at, ${extra} p.workspace_root, ${runtime.has('resume_cursor_json') ? 'r.resume_cursor_json,' : ''}
              (SELECT MAX(m.created_at) FROM projection_thread_messages m
                WHERE m.thread_id = t.thread_id) AS last_message_at,
              EXISTS (SELECT 1 FROM projection_thread_messages m
                WHERE m.thread_id = t.thread_id) AS has_messages
         FROM projection_threads t
         JOIN projection_projects p ON p.project_id = t.project_id
         ${runtime.size ? 'LEFT JOIN provider_session_runtime r ON r.thread_id = t.thread_id' : ''}
        WHERE t.deleted_at IS NULL ${projects.has('deleted_at') ? 'AND p.deleted_at IS NULL' : ''}`,
    )
    .all() as Row[]
  return rows.flatMap((row) => savedChat(row))
}

function savedChat(
  row: Row,
  mergedSessions?: ReadonlyArray<{ provider: ProviderId; sessionId: string }>,
): SavedChat[] {
  const id = text(row['thread_id'])
  const folder = text(row['workspace_root'])
  const createdAt = time(row['created_at'])
  if (
    !id ||
    !folder ||
    folder.includes('\0') ||
    !path.isAbsolute(folder) ||
    createdAt === undefined
  )
    return []
  if (!Number(row['has_messages'])) return []
  // T3 Code also touches a chat when it settles or tidies it up, often a week later.
  const touchedAt = time(row['updated_at']) ?? createdAt
  const updatedAt = time(row['last_message_at']) ?? touchedAt
  const lastMessageAt = time(row['last_started_at'] ?? row['last_message_at'])
  const isMultiSession = mergedSessions !== undefined
  const nativeSession = isMultiSession
    ? undefined
    : (text(row['native_id']) ?? resumeCursorSession(row['resume_cursor_json']))
  const selection = json(row['model_selection_json'])
  const model = text(selection?.['model'])
  const options = Array.isArray(selection?.['options']) ? selection['options'].map(json) : []
  const option = (...keys: string[]) =>
    text(options.find((one) => keys.includes(String(one?.['id'])))?.['value'])
  const effort = option('effort', 'reasoningEffort', 'thought_level')
  const tier = option('serviceTier')
  const providerName = text(row['default_provider'])
  const provider = providerOf(text(row['driver']) ?? providerName ?? text(selection?.['provider']))
  const agent =
    provider === 'acp' ? /^acpRegistry_([\w-]+)$/.exec(providerName ?? '')?.[1] : undefined
  const pinnedAt = time(row['pinned_at'])
  const pinOrder =
    text(row['pin_order_key']) ??
    String(8640000000000000 - (pinnedAt ?? updatedAt)).padStart(16, '0')
  return [
    {
      id,
      workspacePath: folder,
      title: text(row['title']) ?? '',
      createdAt,
      updatedAt,
      touchedAt,
      ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
      revision: text(row['updated_at']) ?? '',
      archived: row['archived_at'] !== null && row['archived_at'] !== undefined,
      archivedAt: time(row['archived_at']),
      provider,
      ...(agent ? { agent } : {}),
      ...(row['pinned_at'] ? { pinOrder } : {}),
      ...(model
        ? {
            settings: {
              model,
              ...(effort ? { effort } : {}),
              ...(tier ? { serviceTier: tier } : {}),
            },
          }
        : {}),
      ...(nativeSession ? { nativeSession } : {}),
      ...(mergedSessions?.length ? { mergedSessions } : {}),
    },
  ]
}

/** T3 Code's own driver names. Anything else continues with the most common one. */
function providerOf(driver: string | undefined): ProviderId {
  // A second instance is named e.g. claudeAgent_1, independent of the driver it uses.
  const kind = driver?.replace(/_\d+$/, '')
  if (kind === 'claudeAgent' || kind === 'claude') return 'claude-code'
  if (kind === 'acpRegistry' || kind?.startsWith('acpRegistry_')) return 'acp'
  if (kind === 'openCode') return 'opencode'
  const known = ProviderIdSchema.safeParse(kind)
  return known.success ? known.data : 'codex'
}

function resumeCursorSession(value: unknown): string | undefined {
  try {
    const cursor = JSON.parse(text(value) ?? 'null') as Row | null
    return text(cursor?.['resume']) ?? text(cursor?.['threadId'])
  } catch {
    return undefined
  }
}

async function readV2(db: DatabaseSync, threadId: string, files: Attachments): Promise<Turn[]> {
  // One chat can hold gigabytes of screenshots in its tool outputs. Release each
  // raw row before the next and give other requests time while reading long runs.
  const rows = hasTable(db, 'orchestration_v2_projection_turn_items')
    ? db
        .prepare(
          `SELECT turn_item_id, run_id, type, status, updated_at, payload_json
         FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ? ORDER BY ordinal, turn_item_id`,
        )
        .iterate(threadId)
    : []
  const turns = new Turns()
  const seen = new Set<string>()
  let until = performance.now() + 16
  for (const row of rows) {
    if (performance.now() >= until) {
      await nextTurn()
      until = performance.now() + 16
    }
    const payload = json(row['payload_json'])
    if (!payload) continue
    const id = text(row['turn_item_id'])
    const type = text(row['type'])
    if (!id || !type) continue
    const createdAt = time(payload['startedAt']) ?? time(row['updated_at']) ?? 0
    const run = text(row['run_id'])
    if (type === 'user_message') turns.open(run ?? id, createdAt, run)
    const turnId = turns.current(run ?? id, createdAt)
    const item = v2Item(type, payload, {
      id,
      turnId,
      status: row['status'] === 'failed' ? 'failed' : 'completed',
      createdAt,
      files,
    })
    if (!item) continue
    if (item.type === 'message') seen.add(text(payload['messageId']) ?? id)
    turns.add(item)
  }

  // A cancelled or migrated prompt may have a message but no turn item. Never
  // turn a background completion, notification or maintenance request into a prompt.
  const messages = tableColumns(db, 'orchestration_v2_projection_messages')
  if (messages.has('payload_json')) {
    const columns = ['message_id', 'role', 'created_at', 'run_id', 'payload_json'].filter((name) =>
      messages.has(name),
    )
    for (const row of db
      .prepare(
        `SELECT ${columns.join(', ')} FROM orchestration_v2_projection_messages WHERE thread_id = ?`,
      )
      .iterate(threadId)) {
      const id = text(row['message_id'])
      if (!id || seen.has(id)) continue
      const payload = json(row['payload_json'])
      if (
        !payload ||
        payload['notification'] ||
        payload['delegatedCompletion'] ||
        payload['idleCompaction']
      )
        continue
      const role = row['role'] ?? payload['role']
      if (role !== 'user' && role !== 'assistant') continue
      const createdAt = time(row['created_at'] ?? payload['createdAt']) ?? 0
      const run = text(row['run_id'] ?? payload['runId'])
      const item = savedMessage(
        { id, turnId: run ?? id, createdAt, status: 'completed' },
        role,
        payload,
        files,
      )
      if (item) turns.recover(item, run)
    }
  }

  const result = turns.all()
  const runs = tableColumns(db, 'orchestration_v2_projection_runs')
  if (runs.has('status')) {
    const byId = new Map(result.map((turn) => [turn.id, turn]))
    for (const row of db
      .prepare(
        `SELECT run_id,status${runs.has('completed_at') ? ',completed_at' : ''} FROM orchestration_v2_projection_runs WHERE thread_id = ?`,
      )
      .iterate(threadId)) {
      const turn = byId.get(String(row['run_id']))
      if (!turn) continue
      const ended = time(row['completed_at'])
      if (ended !== undefined) turn.completedAt = ended
      const status = row['status']
      if (status === 'failed' || status === 'completed') turn.status = status
      else if (status === 'cancelled' || status === 'interrupted' || status === 'running')
        turn.status = 'interrupted'
    }
  }
  return result
}

type ItemBase = Pick<Item, 'id' | 'turnId' | 'status' | 'createdAt'> & { files: Attachments }

function v2Item(type: string, payload: Row, base: ItemBase): Item | undefined {
  const { files, ...item } = base
  switch (type) {
    case 'user_message':
      return savedMessage(item, 'user', payload, files)
    case 'assistant_message':
      return savedMessage(item, 'assistant', payload, files)
    case 'proposed_plan': {
      const markdown = text(payload['markdown'])
      return markdown ? { ...item, type: 'plan', text: markdown } : undefined
    }
    case 'todo_list': {
      const steps = payload['steps']
      if (!Array.isArray(steps)) return undefined
      const lines = steps.flatMap((step) => {
        const row = json(step)
        const label = text(row?.['text'])
        return label
          ? [
              `- [${row?.['status'] === 'completed' || row?.['status'] === 'done' ? 'x' : ' '}] ${label}`,
            ]
          : []
      })
      const plan = [text(payload['explanation']), ...lines].filter(Boolean).join('\n')
      return plan ? { ...item, type: 'plan', text: plan } : undefined
    }
    case 'reasoning': {
      const value = text(payload['text'])
      return value ? { ...item, type: 'reasoning', text: value } : undefined
    }
    case 'command_execution':
      return {
        ...item,
        type: 'command',
        command: text(payload['input']) ?? '',
        // As with tool steps: the output of a few builds made one chat hundreds of megabytes.
        ...(text(payload['output']) ? { text: capped(text(payload['output'])!) } : {}),
        ...duration(payload),
      }
    case 'file_change':
      return fileChange(item, payload)
    case 'dynamic_tool':
      return toolCall(
        item,
        text(payload['toolName']) ?? 'tool',
        payload['input'],
        payload['output'],
      )
    case 'web_search':
      return toolCall(item, 'Web search', { queries: payload['patterns'] }, payload['results'])
    case 'file_search':
      return toolCall(item, 'File search', { pattern: payload['pattern'] }, payload['results'])
    case 'subagent':
      return toolCall(
        item,
        text(payload['title']) ?? 'Subagent',
        { prompt: payload['prompt'] },
        payload['result'],
      )
    case 'error': {
      const failure = json(payload['failure']) ?? (payload['failure'] as Row | undefined)
      const value = text(failure?.['message'])
      return value ? { ...item, type: 'error', status: 'failed', text: value } : undefined
    }
    // Approvals, checkpoints and the like described a live run; a transcript has no use for them.
    default:
      return undefined
  }
}

function fileChange(item: Omit<ItemBase, 'files'>, payload: Row): Item {
  const diff = text(payload['diffStr'])
  const oldText = typeof payload['oldStr'] === 'string' ? payload['oldStr'] : undefined
  const newText = typeof payload['newStr'] === 'string' ? payload['newStr'] : undefined
  const counted = diff ? diffCounts(diff) : editCounts(oldText, newText)
  return {
    ...item,
    type: 'file_change',
    path: text(payload['fileName']) ?? text(payload['title']) ?? 'file',
    ...(diff ? { text: diff } : {}),
    ...counted,
    ...duration(payload),
  }
}

function diffCounts(diff: string): Pick<Item, 'linesAdded' | 'linesRemoved'> {
  let linesAdded = 0
  let linesRemoved = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) linesAdded += 1
    else if (line.startsWith('-') && !line.startsWith('---')) linesRemoved += 1
  }
  return { linesAdded, linesRemoved }
}

function editCounts(oldText?: string, newText?: string): Pick<Item, 'linesAdded' | 'linesRemoved'> {
  return {
    linesAdded: newText ? newText.split('\n').length : 0,
    linesRemoved: oldText ? oldText.split('\n').length : 0,
  }
}

/** The form the transcript reads: the name, then its arguments as JSON, then the output. */
function toolCall(
  item: Omit<ItemBase, 'files'>,
  name: string,
  input: unknown,
  output: unknown,
): Item {
  const args = input === undefined || input === null ? '' : `\n${capped(JSON.stringify(input))}`
  const result =
    typeof output === 'string'
      ? `\n${capped(output)}`
      : output === undefined || output === null
        ? ''
        : `\n${capped(JSON.stringify(output))}`
  return { ...item, type: 'tool_call', text: `${name}${args}${result}` }
}

function capped(value: string): string {
  if (value.length <= TOOL_TEXT_CHARACTERS) return value
  // A sliced V8 string keeps the full backing store alive. Copy only the preview.
  const part = (from: number, to?: number) => Buffer.from(value.slice(from, to)).toString()
  const start = part(0, TOOL_TEXT_CHARACTERS - TOOL_TEXT_END_CHARACTERS)
  return `${start}\n… (shortened on import)\n${part(-TOOL_TEXT_END_CHARACTERS)}`
}

function duration(payload: Row): Pick<Item, 'durationMs'> | undefined {
  const started = time(payload['startedAt'])
  const completed = time(payload['completedAt'])
  return started !== undefined && completed !== undefined && completed >= started
    ? { durationMs: completed - started }
    : undefined
}

function savedMessage(
  item: Omit<ItemBase, 'files'>,
  role: 'user' | 'assistant',
  payload: Row,
  target: Attachments,
) {
  const missing: string[] = []
  const files = attachments(payload, target, missing)
  const value = [text(payload['text']), ...missing].filter(Boolean).join('\n')
  return message(item, role, value, files)
}

function message(
  item: Omit<ItemBase, 'files'>,
  role: 'user' | 'assistant',
  value: string | undefined,
  files: string[] = [],
): Item | undefined {
  if (!value && !files.length) return undefined
  return {
    ...item,
    type: 'message',
    role,
    text: value ?? '',
    ...(files.length ? { attachments: files } : {}),
  }
}

/** Paths of a prompt's files once copied. Only files this chat attached are read. */
function attachments(source: Row, files: Attachments, missing: string[]): string[] {
  const list = source['attachments']
  if (!Array.isArray(list)) return []
  return list.flatMap((value: unknown) => {
    const attachment = value as Row | null
    const id = text(attachment?.['id'])
    const mimeType = text(attachment?.['mimeType'])?.split(';')[0]?.toLowerCase()
    const extension = mimeType ? ATTACHMENT_EXTENSIONS.get(mimeType) : undefined
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return []
    const label = text(attachment?.['name']) ?? id
    const unavailable = () => {
      missing.push(unavailableLine(label))
      return []
    }
    if (!extension) return unavailable()
    const name = `${id}${extension}`
    const kept = path.join(files.saved, name)
    // Copied by an earlier import: that copy stays, also once T3 Code no longer has the file.
    if (lstatSync(kept, { throwIfNoEntry: false })?.isFile()) return [kept]
    const file = path.join(files.from, name)
    try {
      const stats = lstatSync(file)
      if (!stats.isFile() || stats.size > MAX_ATTACHMENT_BYTES) return unavailable()
    } catch {
      return unavailable()
    }
    files.copies.set(name, { file, label })
    return [kept]
  })
}

function unavailableLine(label: string): string {
  return `${UNAVAILABLE_ATTACHMENT} ${label}]`
}

/** Returns the files that could not be copied (locked, or only in the cloud), with their names. */
async function copyAttachments({ saved, copies }: Attachments): Promise<Map<string, string>> {
  const lost = new Map<string, string>()
  if (!copies.size) return lost
  await mkdir(saved, { recursive: true })
  for (const [name, { file, label }] of copies) {
    const kept = path.join(saved, name)
    // Never overwrite a previously copied file when a second chat references it.
    await copyFile(file, kept, constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') lost.set(kept, label)
    })
  }
  return lost
}

/** One file that cannot be read must not keep its whole chat out. */
function withoutLost(turns: Turn[], lost: ReadonlyMap<string, string>): void {
  if (!lost.size) return
  for (const turn of turns)
    turn.items = turn.items.map((item) => {
      const gone = item.attachments?.filter((file) => lost.has(file))
      if (!gone?.length) return item
      const { attachments, ...rest } = item
      const left = attachments!.filter((file) => !lost.has(file))
      return {
        ...rest,
        text: [item.text, ...gone.map((file) => unavailableLine(lost.get(file)!))]
          .filter(Boolean)
          .join('\n'),
        ...(left.length ? { attachments: left } : {}),
      }
    })
}

function readLegacy(db: DatabaseSync, threadId: string, files: Attachments): Turn[] {
  const rows = db
    .prepare(
      `SELECT message_id, turn_id, role, text, created_at, attachments_json
         FROM projection_thread_messages
        WHERE thread_id = ? ORDER BY created_at, message_id`,
    )
    .all(threadId) as Row[]
  const turns = new Turns()
  for (const row of rows) {
    const id = text(row['message_id'])
    const createdAt = time(row['created_at'])
    if (!id || createdAt === undefined) continue
    const run = text(row['turn_id'])
    const role = row['role']
    if (role === 'user') turns.open(run ?? id, createdAt, run)
    const item = {
      id,
      turnId: turns.current(run ?? id, createdAt),
      status: 'completed',
      createdAt,
    } as const
    const value = text(row['text'])
    if (role === 'user' || role === 'assistant') {
      const built = savedMessage(
        item,
        role,
        { text: value, attachments: list(row['attachments_json']) },
        files,
      )
      if (built) turns.add(built)
    } else if (role === 'reasoning' && value) {
      turns.add({ ...item, type: 'reasoning', text: value })
    }
  }
  return turns.all()
}

/**
 * Splits items into turns. A prompt opens one, except a prompt steering a run
 * that is already open, which stays in that run as it did in T3 Code.
 */
class Turns {
  #turns: Turn[] = []

  open(id: string, createdAt: number, run: string | undefined): void {
    const last = this.#turns.at(-1)
    if (last && run && last.id === run) return
    this.#turns.push({ id, createdAt, items: [], status: 'completed' })
  }

  /** Items before the first prompt still need a turn to belong to. */
  current(id: string, createdAt: number): string {
    const last = this.#turns.at(-1)
    if (last) return last.id
    this.#turns.push({ id, createdAt, items: [], status: 'completed' })
    return id
  }

  add(item: Item): void {
    const last = this.#turns.at(-1)
    if (!last) return
    last.items.push(item)
    if (item.type === 'error') last.status = 'failed'
  }

  /** Keep original item ordinals intact when inserting a message from the other projection. */
  recover(item: Item, run: string | undefined): void {
    const index = this.#turns.findIndex((turn) => turn.createdAt > item.createdAt)
    const at = index < 0 ? this.#turns.length : index
    const turn = run
      ? this.#turns.find((one) => one.id === run)
      : item.role === 'assistant'
        ? this.#turns[at - 1]
        : undefined
    if (!turn) {
      this.#turns.splice(at, 0, {
        id: item.turnId,
        createdAt: item.createdAt,
        items: [item],
        status: 'completed',
      })
      return
    }
    const before = turn.items.findIndex((one) => one.createdAt > item.createdAt)
    turn.items.splice(before < 0 ? turn.items.length : before, 0, { ...item, turnId: turn.id })
    turn.createdAt = Math.min(turn.createdAt, item.createdAt)
  }

  all(): Turn[] {
    return this.#turns.filter((turn) => turn.items.length)
  }
}

function transcriptEvents(chat: SavedChat, turns: Turn[]): DomainEvent[] {
  if (!turns.length) return []
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: {
        id: chat.id,
        provider: chat.provider,
        workspacePath: chat.workspacePath,
        title: chat.title,
        createdAt: chat.createdAt,
      },
    },
  ]
  for (const turn of turns) {
    events.push({
      type: 'turn.started',
      turn: { id: turn.id, threadId: chat.id, status: 'running', createdAt: turn.createdAt },
    })
    for (const item of turn.items) events.push({ type: 'item.completed', item })
    events.push({
      type: 'turn.completed',
      turnId: turn.id,
      status: turn.status,
      ...(turn.completedAt === undefined ? {} : { completedAt: turn.completedAt }),
    })
  }
  return events
}

function list(value: unknown): unknown[] {
  try {
    const parsed: unknown = JSON.parse(text(value) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function json(value: unknown): Row | undefined {
  if (value !== null && typeof value === 'object') return value as Row
  try {
    const parsed: unknown = JSON.parse(text(value) ?? 'null')
    return parsed !== null && typeof parsed === 'object' ? (parsed as Row) : undefined
  } catch {
    return undefined
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function time(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : undefined
}
