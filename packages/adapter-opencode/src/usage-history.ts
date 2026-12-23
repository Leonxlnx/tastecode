import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { LocalUsageRecord, ProviderId } from '@harness/contracts'
import {
  usageArchiveFile,
  type UsageArchive,
  type UsageHistorySource,
} from '@harness/proc/usage-archive'
import { hasTable } from './history.js'

const DATABASE = 'opencode.db'
/** Where the preview of 2.x kept its chats. OpenCode 2.x copies them into `opencode.db`. */
const PREVIEW_DATABASE = 'opencode-next.db'

/**
 * OpenCode keeps its message databases in its data directory: OPENCODE_DATA_DIR,
 * else `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`.
 */
export const OPENCODE_USAGE_HISTORY: UsageHistorySource<ProviderId, LocalUsageRecord> = {
  provider: 'opencode',
  label: 'OpenCode',
  root: (home) =>
    home ??
    process.env['OPENCODE_DATA_DIR'] ??
    path.join(
      process.env['XDG_DATA_HOME'] ?? path.join(os.homedir(), '.local', 'share'),
      'opencode',
    ),
  discover: discoverOpenCodeDatabases,
}

type UsageRow = {
  id: string
  session_id: string
  time_created: number
  cost: number | null
  input_tokens: number | null
  cached_input_tokens: number | null
  cache_write_tokens: number | null
  output_tokens: number | null
  reasoning_tokens: number | null
  model_id: string | null
  provider_id: string | null
}

/** Reads OpenCode's local message database without touching prompts or credentials. */
export async function readOpenCodeUsageHistory(filePath: string): Promise<LocalUsageRecord[]> {
  const rows = usageRows(filePath)
  const copies = path.join(path.dirname(filePath), DATABASE)
  if (path.basename(filePath) !== PREVIEW_DATABASE || !existsSync(copies)) return usageRecords(rows)
  const copied = new Set(usageRows(copies).map((row) => row.id))
  return usageRecords(rows.filter((row) => !copied.has(row.id)))
}

/**
 * The replies a database holds. OpenCode 2.x writes them to `session_message`, older builds
 * to `message`. Upgrading copies the old ones over under their ids and leaves `message` as it
 * was, so what is in both counts once; a database 2.x made has no `message`.
 */
function usageRows(filePath: string): UsageRow[] {
  const database = new DatabaseSync(filePath, { readOnly: true, allowExtension: false })
  try {
    const current = hasTable(database, 'session_message')
    return [
      // Shortening a chat is a request of its own there, with its own usage.
      ...(current
        ? selectUsage(database, 'session_message', '$.model.id', '$.model.providerID', [
            `type IN ('assistant', 'compaction')`,
          ])
        : []),
      ...(hasTable(database, 'message') || !current
        ? selectUsage(database, 'message', '$.modelID', '$.providerID', [
            `json_extract(data, '$.role') = 'assistant'`,
            ...(current ? ['id NOT IN (SELECT id FROM session_message)'] : []),
          ])
        : []),
    ]
  } finally {
    database.close()
  }
}

function selectUsage(
  database: DatabaseSync,
  table: 'message' | 'session_message',
  model: string,
  provider: string,
  conditions: string[],
): UsageRow[] {
  return database
    .prepare(
      `SELECT id,
              session_id,
              time_created,
              json_extract(data, '$.cost') AS cost,
              json_extract(data, '$.tokens.input') AS input_tokens,
              json_extract(data, '$.tokens.cache.read') AS cached_input_tokens,
              json_extract(data, '$.tokens.cache.write') AS cache_write_tokens,
              json_extract(data, '$.tokens.output') AS output_tokens,
              json_extract(data, '$.tokens.reasoning') AS reasoning_tokens,
              json_extract(data, '${model}') AS model_id,
              json_extract(data, '${provider}') AS provider_id
         FROM ${table}
        WHERE json_valid(data)
          AND json_type(data, '$.tokens') = 'object'
          AND ${conditions.join(' AND ')}`,
    )
    .all() as UsageRow[]
}

