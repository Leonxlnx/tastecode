import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import path from 'node:path'
import {
  AccountContextSettingsSchema,
  ApprovalModeSchema,
  BackgroundModelPreferenceSchema,
  DEFAULT_ACCOUNT_ID,
  DiffDecisionSchema,
  DomainEventSchema,
  ProviderContextSettingsMapSchema,
  ProviderIdSchema,
  ProviderRuntimeSettingsSchema,
  SidebarSettingsSchema,
} from '@harness/contracts'
import type {
  AccountContextSettings,
  ApprovalMode,
  BackgroundModelPreference,
  DiffDecision,
  DomainEvent,
  Item,
  JsonValue,
  ProviderContextSettingsMap,
  ProviderId,
  ProviderHistorySession,
  ProviderRuntimeSettings,
  SidebarSettings,
  SessionSearchResult,
  SubagentSettings,
  ThreadLifecycle,
  ThreadSettings,
  Usage,
} from '@harness/contracts'
import { z } from 'zod'
import type { TurnOptions } from './adapters.js'
import { oneTurn, Pace, STEP_MS, type Pause } from './clean-up-steps.js'
import { canonicalDataPath } from './data-lease.js'
import type { HistoryCarry } from './history-page.js'
import {
  historyIndexKeys,
  HISTORY_STATE_EVENT_TYPES,
  type HistoryTailRows,
} from './history-tail.js'
import { HiddenImports, READ_START_KEY } from './moved-imports.js'
import { DatabaseSync, type SQLInputValue, type StatementSync } from './sqlite.js'
import { SubagentRunTable, subagentRunItem } from './subagent-runs.js'
import {
  affectsInboxProjection,
  applyInboxProjectionEvent,
  emptyInboxProjection,
  isEmptyInboxProjection,
  type InboxProjection,
} from './inbox-projection.js'

const BACKGROUND_MODEL_SETTING = 'background-model'
const PROVIDER_CONTEXT_SETTING = 'provider-context'
/** Further accounts' own context settings; the rest follow their provider's. */
const ACCOUNT_CONTEXT_SETTING = 'provider-account-context'
/** The runtime each provider launches through; a provider without one uses its default. */
const PROVIDER_RUNTIME_SETTING = 'provider-runtime'
const FEEDBACK_LEDGER_SETTING = 'feedback-ledger'
const MODEL_LISTS_SETTING = 'model-lists'
const PHONE_ACCESS_SETTING = 'phone-access'
/** The model picker's hidden choice keys, as the desktop resolves them. */
const HIDDEN_MODELS_SETTING = 'hidden-models'
const PROVIDER_ROSTER_SETTING = 'provider-roster'
const SUBAGENT_OTHER_PROVIDERS_SETTING = 'subagent-other-providers'
const LIMIT_SNAPSHOT_SETTING = 'limit-snapshot'
const AUTOMATIC_BACKGROUND_MODEL_PREFERENCE: BackgroundModelPreference = Object.freeze({
  mode: 'automatic',
})

function freezeBackgroundModelPreference(
  preference: BackgroundModelPreference,
): BackgroundModelPreference {
  if (preference.mode === 'automatic') return AUTOMATIC_BACKGROUND_MODEL_PREFERENCE
  return Object.freeze({ ...preference, target: Object.freeze({ ...preference.target }) })
}

/**
 * Everything that has to survive a restart.
 *
 * Projects and sessions lived in the renderer's localStorage while the shell
 * was being designed. That made a session something a page reload could
 * destroy, and left a crash with nothing to recover from. The server owns them
 * now, and the renderer holds no durable state of its own.
 *
 * A thread is stored as its event log rather than as a rendered result. The
 * events are already the source of truth at runtime — persisting anything else
 * would mean maintaining a second description of the same thing and keeping
 * the two in agreement.
 *
 * `node:sqlite` rather than a native driver: we ship to Windows and macOS, and
 * a package needing node-gyp is a build failure waiting for whichever of us has
 * the wrong toolchain that week. It is marked experimental in Node 22, so the
 * API surface used here is deliberately small — `exec`, `prepare`, `run`, `all`
 * — and everything goes through this file, so replacing it is one file's work.
 */

/** One transcript's listing as its history source reported it; `null` lists no session. */
export type ProviderHistoryListing = {
  revision: string
  session: ProviderHistorySession | null
}

export type StoredProject = {
  path: string
  name: string
  /** Pinned to the top of the rail. A choice the user made, so it persists. */
  pinned: boolean
  createdAt: number
}

export type StoredThread = {
  id: string
  projectPath: string
  provider: ProviderId
  /** ACP agent or custom harness id, when one owns the session. */
  agent?: string | undefined
  /** Non-secret connection identity for direct API sessions. */
  connectionId?: string | undefined
  /** The provider account this chat is pinned to. Absent means the default account. */
  accountId?: string | undefined
  /** Opaque provider-owned resume identity. Never used as the TasteCode id. */
  providerSessionId?: string | undefined
  title: string
  pinned: boolean
  createdAt: number
  /** Set when the session was closed. Kept, not deleted — history outlives use. */
  closedAt?: number | undefined
  /**
   * The private checkout this session works in, when it was isolated. Stored
   * because a crash must not orphan a directory nobody remembers creating.
   */
  worktreePath?: string | undefined
  worktreeBranch?: string | undefined
  lifecycle: ThreadLifecycle
  unread: boolean
  lastActiveAt: number
  /** Temporary fork owned by Side chat; never shown in project history. */
  ephemeral: boolean
  /** Main conversation captured when an ephemeral Side chat was created. */
  parentThreadId?: string | undefined
  /**
   * The chat that started this one as its sub-agent. Such a chat is stored as
   * `ephemeral`, so every chat list, lifecycle, inbox and search leaves it
   * out, but unlike a Side chat it survives a restart and goes with its owner.
   */
  ownerThreadId?: string | undefined
  /** The earlier chat this one carries on, such as on another account after a usage limit. */
  continuedFrom?: string | undefined
  /**
   * Where the uncommitted changes of the earlier chat's own checkout went when
   * this chat started: carried into this chat's checkout, or kept where they
   * were because they could not be. Absent when there were none to carry.
   */
  continuedChanges?: 'carried' | 'kept' | undefined
}

/** Only the fields sent by `projects.list`; recovery-only metadata stays in SQLite. */
export type StoredSidebarThread = {
  id: string
  projectPath: string
  provider: ProviderId
  agent?: string | undefined
  /** Non-secret connection identity for direct API sessions. */
  connectionId?: string | undefined
  /** The provider account this chat is pinned to. Absent means the default account. */
  accountId?: string | undefined
  title: string
  pinned: boolean
  createdAt: number
  closedAt?: number | undefined
  worktreeBranch?: string | undefined
  lifecycle: ThreadLifecycle
  unread: boolean
  continuedFrom?: string | undefined
  /** The model of the chat's shared setup, from `thread_settings`. */
  model?: string | undefined
  lastActiveAt: number
}

type SidebarThreadUpdate = (thread: StoredSidebarThread) => StoredSidebarThread

export type StoredCheckpoint = {
  id: number
  threadId: string
  /** Where in the conversation this belongs, so both halves roll back together. */
  seq: number
  /** An unreferenced git commit holding the working tree. */
  commit: string
  label: string
  createdAt: number
}

export type StoredUsageEvent = {
  threadId: string
  provider: ProviderId
  /** The account the chat is pinned to; absent for the default account. */
  accountId?: string | undefined
  at: number
  usage: Usage
}

export type StoredQueuedTurn = {
  id: string
  threadId: string
  clientSubmissionId?: string | undefined
  text: string
  attachments: string[]
  options: TurnOptions
  createdAt: number
  intent: 'normal' | 'steer'
  /**
   * Push channel chosen when the item was queued. Rows written before the
   * channel was persisted omit it; readers fall back to the thread's stored
   * side-chat linkage instead of assuming the main channel.
   */
  channel?: 'main' | 'side' | undefined
}

export type SessionSearchOptions = {
  query: string
  projectPath?: string | undefined
  provider?: ProviderId | undefined
  cursor?: string | undefined
  limit?: number | undefined
}

export type SessionSearchPage = {
  results: SessionSearchResult[]
  nextCursor: string | null
}

export type SerializedEventAppend = { seq: number; serializedEvent: string }

type SearchCursor = {
  snapshotId: string
  position: number
}

type SearchRowIds = number[] | Uint32Array

type SearchSnapshot = {
  ftsQuery: string
  terms: readonly string[]
  projectPath: string | null
  provider: ProviderId | null
  revision: number
  expiresAt: number
  rowIds: SearchRowIds
}

export type UsageSummary = { session: UsageTotal; today: UsageTotal }

/**
 * One provider account as stored. `label` is absent only on a default
 * account's row that was never renamed; `home` is set only for a folder the
 * user brought.
 */
export type StoredProviderAccount = {
  provider: ProviderId
  id: string
  label?: string
  home?: string
  managed: boolean
  email?: string
  plan?: string
  createdAt: number
  /** New chats with this provider start on it. No active row means the default account. */
  active: boolean
}

export type ProviderAccountSnapshotKind = 'limits' | 'models'

type UsageSample = { total: UsageTotal; cumulative: boolean }

type InterruptedThreadState = {
  openTurns: Set<string>
  activeItems: Map<string, Extract<DomainEvent, { type: 'item.started' }>['item']>
  approvals: Set<string>
  userInputs: Set<string>
  reviews: Map<string, Extract<DomainEvent, { type: 'approval.review.started' }>['review']>
  hasResumableInput: boolean
}

const RESTART_INTERRUPTION_MESSAGE =
  'Turn interrupted: TasteCode restarted. Send a new message to continue.'

// v2 bounds indexed tool output; the rebuild shrinks rows written before the bound.
const SEARCH_INDEX_VERSION = 'session_search_v2'
// A long command or tool result is found by its command, its opening output or
// its final lines. Indexing a whole log duplicates it into the full-text index.
const SEARCH_OUTPUT_HEAD_CHARACTERS = 12 * 1024
const SEARCH_OUTPUT_TAIL_CHARACTERS = 4 * 1024
const USAGE_INDEX_VERSION = 'usage_events_v1'
const INBOX_INDEX_VERSION = 'inbox_events_v2'
const USER_SUBMISSION_INDEX_VERSION = 'user_submission_items_v1'
const TURN_DIFF_INDEX_VERSION = 'turn_diff_events_v1'
// v3 retains running sub-agents after their launcher completed, including old logs.
const RECOVERY_STATE_VERSION = 'recovery_lifecycles_v3'
const BOUNDED_REPLAY_SNAPSHOTS_VERSION = 'bounded_replay_snapshots_v1'
const CHRONOLOGICAL_REPLAY_SNAPSHOTS_VERSION = 'chronological_replay_snapshots_v1'
// Every row this build writes lands in the history index in the same step. A
// row above this sequence was written by another build, or by this one just
// before a crash, and may be missing from the index.
const HISTORY_INDEX_THROUGH_SETTING = 'history_index_through_v1'
// A `history_keys` row with this key marks a thread whose index covers every row.
const HISTORY_INDEX_COMPLETE_KEY = ''
// Chats that ran on another provider session before. Two chats can share a session, and only
// one is recorded as having left it, so a chat that was that session itself counts too.
const MOVED_CHATS = `SELECT id FROM threads WHERE id IN (
  SELECT thread_id FROM left_provider_sessions
  UNION SELECT session_id FROM left_provider_sessions
  UNION SELECT 'external:' || provider || ':' || session_id FROM left_provider_sessions)`
// Chats that had moved when this build first opened the database and were not searched for
// hidden turns yet: a JSON list of ids, empty once all are done. See `returnHiddenImports`.
const UNSEARCHED_MOVES_SETTING = 'unsearched_moves_v1'
/** The key of an imported row that is known to be replaced, in a chat that moved. */
const REPLACED_IMPORT_KEY = 'replaced'
const IMPORT_PAGE_ROWS = 2_000
/** SQLite reads every page of a row it deletes, so one statement takes about this much at most. */
const REMOVED_IMPORT_BYTES = 512 * 1024
/** How much of its log SQLite gathers before it writes it back: its own default, about 4 MB. */
const LOG_PAGES = 1_000
/** The rows to delete with an event, by its `event_seq`: every table that names events so. */
const EVENT_SEQ_TABLES = [
  'provider_history_events',
  'usage_events',
  'inbox_events',
  'turn_diff_events',
] as const
const SEARCH_RESULT_KEY_SETTING = 'search_result_key_v1'
const SEARCH_SNAPSHOT_TTL_MS = 5 * 60 * 1_000
// The renderer owns one active search. Keep a few recently used cursors for
// backtracking, but do not let abandoned broad queries retain dozens of packed
// result arrays for the full five-minute cursor lifetime.
const MAX_SEARCH_SNAPSHOTS = 8
const MAX_SEARCH_PAGE_SIZE = 100
const SEARCH_TOKEN = /[\p{L}\p{N}][\p{L}\p{N}\p{M}_]*/gu
const ASCII_SEARCH_TOKEN = /^\p{ASCII}+$/u
const ASCII_SEARCH_TEXT = /^\p{ASCII}*$/u
const ASCII_COMPARABLE_SEARCH_TERM = /^[a-z0-9][a-z0-9_]*$/
const ASCII_FTS_SEARCH_TERM = /^[a-z0-9]+$/
const ASCII_FTS_TEXT_TOKEN = /[a-z0-9]+/g
const SEARCH_COMBINING_MARK = /\p{M}/gu
const ASCII_SNIPPET_SCAN_THRESHOLD = 4_096
const SEARCH_SNAPSHOT_REUSE_SCAN_LIMIT = 16_384

type SearchSnippetToken = { start: number; end: number; highlighted: boolean }

function parseSearchRowIds(serialized: string): SearchRowIds {
  const unpacked = JSON.parse(serialized) as number[]
  if (unpacked.length <= MAX_SEARCH_PAGE_SIZE) return unpacked
  const packed = new Uint32Array(unpacked.length)
  for (let index = 0; index < unpacked.length; index += 1) {
    const rowId = unpacked[index]!
    if (!Number.isInteger(rowId) || rowId < 0 || rowId > 0xffff_ffff) return unpacked
    packed[index] = rowId
  }
  return packed
}

function searchRowIdPage(rowIds: SearchRowIds, start: number, end: number): number[] {
  if (Array.isArray(rowIds)) return rowIds.slice(start, end)
  return Array.from(rowIds.subarray(start, end))
}

const LIFECYCLE_INDEXES = `
CREATE INDEX IF NOT EXISTS threads_due_snooze
  ON threads (wake_at)
  WHERE closed_at IS NULL AND lifecycle_state = 'snoozed' AND ephemeral = 0;
CREATE INDEX IF NOT EXISTS threads_inactive
  ON threads (last_active_at)
  WHERE closed_at IS NULL AND lifecycle_state = 'active' AND ephemeral = 0 AND keep_active = 0;
`

/** Runs after the column migration, which an older database needs first. */
const OWNED_THREAD_INDEX = `
CREATE INDEX IF NOT EXISTS threads_by_owner
  ON threads (owner_thread_id)
  WHERE owner_thread_id IS NOT NULL;
`

const SESSION_SEARCH_TABLE = `
CREATE VIRTUAL TABLE IF NOT EXISTS session_search USING fts5 (
  thread_id UNINDEXED,
  event_seq UNINDEXED,
  turn_id UNINDEXED,
  created_at UNINDEXED,
  text,
  tokenize = 'unicode61'
);`

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  path       TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  pinned     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id           TEXT PRIMARY KEY,
  project_path TEXT NOT NULL,
  provider     TEXT NOT NULL,
  agent        TEXT,
  connection_id TEXT,
  account_id   TEXT,
  provider_session_id TEXT,
  title        TEXT NOT NULL,
  provisional_title TEXT,
  pinned       INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  closed_at    INTEGER,
  worktree_path   TEXT,
  worktree_branch TEXT,
  lifecycle_state  TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active', 'settled', 'snoozed')),
  lifecycle_at     INTEGER,
  lifecycle_reason TEXT,
  wake_at          INTEGER,
  keep_active      INTEGER NOT NULL DEFAULT 0,
  woke_at          INTEGER,
  unread           INTEGER NOT NULL DEFAULT 0,
  last_active_at   INTEGER NOT NULL,
  ephemeral        INTEGER NOT NULL DEFAULT 0,
  parent_thread_id TEXT,
  owner_thread_id  TEXT,
  continued_from   TEXT,
  continue_context_pending INTEGER NOT NULL DEFAULT 0,
  continued_changes       TEXT,
  handover_pending        INTEGER NOT NULL DEFAULT 0,
  restore_context_pending INTEGER NOT NULL DEFAULT 0,
  restored_at             INTEGER,
  history_rewrite_after   INTEGER,
  history_rewrite_through INTEGER
);

CREATE TABLE IF NOT EXISTS sidebar_settings (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  mode             TEXT NOT NULL CHECK (mode IN ('classic', 'inbox')),
  auto_settle_days INTEGER CHECK (auto_settle_days BETWEEN 1 AND 90)
);

CREATE TABLE IF NOT EXISTS provider_history (
  provider TEXT NOT NULL,
  session_id TEXT NOT NULL,
  thread_id TEXT NOT NULL UNIQUE,
  metadata TEXT NOT NULL,
  loaded_revision TEXT,
  PRIMARY KEY (provider, session_id)
);

CREATE TABLE IF NOT EXISTS provider_history_events (
  thread_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  event_seq INTEGER NOT NULL REFERENCES events(seq) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (thread_id, event_seq)
);
CREATE INDEX IF NOT EXISTS provider_history_event_seq ON provider_history_events (event_seq);

-- What a history source last listed for one saved transcript, so a restart does
-- not read every transcript again. Locator and revision are opaque source keys;
-- a NULL session means the transcript lists no session.
CREATE TABLE IF NOT EXISTS provider_history_metadata (
  provider TEXT NOT NULL,
  locator  TEXT NOT NULL,
  revision TEXT NOT NULL,
  session  TEXT,
  PRIMARY KEY (provider, locator)
) WITHOUT ROWID;

INSERT OR IGNORE INTO sidebar_settings (id, mode, auto_settle_days) VALUES (1, 'classic', 3);

