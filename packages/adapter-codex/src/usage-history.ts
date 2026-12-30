import { realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { LocalUsageRecord, ProviderId } from '@harness/contracts'
import {
  discoverJsonlArchive,
  type PackedLogs,
  type UsageHistorySource,
} from '@harness/proc/usage-archive'
import {
  readUsageLog,
  readUsageStream,
  type UsageCheckpoint,
  type UsageLogParser,
  type UsageLogRead,
} from '@harness/proc/usage-log'
import {
  isPacked,
  plainPath,
  presentRollout,
  unpacked,
  unpackedSize,
} from './compressed-rollout.js'

type CodexUsage = {
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
}

/** Codex writes one JSONL rollout per session under `<CODEX_HOME>/sessions` (and moves archived rollouts to `<CODEX_HOME>/archived_sessions`). */
export const CODEX_USAGE_HISTORY: UsageHistorySource<ProviderId, LocalUsageRecord> = {
  provider: 'codex',
  label: 'Codex',
  root: (home = process.env['CODEX_HOME'] ?? path.join(os.homedir(), '.codex')) =>
    path.join(home, 'sessions'),
  // 2: a fork no longer counts the usage of the thread it was forked from.
  revision: 2,
  discover: async (root) => {
    const basename = path.basename(root)
    const isSessionsRoot =
      process.platform === 'linux' ? basename === 'sessions' : basename.toLowerCase() === 'sessions'
    if (!isSessionsRoot) {
      return discoverRollouts(root)
    }
    const archivedRoot = path.join(path.dirname(root), 'archived_sessions')
    const [primary, primaryReal, archivedReal] = await Promise.all([
      discoverOptionalCodexArchive(root),
      realpath(root).catch(() => undefined),
      realpath(archivedRoot).catch(() => undefined),
    ])
    const sameTarget =
      primaryReal !== undefined &&
      archivedReal !== undefined &&
      (process.platform === 'linux'
        ? primaryReal === archivedReal
        : primaryReal.toLowerCase() === archivedReal.toLowerCase())
    const archived = sameTarget
      ? { available: false, files: [] }
      : await discoverOptionalCodexArchive(archivedRoot)
    return {
      available: primary.available || archived.available,
      files: [...primary.files, ...archived.files],
    }
  },
}

/**
 * Rollouts Codex packed, each as the plain one it was, with the size and time that had: what
 * was counted before it was packed is neither counted twice nor read again.
 */
const PACKED_ROLLOUTS: PackedLogs<LocalUsageRecord> = {
  ending: '.zst',
  file: async (file) => {
    const info = await stat(file)
    return {
      path: plainPath(file),
      mtimeMs: info.mtimeMs,
      size: (await unpackedSize(file)) ?? info.size,
      createdMs: info.birthtimeMs,
      read: readCodexUsageHistory,
      readFrom: resumeCodexUsageHistory,
    }
  },
}

const discoverRollouts = (root: string) =>
  discoverJsonlArchive(root, readCodexUsageHistory, resumeCodexUsageHistory, PACKED_ROLLOUTS)

async function discoverOptionalCodexArchive(root: string) {
  try {
    return await discoverRollouts(root)
  } catch {
    return { available: false, files: [] }
  }
}

/** Reads Codex JSONL without exposing its cumulative wire format to the core. */
export async function readCodexUsageHistory(filePath: string): Promise<LocalUsageRecord[]> {
  return (await resumeCodexUsageHistory(filePath)).entries
}

/** Reads only what a rollout gained since the checkpoint of an earlier read, when it can. */
export async function resumeCodexUsageHistory(
  filePath: string,
  checkpoint?: UsageCheckpoint,
): Promise<UsageLogRead<LocalUsageRecord>> {
  const file = await presentRollout(filePath)
  if (!isPacked(file)) return readUsageLog(file, CODEX_LOG_PARSER, checkpoint)
  // Nobody writes to it, and there is no way to a place in it but from its beginning.
  const entries = await unpacking(() =>
    readUsageStream(unpacked(file), plainPath(file), CODEX_LOG_PARSER),
  )
  return { entries, appended: false }
}

/** Unpacking keeps the threads busy that all other reading of files needs too. */
const UNPACKED_AT_ONCE = 2
let unpackingNow = 0
const waiting: Array<() => void> = []

async function unpacking<Result>(read: () => Promise<Result>): Promise<Result> {
  if (unpackingNow >= UNPACKED_AT_ONCE) await new Promise<void>((next) => waiting.push(next))
  else unpackingNow += 1
  try {
    return await read()
  } finally {
    const next = waiting.shift()
    // Its place goes to the one that waited longest.
    if (next) next()
    else unpackingNow -= 1
  }
}

/** What the rollout's lines so far leave behind for the lines after them. */
type CodexLogState = {
  entries: Map<string, LocalUsageRecord>
  legacySubagentEntries: Map<string, LocalUsageRecord>
  sessionId: string
  sawSessionMeta: boolean
  replayingParentHistory: boolean
  sawLegacySubagentBoundary: boolean
  /** A fork before its first count: that running total holds its parent's usage as well. */
  inheritsTotal: boolean
  currentModel: string
  previous: CodexUsage | undefined
}

/** The part of the state the next read needs; the entries were already returned. */
type SavedCodexState = {
  version: typeof SAVED_STATE_VERSION
  sessionId: string
  sawSessionMeta: boolean
  replayingParentHistory: boolean
  sawLegacySubagentBoundary: boolean
  inheritsTotal: boolean
  currentModel: string
  previous: CodexUsage | null
}

const SAVED_STATE_VERSION = 2

const CONTEXT_LIMIT = 2 * 1024 * 1024
const CONTEXT_MARKERS = [
  '"turn_context"',
  '"inter_agent_communication_metadata"',
  '"session_meta"',
  '"model"',
]
const TOKEN_MARKER = '"token_count"'

const CODEX_LOG_PARSER: UsageLogParser<LocalUsageRecord, CodexLogState> = {
  create: (filePath) => ({
    entries: new Map(),
    legacySubagentEntries: new Map(),
    sessionId: filePath,
    sawSessionMeta: false,
    replayingParentHistory: false,
    sawLegacySubagentBoundary: false,
    inheritsTotal: false,
    currentModel: 'Unknown model',
    previous: undefined,
  }),
  restore: (saved) => {
    if (!isSavedCodexState(saved)) return undefined
    return {
      entries: new Map(),
      legacySubagentEntries: new Map(),
      sessionId: saved.sessionId,
      sawSessionMeta: saved.sawSessionMeta,
      replayingParentHistory: saved.replayingParentHistory,
      sawLegacySubagentBoundary: saved.sawLegacySubagentBoundary,
      inheritsTotal: saved.inheritsTotal,
      currentModel: saved.currentModel,
      previous: saved.previous ?? undefined,
    }
  },
  // Three UTF-8 bytes per UTF-16 code unit is the maximum, plus a possible CR.
  // Leave the exact code-unit cutoff to parseCodexLine for candidate rows.
  markers: [
    { bytes: Buffer.from(TOKEN_MARKER) },
    ...CONTEXT_MARKERS.map((marker) => ({
      bytes: Buffer.from(marker),
      maxBytes: 3 * (CONTEXT_LIMIT - 1) + 1,
    })),
  ],
  line: parseCodexLine,
  finish: (state) => {
    // Buffered subagent usage counts only while no communication marker
    // follows; a marker later in the file withdraws it, so such a read cannot
    // be continued and the next one starts over.
    const provisional = state.legacySubagentEntries.size > 0
    if (state.replayingParentHistory && state.sawLegacySubagentBoundary) {
      for (const entry of state.legacySubagentEntries.values()) {
        mergeUsageRecord(state.entries, entry)
      }
    }
    const saved: SavedCodexState = {
      version: SAVED_STATE_VERSION,
      sessionId: state.sessionId,
      sawSessionMeta: state.sawSessionMeta,
      replayingParentHistory: state.replayingParentHistory,
      sawLegacySubagentBoundary: state.sawLegacySubagentBoundary,
      inheritsTotal: state.inheritsTotal,
      currentModel: state.currentModel,
      previous: state.previous ?? null,
    }
    return { entries: [...state.entries.values()], ...(provisional ? {} : { saved }) }
  },
}

function isSavedCodexState(value: unknown): value is SavedCodexState {
  const saved = asRecord(value)
  const previous = saved?.['previous']
  return Boolean(
    saved &&
    saved['version'] === SAVED_STATE_VERSION &&
    typeof saved['sessionId'] === 'string' &&
    typeof saved['sawSessionMeta'] === 'boolean' &&
    typeof saved['replayingParentHistory'] === 'boolean' &&
    typeof saved['sawLegacySubagentBoundary'] === 'boolean' &&
    typeof saved['inheritsTotal'] === 'boolean' &&
    typeof saved['currentModel'] === 'string' &&
    (previous === null || isCodexUsage(previous)),
  )
}

function isCodexUsage(value: unknown): value is CodexUsage {
  const usage = asRecord(value)
  return Boolean(
    usage &&
    (
      [
        'inputTokens',
        'cachedInputTokens',
        'cacheWriteInputTokens',
        'outputTokens',
        'reasoningTokens',
        'totalTokens',
      ] as const
    ).every((field) => {
      const count = usage[field]
      return typeof count === 'number' && Number.isFinite(count) && count >= 0
    }),
  )
}

function parseCodexLine(state: CodexLogState, line: string): void {
  const tokenLine = line.includes(TOKEN_MARKER)
  const contextLine =
    !tokenLine &&
    line.length < CONTEXT_LIMIT &&
    CONTEXT_MARKERS.some((marker) => line.includes(marker))
  if (!tokenLine && !contextLine) return

  const record = parseRecord(line)
  if (!record) return
  const payload = asRecord(record['payload'])
  if (record['type'] === 'session_meta') {
    if (!state.sawSessionMeta) {
      state.sawSessionMeta = true
      const id = stringValue(payload?.['id']) ?? stringValue(record['session_id'])
      if (id) state.sessionId = id
      state.replayingParentHistory = isSubagentSession(payload)
      state.inheritsTotal =
        !state.replayingParentHistory && stringValue(payload?.['forked_from_id']) !== undefined
    }
  }
  const model = extractModel(payload)
  if (model) state.currentModel = model
  if (state.replayingParentHistory && record['type'] === 'turn_context' && model) {
    state.sawLegacySubagentBoundary = true
  }
  if (state.replayingParentHistory && record['type'] === 'inter_agent_communication_metadata') {
    state.replayingParentHistory = false
    state.legacySubagentEntries.clear()
  }
  if (record['type'] !== 'event_msg' || payload?.['type'] !== 'token_count') return

  const timestamp = dateValue(record['timestamp'])
  const info = asRecord(payload['info'])
  const total = normalizeUsage(asRecord(info?.['total_token_usage']))
  const last = normalizeUsage(asRecord(info?.['last_token_usage']))
  let delta: CodexUsage | undefined
  if (total) {
    if (state.inheritsTotal) delta = last
    else
      delta = rolledBack(total, state.previous)
        ? (last ?? total)
        : subtractUsage(total, state.previous)
    state.inheritsTotal = false
    state.previous = total
  } else if (last) {
    delta = last
    state.previous = addUsage(state.previous, last)
  }

  if (!timestamp || !delta || delta.totalTokens <= 0) return

  const entry = {
    date: localDateKey(timestamp),
    model: model ?? state.currentModel,
    sessionId: state.sessionId,
    longContext: delta.inputTokens > 272_000,
    tokens: {
      observedInputTokens: delta.inputTokens,
      uncachedInputTokens: Math.max(
        delta.inputTokens - delta.cachedInputTokens - delta.cacheWriteInputTokens,
        0,
      ),
      cachedInputTokens: delta.cachedInputTokens,
      cacheWrite5mInputTokens: delta.cacheWriteInputTokens,
      cacheWrite1hInputTokens: 0,
      outputTokens: delta.outputTokens,
      reasoningTokens: delta.reasoningTokens,
      processedTokens: delta.totalTokens,
      providerReportedCostUsd: 0,
    },
  }

  // A spawned subagent rollout starts with a copy of its parent's cumulative
  // snapshots. The communication metadata marks the first real child turn.
  // Retain the old turn-context heuristic only for rollouts without that marker.
  if (state.replayingParentHistory) {
    if (state.sawLegacySubagentBoundary) mergeUsageRecord(state.legacySubagentEntries, entry)
    return
  }
  mergeUsageRecord(state.entries, entry)
}

function isSubagentSession(payload: Record<string, unknown> | undefined): boolean {
  const source = asRecord(payload?.['source'])
  return asRecord(source?.['subagent']) !== undefined
}

function normalizeUsage(value: Record<string, unknown> | undefined): CodexUsage | undefined {
  if (!value) return undefined
  const inputTokens = numberValue(value['input_tokens'])
  const outputTokens = numberValue(value['output_tokens'])
  const inputDetails = asRecord(value['input_tokens_details'])
  const reportedTotal = numberValue(value['total_tokens'])
  return {
    inputTokens,
    cachedInputTokens: numberValue(
      value['cached_input_tokens'] ??
        value['cache_read_input_tokens'] ??
        inputDetails?.['cached_tokens'],
    ),
    cacheWriteInputTokens: numberValue(
      value['cache_write_tokens'] ??
        value['cache_write_input_tokens'] ??
        inputDetails?.['cache_write_tokens'],
    ),
    outputTokens,
    reasoningTokens: numberValue(value['reasoning_output_tokens']),
    totalTokens: reportedTotal > 0 ? reportedTotal : inputTokens + outputTokens,
  }
}

function rolledBack(current: CodexUsage, previous: CodexUsage | undefined): boolean {
  if (!previous) return false
  return (
    current.inputTokens < previous.inputTokens ||
    current.cachedInputTokens < previous.cachedInputTokens ||
    current.cacheWriteInputTokens < previous.cacheWriteInputTokens ||
    current.outputTokens < previous.outputTokens ||
    current.reasoningTokens < previous.reasoningTokens ||
    current.totalTokens < previous.totalTokens
  )
}

function subtractUsage(current: CodexUsage, previous: CodexUsage | undefined): CodexUsage {
  return {
    inputTokens: Math.max(current.inputTokens - (previous?.inputTokens ?? 0), 0),
    cachedInputTokens: Math.max(current.cachedInputTokens - (previous?.cachedInputTokens ?? 0), 0),
    cacheWriteInputTokens: Math.max(
      current.cacheWriteInputTokens - (previous?.cacheWriteInputTokens ?? 0),
      0,
    ),
    outputTokens: Math.max(current.outputTokens - (previous?.outputTokens ?? 0), 0),
    reasoningTokens: Math.max(current.reasoningTokens - (previous?.reasoningTokens ?? 0), 0),
    totalTokens: Math.max(current.totalTokens - (previous?.totalTokens ?? 0), 0),
  }
}

function addUsage(previous: CodexUsage | undefined, delta: CodexUsage): CodexUsage {
  return {
    inputTokens: (previous?.inputTokens ?? 0) + delta.inputTokens,
    cachedInputTokens: (previous?.cachedInputTokens ?? 0) + delta.cachedInputTokens,
    cacheWriteInputTokens: (previous?.cacheWriteInputTokens ?? 0) + delta.cacheWriteInputTokens,
    outputTokens: (previous?.outputTokens ?? 0) + delta.outputTokens,
    reasoningTokens: (previous?.reasoningTokens ?? 0) + delta.reasoningTokens,
    totalTokens: (previous?.totalTokens ?? 0) + delta.totalTokens,
  }
}

function mergeUsageRecord(entries: Map<string, LocalUsageRecord>, entry: LocalUsageRecord): void {
  const key = `${entry.date}\u0000${entry.model}\u0000${entry.sessionId}\u0000${entry.longContext}`
  const prior = entries.get(key)
  if (!prior) {
    entries.set(key, entry)
    return
  }
  prior.tokens.processedTokens =
    (prior.tokens.processedTokens ?? 0) + (entry.tokens.processedTokens ?? 0)
  prior.tokens.observedInputTokens =
    (prior.tokens.observedInputTokens ?? 0) + (entry.tokens.observedInputTokens ?? 0)
  prior.tokens.uncachedInputTokens += entry.tokens.uncachedInputTokens
  prior.tokens.cachedInputTokens += entry.tokens.cachedInputTokens
  prior.tokens.cacheWrite5mInputTokens += entry.tokens.cacheWrite5mInputTokens
  prior.tokens.cacheWrite1hInputTokens += entry.tokens.cacheWrite1hInputTokens
  prior.tokens.outputTokens += entry.tokens.outputTokens
  prior.tokens.reasoningTokens += entry.tokens.reasoningTokens
  prior.tokens.providerReportedCostUsd += entry.tokens.providerReportedCostUsd
}

function extractModel(payload: Record<string, unknown> | undefined): string | undefined {
  if (!payload) return undefined
  const info = asRecord(payload['info'])
  const metadata = asRecord(payload['metadata'])
  const infoMetadata = asRecord(info?.['metadata'])
  return (
    stringValue(payload['model']) ??
    stringValue(payload['model_name']) ??
    stringValue(info?.['model']) ??
    stringValue(info?.['model_name']) ??
    stringValue(infoMetadata?.['model']) ??
    stringValue(metadata?.['model'])
  )
}

function parseRecord(line: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(line))
  } catch {
    return undefined
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function dateValue(value: unknown): Date | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function localDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