function usageRecords(rows: UsageRow[]): LocalUsageRecord[] {
  const entries = new Map<string, LocalUsageRecord>()
  for (const row of rows) {
    const timestamp = dateValue(row.time_created)
    if (!timestamp || typeof row.session_id !== 'string' || !row.session_id) continue
    const inputTokens = tokenNumber(row.input_tokens)
    const cachedInputTokens = tokenNumber(row.cached_input_tokens)
    const cacheWriteTokens = tokenNumber(row.cache_write_tokens)
    const rawOutputTokens = tokenNumber(row.output_tokens)
    const reasoningTokens = tokenNumber(row.reasoning_tokens)
    const outputTokens = rawOutputTokens + reasoningTokens
    const providerReportedCostUsd = positiveNumber(row.cost)
    if (
      inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens <= 0 &&
      providerReportedCostUsd <= 0
    ) {
      continue
    }

    const modelId = stringValue(row.model_id)
    const providerId = stringValue(row.provider_id)
    const model = providerId && modelId ? `${providerId}/${modelId}` : (modelId ?? 'Unknown model')
    mergeUsageRecord(entries, {
      date: localDateKey(timestamp),
      model,
      sessionId: row.session_id,
      longContext: inputTokens + cachedInputTokens + cacheWriteTokens > 272_000,
      tokens: {
        uncachedInputTokens: inputTokens,
        cachedInputTokens,
        cacheWrite5mInputTokens: cacheWriteTokens,
        cacheWrite1hInputTokens: 0,
        outputTokens,
        reasoningTokens,
        providerReportedCostUsd,
      },
    })
  }
  return [...entries.values()]
}

async function discoverOpenCodeDatabases(root: string): Promise<UsageArchive<LocalUsageRecord>> {
  const rootStat = await stat(root)
  if (!rootStat.isDirectory()) return { available: false, files: [] }
  const entries = await readdir(root, { withFileTypes: true })
  const files = await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isFile() && entry.name.startsWith('opencode') && entry.name.endsWith('.db'),
      )
      .map((entry) => {
        const filePath = path.join(root, entry.name)
        // SQLite can append only to the WAL for long stretches. Folding the
        // sidecar into the fingerprint catches new messages without reparsing
        // an unchanged database on every refresh.
        const companions = [`${filePath}-wal`]
        // What this one adds depends on what was copied out of it.
        if (entry.name === PREVIEW_DATABASE)
          companions.push(path.join(root, DATABASE), path.join(root, `${DATABASE}-wal`))
        return usageArchiveFile(filePath, readOpenCodeUsageHistory, companions, true)
      }),
  )
  return { available: true, files: files.filter((file) => file !== undefined) }
}

function mergeUsageRecord(entries: Map<string, LocalUsageRecord>, entry: LocalUsageRecord): void {
  const key = `${entry.date}\u0000${entry.model}\u0000${entry.sessionId}\u0000${entry.longContext}`
  const prior = entries.get(key)
  if (!prior) {
    entries.set(key, entry)
    return
  }
  prior.tokens.uncachedInputTokens += entry.tokens.uncachedInputTokens
  prior.tokens.cachedInputTokens += entry.tokens.cachedInputTokens
  prior.tokens.cacheWrite5mInputTokens += entry.tokens.cacheWrite5mInputTokens
  prior.tokens.outputTokens += entry.tokens.outputTokens
  prior.tokens.reasoningTokens += entry.tokens.reasoningTokens
  prior.tokens.providerReportedCostUsd += entry.tokens.providerReportedCostUsd
}

function dateValue(value: unknown): Date | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const date = new Date(value < 100_000_000_000 ? value * 1_000 : value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function tokenNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function positiveNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function localDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