CREATE TABLE IF NOT EXISTS events (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL,
  at        INTEGER NOT NULL,
  payload   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_events (
  event_seq INTEGER PRIMARY KEY REFERENCES events(seq) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  at        INTEGER NOT NULL,
  payload   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS usage_events_thread_seq ON usage_events (thread_id, event_seq);
CREATE INDEX IF NOT EXISTS usage_events_at ON usage_events (at);

CREATE TABLE IF NOT EXISTS inbox_events (
  event_seq INTEGER PRIMARY KEY REFERENCES events(seq) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  payload   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS inbox_events_thread_seq ON inbox_events (thread_id, event_seq);

CREATE TABLE IF NOT EXISTS user_submission_items (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  item_id   TEXT NOT NULL,
  event_seq INTEGER NOT NULL REFERENCES events(seq) ON DELETE CASCADE,
  PRIMARY KEY (thread_id, item_id)
);

CREATE TABLE IF NOT EXISTS turn_diff_events (
  event_seq INTEGER PRIMARY KEY REFERENCES events(seq) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  turn_id   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS turn_diff_events_thread_turn_seq
  ON turn_diff_events (thread_id, turn_id, event_seq DESC);

CREATE TABLE IF NOT EXISTS recovery_lifecycles (
  thread_id     TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  lifecycle_key TEXT NOT NULL,
  event_type    TEXT,
  started_seq   INTEGER REFERENCES events(seq) ON DELETE SET NULL,
  terminal_seq  INTEGER REFERENCES events(seq) ON DELETE SET NULL,
  payload       TEXT,
  PRIMARY KEY (thread_id, lifecycle_key)
);

CREATE INDEX IF NOT EXISTS recovery_lifecycles_open
  ON recovery_lifecycles (started_seq)
  WHERE started_seq IS NOT NULL AND terminal_seq IS NULL;

CREATE TABLE IF NOT EXISTS recovery_errors (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  event_seq INTEGER NOT NULL REFERENCES events(seq) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS queued_turn_events (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  queue_id  TEXT,
  at        INTEGER NOT NULL,
  mutation  TEXT NOT NULL,
  payload   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS queued_turns (
  thread_id            TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  queue_id             TEXT NOT NULL,
  client_submission_id TEXT,
  position             INTEGER NOT NULL,
  state                TEXT NOT NULL CHECK (state IN ('queued', 'dispatching')),
  intent               TEXT NOT NULL CHECK (intent IN ('normal', 'steer')),
  payload              TEXT NOT NULL,
  created_at           INTEGER NOT NULL,
  PRIMARY KEY (thread_id, queue_id)
);

CREATE TABLE IF NOT EXISTS checkpoints (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  label      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS checkpoint_repositories (
  path TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS restore_undos (
  token            TEXT PRIMARY KEY,
  thread_id        TEXT NOT NULL UNIQUE,
  checkpoint_seq   INTEGER NOT NULL,
  snapshot_commit  TEXT NOT NULL,
  events_json      TEXT NOT NULL,
  checkpoints_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS thread_replay_snapshots (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  seq       INTEGER NOT NULL,
  payload   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS thread_runtime_state (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  payload   TEXT NOT NULL
);

-- Provider sessions a chat ran on before it moved to another provider. They
-- stay the chat's own: provider history neither imports them as chats of
-- their own nor reads them into the chat again. Kept after the chat is
-- deleted, like any deleted chat's saved session.
CREATE TABLE IF NOT EXISTS left_provider_sessions (
  provider   TEXT NOT NULL,
  session_id TEXT NOT NULL,
  thread_id  TEXT NOT NULL,
  left_at    INTEGER NOT NULL,
  PRIMARY KEY (provider, session_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS history_keys (
  thread_id TEXT NOT NULL,
  key       TEXT NOT NULL,
  first_seq INTEGER NOT NULL,
  PRIMARY KEY (thread_id, key)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS history_state_events (
  thread_id TEXT NOT NULL,
  type      TEXT NOT NULL,
  seq       INTEGER NOT NULL,
  PRIMARY KEY (thread_id, type, seq)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY
);

${SESSION_SEARCH_TABLE}

CREATE TABLE IF NOT EXISTS diff_decisions (
  thread_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  decision  TEXT NOT NULL CHECK (decision IN ('accept', 'reject')),
  PRIMARY KEY (thread_id, target_id)
);

CREATE TABLE IF NOT EXISTS design_runs (
  thread_id TEXT PRIMARY KEY,
  payload   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS thread_approvals (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  mode TEXT NOT NULL
);

-- What a chat's next turn runs with, shared by every client. NULL is the source's default.
CREATE TABLE IF NOT EXISTS thread_settings (
  thread_id    TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  model        TEXT,
  effort       TEXT,
  service_tier TEXT
);

CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Provider accounts beyond the CLI's own. The default account gets a row only
-- for a label or identity of its own. A managed account's folder is derived
-- from the data folder, so only a folder the user brought is stored in home.
-- No credential ever lands here; the vendor CLI keeps those in its folder.
CREATE TABLE IF NOT EXISTS provider_accounts (
  provider   TEXT NOT NULL,
  id         TEXT NOT NULL,
  label      TEXT,
  home       TEXT,
  managed    INTEGER NOT NULL DEFAULT 0,
  email      TEXT,
  plan       TEXT,
  created_at INTEGER NOT NULL,
  active     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider, id)
) WITHOUT ROWID;

-- What an account's own controls keep across restarts, as they serialized it:
-- its last plan limits and model lists. Removed with the account.
CREATE TABLE IF NOT EXISTS provider_account_snapshots (
  provider TEXT NOT NULL,
  id       TEXT NOT NULL,
  kind     TEXT NOT NULL CHECK (kind IN ('limits', 'models')),
  value    TEXT NOT NULL,
  PRIMARY KEY (provider, id, kind)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS checkpoints_by_thread ON checkpoints (thread_id, seq);
CREATE INDEX IF NOT EXISTS events_by_thread ON events (thread_id, seq);
CREATE INDEX IF NOT EXISTS queued_turn_events_by_thread
  ON queued_turn_events (thread_id, seq);
CREATE INDEX IF NOT EXISTS queued_turns_by_thread
  ON queued_turns (thread_id, state, position);
CREATE UNIQUE INDEX IF NOT EXISTS queued_turn_submission_id
  ON queued_turns (thread_id, client_submission_id)
  WHERE client_submission_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS threads_by_project ON threads (project_path);
`

/**
 * Columns added after a version shipped.
 *
 * `CREATE TABLE IF NOT EXISTS` does nothing to a table that already exists, so
 * a database written by an older build keeps its old shape and every query
 * naming a new column fails. Anyone who had used the app before the change
 * would meet that, and only them — which is the kind of break that never shows
 * up in development.
 *
 * Add here as well as to the schema above: the schema is for a fresh database,
 * this is for every existing one.
 */
const ADDED_COLUMNS: Array<{ table: string; column: string; definition: string }> = [
  { table: 'projects', column: 'pinned', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'pinned', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'worktree_path', definition: 'TEXT' },
  { table: 'threads', column: 'worktree_branch', definition: 'TEXT' },
  {
    table: 'threads',
    column: 'lifecycle_state',
    definition: `TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_state IN ('active', 'settled', 'snoozed'))`,
  },
  { table: 'threads', column: 'lifecycle_at', definition: 'INTEGER' },
  { table: 'threads', column: 'lifecycle_reason', definition: 'TEXT' },
  { table: 'threads', column: 'wake_at', definition: 'INTEGER' },
  { table: 'threads', column: 'keep_active', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'woke_at', definition: 'INTEGER' },
  { table: 'threads', column: 'unread', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'last_active_at', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'ephemeral', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'parent_thread_id', definition: 'TEXT' },
  { table: 'threads', column: 'owner_thread_id', definition: 'TEXT' },
  { table: 'threads', column: 'restore_context_pending', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'provider_session_id', definition: 'TEXT' },
  { table: 'threads', column: 'connection_id', definition: 'TEXT' },
  { table: 'threads', column: 'account_id', definition: 'TEXT' },
  { table: 'threads', column: 'history_rewrite_after', definition: 'INTEGER' },
  { table: 'threads', column: 'history_rewrite_through', definition: 'INTEGER' },
  { table: 'threads', column: 'restored_at', definition: 'INTEGER' },
  { table: 'threads', column: 'continued_from', definition: 'TEXT' },
  {
    table: 'threads',
    column: 'continue_context_pending',
    definition: 'INTEGER NOT NULL DEFAULT 0',
  },
  { table: 'threads', column: 'continued_changes', definition: 'TEXT' },
  { table: 'threads', column: 'handover_pending', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'provisional_title', definition: 'TEXT' },
]

type SqliteInteger = number | bigint
type ColumnRow = { name: string }
type StringValueRow = { value: string }
type MigrationRow = { name: string }
type ProjectRow = { path: string; name: string; pinned: SqliteInteger; created_at: SqliteInteger }
type ProviderAccountRow = {
  provider: ProviderId
  id: string
  label: string | null
  home: string | null
  managed: SqliteInteger
  email: string | null
  plan: string | null
  created_at: SqliteInteger
  active: SqliteInteger
}
type WorktreeRow = {
  id: string
  project_path: string
  worktree_path: string
  worktree_branch: string
}
type ThreadRow = {
  id: string
  project_path: string
  provider: string
  agent: string | null
  connection_id: string | null
  account_id: string | null
  provider_session_id: string | null
  title: string
  pinned: SqliteInteger
  created_at: SqliteInteger
  closed_at: SqliteInteger | null
  worktree_path: string | null
  worktree_branch: string | null
  lifecycle_state: string
  lifecycle_at: SqliteInteger | null
  lifecycle_reason: string | null
  wake_at: SqliteInteger | null
  keep_active: SqliteInteger
  woke_at: SqliteInteger | null
  unread: SqliteInteger
  last_active_at: SqliteInteger
  ephemeral: SqliteInteger
  parent_thread_id: string | null
  owner_thread_id: string | null
  continued_from: string | null
  continued_changes: string | null
}
type SidebarThreadRow = Pick<
  ThreadRow,
  | 'id'
  | 'project_path'
  | 'provider'
  | 'agent'
  | 'connection_id'
  | 'account_id'
  | 'title'
  | 'pinned'
  | 'created_at'
  | 'closed_at'
  | 'worktree_branch'
  | 'lifecycle_state'
  | 'lifecycle_at'
  | 'lifecycle_reason'
  | 'wake_at'
  | 'keep_active'
  | 'woke_at'
  | 'unread'
  | 'continued_from'
  | 'last_active_at'
> & { settings_model: string | null }
type InactiveThreadCandidateRow = Pick<ThreadRow, 'id' | 'unread'>
type ThreadIdRow = Pick<ThreadRow, 'id'>
type ThreadLifecycleRow = Pick<
  ThreadRow,
  | 'lifecycle_state'
  | 'lifecycle_at'
  | 'lifecycle_reason'
  | 'wake_at'
  | 'keep_active'
  | 'woke_at'
  | 'created_at'
>
type SidebarSettingsRow = { mode: string; auto_settle_days: SqliteInteger | null }
const StoredTurnOptionsSchema = z.object({
  model: z.string().optional(),
  serviceTier: z.string().optional(),
  effort: z.string().optional(),
})
const StoredQueuedTurnPayloadSchema = z.object({
  text: z.string(),
  attachments: z.array(z.string()),
  options: StoredTurnOptionsSchema,
  channel: z.enum(['main', 'side']).optional(),
})
type QueuedTurnRow = {
  thread_id: string
  queue_id: string
  client_submission_id: string | null
  intent: string
  payload: string
  created_at: SqliteInteger
}
type PositionRow = { position: SqliteInteger }
type AdjacentQueuedTurnRow = { queue_id: string; position: SqliteInteger }
type QueuedTurnClaimRow = { thread_id: string; queue_id: string; intent: string }
type DiffDecisionRow = { decision: string }
type InterruptedThreadRow = { thread_id: string; payload: string; resumable: SqliteInteger }
type HistoryRow = { seq: SqliteInteger; payload: string }
type HistoryKeyRow = { key: string; first_seq: SqliteInteger }
type ThreadEventRow = { thread_id: string; payload: string }
type PayloadRow = { payload: string }
type SearchRowIdsRow = { search_rowids: string }
type SearchResultRow = {
  project_path: string
  project_name: string
  thread_id: string
  thread_title: string
  provider: string
  event_seq: SqliteInteger
  turn_id: string
  created_at: SqliteInteger
  position: SqliteInteger
  text: string
}
type EventRow = { seq: SqliteInteger; thread_id: string; at: SqliteInteger; payload: string }
type ThreadPayloadRow = { thread_id: string; payload: string }
type SearchableEntry = { turnId: string; createdAt?: number | undefined; text: string }
type ActiveLifecycleRow = { woke_at: SqliteInteger | null; keep_active: SqliteInteger }
type RecoveryMutation =
  | { kind: 'start'; eventType: string; lifecycleKey: string; reopens?: true }
  | { kind: 'terminal'; lifecycleKey: string }
  | { kind: 'error' }
type DerivedIndexRebuild = {
  search: boolean
  usage: boolean
  inbox: boolean
  userSubmission: boolean
  turnDiff: boolean
  recovery: boolean
}
type CheckpointRow = {
  id: SqliteInteger
  thread_id: string
  seq: SqliteInteger
  commit_sha: string
  label: string
  created_at: SqliteInteger
}
type RestoreUndoRow = {
  thread_id: string
  snapshot_commit: string
  checkpoint_seq: SqliteInteger
  events_json: string
  checkpoints_json: string
}
type SnapshotCommitRow = { snapshot_commit: string }
type MaxSequenceRow = { seq: SqliteInteger | null }
type MinTimestampRow = { at: SqliteInteger | null }
type ReplaySnapshotRow = { seq: SqliteInteger; payload: string }
type ReplayEntry = { seq: number; event: DomainEvent }
type CachedReplaySnapshot = {
  seq: number
  entries: ReplayEntry[]
  characters: number
  tail: boolean
}

/** Keep hot thread metadata without retaining every thread in a large workspace. */
const THREAD_CACHE_LIMIT = 128
// Count and bytes are separate: many short threads should not evict one another,
// while the character budget still bounds the parsed replay payloads.
const REPLAY_SNAPSHOT_CACHE_LIMIT = 64
// Disk snapshots duplicate a thread's compacted replay. Recently written threads
// keep one; an older or closed thread rebuilds its replay from the log when reopened.
const REPLAY_SNAPSHOT_DISK_LIMIT = REPLAY_SNAPSHOT_CACHE_LIMIT
const REPLAY_SNAPSHOT_CACHE_CHARACTER_LIMIT = 16 * 1024 * 1024

const StoredEventRowsSchema = z.array(
  z.object({
    seq: z.number().safe().int(),
    thread_id: z.string(),
    at: z.number().safe().int(),
    payload: z.string(),
    event_key: z.string().nullish(),
    active: z.union([z.literal(0), z.literal(1)]).nullish(),
  }),
)
const StoredCheckpointRowsSchema = z.array(
  z.object({
    id: z.number().safe().int(),
    thread_id: z.string(),
    seq: z.number().safe().int(),
    commit_sha: z.string(),
    label: z.string(),
    created_at: z.number().safe().int(),
  }),
)
const ReplaySnapshotSchema = z.array(
  z.object({ seq: z.number().safe().int(), event: DomainEventSchema }),
)
const SearchCursorSchema = z.object({
  snapshotId: z.string().min(1),
  position: z.number().safe().int().min(1),
})

export class Store {
  readonly checkpointNamespace: string
  readonly location: string
  #db: DatabaseSync
  #insertEvent: StatementSync
  #insertSearchEntry: StatementSync
  #insertUsageEvent: StatementSync
  #insertInboxEvent: StatementSync
  #deleteInboxStatus: StatementSync
  #deleteInboxRequest: StatementSync
  #deleteThreadInboxEvents: StatementSync
  #insertUserSubmission: StatementSync
  #hasUserSubmission: StatementSync
  #itemSnapshot: StatementSync
  #insertTurnDiffEvent: StatementSync
  #readTurnDiff: StatementSync
  #upsertRecoveryStart: StatementSync
  #settleRecoveryLifecycle: StatementSync
  #upsertRecoveryError: StatementSync
  #readInterruptedThreads: StatementSync
  #readInterruptedThread: StatementSync
  #insertQueuedTurnEvent: StatementSync
  #listQueuedTurns: StatementSync
  #hasQueuedSubmission: StatementSync
  #openThread: StatementSync
  #nextQueuedPosition: StatementSync
  #insertQueuedTurn: StatementSync
  #deleteQueuedTurn: StatementSync
  #queuedTurnPosition: StatementSync
  #previousQueuedTurn: StatementSync
  #nextQueuedTurn: StatementSync
  #swapQueuedTurnPositions: StatementSync
  #findQueuedTurn: StatementSync
  #dispatchQueuedTurn: StatementSync
  #restoreQueuedTurn: StatementSync
  #claimedQueuedTurn: StatementSync
  #deleteClaimedQueuedTurn: StatementSync
  #queuedTurnInState: StatementSync
  #hasQueuedTurn: StatementSync
  #clearQueuedTurnsStatement: StatementSync
  #insertProject: StatementSync
  #findProject: StatementSync
  #insertThread: StatementSync
  #listProjects: StatementSync
  #listProjectThreads: StatementSync
  #listThreads: StatementSync
  #listSidebarThreads: StatementSync
  #findThread: StatementSync
  #threadHistory: StatementSync
  #threadInboxEvents: StatementSync
  #queuedThreadIds: StatementSync
  #settleThreadStatement: StatementSync
  #settleInactiveThreadStatement: StatementSync
  #activateThreadStatement: StatementSync
  #wakeSnoozedThreadStatement: StatementSync
  #touchActiveThreadStatement: StatementSync
  #touchThreadStatement: StatementSync
  #dueSnoozedThreadIds: StatementSync
  #nextSnoozedThread: StatementSync
  #oldestActiveThread: StatementSync
  #inactiveThreadCandidates: StatementSync
  #readReplaySnapshotBase: StatementSync
  #readTailReplaySnapshot: StatementSync
  #writeReplaySnapshot: StatementSync
  #pruneReplaySnapshots: StatementSync
  #deleteReplaySnapshot: StatementSync
  #lastSequence: StatementSync
  #insertHistoryKey: StatementSync
  #insertHistoryStateEvent: StatementSync
  #markHistoryIndexed: StatementSync
  #historyIndexed: StatementSync
  #historyImportedTurn: StatementSync
  #historyKeyFirstSeqs: StatementSync
  #historyRowsBefore: StatementSync
  #historyStateBefore: StatementSync
  #historyStateBetween: StatementSync
  #threadHasEvents: StatementSync
  #selectSearchSnapshot = new Map<number, StatementSync>()
  #readSearchResults: StatementSync
  #readSidebarSettings: StatementSync
  #writeSidebarSettings: StatementSync
  #readAppSetting: StatementSync
  #writeAppSetting: StatementSync
  #searchResultKey: Buffer
  #projectsCache: StoredProject[] | undefined
  #projectCache = new Map<string, StoredProject>()
  #queuedThreadIdsCache: Set<string> | undefined
  /** `null` is a retained miss; `undefined` means the key was never cached. */
  #threadCache = new Map<string, StoredThread | null>()
  #sidebarThreadsCache: StoredSidebarThread[] | undefined
  #sidebarThreadIndexes: Map<string, number> | undefined
  #sidebarThreadUpdateBatchDepth = 0
  #pendingSidebarThreads: StoredSidebarThread[] | undefined
  #sidebarSettingsCache: SidebarSettings | undefined
  #backgroundModelPreferenceCache: BackgroundModelPreference | undefined
  #providerContextSettingsCache: ProviderContextSettingsMap | undefined
  #accountContextSettingsCache: readonly AccountContextSettings[] | undefined
  #providerRuntimeSettingsCache: ProviderRuntimeSettings | undefined
  /**
   * Compact replays by thread. `tail` is false once an event lands after the
   * snapshot: the entry still serves as a base and for older history pages.
   */
  #replaySnapshotCache = new Map<string, CachedReplaySnapshot>()
  #replaySnapshotCacheCharacters = 0
  /** Search cursors are process-local; retaining packed row IDs avoids a temp-table write per hit. */
  #searchSnapshots = new Map<string, SearchSnapshot>()
  /** Fresh searches may share ranked IDs only while the searchable event index is unchanged. */
  #searchRevision = 0
  /** Keeps the streamed-event path from querying SQLite just to skip search indexing. */
  #ephemeralThreads = new Set<string>()
  #closed = false
  #unsearchedMovesCache: Set<string> | undefined
  /** Searches of moved chats under way, one step at a time. */
  #hiddenImportRuns = new Map<string, Generator<void, void>>()
  /** Chats that show more than before and whose windows were not told yet. */
  #returnedImports = new Set<string>()
  /** Sub-agent runs: what each chat started, and where its result stands. */
  readonly subagents: SubagentRunTable
  /**
   * The item and turn of each thread's last indexed delta. A run of deltas
   * names the same keys, so the history index is written once per run.
   */
  #historyDeltaRuns = new Map<string, { itemId: string; turnId: string }>()

  /** `:memory:` in tests; a file under the user's data directory in the app. */
  constructor(location: string) {
    if (location !== ':memory:') location = canonicalDataPath(location)
    this.location = location
    this.checkpointNamespace = createHash('sha256')
      .update(location === ':memory:' ? randomUUID() : path.resolve(location))
      .digest('hex')
      .slice(0, 32)
    if (location !== ':memory:') mkdirSync(path.dirname(location), { recursive: true })
    this.#db = new DatabaseSync(location)
    // Without WAL a reader blocks a writer, and we do both on every turn.
    this.#db.exec('PRAGMA journal_mode = WAL')
    // Search and history are read-heavy once the event log grows. Mapping the
    // stable database pages avoids copying them through SQLite's small default
    // page cache; the OS still brings pages into physical memory on demand.
    this.#db.exec('PRAGMA mmap_size = 268435456')
    // FULL fsyncs the WAL on every commit — and append() commits per streamed
    // delta chunk. NORMAL only syncs at checkpoint; with WAL a crash can lose
    // the tail of the log but cannot corrupt the database, which is the right
    // trade for a local event log rebuilt from the agent on resume.
    this.#db.exec('PRAGMA synchronous = NORMAL')
    this.#db.exec('PRAGMA foreign_keys = ON')
    this.#db.exec(SCHEMA)
    this.#readSidebarSettings = this.#db.prepare(
      `SELECT mode, auto_settle_days FROM sidebar_settings WHERE id = 1`,
    )
    this.#writeSidebarSettings = this.#db.prepare(
      `UPDATE sidebar_settings SET mode = ?, auto_settle_days = ? WHERE id = 1`,
    )
    this.#readAppSetting = this.#db.prepare(`SELECT value FROM app_settings WHERE key = ?`)
    this.#writeAppSetting = this.#db.prepare(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    this.#searchResultKey = this.#loadSearchResultKey()
    // These statements run for every persisted event. Preparing them once
    // keeps SQLite compilation off the streamed-delta path.
    this.#insertEvent = this.#db.prepare(
      `INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)`,
    )
    this.#insertSearchEntry = this.#db.prepare(
      `INSERT INTO session_search (rowid, thread_id, event_seq, turn_id, created_at, text)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    this.#insertUsageEvent = this.#db.prepare(
      `INSERT OR REPLACE INTO usage_events (event_seq, thread_id, at, payload)
       VALUES (?, ?, ?, ?)`,
    )
    this.#insertInboxEvent = this.#db.prepare(
      `INSERT OR REPLACE INTO inbox_events (event_seq, thread_id, payload) VALUES (?, ?, ?)`,
    )
    this.#deleteInboxStatus = this.#db.prepare(
      `DELETE FROM inbox_events
       WHERE thread_id = ?
         AND json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.type')
           IN ('thread.error', 'turn.completed')`,
    )
    this.#deleteInboxRequest = this.#db.prepare(
      `DELETE FROM inbox_events
       WHERE thread_id = ?
         AND json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.type') = ?
         AND json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.request.id') = ?`,
    )
    this.#deleteThreadInboxEvents = this.#db.prepare(`DELETE FROM inbox_events WHERE thread_id = ?`)
    this.#insertUserSubmission = this.#db.prepare(
      `INSERT OR IGNORE INTO user_submission_items (thread_id, item_id, event_seq)
       VALUES (?, ?, ?)`,
    )
    this.#hasUserSubmission = this.#db.prepare(
      `SELECT 1 FROM user_submission_items WHERE thread_id = ? AND item_id = ?`,
    )
    // Rows from the item's first one on (`seq >= ?`), and only those whose text holds its
    // JSON-quoted id (`instr`), are parsed as JSON at all.
    this.#itemSnapshot = this.#db.prepare(
      `SELECT e.payload FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq >= ? AND COALESCE(p.active, 1) = 1
         AND instr(e.payload, ?) > 0
         AND json_extract(CASE WHEN json_valid(e.payload) THEN e.payload END, '$.item.id') = ?
       ORDER BY e.seq DESC LIMIT 1`,
    )
    this.#insertTurnDiffEvent = this.#db.prepare(
      `INSERT OR REPLACE INTO turn_diff_events (event_seq, thread_id, turn_id)
       VALUES (?, ?, ?)`,
    )
    this.#readTurnDiff = this.#db.prepare(
      `SELECT events.payload
       FROM turn_diff_events
       INNER JOIN events ON events.seq = turn_diff_events.event_seq
       WHERE turn_diff_events.thread_id = ? AND turn_diff_events.turn_id = ?
       ORDER BY turn_diff_events.event_seq DESC LIMIT 1`,
    )
    this.#insertHistoryKey = this.#db.prepare(
      `INSERT INTO history_keys (thread_id, key, first_seq) VALUES (?, ?, ?)
       ON CONFLICT (thread_id, key) DO UPDATE SET first_seq = excluded.first_seq
       WHERE excluded.first_seq < history_keys.first_seq`,
    )
    this.#insertHistoryStateEvent = this.#db.prepare(
      `INSERT OR IGNORE INTO history_state_events (thread_id, type, seq) VALUES (?, ?, ?)`,
    )
    this.#markHistoryIndexed = this.#db.prepare(
      `INSERT OR IGNORE INTO history_keys (thread_id, key, first_seq) VALUES (?, ?, 0)`,
    )
    this.#historyIndexed = this.#db.prepare(
      `SELECT 1 FROM history_keys WHERE thread_id = ? AND key = ?`,
    )
    this.#historyImportedTurn = this.#db.prepare(
      `SELECT 1 FROM history_keys
       WHERE thread_id = ? AND key >= 't:import:' AND key < 't:import;' LIMIT 1`,
    )
    this.#historyKeyFirstSeqs = this.#db.prepare(
      `SELECT key, first_seq FROM history_keys
       WHERE thread_id = ? AND key IN (SELECT value FROM json_each(?))`,
    )
    this.#historyRowsBefore = this.#db.prepare(
      `SELECT e.seq, e.payload FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq >= ? AND e.seq < ?
         AND (p.active IS NULL OR p.active = 1)
       ORDER BY e.seq DESC LIMIT ?`,
    )
    this.#historyStateBefore = this.#db.prepare(
      `SELECT h.seq, e.payload FROM history_state_events h
       JOIN events e ON e.seq = h.seq
       LEFT JOIN provider_history_events p ON p.event_seq = h.seq
       WHERE h.thread_id = ? AND h.type = ? AND h.seq < ?
         AND (p.active IS NULL OR p.active = 1)
       ORDER BY h.seq DESC LIMIT 1`,
    )
    this.#historyStateBetween = this.#db.prepare(
      `SELECT h.seq, e.payload FROM history_state_events h
       JOIN events e ON e.seq = h.seq
       LEFT JOIN provider_history_events p ON p.event_seq = h.seq
       WHERE h.thread_id = ? AND h.type IN (?, ?) AND h.seq > ? AND h.seq < ?
         AND (p.active IS NULL OR p.active = 1)
       ORDER BY h.seq`,
    )
    this.#threadHasEvents = this.#db.prepare(`SELECT 1 FROM events WHERE thread_id = ? LIMIT 1`)
    this.#upsertRecoveryStart = this.#db.prepare(
      `INSERT INTO recovery_lifecycles
         (thread_id, lifecycle_key, event_type, started_seq, terminal_seq, payload)
       VALUES (?, ?, ?, ?, NULL, ?)
       ON CONFLICT (thread_id, lifecycle_key) DO UPDATE SET
         event_type = excluded.event_type,
         started_seq = excluded.started_seq,
         terminal_seq = NULL,
         payload = excluded.payload
       WHERE recovery_lifecycles.terminal_seq IS NULL
          OR (? AND recovery_lifecycles.terminal_seq < excluded.started_seq)`,
    )
    this.#settleRecoveryLifecycle = this.#db.prepare(
      `INSERT INTO recovery_lifecycles
         (thread_id, lifecycle_key, event_type, started_seq, terminal_seq, payload)
       VALUES (?, ?, NULL, NULL, ?, NULL)
       ON CONFLICT (thread_id, lifecycle_key) DO UPDATE SET
         event_type = NULL,
         started_seq = NULL,
         terminal_seq = excluded.terminal_seq,
         payload = NULL`,
    )
    this.#upsertRecoveryError = this.#db.prepare(
      `INSERT INTO recovery_errors (thread_id, event_seq) VALUES (?, ?)
       ON CONFLICT (thread_id) DO UPDATE SET event_seq = excluded.event_seq`,
    )
    const openRecoveryLifecycles = `SELECT recovery.thread_id, recovery.payload,
              CASE WHEN recovery.event_type = 'user_input.requested'
                AND EXISTS (
                  SELECT 1 FROM design_runs
                  WHERE design_runs.thread_id = recovery.thread_id
                    AND json_extract(
                      CASE WHEN json_valid(design_runs.payload) THEN design_runs.payload END,
                      '$.phase'
                    ) = 'brief'
                ) THEN 1 ELSE 0 END AS resumable
       FROM recovery_lifecycles AS recovery
       INNER JOIN threads ON threads.id = recovery.thread_id
       LEFT JOIN recovery_errors AS errors ON errors.thread_id = recovery.thread_id
       WHERE (threads.closed_at IS NULL OR (
         recovery.event_type IN ('item.started', 'item.completed')
         AND json_extract(
           CASE WHEN json_valid(recovery.payload) THEN recovery.payload END,
           '$.item.subagent.state'
         ) = 'running'
       ))
         AND recovery.started_seq IS NOT NULL
         AND recovery.terminal_seq IS NULL
         AND recovery.payload IS NOT NULL
         AND (recovery.event_type <> 'turn.started' OR errors.event_seq IS NULL
              OR errors.event_seq < recovery.started_seq)`
    this.#readInterruptedThreads = this.#db.prepare(
      `${openRecoveryLifecycles} ORDER BY recovery.started_seq`,
    )
    this.#readInterruptedThread = this.#db.prepare(
      `${openRecoveryLifecycles} AND recovery.thread_id = ? ORDER BY recovery.started_seq`,
    )
    this.#insertQueuedTurnEvent = this.#db.prepare(
      `INSERT INTO queued_turn_events (thread_id, queue_id, at, mutation, payload)
       VALUES (?, ?, ?, ?, ?)`,
    )
    this.#listQueuedTurns = this.#db.prepare(
      `SELECT queued_turns.* FROM queued_turns
       INNER JOIN threads ON threads.id = queued_turns.thread_id
       WHERE queued_turns.thread_id = ? AND queued_turns.state = 'queued'
         AND threads.closed_at IS NULL
       ORDER BY queued_turns.position`,
    )
    this.#hasQueuedSubmission = this.#db.prepare(
      `SELECT 1 FROM queued_turns
       WHERE thread_id = ? AND client_submission_id = ? LIMIT 1`,
    )
    this.#openThread = this.#db.prepare(`SELECT 1 FROM threads WHERE id = ? AND closed_at IS NULL`)
    this.#nextQueuedPosition = this.#db.prepare(
      `SELECT COALESCE(MAX(position), -1) + 1 AS position
       FROM queued_turns WHERE thread_id = ?`,
    )
    this.#insertQueuedTurn = this.#db.prepare(
      `INSERT INTO queued_turns
         (thread_id, queue_id, client_submission_id, position, state, intent, payload, created_at)
       VALUES (?, ?, ?, ?, 'queued', 'normal', ?, ?)`,
    )
    this.#deleteQueuedTurn = this.#db.prepare(
      `DELETE FROM queued_turns WHERE thread_id = ? AND queue_id = ?`,
    )
    this.#queuedTurnPosition = this.#db.prepare(
      `SELECT position FROM queued_turns
       WHERE thread_id = ? AND queue_id = ? AND state = 'queued'`,
    )
    this.#previousQueuedTurn = this.#db.prepare(
      `SELECT queue_id, position FROM queued_turns
       WHERE thread_id = ? AND state = 'queued' AND position < ?
       ORDER BY position DESC LIMIT 1`,
    )
    this.#nextQueuedTurn = this.#db.prepare(
      `SELECT queue_id, position FROM queued_turns
       WHERE thread_id = ? AND state = 'queued' AND position > ?
       ORDER BY position ASC LIMIT 1`,
    )
    this.#swapQueuedTurnPositions = this.#db.prepare(
      `UPDATE queued_turns SET position = CASE queue_id WHEN ? THEN ? WHEN ? THEN ? END
       WHERE thread_id = ? AND queue_id IN (?, ?)`,
    )
    this.#findQueuedTurn = this.#db.prepare(
      `SELECT * FROM queued_turns
       WHERE thread_id = ? AND queue_id = ? AND state = 'queued'`,
    )
    this.#dispatchQueuedTurn = this.#db.prepare(
      `UPDATE queued_turns SET state = 'dispatching', intent = ?
       WHERE thread_id = ? AND queue_id = ?`,
    )
    this.#restoreQueuedTurn = this.#db.prepare(
      `UPDATE queued_turns SET state = 'queued', intent = 'normal'
       WHERE thread_id = ? AND queue_id = ?`,
    )
    this.#claimedQueuedTurn = this.#db.prepare(
      `SELECT 1 FROM queued_turns
       WHERE thread_id = ? AND queue_id = ? AND state = 'dispatching'`,
    )
    this.#deleteClaimedQueuedTurn = this.#db.prepare(
      `DELETE FROM queued_turns
       WHERE thread_id = ? AND queue_id = ? AND state = 'dispatching'`,
    )
    this.#queuedTurnInState = this.#db.prepare(
      `SELECT 1 FROM queued_turns WHERE thread_id = ? AND queue_id = ? AND state = ?`,
    )
    this.#hasQueuedTurn = this.#db.prepare(`SELECT 1 FROM queued_turns WHERE thread_id = ? LIMIT 1`)
    this.#clearQueuedTurnsStatement = this.#db.prepare(
      `DELETE FROM queued_turns WHERE thread_id = ?`,
    )
    this.#migrate()
    this.#db.exec(LIFECYCLE_INDEXES)
    this.#db.exec(OWNED_THREAD_INDEX)
    this.subagents = new SubagentRunTable(this.#db)
    this.#insertProject = this.#db.prepare(
      `INSERT INTO projects (path, name, pinned, created_at) VALUES (?, ?, 0, ?)
       ON CONFLICT (path) DO NOTHING`,
    )
    this.#findProject = this.#db.prepare(`SELECT * FROM projects WHERE path = ?`)
    this.#insertThread = this.#db.prepare(
      `INSERT INTO threads
        (id, project_path, provider, agent, connection_id, account_id, provider_session_id, title,
          created_at, worktree_path, worktree_branch,
          lifecycle_state, keep_active, unread, last_active_at, ephemeral, parent_thread_id,
          owner_thread_id, continued_from, continue_context_pending, continued_changes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, 0, ?, ?, ?, ?, ?, ?, ?)`,
    )
    this.#listProjects = this.#db.prepare(`SELECT * FROM projects ORDER BY created_at`)
    this.#listProjectThreads = this.#db.prepare(
      `SELECT * FROM threads WHERE project_path = ? AND ephemeral = 0 ORDER BY created_at DESC`,
    )
    this.#listThreads = this.#db.prepare(
      `SELECT * FROM threads WHERE ephemeral = 0 ORDER BY created_at DESC`,
    )
    this.#listSidebarThreads = this.#db.prepare(
      `SELECT t.id, t.project_path, t.provider, t.agent, t.connection_id, t.account_id, t.title,
              t.pinned, t.created_at, t.closed_at,
              t.worktree_branch, t.lifecycle_state, t.lifecycle_at, t.lifecycle_reason, t.wake_at,
              t.keep_active, t.woke_at, t.unread, t.continued_from, t.last_active_at,
              s.model AS settings_model
       FROM threads t LEFT JOIN thread_settings s ON s.thread_id = t.id
       WHERE t.ephemeral = 0 ORDER BY t.created_at DESC`,
    )
    for (let mask = 0; mask < 4; mask += 1) {
      const clauses = ['session_search MATCH ?']
      const threadFilters: string[] = []
      // Build the small eligible-thread set once instead of probing the thread
      // primary key for every FTS match. The visible page still joins metadata.
      if ((mask & 1) !== 0) threadFilters.push('threads.project_path = ?')
      if ((mask & 2) !== 0) threadFilters.push('threads.provider = ?')
      if (threadFilters.length > 0) {
        clauses.push(
          `session_search.thread_id IN (
             SELECT threads.id FROM threads WHERE ${threadFilters.join(' AND ')}
           )`,
        )
      }
      this.#selectSearchSnapshot.set(
        mask,
        this.#db.prepare(
          `SELECT json_group_array(search_rowid) AS search_rowids
           FROM (
             SELECT session_search.rowid AS search_rowid
             FROM session_search
             WHERE ${clauses.join(' AND ')}
             ORDER BY rank, session_search.created_at DESC,
                      session_search.rowid DESC
           )`,
        ),
      )
    }
    this.#readSearchResults = this.#db.prepare(
      `SELECT projects.path AS project_path, projects.name AS project_name,
              threads.id AS thread_id, threads.title AS thread_title,
              threads.provider, session_search.event_seq, session_search.turn_id,
              session_search.created_at,
              CAST(page.key AS INTEGER) + ? + 1 AS position,
              session_search.text
       FROM json_each(?) AS page
       JOIN session_search ON session_search.rowid = CAST(page.value AS INTEGER)
       JOIN threads ON threads.id = session_search.thread_id
       JOIN projects ON projects.path = threads.project_path
       ORDER BY CAST(page.key AS INTEGER)
       `,
    )
    this.#findThread = this.#db.prepare(`SELECT * FROM threads WHERE id = ?`)
    this.#threadHistory = this.#db.prepare(
      `SELECT e.seq, e.payload FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq > ? AND (p.active IS NULL OR p.active = 1) ORDER BY e.seq`,
    )
    this.#threadInboxEvents = this.#db.prepare(
      `SELECT thread_id, payload FROM inbox_events ORDER BY event_seq`,
    )
    this.#queuedThreadIds = this.#db.prepare(
      `SELECT DISTINCT queued_turns.thread_id
       FROM queued_turns
       INNER JOIN threads ON threads.id = queued_turns.thread_id
       WHERE queued_turns.state = 'queued' AND threads.closed_at IS NULL`,
    )
    this.#settleThreadStatement = this.#db.prepare(
      `UPDATE threads SET lifecycle_state = 'settled', lifecycle_at = ?, lifecycle_reason = ?,
       wake_at = NULL, keep_active = 0, woke_at = NULL WHERE id = ? AND closed_at IS NULL`,
    )
    this.#settleInactiveThreadStatement = this.#db.prepare(
      `UPDATE threads SET lifecycle_state = 'settled', lifecycle_at = ?,
       lifecycle_reason = 'inactivity', wake_at = NULL, keep_active = 0, woke_at = NULL
       WHERE id = ? AND closed_at IS NULL AND lifecycle_state = 'active'
       AND ephemeral = 0 AND keep_active = 0 AND last_active_at <= ?`,
    )
    this.#activateThreadStatement = this.#db.prepare(
      `UPDATE threads SET lifecycle_state = 'active', lifecycle_at = NULL,
       lifecycle_reason = NULL, wake_at = NULL,
       woke_at = CASE WHEN lifecycle_state = 'active' THEN woke_at ELSE ? END
       WHERE id = ? RETURNING woke_at, keep_active`,
    )
    this.#wakeSnoozedThreadStatement = this.#db.prepare(
      `UPDATE threads SET lifecycle_state = 'active', lifecycle_at = NULL,
       lifecycle_reason = NULL, wake_at = NULL, woke_at = ?, last_active_at = ?
       WHERE id = ? AND closed_at IS NULL AND lifecycle_state = 'snoozed'
         AND ephemeral = 0 AND wake_at <= ? RETURNING woke_at, keep_active`,
    )
    this.#touchActiveThreadStatement = this.#db.prepare(
      `UPDATE threads SET last_active_at = ?, unread = MAX(unread, ?)
       WHERE id = ? AND closed_at IS NULL`,
    )
    this.#touchThreadStatement = this.#db.prepare(
      `UPDATE threads SET lifecycle_state = 'active', lifecycle_at = NULL,
       lifecycle_reason = NULL, wake_at = NULL,
       woke_at = CASE WHEN lifecycle_state = 'active' THEN woke_at ELSE ? END,
       last_active_at = ?, unread = MAX(unread, ?)
       WHERE id = ? AND closed_at IS NULL RETURNING woke_at, keep_active`,
    )
    this.#dueSnoozedThreadIds = this.#db.prepare(
      `SELECT id FROM threads WHERE closed_at IS NULL AND lifecycle_state = 'snoozed'
       AND ephemeral = 0 AND wake_at <= ? ORDER BY wake_at`,
    )
    this.#nextSnoozedThread = this.#db.prepare(
      `SELECT MIN(wake_at) AS at FROM threads
       WHERE closed_at IS NULL AND lifecycle_state = 'snoozed' AND ephemeral = 0`,
    )
    this.#oldestActiveThread = this.#db.prepare(
      `SELECT MIN(last_active_at) AS at FROM threads
       WHERE closed_at IS NULL AND lifecycle_state = 'active'
         AND ephemeral = 0 AND keep_active = 0`,
    )
    this.#inactiveThreadCandidates = this.#db.prepare(
      `SELECT id, unread FROM threads
       WHERE closed_at IS NULL AND lifecycle_state = 'active'
         AND ephemeral = 0 AND keep_active = 0 AND last_active_at <= ?
       ORDER BY last_active_at`,
    )
    this.#readReplaySnapshotBase = this.#db.prepare(
      `SELECT seq, payload FROM thread_replay_snapshots WHERE thread_id = ?`,
    )
    this.#readTailReplaySnapshot = this.#db.prepare(
      `SELECT snapshot.seq, snapshot.payload
       FROM thread_replay_snapshots AS snapshot
       WHERE snapshot.thread_id = ?
         AND snapshot.seq = COALESCE(
           (SELECT MAX(events.seq) FROM events WHERE events.thread_id = snapshot.thread_id),
           0
         )`,
    )
    // REPLACE assigns a new rowid, so rowid order is write recency.
    this.#writeReplaySnapshot = this.#db.prepare(
      `INSERT OR REPLACE INTO thread_replay_snapshots (thread_id, seq, payload) VALUES (?, ?, ?)`,
    )
    this.#pruneReplaySnapshots = this.#db.prepare(
      `DELETE FROM thread_replay_snapshots
       WHERE rowid <= (
         SELECT rowid FROM thread_replay_snapshots ORDER BY rowid DESC LIMIT 1 OFFSET ?
       )`,
    )
    this.#deleteReplaySnapshot = this.#db.prepare(
      `DELETE FROM thread_replay_snapshots WHERE thread_id = ?`,
    )
    this.#lastSequence = this.#db.prepare(`SELECT MAX(seq) AS seq FROM events WHERE thread_id = ?`)
    this.#purgeEphemeralThreads()
    // What is still ephemeral now belongs to a sub-agent, and stays out of search.
    for (const { id } of sqliteRows<{ id: string }>(
      this.#db.prepare(`SELECT id FROM threads WHERE ephemeral = 1`),
    ))
      this.#ephemeralThreads.add(id)
    this.#recoverQueuedTurnClaims()
    const completedMigrations = new Set(
      sqliteRows<MigrationRow>(this.#db.prepare(`SELECT name FROM schema_migrations`)).map(
        ({ name }) => name,
      ),
    )
    const rebuild: DerivedIndexRebuild = {
      search: !completedMigrations.has(SEARCH_INDEX_VERSION),
      usage: !completedMigrations.has(USAGE_INDEX_VERSION),
      inbox: !completedMigrations.has(INBOX_INDEX_VERSION),
      userSubmission: !completedMigrations.has(USER_SUBMISSION_INDEX_VERSION),
      turnDiff: !completedMigrations.has(TURN_DIFF_INDEX_VERSION),
      recovery: !completedMigrations.has(RECOVERY_STATE_VERSION),
    }
    if (Object.values(rebuild).some(Boolean)) this.#rebuildDerivedIndexes(rebuild)
    if (!completedMigrations.has(CHRONOLOGICAL_REPLAY_SNAPSHOTS_VERSION)) {
      this.#transaction(() => {
        this.#db.exec('DELETE FROM thread_replay_snapshots')
        this.#db
          .prepare('INSERT INTO schema_migrations (name) VALUES (?)')
          .run(CHRONOLOGICAL_REPLAY_SNAPSHOTS_VERSION)
      })
    }
    if (!completedMigrations.has(BOUNDED_REPLAY_SNAPSHOTS_VERSION)) {
      this.#transaction(() => {
        this.#db.exec(
          `DELETE FROM thread_replay_snapshots
           WHERE thread_id IN (SELECT id FROM threads WHERE closed_at IS NOT NULL)`,
        )
        this.#pruneReplaySnapshots.run(REPLAY_SNAPSHOT_DISK_LIMIT)
        this.#db
          .prepare(`INSERT OR REPLACE INTO schema_migrations (name) VALUES (?)`)
          .run(BOUNDED_REPLAY_SNAPSHOTS_VERSION)
      })
    }
    this.#checkHistoryIndexWatermark()
  }

  /**
   * A thread written by a build without the history index has rows the index
   * never saw. Rows above the recorded watermark name those threads; they lose
   * their complete mark and are indexed again from the log on their next open.
   */
  #checkHistoryIndexWatermark(): void {
    const recorded = sqliteRow<StringValueRow>(
      this.#readAppSetting,
      HISTORY_INDEX_THROUGH_SETTING,
    )?.value
    const through = recorded === undefined ? Number.NaN : Number(recorded)
    const last = this.#lastEventSeq()
    if (through === last) return
    this.#transaction(() => {
      if (!Number.isSafeInteger(through)) {
        this.#db.prepare(`DELETE FROM history_keys WHERE key = ?`).run(HISTORY_INDEX_COMPLETE_KEY)
      } else if (last > through) {
        this.#db
          .prepare(
            `DELETE FROM history_keys WHERE key = ? AND thread_id IN
               (SELECT DISTINCT thread_id FROM events WHERE seq > ?)`,
          )
          .run(HISTORY_INDEX_COMPLETE_KEY, through)
      }
      this.#writeAppSetting.run(HISTORY_INDEX_THROUGH_SETTING, String(last))
    })
  }

  #lastEventSeq(): number {
    const row = sqliteRow<MaxSequenceRow>(this.#db.prepare(`SELECT MAX(seq) AS seq FROM events`))
    return row?.seq == null ? 0 : Number(row.seq)
  }

  /** Bring a database written by an older build up to the current shape. */
  #migrate(): void {
    const columnsByTable = new Map<string, Set<string>>()
    for (const { table, column, definition } of ADDED_COLUMNS) {
      let columns = columnsByTable.get(table)
      if (!columns) {
        columns = new Set(
          sqliteRows<ColumnRow>(this.#db.prepare(`PRAGMA table_info(${table})`)).map(
            (row) => row.name,
          ),
        )
        columnsByTable.set(table, columns)
      }
      if (columns.has(column)) continue
      this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
      columns.add(column)
    }
    this.#db.exec(`UPDATE threads SET last_active_at = created_at WHERE last_active_at = 0`)
  }

  /**
   * Side chats intentionally do not survive an app restart or a crashed
   * renderer. Sub-agent chats do: their owner's transcript points at them.
   */
  #purgeEphemeralThreads(): void {
    const exists = this.#db
      .prepare(`SELECT 1 FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL LIMIT 1`)
      .get()
    if (!exists) return
    this.#transaction(() => {
      this.#db.exec(`
        DELETE FROM session_search
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM events
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM checkpoints
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM restore_undos
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM diff_decisions
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM design_runs
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM history_keys
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM history_state_events
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL;
      `)
    })
  }

  close(): void {
    this.#closed = true
    this.#searchSnapshots.clear()
    try {
      // Every row so far was indexed as it landed. A failed write only costs
      // the next start a rebuild of recently written threads.
      this.#writeAppSetting.run(HISTORY_INDEX_THROUGH_SETTING, String(this.#lastEventSeq()))
    } catch {}
    this.#db.close()
  }

  #loadSearchResultKey(): Buffer {
    this.#db
      .prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)`)
      .run(SEARCH_RESULT_KEY_SETTING, randomBytes(32).toString('base64url'))
    const row = requiredSqliteRow<StringValueRow>(this.#readAppSetting, SEARCH_RESULT_KEY_SETTING)
    const key = Buffer.from(row.value, 'base64url')
    if (key.length !== 32) throw new Error('Search result identity key is invalid.')
    return key
  }

  // ---- projects ----------------------------------------------------------

  addProject(projectPath: string, name?: string): StoredProject {
    const retained = this.#projectCache.get(projectPath)
    if (retained) return retained
    const project: StoredProject = {
      path: projectPath,
      name: name ?? path.basename(projectPath),
      pinned: false,
      createdAt: Date.now(),
    }
    // Adding a project twice is a normal thing for a user to do; it must not
    // wipe the name they gave it.
    const inserted = this.#insertProject.run(project.path, project.name, project.createdAt)
    if (Number(inserted.changes) > 0) {
      this.#projectsCache = undefined
      this.#projectCache.set(projectPath, project)
      return project
    }
    return this.project(projectPath) ?? project
  }

  setPinned(projectPath: string, pinned: boolean): void {
    this.#db
      .prepare(`UPDATE projects SET pinned = ? WHERE path = ?`)
      .run(pinned ? 1 : 0, projectPath)
    this.#projectsCache = undefined
    const retained = this.#projectCache.get(projectPath)
    if (retained) this.#projectCache.set(projectPath, { ...retained, pinned })
  }

  project(projectPath: string): StoredProject | undefined {
    const retained = this.#projectCache.get(projectPath)
    if (retained) return retained
    const row = sqliteRow<ProjectRow>(this.#findProject, projectPath)
    const project = row ? toProject(row) : undefined
    if (project) this.#projectCache.set(projectPath, project)
    return project
  }

  projects(): StoredProject[] {
    if (!this.#projectsCache) {
      this.#projectsCache = sqliteRows<ProjectRow>(this.#listProjects).map(toProject)
      for (const project of this.#projectsCache) this.#projectCache.set(project.path, project)
    }
    return this.#projectsCache
  }

  renameProject(projectPath: string, name: string): void {
    this.#db.prepare(`UPDATE projects SET name = ? WHERE path = ?`).run(name, projectPath)
    this.#projectsCache = undefined
    const retained = this.#projectCache.get(projectPath)
    if (retained) this.#projectCache.set(projectPath, { ...retained, name })
  }

  /** Hides the project from the sidebar. Re-adding it restores its chat history. */
  removeProject(projectPath: string): void {
    this.#db.prepare(`DELETE FROM projects WHERE path = ?`).run(projectPath)
    this.#projectsCache = undefined
    this.#projectCache.delete(projectPath)
  }

  // ---- threads -----------------------------------------------------------

  addThread(
    thread: Omit<
      StoredThread,
      'createdAt' | 'pinned' | 'lifecycle' | 'unread' | 'lastActiveAt' | 'ephemeral'
    > & {
      createdAt?: number
      ephemeral?: boolean
    },
  ): StoredThread {
    const stored = { ...thread, createdAt: thread.createdAt ?? Date.now() }
    const ephemeral = thread.ephemeral ?? false
    const lifecycle = { state: 'active', keepActive: false } as const
    this.#insertThread.run(
      stored.id,
      stored.projectPath,
      stored.provider,
      stored.agent ?? null,
      stored.connectionId ?? null,
      stored.accountId ?? null,
      stored.providerSessionId ?? null,
      stored.title,
      stored.createdAt,
      stored.worktreePath ?? null,
      stored.worktreeBranch ?? null,
      stored.createdAt,
      ephemeral ? 1 : 0,
      stored.parentThreadId ?? null,
      stored.ownerThreadId ?? null,
      stored.continuedFrom ?? null,
      // The earlier conversation goes with the first prompt; see threadNeedsContinueContext.
      stored.continuedFrom === undefined ? 0 : 1,
      stored.continuedChanges ?? null,
    )
    // A new thread's index covers every row it will ever have.
    if (!this.#threadHasEvents.get(stored.id)) {
      this.#markHistoryIndexed.run(stored.id, HISTORY_INDEX_COMPLETE_KEY)
    }
    if (ephemeral) this.#ephemeralThreads.add(stored.id)
    this.#invalidateSidebarThreads()
    const result = {
      ...stored,
      pinned: false,
      lifecycle,
      unread: false,
      lastActiveAt: stored.createdAt,
      ephemeral,
    }
    this.#cacheThread(stored.id, result)
    return result
  }

  /**
   * Every worktree we ever created and have not forgotten.
   *
   * Read at startup: a crash leaves directories behind that nobody remembers,
   * and the record here is the only thing that knows they exist.
   */
  worktrees(): Array<{ threadId: string; path: string; branch: string; repoPath: string }> {
    return sqliteRows<WorktreeRow>(
      this.#db.prepare(
        `SELECT id, project_path, worktree_path, worktree_branch FROM threads
                WHERE worktree_path IS NOT NULL AND ephemeral = 0`,
      ),
    ).map((row) => {
      return {
        threadId: row.id,
        path: row.worktree_path,
        branch: row.worktree_branch,
        repoPath: row.project_path,
      }
    })
  }

  addProviderThread(
    id: string,
    provider: ProviderId,
    session: ProviderHistorySession,
    projectPath = session.workspacePath,
  ): void {
    const thread = this.addThread({
      id,
      provider,
      providerSessionId: session.id,
      projectPath,
      title: session.title || 'Untitled chat',
      createdAt: session.createdAt,
    })
    const closedAt = session.archived ? session.updatedAt : undefined
    this.#db
      .prepare('UPDATE threads SET closed_at = ?, last_active_at = ? WHERE id = ?')
      .run(closedAt ?? null, session.updatedAt, id)
    this.#cacheThread(id, { ...thread, closedAt, lastActiveAt: session.updatedAt })
  }

  forgetWorktree(threadId: string): void {
    this.#db
      .prepare(`UPDATE threads SET worktree_path = NULL, worktree_branch = NULL WHERE id = ?`)
      .run(threadId)
    this.#updateCachedThread(threadId, (thread) => {
      if (thread.worktreePath === undefined && thread.worktreeBranch === undefined) return thread
      const { worktreePath: _worktreePath, worktreeBranch: _worktreeBranch, ...updated } = thread
      return updated
    })
    this.#updateSidebarThread(threadId, (thread) => {
      if (thread.worktreeBranch === undefined) return thread
      const { worktreeBranch: _worktreeBranch, ...updated } = thread
      return updated
    })
  }

  thread(id: string): StoredThread | undefined {
    const cached = this.#threadCache.get(id)
    if (cached !== undefined) return cached ?? undefined
    const row = sqliteRow<ThreadRow>(this.#findThread, id)
    const thread = row ? toThread(row) : undefined
    this.#cacheThread(id, thread)
    return thread
  }

  /** Newest first — the rail shows recent work at the top. */
  threads(projectPath?: string): StoredThread[] {
    const rows = projectPath
      ? sqliteRows<ThreadRow>(this.#listProjectThreads, projectPath)
      : sqliteRows<ThreadRow>(this.#listThreads)
    const threads: StoredThread[] = []
    for (const row of rows) {
      const thread = toThread(row)
      if (thread !== undefined) threads.push(thread)
    }
    return threads
  }

  /** Compact metadata for the sidebar's all-thread refresh. */
  sidebarThreads(): StoredSidebarThread[] {
    if (!this.#sidebarThreadsCache) {
      const threads: StoredSidebarThread[] = []
      for (const row of sqliteRows<SidebarThreadRow>(this.#listSidebarThreads)) {
        const thread = toSidebarThread(row)
        if (thread !== undefined) threads.push(thread)
      }
      this.#sidebarThreadsCache = threads
      this.#sidebarThreadIndexes = new Map(threads.map((thread, index) => [thread.id, index]))
    }
    this.#flushPendingSidebarThreads()
    return this.#sidebarThreadsCache
  }

  batchSidebarThreadUpdates<T>(operation: () => T): T {
    this.#sidebarThreadUpdateBatchDepth += 1
    try {
      return operation()
    } finally {
      this.#sidebarThreadUpdateBatchDepth -= 1
      if (this.#sidebarThreadUpdateBatchDepth === 0) this.#flushPendingSidebarThreads()
    }
  }

  batchLifecycleUpdates<T>(operation: () => T): T {
    return this.batchSidebarThreadUpdates(() => {
      try {
        return this.#transaction(operation)
      } catch (error) {
        this.#threadCache.clear()
        this.#projectCache.clear()
        this.#projectsCache = undefined
        this.#invalidateSidebarThreads()
        throw error
      }
    })
  }

  /** Any rename, the user's own included, settles the title; see `setProvisionalTitle`. */
  renameThread(id: string, title: string): void {
    this.#db
      .prepare(`UPDATE threads SET title = ?, provisional_title = NULL WHERE id = ?`)
      .run(title, id)
    this.#updateCachedThread(id, (thread) =>
      thread.title === title ? thread : { ...thread, title },
    )
    this.#updateSidebarThread(id, (thread) =>
      thread.title === title ? thread : { ...thread, title },
    )
  }

  /**
   * Mark `title`, taken from the chat's first prompt, as standing in until the
   * provider names the chat. Recovery metadata: kept out of the cached thread.
   */
  setProvisionalTitle(id: string, title: string): void {
    this.#db.prepare(`UPDATE threads SET provisional_title = ? WHERE id = ?`).run(title, id)
  }

  /** The stand-in title, while the chat still has it. */
  provisionalTitle(id: string): string | undefined {
    return sqliteRow<StringValueRow>(
      this.#db.prepare(
        `SELECT provisional_title AS value FROM threads WHERE id = ? AND provisional_title = title`,
      ),
      id,
    )?.value
  }

  setThreadPinned(id: string, pinned: boolean): void {
    this.#db.prepare(`UPDATE threads SET pinned = ? WHERE id = ?`).run(pinned ? 1 : 0, id)
    this.#updateCachedThread(id, (thread) =>
      thread.pinned === pinned ? thread : { ...thread, pinned },
    )
    this.#updateSidebarThread(id, (thread) =>
      thread.pinned === pinned ? thread : { ...thread, pinned },
    )
  }

  /** Persist the provider's opaque resume identity as thread recovery metadata. */
  setProviderSessionId(id: string, providerSessionId: string): void {
    if (!providerSessionId) throw new Error('provider session id cannot be empty')
    this.#updateThread(
      id,
      `UPDATE threads SET provider_session_id = ? WHERE id = ?`,
      (thread) =>
        thread.providerSessionId === providerSessionId ? thread : { ...thread, providerSessionId },
      providerSessionId,
    )
  }

  providerHistories(): Array<{
    provider: ProviderId
    threadId: string
    session: ProviderHistorySession
    loadedRevision: string | null
  }> {
    return sqliteRows<{
      provider: string
      thread_id: string
      metadata: string
      loaded_revision: string | null
    }>(this.#db.prepare('SELECT * FROM provider_history')).flatMap((row) => {
      const provider = toProviderId(row.provider)
      if (!provider) return []
      return [
        {
          provider,
          threadId: row.thread_id,
          session: JSON.parse(row.metadata) as ProviderHistorySession,
          loadedRevision: row.loaded_revision,
        },
      ]
    })
  }

  /**
   * Include temporary tasks so provider discovery cannot publish their internal prompts.
   * An imported chat that moved to another provider runs a session of its own
   * since, so it counts as native too.
   */
  nativeProviderThreads(provider: ProviderId): StoredThread[] {
    return sqliteRows<ThreadRow>(
      this.#db.prepare(
        `SELECT * FROM threads WHERE provider = ? AND (id NOT LIKE 'external:%'
           OR id IN (SELECT thread_id FROM left_provider_sessions))`,
      ),
      provider,
    ).flatMap((row) => {
      const thread = toThread(row)
      return thread ? [thread] : []
    })
  }

  /** Whether a client whose cursor is `seq` may still show events a restore removed. */
  historyRewrittenAfter(threadId: string, seq: number): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM threads
           WHERE id = ? AND history_rewrite_after < ? AND history_rewrite_through >= ?`,
        )
        .get(threadId, seq, seq) !== undefined
    )
  }

  providerHistoryChangedAfter(threadId: string, seq: number): boolean {
    return (
      this.#db
        .prepare(
          'SELECT 1 FROM provider_history_events WHERE thread_id = ? AND event_seq > ? LIMIT 1',
        )
        .get(threadId, seq) !== undefined
    )
  }

  saveProviderHistory(
    provider: ProviderId,
    threadId: string,
    session: ProviderHistorySession,
  ): void {
    this.#db
      .prepare(
        `INSERT INTO provider_history (provider, session_id, thread_id, metadata)
      VALUES (?, ?, ?, ?) ON CONFLICT(provider, session_id) DO UPDATE SET
        metadata = excluded.metadata,
        loaded_revision = CASE WHEN provider_history.thread_id = excluded.thread_id
          THEN provider_history.loaded_revision ELSE NULL END,
        thread_id = excluded.thread_id`,
      )
      .run(provider, session.id, threadId, JSON.stringify(session))
    const thread = this.thread(threadId)
    if (thread && Number.isFinite(session.updatedAt) && session.updatedAt > thread.lastActiveAt) {
      this.#db
        .prepare('UPDATE threads SET last_active_at = ? WHERE id = ?')
        .run(session.updatedAt, threadId)
      this.#updateCachedThread(threadId, (current) => ({
        ...current,
        lastActiveAt: session.updatedAt,
      }))
      this.#updateSidebarThread(threadId, (current) => ({
        ...current,
        lastActiveAt: session.updatedAt,
      }))
    }
  }

  /**
   * Saves a provider session as the thread's only history row. A Side chat's
   * tombstone is keyed by its TasteCode id until the provider reports its own
   * session id, and `thread_id` is unique, so the new key replaces the old row.
   */
  replaceProviderHistory(
    provider: ProviderId,
    threadId: string,
    session: ProviderHistorySession,
  ): void {
    this.#transaction(() => {
      this.#db
        .prepare(
          `DELETE FROM provider_history
           WHERE thread_id = ? AND NOT (provider = ? AND session_id = ?)`,
        )
        .run(threadId, provider, session.id)
      this.saveProviderHistory(provider, threadId, session)
    })
  }

  /** What `provider`'s history source last listed per transcript; see ProviderHistoryListOptions. */
  providerHistoryMetadata(provider: ProviderId): Map<string, ProviderHistoryListing> {
    const listings = new Map<string, ProviderHistoryListing>()
    for (const row of sqliteRows<{ locator: string; revision: string; session: string | null }>(
      this.#db.prepare(
        'SELECT locator, revision, session FROM provider_history_metadata WHERE provider = ?',
      ),
      provider,
    )) {
      try {
        const session =
          row.session === null ? null : (JSON.parse(row.session) as ProviderHistorySession)
        listings.set(row.locator, { revision: row.revision, session })
      } catch {
        // A damaged row only costs one read of its transcript.
      }
    }
    return listings
  }

  /** Records new listings and drops those of transcripts a full listing no longer named. */
  saveProviderHistoryMetadata(
    provider: ProviderId,
    remembered: ReadonlyMap<string, ProviderHistoryListing>,
    forgotten: Iterable<string>,
  ): void {
    this.#transaction(() => {
      const save = this.#db.prepare(
        `INSERT INTO provider_history_metadata (provider, locator, revision, session)
         VALUES (?, ?, ?, ?) ON CONFLICT (provider, locator) DO UPDATE SET
           revision = excluded.revision, session = excluded.session`,
      )
      for (const [locator, { revision, session }] of remembered)
        save.run(provider, locator, revision, session === null ? null : JSON.stringify(session))
      const forget = this.#db.prepare(
        'DELETE FROM provider_history_metadata WHERE provider = ? AND locator = ?',
      )
      for (const locator of forgotten) forget.run(provider, locator)
    })
  }

  /** Only locally recorded events, used to identify provider echoes of our own turns. */
  localHistory(threadId: string): Array<{ seq: number; event: DomainEvent }> {
    return sqliteRows<HistoryRow>(
      this.#db.prepare(`SELECT e.seq, e.payload FROM events e
      LEFT JOIN provider_history_events p ON p.event_seq = e.seq
      WHERE e.thread_id = ? AND p.event_seq IS NULL ORDER BY e.seq`),
      threadId,
    ).flatMap((row) => {
      const event = parseDomainEvent(row.payload, `local history for thread ${threadId}`)
      return event === undefined ? [] : [{ seq: Number(row.seq), event }]
    })
  }

  /** Whether the chat ran on another provider session before. */
  #hasMoved(threadId: string): boolean {
    return this.#db.prepare(`${MOVED_CHATS} AND id = ?`).get(threadId) !== undefined
  }

  /**
   * Gives chats back the turns that moving to another provider hid, once: in builds up to 0.5.1
   * the first read of the new session took everything out that was imported before the move.
   * Works in steps of a few milliseconds with a `pause` after each, and calls `returned` for each
   * chat that shows more now. A quit in between leaves the rest to the next start.
   */
  async returnHiddenImports(
    returned: (threadId: string) => void,
    pause: Pause = oneTurn,
  ): Promise<void> {
    return this.#cleaningUp(() => this.#returnEveryHiddenImport(returned, pause))
  }

  async #returnEveryHiddenImport(
    returned: (threadId: string) => void,
    pause: Pause,
  ): Promise<void> {
    const tell = () => {
      for (const id of this.#returnedImports) {
        this.#returnedImports.delete(id)
        returned(id)
      }
    }
    for (const threadId of this.#unsearchedMoves()) {
      try {
        while (!this.#closed && this.#searchHiddenImports(threadId)) await pause()
      } catch (error) {
        console.error(`[store] hidden turns of chat ${threadId} were not returned`, error)
      }
      if (this.#closed) return
      tell()
    }
    // A chat that was opened first is done already.
    tell()
  }

  #unsearchedMoves(): Set<string> {
    if (this.#unsearchedMovesCache) return this.#unsearchedMovesCache
    const saved = sqliteRow<StringValueRow>(this.#readAppSetting, UNSEARCHED_MOVES_SETTING)?.value
    const moves = new Set(
      saved === undefined
        ? sqliteRows<{ id: string }>(this.#db.prepare(MOVED_CHATS)).map(({ id }) => id)
        : z.array(z.string()).parse(JSON.parse(saved)),
    )
    if (saved === undefined) this.#saveUnsearchedMoves(moves)
    return (this.#unsearchedMovesCache = moves)
  }

  #saveUnsearchedMoves(moves: ReadonlySet<string>): void {
    this.#writeAppSetting.run(UNSEARCHED_MOVES_SETTING, JSON.stringify([...moves]))
  }

  /** One step of a chat's search; false once it is done. */
  #searchHiddenImports(threadId: string): boolean {
    if (!this.#unsearchedMoves().has(threadId)) return false
    let run = this.#hiddenImportRuns.get(threadId)
    if (!run) this.#hiddenImportRuns.set(threadId, (run = this.#hiddenImportSteps(threadId)))
    try {
      if (!run.next().done) return true
    } catch (error) {
      this.#hiddenImportRuns.delete(threadId)
      throw error
    }
    this.#hiddenImportRuns.delete(threadId)
    return false
  }

  /**
   * Ends the chat's search before anything changes the rows it goes by. Returns whether the
   * chat shows more now.
   */
  #finishHiddenImports(threadId: string): boolean {
    if (!this.#unsearchedMoves().has(threadId)) return false
    while (this.#searchHiddenImports(threadId));
    return this.#returnedImports.has(threadId)
  }

  *#hiddenImportSteps(threadId: string): Generator<void, void> {
    const found = new HiddenImports()
    const page = this.#db.prepare(
      `SELECT p.event_seq, p.event_key, p.active,
              CASE WHEN p.event_key = '${READ_START_KEY}' THEN
                (SELECT json_extract(CASE WHEN json_valid(payload) THEN payload END,
                                     '$.thread.provider')
                 FROM events WHERE seq = p.event_seq) END AS provider
       FROM provider_history_events p
       WHERE p.thread_id = ? AND p.event_seq < ? AND p.event_key <> '${REPLACED_IMPORT_KEY}'
       ORDER BY p.event_seq DESC LIMIT ?`,
    )
    for (let before = Number.MAX_SAFE_INTEGER; ;) {
      const rows = sqliteRows<{
        event_seq: SqliteInteger
        event_key: string
        active: SqliteInteger
        provider: string | null
      }>(page, threadId, before, IMPORT_PAGE_ROWS)
      for (const row of rows)
        found.add({
          seq: Number(row.event_seq),
          key: row.event_key,
          active: Number(row.active) === 1,
          provider: row.provider ?? undefined,
        })
      if (rows.length < IMPORT_PAGE_ROWS) break
      before = Number(rows.at(-1)!.event_seq)
      yield
    }
    // First, so that a search cut short cannot take an older version of an entry for the newest
    // once that one is no longer among the imported rows.
    const mark = this.#db.prepare(
      `UPDATE provider_history_events SET event_key = '${REPLACED_IMPORT_KEY}'
       WHERE thread_id = ? AND event_seq = ? AND active = 0`,
    )
    yield* this.#inSteps(found.replaced, (seq) => mark.run(threadId, seq))
    yield* this.#inSteps(
      found.hidden,
      (seq) => this.#returnImport(threadId, seq),
      () => this.#announceReturnedImports(threadId),
    )
    const moves = new Set(this.#unsearchedMoves())
    moves.delete(threadId)
    this.#saveUnsearchedMoves(moves)
    this.#unsearchedMovesCache = moves
  }

  /** Works through the rows in transactions of a few milliseconds; `end` closes the last one. */
  *#inSteps(
    seqs: readonly number[],
    work: (seq: number) => void,
    end?: () => void,
  ): Generator<void, void> {
    for (let at = 0; at < seqs.length;) {
      this.#transaction(() => {
        const began = performance.now()
        do work(seqs[at++]!)
        while (at < seqs.length && performance.now() - began < STEP_MS)
        if (at === seqs.length) end?.()
      })
      yield
    }
  }

  /** Makes a hidden row the chat's own, as a move does now, and finds it again in every index. */
  #returnImport(threadId: string, seq: number): void {
    const unlinked = this.#db
      .prepare(
        'DELETE FROM provider_history_events WHERE thread_id = ? AND event_seq = ? AND active = 0',
      )
      .run(threadId, seq)
    const row = sqliteRow<EventRow>(
      this.#db.prepare('SELECT seq, thread_id, at, payload FROM events WHERE seq = ?'),
      seq,
    )
    if (Number(unlinked.changes) === 0 || !row) return
    this.#returnedImports.add(threadId)
    const event = parseDomainEvent(row.payload, `returned history for thread ${threadId}`)
    if (!event) return
    const at = Number(row.at)
    this.#indexHistory(seq, threadId, event)
    this.#db.prepare('DELETE FROM session_search WHERE rowid = ?').run(seq)
    this.#indexEvent(seq, threadId, at, event)
    if (event.type === 'usage.updated') this.#indexUsageEvent(seq, threadId, at, row.payload)
    const userSubmissionId = userSubmissionItemId(event)
    if (userSubmissionId) this.#indexUserSubmission(seq, threadId, userSubmissionId)
    if (event.type === 'diff.updated') this.#indexTurnDiff(seq, threadId, event.turnId)
  }

  /**
   * Drops the saved replay without the returned turns, and tells windows that show it: they
   * reload a chat whose newest imported row is newer than what they have, so the beginning of the
   * last read is stored once more.
   */
  #announceReturnedImports(threadId: string): void {
    this.#searchRevision += 1
    this.#deleteReplaySnapshot.run(threadId)
    this.#deleteCachedReplaySnapshot(threadId)
    const start = sqliteRow<EventRow>(
      this.#db.prepare(
        `SELECT e.seq, e.thread_id, e.at, e.payload
         FROM provider_history_events p JOIN events e ON e.seq = p.event_seq
         WHERE p.thread_id = ? AND p.event_key = '${READ_START_KEY}'
         ORDER BY p.active DESC, p.event_seq DESC LIMIT 1`,
      ),
      threadId,
    )
    const event = start && parseDomainEvent(start.payload, `last read of thread ${threadId}`)
    if (!event) return
    this.#db
      .prepare(
        'UPDATE provider_history_events SET active = 0 WHERE thread_id = ? AND event_seq = ?',
      )
      .run(threadId, start.seq)
    const seq = this.#appendEventPayload(threadId, event, Number(start.at), start.payload)
    this.#db
      .prepare(
        'INSERT INTO provider_history_events (thread_id, event_key, event_seq) VALUES (?, ?, ?)',
      )
      .run(threadId, READ_START_KEY, seq)
  }

  /**
   * Whether the chat holds rows of a session it left that count as read from the one it runs on
   * now, whose first read this is, and that one does not hold them. Two moves leave it so: one
   * made by a build up to 0.5.1, and one that carried the session on as a copy when the copy
   * only names the turns before it, as a Codex fork does. A copy that does hold them brings
   * every prompt along.
   */
  #lacksEarlierImports(
    threadId: string,
    entries: ReadonlyArray<{ key: string; event: DomainEvent }>,
  ): boolean {
    const unread = this.#db
      .prepare('SELECT 1 FROM provider_history WHERE thread_id = ? AND loaded_revision IS NULL')
      .get(threadId)
    if (!unread || !this.#hasMoved(threadId)) return false
    const prompts = new Set(entries.map(({ event }) => promptText(event)))
    let earlier = 0
    for (const row of this.#db
      .prepare(
        `SELECT e.payload FROM provider_history_events p JOIN events e ON e.seq = p.event_seq
         WHERE p.thread_id = ? AND p.active = 1`,
      )
      .iterate(threadId) as Iterable<{ payload: string }>) {
      const event = parseDomainEvent(row.payload, `imported history for thread ${threadId}`)
      const prompt = event && promptText(event)
      if (prompt === undefined) continue
      if (!prompts.has(prompt)) return true
      earlier += 1
    }
    return earlier === 0
  }

  /** Keep stable log positions so imported updates cannot invalidate local checkpoints. */
  mergeProviderHistory(
    threadId: string,
    revision: string,
    entries: Array<{ key: string; event: DomainEvent }>,
  ): boolean {
    const returned = this.#finishHiddenImports(threadId)
    // Those rows are the chat's own; taken for the new session's, this read would retire them.
    if (this.#lacksEarlierImports(threadId, entries))
      this.#db
        .prepare('DELETE FROM provider_history_events WHERE thread_id = ? AND active = 1')
        .run(threadId)
    // The chat's current entries by key, oldest first. Their payloads stay on disk and are
    // compared one at a time: reading every row of the chat at once, replaced ones included,
    // took 3.9 GB for a chat whose saved session had been read twenty times.
    const current = new Map<string, number[]>()
    for (const row of this.#db
      .prepare(
        `SELECT event_key, event_seq FROM provider_history_events
         WHERE thread_id = ? AND active = 1 ORDER BY event_seq`,
      )
      .iterate(threadId) as Iterable<{ event_key: string; event_seq: SqliteInteger }>) {
      const seqs = current.get(row.event_key)
      if (seqs) seqs.push(Number(row.event_seq))
      else current.set(row.event_key, [Number(row.event_seq)])
    }
    const link = this.#db.prepare(
      'INSERT INTO provider_history_events (thread_id, event_key, event_seq) VALUES (?, ?, ?)',
    )
    const samePayload = this.#db.prepare('SELECT 1 FROM events WHERE seq = ? AND payload = ?')
    let changed = returned
    this.#deleting(() => {
      const kept = new Set(entries.map(({ key }) => key))
      const replaced: number[] = []
      for (const [key, seqs] of current) {
        if (kept.has(key)) continue
        replaced.push(...seqs)
        current.delete(key)
      }
      const removed = replaced.length > 0
      if (removed) changed = true
      // After a restore the local log holds, or deliberately dropped, everything
      // the provider saved until then; only what the provider saves later is new.
      const restoredAt = sqliteRow<{ restored_at: SqliteInteger | null }>(
        this.#db.prepare('SELECT restored_at FROM threads WHERE id = ?'),
        threadId,
      )?.restored_at
      let turnAt = this.thread(threadId)?.createdAt ?? 0
      for (const { key, event } of entries) {
        const payload = JSON.stringify(event)
        const seqs = current.get(key)
        if (event.type === 'turn.started') turnAt = event.turn.createdAt
        if (
          !(removed && event.type === 'thread.started') &&
          ((seqs !== undefined && samePayload.get(seqs.at(-1)!, payload) !== undefined) ||
            (restoredAt != null && turnAt <= Number(restoredAt)))
        )
          continue
        // A database can hold two current rows for one key; a change replaces both.
        if (seqs) replaced.push(...seqs)
        const at =
          event.type === 'item.completed' || event.type === 'item.started'
            ? event.item.createdAt
            : event.type === 'turn.started'
              ? event.turn.createdAt
              : turnAt
        const seq = this.#appendEventPayload(threadId, event, at, payload)
        link.run(threadId, key, seq)
        current.set(key, [seq])
        changed = true
      }
      this.#db
        .prepare('UPDATE provider_history SET loaded_revision = ? WHERE thread_id = ?')
        .run(revision, threadId)
      if (changed) {
        this.#deleteImportedEvents(threadId, replaced)
        this.#searchRevision += 1
        this.#deleteReplaySnapshot.run(threadId)
        this.#deleteCachedReplaySnapshot(threadId)
        this.#rebuildThreadInboxState(threadId)
        this.#rebuildThreadRecoveryState(threadId)
      }
    })
    return changed
  }

  /**
   * A transaction that deletes events with `#deleteImportedEvents`. SQLite looks for each deleted
   * event in every column that names events and reads a whole table for the four without an index,
   * so that check rests: the delete names the rows itself. It cannot change inside a transaction.
   */
  #deleting(work: () => void): void {
    this.#db.exec('PRAGMA foreign_keys = OFF')
    try {
      this.#transaction(work)
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON')
    }
  }

  /**
   * Removes imported rows of a chat that a later read replaced, with everything built from them.
   * Sequence numbers are never reused, and every read that replaces entries appends a row, so a
   * client's cursor still tells that the chat changed after it. The recovery state never names a
   * replaced row: each read that replaces one builds that state again without it.
   */
  #deleteImportedEvents(threadId: string, seqs: readonly number[]): void {
    if (seqs.length === 0) return
    const list = JSON.stringify(seqs)
    const named = '(SELECT value FROM json_each(?))'
    this.#db.prepare(`DELETE FROM session_search WHERE rowid IN ${named}`).run(list)
    this.#db
      .prepare(
        `DELETE FROM history_state_events WHERE (thread_id, type, seq) IN
           (SELECT ?, type.value, seq.value FROM json_each(?) type, json_each(?) seq)`,
      )
      .run(threadId, JSON.stringify([...HISTORY_STATE_EVENT_TYPES]), list)
    this.#db
      .prepare(`DELETE FROM user_submission_items WHERE thread_id = ? AND event_seq IN ${named}`)
      .run(threadId, list)
    for (const table of EVENT_SEQ_TABLES)
      this.#db.prepare(`DELETE FROM ${table} WHERE event_seq IN ${named}`).run(list)
    this.#db.prepare(`DELETE FROM events WHERE seq IN ${named}`).run(list)
  }

  /**
   * Builds up to 0.5.1 kept every imported row a later read replaced, marked inactive; one Codex
   * chat held 2.4 GB of them. Removes them in steps of a few milliseconds with a `pause` after
   * each, so that an answer is not held up; a start goes on where a quit stopped. Returns how
   * many went. In a chat that moved, only rows known to be replaced go: turns the move hid are
   * marked the same way, see `returnHiddenImports`.
   */
  async removeReplacedImports(pause: Pause = oneTurn): Promise<number> {
    return this.#cleaningUp(() => this.#removeEveryReplacedImport(pause))
  }

  async #removeEveryReplacedImport(pause: Pause): Promise<number> {
    const moved = new Set(
      sqliteRows<{ id: string }>(this.#db.prepare(MOVED_CHATS)).map(({ id }) => id),
    )
    const nextChat = this.#db.prepare(
      `SELECT thread_id FROM provider_history_events WHERE thread_id > ?
       ORDER BY thread_id LIMIT 1`,
    )
    const page = this.#db.prepare(
      `SELECT event_seq, event_key, active FROM provider_history_events
       WHERE thread_id = ? AND event_seq > ? ORDER BY event_seq LIMIT ?`,
    )
    const pace = new Pace(IMPORT_PAGE_ROWS)
    let removed = 0
    for (let threadId = ''; ;) {
      const chat = sqliteRow<{ thread_id: string }>(nextChat, threadId)
      if (!chat) return removed
      threadId = chat.thread_id
      for (let after = 0; ;) {
        const rows = sqliteRows<{
          event_seq: SqliteInteger
          event_key: string
          active: SqliteInteger
        }>(page, threadId, after, IMPORT_PAGE_ROWS)
        const replaced = rows
          .filter(
            ({ active, event_key }) =>
              Number(active) === 0 && (event_key === REPLACED_IMPORT_KEY || !moved.has(threadId)),
          )
          .map(({ event_seq }) => Number(event_seq))
        while (replaced.length > 0) {
          removed += this.#removeSomeImports(threadId, replaced, pace)
          await pause()
          if (this.#closed) return removed
        }
        if (rows.length < IMPORT_PAGE_ROWS) break
        after = Number(rows.at(-1)!.event_seq)
        await pause()
        if (this.#closed) return removed
      }
    }
  }

  /**
   * While a clean-up runs, SQLite writes its log back after a quarter of the usual amount. The
   * commit that reaches the limit does that work, and at the usual one it held everything else
   * up for 60 to 100 ms on a busy disk.
   */
  async #cleaningUp<T>(work: () => Promise<T>): Promise<T> {
    this.#db.exec(`PRAGMA wal_autocheckpoint = ${LOG_PAGES / 4}`)
    try {
      return await work()
    } finally {
      if (!this.#closed) this.#db.exec(`PRAGMA wal_autocheckpoint = ${LOG_PAGES}`)
    }
  }

  /** One step of a clean-up: takes the rows it removes from the front of `seqs`. */
  #removeSomeImports(threadId: string, seqs: number[], pace: Pace): number {
    const size = this.#db.prepare('SELECT octet_length(payload) AS bytes FROM events WHERE seq = ?')
    let removed = 0
    this.#deleting(() => {
      const began = performance.now()
      for (let now = began; seqs.length > 0 && now - began < STEP_MS;) {
        let rows = 0
        for (let bytes = 0; rows < Math.min(pace.rows, seqs.length); rows += 1) {
          bytes += Number(sqliteRow<{ bytes: SqliteInteger }>(size, seqs[rows]!)?.bytes ?? 0)
          if (rows > 0 && bytes > REMOVED_IMPORT_BYTES) break
        }
        this.#deleteImportedEvents(threadId, seqs.splice(0, rows))
        removed += rows
        const ended = performance.now()
        pace.took(ended - now)
        now = ended
      }
    })
    return removed
  }

  settleThread(
    id: string,
    reason: 'manual' | 'inactivity' | 'change_request',
    at = Date.now(),
  ): ThreadLifecycle {
    const lifecycle = { state: 'settled' as const, settledAt: at, reason }
    const result = this.#settleThreadStatement.run(at, reason, id)
    if (result.changes === 0) throw new Error('thread not found')
    this.#updateCachedThread(id, (thread) => ({ ...thread, lifecycle }))
    this.#updateSidebarThread(id, (thread) => ({ ...thread, lifecycle }))
    return lifecycle
  }

  settleInactiveThread(id: string, cutoff: number, at = Date.now()): ThreadLifecycle | undefined {
    const lifecycle = { state: 'settled' as const, settledAt: at, reason: 'inactivity' as const }
    const result = this.#settleInactiveThreadStatement.run(at, id, cutoff)
    if (result.changes === 0) return undefined
    this.#updateCachedThread(id, (thread) => ({ ...thread, lifecycle }))
    this.#updateSidebarThread(id, (thread) => ({ ...thread, lifecycle }))
    return lifecycle
  }

  snoozeThread(id: string, wakeAt: number, at = Date.now()): ThreadLifecycle {
    const lifecycle = { state: 'snoozed' as const, snoozedAt: at, wakeAt }
    this.#updateThread(
      id,
      `UPDATE threads SET lifecycle_state = 'snoozed', lifecycle_at = ?,
       lifecycle_reason = NULL, wake_at = ?, keep_active = 0, woke_at = NULL
       WHERE id = ? AND closed_at IS NULL`,
      (thread) => ({ ...thread, lifecycle }),
      at,
      wakeAt,
    )
    this.#updateSidebarThread(id, (thread) => ({ ...thread, lifecycle }))
    return lifecycle
  }

  activateThread(id: string, at = Date.now()): ThreadLifecycle {
    const row = sqliteRow<ActiveLifecycleRow>(this.#activateThreadStatement, at, id)
    if (!row) throw new Error('thread not found')
    const lifecycle = toActiveLifecycle(row)
    this.#updateCachedThread(id, (thread) => ({ ...thread, lifecycle }))
    this.#updateSidebarThread(id, (thread) =>
      thread.lifecycle === lifecycle ? thread : { ...thread, lifecycle },
    )
    return lifecycle
  }

  wakeSnoozedThread(id: string, dueAt: number, at = Date.now()): ThreadLifecycle | undefined {
    const row = sqliteRow<ActiveLifecycleRow>(this.#wakeSnoozedThreadStatement, at, at, id, dueAt)
    if (!row) return undefined
    const lifecycle = toActiveLifecycle(row)
    this.#updateCachedThread(id, (thread) => ({ ...thread, lifecycle, lastActiveAt: at }))
    this.#updateSidebarThread(id, (thread) => ({ ...thread, lifecycle }))
    return lifecycle
  }

  setThreadKeepActive(id: string, keepActive: boolean, at = Date.now()): ThreadLifecycle {
    const lifecycle = this.activateThread(id, at)
    this.#db.prepare(`UPDATE threads SET keep_active = ? WHERE id = ?`).run(keepActive ? 1 : 0, id)
    const wokeAt = lifecycle.state === 'active' ? lifecycle.wokeAt : undefined
    const updated = activeLifecycle(keepActive, wokeAt)
    this.#updateCachedThread(id, (thread) => ({ ...thread, lifecycle: updated }))
    this.#updateSidebarThread(id, (thread) =>
      thread.lifecycle === updated ? thread : { ...thread, lifecycle: updated },
    )
    return updated
  }

  touchThread(id: string, unread = false, at = Date.now()): ThreadLifecycle {
    const retained = this.thread(id)
    if (retained === undefined) throw new Error('thread not found')
    // A closed thread is frozen history. An event still landing after close
    // must not resurrect it, and must not fail the dispatch that already
    // appended the event either.
    if (retained.closedAt !== undefined) return retained.lifecycle
    let lifecycle: ThreadLifecycle
    if (retained.lifecycle.state === 'active') {
      const result = this.#touchActiveThreadStatement.run(at, unread ? 1 : 0, id)
      if (Number(result.changes) === 0) throw new Error('thread not found')
      lifecycle = retained.lifecycle
    } else {
      const row = sqliteRow<ActiveLifecycleRow>(
        this.#touchThreadStatement,
        at,
        at,
        unread ? 1 : 0,
        id,
      )
      if (!row) throw new Error('thread not found')
      lifecycle = toActiveLifecycle(row)
    }
    this.#updateCachedThread(id, (thread) => ({
      ...thread,
      lifecycle,
      unread: thread.unread || unread,
      lastActiveAt: at,
    }))
    this.#updateSidebarThread(id, (thread) => {
      const nextUnread = thread.unread || unread
      return thread.lifecycle === lifecycle &&
        thread.unread === nextUnread &&
        thread.lastActiveAt === at
        ? thread
        : { ...thread, lifecycle, unread: nextUnread, lastActiveAt: at }
    })
    return lifecycle
  }

  markThreadRead(id: string): void {
    const result = this.#db
      .prepare(`UPDATE threads SET unread = 0, woke_at = NULL WHERE id = ? AND closed_at IS NULL`)
      .run(id)
    if (result.changes === 0) {
      // Closed history is read-only; a missing id is still a caller error.
      if (this.thread(id) === undefined) throw new Error('thread not found')
      return
    }
    this.#updateCachedThread(id, (thread) => ({
      ...thread,
      lifecycle:
        thread.lifecycle.state === 'active'
          ? activeLifecycle(thread.lifecycle.keepActive, undefined)
          : thread.lifecycle,
      unread: false,
    }))
    this.#updateSidebarThread(id, (thread) => {
      const lifecycle =
        thread.lifecycle.state === 'active'
          ? activeLifecycle(thread.lifecycle.keepActive, undefined)
          : thread.lifecycle
      return thread.lifecycle === lifecycle && !thread.unread
        ? thread
        : { ...thread, lifecycle, unread: false }
    })
  }

  dueSnoozedThreadIds(now = Date.now()): string[] {
    return sqliteRows<ThreadIdRow>(this.#dueSnoozedThreadIds, now).map((row) => row.id)
  }

  inactiveThreadCandidates(cutoff: number): Array<{ id: string; unread: boolean }> {
    return sqliteRows<InactiveThreadCandidateRow>(this.#inactiveThreadCandidates, cutoff).map(
      (row) => ({ id: row.id, unread: row.unread === 1 }),
    )
  }

  /** The next time a lifecycle refresh can change persisted state. */
  nextLifecycleRefreshAt(): number | undefined {
    const snoozed = sqliteRow<MinTimestampRow>(this.#nextSnoozedThread)?.at
    const autoSettleDays = this.sidebarSettings().autoSettleDays
    const oldestActive =
      autoSettleDays === null ? null : sqliteRow<MinTimestampRow>(this.#oldestActiveThread)?.at
    const settleAt =
      autoSettleDays === null || oldestActive === null || oldestActive === undefined
        ? undefined
        : Number(oldestActive) + autoSettleDays * 24 * 60 * 60 * 1_000
    if (snoozed === null || snoozed === undefined) return settleAt
    return settleAt === undefined ? Number(snoozed) : Math.min(Number(snoozed), settleAt)
  }

  sidebarSettings(): SidebarSettings {
    if (this.#sidebarSettingsCache) return this.#sidebarSettingsCache
    const row = requiredSqliteRow<SidebarSettingsRow>(this.#readSidebarSettings)
    const parsed = SidebarSettingsSchema.safeParse({
      mode: row.mode,
      autoSettleDays: row.auto_settle_days === null ? null : Number(row.auto_settle_days),
    })
    // The lifecycle scheduler reads this at startup; a row a newer build
    // shaped differently must degrade, not keep the store from opening.
    this.#sidebarSettingsCache = Object.freeze(
      parsed.success ? parsed.data : { mode: 'classic', autoSettleDays: 3 },
    )
    if (!parsed.success) {
      console.warn('[store] unreadable sidebar settings, using defaults')
    }
    return this.#sidebarSettingsCache
  }

  updateSidebarSettings(settings: Partial<SidebarSettings>): SidebarSettings {
    const current = this.sidebarSettings()
    const next = Object.freeze({ ...current, ...settings })
    this.#writeSidebarSettings.run(next.mode, next.autoSettleDays)
    this.#sidebarSettingsCache = next
    return this.#sidebarSettingsCache
  }

  threadRuntimeState(threadId: string): unknown {
    const row = sqliteRow<{ payload: string }>(
      this.#db.prepare('SELECT payload FROM thread_runtime_state WHERE thread_id = ?'),
      threadId,
    )
    return row ? JSON.parse(row.payload) : undefined
  }

  saveThreadRuntimeState(threadId: string, state: unknown): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO thread_runtime_state (thread_id, payload) VALUES (?, ?)')
      .run(threadId, serializeJson(state))
  }

  threadApproval(threadId: string): ApprovalMode | undefined {
    const row = this.#db
      .prepare('SELECT mode FROM thread_approvals WHERE thread_id = ?')
      .get(threadId)
    return ApprovalModeSchema.safeParse(row?.['mode']).data
  }

  setThreadApproval(threadId: string, mode: ApprovalMode): void {
    this.#db
      .prepare(
        `INSERT INTO thread_approvals (thread_id, mode) VALUES (?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET mode = excluded.mode`,
      )
      .run(threadId, mode)
  }

  /** The chat's setup with its access level; empty when no client has chosen one. */
  threadSettings(threadId: string): ThreadSettings {
    const row = this.#db
      .prepare('SELECT model, effort, service_tier FROM thread_settings WHERE thread_id = ?')
      .get(threadId)
    const approval = this.threadApproval(threadId)
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
    const model = text(row?.['model'])
    const effort = text(row?.['effort'])
    const serviceTier = text(row?.['service_tier'])
    return {
      ...(model !== undefined ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(approval ? { approval } : {}),
    }
  }

  /** Replaces the model, effort and tier together; the access level is kept apart. */
  setThreadSettings(
    threadId: string,
    settings: Pick<ThreadSettings, 'model' | 'effort' | 'serviceTier'>,
  ): void {
    this.#db
      .prepare(
        `INSERT INTO thread_settings (thread_id, model, effort, service_tier) VALUES (?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        model = excluded.model, effort = excluded.effort, service_tier = excluded.service_tier`,
      )
      .run(threadId, settings.model ?? null, settings.effort ?? null, settings.serviceTier ?? null)
    // The project list names each chat's model.
    this.#invalidateSidebarThreads()
  }

  backgroundModelPreference(): BackgroundModelPreference {
    if (this.#backgroundModelPreferenceCache) return this.#backgroundModelPreferenceCache
    const row = sqliteRow<StringValueRow>(this.#readAppSetting, BACKGROUND_MODEL_SETTING)
    if (!row) {
      this.#backgroundModelPreferenceCache = AUTOMATIC_BACKGROUND_MODEL_PREFERENCE
      return this.#backgroundModelPreferenceCache
    }
    try {
      this.#backgroundModelPreferenceCache = freezeBackgroundModelPreference(
        BackgroundModelPreferenceSchema.parse(JSON.parse(row.value)),
      )
    } catch {
      // Same shared-table story as the event log: a value a newer build
      // shaped differently degrades to the default, it does not brick reads.
      console.warn('[store] unreadable background model preference, using the default')
      this.#backgroundModelPreferenceCache = AUTOMATIC_BACKGROUND_MODEL_PREFERENCE
    }
    return this.#backgroundModelPreferenceCache
  }

  updateBackgroundModelPreference(
    preference: BackgroundModelPreference,
  ): BackgroundModelPreference {
    this.#writeAppSetting.run(BACKGROUND_MODEL_SETTING, JSON.stringify(preference))
    this.#backgroundModelPreferenceCache = freezeBackgroundModelPreference(preference)
    return this.#backgroundModelPreferenceCache
  }

  providerContextSettings(): ProviderContextSettingsMap {
    if (this.#providerContextSettingsCache) return this.#providerContextSettingsCache
    const row = sqliteRow<StringValueRow>(this.#readAppSetting, PROVIDER_CONTEXT_SETTING)
    let settings: ProviderContextSettingsMap = {}
    if (row) {
      try {
        settings = ProviderContextSettingsMapSchema.parse(JSON.parse(row.value))
      } catch {
        // A shape a newer build wrote leaves every engine on its own defaults.
        console.warn('[store] unreadable provider context settings, using engine defaults')
      }
    }
    this.#providerContextSettingsCache = Object.freeze(settings)
    return this.#providerContextSettingsCache
  }

  updateProviderContextSettings(
    provider: ProviderId,
    settings: NonNullable<ProviderContextSettingsMap[ProviderId]>,
  ): ProviderContextSettingsMap {
    const next: ProviderContextSettingsMap = { ...this.providerContextSettings() }
    if (settings.window === undefined && settings.compactAt === undefined) delete next[provider]
    else next[provider] = Object.freeze({ ...settings })
    this.#writeAppSetting.run(PROVIDER_CONTEXT_SETTING, JSON.stringify(next))
    this.#providerContextSettingsCache = Object.freeze(next)
    return this.#providerContextSettingsCache
  }

  providerRuntimeSettings(): ProviderRuntimeSettings {
    if (this.#providerRuntimeSettingsCache) return this.#providerRuntimeSettingsCache
    const row = sqliteRow<StringValueRow>(this.#readAppSetting, PROVIDER_RUNTIME_SETTING)
    let settings: ProviderRuntimeSettings = {}
    if (row) {
      try {
        settings = ProviderRuntimeSettingsSchema.parse(JSON.parse(row.value))
      } catch {
        // A shape a newer build wrote leaves every engine on its default runtime.
        console.warn('[store] unreadable provider runtime settings, using engine defaults')
      }
    }
    this.#providerRuntimeSettingsCache = Object.freeze(settings)
    return this.#providerRuntimeSettingsCache
  }

  /** `null` returns the provider to its default runtime. */
  updateProviderRuntimeSettings(
    provider: ProviderId,
    runtime: string | null,
  ): ProviderRuntimeSettings {
    const next: ProviderRuntimeSettings = { ...this.providerRuntimeSettings() }
    if (runtime === null) delete next[provider]
    else next[provider] = runtime
    this.#writeAppSetting.run(PROVIDER_RUNTIME_SETTING, JSON.stringify(next))
    this.#providerRuntimeSettingsCache = Object.freeze(next)
    return this.#providerRuntimeSettingsCache
  }

  accountContextSettings(): readonly AccountContextSettings[] {
    if (this.#accountContextSettingsCache) return this.#accountContextSettingsCache
    const row = sqliteRow<StringValueRow>(this.#readAppSetting, ACCOUNT_CONTEXT_SETTING)
    let settings: AccountContextSettings[] = []
    if (row) {
      try {
        settings = z.array(AccountContextSettingsSchema).parse(JSON.parse(row.value))
      } catch {
        // A shape a newer build wrote leaves every account on its provider's settings.
        console.warn('[store] unreadable account context settings, using provider settings')
      }
    }
    this.#accountContextSettingsCache = Object.freeze(settings)
    return this.#accountContextSettingsCache
  }

  /** Empty settings drop the account's own, so it follows its provider's again. */
  updateAccountContextSettings(entry: AccountContextSettings): readonly AccountContextSettings[] {
    const others = this.accountContextSettings().filter(
      (each) => each.provider !== entry.provider || each.accountId !== entry.accountId,
    )
    const empty = entry.settings.window === undefined && entry.settings.compactAt === undefined
    const next = Object.freeze(empty ? others : [...others, Object.freeze({ ...entry })])
    this.#writeAppSetting.run(ACCOUNT_CONTEXT_SETTING, JSON.stringify(next))
    this.#accountContextSettingsCache = next
    return next
  }

  /** Send timestamps and short hashes only; feedback text is never stored. */
  feedbackLedger(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, FEEDBACK_LEDGER_SETTING)?.value
  }

  setFeedbackLedger(value: string): void {
    this.#writeAppSetting.run(FEEDBACK_LEDGER_SETTING, value)
  }

  /** Whether phones may connect, and the paired phones' public keys, as `PhoneAccess` serialized them. */
  phoneAccessState(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, PHONE_ACCESS_SETTING)?.value
  }

  setPhoneAccessState(value: string): void {
    this.#writeAppSetting.run(PHONE_ACCESS_SETTING, value)
  }

  hiddenModels(): string[] {
    const value = sqliteRow<StringValueRow>(this.#readAppSetting, HIDDEN_MODELS_SETTING)?.value
    if (value === undefined) return []
    try {
      return z.array(z.string()).catch([]).parse(JSON.parse(value))
    } catch {
      return []
    }
  }

  setHiddenModels(keys: readonly string[]): void {
    this.#writeAppSetting.run(HIDDEN_MODELS_SETTING, JSON.stringify(keys))
  }

  /** Whether sub-agents may use other providers; absent until the user answered. */
  subagentSettings(): SubagentSettings {
    const value = sqliteRow<StringValueRow>(
      this.#readAppSetting,
      SUBAGENT_OTHER_PROVIDERS_SETTING,
    )?.value
    return value === 'true' || value === 'false' ? { otherProviders: value === 'true' } : {}
  }

  setSubagentOtherProviders(allowed: boolean): SubagentSettings {
    this.#writeAppSetting.run(SUBAGENT_OTHER_PROVIDERS_SETTING, String(allowed))
    return { otherProviders: allowed }
  }

  /** The desktop's provider roster; null until a desktop saved one. */
  providerRoster(): string[] | null {
    const value = sqliteRow<StringValueRow>(this.#readAppSetting, PROVIDER_ROSTER_SETTING)?.value
    if (value === undefined) return null
    try {
      return z.array(z.string()).nullable().catch(null).parse(JSON.parse(value))
    } catch {
      return null
    }
  }

  setProviderRoster(keys: readonly string[]): void {
    this.#writeAppSetting.run(PROVIDER_ROSTER_SETTING, JSON.stringify(keys))
  }

  /** The last good model list per source, as `ModelListCache` serialized it. */
  modelListSnapshot(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, MODEL_LISTS_SETTING)?.value
  }

  setModelListSnapshot(value: string): void {
    this.#writeAppSetting.run(MODEL_LISTS_SETTING, value)
  }

  /** Each provider's last full plan-limit read, as `ProviderControls` serialized it. */
  limitSnapshot(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, LIMIT_SNAPSHOT_SETTING)?.value
  }

  setLimitSnapshot(value: string): void {
    this.#writeAppSetting.run(LIMIT_SNAPSHOT_SETTING, value)
  }

  // ---- provider accounts --------------------------------------------------

  /** Oldest first. Rows of providers this build does not know stay in the table untouched. */
  providerAccounts(provider: ProviderId): StoredProviderAccount[] {
    return sqliteRows<ProviderAccountRow>(
      this.#db.prepare(
        `SELECT * FROM provider_accounts WHERE provider = ? ORDER BY created_at, id`,
      ),
      provider,
    ).map((row) => ({
      provider: row.provider,
      id: row.id,
      ...(row.label === null ? {} : { label: row.label }),
      ...(row.home === null ? {} : { home: row.home }),
      managed: Number(row.managed) === 1,
      ...(row.email === null ? {} : { email: row.email }),
      ...(row.plan === null ? {} : { plan: row.plan }),
      createdAt: Number(row.created_at),
      active: Number(row.active) === 1,
    }))
  }

  /** Fails when the provider already has an account with this id. */
  addProviderAccount(
    account: Pick<StoredProviderAccount, 'provider' | 'id' | 'label' | 'home' | 'managed'> & {
      createdAt: number
    },
  ): void {
    this.#db
      .prepare(
        `INSERT INTO provider_accounts (provider, id, label, home, managed, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        account.provider,
        account.id,
        account.label ?? null,
        account.home ?? null,
        account.managed ? 1 : 0,
        account.createdAt,
      )
  }

  renameProviderAccount(provider: ProviderId, id: string, label: string): void {
    this.#updateProviderAccount(
      provider,
      id,
      `UPDATE provider_accounts SET label = ? WHERE provider = ? AND id = ?`,
      label,
    )
  }

  /** The last identity this account's own sign-in check named; absent fields are cleared. */
  recordProviderAccountIdentity(
    provider: ProviderId,
    id: string,
    identity: { email?: string; plan?: string },
  ): void {
    this.#updateProviderAccount(
      provider,
      id,
      `UPDATE provider_accounts SET email = ?, plan = ? WHERE provider = ? AND id = ?`,
      identity.email ?? null,
      identity.plan ?? null,
    )
  }

  /** False when there was no such account. Its snapshots go with it. */
  removeProviderAccount(provider: ProviderId, id: string): boolean {
    return this.#transaction(() => {
      this.#db
        .prepare(`DELETE FROM provider_account_snapshots WHERE provider = ? AND id = ?`)
        .run(provider, id)
      const result = this.#db
        .prepare(`DELETE FROM provider_accounts WHERE provider = ? AND id = ?`)
        .run(provider, id)
      return Number(result.changes) > 0
    })
  }

  /** An account's own last plan limits or model lists, as its controls serialized them. */
  providerAccountSnapshot(
    provider: ProviderId,
    id: string,
    kind: ProviderAccountSnapshotKind,
  ): string | undefined {
    return sqliteRow<StringValueRow>(
      this.#db.prepare(
        `SELECT value FROM provider_account_snapshots WHERE provider = ? AND id = ? AND kind = ?`,
      ),
      provider,
      id,
      kind,
    )?.value
  }

  /** Kept only while the account exists, so a late write cannot outlive its removal. */
  setProviderAccountSnapshot(
    provider: ProviderId,
    id: string,
    kind: ProviderAccountSnapshotKind,
    value: string,
  ): void {
    this.#db
      .prepare(
        `INSERT INTO provider_account_snapshots (provider, id, kind, value)
         SELECT ?, ?, ?, ? WHERE EXISTS (
           SELECT 1 FROM provider_accounts WHERE provider = ? AND id = ?
         )
         ON CONFLICT (provider, id, kind) DO UPDATE SET value = excluded.value`,
      )
      .run(provider, id, kind, value, provider, id)
  }

  /** The default account is active when no row is. */
  setActiveProviderAccount(provider: ProviderId, id: string): void {
    this.#transaction(() => {
      this.#db
        .prepare(`UPDATE provider_accounts SET active = 0 WHERE provider = ? AND active = 1`)
        .run(provider)
      if (id === DEFAULT_ACCOUNT_ID) return
      const result = this.#db
        .prepare(`UPDATE provider_accounts SET active = 1 WHERE provider = ? AND id = ?`)
        .run(provider, id)
      if (Number(result.changes) === 0) throw new Error('account not found')
    })
  }

  /** The default account always exists, so its row is added on its first change. */
  #updateProviderAccount(
    provider: ProviderId,
    id: string,
    sql: string,
    ...values: SQLInputValue[]
  ): void {
    this.#transaction(() => {
      if (id === DEFAULT_ACCOUNT_ID) {
        this.#db
          .prepare(
            `INSERT OR IGNORE INTO provider_accounts (provider, id, managed, created_at)
             VALUES (?, ?, 0, ?)`,
          )
          .run(provider, id, Date.now())
      }
      const result = this.#db.prepare(sql).run(...values, provider, id)
      if (Number(result.changes) === 0) throw new Error('account not found')
    })
  }

  #updateThread(
    id: string,
    sql: string,
    update: (thread: StoredThread) => StoredThread,
    ...params: Array<string | number>
  ): void {
    const result = this.#db.prepare(sql).run(...params, id)
    if (result.changes === 0) throw new Error('thread not found')
    this.#updateCachedThread(id, update)
  }

  #cacheThread(id: string, thread: StoredThread | undefined): void {
    if (!this.#threadCache.has(id) && this.#threadCache.size >= THREAD_CACHE_LIMIT) {
      const oldestId = this.#threadCache.keys().next().value
      if (oldestId !== undefined) this.#threadCache.delete(oldestId)
    }
    this.#threadCache.set(id, thread ?? null)
  }

  #updateCachedThread(id: string, update: (thread: StoredThread) => StoredThread): void {
    const current = this.#threadCache.get(id)
    if (current === undefined) return
    if (current === null) {
      // A successful mutation proves that a previously missing row now exists.
      this.#threadCache.delete(id)
      return
    }
    const next = update(current)
    if (next !== current) this.#threadCache.set(id, next)
  }

  #invalidateSidebarThreads(): void {
    this.#pendingSidebarThreads = undefined
    this.#sidebarThreadsCache = undefined
    this.#sidebarThreadIndexes = undefined
  }

  #flushPendingSidebarThreads(): void {
    if (!this.#pendingSidebarThreads) return
    this.#sidebarThreadsCache = this.#pendingSidebarThreads
    this.#pendingSidebarThreads = undefined
  }

  #updateSidebarThread(id: string, update: SidebarThreadUpdate): void {
    const threads = this.#sidebarThreadsCache
    const index = this.#sidebarThreadIndexes?.get(id)
    if (!threads || index === undefined) return
    const current = (this.#pendingSidebarThreads ?? threads)[index]
    if (!current) {
      this.#invalidateSidebarThreads()
      return
    }
    const next = update(current)
    if (next === current) return
    const updated = this.#pendingSidebarThreads ?? [...threads]
    updated[index] = next
    this.#pendingSidebarThreads = updated
  }

  /** The sub-agent chats a chat started, oldest first. */
  ownedThreadIds(ownerThreadId: string): string[] {
    return sqliteRows<{ id: string }>(
      this.#db.prepare(`SELECT id FROM threads WHERE owner_thread_id = ? ORDER BY created_at`),
      ownerThreadId,
    ).map((row) => row.id)
  }

  /**
   * Marks a session finished without discarding it. Closing a session ends the
   * process; it does not mean the user wanted the transcript gone.
   */
  closeThread(id: string): void {
    const closedAt = Date.now()
    this.#transaction(() => {
      this.#clearQueuedTurns(id)
      this.#db.prepare(`UPDATE threads SET closed_at = ? WHERE id = ?`).run(closedAt, id)
      this.#deleteReplaySnapshot.run(id)
    })
    this.#deleteCachedReplaySnapshot(id)
    this.#updateCachedThread(id, (thread) => ({ ...thread, closedAt }))
    this.#updateSidebarThread(id, (thread) => ({ ...thread, closedAt }))
  }

  /** Clears the closed mark of an imported chat its provider can resume again. */
  reopenThread(id: string): void {
    this.#db.prepare(`UPDATE threads SET closed_at = NULL WHERE id = ?`).run(id)
    this.#updateCachedThread(id, ({ closedAt: _closedAt, ...thread }) => thread)
    this.#updateSidebarThread(id, ({ closedAt: _closedAt, ...thread }) => thread)
  }

  /**
   * `keepSessionOut`: the user deleted the chat. Its provider session stays on
   * disk, so it is kept as a session the chat left: provider history must never
   * import it as a chat again, also when no scan had linked the chat to it yet.
   */
  deleteThread(id: string, options: { keepSessionOut?: boolean } = {}): void {
    const thread = this.thread(id)
    if (thread?.worktreePath) {
      throw new Error('discard the isolated session checkout before deleting it')
    }
    // A chat's sub-agents go with it.
    const ids = [id, ...this.ownedThreadIds(id)]
    // One transaction: a failure partway must not leave orphaned rows with
    // no owner and no path to ever clean them up.
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      if (options.keepSessionOut && thread && !thread.ephemeral) {
        const session = thread.providerSessionId ?? thread.id
        // Another chat on the same session still owns it, and still reads it.
        this.#db
          .prepare(
            `INSERT INTO left_provider_sessions (provider, session_id, thread_id, left_at)
             SELECT ?, ?, ?, ? WHERE NOT EXISTS (
               SELECT 1 FROM threads
               WHERE provider = ? AND id <> ? AND COALESCE(provider_session_id, id) = ?)
             ON CONFLICT(provider, session_id) DO NOTHING`,
          )
          .run(thread.provider, session, id, Date.now(), thread.provider, id, session)
      }
      for (const threadId of ids) {
        this.#db.prepare(`DELETE FROM session_search WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM events WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM checkpoints WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM restore_undos WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM diff_decisions WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM design_runs WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM history_keys WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM history_state_events WHERE thread_id = ?`).run(threadId)
        this.subagents.deleteFor(threadId)
        this.#db.prepare(`DELETE FROM threads WHERE id = ?`).run(threadId)
      }
      this.#db.exec('COMMIT')
      this.#searchRevision += 1
      for (const threadId of ids) {
        this.#historyDeltaRuns.delete(threadId)
        this.#ephemeralThreads.delete(threadId)
        this.#deleteCachedReplaySnapshot(threadId)
        this.#cacheThread(threadId, undefined)
      }
      this.#invalidateSidebarThreads()
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  historyStorage() {
    const count = (sql: string) => Number((this.#db.prepare(sql).get() as { count: number }).count)
    const size = (file: string) =>
      file !== ':memory:' && existsSync(file) ? statSync(file).size : 0
    return {
      databaseBytes: size(this.location),
      walBytes: size(`${this.location}-wal`),
      reclaimableBytes:
        count('SELECT freelist_count AS count FROM pragma_freelist_count') *
        count('SELECT page_size AS count FROM pragma_page_size'),
      threads: count('SELECT count(*) AS count FROM threads'),
      closedThreads: count('SELECT count(*) AS count FROM threads WHERE closed_at IS NOT NULL'),
      events: count('SELECT count(*) AS count FROM events'),
    }
  }

  exportHistory(destination: string): void {
    this.#transaction(() => this.#writeHistoryArchive(destination))
  }

  /** No automatic retention: preview the exact eligible closed tasks before applying. */
  historyCleanupCandidates(before: number): string[] {
    if (!Number.isFinite(before) || before <= 0) throw new Error('cleanup requires a valid date')
    return sqliteRows<{ id: string }>(
      this.#db.prepare(
        'SELECT id FROM threads WHERE closed_at < ? AND worktree_path IS NULL ORDER BY closed_at, id',
      ),
      before,
    ).map((row) => row.id)
  }

  pruneHistory(before: number, archive: string): number {
    let ids: string[] = []
    this.#transaction(() => {
      ids = this.historyCleanupCandidates(before)
      // The archive is flushed to disk while the transaction still holds the
      // selected state. A failed write cannot erase even one conversation.
      this.#writeHistoryArchive(archive, ids)
      for (const id of ids) {
        this.#db.prepare('DELETE FROM session_search WHERE thread_id = ?').run(id)
        for (const table of [
          'events',
          'checkpoints',
          'restore_undos',
          'diff_decisions',
          'design_runs',
          'history_keys',
          'history_state_events',
        ]) {
          this.#db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(id)
        }
        this.subagents.deleteFor(id)
        this.#db.prepare('DELETE FROM threads WHERE id = ?').run(id)
      }
    })
    for (const id of ids) {
      this.#ephemeralThreads.delete(id)
      this.#historyDeltaRuns.delete(id)
      this.#deleteCachedReplaySnapshot(id)
      this.#cacheThread(id, undefined)
    }
    this.#searchRevision += 1
    this.#searchSnapshots.clear()
    this.#queuedThreadIdsCache = undefined
    this.#invalidateSidebarThreads()
    return ids.length
  }

  /**
   * Explicit maintenance: remove streamed text fragments that a later
   * completed event of the same item already contains in full. Replay reads
   * the completed text, so the transcript is unchanged. Delta-first recovery
   * sequences and imported provider records stay exact.
   */
  foldCompletedItemDeltas(): number {
    let removed = 0
    // No derived table references a stream fragment, but every deleted event
    // would still scan the child tables whose event columns have no index.
    // The setting cannot change inside a transaction, so it wraps this one.
    this.#db.exec('PRAGMA foreign_keys = OFF')
    try {
      this.#transaction(() => {
        this.#db.exec(`
          CREATE TEMP TABLE fold_item_events AS
          SELECT seq, thread_id,
                 json_extract(payload, '$.type') AS type,
                 COALESCE(json_extract(payload, '$.item.id'), json_extract(payload, '$.itemId'))
                   AS item_id,
                 COALESCE(json_extract(payload, '$.item.text'), '') <> '' AS has_text
          FROM (
            SELECT seq, thread_id, CASE WHEN json_valid(payload) THEN payload END AS payload
            FROM events
          )
          WHERE json_extract(payload, '$.type') IN ('item.started', 'item.completed', 'item.delta');
          CREATE TEMP TABLE fold_item_bounds AS
          SELECT thread_id, item_id,
                 MIN(CASE WHEN type = 'item.started' THEN seq END) AS started_seq,
                 MIN(CASE WHEN type = 'item.delta' THEN seq END) AS first_delta_seq,
                 MAX(CASE WHEN type = 'item.completed' AND has_text THEN seq END) AS completed_seq
          FROM fold_item_events
          GROUP BY thread_id, item_id;
          CREATE INDEX temp.fold_item_bounds_item ON fold_item_bounds (thread_id, item_id);
        `)
        const result = this.#db
          .prepare(
            `DELETE FROM events WHERE seq IN (
               SELECT fragment.seq
               FROM fold_item_events AS fragment
               JOIN fold_item_bounds AS bounds
                 ON bounds.thread_id = fragment.thread_id AND bounds.item_id = fragment.item_id
               WHERE fragment.type = 'item.delta'
                 AND bounds.started_seq < bounds.first_delta_seq
                 AND fragment.seq < bounds.completed_seq
                 AND NOT EXISTS (
                   SELECT 1 FROM provider_history_events AS provider
                   WHERE provider.event_seq = fragment.seq
                 )
             )`,
          )
          .run()
        removed = Number(result.changes)
        this.#db.exec('DROP TABLE temp.fold_item_events; DROP TABLE temp.fold_item_bounds')
      })
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON')
    }
    return removed
  }

  reclaimHistorySpace(): void {
    // Explicit maintenance only; VACUUM is never on the streaming path.
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    this.#db.exec('VACUUM')
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  #writeHistoryArchive(destination: string, ids?: readonly string[]): void {
    const descriptor = openSync(destination, 'wx', 0o600)
    let complete = false
    try {
      const write = (value: unknown) => {
        const bytes = Buffer.from(`${JSON.stringify(value)}\n`)
        let offset = 0
        while (offset < bytes.length)
          offset += writeSync(descriptor, bytes, offset, bytes.length - offset)
      }
      write({
        format: 'tastecode-history',
        version: 2,
        exportedAt: Date.now(),
        checkpointNamespace: this.checkpointNamespace,
      })
      const tables = [
        'threads',
        'events',
        'provider_history',
        'provider_history_events',
        'thread_runtime_state',
        'checkpoints',
        'restore_undos',
        'diff_decisions',
        'design_runs',
      ] as const
      for (const table of tables) {
        const key = table === 'threads' ? 'id' : 'thread_id'
        if (ids) {
          const query = this.#db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`)
          for (const id of ids) for (const row of query.iterate(id)) write({ table, row })
        } else {
          for (const row of this.#db.prepare(`SELECT * FROM ${table}`).iterate())
            write({ table, row })
        }
      }
      fsyncSync(descriptor)
      complete = true
    } finally {
      closeSync(descriptor)
      if (!complete) rmSync(destination, { force: true })
    }
  }

  setDesignRun(threadId: string, payload: unknown): void {
    this.#db
      .prepare(
        `INSERT INTO design_runs (thread_id, payload) VALUES (?, ?)
         ON CONFLICT (thread_id) DO UPDATE SET payload = excluded.payload`,
      )
      .run(threadId, serializeJson(payload))
  }

  designRun(threadId: string): JsonValue | undefined {
    const row = sqliteRow<PayloadRow>(
      this.#db.prepare(`SELECT payload FROM design_runs WHERE thread_id = ?`),
      threadId,
    )
    if (!row) return undefined
    return parseJsonValue(row.payload)
  }

  deleteDesignRun(threadId: string): void {
    this.#db.prepare(`DELETE FROM design_runs WHERE thread_id = ?`).run(threadId)
  }

  // ---- queued turns -----------------------------------------------------

  queuedTurns(threadId: string): StoredQueuedTurn[] {
    const turns: StoredQueuedTurn[] = []
    for (const row of sqliteRows<QueuedTurnRow>(this.#listQueuedTurns, threadId)) {
      const turn = toQueuedTurn(row)
      if (turn !== undefined) turns.push(turn)
    }
    return turns
  }

  queuedThreadIds(): Set<string> {
    this.#queuedThreadIdsCache ??= new Set(
      sqliteRows<{ thread_id: string }>(this.#queuedThreadIds).map((row) => row.thread_id),
    )
    return this.#queuedThreadIdsCache
  }

  hasQueuedSubmission(threadId: string, clientSubmissionId: string): boolean {
    return this.#hasQueuedSubmission.get(threadId, clientSubmissionId) !== undefined
  }

  enqueueQueuedTurn(turn: Omit<StoredQueuedTurn, 'intent'>): void {
    const payload = JSON.stringify({
      text: turn.text,
      attachments: turn.attachments,
      options: turn.options,
      ...(turn.channel ? { channel: turn.channel } : {}),
    })
    this.#transaction(() => {
      const open = this.#openThread.get(turn.threadId)
      if (!open) throw new Error('thread not found')
      const position = Number(
        requiredSqliteRow<PositionRow>(this.#nextQueuedPosition, turn.threadId).position,
      )
      this.#appendQueuedTurnEvent(turn.threadId, turn.id, 'enqueue', {
        ...turn,
        intent: 'normal',
        position,
      })
      this.#insertQueuedTurn.run(
        turn.threadId,
        turn.id,
        turn.clientSubmissionId ?? null,
        position,
        payload,
        turn.createdAt,
      )
    })
    this.#queuedThreadIdsCache = undefined
  }

  deleteQueuedTurn(threadId: string, queueId: string): boolean {
    return this.#mutateQueuedTurn(threadId, queueId, 'queued', 'delete', () => {
      this.#deleteQueuedTurn.run(threadId, queueId)
    })
  }

  moveQueuedTurn(threadId: string, queueId: string, direction: 'up' | 'down'): boolean {
    return this.#transaction(() => {
      const current = sqliteRow<PositionRow>(this.#queuedTurnPosition, threadId, queueId)
      if (!current) return false
      const adjacent = sqliteRow<AdjacentQueuedTurnRow>(
        direction === 'up' ? this.#previousQueuedTurn : this.#nextQueuedTurn,
        threadId,
        current.position,
      )
      if (!adjacent) return false
      this.#appendQueuedTurnEvent(threadId, queueId, 'move', { direction })
      this.#swapQueuedTurnPositions.run(
        queueId,
        adjacent.position,
        adjacent.queue_id,
        current.position,
        threadId,
        queueId,
        adjacent.queue_id,
      )
      return true
    })
  }

  claimQueuedTurn(
    threadId: string,
    queueId: string,
    intent: 'normal' | 'steer',
  ): StoredQueuedTurn | undefined {
    const claimed = this.#transaction(() => {
      const row = sqliteRow<QueuedTurnRow>(this.#findQueuedTurn, threadId, queueId)
      if (!row) return undefined
      const stored = toQueuedTurn(row)
      // Cannot honestly dispatch a prompt this build cannot read; the row
      // stays queued for a build that can.
      if (stored === undefined) return undefined
      this.#appendQueuedTurnEvent(threadId, queueId, 'claim', { intent })
      this.#dispatchQueuedTurn.run(intent, threadId, queueId)
      return { ...stored, intent }
    })
    if (claimed) this.#queuedThreadIdsCache = undefined
    return claimed
  }

  restoreQueuedTurn(threadId: string, queueId: string): boolean {
    return this.#mutateQueuedTurn(threadId, queueId, 'dispatching', 'restore', () => {
      this.#restoreQueuedTurn.run(threadId, queueId)
    })
  }

  completeQueuedTurn(threadId: string, queueId: string): boolean {
    return this.#mutateQueuedTurn(threadId, queueId, 'dispatching', 'complete', () => {
      this.#deleteQueuedTurn.run(threadId, queueId)
    })
  }

  appendAndCompleteQueuedTurn(
    threadId: string,
    queueId: string,
    event: DomainEvent,
  ): SerializedEventAppend {
    const serializedEvent = JSON.stringify(event)
    const seq = this.#transaction(() => {
      const claimed = this.#claimedQueuedTurn.get(threadId, queueId)
      if (!claimed) throw new Error('queued prompt is no longer claimed')
      const eventSeq = this.#appendEventPayload(threadId, event, Date.now(), serializedEvent)
      this.#appendQueuedTurnEvent(threadId, queueId, 'complete', {})
      this.#deleteClaimedQueuedTurn.run(threadId, queueId)
      return eventSeq
    })
    return { seq, serializedEvent }
  }

  clearQueuedTurns(threadId: string): void {
    this.#transaction(() => this.#clearQueuedTurns(threadId))
  }

  clearAllQueuedTurns(): string[] {
    const threadIds = this.#transaction(() => {
      const threadIds = sqliteRows<{ thread_id: string }>(
        this.#db.prepare(`SELECT DISTINCT thread_id FROM queued_turns ORDER BY thread_id`),
      ).map((row) => row.thread_id)
      for (const threadId of threadIds) this.#clearQueuedTurns(threadId)
      return threadIds
    })
    if (threadIds.length > 0) this.#queuedThreadIdsCache = undefined
    return threadIds
  }

  #mutateQueuedTurn(
    threadId: string,
    queueId: string,
    state: 'queued' | 'dispatching',
    mutation: string,
    project: () => void,
  ): boolean {
    const changed = this.#transaction(() => {
      const exists = this.#queuedTurnInState.get(threadId, queueId, state)
      if (!exists) return false
      this.#appendQueuedTurnEvent(threadId, queueId, mutation, {})
      project()
      return true
    })
    if (changed) this.#queuedThreadIdsCache = undefined
    return changed
  }

  #clearQueuedTurns(threadId: string): void {
    const exists = this.#hasQueuedTurn.get(threadId)
    if (!exists) return
    this.#appendQueuedTurnEvent(threadId, null, 'clear', {})
    this.#clearQueuedTurnsStatement.run(threadId)
    this.#queuedThreadIdsCache = undefined
  }

  #appendQueuedTurnEvent(
    threadId: string,
    queueId: string | null,
    mutation: string,
    payload: unknown,
  ): void {
    this.#insertQueuedTurnEvent.run(threadId, queueId, Date.now(), mutation, serializeJson(payload))
  }

  #recoverQueuedTurnClaims(): void {
    const claims = sqliteRows<QueuedTurnClaimRow>(
      this.#db.prepare(
        `SELECT thread_id, queue_id, intent FROM queued_turns WHERE state = 'dispatching'`,
      ),
    ).map((claim) => ({ ...claim, intent: queuedTurnIntent(claim.intent) }))
    if (claims.length === 0) return
    this.#transaction(() => {
      for (const claim of claims) {
        this.#appendQueuedTurnEvent(claim.thread_id, claim.queue_id, 'recover', {
          intent: claim.intent,
        })
      }
      this.#db
        .prepare(
          `UPDATE queued_turns SET state = 'queued', intent = 'normal' WHERE state = 'dispatching'`,
        )
        .run()
    })
  }

  #transaction<T>(action: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      this.#db.exec('ROLLBACK')
      // A rolled-back delta took its index rows with it.
      this.#historyDeltaRuns.clear()
      throw error
    }
  }

  setDiffDecision(threadId: string, targetId: string, decision: DiffDecision): void {
    this.#db
      .prepare(
        `INSERT INTO diff_decisions (thread_id, target_id, decision) VALUES (?, ?, ?)
         ON CONFLICT (thread_id, target_id) DO UPDATE SET decision = excluded.decision`,
      )
      .run(threadId, targetId, decision)
  }

  diffDecision(threadId: string, targetId: string): DiffDecision | undefined {
    const row = sqliteRow<DiffDecisionRow>(
      this.#db.prepare(`SELECT decision FROM diff_decisions WHERE thread_id = ? AND target_id = ?`),
      threadId,
      targetId,
    )
    if (!row) return undefined
    const parsed = DiffDecisionSchema.safeParse(row.decision)
    if (parsed.success) return parsed.data
    console.warn(`[store] unknown diff decision '${row.decision}', treating as undecided`)
    return undefined
  }

  // ---- events ------------------------------------------------------------

  #interruptedThreadStates(rows: InterruptedThreadRow[]): Map<string, InterruptedThreadState> {
    const states = new Map<string, InterruptedThreadState>()
    for (const row of rows) {
      // Leave newer-provider histories intact; they must not abort recovery of other threads.
      if (!this.thread(row.thread_id)) continue
      const event = parseDomainEvent(
        row.payload,
        `recovery for interrupted thread ${row.thread_id}`,
      )
      if (event === undefined) continue
      const state = states.get(row.thread_id) ?? {
        openTurns: new Set<string>(),
        activeItems: new Map(),
        approvals: new Set<string>(),
        userInputs: new Set<string>(),
        reviews: new Map(),
        hasResumableInput: false,
      }
      states.set(row.thread_id, state)

      if (event.type === 'turn.started') state.openTurns.add(event.turn.id)
      if (event.type === 'item.started' || event.type === 'item.completed')
        state.activeItems.set(event.item.id, event.item)
      if (event.type === 'approval.requested') state.approvals.add(event.request.id)
      if (event.type === 'user_input.requested') {
        if (row.resumable) state.hasResumableInput = true
        else state.userInputs.add(event.request.id)
      }
      if (event.type === 'approval.review.started') {
        state.reviews.set(event.review.id, event.review)
      }
    }
    return states
  }

  /**
   * Close event lifecycles that cannot still be live in this server process.
   *
   * Agent sessions and their approval callbacks are process-owned. Replaying a
   * request after restart can draw the old approval card, but accepting it can
   * never reach the callback that died with the previous process. Settle that
   * durable state before clients connect so history stays honest and the user
   * gets a clear next action instead of a button that does nothing.
   */
  recoverInterruptedThreads(): string[] {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      // The write path keeps only current process-owned lifecycles here. A
      // long transcript therefore costs the same to recover as a short one.
      const rows = sqliteRows<InterruptedThreadRow>(this.#readInterruptedThreads)

      const recovered: string[] = []
      const at = Date.now()
      for (const [threadId, state] of this.#interruptedThreadStates(rows)) {
        for (const event of interruptedLifecycleEvents(state, at)) {
          this.#appendEvent(threadId, event, at)
        }
        if (state.openTurns.size === 0) continue
        if (!state.hasResumableInput) {
          this.#appendEvent(
            threadId,
            { type: 'thread.error', threadId, message: RESTART_INTERRUPTION_MESSAGE },
            at,
          )
        }
        this.touchThread(threadId, true, at)
        recovered.push(threadId)
      }
      // Sub-agents died with that process too; their parents' rows say so.
      for (const run of this.subagents.interruptUnfinished(at)) {
        this.#appendEvent(
          run.parentThreadId,
          { type: 'item.completed', item: subagentRunItem(run) },
          at,
        )
      }
      this.#db.exec('COMMIT')
      return recovered
    } catch (error) {
      this.#db.exec('ROLLBACK')
      // The append/touch calls above also wrote to in-memory caches and the
      // search revision; a database rollback does not undo those.
      this.#threadCache.clear()
      this.#invalidateSidebarThreads()
      this.#searchRevision += 1
      this.#historyDeltaRuns.clear()
      throw error
    }
  }

  /**
   * The terminal events for every lifecycle one thread's runtime left open.
   *
   * Restart recovery settles these for a dead process; a runtime force-stopped
   * while the server keeps running needs the same, or its turn and requests
   * stay open in the log until the next restart. The caller records them.
   *
   * `launchedSubagents: false` leaves out sub-agents whose launching call
   * already completed: they run in the background, past the turn that started
   * them, while their runtime lives.
   */
  interruptedLifecycleEvents(
    threadId: string,
    { launchedSubagents = true }: { launchedSubagents?: boolean } = {},
  ): DomainEvent[] {
    const rows = sqliteRows<InterruptedThreadRow>(this.#readInterruptedThread, threadId)
    const state = this.#interruptedThreadStates(rows).get(threadId)
    return state ? interruptedLifecycleEvents(state, Date.now(), launchedSubagents) : []
  }

  /** Returns the sequence number, which is what a client resumes from. */
  append(threadId: string, event: DomainEvent): number {
    const at = Date.now()
    const serializedEvent = JSON.stringify(event)
    return this.#appendSerializedEvent(threadId, event, at, serializedEvent)
  }

  /** Return the exact stored JSON so the push path can reuse its encoding. */
  appendWithSerializedEvent(threadId: string, event: DomainEvent): SerializedEventAppend {
    const at = Date.now()
    const serializedEvent = JSON.stringify(event)
    return {
      seq: this.#appendSerializedEvent(threadId, event, at, serializedEvent),
      serializedEvent,
    }
  }

  #appendSerializedEvent(
    threadId: string,
    event: DomainEvent,
    at: number,
    serializedEvent: string,
  ): number {
    // Token deltas have no secondary index beyond the history keys their run
    // names once. Keep the dominant write path to one serialization and one
    // prepared SQLite insert.
    if (event.type === 'item.delta') {
      if (this.#continuesHistoryDeltaRun(threadId, event)) {
        return this.#insertEventRow(threadId, at, serializedEvent)
      }
      const seq = this.#transaction(() => {
        const seq = this.#insertEventRow(threadId, at, serializedEvent)
        this.#indexHistory(seq, threadId, event)
        return seq
      })
      this.#historyDeltaRuns.set(threadId, { itemId: event.itemId, turnId: event.turnId })
      return seq
    }
    const historyKeys = historyIndexKeys(event)
    const historyState = HISTORY_STATE_EVENT_TYPES.has(event.type)
    const searchEntry = this.#ephemeralThreads.has(threadId) ? undefined : searchableEntry(event)
    const usageEvent = event.type === 'usage.updated'
    const inboxEvent = affectsInboxProjection(event)
    const userSubmissionId = userSubmissionItemId(event)
    const turnDiffId = event.type === 'diff.updated' ? event.turnId : undefined
    const recovery = recoveryMutation(event)
    // A lone SQLite insert is already atomic. Only open an explicit
    // transaction when the event and a derived index row must commit together.
    if (
      historyKeys.length === 0 &&
      !historyState &&
      !searchEntry &&
      !usageEvent &&
      !inboxEvent &&
      userSubmissionId === undefined &&
      turnDiffId === undefined &&
      recovery === undefined
    ) {
      return this.#insertEventRow(threadId, at, serializedEvent)
    }

    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const seq = this.#insertEventRow(threadId, at, serializedEvent)
      this.#indexHistory(seq, threadId, event)
      if (searchEntry) this.#indexSearchEntry(seq, threadId, at, searchEntry)
      if (usageEvent) this.#indexUsageEvent(seq, threadId, at, serializedEvent)
      if (inboxEvent) this.#indexInboxEvent(seq, threadId, event, serializedEvent)
      if (userSubmissionId) this.#indexUserSubmission(seq, threadId, userSubmissionId)
      if (turnDiffId !== undefined) this.#indexTurnDiff(seq, threadId, turnDiffId)
      if (recovery) this.#indexRecoveryMutation(seq, threadId, recovery, serializedEvent)
      this.#db.exec('COMMIT')
      return seq
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /** Persist one window and retain each exact event encoding for its push. */
  appendBatchWithSerializedEvents(
    records: ReadonlyArray<{ threadId: string; event: DomainEvent }>,
  ): SerializedEventAppend[] {
    if (records.length === 0) return []
    const at = Date.now()
    return this.#transaction(() =>
      records.map(({ threadId, event }) => {
        const serializedEvent = JSON.stringify(event)
        return {
          seq: this.#appendEventPayload(threadId, event, at, serializedEvent),
          serializedEvent,
        }
      }),
    )
  }

  hasUserSubmission(threadId: string, itemId: string): boolean {
    return this.#hasUserSubmission.get(threadId, itemId) !== undefined
  }

  /**
   * Latest retained item boundary, scoped to its owning thread. A sub-agent's detail asks
   * for it every few seconds, so the history index bounds the rows read: none when it
   * covers the thread and never saw the item, else those from the item's first row on.
   */
  itemSnapshot(threadId: string, itemId: string): Item | undefined {
    const key = `i:${itemId}`
    const firstSeq = this.historyIndexed(threadId)
      ? this.historyKeyFirstSeqs(threadId, [key]).get(key)
      : 0
    if (firstSeq === undefined) return undefined
    const row = sqliteRow<{ payload: string }>(
      this.#itemSnapshot,
      threadId,
      firstSeq,
      JSON.stringify(itemId),
      itemId,
    )
    if (!row) return undefined
    const event = parseDomainEvent(row.payload, `item snapshot for thread ${threadId}`)
    return event?.type === 'item.started' || event?.type === 'item.completed'
      ? event.item
      : undefined
  }

  #insertEventRow(threadId: string, at: number, payload: string): number {
    const cached = this.#replaySnapshotCache.get(threadId)
    if (cached) cached.tail = false
    return Number(this.#insertEvent.run(threadId, at, payload).lastInsertRowid)
  }

  #appendEvent(threadId: string, event: DomainEvent, at: number): number {
    return this.#appendEventPayload(threadId, event, at, JSON.stringify(event))
  }

  #appendEventPayload(threadId: string, event: DomainEvent, at: number, payload: string): number {
    const seq = this.#insertEventRow(threadId, at, payload)
    if (event.type === 'item.delta') {
      // Callers hold a transaction; a rollback clears the remembered runs.
      if (!this.#continuesHistoryDeltaRun(threadId, event)) {
        this.#indexHistory(seq, threadId, event)
        this.#historyDeltaRuns.set(threadId, { itemId: event.itemId, turnId: event.turnId })
      }
      return seq
    }
    this.#indexHistory(seq, threadId, event)
    if (!this.#ephemeralThreads.has(threadId)) this.#indexEvent(seq, threadId, at, event)
    if (event.type === 'usage.updated') this.#indexUsageEvent(seq, threadId, at, payload)
    if (affectsInboxProjection(event)) this.#indexInboxEvent(seq, threadId, event, payload)
    const userSubmissionId = userSubmissionItemId(event)
    if (userSubmissionId) this.#indexUserSubmission(seq, threadId, userSubmissionId)
    if (event.type === 'diff.updated') this.#indexTurnDiff(seq, threadId, event.turnId)
    const recovery = recoveryMutation(event)
    if (recovery) this.#indexRecoveryMutation(seq, threadId, recovery, payload)
    return seq
  }

  /**
   * The thread's history, optionally only what happened after `afterSeq`.
   *
   * A client that was connected and fell behind asks for the tail; one opening
   * the thread fresh asks for all of it. Same call either way.
   */
  history(threadId: string, afterSeq = 0): Array<{ seq: number; event: DomainEvent }> {
    const entries: Array<{ seq: number; event: DomainEvent }> = []
    for (const row of sqliteRows<HistoryRow>(this.#threadHistory, threadId, afterSeq)) {
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event === undefined) continue
      entries.push({ seq: Number(row.seq), event })
    }
    return entries
  }

  // ---- history index -------------------------------------------------------
  //
  // `history_keys` holds, per thread, the first row that names each turn
  // (`t:<id>`) and item (`i:<id>`); `history_state_events` lists the rows a
  // newest page carries state from. Together they let a cold open read only
  // the end of the log (see history-tail.ts). Rows removed or retired later
  // leave entries behind, which only makes the reader read further back.

  /** Whether the index covers every row of the thread. */
  historyIndexed(threadId: string): boolean {
    return this.#historyIndexed.get(threadId, HISTORY_INDEX_COMPLETE_KEY) !== undefined
  }

  historyHasImportedTurns(threadId: string): boolean {
    return this.#historyImportedTurn.get(threadId) !== undefined
  }

  /**
   * Active rows before `beforeSeq`, oldest first, skipping unreadable ones:
   * the newest `limit` of them, or all from `fromSeq` on.
   */
  historyRowsBefore(
    threadId: string,
    beforeSeq: number,
    range: { limit: number } | { fromSeq: number },
  ): HistoryTailRows {
    const limit = 'limit' in range ? range.limit : -1
    const fromSeq = 'fromSeq' in range ? range.fromSeq : 0
    const rows = sqliteRows<HistoryRow>(
      this.#historyRowsBefore,
      threadId,
      fromSeq,
      beforeSeq,
      limit,
    )
    const entries: ReplayEntry[] = []
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]!
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event !== undefined) entries.push({ seq: Number(row.seq), event })
    }
    const oldest = rows.at(-1)
    return {
      entries,
      oldestSeq: oldest === undefined ? undefined : Number(oldest.seq),
      complete: limit >= 0 && rows.length < limit,
    }
  }

  /** The first row naming each key. A key the index never saw is absent. */
  historyKeyFirstSeqs(threadId: string, keys: readonly string[]): Map<string, number> {
    const firstSeqs = new Map<string, number>()
    if (keys.length === 0) return firstSeqs
    for (const row of sqliteRows<HistoryKeyRow>(
      this.#historyKeyFirstSeqs,
      threadId,
      JSON.stringify(keys),
    )) {
      firstSeqs.set(row.key, Number(row.first_seq))
    }
    return firstSeqs
  }

  /**
   * What the thread's rows before `seq` leave open, by the renderer's rules:
   * the latest usage, approvals since the last turn end or thread error, and
   * questions since the last thread error.
   */
  historyCarryBefore(threadId: string, seq: number): HistoryCarry {
    const usage = this.#lastHistoryStateEvent(threadId, 'usage.updated', seq)
    const error = this.#lastHistoryStateEvent(threadId, 'thread.error', seq)
    const completed = this.#lastHistoryStateEvent(threadId, 'turn.completed', seq)
    const approvals = this.#openHistoryRequests(
      threadId,
      'approval',
      Math.max(error?.seq ?? 0, completed?.seq ?? 0),
      seq,
    )
    const userInputs = this.#openHistoryRequests(threadId, 'user_input', error?.seq ?? 0, seq)
    return { ...(usage ? { usage } : {}), approvals, userInputs }
  }

  #lastHistoryStateEvent(
    threadId: string,
    type: DomainEvent['type'],
    beforeSeq: number,
  ): ReplayEntry | undefined {
    for (;;) {
      const row = sqliteRow<HistoryRow>(this.#historyStateBefore, threadId, type, beforeSeq)
      if (!row) return undefined
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event !== undefined) return { seq: Number(row.seq), event }
      beforeSeq = Number(row.seq)
    }
  }

  #openHistoryRequests(
    threadId: string,
    kind: 'approval' | 'user_input',
    afterSeq: number,
    beforeSeq: number,
  ): Map<string, ReplayEntry> {
    const open = new Map<string, ReplayEntry>()
    for (const row of sqliteRows<HistoryRow>(
      this.#historyStateBetween,
      threadId,
      `${kind}.requested`,
      `${kind}.resolved`,
      afterSeq,
      beforeSeq,
    )) {
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event?.type === 'approval.requested' || event?.type === 'user_input.requested') {
        open.set(event.request.id, { seq: Number(row.seq), event })
      } else if (event?.type === 'approval.resolved' || event?.type === 'user_input.resolved') {
        open.delete(event.id)
      }
    }
    return open
  }

  /**
   * Index a thread that predates the index. `entries` must be the thread's
   * whole history, read in the same synchronous step, so no row lands between.
   */
  backfillHistoryIndex(threadId: string, entries: readonly ReplayEntry[]): void {
    if (this.historyIndexed(threadId)) return
    const firstSeqs = new Map<string, number>()
    this.#transaction(() => {
      for (const { seq, event } of entries) {
        for (const key of historyIndexKeys(event)) {
          if (!firstSeqs.has(key)) firstSeqs.set(key, seq)
        }
        if (HISTORY_STATE_EVENT_TYPES.has(event.type)) {
          this.#insertHistoryStateEvent.run(threadId, event.type, seq)
        }
      }
      for (const [key, seq] of firstSeqs) this.#insertHistoryKey.run(threadId, key, seq)
      this.#markHistoryIndexed.run(threadId, HISTORY_INDEX_COMPLETE_KEY)
    })
  }

  /** Whether the thread's current replay is already parsed in memory. */
  hasTailReplaySnapshotInMemory(threadId: string): boolean {
    return this.#replaySnapshotCache.get(threadId)?.tail === true
  }

  /** Read the latest saved replay as an immutable base, even when a small tail is newer. */
  replaySnapshotBase(threadId: string): { seq: number; entries: ReplayEntry[] } | undefined {
    const cached = this.#replaySnapshotCache.get(threadId)
    if (cached) {
      this.#promoteCachedReplaySnapshot(threadId, cached)
      return { seq: cached.seq, entries: cached.entries }
    }
    const row = sqliteRow<ReplaySnapshotRow>(this.#readReplaySnapshotBase, threadId)
    if (!row) return undefined
    const seq = Number(row.seq)
    const entries = this.#cacheReplaySnapshot(
      threadId,
      seq,
      row.payload,
      seq === this.lastSeq(threadId),
    )
    return entries ? { seq, entries } : undefined
  }

  /**
   * The saved replay exactly as it stood at `seq`, even when newer events have
   * landed since. Every rewrite of older history deletes the snapshot, so a
   * replay still saved at that sequence describes the same older turns.
   */
  replaySnapshotAt(threadId: string, seq: number): ReplayEntry[] | undefined {
    const cached = this.#replaySnapshotCache.get(threadId)
    if (cached) {
      if (cached.seq !== seq) return undefined
      this.#promoteCachedReplaySnapshot(threadId, cached)
      return cached.entries
    }
    const row = sqliteRow<ReplaySnapshotRow>(this.#readReplaySnapshotBase, threadId)
    if (!row || Number(row.seq) !== seq) return undefined
    return this.#cacheReplaySnapshot(threadId, seq, row.payload, seq === this.lastSeq(threadId))
  }

  /** Preserve SQLite's JSON for the first response after a process restart. */
  tailReplaySnapshotForResponse(
    threadId: string,
  ): { entries: ReplayEntry[]; serializedEntries?: string | undefined } | undefined {
    const cached = this.#replaySnapshotCache.get(threadId)
    // The saved row holds the same replay, so it is no tail either.
    if (cached && !cached.tail) return undefined
    if (cached) {
      this.#promoteCachedReplaySnapshot(threadId, cached)
      return { entries: cached.entries }
    }
    const row = sqliteRow<ReplaySnapshotRow>(this.#readTailReplaySnapshot, threadId)
    if (!row) return undefined
    const entries = this.#cacheReplaySnapshot(threadId, Number(row.seq), row.payload, true)
    return entries ? { entries, serializedEntries: row.payload } : undefined
  }

  #cacheReplaySnapshot(
    threadId: string,
    seq: number,
    payload: string,
    tail: boolean,
  ): ReplayEntry[] | undefined {
    try {
      const entries = ReplaySnapshotSchema.parse(JSON.parse(payload))
      this.#rememberReplaySnapshot(threadId, seq, entries, payload.length, tail)
      return entries
    } catch {
      this.#deleteReplaySnapshot.run(threadId)
      this.#deleteCachedReplaySnapshot(threadId)
      return undefined
    }
  }

  #promoteCachedReplaySnapshot(threadId: string, cached: CachedReplaySnapshot): void {
    this.#replaySnapshotCache.delete(threadId)
    this.#replaySnapshotCache.set(threadId, cached)
  }

  #rememberReplaySnapshot(
    threadId: string,
    seq: number,
    entries: ReplayEntry[],
    characters: number,
    tail: boolean,
  ): void {
    this.#deleteCachedReplaySnapshot(threadId)
    if (characters > REPLAY_SNAPSHOT_CACHE_CHARACTER_LIMIT) return
    while (
      this.#replaySnapshotCache.size >= REPLAY_SNAPSHOT_CACHE_LIMIT ||
      this.#replaySnapshotCacheCharacters + characters > REPLAY_SNAPSHOT_CACHE_CHARACTER_LIMIT
    ) {
      const oldestThreadId = this.#replaySnapshotCache.keys().next().value
      if (oldestThreadId === undefined) break
      this.#deleteCachedReplaySnapshot(oldestThreadId)
    }
    this.#replaySnapshotCache.set(threadId, { seq, entries, characters, tail })
    this.#replaySnapshotCacheCharacters += characters
  }

  #deleteCachedReplaySnapshot(threadId: string): void {
    const cached = this.#replaySnapshotCache.get(threadId)
    if (!cached) return
    this.#replaySnapshotCache.delete(threadId)
    this.#replaySnapshotCacheCharacters -= cached.characters
  }

  /**
   * Cache only renderer-ready derived data; the event log remains authoritative.
   * `readToEnd` marks a replay built from every stored row: it stays the latest
   * even when `seq` names an older event because the newest rows are unreadable
   * or retired.
   */
  saveReplaySnapshot(
    threadId: string,
    seq: number,
    entries: ReadonlyArray<{ seq: number; event: DomainEvent }>,
    options: { readToEnd?: boolean } = {},
  ): string {
    const payload = JSON.stringify(entries)
    this.#writeReplaySnapshot.run(threadId, seq, payload)
    this.#pruneReplaySnapshots.run(REPLAY_SNAPSHOT_DISK_LIMIT)
    this.#rememberReplaySnapshot(
      threadId,
      seq,
      entries as ReplayEntry[],
      payload.length,
      options.readToEnd === true || seq === this.lastSeq(threadId),
    )
    return payload
  }

  /** Build only non-default sidebar status rows in one database read. */
  inboxProjections(): Map<string, InboxProjection> {
    const projections = new Map<string, InboxProjection>()
    for (const row of sqliteRows<ThreadEventRow>(this.#threadInboxEvents)) {
      const event = parseDomainEvent(row.payload, `inbox projections for thread ${row.thread_id}`)
      if (event === undefined) continue
      const projection = projections.get(row.thread_id) ?? emptyInboxProjection()
      applyInboxProjectionEvent(projection, event)
      if (isEmptyInboxProjection(projection)) projections.delete(row.thread_id)
      else projections.set(row.thread_id, projection)
    }
    return projections
  }

  /** The final provider-owned patch shown for one turn. */
  turnDiff(threadId: string, turnId: string): string | undefined {
    const row = sqliteRow<PayloadRow>(this.#readTurnDiff, threadId, turnId)
    if (!row) return undefined
    const event = parseDomainEvent(row.payload, `turn diff for thread ${threadId}`)
    return event?.type === 'diff.updated' ? event.diff : undefined
  }

  searchSessions(options: SessionSearchOptions): SessionSearchPage {
    const requestedLimit = options.limit ?? 25
    const limit = Number.isSafeInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), MAX_SEARCH_PAGE_SIZE)
      : 25
    const terms = searchTerms(options.query)
    if (terms.length === 0) return { results: [], nextCursor: null }
    const ftsQuery = toFtsQuery(terms)
    const cursor = decodeCursor(options.cursor)
    const parameters: Array<string | number> = [ftsQuery]
    let filterMask = 0

    if (options.projectPath) {
      filterMask |= 1
      parameters.push(options.projectPath)
    }
    if (options.provider) {
      filterMask |= 2
      parameters.push(options.provider)
    }

    const now = Date.now()
    this.#pruneSearchSnapshots(now, false)
    let snapshotId: string
    let snapshot: SearchSnapshot
    if (cursor) {
      snapshotId = cursor.snapshotId
      const retained = this.#searchSnapshots.get(snapshotId)
      if (!retained || retained.expiresAt <= now) {
        this.#searchSnapshots.delete(snapshotId)
        throw new Error('Search results expired. Search again.')
      }
      if (
        retained.ftsQuery !== ftsQuery ||
        retained.projectPath !== (options.projectPath ?? null) ||
        retained.provider !== (options.provider ?? null)
      ) {
        throw new Error('Search cursor does not match this query.')
      }
      retained.expiresAt = now + SEARCH_SNAPSHOT_TTL_MS
      this.#searchSnapshots.delete(snapshotId)
      this.#searchSnapshots.set(snapshotId, retained)
      snapshot = retained
    } else {
      const projectPath = options.projectPath ?? null
      const provider = options.provider ?? null
      let cached: [string, SearchSnapshot] | undefined
      for (const entry of this.#searchSnapshots) {
        const retained = entry[1]
        if (
          retained.revision === this.#searchRevision &&
          retained.ftsQuery === ftsQuery &&
          retained.projectPath === projectPath &&
          retained.provider === provider
        ) {
          cached = entry
          break
        }
      }
      if (cached) {
        snapshotId = cached[0]
        snapshot = cached[1]
        snapshot.expiresAt = now + SEARCH_SNAPSHOT_TTL_MS
        this.#searchSnapshots.delete(snapshotId)
        this.#searchSnapshots.set(snapshotId, snapshot)
      } else {
        this.#pruneSearchSnapshots(now, true)
        const selectSnapshot = this.#selectSearchSnapshot.get(filterMask)
        if (!selectSnapshot) throw new Error('search filter statement is unavailable')
        const row = sqliteRow<SearchRowIdsRow>(selectSnapshot, ...parameters)
        snapshotId = randomUUID()
        snapshot = {
          ftsQuery,
          terms,
          projectPath,
          provider,
          revision: this.#searchRevision,
          expiresAt: now + SEARCH_SNAPSHOT_TTL_MS,
          rowIds: parseSearchRowIds(row?.search_rowids ?? '[]'),
        }
        this.#searchSnapshots.set(snapshotId, snapshot)
      }
    }

    let position = cursor?.position ?? 0
    const rows: SearchResultRow[] = []
    // A retained ranking may outlive a project, thread, or indexed event.
    // Advance through its positions until there is a full visible page plus lookahead.
    while (rows.length <= limit && position < snapshot.rowIds.length) {
      const pageRowIds = searchRowIdPage(snapshot.rowIds, position, position + limit + 1)
      rows.push(
        ...sqliteRows<SearchResultRow>(
          this.#readSearchResults,
          position,
          JSON.stringify(pageRowIds),
        ).filter((row) => toProviderId(row.provider) !== undefined),
      )
      position += pageRowIds.length
    }

    const page = rows.slice(0, limit)
    const comparableTerms = terms.map(comparableSearchToken)
    const resultIds = encodeSearchResultIds(
      this.#searchResultKey,
      page.map((row) => Number(row.event_seq)),
    )
    const last = page.at(-1)
    const hasMore = rows.length > limit && last !== undefined
    const results: SessionSearchResult[] = []
    for (const [index, row] of page.entries()) {
      const provider = toProviderId(row.provider)
      if (provider === undefined) continue
      results.push({
        resultId: resultIds[index]!,
        projectPath: row.project_path,
        projectName: row.project_name,
        threadId: row.thread_id,
        threadTitle: row.thread_title,
        turnId: row.turn_id,
        provider,
        createdAt: Number(row.created_at),
        snippet: createSearchSnippetWithComparableTerms(row.text, comparableTerms),
      })
    }
    return {
      results,
      nextCursor: hasMore
        ? encodeCursor({
            snapshotId,
            position: Number(last.position),
          })
        : null,
    }
  }

  #pruneSearchSnapshots(now: number, reserveSlot: boolean): void {
    for (const [snapshotId, snapshot] of this.#searchSnapshots) {
      if (snapshot.expiresAt <= now) this.#searchSnapshots.delete(snapshotId)
    }
    const retainedCount = MAX_SEARCH_SNAPSHOTS - (reserveSlot ? 1 : 0)
    while (this.#searchSnapshots.size > retainedCount) {
      const oldestSnapshotId = this.#searchSnapshots.keys().next().value
      if (oldestSnapshotId === undefined) break
      this.#searchSnapshots.delete(oldestSnapshotId)
    }
  }

  /** Whether the thread's last indexed delta named the same item and turn. */
  #continuesHistoryDeltaRun(
    threadId: string,
    event: Extract<DomainEvent, { type: 'item.delta' }>,
  ): boolean {
    const run = this.#historyDeltaRuns.get(threadId)
    return run !== undefined && run.itemId === event.itemId && run.turnId === event.turnId
  }

  #indexHistory(seq: number, threadId: string, event: DomainEvent): void {
    for (const key of historyIndexKeys(event)) this.#insertHistoryKey.run(threadId, key, seq)
    if (HISTORY_STATE_EVENT_TYPES.has(event.type)) {
      this.#insertHistoryStateEvent.run(threadId, event.type, seq)
    }
  }

  #indexEvent(seq: number, threadId: string, at: number, event: DomainEvent): void {
    if (this.#ephemeralThreads.has(threadId)) return
    const entry = searchableEntry(event)
    if (!entry) return
    this.#indexSearchEntry(seq, threadId, at, entry)
  }

  #indexSearchEntry(seq: number, threadId: string, at: number, entry: SearchableEntry): void {
    const previousRevision = this.#searchRevision
    this.#insertSearchEntry.run(seq, threadId, seq, entry.turnId, entry.createdAt ?? at, entry.text)
    this.#searchRevision = previousRevision + 1
    if (this.#searchSnapshots.size === 0) return
    const thread = this.#threadCache.get(threadId)
    let tokens: string[] | undefined
    let tokensComputed = false
    for (const snapshot of this.#searchSnapshots.values()) {
      if (snapshot.revision !== previousRevision) continue
      if (
        thread &&
        ((snapshot.projectPath !== null && snapshot.projectPath !== thread.projectPath) ||
          (snapshot.provider !== null && snapshot.provider !== thread.provider))
      ) {
        snapshot.revision = this.#searchRevision
        continue
      }
      if (!tokensComputed) {
        tokens = asciiFtsTextTokens(entry.text)
        tokensComputed = true
      }
      if (!tokens) continue
      if (asciiFtsTokensDefinitelyMiss(snapshot.terms, tokens)) {
        snapshot.revision = this.#searchRevision
      }
    }
  }

  #indexUsageEvent(seq: number, threadId: string, at: number, payload: string): void {
    this.#insertUsageEvent.run(seq, threadId, at, payload)
  }

  #indexInboxEvent(seq: number, threadId: string, event: DomainEvent, payload: string): void {
    if (event.type === 'approval.requested' || event.type === 'user_input.requested') {
      this.#deleteInboxRequest.run(threadId, event.type, event.request.id)
      this.#insertInboxEvent.run(seq, threadId, payload)
      return
    }
    if (event.type === 'approval.resolved') {
      this.#deleteInboxRequest.run(threadId, 'approval.requested', event.id)
      return
    }
    if (event.type === 'user_input.resolved') {
      this.#deleteInboxRequest.run(threadId, 'user_input.requested', event.id)
      return
    }
    if (event.type === 'thread.error') {
      this.#deleteInboxStatus.run(threadId)
      this.#insertInboxEvent.run(seq, threadId, payload)
      return
    }
    if (event.type === 'turn.completed') {
      this.#deleteInboxStatus.run(threadId)
      if (event.status === 'failed') this.#insertInboxEvent.run(seq, threadId, payload)
    }
  }

  #indexUserSubmission(seq: number, threadId: string, itemId: string): void {
    this.#insertUserSubmission.run(threadId, itemId, seq)
  }

  #indexTurnDiff(seq: number, threadId: string, turnId: string): void {
    this.#insertTurnDiffEvent.run(seq, threadId, turnId)
  }

  #indexRecoveryMutation(
    seq: number,
    threadId: string,
    mutation: RecoveryMutation,
    payload: string,
  ): void {
    if (mutation.kind === 'start') {
      this.#upsertRecoveryStart.run(
        threadId,
        mutation.lifecycleKey,
        mutation.eventType,
        seq,
        payload,
        mutation.reopens ? 1 : 0,
      )
      return
    }
    if (mutation.kind === 'terminal') {
      this.#settleRecoveryLifecycle.run(threadId, mutation.lifecycleKey, seq)
      return
    }
    this.#upsertRecoveryError.run(threadId, seq)
  }

  #rebuildDerivedIndexes(rebuild: DerivedIndexRebuild): void {
    const eventTypes = new Set<DomainEvent['type']>()
    const include = (...types: DomainEvent['type'][]) => {
      for (const type of types) eventTypes.add(type)
    }
    if (rebuild.search) include('item.completed')
    if (rebuild.usage) include('usage.updated')
    if (rebuild.inbox) {
      include(
        'approval.requested',
        'approval.resolved',
        'user_input.requested',
        'user_input.resolved',
        'thread.error',
        'turn.completed',
      )
    }
    if (rebuild.userSubmission) include('item.started', 'item.completed')
    if (rebuild.turnDiff) include('diff.updated')
    if (rebuild.recovery) {
      include(
        'turn.started',
        'turn.completed',
        'thread.error',
        'item.started',
        'item.completed',
        'approval.requested',
        'approval.resolved',
        'user_input.requested',
        'user_input.resolved',
        'approval.review.started',
        'approval.review.completed',
      )
    }

    const types = [...eventTypes]
    const placeholders = types.map(() => '?').join(', ')
    const batch = this.#db.prepare(
      `SELECT seq, thread_id, at, payload FROM events
       WHERE seq > ?
         AND json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.type') IN (${placeholders})
         AND seq NOT IN (SELECT event_seq FROM provider_history_events WHERE active = 0)
       ORDER BY seq LIMIT 5000`,
    )
    const saveMigration = this.#db.prepare(
      `INSERT OR REPLACE INTO schema_migrations (name) VALUES (?)`,
    )
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      // Deleting every full-text row first tokenizes all of them again to
      // record deletions. A new table starts with an empty index.
      if (rebuild.search) this.#db.exec(`DROP TABLE session_search; ${SESSION_SEARCH_TABLE}`)
      if (rebuild.usage) this.#db.exec(`DELETE FROM usage_events`)
      if (rebuild.inbox) this.#db.exec(`DELETE FROM inbox_events`)
      if (rebuild.userSubmission) this.#db.exec(`DELETE FROM user_submission_items`)
      if (rebuild.turnDiff) this.#db.exec(`DELETE FROM turn_diff_events`)
      if (rebuild.recovery) {
        this.#db.exec(`DELETE FROM recovery_lifecycles; DELETE FROM recovery_errors`)
      }

      let cursor = 0
      for (;;) {
        const rows = sqliteRows<EventRow>(batch, cursor, ...types)
        if (rows.length === 0) break
        for (const row of rows) {
          const event = parseDomainEvent(
            row.payload,
            `derived index rebuild at event seq ${Number(row.seq)}`,
          )
          if (event === undefined) continue
          const seq = Number(row.seq)
          const at = Number(row.at)
          if (rebuild.search) this.#indexEvent(seq, row.thread_id, at, event)
          if (rebuild.usage && event.type === 'usage.updated') {
            this.#indexUsageEvent(seq, row.thread_id, at, row.payload)
          }
          if (rebuild.inbox && affectsInboxProjection(event)) {
            this.#indexInboxEvent(seq, row.thread_id, event, row.payload)
          }
          if (rebuild.userSubmission) {
            const itemId = userSubmissionItemId(event)
            if (itemId) this.#indexUserSubmission(seq, row.thread_id, itemId)
          }
          if (rebuild.turnDiff && event.type === 'diff.updated') {
            this.#indexTurnDiff(seq, row.thread_id, event.turnId)
          }
          if (rebuild.recovery) {
            const mutation = recoveryMutation(event)
            if (mutation) {
              this.#indexRecoveryMutation(seq, row.thread_id, mutation, row.payload)
            }
          }
        }
        cursor = Number(rows.at(-1)?.seq ?? cursor)
      }

      if (rebuild.search) {
        this.#db.exec(`INSERT INTO session_search (session_search) VALUES ('optimize')`)
        saveMigration.run(SEARCH_INDEX_VERSION)
      }
      if (rebuild.usage) saveMigration.run(USAGE_INDEX_VERSION)
      if (rebuild.inbox) saveMigration.run(INBOX_INDEX_VERSION)
      if (rebuild.userSubmission) saveMigration.run(USER_SUBMISSION_INDEX_VERSION)
      if (rebuild.turnDiff) saveMigration.run(TURN_DIFF_INDEX_VERSION)
      if (rebuild.recovery) saveMigration.run(RECOVERY_STATE_VERSION)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  #rebuildThreadRecoveryState(threadId: string): void {
    this.#db.prepare(`DELETE FROM recovery_lifecycles WHERE thread_id = ?`).run(threadId)
    this.#db.prepare(`DELETE FROM recovery_errors WHERE thread_id = ?`).run(threadId)
    const rows = sqliteRows<EventRow>(
      this.#db.prepare(
        `SELECT seq, thread_id, at, payload
         FROM events
         WHERE thread_id = ?
           AND seq NOT IN (SELECT event_seq FROM provider_history_events WHERE active = 0)
           AND json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.type') IN (
             'turn.started', 'turn.completed', 'thread.error',
             'item.started', 'item.completed',
             'approval.requested', 'approval.resolved',
             'user_input.requested', 'user_input.resolved',
             'approval.review.started', 'approval.review.completed'
           )
         ORDER BY seq`,
      ),
      threadId,
    )
    for (const row of rows) {
      const event = parseDomainEvent(row.payload, `recovery index rebuild for thread ${threadId}`)
      if (event === undefined) continue
      const mutation = recoveryMutation(event)
      if (mutation) {
        this.#indexRecoveryMutation(Number(row.seq), row.thread_id, mutation, row.payload)
      }
    }
  }

  #rebuildThreadInboxState(threadId: string): void {
    this.#deleteThreadInboxEvents.run(threadId)
    const rows = sqliteRows<EventRow>(
      this.#db.prepare(
        `SELECT seq, thread_id, at, payload
         FROM events
         WHERE thread_id = ?
           AND seq NOT IN (SELECT event_seq FROM provider_history_events WHERE active = 0)
           AND json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.type') IN (
             'approval.requested', 'approval.resolved',
             'user_input.requested', 'user_input.resolved',
             'thread.error', 'turn.completed'
           )
         ORDER BY seq`,
      ),
      threadId,
    )
    for (const row of rows) {
      const event = parseDomainEvent(row.payload, `inbox index rebuild for thread ${threadId}`)
      if (event === undefined) continue
      this.#indexInboxEvent(Number(row.seq), row.thread_id, event, row.payload)
    }
  }

  /** Read indexed usage rows rather than scanning every streamed event. */
  usageEvents(): StoredUsageEvent[] {
    const rows = sqliteRows<{
      thread_id: string
      at: SqliteInteger
      payload: string
      provider: string
      account_id: string | null
    }>(
      this.#db.prepare(
        `SELECT u.thread_id, u.at, u.payload, t.provider, t.account_id
         FROM usage_events u JOIN threads t ON t.id = u.thread_id
         ORDER BY u.thread_id, u.event_seq`,
      ),
    )
    const events: StoredUsageEvent[] = []
    for (const row of rows) {
      const provider = toProviderId(row.provider)
      if (!provider) continue
      const event = parseDomainEvent(row.payload, `usage history for thread ${row.thread_id}`)
      if (event?.type !== 'usage.updated') continue
      events.push({
        threadId: row.thread_id,
        provider,
        ...(row.account_id === null ? {} : { accountId: row.account_id }),
        at: Number(row.at),
        usage: event.usage,
      })
    }
    return events
  }

  /**
   * The thread's own total, and the day's total across the providers `counted`
   * accepts: every one unless the build leaves some out.
   */
  usageSummary(
    threadId: string,
    since: number,
    counted: (provider: ProviderId) => boolean = () => true,
  ): UsageSummary {
    const thread = this.thread(threadId)
    if (!thread) return { session: emptyUsage(), today: emptyUsage() }

    // The LIKE prefilter keeps SQLite from handing us every delta chunk ever
    // streamed just to find the rare usage rows; the type check below still
    // decides for real. Substring match, so key order in the payload is
    // irrelevant and a false positive costs one JSON.parse, not correctness.
    //
    // Two bounded scans instead of one unbounded one: the session total only
    // needs this thread's rows, and "today" only needs rows since midnight —
    // across every provider, because the user's day is not provider-scoped.
    const parseUsage = (payload: string, owner: string): UsageSample | undefined => {
      const event = parseDomainEvent(payload, `usage summary for thread ${owner}`)
      return event?.type === 'usage.updated'
        ? { total: withoutContext(event.usage), cumulative: event.usage.cumulative === true }
        : undefined
    }

    let session = emptyUsage()
    {
      const rows = sqliteRows<PayloadRow>(
        this.#db.prepare(
          `SELECT payload FROM usage_events
           WHERE thread_id = ? ORDER BY at, event_seq`,
        ),
        threadId,
      )
      let previous: UsageTotal | undefined
      for (const row of rows) {
        const sample = parseUsage(row.payload, threadId)
        if (!sample) continue
        const current = sample.total
        const increment = sample.cumulative ? usageIncrement(current, previous) : current
        if (sample.cumulative) previous = current
        session = addUsage(session, increment)
      }
    }

    let today = emptyUsage()
    {
      // Seed each thread with its last running total before the window, so a
      // running-total provider's first in-window increment is a diff, not the
      // whole session so far. A context reading can follow the total, so it
      // must not be the seed. The LIKE prefilter matches the serialized flag;
      // the parse below still decides.
      const previous = new Map<string, UsageTotal>()
      const seeds = sqliteRows<ThreadPayloadRow>(
        this.#db.prepare(
          `SELECT thread_id, payload FROM (
             SELECT thread_id, payload,
               ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY at DESC, event_seq DESC) AS position
             FROM usage_events WHERE at < ? AND payload LIKE '%"cumulative":true%'
           ) WHERE position = 1`,
        ),
        since,
      )
      for (const seed of seeds) {
        const usage = parseUsage(seed.payload, seed.thread_id)
        if (usage?.cumulative) previous.set(seed.thread_id, usage.total)
      }

      const rows = sqliteRows<ThreadPayloadRow & { provider: string }>(
        this.#db.prepare(
          `SELECT u.thread_id, u.payload, t.provider
           FROM usage_events u JOIN threads t ON t.id = u.thread_id
           WHERE u.at >= ?
           ORDER BY u.thread_id, u.at, u.event_seq`,
        ),
        since,
      )
      for (const row of rows) {
        const provider = toProviderId(row.provider)
        if (provider !== undefined && !counted(provider)) continue
        const sample = parseUsage(row.payload, row.thread_id)
        if (!sample) continue
        const current = sample.total
        const increment = sample.cumulative
          ? usageIncrement(current, previous.get(row.thread_id))
          : current
        if (sample.cumulative) previous.set(row.thread_id, current)
        today = addUsage(today, increment)
      }
    }

    return { session, today }
  }

  // ---- checkpoints -------------------------------------------------------

  recordCheckpointRepository(repoPath: string): void {
    this.#db.prepare('INSERT OR IGNORE INTO checkpoint_repositories(path) VALUES (?)').run(repoPath)
  }

  checkpointRepositories(): string[] {
    return sqliteRows<{ path: string }>(
      this.#db.prepare('SELECT path FROM checkpoint_repositories'),
    ).map((row) => row.path)
  }

  /** Include the hidden conversation tail needed to undo a restore. */
  checkpointReferences(): Array<{
    threadId: string
    projectPath: string
    worktreePath?: string
    commits: Set<string>
  }> {
    const result = new Map<
      string,
      { threadId: string; projectPath: string; worktreePath?: string; commits: Set<string> }
    >()
    const add = (threadId: string, commit: string) => {
      let entry = result.get(threadId)
      if (!entry) {
        const thread = sqliteRow<Pick<ThreadRow, 'project_path' | 'worktree_path'>>(
          this.#db.prepare('SELECT project_path, worktree_path FROM threads WHERE id = ?'),
          threadId,
        )
        if (!thread) return
        entry = {
          threadId,
          projectPath: thread.project_path,
          ...(thread.worktree_path ? { worktreePath: thread.worktree_path } : {}),
          commits: new Set(),
        }
        result.set(threadId, entry)
      }
      entry.commits.add(commit)
    }
    for (const row of sqliteRows<CheckpointRow>(this.#db.prepare('SELECT * FROM checkpoints')))
      add(row.thread_id, row.commit_sha)
    for (const row of sqliteRows<RestoreUndoRow>(this.#db.prepare('SELECT * FROM restore_undos'))) {
      add(row.thread_id, row.snapshot_commit)
      for (const checkpoint of StoredCheckpointRowsSchema.parse(JSON.parse(row.checkpoints_json)))
        add(row.thread_id, checkpoint.commit_sha)
    }
    return [...result.values()]
  }

  addCheckpoint(entry: {
    threadId: string
    seq: number
    commit: string
    label: string
  }): StoredCheckpoint {
    const createdAt = Date.now()
    const result = this.#db
      .prepare(
        `INSERT INTO checkpoints (thread_id, seq, commit_sha, label, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(entry.threadId, entry.seq, entry.commit, entry.label, createdAt)
    return { id: Number(result.lastInsertRowid), createdAt, ...entry }
  }

  checkpoints(threadId: string): StoredCheckpoint[] {
    return sqliteRows<CheckpointRow>(
      this.#db.prepare(`SELECT * FROM checkpoints WHERE thread_id = ? ORDER BY seq`),
      threadId,
    ).map((row) => {
      return {
        id: Number(row.id),
        threadId: row.thread_id,
        seq: Number(row.seq),
        commit: row.commit_sha,
        label: row.label,
        createdAt: Number(row.created_at),
      }
    })
  }

  checkpoint(id: number): StoredCheckpoint | undefined {
    const row = sqliteRow<CheckpointRow>(
      this.#db.prepare(`SELECT * FROM checkpoints WHERE id = ?`),
      id,
    )
    if (!row) return undefined
    return {
      id: Number(row.id),
      threadId: row.thread_id,
      seq: Number(row.seq),
      commit: row.commit_sha,
      label: row.label,
      createdAt: Number(row.created_at),
    }
  }

  /**
   * Drop everything after a point in the conversation.
   *
   * Rolling the files back without this would leave the thread describing work
   * that no longer exists on disk — the transcript and the repository telling
   * two different stories.
   */
  #truncateAfter(threadId: string, seq: number): void {
    this.#deleteReplaySnapshot.run(threadId)
    this.#deleteCachedReplaySnapshot(threadId)
    // Sequence numbers are never reused, so a client that saw a removed event
    // holds a cursor in (seq, through]. Widen the range across restores.
    this.#db
      .prepare(
        `UPDATE threads SET
           history_rewrite_after = MIN(COALESCE(history_rewrite_after, ?), ?),
           history_rewrite_through = MAX(COALESCE(history_rewrite_through, 0), removed.through)
         FROM (SELECT MAX(seq) AS through FROM events WHERE thread_id = ? AND seq > ?) AS removed
         WHERE id = ? AND removed.through IS NOT NULL`,
      )
      .run(seq, seq, threadId, seq, threadId)
    this.#db
      .prepare(
        `DELETE FROM session_search
         WHERE rowid IN (SELECT seq FROM events WHERE thread_id = ? AND seq > ?)`,
      )
      .run(threadId, seq)
    this.#searchRevision += 1
    this.#db.prepare(`DELETE FROM events WHERE thread_id = ? AND seq > ?`).run(threadId, seq)
    this.#db.prepare(`DELETE FROM checkpoints WHERE thread_id = ? AND seq > ?`).run(threadId, seq)
    // Keys whose first row was removed name no remaining row: the log keeps
    // nothing after `seq`. The complete mark (first_seq 0) stays.
    this.#db
      .prepare(`DELETE FROM history_keys WHERE thread_id = ? AND first_seq > ?`)
      .run(threadId, seq)
    this.#db
      .prepare(`DELETE FROM history_state_events WHERE thread_id = ? AND seq > ?`)
      .run(threadId, seq)
    this.#historyDeltaRuns.delete(threadId)
    // The inbox index keeps only current state. Rebuild this one thread so a
    // removed resolution or terminal event exposes the retained state again.
    this.#rebuildThreadInboxState(threadId)
    // Terminal rows are compact tombstones. Rebuild this one thread so a
    // removed terminal event exposes the retained start again.
    this.#rebuildThreadRecoveryState(threadId)
  }

  threadNeedsRestoreContext(threadId: string): boolean {
    return (
      this.#db
        .prepare('SELECT 1 FROM threads WHERE id = ? AND restore_context_pending = 1')
        .get(threadId) !== undefined
    )
  }

  clearThreadRestoreContext(threadId: string): void {
    this.#db.prepare('UPDATE threads SET restore_context_pending = 0 WHERE id = ?').run(threadId)
  }

  /**
   * A chat that continues an earlier one has not yet sent that conversation to
   * its agent. It goes with the first prompt the agent accepts, so it is part of
   * the provider's own session and survives a resume.
   */
  threadNeedsContinueContext(threadId: string): boolean {
    return (
      this.#db
        .prepare('SELECT 1 FROM threads WHERE id = ? AND continue_context_pending = 1')
        .get(threadId) !== undefined
    )
  }

  clearThreadContinueContext(threadId: string): void {
    this.#db.prepare('UPDATE threads SET continue_context_pending = 0 WHERE id = ?').run(threadId)
  }

  /**
   * Moves a chat to another provider's session. Everything that belongs to
   * the session it leaves goes: its resume identity and state, and its link to
   * the provider's saved copy, which stays the chat's own as a left session.
   * The conversation so far has not reached the new session yet; it goes with
   * the first prompt that session accepts (`threadNeedsHandover`), which also
   * covers an earlier chat this one continues and makes a restore notice moot.
   * A `carried` session started as a copy of the one the chat leaves and
   * already holds all of that.
   */
  moveThreadToProvider(
    threadId: string,
    next: {
      provider: ProviderId
      agent?: string | undefined
      accountId?: string | undefined
      providerSessionId: string
      carried?: boolean | undefined
    },
  ): void {
    const current = this.thread(threadId)
    if (!current) throw new Error('thread not found')
    this.#finishHiddenImports(threadId)
    this.#transaction(() => {
      // From here on the clean-up asks about every hidden row of the chat; these are replaced ones.
      if (!this.#hasMoved(threadId))
        this.#db
          .prepare(
            `UPDATE provider_history_events SET event_key = '${REPLACED_IMPORT_KEY}'
             WHERE thread_id = ? AND active = 0`,
          )
          .run(threadId)
      const left = current.providerSessionId ?? current.id
      if (left !== next.providerSessionId || current.provider !== next.provider) {
        this.#db
          .prepare(
            `INSERT INTO left_provider_sessions (provider, session_id, thread_id, left_at)
             VALUES (?, ?, ?, ?) ON CONFLICT(provider, session_id) DO NOTHING`,
          )
          .run(current.provider, left, threadId, Date.now())
      }
      this.#db
        .prepare(
          `UPDATE threads SET provider = ?, agent = ?, connection_id = NULL, account_id = ?,
             provider_session_id = ?, handover_pending = ?, continue_context_pending = 0,
             restore_context_pending = 0
           WHERE id = ?`,
        )
        .run(
          next.provider,
          next.agent ?? null,
          next.accountId ?? null,
          next.providerSessionId,
          next.carried ? 0 : 1,
          threadId,
        )
      this.#db.prepare('DELETE FROM thread_runtime_state WHERE thread_id = ?').run(threadId)
      this.#db.prepare('DELETE FROM provider_history WHERE thread_id = ?').run(threadId)
      // What the chat read from the session it left is its own from now on; still marked as
      // read from a provider, reading the new session would retire it. A carried session
      // is a copy that can hold those turns, and then reading it replaces them.
      if (!next.carried)
        this.#db
          .prepare('DELETE FROM provider_history_events WHERE thread_id = ? AND active = 1')
          .run(threadId)
    })
    const moved = (thread: StoredThread): StoredThread => {
      const { agent: _agent, connectionId: _connectionId, accountId: _accountId, ...rest } = thread
      return {
        ...rest,
        provider: next.provider,
        ...(next.agent === undefined ? {} : { agent: next.agent }),
        ...(next.accountId === undefined ? {} : { accountId: next.accountId }),
        providerSessionId: next.providerSessionId,
      }
    }
    this.#updateCachedThread(threadId, moved)
    this.#updateSidebarThread(threadId, (thread) => {
      const { agent: _agent, connectionId: _connectionId, accountId: _accountId, ...rest } = thread
      return {
        ...rest,
        provider: next.provider,
        ...(next.agent === undefined ? {} : { agent: next.agent }),
        ...(next.accountId === undefined ? {} : { accountId: next.accountId }),
      }
    })
  }

  /** The chat moved to another provider and its conversation has not gone there yet. */
  threadNeedsHandover(threadId: string): boolean {
    return (
      this.#db
        .prepare('SELECT 1 FROM threads WHERE id = ? AND handover_pending = 1')
        .get(threadId) !== undefined
    )
  }

  clearThreadHandover(threadId: string): void {
    this.#db.prepare('UPDATE threads SET handover_pending = 0 WHERE id = ?').run(threadId)
  }

  /** The handover did not reach the new session after all; the next prompt carries it again. */
  rearmThreadHandover(threadId: string): void {
    this.#db.prepare('UPDATE threads SET handover_pending = 1 WHERE id = ?').run(threadId)
  }

  /** Sessions of this provider that chats ran on before they moved elsewhere. */
  leftProviderSessions(provider: ProviderId): string[] {
    return sqliteRows<{ session_id: string }>(
      this.#db.prepare('SELECT session_id FROM left_provider_sessions WHERE provider = ?'),
      provider,
    ).map((row) => row.session_id)
  }

  /** Save and remove the conversation tail so a restore remains reversible. */
  saveRestoreUndo(threadId: string, seq: number, commit: string): string {
    this.#finishHiddenImports(threadId)
    const token = randomUUID()
    const events = sqliteRows<
      EventRow & { event_key: string | null; active: SqliteInteger | null }
    >(
      this.#db.prepare(
        `SELECT e.*, p.event_key, p.active FROM events e
         LEFT JOIN provider_history_events p ON p.event_seq = e.seq
         WHERE e.thread_id = ? AND e.seq > ? ORDER BY e.seq`,
      ),
      threadId,
      seq,
    )
    const checkpoints = sqliteRows<CheckpointRow>(
      this.#db.prepare(`SELECT * FROM checkpoints WHERE thread_id = ? AND seq > ? ORDER BY seq`),
      threadId,
      seq,
    )

    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#db.prepare(`DELETE FROM restore_undos WHERE thread_id = ?`).run(threadId)
      this.#db
        .prepare(
          `INSERT INTO restore_undos
             (token, thread_id, checkpoint_seq, snapshot_commit, events_json, checkpoints_json)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(token, threadId, seq, commit, JSON.stringify(events), JSON.stringify(checkpoints))
      this.#truncateAfter(threadId, seq)
      this.#db
        .prepare(
          `UPDATE threads SET restore_context_pending = 1,
             restored_at = MAX(COALESCE(restored_at, 0), ?) WHERE id = ?`,
        )
        .run(Date.now(), threadId)
      this.#db.exec('COMMIT')
      return token
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  restoreUndo(threadId: string, token: string): { commit: string } | undefined {
    const row = sqliteRow<SnapshotCommitRow>(
      this.#db.prepare(
        `SELECT snapshot_commit FROM restore_undos WHERE thread_id = ? AND token = ?`,
      ),
      threadId,
      token,
    )
    if (!row) return undefined
    return { commit: row.snapshot_commit }
  }

  /** Put back the exact event/checkpoint rows removed by the latest restore. */
  applyRestoreUndo(threadId: string, token: string): void {
    const row = sqliteRow<RestoreUndoRow>(
      this.#db.prepare(`SELECT * FROM restore_undos WHERE thread_id = ? AND token = ?`),
      threadId,
      token,
    )
    if (!row) throw new Error('restore can no longer be undone')
    if (this.lastSeq(threadId) > Number(row.checkpoint_seq)) {
      throw new Error('restore can only be undone before the session continues')
    }

    const events = StoredEventRowsSchema.parse(JSON.parse(row.events_json))
    const checkpoints = StoredCheckpointRowsSchema.parse(JSON.parse(row.checkpoints_json))

    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#deleteReplaySnapshot.run(threadId)
      this.#deleteCachedReplaySnapshot(threadId)
      const insertEvent = this.#db.prepare(
        `INSERT INTO events (seq, thread_id, at, payload) VALUES (?, ?, ?, ?)`,
      )
      const insertProviderEvent = this.#db.prepare(
        `INSERT INTO provider_history_events (thread_id, event_key, event_seq, active)
         VALUES (?, ?, ?, ?)`,
      )
      for (const event of events) {
        insertEvent.run(event.seq, event.thread_id, event.at, event.payload)
        if (event.event_key != null) {
          insertProviderEvent.run(event.thread_id, event.event_key, event.seq, event.active ?? 1)
          if (event.active === 0) continue
        }
        // The row is restored verbatim even when this build cannot read it —
        // the transcript is the user's; only derived indexing is skipped.
        const parsed = parseDomainEvent(
          event.payload,
          `restored transcript for thread ${event.thread_id}`,
        )
        if (parsed === undefined) continue
        this.#indexHistory(event.seq, event.thread_id, parsed)
        this.#indexEvent(event.seq, event.thread_id, event.at, parsed)
        if (parsed.type === 'usage.updated') {
          this.#indexUsageEvent(event.seq, event.thread_id, event.at, event.payload)
        }
        if (affectsInboxProjection(parsed)) {
          this.#indexInboxEvent(event.seq, event.thread_id, parsed, event.payload)
        }
        const userSubmissionId = userSubmissionItemId(parsed)
        if (userSubmissionId) {
          this.#indexUserSubmission(event.seq, event.thread_id, userSubmissionId)
        }
        if (parsed.type === 'diff.updated') {
          this.#indexTurnDiff(event.seq, event.thread_id, parsed.turnId)
        }
        const recovery = recoveryMutation(parsed)
        if (recovery) {
          this.#indexRecoveryMutation(event.seq, event.thread_id, recovery, event.payload)
        }
      }
      const insertCheckpoint = this.#db.prepare(
        `INSERT INTO checkpoints (id, thread_id, seq, commit_sha, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      for (const checkpoint of checkpoints) {
        insertCheckpoint.run(
          checkpoint.id,
          checkpoint.thread_id,
          checkpoint.seq,
          checkpoint.commit_sha,
          checkpoint.label,
          checkpoint.created_at,
        )
      }
      this.#db.prepare(`DELETE FROM restore_undos WHERE token = ?`).run(token)
      this.#db.prepare('UPDATE threads SET restore_context_pending = 1 WHERE id = ?').run(threadId)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  lastSeq(threadId: string): number {
    const row = sqliteRow<MaxSequenceRow>(this.#lastSequence, threadId)
    const seq = row?.seq ?? null
    return seq ? Number(seq) : 0
  }
}

function searchableEntry(event: DomainEvent): SearchableEntry | undefined {
  if (event.type !== 'item.completed') return undefined
  const { item } = event
  const text =
    item.type === 'message'
      ? item.text
      : item.type === 'command'
        ? [item.command, item.text].filter(Boolean).join('\n')
        : item.type === 'tool_call' || item.type === 'error'
          ? item.text
          : undefined
  if (!text?.trim()) return undefined
  return {
    turnId: item.turnId,
    createdAt: item.createdAt,
    text: item.type === 'message' ? text : boundedSearchText(text),
  }
}

function boundedSearchText(text: string): string {
  if (text.length <= SEARCH_OUTPUT_HEAD_CHARACTERS + SEARCH_OUTPUT_TAIL_CHARACTERS) return text
  let headEnd = SEARCH_OUTPUT_HEAD_CHARACTERS
  if (isHighSurrogate(text.charCodeAt(headEnd - 1))) headEnd -= 1
  let tailStart = text.length - SEARCH_OUTPUT_TAIL_CHARACTERS
  if (isHighSurrogate(text.charCodeAt(tailStart - 1))) tailStart += 1
  return `${text.slice(0, headEnd)}\n…\n${text.slice(tailStart)}`
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/** What the user wrote, of an event that holds a prompt. */
function promptText(event: DomainEvent): string | undefined {
  if (event.type !== 'item.started' && event.type !== 'item.completed') return undefined
  return event.item.type === 'message' && event.item.role === 'user' ? event.item.text : undefined
}

function userSubmissionItemId(event: DomainEvent): string | undefined {
  if (event.type !== 'item.started' && event.type !== 'item.completed') return undefined
  return event.item.type === 'message' && event.item.role === 'user' ? event.item.id : undefined
}

function recoveryMutation(event: DomainEvent): RecoveryMutation | undefined {
  switch (event.type) {
    case 'turn.started':
      return {
        kind: 'start',
        eventType: event.type,
        lifecycleKey: `turn:${event.turn.id}`,
      }
    case 'turn.completed':
      return { kind: 'terminal', lifecycleKey: `turn:${event.turnId}` }
    case 'item.started':
      return {
        kind: 'start',
        eventType: event.type,
        lifecycleKey: `item:${event.item.id}`,
      }
    case 'item.completed':
      // A background agent can outlive both its launcher and its parent turn.
      if (event.item.subagent?.state === 'running')
        return {
          kind: 'start',
          eventType: event.type,
          lifecycleKey: `item:${event.item.id}`,
          reopens: true,
        }
      return { kind: 'terminal', lifecycleKey: `item:${event.item.id}` }
    // A request id asked again after its answer is a new question (a retried
    // command reuses its id), not a late echo like an item started after it
    // completed, so it reopens the lifecycle.
    case 'approval.requested':
      return {
        kind: 'start',
        eventType: event.type,
        lifecycleKey: `approval:${event.request.id}`,
        reopens: true,
      }
    case 'approval.resolved':
      return { kind: 'terminal', lifecycleKey: `approval:${event.id}` }
    case 'user_input.requested':
      return {
        kind: 'start',
        eventType: event.type,
        lifecycleKey: `input:${event.request.id}`,
        reopens: true,
      }
    case 'user_input.resolved':
      return { kind: 'terminal', lifecycleKey: `input:${event.id}` }
    case 'approval.review.started':
      return {
        kind: 'start',
        eventType: event.type,
        lifecycleKey: `review:${event.review.id}`,
      }
    case 'approval.review.completed':
      return { kind: 'terminal', lifecycleKey: `review:${event.review.id}` }
    case 'thread.error':
      return { kind: 'error' }
    default:
      return undefined
  }
}

/** The terminal events that settle every lifecycle a dead runtime left open. */
function interruptedLifecycleEvents(
  state: InterruptedThreadState,
  at: number,
  launchedSubagents = true,
): DomainEvent[] {
  const events: DomainEvent[] = []
  for (const item of state.activeItems.values()) {
    // Only a sub-agent's row stays open after its launching call completed.
    if (!launchedSubagents && item.subagent && item.status !== 'started') continue
    // Omitting text preserves every persisted delta when the renderer
    // folds this terminal item over the streamed version.
    const { text: _streamedText, ...started } = item
    events.push({
      type: 'item.completed',
      item: {
        ...(item.status === 'started' ? { ...started, status: 'failed' as const } : item),
        ...(item.subagent?.state === 'running'
          ? { subagent: { ...item.subagent, state: 'interrupted' as const } }
          : {}),
      },
    })
  }
  for (const id of state.approvals) events.push({ type: 'approval.resolved', id })
  for (const id of state.userInputs) events.push({ type: 'user_input.resolved', id })
  for (const review of state.reviews.values()) {
    if (review.status !== 'in_progress') continue
    events.push({
      type: 'approval.review.completed',
      review: { ...review, status: 'aborted', completedAt: at },
    })
  }
  for (const turnId of state.openTurns) {
    events.push({ type: 'turn.completed', turnId, status: 'interrupted' })
  }
  return events
}

function encodeSearchResultIds(key: Buffer, eventSeqs: number[]): string[] {
  const source = Buffer.alloc(eventSeqs.length * 16)
  for (const [index, eventSeq] of eventSeqs.entries()) {
    source[index * 16] = 1
    source.writeBigUInt64BE(BigInt(eventSeq), index * 16 + 8)
  }
  const cipher = createCipheriv('aes-256-ecb', key, null)
  cipher.setAutoPadding(false)
  const encoded = Buffer.concat([cipher.update(source), cipher.final()])
  return eventSeqs.map(
    (_, index) => `sr1_${encoded.subarray(index * 16, (index + 1) * 16).toString('base64url')}`,
  )
}

function searchTerms(query: string): string[] {
  const terms = query.normalize('NFKC').toLowerCase().match(SEARCH_TOKEN) ?? []
  return [...new Set(terms)]
}

function asciiFtsTextTokens(value: string): string[] | undefined {
  if (value.length > SEARCH_SNAPSHOT_REUSE_SCAN_LIMIT || !ASCII_SEARCH_TEXT.test(value)) {
    return undefined
  }
  return value.toLowerCase().match(ASCII_FTS_TEXT_TOKEN) ?? []
}

function asciiFtsTokensDefinitelyMiss(search: readonly string[], text: readonly string[]): boolean {
  for (const term of search) {
    if (!ASCII_FTS_SEARCH_TERM.test(term)) continue
    if (!text.some((token) => token.startsWith(term))) return true
  }
  return false
}

function toFtsQuery(terms: readonly string[]): string {
  return terms.map((term) => `("${term}" OR "${term}"*)`).join(' AND ')
}

function encodeCursor(cursor: SearchCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

function decodeCursor(cursor: string | undefined): SearchCursor | undefined {
  if (!cursor) return undefined
  try {
    return SearchCursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')))
  } catch {
    return undefined
  }
}

export function createSearchSnippet(
  value: string,
  terms: readonly string[],
): SessionSearchResult['snippet'] {
  return createSearchSnippetWithComparableTerms(value, terms.map(comparableSearchToken))
}

function createSearchSnippetWithComparableTerms(
  value: string,
  comparableTerms: readonly string[],
): SessionSearchResult['snippet'] {
  const asciiMatcher = asciiSnippetMatcher(value, comparableTerms)
  if (asciiMatcher) return createAsciiSearchSnippet(value, comparableTerms, asciiMatcher)

  const tokenLimit = 24
  const recentLimit = tokenLimit - 1
  const recent: SearchSnippetToken[] = []
  const firstTokens: SearchSnippetToken[] = []
  const iterator = value.matchAll(SEARCH_TOKEN)[Symbol.iterator]()
  let recentStart = 0
  let tokenCount = 0
  let firstMatch = -1
  let selectedPriorCount = 0
  let preceding: SearchSnippetToken[] = []
  let tokens: SearchSnippetToken[] | undefined
  let endsAtValueEnd = true

  while (true) {
    const next = iterator.next()
    if (next.done) break
    const match = next.value
    const start = match.index
    const text = match[0]
    const token = {
      start,
      end: start + text.length,
      highlighted: comparableTerms.some((term) => comparableSearchToken(text).startsWith(term)),
    }
    const tokenIndex = tokenCount
    tokenCount += 1

    if (tokens) {
      tokens.push(token)
      if (tokens.length < tokenLimit) continue
      endsAtValueEnd = iterator.next().done === true
      break
    }

    if (firstTokens.length < tokenLimit) firstTokens.push(token)
    if (token.highlighted) {
      firstMatch = tokenIndex
      preceding =
        recentStart === 0
          ? recent.slice()
          : [...recent.slice(recentStart), ...recent.slice(0, recentStart)]
      selectedPriorCount = Math.min(6, preceding.length)
      tokens = [...preceding.slice(-selectedPriorCount), token]
      continue
    }

    if (recent.length < recentLimit) recent.push(token)
    else {
      recent[recentStart] = token
      recentStart = (recentStart + 1) % recentLimit
    }
  }

  if (tokenCount === 0) return [{ text: value, highlighted: false }]

  let firstToken = 0
  if (!tokens) {
    tokens = firstTokens
    endsAtValueEnd = tokenCount <= tokenLimit
  } else {
    if (endsAtValueEnd && tokens.length < tokenLimit) {
      const unselectedPriorCount = preceding.length - selectedPriorCount
      const additionalPriorCount = Math.min(tokenLimit - tokens.length, unselectedPriorCount)
      if (additionalPriorCount > 0) {
        const end = preceding.length - selectedPriorCount
        tokens = [...preceding.slice(end - additionalPriorCount, end), ...tokens]
        selectedPriorCount += additionalPriorCount
      }
    }
    firstToken = firstMatch - selectedPriorCount
  }

  return formatSearchSnippet(value, tokens, firstToken === 0, endsAtValueEnd)
}

function asciiSnippetMatcher(
  value: string,
  comparableTerms: readonly string[],
): RegExp | undefined {
  if (
    comparableTerms.length === 0 ||
    !comparableTerms.every((term) => ASCII_COMPARABLE_SEARCH_TERM.test(term))
  ) {
    return undefined
  }
  const matcher = new RegExp(comparableTerms.join('|'), 'gi')
  const firstRawMatch = matcher.exec(value)
  if (firstRawMatch && firstRawMatch.index < ASCII_SNIPPET_SCAN_THRESHOLD) return undefined
  if (!ASCII_SEARCH_TEXT.test(value)) return undefined
  matcher.lastIndex = 0
  return matcher
}

function createAsciiSearchSnippet(
  value: string,
  comparableTerms: readonly string[],
  matcher: RegExp,
): SessionSearchResult['snippet'] {
  const firstMatch = firstAsciiSearchMatch(value, matcher)
  if (firstMatch === undefined) {
    const tokens = nextAsciiSearchTokens(value, 0, 25)
    return formatSearchSnippet(
      value,
      highlightAsciiSearchTokens(value, tokens.slice(0, 24), comparableTerms),
      true,
      tokens.length <= 24,
    )
  }

  const matched = nextAsciiSearchToken(value, firstMatch)
  if (!matched) return [{ text: value, highlighted: false }]

  const previous: SearchSnippetToken[] = []
  let cursor = matched.start
  while (previous.length < 24) {
    const token = previousAsciiSearchToken(value, cursor)
    if (!token) break
    previous.push(token)
    cursor = token.start
  }
  const following = nextAsciiSearchTokens(value, matched.end, 24)
  const selectedFollowingCount = Math.min(17, following.length)
  const selectedPriorCount = Math.min(23 - selectedFollowingCount, previous.length)
  const selected = [
    ...previous.slice(0, selectedPriorCount).reverse(),
    matched,
    ...following.slice(0, 23 - selectedPriorCount),
  ]
  const selectedFollowing = selected.length - selectedPriorCount - 1
  return formatSearchSnippet(
    value,
    highlightAsciiSearchTokens(value, selected, comparableTerms),
    previous.length <= selectedPriorCount,
    following.length <= selectedFollowing,
  )
}

function firstAsciiSearchMatch(value: string, matcher: RegExp): number | undefined {
  let match = matcher.exec(value)
  while (match) {
    if (isAsciiSearchTokenStart(value, match.index)) return match.index
    match = matcher.exec(value)
  }
  return undefined
}

function isAsciiSearchTokenStart(value: string, index: number): boolean {
  let cursor = index - 1
  while (cursor >= 0 && value.charCodeAt(cursor) === 95) cursor -= 1
  return cursor < 0 || !isAsciiSearchTokenInitial(value.charCodeAt(cursor))
}

function nextAsciiSearchTokens(value: string, from: number, limit: number): SearchSnippetToken[] {
  const tokens: SearchSnippetToken[] = []
  let cursor = from
  while (tokens.length < limit) {
    const token = nextAsciiSearchToken(value, cursor)
    if (!token) break
    tokens.push(token)
    cursor = token.end
  }
  return tokens
}

function nextAsciiSearchToken(value: string, from: number): SearchSnippetToken | undefined {
  let start = from
  while (start < value.length && !isAsciiSearchTokenInitial(value.charCodeAt(start))) start += 1
  if (start >= value.length) return undefined
  let end = start + 1
  while (end < value.length && isAsciiSearchTokenContinuation(value.charCodeAt(end))) end += 1
  return { start, end, highlighted: false }
}

function previousAsciiSearchToken(value: string, before: number): SearchSnippetToken | undefined {
  let end = before
  while (end > 0) {
    let cursor = end - 1
    while (cursor >= 0 && !isAsciiSearchTokenContinuation(value.charCodeAt(cursor))) cursor -= 1
    if (cursor < 0) return undefined
    const tokenEnd = cursor + 1
    while (cursor >= 0 && isAsciiSearchTokenContinuation(value.charCodeAt(cursor))) cursor -= 1
    const runStart = cursor + 1
    let start = runStart
    while (start < tokenEnd && !isAsciiSearchTokenInitial(value.charCodeAt(start))) start += 1
    if (start < tokenEnd) return { start, end: tokenEnd, highlighted: false }
    end = runStart
  }
  return undefined
}

function isAsciiSearchTokenInitial(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isAsciiSearchTokenContinuation(code: number): boolean {
  return code === 95 || isAsciiSearchTokenInitial(code)
}

function highlightAsciiSearchTokens(
  value: string,
  tokens: readonly SearchSnippetToken[],
  comparableTerms: readonly string[],
): SearchSnippetToken[] {
  return tokens.map((token) => ({
    ...token,
    highlighted: comparableTerms.some((term) =>
      value.slice(token.start, token.end).toLowerCase().startsWith(term),
    ),
  }))
}

function formatSearchSnippet(
  value: string,
  tokens: readonly SearchSnippetToken[],
  startsAtValueStart: boolean,
  endsAtValueEnd: boolean,
): SessionSearchResult['snippet'] {
  if (tokens.length === 0) return [{ text: value, highlighted: false }]
  const start = startsAtValueStart ? 0 : tokens[0]!.start
  const end = endsAtValueEnd ? value.length : tokens.at(-1)!.end
  const parts: SessionSearchResult['snippet'] = []
  const append = (text: string, highlighted: boolean) => {
    if (!text) return
    const previous = parts.at(-1)
    if (previous?.highlighted === highlighted) previous.text += text
    else parts.push({ text, highlighted })
  }

  if (start > 0) append('… ', false)
  let cursor = start
  for (const token of tokens) {
    append(value.slice(cursor, token.start), false)
    append(value.slice(token.start, token.end), token.highlighted)
    cursor = token.end
  }
  append(value.slice(cursor, end), false)
  if (end < value.length) append(' …', false)
  return parts.length > 0 ? parts : [{ text: value, highlighted: false }]
}

function comparableSearchToken(value: string): string {
  if (ASCII_SEARCH_TOKEN.test(value)) return value.toLowerCase()
  return value.normalize('NFKD').toLowerCase().replace(SEARCH_COMBINING_MARK, '')
}

type UsageTotal = Omit<Usage, 'contextWindow' | 'model' | 'cumulative' | 'inputIncludesCached'>

function emptyUsage(): UsageTotal {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  }
}

function withoutContext(usage: Usage): UsageTotal {
  const {
    contextWindow: _contextWindow,
    model: _model,
    cumulative: _cumulative,
    inputIncludesCached: _inputIncludesCached,
    ...total
  } = usage
  // ACP can report context occupancy and cumulative cost without end-turn
  // token accounting. Keep the cost, but don't turn "tokens currently in
  // context" into tokens processed by the session summary.
  return usage.contextWindow &&
    total.inputTokens === 0 &&
    total.cachedInputTokens === 0 &&
    total.outputTokens === 0 &&
    total.reasoningTokens === 0
    ? { ...total, totalTokens: 0 }
    : total
}

function addUsage(left: UsageTotal, right: UsageTotal): UsageTotal {
  const hasCost = left.costUsd !== undefined || right.costUsd !== undefined
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    reasoningTokens: left.reasoningTokens + right.reasoningTokens,
    totalTokens: left.totalTokens + right.totalTokens,
    ...(hasCost ? { costUsd: (left.costUsd ?? 0) + (right.costUsd ?? 0) } : {}),
  }
}

function usageIncrement(current: UsageTotal, previous = emptyUsage()): UsageTotal {
  const delta = (now: number, before: number) => (now >= before ? now - before : now)
  const costUsd =
    current.costUsd === undefined ? undefined : delta(current.costUsd, previous.costUsd ?? 0)
  return {
    inputTokens: delta(current.inputTokens, previous.inputTokens),
    cachedInputTokens: delta(current.cachedInputTokens, previous.cachedInputTokens),
    outputTokens: delta(current.outputTokens, previous.outputTokens),
    reasoningTokens: delta(current.reasoningTokens, previous.reasoningTokens),
    totalTokens: delta(current.totalTokens, previous.totalTokens),
    ...(!(costUsd === undefined) ? { costUsd } : {}),
  }
}

function toProject(row: ProjectRow): StoredProject {
  return {
    path: row.path,
    name: row.name,
    pinned: row.pinned === 1,
    createdAt: Number(row.created_at),
  }
}

function toQueuedTurn(row: QueuedTurnRow): StoredQueuedTurn | undefined {
  let payload: z.infer<typeof StoredQueuedTurnPayloadSchema> | undefined
  try {
    const parsed = StoredQueuedTurnPayloadSchema.safeParse(JSON.parse(row.payload))
    if (parsed.success) payload = parsed.data
  } catch {
    // Malformed JSON falls through to the same tombstone below.
  }
  if (payload === undefined) {
    // A queued prompt only a newer build can read. There is no honest
    // fallback for missing text, so the row becomes a tombstone: still
    // stored, skipped by list reads, never dispatched half-read.
    console.warn(
      `[store] skipped a queued turn this build cannot read (thread ${row.thread_id}, queue ${row.queue_id})`,
    )
    return undefined
  }
  return {
    id: row.queue_id,
    threadId: row.thread_id,
    ...(row.client_submission_id === null ? {} : { clientSubmissionId: row.client_submission_id }),
    text: payload.text,
    attachments: payload.attachments,
    options: payload.options,
    createdAt: Number(row.created_at),
    intent: queuedTurnIntent(row.intent),
    ...(payload.channel ? { channel: payload.channel } : {}),
  }
}

/**
 * Read one stored event without letting a row this build cannot interpret
 * deny the rest of the log. The table is shared across builds: a payload a
 * newer version wrote fails this schema, and the row becomes a tombstone —
 * still stored, skipped by every reader.
 */
function parseDomainEvent(serialized: string, context: string): DomainEvent | undefined {
  let value: unknown
  try {
    value = JSON.parse(serialized)
  } catch {
    console.warn(`[store] ${context}: skipped a stored event with malformed JSON`)
    return undefined
  }
  // item.delta stays hand-checked: hundreds a second and zod never sees them.
  if (value !== null && typeof value === 'object') {
    const event = value as Record<string, unknown>
    if (
      event.type === 'item.delta' &&
      typeof event.turnId === 'string' &&
      typeof event.itemId === 'string' &&
      typeof event.textDelta === 'string'
    ) {
      return {
        type: 'item.delta',
        turnId: event.turnId,
        itemId: event.itemId,
        textDelta: event.textDelta,
      }
    }
  }
  const parsed = DomainEventSchema.safeParse(value)
  if (parsed.success) return parsed.data
  const type =
    value !== null && typeof value === 'object' ? (value as { type?: unknown }).type : undefined
  console.warn(
    `[store] ${context}: skipped a stored event this build cannot read` +
      (typeof type === 'string' ? ` (type '${type}')` : ''),
  )
  return undefined
}

/**
 * Unknown providers already reported. Readers such as the usage history call
 * toProviderId once per row, so one such thread would otherwise log the same
 * line for each of its events.
 */
const warnedUnknownProviders = new Set<string>()

function toProviderId(provider: string): ProviderId | undefined {
  switch (provider) {
    case 'codex':
    case 'claude-code':
    case 'grok':
      return provider
    default: {
      const parsed = ProviderIdSchema.safeParse(provider)
      if (parsed.success) return parsed.data
      // A provider this build does not ship: a newer build, or one that lives
      // only on the nightly branch. The row stays stored; readers skip it
      // rather than die on it.
      if (!warnedUnknownProviders.has(provider)) {
        warnedUnknownProviders.add(provider)
        console.warn(`[store] skipped a thread row with unknown provider '${provider}'`)
      }
      return undefined
    }
  }
}

function isLifecycleReason(reason: string): reason is 'manual' | 'inactivity' | 'change_request' {
  return reason === 'manual' || reason === 'inactivity' || reason === 'change_request'
}

function isNonnegativeInteger(value: number): boolean {
  return Number.isInteger(value) && value >= 0
}

const ACTIVE_LIFECYCLE = Object.freeze({ state: 'active' as const, keepActive: false })
const KEPT_ACTIVE_LIFECYCLE = Object.freeze({ state: 'active' as const, keepActive: true })

function activeLifecycle(keepActive: boolean, wokeAt: number | undefined): ThreadLifecycle {
  if (wokeAt === undefined) return keepActive ? KEPT_ACTIVE_LIFECYCLE : ACTIVE_LIFECYCLE
  return { state: 'active', keepActive, wokeAt }
}

/** Corrupt stored timestamps normalize to 0 rather than fail the whole row. */
function storedTimestamp(value: SqliteInteger): number {
  const parsed = Number(value)
  return isNonnegativeInteger(parsed) ? parsed : 0
}

function toActiveLifecycle(row: ActiveLifecycleRow): ThreadLifecycle {
  const wokeAt = row.woke_at === null ? undefined : Number(row.woke_at)
  return activeLifecycle(
    row.keep_active === 1,
    wokeAt !== undefined && isNonnegativeInteger(wokeAt) ? wokeAt : undefined,
  )
}

function toThreadLifecycle(row: ThreadLifecycleRow): ThreadLifecycle {
  if (row.lifecycle_state === 'settled') {
    const reason = row.lifecycle_reason ?? 'manual'
    return {
      state: 'settled',
      settledAt: storedTimestamp(row.lifecycle_at ?? row.created_at),
      reason: isLifecycleReason(reason) ? reason : 'manual',
    }
  }

  if (row.lifecycle_state === 'snoozed') {
    return {
      state: 'snoozed',
      snoozedAt: storedTimestamp(row.lifecycle_at ?? row.created_at),
      wakeAt: storedTimestamp(row.wake_at ?? row.created_at),
    }
  }

  if (row.lifecycle_state === 'active') {
    return toActiveLifecycle(row)
  }

  // A lifecycle state only a newer build understands: report the thread as
  // plainly active rather than hide it or fail every list it appears in.
  console.warn(`[store] unknown lifecycle state '${row.lifecycle_state}', treating as active`)
  return activeLifecycle(row.keep_active === 1, undefined)
}

function toSidebarThread(row: SidebarThreadRow): StoredSidebarThread | undefined {
  const provider = toProviderId(row.provider)
  // A thread this build cannot attribute stays in the table; it just has no
  // honest place in a sidebar rendered from the provider contract.
  if (provider === undefined) return undefined
  return {
    id: row.id,
    projectPath: row.project_path,
    provider,
    ...(row.agent === null ? {} : { agent: row.agent }),
    ...(row.connection_id === null ? {} : { connectionId: row.connection_id }),
    ...(row.account_id === null ? {} : { accountId: row.account_id }),
    title: row.title,
    pinned: row.pinned === 1,
    createdAt: Number(row.created_at),
    ...(row.closed_at === null ? {} : { closedAt: Number(row.closed_at) }),
    ...(row.worktree_branch === null ? {} : { worktreeBranch: row.worktree_branch }),
    lifecycle: toThreadLifecycle(row),
    unread: row.unread === 1,
    ...(row.continued_from === null ? {} : { continuedFrom: row.continued_from }),
    ...(row.settings_model ? { model: row.settings_model } : {}),
    lastActiveAt: Number(row.last_active_at),
  }
}

function toThread(row: ThreadRow): StoredThread | undefined {
  // Null timestamps (rows migrated before these columns existed) must not
  // become NaN — a snoozed thread with NaN wakeAt can never be woken.
  const lifecycle = toThreadLifecycle(row)
  const provider = toProviderId(row.provider)
  if (provider === undefined) return undefined
  return {
    id: row.id,
    projectPath: row.project_path,
    provider,
    ...(row.agent === null ? {} : { agent: row.agent }),
    ...(row.connection_id === null ? {} : { connectionId: row.connection_id }),
    ...(row.account_id === null ? {} : { accountId: row.account_id }),
    ...(row.provider_session_id === null ? {} : { providerSessionId: row.provider_session_id }),
    title: row.title,
    pinned: row.pinned === 1,
    createdAt: Number(row.created_at),
    ...(row.closed_at === null ? {} : { closedAt: Number(row.closed_at) }),
    ...(row.worktree_path === null ? {} : { worktreePath: row.worktree_path }),
    ...(row.worktree_branch === null ? {} : { worktreeBranch: row.worktree_branch }),
    lifecycle,
    unread: row.unread === 1,
    lastActiveAt: Number(row.last_active_at),
    ephemeral: row.ephemeral === 1,
    ...(row.parent_thread_id === null ? {} : { parentThreadId: row.parent_thread_id }),
    ...(row.owner_thread_id === null ? {} : { ownerThreadId: row.owner_thread_id }),
    ...(row.continued_from === null ? {} : { continuedFrom: row.continued_from }),
    ...(row.continued_changes === 'carried' || row.continued_changes === 'kept'
      ? { continuedChanges: row.continued_changes }
      : {}),
  }
}

function sqliteRows<Row>(statement: StatementSync, ...params: SQLInputValue[]): Row[] {
  return statement.all(...params) as Row[]
}

function sqliteRow<Row>(statement: StatementSync, ...params: SQLInputValue[]): Row | undefined {
  return statement.get(...params) as Row | undefined
}

function requiredSqliteRow<Row>(statement: StatementSync, ...params: SQLInputValue[]): Row {
  const row = sqliteRow<Row>(statement, ...params)
  if (!row) throw new Error('SQLite query returned no row')
  return row
}

function queuedTurnIntent(value: string): StoredQueuedTurn['intent'] {
  if (value === 'normal' || value === 'steer') return value
  // Runs in the constructor's claim recovery: one intent only a newer build
  // wrote must not keep the store from opening. A normal turn is the honest
  // degradation — the prompt still runs, just without steer semantics.
  console.warn(`[store] unknown queued turn intent '${value}', treating as normal`)
  return 'normal'
}

function serializeJson(value: unknown): string {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new Error('value cannot be stored as JSON')
  return serialized
}

function parseJsonValue(serialized: string): JsonValue {
  // SAFETY: JSON.parse can return only JSON primitives, arrays, and objects.
  return JSON.parse(serialized) as JsonValue
}
