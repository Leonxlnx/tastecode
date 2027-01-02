import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { carriesContextWindow, countsTokens, readsContextOnly } from './history-replay.js'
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
  AccountIdSchema,
  AccountRuntimeSettingSchema,
  ApprovalModeSchema,
  BackgroundModelPreferenceSchema,
  ComposerDefaultsSchema,
  DEFAULT_ACCOUNT_ID,
  DiffDecisionSchema,
  DomainEventSchema,
  ProviderContextSettingsMapSchema,
  ProviderIdSchema,
  ProviderRuntimeSettingsSchema,
  WorkPreferencesSchema,
  type ResultOf,
  QuestionSettingsSchema,
  SidebarSettingsSchema,
  SubagentAccountsSchema,
  PRODUCT_NAME,
} from '@harness/contracts'
import type {
  AccountContextSettings,
  AccountId,
  AccountRuntimeSetting,
  AgentNoteSettings,
  ApprovalMode,
  BackgroundModelPreference,
  ComposerDefaults,
  DiffDecision,
  DomainEvent,
  Item,
  JsonValue,
  Memory,
  ProfileStats,
  ProviderContextSettingsMap,
  ProviderId,
  ProviderHistorySession,
  ProviderRuntimeSettings,
  QuestionSettings,
  SidebarSettings,
  SessionSearchResult,
  SubagentAccounts,
  SubagentSettings,
  ThreadLifecycle,
  ThreadSettings,
  Usage,
} from '@harness/contracts'
import { z } from 'zod'
import type { TurnOptions } from './adapters.js'
import { APP_ASK_PREFIX } from './app-asks.js'
import { canonicalDataPath } from './data-lease.js'
import { inEveryProductName } from './earlier-product-names.js'
import { saysCompacted, UNSURE_TOLD } from './memory-note.js'
import {
  HISTORY_INDEX_COMPLETE_KEY,
  HISTORY_ORDER_COMPLETE_KEY,
  HISTORY_RUNS_TABLE,
  HistoryOrder,
  historyRunCollector,
  WHOLE_LOG,
  type HistoryRange,
} from './history-order.js'
import { historyTurnKey, type HistoryCarry } from './history-page.js'
import {
  profileStats,
  threadTokens,
  type ProfileThread,
  type ThreadTokens,
} from './profile-stats.js'
import type { WriteEvent } from './restore-scope.js'
import { historyIndexKeys, HISTORY_STATE_EVENT_TYPES, type HistoryRows } from './history-tail.js'
import { BackgroundCheckpoints } from './background-checkpoints.js'
import { orderedTurnId } from './provider-history-order.js'
import { SUBAGENTS_FINISHED_LINE, SUBAGENTS_FINISHED_LINE_ONCE } from './provider-session.js'
import { saidLine } from './said-line.js'
import { oneTurn, type Pause } from './clean-up-steps.js'
import { CleanUpThread } from './clean-up-thread.js'
import {
  CleanUps,
  DELETE_IMPORTED_EVENTS,
  HIDE_IMPORTED_EVENTS,
  type CleanUpName,
  type CleanUpStep,
} from './clean-ups.js'
import {
  parseDomainEvent,
  searchableEntry,
  userSubmissionItemId,
  type SearchableEntry,
} from './event-rows.js'
import { MOVED_CHATS, REPLACED_IMPORT_KEY, UNSEARCHED_MOVES_SETTING } from './moved-imports.js'
import { LOOKED_THROUGH_IMPORTS_SETTING } from './replaced-imports.js'
import { DatabaseSync, type SQLInputValue, type StatementSync } from './sqlite.js'
import { PROJECT_FOLDER_TABLES, ProjectFolderTable } from './project-folder-table.js'
import { RunGroupTable } from './run-groups.js'
import { SearchThread } from './search-thread.js'
import { SEEN_CHANGES_TABLE, SeenChangeTable } from './seen-changes.js'
import { SUBAGENT_LIMITS, SUBAGENT_RESTART_LIMIT_MS } from './subagent-limits.js'
import { SubagentRunTable, subagentRunItem } from './subagent-runs.js'
import { SupersededEvents, type SupersededCounts } from './superseded-events.js'
import {
  THREAD_DELETIONS_TABLE,
  THREAD_OUTLIVING_TABLES,
  THREAD_ROW_TABLES,
  ThreadDeletes,
} from './thread-deletes.js'
import {
  affectsInboxProjection,
  applyInboxProjectionEvent,
  emptyInboxProjection,
  isEmptyInboxProjection,
  type InboxProjection,
} from './inbox-projection.js'

/** What the write-ahead log's file may keep; long work fills 20 to 40 MB between two copies. */
const KEPT_LOG_BYTES = 64 * 1024 * 1024
const BACKGROUND_MODEL_SETTING = 'background-model'
const PROVIDER_CONTEXT_SETTING = 'provider-context'
/** Further accounts' own context settings; the rest follow their provider's. */
const ACCOUNT_CONTEXT_SETTING = 'provider-account-context'
/** The runtime each provider launches through; a provider without one uses its default. */
const PROVIDER_RUNTIME_SETTING = 'provider-runtime'
const PROVIDER_EXECUTABLE_PATHS_SETTING = 'provider-executable-paths'
const ACCOUNT_RUNTIME_SETTING = 'provider-account-runtime'
const FEEDBACK_LEDGER_SETTING = 'feedback-ledger'
const MODEL_LISTS_SETTING = 'model-lists'
const PHONE_ACCESS_SETTING = 'phone-access'
const UNTIL_RUNS_SETTING = 'until-runs'
const SIMULATOR_SETTINGS_SETTING = 'simulator-settings'
/** The model picker's hidden choice keys, as the desktop resolves them. */
const HIDDEN_MODELS_SETTING = 'hidden-models'
const PROVIDER_ROSTER_SETTING = 'provider-roster'
const COMPOSER_DEFAULTS_SETTING = 'composer-defaults'
/** Scheduled chats, as `ScheduleBook` serialized them. */
const SCHEDULES_SETTING = 'schedules'
/** The user's saved prompts, as `SavedPrompts` keeps them. */
const SAVED_PROMPTS_SETTING = 'saved-prompts'
/** 'off' while agents are told no memory; they are, unless the person switched it off. */
const MEMORY_SETTING = 'memory'
const SUBAGENT_OTHER_PROVIDERS_SETTING = 'subagent-other-providers'
const SUBAGENT_ACCOUNTS_SETTING = 'subagent-accounts'
const SUBAGENT_RESTART_SETTING = 'subagent-continue-after-restart'
const COMPUTER_USE_SETTING = 'computer-use'
const OWN_BROWSER_SETTING = 'own-browser'
const REPLY_FIRST_SETTING = 'agent-note-reply-first'
const LIMIT_SNAPSHOT_SETTING = 'limit-snapshot'
const BACKGROUND_WORK_SETTING = 'background-work'
const TASK_ENDS_SETTING = 'background-task-ends'
const GO_ON_SETTING = 'go-on-after-crash'
const HELD_QUEUES_SETTING = 'held-queues'
const REFUSED_PROMPTS_SETTING = 'refused-prompts'
/** When the last server that ended in order began to. */
const CLOSED_AT_SETTING = 'closed-at'
const CLI_VERSIONS_SETTING = 'cli-versions'
/**
 * When the user put a thread away, or NULL. Archive settles a chat; `closed_at` is set only for
 * chats imported as archived and by releases before that. A chat the app settled on its own,
 * for inactivity or a merged change request, is not put away.
 */
const ARCHIVED_AT = `COALESCE(closed_at, CASE
  WHEN lifecycle_state = 'settled' AND lifecycle_reason = 'manual' THEN lifecycle_at END)`
const INSTALL_SIGN_INS_SETTING = 'install-sign-ins'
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
  pinOrder?: string | undefined
  createdAt: number
  closedAt?: number | undefined
  /** The private checkout folder this chat works in, when it is isolated. */
  worktreePath?: string | undefined
  worktreeBranch?: string | undefined
  lifecycle: ThreadLifecycle
  unread: boolean
  continuedFrom?: string | undefined
  /** The model of the chat's shared setup, from `thread_settings`. */
  model?: string | undefined
  /** What its agent said last, as one short line (said-line.ts). */
  lastSaid?: string | undefined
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

/** A prompt read from a saved session: when it was written, and its words. */
export type SavedPrompt = { at: number; text: string; files: number }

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
}

const RESTART_INTERRUPTION_MESSAGE = `Turn interrupted: ${PRODUCT_NAME} restarted. Send a new message to continue.`
const RESTART_INTERRUPTION_MESSAGES = new Set(
  inEveryProductName(
    (name) => `Turn interrupted: ${name} restarted. Send a new message to continue.`,
  ),
)

// v2 bounds indexed tool output; the rebuild shrinks rows written before the bound.
const SEARCH_INDEX_VERSION = 'session_search_v2'
const USAGE_INDEX_VERSION = 'usage_events_v1'
const INBOX_INDEX_VERSION = 'inbox_events_v2'
/** The rows of a chat after one of them, without those that a later read or a restore hid. */
const SHOWN_ROWS = `SELECT e.seq, e.payload FROM events e
  LEFT JOIN provider_history_events p ON p.event_seq = e.seq
  WHERE e.thread_id = ? AND e.seq > ? AND (p.active IS NULL OR p.active = 1)`
const USER_SUBMISSION_INDEX_VERSION = 'user_submission_items_v1'
const TURN_DIFF_INDEX_VERSION = 'turn_diff_events_v1'
// v3 retains running sub-agents after their launcher completed, including old logs.
const RECOVERY_STATE_VERSION = 'recovery_lifecycles_v3'
const BOUNDED_REPLAY_SNAPSHOTS_VERSION = 'bounded_replay_snapshots_v1'
const CHRONOLOGICAL_REPLAY_SNAPSHOTS_VERSION = 'chronological_replay_snapshots_v1'
/** Replays saved before compaction kept each turn's own token counts lacked them. */
const TOKEN_COUNT_REPLAY_SNAPSHOTS_VERSION = 'token_count_replay_snapshots_v1'
/** Those saved before a compaction told more than once was one line of the replay. */
const JOINED_WAITS_REPLAY_SNAPSHOTS_VERSION = 'joined_waits_replay_snapshots_v1'
// Every row this build writes lands in the history index in the same step. A
// row above this sequence was written by another build, or by this one just
// before a crash, and may be missing from the index.
const HISTORY_INDEX_THROUGH_SETTING = 'history_index_through_v1'
// The same for `history_runs`, which a build with only the history index does not write.
const HISTORY_ORDER_THROUGH_SETTING = 'history_order_through_v1'
/** Which rows each complete mark vouches for. */
const HISTORY_INDEX_MARKS = [
  [HISTORY_INDEX_THROUGH_SETTING, HISTORY_INDEX_COMPLETE_KEY],
  [HISTORY_ORDER_THROUGH_SETTING, HISTORY_ORDER_COMPLETE_KEY],
] as const
/** What is read of a row to index it. Longer rows are read no further: names come first. */
const HISTORY_INDEX_HEAD = 4_096
const SEARCH_RESULT_KEY_SETTING = 'search_result_key_v1'
const SEARCH_SNAPSHOT_TTL_MS = 5 * 60 * 1_000
// The renderer owns one active search. Keep a few recently used cursors for
// backtracking, but do not let abandoned broad queries retain dozens of packed
// result arrays for the full five-minute cursor lifetime.
const MAX_SEARCH_SNAPSHOTS = 8
const MAX_SEARCH_PAGE_SIZE = 100
/** The most ranked rows one read takes while it skips rows search no longer shows. */
const MAX_SEARCH_SKIP_PAGE_SIZE = 2_000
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

/** How long a write waits for a step of the clean-up thread, which locks the database. */
const CLEAN_UP_BUSY_MS = 30_000

/** Built after the column migrations. Missing lookup indexes only affect query speed. */
const OPTIONAL_INDEXES = [
  'provider_history_event_seq ON provider_history_events (event_seq)',
  // Hidden rows an older build left. After `removeReplacedImports`, only what may be more than
  // replaced.
  'provider_history_events_replaced ON provider_history_events (event_seq) WHERE active = 0',
  'usage_events_thread_seq ON usage_events (thread_id, event_seq)',
  'usage_events_at ON usage_events (at)',
  'inbox_events_thread_seq ON inbox_events (thread_id, event_seq)',
  'user_submission_items_event_seq ON user_submission_items (event_seq)',
  'turn_diff_events_thread_turn_seq ON turn_diff_events (thread_id, turn_id, event_seq DESC)',
  `recovery_lifecycles_open ON recovery_lifecycles (started_seq)
    WHERE started_seq IS NOT NULL AND terminal_seq IS NULL`,
  // Event deletion checks each referencing column once per deleted row.
  'recovery_lifecycles_started_seq ON recovery_lifecycles (started_seq)',
  'recovery_lifecycles_terminal_seq ON recovery_lifecycles (terminal_seq)',
  'recovery_errors_event_seq ON recovery_errors (event_seq)',
  'checkpoints_by_thread ON checkpoints (thread_id, seq)',
  'events_by_thread ON events (thread_id, seq)',
  'queued_turn_events_by_thread ON queued_turn_events (thread_id, seq)',
  'queued_turns_by_thread ON queued_turns (thread_id, state, position)',
  'threads_by_project ON threads (project_path)',
  `threads_due_snooze ON threads (wake_at)
    WHERE closed_at IS NULL AND lifecycle_state = 'snoozed' AND ephemeral = 0`,
  `threads_inactive ON threads (last_active_at)
    WHERE closed_at IS NULL AND lifecycle_state = 'active' AND ephemeral = 0 AND keep_active = 0`,
  `threads_by_owner ON threads (owner_thread_id)
    WHERE owner_thread_id IS NOT NULL`,
  // Side and sub-agent chats, which every start looks for.
  'threads_ephemeral ON threads (id, owner_thread_id) WHERE ephemeral = 1',
  'subagent_runs_by_parent ON subagent_runs (parent_thread_id, created_at)',
  'subagent_runs_by_thread ON subagent_runs (thread_id) WHERE thread_id IS NOT NULL',
]

/**
 * Indexes an earlier build created and nothing reads any more, dropped on open
 * so their disk space comes back. No query needs them, so a build that still
 * creates one opens the database as before.
 */
const RETIRED_INDEXES = [
  // Built by a pre-release build to retire changed imported entries by key; they
  // are now retired by primary key from the links the write already reads.
  'provider_history_events_by_key',
]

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
  worktree_removal TEXT,
  checkout_project_chat INTEGER NOT NULL DEFAULT 0,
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
  restored_spans          TEXT,
  history_rewrite_after   INTEGER,
  history_rewrite_through INTEGER,
  last_said               TEXT,
  memory_told             TEXT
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
  read_mark TEXT,
  PRIMARY KEY (provider, session_id)
);

CREATE TABLE IF NOT EXISTS provider_history_events (
  thread_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  event_seq INTEGER NOT NULL REFERENCES events(seq) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (thread_id, event_seq)
);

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
  event_seq  INTEGER PRIMARY KEY REFERENCES events(seq) ON DELETE CASCADE,
  thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  at         INTEGER NOT NULL,
  payload    TEXT NOT NULL,
  provider   TEXT,
  account_id TEXT
);

CREATE TABLE IF NOT EXISTS inbox_events (
  event_seq INTEGER PRIMARY KEY REFERENCES events(seq) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  payload   TEXT NOT NULL
);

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

CREATE TABLE IF NOT EXISTS recovery_lifecycles (
  thread_id     TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  lifecycle_key TEXT NOT NULL,
  event_type    TEXT,
  started_seq   INTEGER REFERENCES events(seq) ON DELETE SET NULL,
  terminal_seq  INTEGER REFERENCES events(seq) ON DELETE SET NULL,
  payload       TEXT,
  PRIMARY KEY (thread_id, lifecycle_key)
);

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

CREATE TABLE IF NOT EXISTS queue_wakeups (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  wake_at INTEGER NOT NULL,
  device_id TEXT
);
CREATE TABLE IF NOT EXISTS phone_chat_starts (
  submission_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS removed_prompts (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  PRIMARY KEY (thread_id, submission_id)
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
  thread_id        TEXT NOT NULL,
  checkpoint_seq   INTEGER NOT NULL,
  snapshot_commit  TEXT NOT NULL,
  events_json      TEXT NOT NULL,
  checkpoints_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_restore_undos_thread ON restore_undos (thread_id);

-- What a restore took out of its chat, row by row: a long chat is more than one text can hold.
CREATE TABLE IF NOT EXISTS restore_undo_events (
  seq       INTEGER PRIMARY KEY,
  token     TEXT NOT NULL REFERENCES restore_undos(token) ON DELETE CASCADE,
  at        INTEGER NOT NULL,
  payload   TEXT NOT NULL,
  event_key TEXT,
  active    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_restore_undo_events_token ON restore_undo_events (token);

-- The prompts that restores took out of a chat. A provider that saves no times
-- keeps them in its session with nothing that tells them from new ones.
CREATE TABLE IF NOT EXISTS withdrawn_prompts (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  seq       INTEGER NOT NULL,
  payload   TEXT NOT NULL,
  PRIMARY KEY (thread_id, seq)
) WITHOUT ROWID;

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

${HISTORY_RUNS_TABLE}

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

${SEEN_CHANGES_TABLE}

${PROJECT_FOLDER_TABLES}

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

-- What becomes of the questions a chat's agent asks. No row: it asks, and waits.
CREATE TABLE IF NOT EXISTS thread_questions (
  thread_id    TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  ask          INTEGER NOT NULL,
  wait_minutes INTEGER
);

CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- The sentences every agent is told (memories.ts). An id is never given twice: a line in a chat
-- and the agents name a sentence by it. project_path NULL: every project. thread_id: the chat it
-- was said in, for as long as there is one.
CREATE TABLE IF NOT EXISTS memories (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  text         TEXT NOT NULL,
  project_path TEXT,
  thread_id    TEXT REFERENCES threads(id) ON DELETE SET NULL,
  created_at   INTEGER NOT NULL,
  changed_at   INTEGER NOT NULL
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

CREATE UNIQUE INDEX IF NOT EXISTS queued_turn_submission_id
  ON queued_turns (thread_id, client_submission_id)
  WHERE client_submission_id IS NOT NULL;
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
  // Where the last read of a long saved session ended, for the next one to go on from.
  { table: 'provider_history', column: 'read_mark', definition: 'TEXT' },
  { table: 'queue_wakeups', column: 'device_id', definition: 'TEXT' },
  // Who spent a usage report, as when it was reported: a chat can move to another provider
  // or account later. Rows indexed before these columns, or rebuilt, read the chat's own.
  { table: 'usage_events', column: 'provider', definition: 'TEXT' },
  { table: 'usage_events', column: 'account_id', definition: 'TEXT' },
  // The account a chat moves to once its turn has ended (`ThreadSettings.nextAccountId`).
  { table: 'thread_settings', column: 'next_account_id', definition: 'TEXT' },
  { table: 'projects', column: 'pinned', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'pinned', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'pin_order', definition: 'TEXT' },
  { table: 'threads', column: 'worktree_path', definition: 'TEXT' },
  { table: 'threads', column: 'worktree_branch', definition: 'TEXT' },
  // The checkout whose removal began, so a removal that got stuck can be finished.
  { table: 'threads', column: 'worktree_removal', definition: 'TEXT' },
  // A chat of a checkout an earlier version listed as a project (`mergeCheckoutProject`).
  {
    table: 'threads',
    column: 'checkout_project_chat',
    definition: 'INTEGER NOT NULL DEFAULT 0',
  },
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
  // From when to when each restore withdrew what the chat had: it says nothing of what is older
  // than the message it went back to. An older build only notes `restored_at`.
  { table: 'threads', column: 'restored_spans', definition: 'TEXT' },
  { table: 'threads', column: 'continued_from', definition: 'TEXT' },
  {
    table: 'threads',
    column: 'continue_context_pending',
    definition: 'INTEGER NOT NULL DEFAULT 0',
  },
  { table: 'threads', column: 'continued_changes', definition: 'TEXT' },
  { table: 'threads', column: 'handover_pending', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'threads', column: 'provisional_title', definition: 'TEXT' },
  // A chat from before it has none until its agent says something again.
  { table: 'threads', column: 'last_said', definition: 'TEXT' },
  // Which memories the chat's agent was told last, and in which session (`noteTold`).
  { table: 'threads', column: 'memory_told', definition: 'TEXT' },
  // And which context of its project.
  { table: 'threads', column: 'context_told', definition: 'TEXT' },
  // The files a restore put back, which its Undo puts back in turn. Rows written
  // before it name none: their Undo puts back the whole folder, as they did.
  { table: 'restore_undos', column: 'files_json', definition: 'TEXT' },
  // The chat's `restored_at` before the restore, 0 for none, which its Undo puts back.
  { table: 'restore_undos', column: 'restored_before', definition: 'INTEGER' },
  // And its `restored_spans`.
  { table: 'restore_undos', column: 'restored_spans_before', definition: 'TEXT' },
  // The checkpoint the restore put back: what its Undo compares the files with.
  { table: 'restore_undos', column: 'restored_commit', definition: 'TEXT' },
  // Prior `delivered_at` values for sub-agent runs dismissed by the restore, restored on Undo.
  { table: 'restore_undos', column: 'subagent_delivered_json', definition: 'TEXT' },
]

type SqliteInteger = number | bigint
type ColumnRow = { name: string }
type StringValueRow = { value: string }
type MigrationRow = { name: string }
/** Who spent a usage report, as its usage_events row recorded it. */
type UsageOwner = { provider: string; account_id: string | null }
/** What an agent is told behind a message, by the column that says what it was told last. */
const TOLD_COLUMNS = { memory: 'memory_told', context: 'context_told' } as const
type ToldWhat = keyof typeof TOLD_COLUMNS
const TOLD = Object.keys(TOLD_COLUMNS) as ToldWhat[]
/** The marks of what it is told, of each it is told anything about. */
export type Told = { [what in ToldWhat]?: string | undefined }
type ProjectRow = { path: string; name: string; pinned: SqliteInteger; created_at: SqliteInteger }
type MemoryRow = {
  id: SqliteInteger
  text: string
  project_path: string | null
  thread_id: string | null
  created_at: SqliteInteger
  changed_at: SqliteInteger
}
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
  pin_order: string | null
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
  last_said: string | null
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
  | 'pin_order'
  | 'created_at'
  | 'closed_at'
  | 'worktree_path'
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
  | 'last_said'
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
  plan: z.boolean().optional(),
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
type DiffDecisionRow = { decision: string }
type InterruptedThreadRow = { thread_id: string; payload: string }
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
  token: string
  thread_id: string
  snapshot_commit: string
  checkpoint_seq: SqliteInteger
  events_json: string
  checkpoints_json: string
  restored_before: SqliteInteger | null
  restored_spans_before: string | null
  subagent_delivered_json: string | null
}
export type RanCommandRow = {
  id: string
  command: string
  cwd: string | null
  status: string | null
  exitCode: number | null
  /** Null for one that ran in front, and for a row from before this was told. */
  background: boolean | null
  /** What it answered, only for a row that does not say `background`. */
  answered: string | null
}
type SnapshotCommitRow = {
  snapshot_commit: string
  files_json: string | null
  restored_commit: string | null
}
type MaxSequenceRow = { seq: SqliteInteger | null }
type MinTimestampRow = { at: SqliteInteger | null }
type ReplaySnapshotRow = { seq: SqliteInteger; payload: string }
type ReplayEntry = { seq: number; event: DomainEvent }
type CachedReplaySnapshot = {
  seq: number
  entries: ReplayEntry[]
  characters: number
  tail: boolean
  /** Set on a replay over the character budget: when it was last read. */
  usedAt?: number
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
// A replay is saved after the answer it was built for has gone out: writing a large chat's
// replay held its cold open for 257 ms of SQLite work before the reply could leave.
const REPLAY_SNAPSHOT_WRITE_DELAY_MS = 250
// What may wait for that write. The largest replays measured were 18-26 M characters, so one
// of them fits; past either bound a replay is written at once, as before.
const UNSAVED_REPLAY_SNAPSHOT_LIMIT = 16
const UNSAVED_REPLAY_SNAPSHOT_CHARACTER_LIMIT = 2 * REPLAY_SNAPSHOT_CACHE_CHARACTER_LIMIT
// A replay over the character budget is kept alone, and only while it is being read: each
// older page of such a chat read its whole saved row again and parsed it (0.1-1 s a page for
// a 21 M character replay). It goes when another replay is kept or after this long unread.
const OVERSIZED_REPLAY_SNAPSHOT_CHARACTER_LIMIT = UNSAVED_REPLAY_SNAPSHOT_CHARACTER_LIMIT
const OVERSIZED_REPLAY_SNAPSHOT_IDLE_MS = 60_000
// Streams that interleave (reasoning and answer, parallel tools) name a few items at a time.
// Forgetting one only writes its keys again.
const HISTORY_DELTA_RUNS_PER_THREAD = 8

/** One string per turn and item pair, whatever characters the two ids hold. */
function historyDeltaRunKey(event: { turnId: string; itemId: string }): string {
  return `${event.turnId.length}:${event.turnId}${event.itemId}`
}

/**
 * In place of the removed rows where `restore_undo_events` has them. No JSON: an older build then
 * refuses the Undo, where an empty list would have it end the Undo with nothing put back.
 */
const REMOVED_IN_ROWS = 'restore_undo_events'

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
const RestoredSubagentDeliveredSchema = z.array(
  z.object({
    itemId: z.string(),
    deliveredAt: z.number().safe().int().nullable(),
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
  #insertUsageEventStatement: StatementSync | undefined
  #insertInboxEvent: StatementSync
  #deleteInboxStatus: StatementSync
  #deleteInboxRequest: StatementSync
  #deleteThreadInboxEvents: StatementSync
  #insertUserSubmission: StatementSync
  #hasUserSubmission: StatementSync
  #userSubmissionEvent: StatementSync
  #itemSnapshot: StatementSync
  #insertTurnDiffEvent: StatementSync
  #readTurnDiff: StatementSync
  #upsertRecoveryStart: StatementSync
  #settleRecoveryLifecycle: StatementSync
  #upsertRecoveryError: StatementSync
  #readInterruptedThreads: StatementSync
  #readInterruptedThread: StatementSync
  #readLastEventAt: StatementSync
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
  #updateLastSaid: StatementSync
  #lastCompletedItems: StatementSync
  #findThread: StatementSync
  #movedProviderThreadIds: StatementSync
  #threadHistory: StatementSync
  #threadInboxEvents: StatementSync
  #queuedThreadIds: StatementSync
  #settleThreadStatement: StatementSync
  #settleInactiveThreadStatement: StatementSync
  #activateThreadStatement: StatementSync
  #keepThreadActiveStatement: StatementSync
  #wakeSnoozedThreadStatement: StatementSync
  #touchActiveThreadStatement: StatementSync
  #touchThreadStatement: StatementSync
  #dueSnoozedThreadIds: StatementSync
  #nextSnoozedThread: StatementSync
  #oldestActiveThread: StatementSync
  #inactiveThreadCandidates: StatementSync
  #replaySnapshotSize: StatementSync
  #readReplaySnapshotBase: StatementSync
  #readTailReplaySnapshot: StatementSync
  #writeReplaySnapshot: StatementSync
  #pruneReplaySnapshots: StatementSync
  #deleteReplaySnapshot: StatementSync
  #lastSequence: StatementSync
  #insertHistoryKey: StatementSync
  #insertHistoryStateEvent: StatementSync
  #markHistoryIndexed: StatementSync
  #historyRowsDown: StatementSync
  #historyRowsUp: StatementSync
  #historyRowsNaming: StatementSync
  #readLatestTurnDiff: StatementSync
  #historyStateIn: StatementSync
  #historyIndexRows: StatementSync
  #historyIndexNames: StatementSync
  #setHistoryKey: StatementSync
  #historyIndexed: StatementSync
  #historyImportedTurn: StatementSync
  #historyKeyFirstSeqs: StatementSync
  #historyStateBefore: StatementSync
  #historyStateBetween: StatementSync
  #threadHasEvents: StatementSync
  #hasImportedChat: StatementSync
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
  #threadRunFlags = { started: new Set<string>(), fallbackTitled: new Set<string>() }
  #sidebarThreadsCache: StoredSidebarThread[] | undefined
  #sidebarThreadIndexes: Map<string, number> | undefined
  #sidebarThreadUpdateBatchDepth = 0
  #pendingSidebarThreads: StoredSidebarThread[] | undefined
  #sidebarSettingsCache: SidebarSettings | undefined
  #backgroundModelPreferenceCache: BackgroundModelPreference | undefined
  #providerContextSettingsCache: ProviderContextSettingsMap | undefined
  #accountContextSettingsCache: readonly AccountContextSettings[] | undefined
  #providerRuntimeSettingsCache: ProviderRuntimeSettings | undefined
  #providerExecutablePathsCache: Readonly<Record<string, string>> | undefined
  #accountRuntimeSettingsCache: readonly AccountRuntimeSetting[] | undefined
  /**
   * Compact replays by thread. `tail` is false once an event lands after the
   * snapshot: the entry still serves as a base and for older history pages.
   */
  #replaySnapshotCache = new Map<string, CachedReplaySnapshot>()
  #replaySnapshotCacheCharacters = 0
  #oversizedReplaySnapshotTimer: ReturnType<typeof setTimeout> | undefined
  /** Replays still to be written, oldest first; a read of the saved row writes its own first. */
  #unsavedReplaySnapshots = new Map<string, { seq: number; payload: string }>()
  #unsavedReplaySnapshotCharacters = 0
  #replaySnapshotWrite: ReturnType<typeof setTimeout> | undefined
  /** Search cursors are process-local; retaining packed row IDs avoids a temp-table write per hit. */
  #searchSnapshots = new Map<string, SearchSnapshot>()
  /** Fresh searches may share ranked IDs only while the searchable event index is unchanged. */
  #searchRevision = 0
  /** The chats that waited for an answer when the last process ended (recoverInterruptedThreads). */
  readonly #askedWhenCut = new Set<string>()
  /** Keeps the streamed-event path from querying SQLite just to skip search indexing. */
  #ephemeralThreads = new Set<string>()
  /** Sub-agent runs: what each chat started, and where its result stands. */
  readonly subagents: SubagentRunTable
  readonly seenChanges: SeenChangeTable
  /** Groups of runs: one prompt given to several chats at once (run-groups.ts). */
  readonly runGroups: RunGroupTable
  readonly projectFolders: ProjectFolderTable
  /** What deleted chats left behind, removed in bounded batches. */
  #threadDeletes: ThreadDeletes
  #threadDeleteRun: Promise<void> | undefined
  #threadDeletePause: Pause = oneTurn
  /** Ends the pause between two steps that runs now. */
  #endThreadDeletePause: () => void = () => {}
  #superseded: SupersededEvents
  /** Each chat's tokens as last added up, with the usage rows it had then. */
  #threadTokens = new Map<string, { revision: string; tokens: ThreadTokens }>()
  /** Usage reports a provider changed after they were imported: their rows keep their places. */
  #usageRewrites = 0
  #dropPassedRestoreUndo: StatementSync
  #moveRestoreUndo: StatementSync
  #closed = false
  #closingNoted = false
  /** What the last server's end cut off is settled, so this store's own end can take its place. */
  #recovered = false
  /**
   * The turn and item pairs of each thread's recently indexed deltas, oldest
   * first. A run of deltas names the same keys, so the history index is
   * written once per run, also while two items stream in turns.
   */
  #historyDeltaRuns = new Map<string, Set<string>>()
  /** How often each chat was restored or that undone in this run, so a merge under way notices. */
  #restores = new Map<string, number>()
  #undone = new Map<string, number>()
  /** Providers that save no times. */
  #estimatedTimes = new Set<string>()
  #historyOrder: HistoryOrder
  #checkpoints: BackgroundCheckpoints
  #searchThread: SearchThread
  /** Counts, per chat, the times rows went, so a read spread over time notices. */
  #historyEpochs = new Map<string, number>()
  /** Chats that may get turns back which a move hid, see `returnHiddenImports`. */
  #unsearchedMoves: Set<string>
  #hiddenImportRuns = new Map<string, Promise<void>>()
  #turnsReturned: (threadId: string) => void = () => {}
  #historyIndexing = new Map<string, { done: Promise<void>; pauseMs: number }>()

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
    // One large import leaves a log of its size, which SQLite then keeps for good. From here
    // on the file is cut back to this once its content is in the database.
    this.#db.exec(`PRAGMA journal_size_limit = ${KEPT_LOG_BYTES}`)
    this.#db.exec('PRAGMA foreign_keys = ON')
    this.#db.exec(SCHEMA)
    this.#historyOrder = new HistoryOrder(this.#db)
    this.#checkpoints = new BackgroundCheckpoints(this.#db, location, () => this.#closed)
    this.#searchThread = new SearchThread(location)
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
    this.#userSubmissionEvent = this.#db.prepare(
      `SELECT e.payload FROM user_submission_items s JOIN events e ON e.seq = s.event_seq
       WHERE s.thread_id = ? AND s.item_id = ?`,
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
    // An agent can report a turn's whole change after every step: of the long ones only the
    // last counts, and reading the others took longer than the page they are not on.
    const historyRows = `SELECT e.seq, CASE
         WHEN p.active = 0 THEN NULL
         WHEN octet_length(e.payload) > 65536 AND EXISTS (
           SELECT 1 FROM turn_diff_events diff
           JOIN turn_diff_events later ON later.thread_id = diff.thread_id
             AND later.turn_id = diff.turn_id AND later.event_seq > diff.event_seq
           WHERE diff.event_seq = e.seq) THEN NULL
         ELSE e.payload END AS payload
       FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq >= ? AND e.seq < ?`
    this.#historyRowsDown = this.#db.prepare(`${historyRows} ORDER BY e.seq DESC LIMIT ?`)
    this.#historyRowsUp = this.#db.prepare(`${historyRows} ORDER BY e.seq LIMIT ?`)
    this.#historyRowsNaming = this.#db.prepare(
      `SELECT e.seq, e.payload FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq >= ? AND e.seq < ?
         AND (p.active IS NULL OR p.active = 1) AND instr(e.payload, ?) > 0
       ORDER BY e.seq`,
    )
    this.#readLatestTurnDiff = this.#db.prepare(
      `SELECT d.event_seq AS seq,
         CASE WHEN d.event_seq >= ? AND d.event_seq < ? THEN e.payload END AS payload
       FROM turn_diff_events d JOIN events e ON e.seq = d.event_seq
       WHERE d.thread_id = ? AND d.turn_id = ?
       ORDER BY d.event_seq DESC LIMIT 1`,
    )
    this.#historyStateIn = this.#db.prepare(
      `SELECT h.seq, e.payload FROM history_state_events h
       JOIN events e ON e.seq = h.seq
       LEFT JOIN provider_history_events p ON p.event_seq = h.seq
       WHERE h.thread_id = ? AND h.type = ? AND h.seq >= ? AND h.seq < ?
         AND (p.active IS NULL OR p.active = 1)
       ORDER BY h.seq DESC LIMIT 1`,
    )
    this.#historyIndexRows = this.#db.prepare(
      `SELECT e.seq, e.at, octet_length(e.payload) > ${HISTORY_INDEX_HEAD} AS long,
         CASE WHEN p.active IS NULL OR p.active = 1
           THEN substr(e.payload, 1, ${HISTORY_INDEX_HEAD}) END AS head
       FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq > ? AND e.seq <= ? ORDER BY e.seq`,
    )
    this.#historyIndexNames = this.#db.prepare(
      `SELECT json_object(
         'type', payload -> '$.type',
         'turnId', payload -> '$.turnId',
         'itemId', payload -> '$.itemId',
         'item', json_object('id', payload -> '$.item.id', 'turnId', payload -> '$.item.turnId'),
         'request', json_object('turnId', payload -> '$.request.turnId'),
         'review', json_object('turnId', payload -> '$.review.turnId'),
         'turn', json_object('id', payload -> '$.turn.id',
           'createdAt', payload -> '$.turn.createdAt')) AS names
       FROM events WHERE seq = ? AND json_valid(payload)`,
    )
    this.#setHistoryKey = this.#db.prepare(
      `INSERT INTO history_keys (thread_id, key, first_seq) VALUES (?, ?, ?)
       ON CONFLICT (thread_id, key) DO UPDATE SET first_seq = excluded.first_seq
       WHERE excluded.first_seq <> history_keys.first_seq`,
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
    const openRecoveryLifecycles = `SELECT recovery.thread_id, recovery.payload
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
    this.#readLastEventAt = this.#db.prepare(
      'SELECT at FROM events WHERE thread_id = ? ORDER BY seq DESC LIMIT 1',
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
    this.subagents = new SubagentRunTable(this.#db)
    this.seenChanges = new SeenChangeTable(this.#db)
    this.runGroups = new RunGroupTable(this.#db)
    this.projectFolders = new ProjectFolderTable(this.#db)
    let warned = false
    for (const statement of [
      ...RETIRED_INDEXES.map((index) => `DROP INDEX IF EXISTS ${index}`),
      ...OPTIONAL_INDEXES.map((index) => `CREATE INDEX IF NOT EXISTS ${index}`),
      THREAD_DELETIONS_TABLE,
    ]) {
      try {
        this.#db.exec(statement)
      } catch (error) {
        if (!warned) {
          console.warn(
            '[store] could not build optional indexes or tables; will retry on next open',
            error,
          )
          warned = true
        }
      }
    }
    this.#threadDeletes = new ThreadDeletes(this.#db)
    this.#unsearchedMoves = this.#findUnsearchedMoves()
    this.#superseded = new SupersededEvents(this.#db)
    // Once the chat goes on past the current restore point, none of its stacked restores can be undone.
    this.#dropPassedRestoreUndo = this.#db.prepare(
      `DELETE FROM restore_undos
       WHERE thread_id = ?1
         AND EXISTS (
           SELECT 1 FROM restore_undos
           WHERE thread_id = ?1 AND checkpoint_seq < ?2
         )`,
    )
    // It has not gone on by a row of what came before the message it went back to.
    this.#moveRestoreUndo = this.#db.prepare(
      'UPDATE restore_undos SET checkpoint_seq = MAX(checkpoint_seq, ?) WHERE thread_id = ?',
    )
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
    this.#updateLastSaid = this.#db.prepare(
      `UPDATE threads SET last_said = ?1 WHERE id = ?2 AND last_said IS NOT ?1`,
    )
    // The last rows of one chat; the inner read is bounded, whatever they hold.
    this.#lastCompletedItems = this.#db.prepare(
      `SELECT payload FROM (
         SELECT seq, payload FROM events WHERE thread_id = ? ORDER BY seq DESC LIMIT 200
       ) AS latest
       WHERE json_extract(payload, '$.type') = 'item.completed'
         AND NOT EXISTS (
           SELECT 1 FROM provider_history_events AS provider
           WHERE provider.event_seq = latest.seq AND provider.active = 0
         )
       ORDER BY seq DESC`,
    )
    this.#listSidebarThreads = this.#db.prepare(
      `SELECT t.id, t.project_path, t.provider, t.agent, t.connection_id, t.account_id, t.title,
              t.pinned, t.pin_order, t.created_at, t.closed_at,
              t.worktree_path, t.worktree_branch, t.lifecycle_state, t.lifecycle_at, t.lifecycle_reason, t.wake_at,
              t.keep_active, t.woke_at, t.unread, t.continued_from, t.last_active_at, t.last_said,
              s.model AS settings_model
       FROM threads t LEFT JOIN thread_settings s ON s.thread_id = t.id
       WHERE t.ephemeral = 0 ORDER BY t.created_at DESC`,
    )
    for (let mask = 0; mask < 8; mask += 1) {
      if ((mask & 4) !== 0 && !this.#threadDeletes.available) continue
      const clauses = ['session_search MATCH ?']
      // A deleted chat keeps its search rows until the batches reach them; a
      // ranking that held them would walk every one page by page.
      if ((mask & 4) !== 0) {
        clauses.push('session_search.thread_id NOT IN (SELECT thread_id FROM thread_deletions)')
      }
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
       LEFT JOIN events ON events.seq = session_search.event_seq
       -- Stores written before tool and error text left the index still hold it.
       WHERE COALESCE(
               json_extract(
                 CASE WHEN json_valid(events.payload) THEN events.payload END,
                 '$.item.type'
               ),
               ''
             ) NOT IN ('tool_call', 'error')
       ORDER BY CAST(page.key AS INTEGER)
       `,
    )
    this.#findThread = this.#db.prepare(`SELECT * FROM threads WHERE id = ?`)
    // In table order, as the whole rows were read before.
    this.#movedProviderThreadIds = this.#db.prepare(
      `SELECT id, provider_session_id FROM threads WHERE provider = ? AND id LIKE 'external:%'
         AND provider_session_id IS NOT NULL ORDER BY rowid`,
    )
    this.#hasImportedChat = this.#db.prepare(`SELECT 1 FROM threads WHERE id = ? AND
      (restored_at IS NOT NULL OR EXISTS (SELECT 1 FROM events WHERE thread_id = threads.id))`)
    this.#threadHistory = this.#db.prepare(`${SHOWN_ROWS} ORDER BY e.seq`)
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
    this.#keepThreadActiveStatement = this.#db.prepare(
      `UPDATE threads SET lifecycle_state = 'active', lifecycle_at = NULL,
       lifecycle_reason = NULL, wake_at = NULL,
       woke_at = CASE WHEN lifecycle_state = 'active' THEN woke_at ELSE ? END, keep_active = ?
       WHERE id = ? RETURNING woke_at, keep_active`,
    )
    this.#wakeSnoozedThreadStatement = this.#db.prepare(
      `UPDATE threads SET lifecycle_state = 'active', lifecycle_at = NULL,
       lifecycle_reason = NULL, wake_at = NULL, woke_at = ?, last_active_at = ?, unread = 1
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
    this.#replaySnapshotSize = this.#db.prepare(
      `SELECT seq, octet_length(payload) AS size FROM thread_replay_snapshots WHERE thread_id = ?`,
    )
    this.#readReplaySnapshotBase = this.#db.prepare(
      `SELECT seq, payload FROM thread_replay_snapshots WHERE thread_id = ?`,
    )
    // A replay saved at another sequence is useless here; leave its payload unread.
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
    for (const version of [
      CHRONOLOGICAL_REPLAY_SNAPSHOTS_VERSION,
      TOKEN_COUNT_REPLAY_SNAPSHOTS_VERSION,
      JOINED_WAITS_REPLAY_SNAPSHOTS_VERSION,
    ]) {
      if (completedMigrations.has(version)) continue
      this.#transaction(() => {
        this.#db.exec('DELETE FROM thread_replay_snapshots')
        this.#db.prepare('INSERT OR REPLACE INTO schema_migrations (name) VALUES (?)').run(version)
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
    for (const [setting, mark] of HISTORY_INDEX_MARKS)
      this.#checkHistoryIndexWatermark(setting, mark)
  }

  /**
   * A thread written by a build without the history index has rows the index
   * never saw. Rows above the recorded watermark name those threads; they lose
   * their complete mark and are indexed again from the log on their next open.
   */
  #checkHistoryIndexWatermark(setting: string, mark: string): void {
    const recorded = sqliteRow<StringValueRow>(this.#readAppSetting, setting)?.value
    const through = recorded === undefined ? Number.NaN : Number(recorded)
    const last = this.#lastEventSeq()
    if (through === last) return
    this.#transaction(() => {
      if (!Number.isSafeInteger(through)) {
        this.#db.prepare(`DELETE FROM history_keys WHERE key = ?`).run(mark)
      } else if (last > through) {
        // An unclean exit leaves a short gap: read just its rows by sequence.
        // A long one, such as an older build used for a while, costs less as
        // one walk of the thread index than as a read of all its rows.
        const events = (last - through) * 16 <= last ? 'events NOT INDEXED' : 'events'
        this.#db
          .prepare(
            `DELETE FROM history_keys WHERE key = ? AND thread_id IN
               (SELECT DISTINCT thread_id FROM ${events} WHERE seq > ?)`,
          )
          .run(mark, through)
      }
      this.#writeAppSetting.run(setting, String(last))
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
      this.#transaction(() => {
        this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
        // Filled in with the column, not looked for again at every start.
        if (column === 'last_active_at')
          this.#db.exec('UPDATE threads SET last_active_at = created_at')
      })
      columns.add(column)
    }
    this.#migrateRestoreUndoStack()
  }

  /** Allow multiple stacked restores per chat before the conversation continues. */
  #migrateRestoreUndoStack(): void {
    const indexes = sqliteRows<{ name: string; unique: SqliteInteger; origin: string }>(
      this.#db.prepare(`PRAGMA index_list(restore_undos)`),
    )
    const hasUniqueThread = indexes.some((index) => {
      if (Number(index.unique) !== 1 || index.origin !== 'u') return false
      const cols = sqliteRows<{ name: string }>(
        this.#db.prepare(`PRAGMA index_info("${index.name.replaceAll('"', '""')}")`),
      )
      return cols.length === 1 && cols[0]?.name === 'thread_id'
    })
    if (!hasUniqueThread) return
    this.#transaction(() => {
      this.#db.exec(`
        CREATE TABLE restore_undos_stacked (
          token            TEXT PRIMARY KEY,
          thread_id        TEXT NOT NULL,
          checkpoint_seq   INTEGER NOT NULL,
          snapshot_commit  TEXT NOT NULL,
          events_json      TEXT NOT NULL,
          checkpoints_json TEXT NOT NULL,
          files_json       TEXT,
          restored_before  INTEGER,
          restored_spans_before TEXT,
          restored_commit  TEXT,
          subagent_delivered_json TEXT
        );
        INSERT INTO restore_undos_stacked
          (token, thread_id, checkpoint_seq, snapshot_commit, events_json, checkpoints_json,
           files_json, restored_before, restored_spans_before, restored_commit,
           subagent_delivered_json)
        SELECT token, thread_id, checkpoint_seq, snapshot_commit, events_json, checkpoints_json,
               files_json, restored_before, restored_spans_before, restored_commit,
               subagent_delivered_json
        FROM restore_undos ORDER BY rowid;
        DROP TABLE restore_undos;
        ALTER TABLE restore_undos_stacked RENAME TO restore_undos;
        CREATE INDEX IF NOT EXISTS idx_restore_undos_thread ON restore_undos (thread_id);
      `)
    })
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
        DELETE FROM history_runs
        WHERE thread_id IN (SELECT id FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL);
        DELETE FROM threads WHERE ephemeral = 1 AND owner_thread_id IS NULL;
      `)
    })
  }

  /**
   * The server ends in order from now on, which may take too long to get to `close`. Not told of
   * a store that never recovered, as a history command's: that is not when the app closed.
   */
  noteClosing(): void {
    if (this.#closingNoted || !this.#recovered) return
    this.#closingNoted = true
    try {
      this.#writeAppSetting.run(CLOSED_AT_SETTING, String(Date.now()))
    } catch {
      // A turn it cuts off ends with its last event then.
    }
  }

  close(): void {
    this.#closed = true
    this.noteClosing()
    this.#threadRunFlags.started.clear()
    this.#threadRunFlags.fallbackTitled.clear()
    this.#searchSnapshots.clear()
    void this.#searchThread.stop()
    clearTimeout(this.#replaySnapshotWrite)
    this.#replaySnapshotWrite = undefined
    clearTimeout(this.#oversizedReplaySnapshotTimer)
    this.#oversizedReplaySnapshotTimer = undefined
    for (const threadId of this.#unsavedReplaySnapshots.keys())
      this.#writeUnsavedReplaySnapshot(threadId)
    try {
      // Every row so far was indexed as it landed. A failed write only costs
      // the next start a rebuild of recently written threads.
      const last = String(this.#lastEventSeq())
      for (const [setting] of HISTORY_INDEX_MARKS) this.#writeAppSetting.run(setting, last)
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

  addProject(projectPath: string, name?: string, createdAt = Date.now()): StoredProject {
    const retained = this.#projectCache.get(projectPath)
    if (retained) return retained
    const project: StoredProject = {
      path: projectPath,
      // A drive has no name in its path: it is called by its letter.
      name: name ?? (path.basename(projectPath) || projectPath.replace(/(?<=.)[\\/]+$/, '')),
      pinned: false,
      createdAt,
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

  queueWakeups(): { thread_id: string; wake_at: number }[] {
    return sqliteRows(this.#db.prepare('SELECT thread_id, wake_at FROM queue_wakeups'))
  }

  phoneWakeups(device: string): { thread_id: string }[] {
    return sqliteRows(
      this.#db.prepare('SELECT thread_id FROM queue_wakeups WHERE device_id = ?'),
      device,
    )
  }

  setQueueWakeup(threadId: string, at?: number, device?: string): void {
    if (at === undefined)
      this.#db.prepare('DELETE FROM queue_wakeups WHERE thread_id = ?').run(threadId)
    else
      this.#db
        .prepare(
          'INSERT OR REPLACE INTO queue_wakeups (thread_id, wake_at, device_id) VALUES (?, ?, ?)',
        )
        .run(threadId, at, device ?? null)
  }

  startedChat(id: string): string | undefined {
    return sqliteRow<{ thread_id: string }>(
      this.#db.prepare('SELECT thread_id FROM phone_chat_starts WHERE submission_id = ?'),
      id,
    )?.thread_id
  }

  removedPrompt(threadId: string, id: string): boolean {
    return !!this.#db
      .prepare('SELECT 1 FROM removed_prompts WHERE thread_id = ? AND submission_id = ?')
      .get(threadId, id)
  }

  addThread(
    thread: Omit<
      StoredThread,
      'createdAt' | 'pinned' | 'lifecycle' | 'unread' | 'lastActiveAt' | 'ephemeral'
    > & {
      createdAt?: number
      ephemeral?: boolean
    },
    firstPrompt?: string,
  ): StoredThread {
    const stored = { ...thread, createdAt: thread.createdAt ?? Date.now() }
    const ephemeral = thread.ephemeral ?? false
    const lifecycle = { state: 'active', keepActive: false } as const
    // A chat deleted moments ago may still have rows under this id.
    this.#threadDeletes.finishNow(stored.id)
    const insert = () =>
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
    if (firstPrompt) {
      this.#transaction(() => {
        this.#db.prepare('INSERT INTO phone_chat_starts VALUES (?, ?)').run(firstPrompt, stored.id)
        insert()
      })
    } else insert()
    // A delta of a deleted chat under this id may have landed after its delete.
    this.#historyDeltaRuns.delete(stored.id)
    this.#historyOrder.forget(stored.id)
    // A new thread's index covers every row it will ever have.
    if (!this.#threadHasEvents.get(stored.id)) this.#markHistoryComplete(stored.id)
    // The sidebar lists no sub-agent or Side chat, so starting one keeps its rows.
    if (ephemeral) this.#ephemeralThreads.add(stored.id)
    else this.#invalidateSidebarThreads()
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
                WHERE worktree_path IS NOT NULL AND worktree_branch IS NOT NULL AND ephemeral = 0`,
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
    // Before any transaction of the import: one that rolls back must not keep
    // the old chat's rows under the new chat.
    this.#threadDeletes.finishNow(id)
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
    // What a removed chat of this session had read is gone with it.
    this.#db
      .prepare(
        'UPDATE provider_history SET loaded_revision = NULL, read_mark = NULL WHERE thread_id = ?',
      )
      .run(id)
    this.#cacheThread(id, { ...thread, closedAt, lastActiveAt: session.updatedAt })
  }

  /**
   * A chat copied from another app. Its transcript is stored here, so it has no
   * provider history row; `providerSessionId` is set only when the provider can
   * resume that chat's own session.
   */
  addImportedThread(
    id: string,
    provider: ProviderId,
    chat: {
      title: string
      projectPath: string
      createdAt: number
      updatedAt: number
      archived?: boolean | undefined
      revision: string
      agent?: string | undefined
      providerSessionId?: string | undefined
    },
    entries: Array<{ key: string; event: DomainEvent }>,
  ): void {
    // Before any transaction of the import, as in addProviderThread: a chat still being deleted
    // under this id is finished first.
    this.#threadDeletes.finishNow(id)
    try {
      this.#transaction(() => {
        if (this.hasImportedChat(id)) return
        if (!this.#findThread.get(id)) {
          this.addThread({
            id,
            provider,
            agent: chat.agent,
            providerSessionId: chat.providerSessionId,
            projectPath: chat.projectPath,
            title: chat.title || 'Untitled chat',
            createdAt: chat.createdAt,
          })
        } else {
          // Older builds could commit the header before marking its history index complete.
          this.#markHistoryComplete(id)
        }
        this.#db
          .prepare('UPDATE threads SET closed_at = ?, last_active_at = ? WHERE id = ?')
          .run(chat.archived ? chat.updatedAt : null, chat.updatedAt, id)
        this.#threadCache.delete(id)
        this.#invalidateSidebarThreads()
        this.#mergeAll(id, chat.revision, entries)
        if (!chat.providerSessionId) this.rearmThreadHandover(id)
      })
    } catch (error) {
      this.#threadCache.delete(id)
      this.#invalidateSidebarThreads()
      throw error
    }
  }

  /** When the last message read into the chat from its source was written. */
  importedUntil(id: string): number | undefined {
    const row = sqliteRow<{ at: SqliteInteger | null }>(
      this.#db.prepare(
        `SELECT MAX(json_extract(e.payload, '$.item.createdAt')) AS at
         FROM provider_history_events p JOIN events e ON e.seq = p.event_seq
         WHERE p.thread_id = ? AND p.active = 1
           AND json_extract(e.payload, '$.item.type') = 'message'`,
      ),
      id,
    )
    return row?.at == null ? undefined : Number(row.at)
  }

  /** The prompts read into the chat from its source, in the order they were read. */
  importedPrompts(id: string): SavedPrompt[] {
    return sqliteRows<{
      at: SqliteInteger | null
      text: string | null
      files: SqliteInteger | null
    }>(
      this.#db.prepare(
        `SELECT json_extract(e.payload, '$.item.createdAt') AS at,
                json_extract(e.payload, '$.item.text') AS text,
                json_array_length(e.payload, '$.item.attachments') AS files
         FROM provider_history_events p JOIN events e ON e.seq = p.event_seq
         WHERE p.thread_id = ? AND p.active = 1
           AND json_extract(e.payload, '$.item.type') = 'message'
           AND json_extract(e.payload, '$.item.role') = 'user'
         ORDER BY p.event_seq`,
      ),
      id,
    ).map(({ at, text, files }) => ({
      at: Number(at ?? 0),
      text: text ?? '',
      files: Number(files ?? 0),
    }))
  }

  /** An intentional restore to an empty transcript is still a completed import. */
  hasImportedChat(id: string): boolean {
    return this.#hasImportedChat.get(id) !== undefined
  }

  /** The folder whose removal began and has not finished, if there is one. */
  worktreeRemoval(threadId: string): string | undefined {
    const row = sqliteRow<{ worktree_removal: string | null }>(
      this.#db.prepare('SELECT worktree_removal FROM threads WHERE id = ?'),
      threadId,
    )
    return row?.worktree_removal ?? undefined
  }

  /** Undefined takes the note back: the removal did not begin after all. */
  noteWorktreeRemoval(threadId: string, folder: string | undefined): void {
    this.#db
      .prepare('UPDATE threads SET worktree_removal = ? WHERE id = ?')
      .run(folder ?? null, threadId)
  }

  /** Every folder whose removal began and has not finished. */
  worktreeRemovals(): string[] {
    return sqliteRows<{ worktree_removal: string }>(
      this.#db.prepare('SELECT worktree_removal FROM threads WHERE worktree_removal IS NOT NULL'),
    ).map((row) => row.worktree_removal)
  }

  /**
   * A chat's checkout that was listed as a project of its own: its chats go to the project the
   * checkout is of and keep working in the checkout. They are marked, since some are chats the
   * person started there and not side chats: those do not go with the checkout.
   */
  mergeCheckoutProject(checkout: string, projectPath: string): void {
    this.#transaction(() => {
      this.#db
        .prepare(
          `UPDATE threads SET worktree_path = COALESCE(worktree_path, ?), project_path = ?,
             checkout_project_chat = 1
           WHERE project_path = ?`,
        )
        .run(checkout, projectPath, checkout)
      this.#db
        .prepare('UPDATE memories SET project_path = ? WHERE project_path = ?')
        .run(projectPath, checkout)
      this.projectFolders.mergeProject(checkout, projectPath)
      this.#db.prepare(`DELETE FROM projects WHERE path = ?`).run(checkout)
    })
    this.#threadCache.clear()
    this.#projectCache.delete(checkout)
    this.#projectsCache = undefined
    this.#invalidateSidebarThreads()
  }

  /** Whether the chat was in a checkout listed as a project, before `mergeCheckoutProject`. */
  cameFromCheckoutProject(threadId: string): boolean {
    return (
      this.#db
        .prepare('SELECT 1 FROM threads WHERE id = ? AND checkout_project_chat = 1')
        .get(threadId) !== undefined
    )
  }

  forgetWorktree(threadId: string): void {
    this.#db
      .prepare(
        `UPDATE threads SET worktree_path = NULL, worktree_branch = NULL, worktree_removal = NULL
         WHERE id = ?`,
      )
      .run(threadId)
    this.#updateCachedThread(threadId, (thread) => {
      if (thread.worktreePath === undefined && thread.worktreeBranch === undefined) return thread
      const { worktreePath: _worktreePath, worktreeBranch: _worktreeBranch, ...updated } = thread
      return updated
    })
    this.#updateSidebarThread(threadId, (thread) => {
      if (thread.worktreePath === undefined && thread.worktreeBranch === undefined) return thread
      const { worktreePath: _worktreePath, worktreeBranch: _worktreeBranch, ...updated } = thread
      return updated
    })
  }

  /** Session-local decisions belong to a durable row, including while its runtime is closed. */
  threadMarkedThisRun(id: string, flag: 'started' | 'fallbackTitled'): boolean {
    return this.#threadRunFlags[flag].has(id)
  }

  markThreadThisRun(id: string, flag: 'started' | 'fallbackTitled'): void {
    if (this.thread(id)) this.#threadRunFlags[flag].add(id)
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

  setThreadPinned(id: string, pinned: boolean, pinOrder?: string): void {
    this.#db
      .prepare(`UPDATE threads SET pinned = ?, pin_order = ? WHERE id = ?`)
      .run(pinned ? 1 : 0, pinOrder ?? null, id)
    this.#updateCachedThread(id, (thread) =>
      thread.pinned === pinned ? thread : { ...thread, pinned },
    )
    this.#updateSidebarThread(id, (thread) =>
      thread.pinned === pinned && thread.pinOrder === pinOrder
        ? thread
        : { ...thread, pinned, pinOrder },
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
   * The rows that keep one provider's helper sessions out of its chats. A refresh
   * asks for them every time, and parsing every provider's rows for that grew
   * with each imported chat.
   */
  internalProviderHistories(provider: ProviderId): Array<{
    provider: ProviderId
    threadId: string
    session: ProviderHistorySession
    loadedRevision: string | null
  }> {
    return sqliteRows<{ thread_id: string; metadata: string; loaded_revision: string | null }>(
      this.#db.prepare(
        `SELECT thread_id, metadata, loaded_revision FROM provider_history
         WHERE provider = ? AND json_extract(metadata, '$.internal') = 1`,
      ),
      provider,
    ).flatMap((row) => {
      const session = JSON.parse(row.metadata) as ProviderHistorySession
      if (session.internal !== true) return []
      return [{ provider, threadId: row.thread_id, session, loadedRevision: row.loaded_revision }]
    })
  }

  /**
   * Include temporary tasks so provider discovery cannot publish their internal prompts.
   * An imported chat that moved to another provider runs a session of its own
   * since, so it counts as native too.
   */
  /**
   * Imported chats of this provider that now run on a session of their own: a
   * provider that cannot reopen a saved session continued the chat in a new one.
   * `resolve` maps a stored session id to the one the provider lists. Nearly
   * every imported chat still runs on the session its id names, and a refresh
   * asks every time, so only the two ids are read until one differs.
   */
  movedProviderThreads(
    provider: ProviderId,
    resolve: (id: string) => string = (id) => id,
  ): StoredThread[] {
    return sqliteRows<{ id: string; provider_session_id: string }>(
      this.#movedProviderThreadIds,
      provider,
    ).flatMap((ids) => {
      if (ids.id === `external:${provider}:${resolve(ids.provider_session_id)}`) return []
      const row = sqliteRow<ThreadRow>(this.#findThread, ids.id)
      const thread = row && toThread(row)
      return thread ? [thread] : []
    })
  }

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

  /**
   * Where the last read of the chat's saved session ended, if its source reads on. It counts
   * for the merge that noted it: an older build merges without one and leaves this where it is.
   */
  providerHistoryProgress(threadId: string): ProviderHistoryProgress | undefined {
    const row = sqliteRow<{ read_mark: string | null; loaded_revision: string | null }>(
      this.#db.prepare(
        'SELECT read_mark, loaded_revision FROM provider_history WHERE thread_id = ?',
      ),
      threadId,
    )
    if (!row?.read_mark) return undefined
    try {
      const saved = JSON.parse(row.read_mark) as ProviderHistoryProgress & { revision?: string }
      return saved.revision !== undefined && saved.revision === row.loaded_revision
        ? saved
        : undefined
    } catch {
      return undefined
    }
  }

  /** Whether the chat shows a turn of its saved session. */
  showsImportedTurn(threadId: string, turnId: string): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM provider_history_events
           WHERE thread_id = ? AND event_key = ? AND active = 1 LIMIT 1`,
        )
        .get(threadId, `start:${turnId}`) !== undefined
    )
  }

  /** Whether turns of the chat's saved session were read into it. */
  hasImportedHistory(threadId: string): boolean {
    return (
      this.#db
        .prepare('SELECT 1 FROM provider_history_events WHERE thread_id = ? LIMIT 1')
        .get(threadId) !== undefined
    )
  }

  saveProviderHistory(
    provider: ProviderId,
    threadId: string,
    session: ProviderHistorySession,
  ): void {
    const saved = sqliteRow<{ metadata: string }>(
      this.#db.prepare(
        `SELECT metadata FROM provider_history
         WHERE provider = ? AND session_id = ? AND thread_id = ?`,
      ),
      provider,
      session.id,
      threadId,
    )
    this.#db
      .prepare(
        `INSERT INTO provider_history (provider, session_id, thread_id, metadata)
      VALUES (?, ?, ?, ?) ON CONFLICT(provider, session_id) DO UPDATE SET
        metadata = excluded.metadata,
        loaded_revision = CASE WHEN provider_history.thread_id = excluded.thread_id
          THEN provider_history.loaded_revision ELSE NULL END,
        read_mark = CASE WHEN provider_history.thread_id = excluded.thread_id
          THEN provider_history.read_mark ELSE NULL END,
        thread_id = excluded.thread_id`,
      )
      .run(provider, session.id, threadId, JSON.stringify(session))
    const thread = this.thread(threadId)
    if (!thread || !Number.isFinite(session.updatedAt)) return
    // A date that came from this session, with nothing done in the chat here since, follows
    // it back too; one of the chat's own only moves on.
    const theirs =
      saved !== undefined &&
      (JSON.parse(saved.metadata) as ProviderHistorySession).updatedAt === thread.lastActiveAt
    if (
      theirs ? session.updatedAt !== thread.lastActiveAt : session.updatedAt > thread.lastActiveAt
    )
      this.setThreadLastActive(threadId, session.updatedAt)
  }

  /** Notes something of a chat's session that is no news of it: the chat keeps its date. */
  noteProviderSession(threadId: string, session: ProviderHistorySession): void {
    this.#db
      .prepare('UPDATE provider_history SET metadata = ? WHERE thread_id = ?')
      .run(JSON.stringify(session), threadId)
  }

  setThreadLastActive(id: string, at: number): void {
    this.#db.prepare('UPDATE threads SET last_active_at = ? WHERE id = ?').run(at, id)
    this.#updateCachedThread(id, (thread) => ({ ...thread, lastActiveAt: at }))
    this.#updateSidebarThread(id, (thread) => ({ ...thread, lastActiveAt: at }))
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

  /**
   * Links a chat to the provider session it goes on in now. `thread_id` is
   * unique, so a session the chat ran on before (its provider rotated it, or
   * could not reopen it and started a new one) gives up its row and becomes
   * one the chat left: later scans neither import it as a chat of its own nor
   * read it into this one. What the chat read from it stays the chat's own, as
   * a left session's turns do, so reading the new session cannot retire it.
   * `resolve` maps a stored id to the one the provider lists, so the same
   * session under another spelling is only relinked, never left. Returns the
   * ids of `provider`'s sessions the chat left.
   */
  linkProviderHistory(
    provider: ProviderId,
    threadId: string,
    session: ProviderHistorySession,
    resolve: (id: string) => string = (id) => id,
  ): string[] {
    const link = (): string[] => {
      const earlier = sqliteRows<{ provider: string; session_id: string }>(
        this.#db.prepare(
          `SELECT provider, session_id FROM provider_history
           WHERE thread_id = ? AND NOT (provider = ? AND session_id = ?)`,
        ),
        threadId,
        provider,
        session.id,
      )
      const left = earlier.filter(
        (row) => row.provider !== provider || resolve(row.session_id) !== session.id,
      )
      if (earlier.length) {
        const leave = this.#db.prepare(
          `INSERT INTO left_provider_sessions (provider, session_id, thread_id, left_at)
           VALUES (?, ?, ?, ?) ON CONFLICT(provider, session_id) DO NOTHING`,
        )
        const now = Date.now()
        if (left.length) this.#markReplacedImports(threadId)
        for (const row of left) leave.run(row.provider, row.session_id, threadId, now)
        if (left.length)
          this.#db
            .prepare('DELETE FROM provider_history_events WHERE thread_id = ? AND active = 1')
            .run(threadId)
        this.#db
          .prepare(
            `DELETE FROM provider_history
             WHERE thread_id = ? AND NOT (provider = ? AND session_id = ?)`,
          )
          .run(threadId, provider, session.id)
      }
      this.saveProviderHistory(provider, threadId, session)
      return left.flatMap((row) => (row.provider === provider ? [row.session_id] : []))
    }
    return this.#db.isTransaction ? link() : this.#transaction(link)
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

  /**
   * The starts and ends of the chat's own turns and the user's messages in them, by which
   * provider echoes of those are told. Their steps stay on disk: a chat can have hundreds of MB of
   * them. Looks at a few hundred rows at a time, with other work in between.
   *
   * `seen` is what an earlier call found. This one goes on from there and adds to it.
   */
  async localHistory(
    threadId: string,
    seen: LocalHistory = noLocalHistory(),
  ): Promise<LocalHistory['rows']> {
    const next = this.#db.prepare(
      `SELECT MAX(seq) AS seq FROM
         (SELECT seq FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?)`,
    )
    // By the indexes alone: a chat can have 180,000 imported rows, none of which is looked at.
    const own = this.#db.prepare(
      `SELECT COUNT(*) AS count, TOTAL(e.seq) AS sum FROM events e
       WHERE e.thread_id = ? AND e.seq > ? AND e.seq <= ?
         AND NOT EXISTS (SELECT 1 FROM provider_history_events p WHERE p.event_seq = e.seq)`,
    )
    const rows = this.#db.prepare(
      `SELECT e.seq, e.payload FROM events e WHERE e.thread_id = ? AND e.seq > ? AND e.seq <= ?
         AND CASE
           WHEN EXISTS (SELECT 1 FROM provider_history_events p WHERE p.event_seq = e.seq) THEN 0
           WHEN json_valid(e.payload)
             THEN json_extract(e.payload, '$.type') IN ('turn.started', 'turn.completed')
               OR json_extract(e.payload, '$.item.role') = 'user' END
       ORDER BY e.seq`,
    )
    /** The chat's own rows that this call went over so far. */
    const passed = { count: 0, sum: 0 }
    let until = performance.now() + SLICE_MS
    for (let after = 0; !this.#closed && !this.#deleting(threadId);) {
      const again = after < seen.through
      const ahead = sqliteRow<{ seq: SqliteInteger | null }>(
        next,
        threadId,
        after,
        // Rows are only counted again there, which is quick.
        again ? 5000 : 500,
      )?.seq
      if (ahead == null && !again) break
      const last = again ? Math.min(Number(ahead ?? seen.through), seen.through) : Number(ahead)
      const { count, sum } = sqliteRow<{ count: SqliteInteger; sum: number }>(
        own,
        threadId,
        after,
        last,
      )!
      passed.count += Number(count)
      passed.sum += sum
      after = last
      if (!again) {
        if (Number(count) > 0)
          for (const row of sqliteRows<HistoryRow>(rows, threadId, seen.through, last)) {
            const event = parseDomainEvent(row.payload, `local history for thread ${threadId}`)
            if (event !== undefined) seen.rows.push({ seq: Number(row.seq), event })
          }
        Object.assign(seen, passed, { through: last })
      } else if (
        last === seen.through &&
        (passed.count !== seen.count || passed.sum !== seen.sum)
      ) {
        // Rows went, or were taken over. One that stays never changes, and no number comes twice.
        Object.assign(seen, noLocalHistory())
        Object.assign(passed, { count: 0, sum: 0 })
        after = 0
      }
      if (performance.now() < until) continue
      await nextTurn()
      until = performance.now() + SLICE_MS
    }
    return seen.rows
  }

  /** Whether the chat holds anything it did not get from a saved session. */
  hasLocalHistory(threadId: string): boolean {
    const local = this.#db.prepare(
      `SELECT 1 FROM events e WHERE e.thread_id = ? AND NOT EXISTS
         (SELECT 1 FROM provider_history_events p WHERE p.event_seq = e.seq) LIMIT 1`,
    )
    return local.get(threadId) !== undefined
  }

  /** The time each of the chat's imported entries was given, by its key. */
  async importedTimes(threadId: string): Promise<Map<string, number>> {
    const times = new Map<string, number>()
    const read = this.#db.prepare(
      `SELECT p.event_key, p.event_seq, e.at FROM provider_history_events p
       JOIN events e ON e.seq = p.event_seq
       WHERE p.thread_id = ? AND p.active = 1 AND p.event_seq > ? ORDER BY p.event_seq LIMIT 1000`,
    )
    for (let after = 0; ;) {
      const rows = sqliteRows<{ event_key: string; event_seq: SqliteInteger; at: SqliteInteger }>(
        read,
        threadId,
        after,
      )
      for (const row of rows) {
        after = Number(row.event_seq)
        times.set(row.event_key, Number(row.at))
      }
      if (rows.length < 1000) return times
      await nextTurn()
    }
  }

  /** The prompts that restores took out of the chat and no Undo put back, oldest first. */
  withdrawnPrompts(threadId: string): Item[] {
    return sqliteRows<PayloadRow>(
      this.#db.prepare('SELECT payload FROM withdrawn_prompts WHERE thread_id = ? ORDER BY seq'),
      threadId,
    ).flatMap(({ payload }) => {
      const event = parseDomainEvent(payload, `withdrawn prompt of thread ${threadId}`)
      return event?.type === 'item.started' || event?.type === 'item.completed' ? [event.item] : []
    })
  }

  /**
   * Before the first read of a session the chat moved to is merged. What the chat shows of the
   * session it left still counts as read from a provider after two moves: one by a build up to
   * 0.5.1, and one that carried the session on as a copy. Only such a copy holds it as well, and
   * then the read replaces it. Otherwise it becomes the chat's own here, or the read would take
   * it out: if it came from another provider, or `entries` lack one of its prompts. A copy brings
   * them along in their order, each with one of its own: a short one is often asked again.
   *
   * `words` takes off what older builds kept around a prompt. Returns whether this was such a
   * read. That is noted with it: a merge cut short leaves rows that tell nothing any more.
   * `merged`: a session read in parts is merged up to its last one already, under these keys.
   */
  async keepEarlierImports(
    threadId: string,
    entries: readonly ProviderHistoryEntry[],
    {
      words,
      merged,
      proceed,
    }: {
      words: (text: string) => string
      merged?: ReadonlySet<string> | undefined
      proceed: () => boolean
    },
  ): Promise<boolean> {
    const unread = this.#db.prepare(
      'SELECT 1 FROM provider_history WHERE thread_id = ? AND loaded_revision IS NULL',
    )
    if (!this.#hasMoved(threadId) || !unread.get(threadId)) return false
    const keys = new Set(merged)
    const prompts: Array<{ key: string; texts: Set<string> }> = []
    let provider: ProviderId | undefined
    for (const { key, event } of entries) {
      keys.add(key)
      if (event.type === 'thread.started') provider = event.thread.provider
      const text = promptText(event)
      if (text !== undefined) prompts.push({ key, texts: new Set([text, words(text)]) })
    }
    const read = this.#db.prepare(
      `SELECT json_extract(payload, '$.thread.provider') AS provider,
         CASE WHEN json_extract(payload, '$.item.role') = 'user'
           THEN json_extract(payload, '$.item.text') END AS prompt
       FROM events WHERE seq = ? AND json_valid(payload)`,
    )
    const earlier = (await this.#shownImports(threadId)).filter(({ key }) => !merged?.has(key))
    let from: 'copied' | 'other session' | 'other provider' | undefined
    let next = 0
    for (let index = 0; index < earlier.length && !this.#closed;) {
      const until = performance.now() + SLICE_MS
      while (index < earlier.length && (from === undefined || from === 'copied')) {
        const { seq, key } = earlier[index++]!
        const row = sqliteRow<EarlierImportRow>(read, seq)
        if (!row) continue
        const { prompt } = row
        if (row.provider !== null && provider && row.provider !== provider) from = 'other provider'
        else if (prompt !== null) {
          const plain = words(prompt)
          while (next < prompts.length) {
            const { key: copy, texts } = prompts[next]!
            if (copy === key || texts.has(prompt) || texts.has(plain)) break
            next += 1
          }
          from = next < prompts.length ? 'copied' : 'other session'
          next += 1
        }
        if (performance.now() >= until) break
      }
      if (from !== undefined && from !== 'copied') break
      await nextTurn()
    }
    if (this.#closed || !proceed()) return false
    this.#transaction(() => {
      // An entry both sessions hold under one name stays the read's to change.
      if (from !== 'copied')
        this.#db
          .prepare(
            `DELETE FROM provider_history_events WHERE thread_id = ? AND active = 1
               AND event_key NOT IN (SELECT value FROM json_each(?))`,
          )
          .run(threadId, JSON.stringify(from === 'other provider' && !merged ? [] : [...keys]))
      this.#db
        .prepare(
          "UPDATE provider_history SET loaded_revision = '', read_mark = NULL WHERE thread_id = ?",
        )
        .run(threadId)
    })
    return true
  }

  /** What the chat shows of its reads, in the order it was said, without what the rows hold. */
  async #shownImports(threadId: string): Promise<Array<{ seq: number; key: string }>> {
    const shown: Array<{ seq: number; key: string; at: number }> = []
    const read = this.#db.prepare(
      `SELECT p.event_seq, p.event_key, e.at FROM provider_history_events p
       JOIN events e ON e.seq = p.event_seq
       WHERE p.thread_id = ? AND p.active = 1 AND p.event_seq > ? ORDER BY p.event_seq LIMIT 1000`,
    )
    for (let after = 0; ;) {
      const rows = sqliteRows<{ event_key: string; event_seq: SqliteInteger; at: SqliteInteger }>(
        read,
        threadId,
        after,
      )
      for (const row of rows) {
        after = Number(row.event_seq)
        shown.push({ seq: after, key: row.event_key, at: Number(row.at) })
      }
      if (rows.length < 1000 || this.#closed) break
      await nextTurn()
    }
    return shown.sort((a, b) => a.at - b.at || a.seq - b.seq)
  }

  /** Reads what a provider saved into the chat, in one transaction. */
  mergeProviderHistory(
    threadId: string,
    revision: string,
    entries: readonly ProviderHistoryEntry[],
  ): boolean {
    this.#returnHiddenImportsNow(threadId)
    return this.#transaction(() => this.#mergeAll(threadId, revision, entries))
  }

  #mergeAll(threadId: string, revision: string, entries: readonly ProviderHistoryEntry[]): boolean {
    const merge = { changed: false }
    for (const _step of this.#mergeSteps(threadId, revision, entries, merge));
    return merge.changed
  }

  /**
   * The same in short transactions, with other requests answered between them: a first import
   * of 300 MB held the server for a minute. `openTurn` runs elsewhere, and clients were not
   * told the end its reader gave it; `reopened` turns out to run elsewhere, and they were.
   * Stops when `proceed` says no, and when the chat was restored between two of them: the
   * entries hold turns the restore dropped. The revision is only noted at the end, so the next
   * read of the chat merges the rest; `progress`, where that one goes on, is noted with it.
   * `part`: the entries are not all of the session.
   */
  async mergeProviderHistoryInSlices(
    threadId: string,
    revision: string,
    entries: readonly ProviderHistoryEntry[],
    options: {
      openTurn?: string | undefined
      reopened?: string | undefined
      part?: ProviderHistoryPart | undefined
      progress?: ProviderHistoryProgress | undefined
      proceed: () => boolean
    },
  ): Promise<{ changed: boolean; finished: boolean }> {
    if (this.#unsearchedMoves.has(threadId)) {
      await this.returnHiddenImportsOf(threadId)
      if (!options.proceed()) return { changed: false, finished: false }
    }
    const { openTurn, reopened, part, progress } = options
    const merge = { changed: false, openTurn, reopened, part, progress }
    const steps = this.#mergeSteps(threadId, revision, entries, merge)
    const restores = this.#restores.get(threadId)
    return this.#checkpoints.during(async (written) => {
      for (;;) {
        const until = performance.now() + SLICE_MS
        const finished = this.#transaction(() => {
          for (;;) {
            if (steps.next().done) return true
            if (performance.now() >= until) return false
          }
        })
        if (finished) return { changed: merge.changed, finished }
        await written()
        await nextTurn()
        if (!options.proceed() || this.#restores.get(threadId) !== restores)
          return { changed: merge.changed, finished }
      }
    })
  }

  /**
   * Brings the chat's imported rows to what the provider saved, one entry after the other.
   * Every step leaves the chat readable, so they can run in one transaction or in many.
   *
   * A step that changed keeps its row and with that its place. What only says how a turn
   * stands (its end, change, plan, running totals) goes to the end of the log instead, where
   * a client that has the chat gets it with the new steps. Everything else such a client
   * cannot learn from new rows alone is noted as a rewrite, and it reads the chat again.
   *
   * A row goes only for a newer one of its entry, also when that has another name now. What the
   * provider no longer has is hidden and stays stored: its file can have been cut short, or be
   * one of two, and nothing in it tells. Once a read has it again, it is shown in its old place,
   * also in a chat restored since.
   */
  *#mergeSteps(
    threadId: string,
    revision: string,
    entries: readonly ProviderHistoryEntry[],
    merge: {
      changed: boolean
      openTurn?: string | undefined
      reopened?: string | undefined
      part?: ProviderHistoryPart | undefined
      progress?: ProviderHistoryProgress | undefined
    },
  ): Generator<void, void> {
    const survey = yield* this.#surveyImports(threadId)
    const handedOn = merge.part?.rows
    let all = handedOn?.known
    // Given back at the end: a merge that is cut short leaves them behind the chat.
    if (handedOn) delete handedOn.known
    if (!all || !tellsOf(all, survey)) all = yield* this.#importedRows(threadId)
    const kept = new Set(entries.map(({ key }) => key))
    /**
     * The chat's current entries by key that this merge is about, oldest first, and of those
     * the ones that a later part of the same reading can still hold.
     */
    const { current, awaited } = merge.part
      ? yield* this.#rowsOfPart(threadId, all, kept, merge.part)
      : { current: new Map([...all].map(([key, { seqs }]) => [key, seqs])), awaited: undefined }
    const before = handedOn && [...current.keys()]
    const link = this.#db.prepare(
      'INSERT INTO provider_history_events (thread_id, event_key, event_seq) VALUES (?, ?, ?)',
    )
    const samePayload = this.#db.prepare('SELECT 1 FROM events WHERE seq = ? AND payload = ?')
    const sameCommand = this.#db.prepare(
      `SELECT 1 FROM events WHERE seq = ? AND json_valid(payload)
         AND json_remove(payload, '$.item.timeoutMs', '$.item.purpose')
           = json_remove(?, '$.item.timeoutMs', '$.item.purpose')`,
    )
    const sameButWording = this.#db.prepare(
      `SELECT 1 FROM events WHERE seq = ? AND json_valid(payload)
         AND json_extract(payload, '$.item.text') = '${SUBAGENTS_FINISHED_LINE_ONCE}'
         AND json_remove(payload, '$.item.text') = json_remove(?, '$.item.text')`,
    )
    const sameButPage = this.#db.prepare(
      `SELECT 1 FROM events
       WHERE seq = ? AND replace(payload, 'Settings › Agents', 'Settings › Accounts') = ?`,
    )
    /** The time limit of a command that ended says nothing any more, and what one was for is no
        news either: a reader that came to know them does not write every command of every chat
        anew. Nor does a line of our own that is worded anew, or an error that sends the reader to
        the page sign-ins had before: with nothing new after it, the end of the last imported
        turn would follow the chat's own turns. */
    const unchanged = (seq: number, event: DomainEvent, payload: string) =>
      samePayload.get(seq, payload) !== undefined ||
      (event.type === 'item.completed' &&
        event.item.type === 'command' &&
        sameCommand.get(seq, payload) !== undefined) ||
      (event.type === 'item.completed' &&
        event.item.type === 'notice' &&
        event.item.text === SUBAGENTS_FINISHED_LINE &&
        sameButWording.get(seq, payload) !== undefined) ||
      (event.type === 'item.completed' &&
        event.item.type === 'error' &&
        sameButPage.get(seq, payload) !== undefined)
    const storedNames = this.#db.prepare(
      `SELECT json_extract(payload, '$.item.id') AS item,
         COALESCE(json_extract(payload, '$.item.turnId'), json_extract(payload, '$.turn.id'),
           json_extract(payload, '$.turnId')) AS turn
       FROM events WHERE seq = ? AND json_valid(payload)`,
    )
    /** Whether a row holds its entry under names of before, which its place in the log goes by. */
    const namedOtherwise = (seq: number, event: DomainEvent) => {
      const names = sqliteRow<{ item: string | null; turn: string | null }>(storedNames, seq)
      const item =
        event.type === 'item.completed' || event.type === 'item.started' ? event.item.id : null
      return names?.item !== item || names.turn !== (orderedTurnId(event) ?? null)
    }
    const touched = () => {
      merge.changed = true
      this.#searchRevision += 1
      this.#deleteReplaySnapshot.run(threadId)
      this.#forgetReplaySnapshot(threadId)
    }
    const noteRewrite = this.#db.prepare(
      `UPDATE threads SET
         history_rewrite_after = MIN(COALESCE(history_rewrite_after, ?1), ?1),
         history_rewrite_through = MAX(COALESCE(history_rewrite_through, 0), ?2)
       WHERE id = ?3`,
    )
    let rewrittenThrough = 0
    /** Clients that have the row read the chat again. */
    const rewrote = (seq: number) => {
      rewrittenThrough = this.lastSeq(threadId)
      noteRewrite.run(seq - 1, rewrittenThrough, threadId)
    }
    const end = merge.reopened && current.get(`turn.completed:${merge.reopened}`)?.[0]
    if (end) {
      touched()
      rewrote(end)
    }

    yield* this.#followNewNames(threadId, current, entries)
    if (awaited) for (const key of awaited) if (!current.has(key)) awaited.delete(key)
    const gone = [...current].flatMap(([key, seqs]) =>
      kept.has(key) || awaited?.has(key) ? [] : seqs,
    )
    for (const key of current.keys()) if (!kept.has(key)) current.delete(key)
    for (let index = 0; index < gone.length; index += 100) {
      const seqs = gone.slice(index, index + 100)
      touched()
      rewrote(Math.min(...seqs))
      this.#hideImportedEvents(threadId, seqs)
      yield
    }
    /** Hidden rows of entries the chat does not show, oldest first. */
    const hidden = new Map<string, number[]>()
    const missing = new Set(entries.flatMap(({ key }) => (current.has(key) ? [] : [key])))
    const unshown = this.#db.prepare(
      `SELECT event_key, event_seq FROM provider_history_events
       WHERE thread_id = ? AND event_seq > ? AND event_seq <= ? AND active = 0 ORDER BY event_seq`,
    )
    for (const [after, last] of missing.size > 0 ? survey.hidden : []) {
      for (const row of sqliteRows<{ event_key: string; event_seq: SqliteInteger }>(
        unshown,
        threadId,
        after,
        last,
      )) {
        if (!missing.has(row.event_key)) continue
        const seqs = hidden.get(row.event_key)
        if (seqs) seqs.push(Number(row.event_seq))
        else hidden.set(row.event_key, [Number(row.event_seq)])
      }
      yield
    }

    // After a restore the local log holds, or deliberately dropped, everything the provider
    // saved until then, from the message on it went back to. What is older or later is new.
    const spans = this.#restoredSpans(threadId)
    const restoredAt = spans.reduce((latest, [, until]) => Math.max(latest, until), -Infinity)
    const older = spans.length > 0 && this.#turnsBefore(threadId, restoredAt)
    // A prompt it took out, saved with a time that is not its own, is not older.
    const withdrawn = new Set(
      older ? this.withdrawnPrompts(threadId).flatMap(({ text }) => text || []) : [],
    )
    const again = new Set<string | undefined>()
    if (withdrawn.size > 0)
      for (const { event } of entries)
        if (withdrawn.has(promptText(event) ?? '')) again.add(orderedTurnId(event))
    // Not known until the chat's index is complete: then any new row counts as an earlier one's.
    const newestTurn = this.#historyOrdered(threadId)
      ? this.#historyOrder.newestStart(threadId)
      : Infinity
    let turnAt = this.thread(threadId)?.createdAt ?? 0
    let wentOnOutside = false
    /** The turn a new row was written for: its later rows have to come after it. */
    let grew: string | undefined
    let turn: string | undefined
    for (const { key, event } of entries) {
      yield
      if (event.type === 'turn.started') turnAt = event.turn.createdAt
      turn = orderedTurnId(event) ?? turn
      const back = current.has(key) ? undefined : hidden.get(key)
      const olderTurn =
        older &&
        turn !== undefined &&
        turnAt > older.after &&
        turnAt <= older.before &&
        !again.has(turn) &&
        !spans.some(([from, until]) => turnAt >= from && turnAt <= until)
      const restored = turnAt <= restoredAt && !olderTurn
      if (back && !restored && turn !== undefined && merge.part?.cut.has(turn)) {
        // It came after everything the turn has, which can have been written anew since.
        this.#deleteImportedEvents(threadId, back)
        hidden.delete(key)
      } else if (back) {
        const seq = back.pop()!
        touched()
        this.#showImportedEvent(threadId, seq)
        rewrote(seq)
        this.#deleteImportedEvents(threadId, back)
        hidden.delete(key)
        current.set(key, [seq])
      }
      if (restored) continue
      const payload = JSON.stringify(event)
      const seqs = current.get(key)
      const seq = seqs?.at(-1)
      const growing = grew !== undefined && grew === turn
      if (seq !== undefined && !growing && unchanged(seq, event, payload)) continue

      const at =
        event.type === 'item.completed' || event.type === 'item.started'
          ? event.item.createdAt
          : event.type === 'turn.started'
            ? event.turn.createdAt
            : turnAt
      touched()
      const newName = seq !== undefined && namedOtherwise(seq, event)
      if (seqs && !growing && !newName && !saysHowTurnStands(event)) {
        rewrote(seqs[0]!)
        // A database can hold two current rows for one key; the last one stays.
        this.#deleteImportedEvents(threadId, seqs.slice(0, -1))
        this.#rewriteImportedEvent(seq!, threadId, event, at, payload)
        continue
      }
      // Clients had no end of a turn that runs elsewhere, and take a newer change, plan or
      // running total over an older one. Anything else they would show twice.
      const known = event.type === 'turn.completed' && event.turnId !== merge.openTurn
      if (seqs && (known || newName || !saysHowTurnStands(event))) rewrote(seqs[0]!)
      // A turn found later than newer ones is shown before them.
      if (!seqs && turnAt < newestTurn) rewrote(1)
      const next = this.#appendEventPayload(threadId, event, at, payload, true)
      if (olderTurn) this.#moveRestoreUndo.run(next, threadId)
      else if (event.type === 'turn.started') this.#dropPassedRestoreUndo.run(threadId, next)
      link.run(threadId, key, next)
      // No session here saw what happened there: the conversation can have been compacted.
      if (!seqs && !wentOnOutside && (event.type === 'turn.started' || saysCompacted(event))) {
        wentOnOutside = true
        this.tellAgain(threadId)
      }
      if (seqs) this.#deleteImportedEvents(threadId, seqs)
      if (!seqs || newName) grew = turn
      current.set(key, [next])
    }

    // A client's place in the log tells that it has the chat as it is now, so the log has to
    // go on after a rewrite: with the last row once more where nothing new came. Not after a
    // restore that can still be undone, which is so only while nothing follows it.
    if (
      rewrittenThrough > 0 &&
      this.lastSeq(threadId) <= rewrittenThrough &&
      !this.hasRestoreUndo(threadId)
    ) {
      const last = entries.findLast(({ key }) => current.has(key))
      const seqs = last && current.get(last.key)
      const row =
        seqs &&
        sqliteRow<{ at: SqliteInteger; payload: string }>(
          this.#db.prepare('SELECT at, payload FROM events WHERE seq = ?'),
          seqs.at(-1)!,
        )
      if (last && row) {
        const next = this.#appendEventPayload(
          threadId,
          last.event,
          Number(row.at),
          row.payload,
          true,
        )
        link.run(threadId, last.key, next)
        this.#deleteImportedEvents(threadId, seqs)
        current.set(last.key, [next])
      }
    }
    if (handedOn && before) {
      for (const key of before) if (!current.has(key) && !awaited?.has(key)) all.delete(key)
      for (const { key, event } of entries) {
        const seqs = current.get(key)
        if (seqs) all.set(key, { seqs, turn: turnOfKey(key) ?? turnOfItem(event) ?? null })
      }
      handedOn.known = all
    }
    // A reading that went through the whole session begins again when it is cut short: only it
    // knows what of the chat it did not find.
    if (!merge.part?.reading || merge.part.reading.until === undefined)
      this.#db
        .prepare(
          'UPDATE provider_history SET loaded_revision = ?, read_mark = ? WHERE thread_id = ?',
        )
        .run(
          revision,
          merge.progress ? JSON.stringify({ revision, ...merge.progress }) : null,
          threadId,
        )
    if (merge.changed) this.#rebuildLastSaid(threadId)
  }

  /**
   * How many imported rows a chat shows, which tells whether they are the same ones as before,
   * and where hidden ones are.
   */
  *#surveyImports(threadId: string): Generator<void, ImportsSurvey> {
    const survey: ImportsSurvey = { count: 0, sum: 0, hidden: [] }
    const some = this.#db.prepare(
      `SELECT COUNT(*) AS rows, MAX(event_seq) AS last, TOTAL(active) AS shown,
         TOTAL(active * event_seq) AS sum
       FROM (SELECT event_seq, active FROM provider_history_events
         WHERE thread_id = ? AND event_seq > ? ORDER BY event_seq LIMIT 5000)`,
    )
    for (let after = 0; ;) {
      const { rows, last, shown, sum } = sqliteRow<{
        rows: SqliteInteger
        last: SqliteInteger | null
        shown: number
        sum: number
      }>(some, threadId, after)!
      survey.count += shown
      survey.sum += sum
      if (Number(rows) > shown) survey.hidden.push([after, Number(last)])
      if (Number(rows) < 5000) return survey
      after = Number(last)
      yield
    }
  }

  /**
   * The imported rows a chat shows, by their entries, oldest first. Their payloads stay on disk
   * and are compared one at a time: reading every row of the chat at once took 3.9 GB for a
   * chat whose saved session had been read twenty times.
   */
  *#importedRows(threadId: string): Generator<void, Map<string, ImportedRow>> {
    const all = new Map<string, ImportedRow>()
    const links = this.#db.prepare(
      `SELECT event_key, event_seq FROM provider_history_events
       WHERE thread_id = ? AND active = 1 AND event_seq > ? ORDER BY event_seq LIMIT 1000`,
    )
    for (let after = 0; ;) {
      const rows = sqliteRows<{ event_key: string; event_seq: SqliteInteger }>(
        links,
        threadId,
        after,
      )
      for (const row of rows) {
        after = Number(row.event_seq)
        const known = all.get(row.event_key)
        if (known) known.seqs.push(after)
        else
          all.set(row.event_key, {
            seqs: [after],
            turn:
              turnOfKey(row.event_key) ?? (row.event_key.startsWith('item:') ? undefined : null),
          })
      }
      if (rows.length < 1000) return all
      yield
    }
  }

  /**
   * Those of a chat's rows that a part of the session says something about; the rest stays as it
   * is: by the turns' names, for the log holds a turn found later after newer ones. `awaited`
   * are the entries that a later part of the same reading can still hold: they can have
   * other names now, but none of them is gone yet.
   */
  *#rowsOfPart(
    threadId: string,
    all: ReadonlyMap<string, ImportedRow>,
    kept: ReadonlySet<string>,
    { turns, cut, goneItems, reading }: ProviderHistoryPart,
  ): Generator<void, { current: Map<string, number[]>; awaited: Set<string> }> {
    const current = new Map<string, number[]>()
    const awaited = new Set<string>()
    /** No row of the turns stands before it. */
    let first = reading ? 0 : Infinity
    if (!reading)
      for (const { seqs, turn } of all.values())
        if (turn && turns.has(turn)) first = Math.min(first, seqs[0]!)
    if (!reading && first !== Infinity) {
      if (this.historyIndexed(threadId)) {
        const names = [...turns].map((turn) => `t:${turn}`)
        for (let index = 0; index < names.length; index += 500)
          for (const seq of this.historyKeyFirstSeqs(
            threadId,
            names.slice(index, index + 500),
          ).values())
            first = Math.min(first, seq)
      } else first = 0
    }
    const placed = this.#db.prepare(
      `SELECT at, CASE WHEN json_valid(payload) THEN json_extract(payload, '$.item.turnId') END AS turn
       FROM events WHERE seq = ?`,
    )
    const names = new Map<string, string>()
    /** Reads the whole row, so it is done once in a reading. */
    const look = (row: ImportedRow, seq: number) => {
      const found = sqliteRow<{ at: SqliteInteger; turn: string | null }>(placed, seq)
      row.at = Number(found?.at)
      if (row.turn !== undefined) return
      // One text for all rows of a turn, not one each.
      const turn = found?.turn ?? null
      if (turn !== null && !names.has(turn)) names.set(turn, turn)
      row.turn = turn && names.get(turn)!
    }
    let passed = 0
    for (const [key, row] of all) {
      if ((passed += 1) % 100 === 0) yield
      const seq = row.seqs.at(-1)!
      if (kept.has(key) || goneItems?.has(key)) {
        current.set(key, row.seqs)
        continue
      }
      const unread = reading !== undefined && !reading.kept.has(key)
      const last = unread && reading.until === undefined
      if ((row.turn === undefined && seq >= first) || (unread && !last && row.at === undefined)) {
        look(row, seq)
        yield
      }
      const { turn, at = 0 } = row
      if (turn && turns.has(turn)) current.set(key, row.seqs)
      else if (last) {
        if (!(turn && cut.has(turn))) current.set(key, row.seqs)
      } else if (unread && at >= reading.from && at < reading.until!) {
        awaited.add(key)
        current.set(key, row.seqs)
      }
    }
    return { current, awaited }
  }

  /**
   * Links the rows of entries that this read names otherwise to their new names: a newer reader
   * can tell the turns of a session apart where an older one took it for one, and Codex names a
   * turn that just began after its place. Hidden as gone, the whole chat would be stored twice
   * for good, and one restored since would lose what it shows.
   */
  *#followNewNames(
    threadId: string,
    current: Map<string, number[]>,
    entries: readonly ProviderHistoryEntry[],
  ): Generator<void, void> {
    const names = new Set(entries.map(({ key }) => key))
    const gone = [...current].filter(([key]) => !names.has(key))
    if (gone.length === 0) return
    /** New names by what they hold, in the order of the session. */
    const added = new Map<string, string[]>()
    let turnAt = this.thread(threadId)?.createdAt ?? 0
    for (const { key, event } of entries) {
      yield
      if (event.type === 'turn.started') turnAt = event.turn.createdAt
      const held = current.has(key) ? undefined : heldContent(event, turnAt)
      if (held === undefined) continue
      const same = added.get(held)
      if (same) same.push(key)
      else added.set(held, [key])
    }
    const read = this.#db.prepare('SELECT at, payload FROM events WHERE seq = ?')
    const rename = this.#db.prepare(
      'UPDATE provider_history_events SET event_key = ? WHERE thread_id = ? AND event_seq = ?',
    )
    const newNames = new Map<string, string>()
    for (const [key, seqs] of added.size > 0 ? gone : []) {
      yield
      const row = sqliteRow<{ at: SqliteInteger; payload: string }>(read, seqs.at(-1)!)
      const event = row && parseDomainEvent(row.payload, `imported history for thread ${threadId}`)
      const held = event && heldContent(event, Number(row.at))
      const name = held && added.get(held)?.shift()
      if (!name) continue
      for (const seq of seqs) rename.run(name, threadId, seq)
      current.delete(key)
      current.set(name, seqs)
      newNames.set(key, name)
    }
    // Older versions go along, or the clean-up would no longer see that they were replaced.
    const older = this.#db.prepare(
      `SELECT event_key, event_seq FROM provider_history_events
       WHERE thread_id = ? AND active = 0 AND event_seq > ? ORDER BY event_seq LIMIT 1000`,
    )
    for (let after = 0; newNames.size > 0;) {
      const rows = sqliteRows<{ event_key: string; event_seq: SqliteInteger }>(
        older,
        threadId,
        after,
      )
      for (const row of rows) {
        after = Number(row.event_seq)
        const name = newNames.get(row.event_key)
        if (name !== undefined) rename.run(name, threadId, after)
      }
      if (rows.length < 1000) break
      yield
    }
  }

  /** Takes imported rows out of the chat and out of everything built from them. */
  #hideImportedEvents(threadId: string, seqs: readonly number[]): void {
    const list = JSON.stringify(seqs)
    for (const statement of HIDE_IMPORTED_EVENTS) this.#db.prepare(statement).run(list)
    this.#historyRowsRemoved(threadId)
  }

  /** Shows a hidden imported row in its old place, and finds it in every index again. */
  #showImportedEvent(threadId: string, seq: number): void {
    this.#db.prepare('UPDATE provider_history_events SET active = 1 WHERE event_seq = ?').run(seq)
    this.#forgetHistoryIndex(threadId)
    const row = sqliteRow<{ at: SqliteInteger; payload: string }>(
      this.#db.prepare('SELECT at, payload FROM events WHERE seq = ?'),
      seq,
    )
    const event = row && parseDomainEvent(row.payload, `imported history for thread ${threadId}`)
    if (!event) return
    if (HISTORY_STATE_EVENT_TYPES.has(event.type))
      this.#insertHistoryStateEvent.run(threadId, event.type, seq)
    this.#db.prepare('DELETE FROM session_search WHERE rowid = ?').run(seq)
    this.#indexEvent(seq, threadId, Number(row.at), event)
    if (event.type === 'usage.updated') {
      this.#indexUsageEvent(seq, threadId, Number(row.at), row.payload, true)
      this.#threadTokens.delete(threadId)
      this.#usageRewrites += 1
    }
    const submission = userSubmissionItemId(event)
    if (submission) this.#indexUserSubmission(seq, threadId, submission)
    if (event.type === 'diff.updated') this.#indexTurnDiff(seq, threadId, event.turnId)
  }

  /** Rows came back between others: those after them may count as their turn's, so the chat's
      history is indexed anew. */
  #forgetHistoryIndex(threadId: string): void {
    this.#db
      .prepare('DELETE FROM history_keys WHERE thread_id = ? AND key IN (?, ?)')
      .run(threadId, HISTORY_INDEX_COMPLETE_KEY, HISTORY_ORDER_COMPLETE_KEY)
    this.#historyOrder.forget(threadId)
    this.#historyRowsRemoved(threadId)
  }

  /** Gives an imported row what its provider saved since, in the place it has. */
  #rewriteImportedEvent(
    seq: number,
    threadId: string,
    event: DomainEvent,
    at: number,
    payload: string,
  ): void {
    this.#db.prepare('UPDATE events SET at = ?, payload = ? WHERE seq = ?').run(at, payload, seq)
    this.#db.prepare('DELETE FROM session_search WHERE rowid = ?').run(seq)
    this.#indexEvent(seq, threadId, at, event)
    if (event.type === 'usage.updated') {
      this.#indexUsageEvent(seq, threadId, at, payload, true)
      this.#threadTokens.delete(threadId)
      this.#usageRewrites += 1
    }
    if (event.type === 'turn.started') this.#historyOrder.moveStart(threadId, seq, at)
  }

  /**
   * Removes imported entries that a later read replaced, with everything built from
   * them. Sequence numbers are never reused.
   */
  #deleteImportedEvents(threadId: string, seqs: readonly number[]): void {
    if (seqs.length === 0) return
    const list = JSON.stringify(seqs)
    for (const statement of DELETE_IMPORTED_EVENTS) this.#db.prepare(statement).run(list)
    this.#historyRowsRemoved(threadId)
  }

  /** Removes a log of older builds that nothing ever read. */
  async removeQueuedTurnLog(pause: Pause = oneTurn): Promise<void> {
    await this.#cleanUp('queuedTurnLog', pause)
  }

  /**
   * The chats an older build moved, noted at the first open, before this build moves one: only
   * an older build hid anything. Each leaves the list once it was searched.
   */
  #findUnsearchedMoves(): Set<string> {
    const saved = sqliteRow<StringValueRow>(this.#readAppSetting, UNSEARCHED_MOVES_SETTING)?.value
    if (saved !== undefined) return new Set(JSON.parse(saved) as string[])
    const moved = sqliteRows<ThreadIdRow>(this.#db.prepare(MOVED_CHATS)).map(({ id }) => id)
    try {
      this.#writeAppSetting.run(UNSEARCHED_MOVES_SETTING, JSON.stringify(moved))
    } catch {
      // A full disk. Nothing is searched or removed in these chats until a later open notes them.
    }
    return new Set(moved)
  }

  /** `listener` hears of each chat that shows more than before, once all of it is back. */
  onTurnsReturned(listener: (threadId: string) => void): void {
    this.#turnsReturned = listener
  }

  /**
   * Gives chats back the turns that moving them to another session hid (moved-imports.ts):
   * all of them one after the other, or only `threadId`, for whoever is about to read or change
   * its rows. Costs nothing for a chat that was searched, or never moved.
   */
  returnHiddenImports(pause: Pause = oneTurn): Promise<void> {
    return this.#cleanUp('hiddenImports', pause).then(() => undefined)
  }

  returnHiddenImportsOf(threadId: string): Promise<void> {
    if (this.#closed || !this.#unsearchedMoves.has(threadId)) return Promise.resolve()
    const running = this.#hiddenImportRuns.get(threadId)
    if (running) return running
    const run = this.#cleanUp('hiddenImports', oneTurn, threadId)
      .then(() => undefined)
      // The chat is there without those turns; the next start looks again.
      .catch((error: unknown) => {
        if (!this.#closed) this.#hiddenImportsFailed(threadId, error)
      })
      .finally(() => this.#hiddenImportRuns.delete(threadId))
    this.#hiddenImportRuns.set(threadId, run)
    return run
  }

  /** The same at once, for a change that cannot wait and would leave nothing to go by. */
  #returnHiddenImportsNow(threadId: string): void {
    if (!this.#unsearchedMoves.has(threadId)) return
    const cleanUps = new CleanUps(this.#db, { deletes: this.#threadDeletes })
    for (let more = true; more;) {
      const step = cleanUps.step('hiddenImports', threadId)
      this.#hiddenImportsSearched(step)
      more = step.more
    }
  }

  #hiddenImportsSearched({ searched = [] }: CleanUpStep): void {
    for (const { threadId, returned, failure } of searched) {
      // One that failed stays on the list in the database, for the next start.
      this.#unsearchedMoves.delete(threadId)
      if (failure !== undefined) this.#hiddenImportsFailed(threadId, failure)
      if (!returned) continue
      // The rows came back through another connection: what this one keeps of the chat is old.
      this.#searchRevision += 1
      this.#usageRewrites += 1
      this.#threadTokens.delete(threadId)
      this.#forgetReplaySnapshot(threadId)
      this.#historyOrder.forget(threadId)
      this.#historyRowsRemoved(threadId)
      this.#turnsReturned(threadId)
    }
  }

  #hiddenImportsFailed(threadId: string, error: unknown): void {
    console.error(`[store] hidden turns of chat ${threadId} were not returned`, error)
  }

  /** Whether the chat ran on another provider session before. */
  #hasMoved(threadId: string): boolean {
    return this.#db.prepare(`${MOVED_CHATS} AND id = ?`).get(threadId) !== undefined
  }

  /**
   * Before a chat leaves its first session: marks the hidden rows that have a newer version. That
   * one becomes the chat's own, and then the clean-up could not tell them from the rest.
   */
  #markReplacedImports(threadId: string): void {
    const hidden = this.#db.prepare(
      `SELECT 1 FROM provider_history_events
       WHERE active = 0 AND event_seq > 0 AND +thread_id = ? LIMIT 1`,
    )
    if (this.#hasMoved(threadId) || !hidden.get(threadId)) return
    this.#db
      .prepare(
        `UPDATE provider_history_events AS old SET event_key = '${REPLACED_IMPORT_KEY}'
         FROM (SELECT event_key, MAX(event_seq) AS seq FROM provider_history_events
               WHERE thread_id = ?1 GROUP BY event_key) AS newest
         WHERE old.active = 0 AND +old.thread_id = ?1
           AND old.event_key = newest.event_key AND old.event_seq < newest.seq`,
      )
      .run(threadId)
  }

  /** Removes the imported entries that a later read replaced. Returns how many went. */
  removeReplacedImports(pause: Pause = oneTurn): Promise<number> {
    return this.#cleanUp('replacedImports', pause)
  }

  /**
   * Runs a clean-up (clean-ups.ts) to its end, in short steps with a `pause` after each. A
   * thread does them, so that no request waits for the disk with them; the server does them only
   * when no thread starts. A start resumes what a quit left. Returns how much went.
   */
  async #cleanUp(name: CleanUpName, pause: Pause, chat?: string): Promise<number> {
    const here = new CleanUps(this.#db, { deletes: this.#threadDeletes })
    if (!here.needed(name, chat)) return 0
    this.#db.exec(`PRAGMA busy_timeout = ${CLEAN_UP_BUSY_MS}`)
    const thread = new CleanUpThread(this.location)
    let removed = 0
    try {
      while (!this.#closed) {
        const answer = await thread.step(name, chat)
        if (this.#closed) break
        const step = answer ?? here.step(name, chat)
        this.#hiddenImportsSearched(step)
        // Only then: any look into the database can wait for the disk the thread is busy with.
        if (name === 'deletedChats') this.#threadDeletes.followMarks()
        removed += step.removed
        if (!step.more) break
        await pause()
      }
    } finally {
      await thread.stop()
    }
    return removed
  }

  /**
   * Gives the disk space of removed rows back once it is most of a large file. The
   * rewrite blocks, so it only runs before the server accepts a window, and only while
   * little data is left to rewrite: 1.4 GB took 146 s. A larger history keeps the file
   * size, and new rows use the free space; `harness history` can still reclaim it.
   */
  reclaimUnusedSpace(minimumFree = 512 * 1024 * 1024, maximumKept = 128 * 1024 * 1024): boolean {
    const value = (name: string) =>
      Number(Object.values(this.#db.prepare(`PRAGMA ${name}`).get() ?? {})[0] ?? 0)
    const pageSize = value('page_size')
    const free = value('freelist_count') * pageSize
    const kept = value('page_count') * pageSize - free
    if (free < minimumFree || free < kept || kept > maximumKept) return false
    this.reclaimHistorySpace()
    return true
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

  /** Back from its shelf as if it had never gone: its last activity and unread stay. */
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

  /** Its time has come: first in the list and unread, so that the user notices. */
  wakeSnoozedThread(id: string, dueAt: number, at = Date.now()): ThreadLifecycle | undefined {
    const row = sqliteRow<ActiveLifecycleRow>(this.#wakeSnoozedThreadStatement, at, at, id, dueAt)
    if (!row) return undefined
    const lifecycle = toActiveLifecycle(row)
    const woken = { lifecycle, lastActiveAt: at, unread: true }
    this.#updateCachedThread(id, (thread) => ({ ...thread, ...woken }))
    this.#updateSidebarThread(id, (thread) => ({ ...thread, ...woken }))
    return lifecycle
  }

  setThreadKeepActive(id: string, keepActive: boolean, at = Date.now()): ThreadLifecycle {
    // One write: a failure must not leave the chat woken without the flag that
    // keeps it from settling again.
    const row = sqliteRow<ActiveLifecycleRow>(
      this.#keepThreadActiveStatement,
      at,
      keepActive ? 1 : 0,
      id,
    )
    if (!row) throw new Error('thread not found')
    const updated = toActiveLifecycle(row)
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

  workPreferences(): ResultOf<'preferences.get'> {
    const row = sqliteRow<StringValueRow>(this.#readAppSetting, 'work.preferences')
    if (!row) return {}
    try {
      return WorkPreferencesSchema.partial().parse(JSON.parse(row.value))
    } catch {
      return {}
    }
  }

  updateWorkPreferences(changes: ResultOf<'preferences.get'>, initialize = false) {
    const current = this.workPreferences()
    // The first window contributes its saved values only where no client has written yet.
    const next = initialize ? { ...changes, ...current } : { ...current, ...changes }
    this.#writeAppSetting.run('work.preferences', JSON.stringify(next))
    return next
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
      .prepare(
        'SELECT model, effort, service_tier, next_account_id FROM thread_settings WHERE thread_id = ?',
      )
      .get(threadId)
    const approval = this.threadApproval(threadId)
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
    const model = text(row?.['model'])
    const effort = text(row?.['effort'])
    const serviceTier = text(row?.['service_tier'])
    const questions = this.threadQuestions(threadId)
    const nextAccountId = text(row?.['next_account_id'])
    return {
      ...(model !== undefined ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(approval ? { approval } : {}),
      ...(questions ? { questions } : {}),
      ...(nextAccountId ? { nextAccountId } : {}),
    }
  }

  /** The account a chat moves to once its turn has ended, if one was picked meanwhile. */
  nextAccount(threadId: string): AccountId | undefined {
    const row = this.#db
      .prepare('SELECT next_account_id FROM thread_settings WHERE thread_id = ?')
      .get(threadId)
    return AccountIdSchema.safeParse(row?.['next_account_id']).data
  }

  /** Keeps that pick, or takes it back, whatever else the chat is set to. */
  setNextAccount(threadId: string, accountId: AccountId | undefined): void {
    this.#db
      .prepare(
        `INSERT INTO thread_settings (thread_id, next_account_id) VALUES (?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET next_account_id = excluded.next_account_id`,
      )
      .run(threadId, accountId ?? null)
  }

  /** What becomes of the agent's questions in a chat; undefined while nobody has said. */
  threadQuestions(threadId: string): QuestionSettings | undefined {
    const row = this.#db
      .prepare('SELECT ask, wait_minutes FROM thread_questions WHERE thread_id = ?')
      .get(threadId)
    return QuestionSettingsSchema.safeParse({
      ask: row?.['ask'] === undefined ? undefined : row['ask'] === 1,
      waitMinutes: row?.['wait_minutes'],
    }).data
  }

  setThreadQuestions(threadId: string, { ask, waitMinutes }: QuestionSettings): void {
    this.#db
      .prepare(
        `INSERT INTO thread_questions (thread_id, ask, wait_minutes) VALUES (?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        ask = excluded.ask, wait_minutes = excluded.wait_minutes`,
      )
      .run(threadId, ask ? 1 : 0, waitMinutes)
  }

  /** Replaces the model, effort and tier together; the access level and what becomes of the
      agent's questions are kept apart. */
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
    // The project list names each chat's model, as the sidebar read does: an
    // empty one is none.
    const model = settings.model || undefined
    this.#updateSidebarThread(threadId, (thread) => {
      if (thread.model === model) return thread
      if (model !== undefined) return { ...thread, model }
      const { model: _model, ...updated } = thread
      return updated
    })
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

  providerExecutablePaths(): Readonly<Record<string, string>> {
    if (this.#providerExecutablePathsCache) return this.#providerExecutablePathsCache
    const row = sqliteRow<StringValueRow>(this.#readAppSetting, PROVIDER_EXECUTABLE_PATHS_SETTING)
    let paths: Record<string, string> = {}
    if (row) {
      try {
        paths = z.record(z.string(), z.string()).parse(JSON.parse(row.value))
      } catch {
        console.warn('[store] unreadable provider executable paths, using discovery')
      }
    }
    this.#providerExecutablePathsCache = Object.freeze(paths)
    return this.#providerExecutablePathsCache
  }

  updateProviderExecutablePath(
    source: string,
    executable: string,
  ): Readonly<Record<string, string>> {
    const next = { ...this.providerExecutablePaths() }
    if (executable === '') delete next[source]
    else next[source] = executable
    this.#writeAppSetting.run(PROVIDER_EXECUTABLE_PATHS_SETTING, JSON.stringify(next))
    this.#providerExecutablePathsCache = Object.freeze(next)
    return this.#providerExecutablePathsCache
  }

  accountRuntimeSettings(): readonly AccountRuntimeSetting[] {
    if (this.#accountRuntimeSettingsCache) return this.#accountRuntimeSettingsCache
    const row = sqliteRow<StringValueRow>(this.#readAppSetting, ACCOUNT_RUNTIME_SETTING)
    let settings: AccountRuntimeSetting[] = []
    if (row) {
      try {
        settings = z.array(AccountRuntimeSettingSchema).parse(JSON.parse(row.value))
      } catch {
        // A shape a newer build wrote leaves every account on the default runtime.
        console.warn('[store] unreadable account runtime settings, using engine defaults')
      }
    }
    this.#accountRuntimeSettingsCache = Object.freeze(settings)
    return this.#accountRuntimeSettingsCache
  }

  /** `null` returns the account to the default runtime. */
  updateAccountRuntimeSetting(
    provider: ProviderId,
    accountId: AccountId,
    runtime: string | null,
  ): readonly AccountRuntimeSetting[] {
    const others = this.accountRuntimeSettings().filter(
      (each) => each.provider !== provider || each.accountId !== accountId,
    )
    const next = Object.freeze(
      runtime === null ? others : [...others, Object.freeze({ provider, accountId, runtime })],
    )
    this.#writeAppSetting.run(ACCOUNT_RUNTIME_SETTING, JSON.stringify(next))
    this.#accountRuntimeSettingsCache = next
    return next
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
    const saved = sqliteRow<StringValueRow>(this.#readAppSetting, PHONE_ACCESS_SETTING)?.value
    if (!saved) return saved
    // A local preview stored grants in the device JSON. Keep a durable marker
    // until the checkpoint succeeds, including across a crash or a busy reader.
    const marker = 'phone-alerts-scrub'
    const state = sqliteRow<StringValueRow>(this.#readAppSetting, marker)?.value
    if (state === 'done' && !/"push"\s*:/.test(saved)) return saved
    let clean = saved
    if (/"push"\s*:/.test(saved)) {
      try {
        clean = JSON.stringify(JSON.parse(saved), (key, value) =>
          key === 'push' ? undefined : value,
        )
      } catch {
        clean = JSON.stringify({ enabled: false, devices: [] })
      }
    }
    const previous = this.#db.prepare('PRAGMA secure_delete').get()?.['secure_delete']
    this.#db.exec('PRAGMA secure_delete = ON')
    try {
      this.#writeAppSetting.run(marker, 'pending')
      this.#writeAppSetting.run(PHONE_ACCESS_SETTING, clean)
      const checkpoint = this.#db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      if (checkpoint?.['busy'] === 0) this.#writeAppSetting.run(marker, 'done')
    } finally {
      if (previous === 0) this.#db.exec('PRAGMA secure_delete = OFF')
      if (previous === 2) this.#db.exec('PRAGMA secure_delete = FAST')
    }
    return clean
  }

  setPhoneAccessState(value: string): void {
    this.#writeAppSetting.run(PHONE_ACCESS_SETTING, value)
  }

  /** The chats that work until a command passes, for the next start to say that they ended. */
  untilRuns(): Array<{ threadId: string; command: string }> {
    const value = sqliteRow<StringValueRow>(this.#readAppSetting, UNTIL_RUNS_SETTING)?.value
    if (!value) return []
    try {
      return z
        .array(z.object({ threadId: z.string(), command: z.string() }))
        .parse(JSON.parse(value))
    } catch {
      return []
    }
  }

  setUntilRuns(runs: ReadonlyArray<{ threadId: string; command: string }>): void {
    this.#writeAppSetting.run(UNTIL_RUNS_SETTING, JSON.stringify(runs))
  }

  /** Persisted simulator hub and agent control toggles. */
  simulatorSettings(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, SIMULATOR_SETTINGS_SETTING)?.value
  }

  setSimulatorSettings(value: string): void {
    this.#writeAppSetting.run(SIMULATOR_SETTINGS_SETTING, value)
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

  /**
   * Whether sub-agents may use other providers, on until the user switches it off
   * and always said, since an older client reads an absent answer as off; which
   * accounts they run as, and whether they go on after a restart, both absent
   * until the user chose.
   */
  subagentSettings(): SubagentSettings {
    const other = sqliteRow<StringValueRow>(
      this.#readAppSetting,
      SUBAGENT_OTHER_PROVIDERS_SETTING,
    )?.value
    const accounts = SubagentAccountsSchema.safeParse(
      sqliteRow<StringValueRow>(this.#readAppSetting, SUBAGENT_ACCOUNTS_SETTING)?.value,
    )
    const goOn = sqliteRow<StringValueRow>(this.#readAppSetting, SUBAGENT_RESTART_SETTING)?.value
    return {
      otherProviders: other !== 'false',
      ...(accounts.success ? { accounts: accounts.data } : {}),
      ...(goOn === 'true' || goOn === 'false' ? { continueAfterRestart: goOn === 'true' } : {}),
    }
  }

  setSubagentsContinueAfterRestart(goOn: boolean): SubagentSettings {
    this.#writeAppSetting.run(SUBAGENT_RESTART_SETTING, String(goOn))
    return this.subagentSettings()
  }

  setSubagentOtherProviders(allowed: boolean): SubagentSettings {
    this.#writeAppSetting.run(SUBAGENT_OTHER_PROVIDERS_SETTING, String(allowed))
    return this.subagentSettings()
  }

  setSubagentAccounts(accounts: SubagentAccounts): SubagentSettings {
    this.#writeAppSetting.run(SUBAGENT_ACCOUNTS_SETTING, accounts)
    return this.subagentSettings()
  }

  /** The notes added to every chat's agent; reply first is on until the user turns it off. */
  agentNoteSettings(): AgentNoteSettings {
    const replyFirst = sqliteRow<StringValueRow>(this.#readAppSetting, REPLY_FIRST_SETTING)?.value
    return { replyFirst: replyFirst !== 'false' }
  }

  updateAgentNoteSettings(settings: {
    [Key in keyof AgentNoteSettings]?: AgentNoteSettings[Key] | undefined
  }): AgentNoteSettings {
    if (settings.replyFirst !== undefined)
      this.#writeAppSetting.run(REPLY_FIRST_SETTING, String(settings.replyFirst))
    return this.agentNoteSettings()
  }

  /** Whether agents may use the computer (screen, mouse, keyboard); off until the user turns it on. */
  computerUseEnabled(): boolean {
    return sqliteRow<StringValueRow>(this.#readAppSetting, COMPUTER_USE_SETTING)?.value === 'true'
  }

  setComputerUseEnabled(enabled: boolean): void {
    this.#writeAppSetting.run(COMPUTER_USE_SETTING, String(enabled))
  }

  /** The ways into the user's own browser that are connected; none until the user connects one. */
  ownBrowserWays(): string[] {
    const value = sqliteRow<StringValueRow>(this.#readAppSetting, OWN_BROWSER_SETTING)?.value
    if (value === undefined) return []
    try {
      return z.array(z.string()).catch([]).parse(JSON.parse(value))
    } catch {
      return []
    }
  }

  setOwnBrowserWays(ids: readonly string[]): void {
    this.#writeAppSetting.run(OWN_BROWSER_SETTING, JSON.stringify(ids))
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

  /** The desktop's latest new-chat model and permission; null until a desktop saved one. */
  composerDefaults(): ComposerDefaults | null {
    const value = sqliteRow<StringValueRow>(this.#readAppSetting, COMPOSER_DEFAULTS_SETTING)?.value
    if (value === undefined) return null
    try {
      return ComposerDefaultsSchema.nullable().catch(null).parse(JSON.parse(value))
    } catch {
      return null
    }
  }

  setComposerDefaults(defaults: ComposerDefaults): void {
    this.#writeAppSetting.run(COMPOSER_DEFAULTS_SETTING, JSON.stringify(defaults))
  }

  /** Scheduled chats, as `ScheduleBook` serialized them. */
  schedulesSnapshot(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, SCHEDULES_SETTING)?.value
  }

  setSchedulesSnapshot(value: string): void {
    this.#writeAppSetting.run(SCHEDULES_SETTING, value)
  }

  /** What chats go on with outside their turns, and what was lost, as `BackgroundLedger` serialized it. */
  backgroundWorkSnapshot(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, BACKGROUND_WORK_SETTING)?.value
  }

  setBackgroundWorkSnapshot(value: string): void {
    this.#writeAppSetting.run(BACKGROUND_WORK_SETTING, value)
  }

  /** The last background tasks that ended, as `TaskEnds` serialized them. */
  taskEndsSnapshot(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, TASK_ENDS_SETTING)?.value
  }

  setTaskEndsSnapshot(value: string): void {
    this.#writeAppSetting.run(TASK_ENDS_SETTING, value)
  }

  /** The chats that go on by themselves after a crash, as `GoOnAfterCrash` serialized them. */
  goOnSnapshot(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, GO_ON_SETTING)?.value
  }

  setGoOnSnapshot(value: string): void {
    this.#writeAppSetting.run(GO_ON_SETTING, value)
  }

  /** The chats whose queued prompts wait for the user; undefined when nobody noted that yet. */
  heldQueues(): string[] | undefined {
    const value = sqliteRow<StringValueRow>(this.#readAppSetting, HELD_QUEUES_SETTING)?.value
    if (value === undefined) return undefined
    try {
      const ids: unknown = JSON.parse(value)
      if (Array.isArray(ids)) return ids.filter((id) => typeof id === 'string')
    } catch {
      // As unreadable as if it had never been noted.
    }
    return undefined
  }

  setHeldQueues(threadIds: Iterable<string>): void {
    this.#writeAppSetting.run(HELD_QUEUES_SETTING, JSON.stringify([...threadIds]))
  }

  /** The queued prompts, by chat, that their agent refused and only the user sends again. */
  refusedPrompts(): Map<string, Set<string>> {
    const refused = new Map<string, Set<string>>()
    const value = sqliteRow<StringValueRow>(this.#readAppSetting, REFUSED_PROMPTS_SETTING)?.value
    if (value === undefined) return refused
    try {
      for (const [threadId, ids] of z
        .array(z.tuple([z.string(), z.array(z.string())]))
        .parse(JSON.parse(value))) {
        const queued = new Set(this.queuedTurns(threadId).map((turn) => turn.id))
        const left = ids.filter((id) => queued.has(id))
        if (left.length > 0) refused.set(threadId, new Set(left))
      }
    } catch {
      // As unreadable as if none had been noted.
    }
    return refused
  }

  setRefusedPrompts(refused: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.#writeAppSetting.run(
      REFUSED_PROMPTS_SETTING,
      JSON.stringify([...refused].map(([threadId, ids]) => [threadId, [...ids]])),
    )
  }

  savedPrompts(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, SAVED_PROMPTS_SETTING)?.value
  }

  setSavedPrompts(value: string): void {
    this.#writeAppSetting.run(SAVED_PROMPTS_SETTING, value)
  }

  /** What the person wants every agent to hold to, of every project, in the order it was kept. */
  memories(): Memory[] {
    return sqliteRows<MemoryRow>(this.#db.prepare('SELECT * FROM memories ORDER BY id')).map(
      toMemory,
    )
  }

  addMemory(memory: {
    text: string
    projectPath?: string | undefined
    threadId?: string | undefined
    at: number
  }): Memory {
    const { text, projectPath, threadId, at } = memory
    return toMemory(
      requiredSqliteRow<MemoryRow>(
        this.#db.prepare(
          `INSERT INTO memories (text, project_path, thread_id, created_at, changed_at)
           VALUES (?, ?, ?, ?, ?) RETURNING *`,
        ),
        text,
        projectPath ?? null,
        threadId ?? null,
        at,
        at,
      ),
    )
  }

  /** Undefined when there is none of this id. */
  changeMemory(
    id: number,
    change: { text: string; projectPath?: string | undefined; at: number },
  ): Memory | undefined {
    const row = sqliteRow<MemoryRow>(
      this.#db.prepare(
        'UPDATE memories SET text = ?, project_path = ?, changed_at = ? WHERE id = ? RETURNING *',
      ),
      change.text,
      change.projectPath ?? null,
      change.at,
      id,
    )
    return row && toMemory(row)
  }

  /** Whether there was one. */
  removeMemory(id: number): boolean {
    return Number(this.#db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes) > 0
  }

  /**
   * The mark of what a chat's agent was told last (memory-note.ts, context-note.ts), '' for
   * nothing. It holds for the session it was told in: of one that took its place, also by an older
   * version of the app, nobody knows whether it has it, so it is told even that there is nothing
   * any more (`UNSURE_TOLD`).
   */
  told(threadId: string, what: ToldWhat): string {
    const thread = this.thread(threadId)
    const told = sqliteRow<{ told: string | null }>(
      this.#db.prepare(`SELECT ${TOLD_COLUMNS[what]} AS told FROM threads WHERE id = ?`),
      threadId,
    )?.told
    if (!thread || !told) return ''
    const end = told.indexOf(' ')
    if (end === 0 || told.slice(end + 1) === sessionOf(thread)) return told.slice(0, end)
    return UNSURE_TOLD
  }

  noteTold(threadId: string, marks: Told): void {
    const thread = this.thread(threadId)
    if (!thread) return
    for (const what of TOLD)
      if (marks[what] !== undefined)
        this.#db
          .prepare(`UPDATE threads SET ${TOLD_COLUMNS[what]} = ? WHERE id = ?`)
          .run(`${marks[what]} ${sessionOf(thread)}`, threadId)
  }

  /** A chat whose session starts with the conversation of another one knows what that was told. */
  carryTold(fromThreadId: string, toThreadId: string): void {
    for (const column of Object.values(TOLD_COLUMNS))
      this.#db
        .prepare(
          `UPDATE threads SET ${column} = (SELECT ${column} FROM threads WHERE id = ?)
           WHERE id = ?`,
        )
        .run(fromThreadId, toThreadId)
  }

  /**
   * The agent may have lost what it was told: its conversation was compacted or cleared, went
   * back to an earlier point, or went on outside the app. That there is nothing any more is then
   * told as well: a summary can still hold what was taken back.
   */
  tellAgain(threadId: string): void {
    for (const column of Object.values(TOLD_COLUMNS))
      this.#db
        .prepare(
          `UPDATE threads SET ${column} = '${UNSURE_TOLD}' || substr(${column}, instr(${column}, ' '))
           WHERE id = ? AND ${column} IS NOT NULL`,
        )
        .run(threadId)
  }

  memoryOn(): boolean {
    return sqliteRow<StringValueRow>(this.#readAppSetting, MEMORY_SETTING)?.value !== 'off'
  }

  setMemoryOn(on: boolean): void {
    this.#writeAppSetting.run(MEMORY_SETTING, on ? 'on' : 'off')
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

  /** The CLI versions the last launch read, as `CliProbe` serialized them. */
  cliVersionSnapshot(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, CLI_VERSIONS_SETTING)?.value
  }

  setCliVersionSnapshot(value: string): void {
    this.#writeAppSetting.run(CLI_VERSIONS_SETTING, value)
  }

  /** The install-time sign-in checks' last answers, as `SignInChecks` serialized them. */
  installSignInSnapshot(): string | undefined {
    return sqliteRow<StringValueRow>(this.#readAppSetting, INSTALL_SIGN_INS_SETTING)?.value
  }

  setInstallSignInSnapshot(value: string): void {
    this.#writeAppSetting.run(INSTALL_SIGN_INS_SETTING, value)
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
    if (!thread) {
      this.#threadRunFlags.started.delete(id)
      this.#threadRunFlags.fallbackTitled.delete(id)
    }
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

  /** The files a chat's own messages attached, sent and waiting. */
  threadAttachments(threadId: string): string[] {
    const rows = sqliteRows<{ files: string }>(
      this.#db.prepare(
        `SELECT json_extract(e.payload, '$.item.attachments') AS files
         FROM user_submission_items s JOIN events e ON e.seq = s.event_seq
         WHERE s.thread_id = ? AND json_valid(e.payload)
           AND json_type(e.payload, '$.item.attachments') = 'array'
         UNION ALL
         SELECT json_extract(payload, '$.attachments') FROM queued_turns
         WHERE thread_id = ? AND json_valid(payload)
           AND json_type(payload, '$.attachments') = 'array'`,
      ),
      threadId,
      threadId,
    )
    return [...new Set(rows.flatMap((row) => JSON.parse(row.files) as string[]))]
  }

  /**
   * Those of `files` that no message of any chat names, told by their file names.
   * A deleted chat names none, also while its rows are still being removed.
   */
  unnamedAttachments(files: readonly string[]): string[] {
    const left = new Map(files.map((file) => [path.basename(file), file]))
    const deleted = this.#threadDeletes.available
      ? 'AND s.thread_id NOT IN (SELECT thread_id FROM thread_deletions)'
      : ''
    const rows = this.#db
      .prepare(
        `SELECT e.payload FROM user_submission_items s JOIN events e ON e.seq = s.event_seq
         WHERE instr(e.payload, '"attachments":[') ${deleted}
         UNION ALL SELECT payload FROM queued_turns WHERE instr(payload, '"attachments":[')`,
      )
      .iterate() as Iterable<{ payload: string }>
    for (const { payload } of rows) {
      if (left.size === 0) break
      for (const name of left.keys()) if (payload.includes(name)) left.delete(name)
    }
    return [...left.values()]
  }

  /** The sub-agent chats a chat started and the ones those started, each after its own chat. */
  ownedThreadIds(ownerThreadId: string): string[] {
    return sqliteRows<{ id: string }>(
      this.#db.prepare(
        `WITH RECURSIVE owned(id, level, created_at) AS (
           SELECT id, 1, created_at FROM threads WHERE owner_thread_id = ?
           UNION ALL
           SELECT threads.id, owned.level + 1, threads.created_at
             FROM threads JOIN owned ON threads.owner_thread_id = owned.id
         )
         SELECT id FROM owned ORDER BY level, created_at`,
      ),
      ownerThreadId,
    ).map((row) => row.id)
  }

  /** The sub-agent chats that got a checkout of their own. */
  subagentsWithCheckout(): string[] {
    return sqliteRows<{ id: string }>(
      this.#db.prepare(
        `SELECT id FROM threads WHERE owner_thread_id IS NOT NULL AND worktree_branch IS NOT NULL`,
      ),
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
    this.#forgetReplaySnapshot(id)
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
    if (thread?.worktreeBranch) {
      throw new Error('discard the isolated session checkout before deleting it')
    }
    // A chat's sub-agents go with it.
    const ids = [id, ...this.ownedThreadIds(id)]
    // One transaction: a failure partway must not leave orphaned rows with
    // no owner and no path to ever clean them up.
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      if (options.keepSessionOut && thread && !thread.ephemeral) {
        this.#leaveProviderSession(thread)
      }
      this.#deleteSearchRows(ids)
      for (const threadId of ids) {
        this.#db.prepare(`DELETE FROM events WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM checkpoints WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM restore_undos WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM diff_decisions WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM design_runs WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM history_keys WHERE thread_id = ?`).run(threadId)
        this.#db.prepare(`DELETE FROM history_state_events WHERE thread_id = ?`).run(threadId)
        this.#historyOrder.remove(threadId)
        this.subagents.deleteFor(threadId)
        this.#db.prepare(`DELETE FROM threads WHERE id = ?`).run(threadId)
      }
      this.#db.exec('COMMIT')
      this.#searchRevision += 1
      for (const threadId of ids) {
        this.#historyDeltaRuns.delete(threadId)
        this.#historyEpochs.delete(threadId)
        this.#ephemeralThreads.delete(threadId)
        this.#forgetReplaySnapshot(threadId)
        this.#cacheThread(threadId, undefined)
      }
      this.#forgetQueuedThreadIds(ids)
      this.#invalidateSidebarThreads()
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Takes away chats that hold nothing but what a listing said of their saved sessions, with what
   * links them to those: as if they had never been listed. All in one transaction, and without
   * the read of the whole search table that `deleteThread` takes for each: no chat without events
   * is in it.
   */
  unlistThreads(ids: readonly string[]): void {
    this.batchLifecycleUpdates(() => {
      const statements = [
        'DELETE FROM provider_history WHERE thread_id = ?',
        'DELETE FROM history_keys WHERE thread_id = ?',
        'DELETE FROM threads WHERE id = ?',
      ].map((sql) => this.#db.prepare(sql))
      for (const id of ids) for (const statement of statements) statement.run(id)
    })
    for (const id of ids) this.#cacheThread(id, undefined)
    this.#invalidateSidebarThreads()
  }

  /**
   * The search rows of every chat in `ids`, in one scan of the search table:
   * its chat column has no index, so each statement reads every row. Rows no
   * event names any more go too.
   */
  #deleteSearchRows(ids: readonly string[]): void {
    this.#db
      .prepare(`DELETE FROM session_search WHERE thread_id IN (SELECT value FROM json_each(?))`)
      .run(JSON.stringify(ids))
  }

  /** Keeps a deleted chat's saved session out of history imports. */
  #leaveProviderSession(thread: StoredThread): void {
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
      .run(thread.provider, session, thread.id, Date.now(), thread.provider, thread.id, session)
  }

  /**
   * Deletes a chat and its sub-agent chats as `deleteThread` does, without
   * holding the event loop for the seconds a long chat takes. This one short
   * transaction removes the chats' own rows and every row there is one of per
   * chat, so from its commit on no reader sees them. Their events, search rows
   * and the rows built from events stay under a durable mark and go in
   * bounded batches: `finishThreadDeletes`, which a start resumes.
   */
  beginThreadDelete(id: string, options: { keepSessionOut?: boolean } = {}): void {
    // Without the table for the marks (a database that could not grow when
    // it opened), a delete stays one transaction.
    if (!this.#threadDeletes.available) {
      this.deleteThread(id, options)
      return
    }
    const thread = this.thread(id)
    if (thread?.worktreeBranch) {
      throw new Error('discard the isolated session checkout before deleting it')
    }
    const ids = [id, ...this.ownedThreadIds(id)]
    // With foreign keys on, the chat's row cascades into every row that names
    // it, which is what takes the time. Without, those rows stay behind under
    // the mark; every reader of them goes through the chat's row or the mark.
    // The setting cannot change inside a transaction, so it wraps this one.
    this.#db.exec('PRAGMA foreign_keys = OFF')
    try {
      this.#transaction(() => {
        if (options.keepSessionOut && thread && !thread.ephemeral) {
          this.#leaveProviderSession(thread)
        }
        this.#threadDeletes.mark(ids, Date.now())
        for (const threadId of ids) {
          for (const table of THREAD_ROW_TABLES) {
            this.#db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(threadId)
          }
          for (const table of THREAD_OUTLIVING_TABLES) {
            this.#db
              .prepare(`UPDATE ${table} SET thread_id = NULL WHERE thread_id = ?`)
              .run(threadId)
          }
          this.subagents.deleteFor(threadId)
          this.#db.prepare(`DELETE FROM threads WHERE id = ?`).run(threadId)
        }
      })
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON')
    }
    this.#threadDeletes.enqueue(ids)
    this.#searchRevision += 1
    for (const threadId of ids) {
      this.#historyDeltaRuns.delete(threadId)
      this.#historyOrder.forget(threadId)
      this.#historyEpochs.delete(threadId)
      this.#ephemeralThreads.delete(threadId)
      this.#forgetReplaySnapshot(threadId)
      this.#cacheThread(threadId, undefined)
    }
    this.#forgetQueuedThreadIds(ids)
    this.#invalidateSidebarThreads()
  }

  /**
   * Deleting a chat removes its queued turns with it. Only a set that still
   * names one of the chats is read again, so the project list keeps its
   * source otherwise.
   */
  #forgetQueuedThreadIds(ids: readonly string[]): void {
    const cached = this.#queuedThreadIdsCache
    if (cached && ids.some((threadId) => cached.has(threadId))) {
      this.#queuedThreadIdsCache = undefined
    }
  }

  /**
   * Removes what deleted chats left behind, one bounded transaction per
   * event-loop turn, so other requests are answered in between. Resolves once
   * nothing is left, including chats deleted meanwhile: for gigabytes of rows
   * after minutes, so no request waits for it. A start gives a longer `pause`.
   * A person who deletes a chat meanwhile ends that pause and those after it.
   */
  async finishThreadDeletes(pause: Pause = oneTurn): Promise<void> {
    if (pause === oneTurn || !this.#threadDeleteRun) this.#threadDeletePause = pause
    if (pause === oneTurn) this.#endThreadDeletePause()
    while (this.#threadDeletes.hasWork()) {
      this.#threadDeleteRun ??= this.#runThreadDeletes().finally(() => {
        this.#threadDeleteRun = undefined
      })
      await this.#threadDeleteRun
    }
  }

  async #runThreadDeletes(): Promise<void> {
    await this.#cleanUp('deletedChats', () => {
      const ended = new Promise<void>((resolve) => (this.#endThreadDeletePause = resolve))
      return Promise.race([this.#threadDeletePause(), ended])
    })
    if (this.#closed) throw new Error('The store closed before deleted chats were removed.')
  }

  /** Removes the turn patches an earlier build kept beside the newest one. */
  async cleanUpSupersededEvents(pause: Pause): Promise<void> {
    await this.#cleanUp('supersededEvents', pause)
  }

  /** Whether the chat was deleted and its rows are still being removed. */
  #deleting(threadId: string): boolean {
    return this.#threadDeletes.pending.has(threadId)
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
      closedThreads: count(
        `SELECT count(*) AS count FROM threads WHERE ${ARCHIVED_AT} IS NOT NULL`,
      ),
      events: count(
        this.#threadDeletes.pending.size === 0
          ? 'SELECT count(*) AS count FROM events'
          : `SELECT count(*) AS count FROM events
             WHERE thread_id NOT IN (SELECT thread_id FROM thread_deletions)`,
      ),
    }
  }

  exportHistory(destination: string): void {
    this.#transaction(() => this.#writeHistoryArchive(destination))
  }

  /** No automatic retention: preview the exact eligible archived tasks before applying. */
  historyCleanupCandidates(before: number): string[] {
    if (!Number.isFinite(before) || before <= 0) throw new Error('cleanup requires a valid date')
    return sqliteRows<{ id: string }>(
      this.#db.prepare(
        `SELECT id FROM threads WHERE ${ARCHIVED_AT} < ? AND worktree_branch IS NULL
         ORDER BY ${ARCHIVED_AT}, id`,
      ),
      before,
    ).map((row) => row.id)
  }

  pruneHistory(before: number, archive: string): number {
    let closed = 0
    let ids: string[] = []
    this.#transaction(() => {
      const candidates = this.historyCleanupCandidates(before)
      closed = candidates.length
      // A chat's sub-agents go with it, as in `deleteThread`. They are never
      // closed themselves, so left behind nothing could reach or remove them.
      ids = [...new Set(candidates.flatMap((id) => [id, ...this.ownedThreadIds(id)]))]
      // Their provider sessions stay on disk. Like a deleted chat's, they are kept out of
      // provider history, which would otherwise import them as new chats.
      const sessions = candidates.flatMap((id) => {
        const thread = this.thread(id)
        return thread && !thread.ephemeral
          ? [{ id, provider: thread.provider, session: thread.providerSessionId ?? thread.id }]
          : []
      })
      // The archive is flushed to disk while the transaction still holds the
      // selected state. A failed write cannot erase even one conversation.
      this.#writeHistoryArchive(archive, ids)
      this.#deleteSearchRows(ids)
      for (const id of ids) {
        for (const table of [
          'events',
          'checkpoints',
          'restore_undos',
          'diff_decisions',
          'design_runs',
          'history_keys',
          'history_state_events',
          'history_runs',
        ]) {
          this.#db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(id)
        }
        this.subagents.deleteFor(id)
        this.#db.prepare('DELETE FROM threads WHERE id = ?').run(id)
      }
      // After the deletes: a session another remaining chat runs on is still that chat's.
      const leave = this.#db.prepare(
        `INSERT INTO left_provider_sessions (provider, session_id, thread_id, left_at)
         SELECT ?, ?, ?, ? WHERE NOT EXISTS (
           SELECT 1 FROM threads WHERE provider = ? AND COALESCE(provider_session_id, id) = ?)
         ON CONFLICT(provider, session_id) DO NOTHING`,
      )
      const now = Date.now()
      for (const { id, provider, session } of sessions)
        leave.run(provider, session, id, now, provider, session)
    })
    for (const id of ids) {
      this.#ephemeralThreads.delete(id)
      this.#historyDeltaRuns.delete(id)
      this.#historyOrder.forget(id)
      this.#historyEpochs.delete(id)
      this.#forgetReplaySnapshot(id)
      this.#cacheThread(id, undefined)
    }
    this.#searchRevision += 1
    this.#searchSnapshots.clear()
    this.#queuedThreadIdsCache = undefined
    this.#invalidateSidebarThreads()
    return closed
  }

  /**
   * Explicit maintenance: remove the turn patches and the sub-agent rows that a newer one
   * repeats whole. The transcript reads the newest, so it is unchanged.
   */
  removeSupersededEvents(): SupersededCounts {
    return this.#superseded.removeAll()
  }

  /**
   * Explicit maintenance: remove streamed text fragments that a later
   * completed event of the same item already contains in full. Replay reads
   * the completed text, so the transcript is unchanged. Delta-first recovery
   * sequences and imported provider records stay exact.
   */
  foldCompletedItemDeltas(): number {
    let removed = 0
    // The DELETE excludes fragments retained by provider history. The remaining
    // fragments have no child references, so skip per-event foreign-key checks.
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
      // A deleted chat's rows still being removed are not history any more.
      const notDeleted = this.#threadDeletes.available
        ? ' WHERE thread_id NOT IN (SELECT thread_id FROM thread_deletions)'
        : ''
      for (const table of tables) {
        const key = table === 'threads' ? 'id' : 'thread_id'
        if (ids) {
          const query = this.#db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`)
          for (const id of ids) for (const row of query.iterate(id)) write({ table, row })
        } else {
          // A deleted chat's provider history row stays after the delete, as it always did.
          const kept = table === 'threads' || table === 'provider_history' ? '' : notDeleted
          for (const row of this.#db.prepare(`SELECT * FROM ${table}${kept}`).iterate())
            write({ table, row })
        }
      }
      // What a restore took out of its chat, under the restore's token instead of the chat's id.
      const withdrawn = (restores: string) =>
        this.#db.prepare(
          `SELECT * FROM restore_undo_events
           WHERE token IN (SELECT token FROM restore_undos${restores}) ORDER BY seq`,
        )
      if (ids) {
        const query = withdrawn(' WHERE thread_id = ?')
        for (const id of ids)
          for (const row of query.iterate(id)) write({ table: 'restore_undo_events', row })
      } else {
        for (const row of withdrawn(notDeleted).iterate())
          write({ table: 'restore_undo_events', row })
      }
      // A sub-agent run keeps its full task and result here, and the parent's transcript
      // only a shortened card. The rows a prune deletes with a chat, as subagents.deleteFor
      // finds them, go in once each.
      if (ids) {
        const query = this.#db.prepare(
          'SELECT * FROM subagent_runs WHERE parent_thread_id = ? OR thread_id = ?',
        )
        const written = new Set<string>()
        for (const id of ids)
          for (const row of query.iterate(id, id)) {
            const itemId = String((row as { item_id: unknown }).item_id)
            if (written.has(itemId)) continue
            written.add(itemId)
            write({ table: 'subagent_runs', row })
          }
      } else {
        for (const row of this.#db.prepare('SELECT * FROM subagent_runs').iterate())
          write({ table: 'subagent_runs', row })
      }
      fsyncSync(descriptor)
      complete = true
    } finally {
      closeSync(descriptor)
      if (!complete) rmSync(destination, { force: true })
    }
  }

  /**
   * A saved run of the removed Design mode. No turn reads or writes these any more; old rows
   * stay until their chat is deleted, history export still copies them verbatim, and tests seed
   * them to prove a chat with one behaves as an ordinary chat.
   */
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
    return this.#mutateQueuedTurn(threadId, queueId, 'queued', () => {
      // A lost enqueue reply must never resurrect a prompt removed on another device.
      this.#db
        .prepare(
          `INSERT OR IGNORE INTO removed_prompts
        SELECT thread_id, client_submission_id FROM queued_turns
        WHERE thread_id = ? AND queue_id = ? AND client_submission_id LIKE 'local:%'`,
        )
        .run(threadId, queueId)
      this.#deleteQueuedTurn.run(threadId, queueId)
    })
  }

  updateQueuedTurn(
    threadId: string,
    id: string,
    change: { text: string } | { index: number },
  ): void {
    this.#transaction(() => {
      if (!this.#findQueuedTurn.get(threadId, id))
        throw Error('That queued prompt already started or was removed.')
      if ('text' in change) {
        this.#db
          .prepare(
            `UPDATE queued_turns SET payload = json_set(payload, '$.text', ?)
          WHERE thread_id = ? AND queue_id = ? AND state = 'queued'`,
          )
          .run(change.text, threadId, id)
        return
      }
      const rows = sqliteRows<AdjacentQueuedTurnRow>(
        this.#db.prepare(
          `SELECT queue_id, position FROM queued_turns WHERE thread_id = ? AND state = 'queued' ORDER BY position`,
        ),
        threadId,
      )
      const ids = rows.map((row) => row.queue_id)
      ids.splice(ids.indexOf(id), 1)
      ids.splice(change.index, 0, id)
      const write = this.#db.prepare(
        'UPDATE queued_turns SET position = ? WHERE thread_id = ? AND queue_id = ?',
      )
      rows.forEach((row, i) => {
        if (row.queue_id !== ids[i]) write.run(row.position, threadId, ids[i]!)
      })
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
      this.#dispatchQueuedTurn.run(intent, threadId, queueId)
      return { ...stored, intent }
    })
    if (claimed) this.#queuedThreadIdsCache = undefined
    return claimed
  }

  restoreQueuedTurn(threadId: string, queueId: string): boolean {
    return this.#mutateQueuedTurn(threadId, queueId, 'dispatching', () => {
      this.#restoreQueuedTurn.run(threadId, queueId)
    })
  }

  completeQueuedTurn(threadId: string, queueId: string): boolean {
    return this.#mutateQueuedTurn(threadId, queueId, 'dispatching', () => {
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
    project: () => void,
  ): boolean {
    const changed = this.#transaction(() => {
      const exists = this.#queuedTurnInState.get(threadId, queueId, state)
      if (!exists) return false
      project()
      return true
    })
    if (changed) this.#queuedThreadIdsCache = undefined
    return changed
  }

  #clearQueuedTurns(threadId: string): void {
    this.setQueueWakeup(threadId)
    const exists = this.#hasQueuedTurn.get(threadId)
    if (!exists) return
    // Stop All must also settle a phone send whose acknowledgement was lost.
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO removed_prompts
      SELECT thread_id, client_submission_id FROM queued_turns
      WHERE thread_id = ? AND client_submission_id LIKE 'local:%'`,
      )
      .run(threadId)
    this.#clearQueuedTurnsStatement.run(threadId)
    this.#queuedThreadIdsCache = undefined
  }

  #recoverQueuedTurnClaims(): void {
    this.#db
      .prepare(
        `UPDATE queued_turns SET state = 'queued', intent = 'normal' WHERE state = 'dispatching'`,
      )
      .run()
  }

  #transaction<T>(action: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      // A rolled-back delta took its index rows with it.
      this.#historyDeltaRuns.clear()
      this.#historyOrder.forget()
      // SQLite may have rolled the transaction back itself (a full disk, an I/O error).
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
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

  /** Forgets one decision, as when the reject it recorded was undone. */
  clearDiffDecision(threadId: string, targetId: string): void {
    this.#db
      .prepare(`DELETE FROM diff_decisions WHERE thread_id = ? AND target_id = ?`)
      .run(threadId, targetId)
  }

  diffDecision(threadId: string, targetId: string): DiffDecision | undefined {
    if (this.#deleting(threadId)) return undefined
    const row = sqliteRow<DiffDecisionRow>(
      this.#db.prepare(`SELECT decision FROM diff_decisions WHERE thread_id = ? AND target_id = ?`),
      threadId,
      targetId,
    )
    if (!row) return undefined
    return this.#parseDiffDecision(row.decision)
  }

  diffDecisions(threadId: string, targetIds: readonly string[]): Map<string, DiffDecision> {
    const decisions = new Map<string, DiffDecision>()
    if (this.#deleting(threadId)) return decisions
    // Leave room for the thread ID even on SQLite builds with a 999-variable limit.
    const batchSize = 500
    for (let offset = 0; offset < targetIds.length; offset += batchSize) {
      const keys = targetIds.slice(offset, offset + batchSize)
      const rows = sqliteRows<DiffDecisionRow & { target_id: string }>(
        this.#db.prepare(
          `SELECT target_id, decision FROM diff_decisions
           WHERE thread_id = ? AND target_id IN (${keys.map(() => '?').join(',')})`,
        ),
        threadId,
        ...keys,
      )
      for (const row of rows) {
        const decision = this.#parseDiffDecision(row.decision)
        if (decision) decisions.set(row.target_id, decision)
      }
    }
    return decisions
  }

  #parseDiffDecision(value: string): DiffDecision | undefined {
    const parsed = DiffDecisionSchema.safeParse(value)
    if (parsed.success) return parsed.data
    console.warn(`[store] unknown diff decision '${value}', treating as undecided`)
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
      }
      states.set(row.thread_id, state)

      if (event.type === 'turn.started') state.openTurns.add(event.turn.id)
      if (event.type === 'item.started' || event.type === 'item.completed')
        state.activeItems.set(event.item.id, event.item)
      if (event.type === 'approval.requested') state.approvals.add(event.request.id)
      if (event.type === 'user_input.requested') state.userInputs.add(event.request.id)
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
      // Read before anything below writes to those chats.
      const goesOn = this.#subagentsThatGoOn(at)
      const closed = sqliteRow<StringValueRow>(this.#readAppSetting, CLOSED_AT_SETTING)
      const closedAt = Math.min(at, Number(closed?.value ?? 0) || 0)
      for (const [threadId, state] of this.#interruptedThreadStates(rows)) {
        const asked = state.approvals.size > 0 || state.userInputs.size > 0
        // An open turn ended with the old process, not at this restart, which can come much later.
        // What it wrote last to its chat can be much earlier: a long command prints nothing. That
        // is all there is when it waited for the user, or when the process noted no end.
        const endedAt =
          state.openTurns.size > 0
            ? Math.max(this.#lastEventAt(threadId) ?? 0, asked ? 0 : closedAt) || undefined
            : undefined
        if (asked) this.#askedWhenCut.add(threadId)
        for (const event of interruptedLifecycleEvents(state, at, { endedAt })) {
          this.#appendEvent(threadId, event, at)
        }
        if (state.openTurns.size === 0) continue
        this.#appendEvent(
          threadId,
          { type: 'thread.error', threadId, message: RESTART_INTERRUPTION_MESSAGE },
          at,
        )
        this.touchThread(threadId, true, at)
        recovered.push(threadId)
      }
      // Sub-agents died with that process too; their parents' rows say so. The ones the broker
      // goes on with (`continueAfterRestart`) say again that they run, which the events above
      // took from their rows.
      const settled = this.subagents.interruptUnfinished(at, (run) => goesOn.has(run.itemId))
      for (const run of [...settled, ...this.subagents.unfinished()]) {
        this.#appendEvent(
          run.parentThreadId,
          { type: 'item.completed', item: subagentRunItem(run) },
          at,
        )
      }
      this.#db.exec('COMMIT')
      this.#recovered = true
      return recovered
    } catch (error) {
      // The append/touch calls above also wrote to in-memory caches and the
      // search revision; a database rollback does not undo those.
      this.#historyDeltaRuns.clear()
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      this.#threadCache.clear()
      this.#invalidateSidebarThreads()
      this.#searchRevision += 1
      throw error
    }
  }

  /** Whether the chat waited for the person's answer when the last process ended. */
  askedWhenCut(threadId: string): boolean {
    return this.#askedWhenCut.has(threadId)
  }

  /**
   * The sub-agents that worked when the last process ended and go on in this one: unless the
   * user turned that off, the chat is closed, it was long ago, or it happened to the same run
   * before (a run that takes the app down with it must not do so at every start).
   */
  #subagentsThatGoOn(at: number): Set<string> {
    if (this.subagentSettings().continueAfterRestart === false) return new Set()
    return new Set(
      this.subagents
        .unfinished()
        .filter((run) => {
          const parent = this.thread(run.parentThreadId)
          const last = (run.threadId && this.#lastEventAt(run.threadId)) || run.createdAt
          return (
            // The user's check of a turn is asked for again with a press; its task, the turn's
            // whole diff, is kept nowhere.
            !run.check &&
            parent !== undefined &&
            parent.closedAt === undefined &&
            (run.restarts ?? 0) < SUBAGENT_LIMITS.restarts &&
            at - last < SUBAGENT_RESTART_LIMIT_MS
          )
        })
        .map((run) => run.itemId),
    )
  }

  /** When a chat's log last changed: its newest event's time. */
  #lastEventAt(threadId: string): number | undefined {
    const row = sqliteRow<{ at: SqliteInteger }>(this.#readLastEventAt, threadId)
    return row === undefined ? undefined : Number(row.at)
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
   * them, while their runtime lives. `stoppedByUser` settles work the user
   * stopped as interrupted rather than failed.
   */
  interruptedLifecycleEvents(
    threadId: string,
    options: { launchedSubagents?: boolean; stoppedByUser?: boolean } = {},
  ): DomainEvent[] {
    const rows = sqliteRows<InterruptedThreadRow>(this.#readInterruptedThread, threadId)
    const state = this.#interruptedThreadStates(rows).get(threadId)
    return state ? interruptedLifecycleEvents(state, Date.now(), options) : []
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
        this.#indexHistory(seq, threadId, at, event)
        return seq
      })
      this.#rememberHistoryDeltaRun(threadId, event)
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
      recovery === undefined &&
      event.type !== 'thread.started'
    ) {
      return this.#insertEventRow(threadId, at, serializedEvent)
    }

    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const seq = this.#insertEventRow(threadId, at, serializedEvent)
      this.#indexHistory(seq, threadId, at, event)
      if (searchEntry) this.#indexSearchEntry(seq, threadId, at, searchEntry)
      this.#noteSaid(threadId, event)
      if (usageEvent) this.#indexUsageEvent(seq, threadId, at, serializedEvent, true)
      if (inboxEvent) this.#indexInboxEvent(seq, threadId, event, serializedEvent)
      if (userSubmissionId) this.#indexUserSubmission(seq, threadId, userSubmissionId)
      if (turnDiffId !== undefined) this.#indexTurnDiff(seq, threadId, turnDiffId)
      if (recovery) this.#indexRecoveryMutation(seq, threadId, recovery, serializedEvent)
      this.#superseded.added(seq, threadId, event)
      if (event.type === 'turn.started') this.#dropPassedRestoreUndo.run(threadId, seq)
      this.#db.exec('COMMIT')
      return seq
    } catch (error) {
      this.#historyOrder.forget(threadId)
      // A full disk already rolled it back; a second one would hide why the write failed.
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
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
    if (this.#deleting(threadId)) return false
    return this.#hasUserSubmission.get(threadId, itemId) !== undefined
  }

  /** The turn a message of the user went to its agent with; undefined for one that did not. */
  userSubmissionTurn(threadId: string, itemId: string): string | undefined {
    if (this.#deleting(threadId)) return undefined
    const row = sqliteRow<PayloadRow>(this.#userSubmissionEvent, threadId, itemId)
    if (!row) return undefined
    const event = JSON.parse(row.payload) as { item?: { turnId?: unknown } }
    const turnId = event.item?.turnId
    return typeof turnId === 'string' ? turnId : undefined
  }

  /**
   * Latest retained item boundary, scoped to its owning thread. A sub-agent's detail asks
   * for it every few seconds, so the history index bounds the rows read: none when it
   * covers the thread and never saw the item, else those from the item's first row on.
   */
  itemSnapshot(threadId: string, itemId: string): Item | undefined {
    if (this.#deleting(threadId)) return undefined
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

  #appendEventPayload(
    threadId: string,
    event: DomainEvent,
    at: number,
    payload: string,
    imported = false,
  ): number {
    const seq = this.#insertEventRow(threadId, at, payload)
    if (event.type === 'item.delta') {
      // Callers hold a transaction; a rollback clears the remembered runs.
      if (!this.#continuesHistoryDeltaRun(threadId, event)) {
        this.#indexHistory(seq, threadId, at, event)
        this.#rememberHistoryDeltaRun(threadId, event)
      }
      return seq
    }
    this.#indexHistory(seq, threadId, at, event)
    if (!this.#ephemeralThreads.has(threadId)) this.#indexEvent(seq, threadId, at, event)
    this.#noteSaid(threadId, event)
    if (event.type === 'usage.updated') this.#indexUsageEvent(seq, threadId, at, payload, true)
    if (affectsInboxProjection(event)) this.#indexInboxEvent(seq, threadId, event, payload)
    const userSubmissionId = userSubmissionItemId(event)
    if (userSubmissionId) this.#indexUserSubmission(seq, threadId, userSubmissionId)
    if (event.type === 'diff.updated') this.#indexTurnDiff(seq, threadId, event.turnId)
    // A restart ends what this server left running, never what a provider saved.
    const recovery = imported ? undefined : recoveryMutation(event)
    if (recovery) this.#indexRecoveryMutation(seq, threadId, recovery, payload)
    this.#superseded.added(seq, threadId, event)
    if (event.type === 'turn.started' && !imported) this.#dropPassedRestoreUndo.run(threadId, seq)
    return seq
  }

  /** Keeps what an agent said last with its chat, once per whole message and never per delta. */
  #noteSaid(threadId: string, event: DomainEvent): void {
    if (this.#ephemeralThreads.has(threadId)) return
    const said = agentSaid(event)
    if (said !== undefined) this.#setLastSaid(threadId, said)
  }

  #setLastSaid(threadId: string, said: string | undefined): void {
    this.#updateLastSaid.run(said ?? null, threadId)
    this.#updateSidebarThread(threadId, (thread) => {
      if (thread.lastSaid === said) return thread
      const { lastSaid: _lastSaid, ...rest } = thread
      return said === undefined ? rest : { ...rest, lastSaid: said }
    })
  }

  /** After events were taken out or put in: read again from the chat's last ones, a few at most. */
  #rebuildLastSaid(threadId: string): void {
    if (this.#ephemeralThreads.has(threadId)) return
    for (const row of sqliteRows<{ payload: string }>(this.#lastCompletedItems, threadId)) {
      const event = parseDomainEvent(row.payload, `last message of thread ${threadId}`)
      const said = event ? agentSaid(event) : undefined
      if (said !== undefined) return this.#setLastSaid(threadId, said)
    }
    this.#setLastSaid(threadId, undefined)
  }

  /**
   * The thread's history, optionally only what happened after `afterSeq`.
   *
   * A client that was connected and fell behind asks for the tail; one opening
   * the thread fresh asks for all of it. Same call either way.
   */
  history(threadId: string, afterSeq = 0): Array<{ seq: number; event: DomainEvent }> {
    const entries: Array<{ seq: number; event: DomainEvent }> = []
    if (this.#deleting(threadId)) return entries
    for (const row of sqliteRows<HistoryRow>(this.#threadHistory, threadId, afterSeq)) {
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event === undefined) continue
      entries.push({ seq: Number(row.seq), event })
    }
    return entries
  }

  /** The events of one turn, without those of the rest of a chat that can be very long. */
  turnHistory(threadId: string, turnId: string): Array<{ seq: number; event: DomainEvent }> {
    const entries: Array<{ seq: number; event: DomainEvent }> = []
    if (this.#deleting(threadId)) return entries
    const began = this.historyKeyFirstSeqs(threadId, [`t:${turnId}`]).get(`t:${turnId}`)
    const rows = this.#db.prepare(
      `${SHOWN_ROWS} AND json_valid(e.payload)
         AND ? IN (json_extract(e.payload, '$.item.turnId'), json_extract(e.payload, '$.turnId'),
           json_extract(e.payload, '$.turn.id'))
       ORDER BY e.seq`,
    )
    for (const row of sqliteRows<HistoryRow>(rows, threadId, (began ?? 1) - 1, turnId)) {
      const event = parseDomainEvent(row.payload, `turn of thread ${threadId}`)
      if (event) entries.push({ seq: Number(row.seq), event })
    }
    return entries
  }

  /** The chat's history from where its newest turn began; all of it when no turn did. */
  newestTurnHistory(threadId: string): Array<{ seq: number; event: DomainEvent }> {
    const row = sqliteRow<{ seq: SqliteInteger }>(
      this.#db.prepare(
        `${SHOWN_ROWS} AND json_valid(e.payload)
           AND json_extract(e.payload, '$.type') = 'turn.started' ORDER BY e.seq DESC LIMIT 1`,
      ),
      threadId,
      0,
    )
    return this.history(threadId, row ? Number(row.seq) - 1 : 0)
  }

  /**
   * After which row the chat's newest rows are no more than `bytes`, from a turn's start on;
   * `afterSeq` when all rows after that one are. A saved session of another app was seen to
   * bring hundreds of MB into one chat, and all of it in memory at once ended the server.
   * `before`: the rows from that one on do not count. `anywhere`: the first one may stand
   * inside a turn, which then is not left out whole.
   */
  historyWithin(
    threadId: string,
    afterSeq: number,
    bytes: number,
    { before = Number.MAX_SAFE_INTEGER, anywhere = false } = {},
  ): number {
    if (this.#deleting(threadId)) return afterSeq
    const sizes = this.#db.prepare(
      `SELECT e.seq, octet_length(e.payload) AS size FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq > ? AND e.seq < ? AND (p.active IS NULL OR p.active = 1)
       ORDER BY e.seq DESC`,
    )
    let left = bytes
    let after = afterSeq
    for (const row of sizes.iterate(threadId, afterSeq, before) as Iterable<{
      seq: SqliteInteger
      size: SqliteInteger
    }>) {
      left -= Number(row.size)
      if (left >= 0) continue
      after = Number(row.seq)
      break
    }
    if (after === afterSeq || anywhere) return after
    const turn = sqliteRow<{ seq: SqliteInteger }>(
      this.#db.prepare(
        `${SHOWN_ROWS} AND e.seq < ? AND json_valid(e.payload)
           AND json_extract(e.payload, '$.type') = 'turn.started' ORDER BY e.seq LIMIT 1`,
      ),
      threadId,
      after,
      before,
    )
    return turn ? Number(turn.seq) - 1 : after
  }

  /**
   * A chat's rows up to before `before`, parted where the newest ones are no more than `bytes`,
   * by the order they are shown in: turns of a saved session can be read long after newer ones,
   * and then stand behind them in the log. `anywhere` as in `historyWithin`.
   */
  async newestPart(
    threadId: string,
    bytes: number,
    before: number,
    { anywhere = false } = {},
  ): Promise<ChatPart> {
    await this.indexHistory(threadId)
    const ranges = this.historyRanges(threadId)?.ranges ?? WHOLE_LOG
    if (ranges === WHOLE_LOG) {
      const from = this.historyWithin(threadId, 0, bytes, { before, anywhere }) + 1
      return {
        newest: [{ from, to: before, turn: undefined }],
        older: from > 1 ? [{ from: 0, to: from, turn: undefined }] : [],
      }
    }
    const sizes = this.#db.prepare(
      `SELECT e.seq, octet_length(e.payload) AS size FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq >= ? AND e.seq < ? AND (p.active IS NULL OR p.active = 1)
       ORDER BY e.seq DESC`,
    )
    const shown = ranges.flatMap(({ from, to, turn }) =>
      from < before ? [{ from, to: Math.min(to, before), turn }] : [],
    )
    let left = bytes
    for (let index = shown.length - 1; index >= 0; index -= 1) {
      const { from, to, turn } = shown[index]!
      for (const row of sizes.iterate(threadId, from, to) as Iterable<{
        seq: SqliteInteger
        size: SqliteInteger
      }>) {
        left -= Number(row.size)
        if (left >= 0) continue
        const next = shown.findIndex((range, at) => at > index && range.turn !== turn)
        if (!anywhere && next > 0) return { newest: shown.slice(next), older: shown.slice(0, next) }
        const at = Number(row.seq) + 1
        return {
          newest: [...(at < to ? [{ from: at, to, turn }] : []), ...shown.slice(index + 1)],
          older: [...shown.slice(0, index), { from, to: at, turn }],
        }
      }
    }
    return { newest: shown, older: [] }
  }

  /**
   * The rows of parts of a chat, one part after the other, read a few at a time with other work
   * in between. Rows that went or came back meanwhile make it read again, at last in one go.
   */
  async historyInSlices(
    threadId: string,
    ranges: readonly HistoryRange[],
  ): Promise<Array<{ seq: number; event: DomainEvent }>> {
    const rows = this.#db.prepare(`${SHOWN_ROWS} AND e.seq < ? ORDER BY e.seq`)
    for (let attempt = 0; ; attempt += 1) {
      const epoch = this.historyEpoch(threadId)
      const entries: Array<{ seq: number; event: DomainEvent }> = []
      let part = 0
      let read = (ranges[0]?.from ?? 0) - 1
      while (part < ranges.length) {
        if (this.#closed || this.#deleting(threadId)) return []
        const until = attempt < 4 ? performance.now() + SLICE_MS : Infinity
        while (part < ranges.length && performance.now() < until) {
          let done = true
          for (const row of rows.iterate(
            threadId,
            read,
            ranges[part]!.to,
          ) as Iterable<HistoryRow>) {
            read = Number(row.seq)
            const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
            if (event !== undefined) entries.push({ seq: read, event })
            if (performance.now() < until) continue
            done = false
            break
          }
          if (!done) break
          part += 1
          read = (ranges[part]?.from ?? 0) - 1
        }
        if (part === ranges.length) return entries
        await nextTurn()
        if (this.historyEpoch(threadId) !== epoch) break
      }
      if (ranges.length === 0) return entries
    }
  }

  /** The row a chat begins with, of those it shows. */
  historyStart(threadId: string): number | undefined {
    if (this.#deleting(threadId)) return undefined
    const first = this.#db.prepare(
      `SELECT e.seq FROM events e LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND (p.active IS NULL OR p.active = 1) ORDER BY e.seq LIMIT 1`,
    )
    const row = sqliteRow<{ seq: SqliteInteger }>(first, threadId)
    return row && Number(row.seq)
  }

  /**
   * What the user said in parts of a chat, in the order it is shown: the first message, and of
   * the others the newest ones that fit in `bytes`. `left`: how many of them do not.
   */
  userMessagesIn(threadId: string, ranges: readonly HistoryRange[], bytes: number) {
    const none: ReplayEntry[] = []
    if (this.#deleting(threadId)) return { entries: none, left: 0 }
    const said = this.#userMessageRows(threadId, ranges)
    let room = bytes - (said[0]?.size ?? 0)
    let from = said.length
    while (from > 1 && (room -= said[from - 1]!.size) >= 0) from -= 1
    const read = [...said.slice(0, 1), ...said.slice(Math.max(1, from))]
    return {
      entries: read.flatMap((row) => this.#entryAt(threadId, row.seq)),
      left: Math.max(0, from - 1),
    }
  }

  /** The rows of a chat's user messages in parts of it, in the order they are shown. */
  #userMessageRows(
    threadId: string,
    ranges: readonly HistoryRange[],
  ): Array<{ seq: number; size: number }> {
    const partOf = partFinder(ranges)
    return sqliteRows<{ seq: SqliteInteger; size: SqliteInteger }>(
      this.#db.prepare(
        `SELECT e.seq, octet_length(e.payload) AS size FROM user_submission_items u
         JOIN events e ON e.seq = u.event_seq
         LEFT JOIN provider_history_events p ON p.event_seq = e.seq
         WHERE u.thread_id = ? AND (p.active IS NULL OR p.active = 1)`,
      ),
      threadId,
    )
      .map((row) => ({
        seq: Number(row.seq),
        size: Number(row.size),
        part: partOf(Number(row.seq)),
      }))
      .filter(({ part }) => part >= 0)
      .sort((a, b) => a.part - b.part || a.seq - b.seq)
  }

  #entryAt(threadId: string, seq: number): Array<{ seq: number; event: DomainEvent }> {
    const row = sqliteRow<PayloadRow>(
      this.#db.prepare('SELECT payload FROM events WHERE seq = ?'),
      seq,
    )
    const event = row && parseDomainEvent(row.payload, `history for thread ${threadId}`)
    return event ? [{ seq, event }] : []
  }

  /** How many steps and messages a chat's index has in parts of it; undefined until it has all. */
  itemsIn(threadId: string, ranges: readonly HistoryRange[]): number | undefined {
    if (!this.historyIndexed(threadId)) return undefined
    const partOf = partFinder(ranges)
    const firsts = this.#db.prepare(
      `SELECT first_seq FROM history_keys WHERE thread_id = ? AND key >= 'i:' AND key < 'i;'`,
    )
    let items = 0
    for (const row of firsts.iterate(threadId) as Iterable<{ first_seq: SqliteInteger }>)
      if (partOf(Number(row.first_seq)) >= 0) items += 1
    return items
  }

  /**
   * What the newest part of a chat misses of the turn it begins in: that turn's start and what
   * the user said in it. Nothing where a turn begins with the first of its rows.
   */
  async historyOpening(
    threadId: string,
    { newest, older }: ChatPart,
  ): Promise<Array<{ seq: number; event: DomainEvent }>> {
    if (older.length === 0 || !newest[0]) return []
    let turn = newest[0].turn
    /** The rows of that turn that are left out. */
    let missed = older.filter((range) => turn !== undefined && range.turn === turn)
    if (turn === undefined) {
      const after = newest[0].from - 1
      for (const row of this.#threadHistory.iterate(threadId, after) as Iterable<HistoryRow>) {
        const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
        if (event?.type === 'turn.started') return []
        turn = event && historyTurnKey(event)
        if (turn !== undefined) break
      }
      if (turn === undefined) return []
      const from = this.historyKeyFirstSeqs(threadId, [`t:${turn}`]).get(`t:${turn}`)
      missed = from === undefined || from > after ? [] : [{ from, to: after + 1, turn }]
    }
    if (!missed[0]) return []
    // A turn's start is among its first rows.
    const { rows } = this.historyRowsFrom(
      'oldest',
      threadId,
      { from: missed[0].from, before: missed[0].to },
      { rows: 64, characters: 1_000_000 },
    )
    const start = rows.find(({ event }) => event.type === 'turn.started' && event.turn.id === turn)
    const said = this.#userMessageRows(threadId, missed)
      .flatMap(({ seq }) => this.#entryAt(threadId, seq))
      .filter(({ event }) => historyTurnKey(event) === turn)
    return [...(start ? [start] : []), ...said].sort((a, b) => a.seq - b.seq)
  }

  /** Whether a row of the chat passes a test, looked at one after the other. */
  someEvent(threadId: string, test: (event: DomainEvent) => boolean): boolean {
    if (this.#deleting(threadId)) return false
    const rows = this.#db.prepare(`${SHOWN_ROWS} ORDER BY e.seq`)
    for (const row of rows.iterate(threadId, 0) as Iterable<HistoryRow>) {
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event && test(event)) return true
    }
    return false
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
    if (this.#deleting(threadId)) return false
    return this.#historyIndexed.get(threadId, HISTORY_INDEX_COMPLETE_KEY) !== undefined
  }

  historyHasImportedTurns(threadId: string): boolean {
    if (this.#deleting(threadId)) return false
    return this.#historyImportedTurn.get(threadId) !== undefined
  }

  /** The first row naming each key. A key the index never saw is absent. */
  historyKeyFirstSeqs(threadId: string, keys: readonly string[]): Map<string, number> {
    const firstSeqs = new Map<string, number>()
    if (keys.length === 0 || this.#deleting(threadId)) return firstSeqs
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
    if (this.#deleting(threadId)) return { approvals: new Map(), userInputs: new Map() }
    const usage = this.#lastHistoryStateEvent(threadId, 'usage.updated', seq)
    const error = this.#lastHistoryStateEvent(threadId, 'thread.error', seq)
    const completed = this.#lastHistoryStateEvent(threadId, 'turn.completed', seq)
    const cutoff = Math.max(error?.seq ?? 0, completed?.seq ?? 0)
    const approvals = this.#openHistoryRequests(threadId, 'approval', cutoff, seq)
    // App asks (`app-ask-`) outlive turns and thread errors until explicitly resolved.
    if (cutoff > 0) {
      for (const [id, entry] of this.#openHistoryRequests(threadId, 'approval', 0, seq)) {
        if (id.startsWith(APP_ASK_PREFIX) && !approvals.has(id)) approvals.set(id, entry)
      }
    }
    const userInputs = this.#openHistoryRequests(threadId, 'user_input', error?.seq ?? 0, seq)
    const contextUsage = usage && this.#lastContextUsage(threadId, usage)
    return {
      ...(usage ? { usage } : {}),
      ...(contextUsage ? { contextUsage } : {}),
      approvals,
      userInputs,
    }
  }

  /**
   * The latest usage with a context window, from `latest` back. Bounded: a chat whose agent
   * never reports a window would otherwise be read to its start for every page.
   */
  #lastContextUsage(threadId: string, latest: ReplayEntry): ReplayEntry | undefined {
    let entry: ReplayEntry | undefined = latest
    for (let looked = 0; entry && looked < 64; looked += 1) {
      if (carriesContextWindow(entry.event)) return entry
      entry = this.#lastHistoryStateEvent(threadId, 'usage.updated', entry.seq)
    }
    return undefined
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

  #markHistoryComplete(threadId: string): void {
    for (const [, mark] of HISTORY_INDEX_MARKS) this.#markHistoryIndexed.run(threadId, mark)
  }

  /** Changes whenever rows of the chat went, unlike `lastSeq`, which only new rows change. */
  historyEpoch(threadId: string): number {
    // A deleted chat keeps no count, and a read that began before has to notice that too.
    return this.#historyEpochs.get(threadId) ?? (this.thread(threadId) ? 0 : -1)
  }

  #historyRowsRemoved(threadId: string): void {
    this.#historyEpochs.set(threadId, (this.#historyEpochs.get(threadId) ?? 0) + 1)
  }

  /**
   * The order a chat's rows are shown in. Not `exact`: told from the ends of its turns while
   * its index is built, so a reader has to compare it with the rows it reads. Undefined for a
   * chat only its index can tell it of, until `indexHistory` made that.
   */
  historyRanges(threadId: string): { ranges: readonly HistoryRange[]; exact: boolean } | undefined {
    if (this.#deleting(threadId)) return undefined
    if (this.#historyOrdered(threadId))
      return { ranges: this.#historyOrder.ranges(threadId), exact: true }
    if (this.historyIndexed(threadId) && !this.historyHasImportedTurns(threadId))
      return { ranges: WHOLE_LOG, exact: true }
    const ranges = this.#historyOrder.likelyRanges(threadId)
    return ranges && { ranges, exact: false }
  }

  #historyOrdered(threadId: string): boolean {
    return this.#historyIndexed.get(threadId, HISTORY_ORDER_COMPLETE_KEY) !== undefined
  }

  /**
   * Active rows of a chat from `from` up to before `before`, read from one end: at most
   * `limits.rows` of them, and no more once they hold `limits.characters`. Every row between
   * that end and `reached` was looked at.
   */
  historyRowsFrom(
    end: 'newest' | 'oldest',
    threadId: string,
    range: { from: number; before: number },
    limits: { rows: number; characters: number },
  ): HistoryRows {
    const rows: ReplayEntry[] = []
    let characters = 0
    let looked = 0
    const finished = end === 'newest' ? range.from : range.before
    let reached = finished
    if (this.#deleting(threadId)) return { rows, reached }
    const statement = end === 'newest' ? this.#historyRowsDown : this.#historyRowsUp
    for (const row of statement.iterate(
      threadId,
      range.from,
      range.before,
      limits.rows,
    ) as Iterable<{ seq: SqliteInteger; payload: string | null }>) {
      looked += 1
      const seq = Number(row.seq)
      reached = end === 'newest' ? seq : seq + 1
      if (row.payload === null) continue
      characters += row.payload.length
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event !== undefined) rows.push({ seq, event })
      if (characters >= limits.characters) return { rows, reached }
    }
    return { rows, reached: looked < limits.rows ? finished : reached }
  }

  /** Active rows of a part of the log whose text holds an item's id, oldest first. */
  historyRowsNaming(threadId: string, itemId: string, from: number, before: number): ReplayEntry[] {
    if (this.#deleting(threadId)) return []
    const rows: ReplayEntry[] = []
    const named = JSON.stringify(itemId)
    for (const row of sqliteRows<HistoryRow>(
      this.#historyRowsNaming,
      threadId,
      from,
      before,
      named,
    )) {
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event !== undefined) rows.push({ seq: Number(row.seq), event })
    }
    return rows
  }

  /** The change a turn reported last, if that row is in this part of the log. */
  latestTurnDiff(
    threadId: string,
    turnId: string,
    range: { from: number; before: number },
  ): ReplayEntry | undefined {
    if (this.#deleting(threadId)) return undefined
    const row = sqliteRow<{ seq: SqliteInteger; payload: string | null }>(
      this.#readLatestTurnDiff,
      range.from,
      range.before,
      threadId,
      turnId,
    )
    if (!row || row.payload === null) return undefined
    const event = parseDomainEvent(row.payload, `turn diff for thread ${threadId}`)
    return event && { seq: Number(row.seq), event }
  }

  /** The newest row of a state type (`HISTORY_STATE_EVENT_TYPES`) in part of the log. */
  historyStateIn(
    threadId: string,
    type: DomainEvent['type'],
    from: number,
    before: number,
  ): ReplayEntry | undefined {
    if (this.#deleting(threadId)) return undefined
    for (;;) {
      const row = sqliteRow<HistoryRow>(this.#historyStateIn, threadId, type, from, before)
      if (!row) return undefined
      const event = parseDomainEvent(row.payload, `history for thread ${threadId}`)
      if (event !== undefined) return { seq: Number(row.seq), event }
      before = Number(row.seq)
    }
  }

  /**
   * Completes the history index of a chat an earlier build wrote. Reads the chat once, a few
   * rows at a time with other work in between: 310 MB of one chat took 5 s. `pauseMs` is for
   * a chat nobody waits for.
   */
  indexHistory(threadId: string, pauseMs = 0): Promise<void> {
    const running = this.#historyIndexing.get(threadId)
    if (running) {
      running.pauseMs = Math.min(running.pauseMs, pauseMs)
      return running.done
    }
    const indexing = { done: Promise.resolve(), pauseMs }
    this.#historyIndexing.set(threadId, indexing)
    const index = () => this.#indexHistoryRows(threadId, indexing)
    // Not while turns come back through another connection, which this would not notice.
    const indexed = this.#unsearchedMoves.has(threadId)
      ? this.returnHiddenImportsOf(threadId).then(index)
      : index()
    indexing.done = indexed.finally(() => this.#historyIndexing.delete(threadId))
    return indexing.done
  }

  async #indexHistoryRows(threadId: string, speed: { pauseMs: number }): Promise<void> {
    const gone = () => this.#closed || this.#deleting(threadId) || !this.thread(threadId)
    // Rows can go while it reads (a restore, an import); it then starts over, at last in one go.
    for (let attempt = 0; ; attempt += 1) {
      const pause = () =>
        attempt < 4 &&
        new Promise<void>((resolve) =>
          speed.pauseMs > 0 ? setTimeout(resolve, speed.pauseMs) : setImmediate(resolve),
        )
      if (gone() || (this.historyIndexed(threadId) && this.#historyOrdered(threadId))) return
      const epoch = this.historyEpoch(threadId)
      const through = this.lastSeq(threadId)
      const collector = historyRunCollector()
      const keys = new Map<string, number>()
      const states: Array<{ type: string; seq: number }> = []
      const same = () => !gone() && this.historyEpoch(threadId) === epoch
      const read = (after: number, last: number, until: number): number => {
        for (const row of this.#historyIndexRows.iterate(
          threadId,
          after,
          last,
        ) as Iterable<HistoryIndexRow>) {
          const seq = Number(row.seq)
          const event = this.#indexedEvent(row)
          if (event) {
            for (const key of historyIndexKeys(event)) if (!keys.has(key)) keys.set(key, seq)
            if (HISTORY_STATE_EVENT_TYPES.has(event.type)) states.push({ type: event.type, seq })
            collector.add(seq, Number(row.at), event)
          }
          if (performance.now() >= until) return seq
        }
        return last
      }
      for (let after = 0; after < through && same(); await pause())
        after = read(after, through, attempt < 4 ? performance.now() + 8 : Infinity)
      const writes = [
        ...[...keys].map(
          ([key, seq]) =>
            () =>
              this.#setHistoryKey.run(threadId, key, seq),
        ),
        ...states.map(
          ({ type, seq }) =>
            () =>
              this.#insertHistoryStateEvent.run(threadId, type, seq),
        ),
      ]
      await this.#checkpoints.during(async (written) => {
        for (let index = 0; index < writes.length && same(); await pause()) {
          const until = performance.now() + 8
          this.#transaction(() => {
            while (index < writes.length && performance.now() < until) writes[index++]!()
          })
          await written()
        }
      })
      if (!same()) continue
      this.#transaction(() => {
        // Rows written meanwhile noted their own keys, but not whose turn they are in.
        const last = this.lastSeq(threadId)
        read(through, last, Infinity)
        this.#historyOrder.replaceThrough(threadId, last, collector.runs)
        this.#markHistoryComplete(threadId)
      })
      return
    }
  }

  /** The event a row holds, as far as the index reads it. */
  #indexedEvent(row: HistoryIndexRow): DomainEvent | undefined {
    if (row.head === null) return undefined
    if (!Number(row.long)) {
      try {
        const event: unknown = JSON.parse(row.head)
        const typed = typeof event === 'object' && event !== null && 'type' in event
        return typed ? (event as DomainEvent) : undefined
      } catch {
        return undefined
      }
    }
    // Long rows are steps and diffs. Parsing the 300 MB one chat has of them took 18 s.
    const step = LONG_STEP.exec(row.head)
    if (step) {
      const [, type, id, turnId] = step
      return { type, item: { id: JSON.parse(id!), turnId: JSON.parse(turnId!) } } as DomainEvent
    }
    const diff = LONG_DIFF.exec(row.head)
    if (diff) return { type: 'diff.updated', turnId: JSON.parse(diff[1]!) as string, diff: '' }
    const names = sqliteRow<{ names: string }>(this.#historyIndexNames, row.seq)?.names
    return names === undefined ? undefined : (JSON.parse(names) as DomainEvent)
  }

  /** Chats whose history index is not complete, the one used last first. */
  unindexedHistories(): string[] {
    return sqliteRows<ThreadIdRow>(
      this.#db.prepare(
        `SELECT id FROM threads WHERE NOT EXISTS (
           SELECT 1 FROM history_keys WHERE thread_id = threads.id AND key = ?)
         ORDER BY last_active_at DESC`,
      ),
      HISTORY_ORDER_COMPLETE_KEY,
    ).map(({ id }) => id)
  }

  /**
   * Read the latest saved replay as an immutable base, even when a small tail is newer. `fits`
   * is asked before one is read, with its last row and its size: a saved one can be very long.
   */
  replaySnapshotBase(
    threadId: string,
    fits: (seq: number, bytes: number) => boolean = () => true,
  ): { seq: number; entries: ReplayEntry[] } | undefined {
    const cached = this.#replaySnapshotCache.get(threadId)
    if (cached) {
      if (!fits(cached.seq, cached.characters)) return undefined
      this.#promoteCachedReplaySnapshot(threadId, cached)
      return { seq: cached.seq, entries: cached.entries }
    }
    this.#writeUnsavedReplaySnapshot(threadId)
    if (!this.#savedReplayFits(threadId, fits)) return undefined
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

  #savedReplayFits(threadId: string, fits: (seq: number, bytes: number) => boolean): boolean {
    const saved = sqliteRow<{ seq: SqliteInteger; size: SqliteInteger }>(
      this.#replaySnapshotSize,
      threadId,
    )
    return saved !== undefined && fits(Number(saved.seq), Number(saved.size))
  }

  /**
   * Preserve SQLite's JSON for the first response after a process restart. One of more than
   * `bytes` is left unread.
   */
  tailReplaySnapshotForResponse(
    threadId: string,
    bytes = Number.MAX_SAFE_INTEGER,
  ): { entries: ReplayEntry[]; serializedEntries?: string | undefined } | undefined {
    const cached = this.#replaySnapshotCache.get(threadId)
    // The saved row holds the same replay, so it is no tail either.
    if (cached && (!cached.tail || cached.characters > bytes)) return undefined
    if (cached) {
      this.#promoteCachedReplaySnapshot(threadId, cached)
      return { entries: cached.entries }
    }
    this.#writeUnsavedReplaySnapshot(threadId)
    if (!this.#savedReplayFits(threadId, (_seq, size) => size <= bytes)) return undefined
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
    if (cached.usedAt !== undefined) cached.usedAt = Date.now()
  }

  #rememberReplaySnapshot(
    threadId: string,
    seq: number,
    entries: ReplayEntry[],
    characters: number,
    tail: boolean,
  ): void {
    this.#deleteCachedReplaySnapshot(threadId)
    if (characters > REPLAY_SNAPSHOT_CACHE_CHARACTER_LIMIT) {
      if (characters > OVERSIZED_REPLAY_SNAPSHOT_CHARACTER_LIMIT) return
      // Alone: every other replay goes, and the next one kept evicts this one first.
      for (const other of this.#replaySnapshotCache.keys()) this.#deleteCachedReplaySnapshot(other)
      this.#replaySnapshotCache.set(threadId, {
        seq,
        entries,
        characters,
        tail,
        usedAt: Date.now(),
      })
      this.#replaySnapshotCacheCharacters += characters
      this.#scheduleOversizedReplaySnapshotRelease()
      return
    }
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

  /** Drops a replay kept over the character budget once it has gone unread for a while. */
  #scheduleOversizedReplaySnapshotRelease(): void {
    if (this.#oversizedReplaySnapshotTimer) return
    this.#oversizedReplaySnapshotTimer = setTimeout(() => {
      this.#oversizedReplaySnapshotTimer = undefined
      let kept = false
      for (const [threadId, cached] of this.#replaySnapshotCache) {
        if (cached.usedAt === undefined) continue
        if (Date.now() - cached.usedAt >= OVERSIZED_REPLAY_SNAPSHOT_IDLE_MS)
          this.#deleteCachedReplaySnapshot(threadId)
        else kept = true
      }
      if (kept) this.#scheduleOversizedReplaySnapshotRelease()
    }, OVERSIZED_REPLAY_SNAPSHOT_IDLE_MS)
    this.#oversizedReplaySnapshotTimer.unref?.()
  }

  /** For a replay that no longer holds: neither kept in memory nor written later. */
  #forgetReplaySnapshot(threadId: string): void {
    this.#takeUnsavedReplaySnapshot(threadId)
    this.#deleteCachedReplaySnapshot(threadId)
  }

  #takeUnsavedReplaySnapshot(threadId: string): { seq: number; payload: string } | undefined {
    const unsaved = this.#unsavedReplaySnapshots.get(threadId)
    if (!unsaved) return undefined
    this.#unsavedReplaySnapshots.delete(threadId)
    this.#unsavedReplaySnapshotCharacters -= unsaved.payload.length
    return unsaved
  }

  #writeUnsavedReplaySnapshot(threadId: string): void {
    const unsaved = this.#takeUnsavedReplaySnapshot(threadId)
    // One without the turns a chat gets back would outlive a quit, and hide them again.
    if (!unsaved || this.#unsearchedMoves.has(threadId)) return
    try {
      this.#writeReplaySnapshot.run(threadId, unsaved.seq, unsaved.payload)
      this.#pruneReplaySnapshots.run(REPLAY_SNAPSHOT_DISK_LIMIT)
    } catch {
      // A replay only saves rebuilding it from the log; the next read rebuilds it.
    }
  }

  /** Writes the oldest replay still to be written, one per delay, until none is left. */
  #scheduleReplaySnapshotWrite(): void {
    if (this.#replaySnapshotWrite || !this.#unsavedReplaySnapshots.size) return
    this.#replaySnapshotWrite = setTimeout(() => {
      this.#replaySnapshotWrite = undefined
      const oldest = this.#unsavedReplaySnapshots.keys().next().value
      if (oldest !== undefined) this.#writeUnsavedReplaySnapshot(oldest)
      this.#scheduleReplaySnapshotWrite()
    }, REPLAY_SNAPSHOT_WRITE_DELAY_MS)
    this.#replaySnapshotWrite.unref?.()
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
   * or retired. One of more than `most` characters is only given back, not kept.
   */
  saveReplaySnapshot(
    threadId: string,
    seq: number,
    entries: ReadonlyArray<{ seq: number; event: DomainEvent }>,
    options: { readToEnd?: boolean; most?: number } = {},
  ): string {
    const payload = JSON.stringify(entries)
    if (options.most !== undefined && payload.length > options.most) return payload
    // Written after the reply this replay serves; the saved row stays in write order.
    this.#takeUnsavedReplaySnapshot(threadId)
    if (
      this.#unsavedReplaySnapshots.size < UNSAVED_REPLAY_SNAPSHOT_LIMIT &&
      this.#unsavedReplaySnapshotCharacters + payload.length <=
        UNSAVED_REPLAY_SNAPSHOT_CHARACTER_LIMIT
    ) {
      this.#unsavedReplaySnapshots.set(threadId, { seq, payload })
      this.#unsavedReplaySnapshotCharacters += payload.length
      this.#scheduleReplaySnapshotWrite()
    } else {
      // Past the budget it is written now, as before. Those waiting go first, so the rows
      // keep the order the replays were read in, which decides which ones pruning keeps.
      for (const waiting of this.#unsavedReplaySnapshots.keys())
        this.#writeUnsavedReplaySnapshot(waiting)
      if (!this.#unsearchedMoves.has(threadId)) {
        this.#writeReplaySnapshot.run(threadId, seq, payload)
        this.#pruneReplaySnapshots.run(REPLAY_SNAPSHOT_DISK_LIMIT)
      }
    }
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
      if (this.#deleting(row.thread_id)) continue
      const event = parseDomainEvent(row.payload, `inbox projections for thread ${row.thread_id}`)
      if (event === undefined) continue
      const projection = projections.get(row.thread_id) ?? emptyInboxProjection()
      applyInboxProjectionEvent(projection, event)
      if (isEmptyInboxProjection(projection)) projections.delete(row.thread_id)
      else projections.set(row.thread_id, projection)
    }
    return projections
  }

  /** The same for one chat, whose history was rewritten. */
  inboxProjection(threadId: string): InboxProjection | undefined {
    if (this.#deleting(threadId)) return undefined
    const projection = emptyInboxProjection()
    const rows = this.#db.prepare(
      'SELECT payload FROM inbox_events WHERE thread_id = ? ORDER BY event_seq',
    )
    for (const row of sqliteRows<PayloadRow>(rows, threadId)) {
      const event = parseDomainEvent(row.payload, `inbox projection for thread ${threadId}`)
      if (event) applyInboxProjectionEvent(projection, event)
    }
    return isEmptyInboxProjection(projection) ? undefined : projection
  }

  /** The final provider-owned patch shown for one turn. */
  turnDiff(threadId: string, turnId: string): string | undefined {
    if (this.#deleting(threadId)) return undefined
    const row = sqliteRow<PayloadRow>(this.#readTurnDiff, threadId, turnId)
    if (!row) return undefined
    const event = parseDomainEvent(row.payload, `turn diff for thread ${threadId}`)
    return event?.type === 'diff.updated' ? event.diff : undefined
  }

  searchSessions(options: SessionSearchOptions): SessionSearchPage {
    return this.#searchPage(options)
  }

  /** The same page; what ranks every match runs beside the server (search-thread.ts). */
  async searchSessionsAside(options: SessionSearchOptions): Promise<SessionSearchPage> {
    if (!this.#searchNeedsRanking(options)) return this.#searchPage(options)
    const { statement, parameters } = this.#searchRanking(options)
    // Of the moment it is asked: what is written while it runs may be missing from it.
    const revision = this.#searchRevision
    const rowIds = await this.#searchThread.rank(statement.sourceSQL, parameters)
    if (this.#closed) throw new Error('The search was stopped.')
    return this.#searchPage(options, rowIds === undefined ? undefined : { rowIds, revision })
  }

  /** Settles once the thread that ranks searches has let go of the database. */
  stopSearches(): Promise<void> {
    return this.#searchThread.stop()
  }

  /** Whether no ranking that is kept answers this search. */
  #searchNeedsRanking(options: SessionSearchOptions): boolean {
    const terms = searchTerms(options.query)
    if (terms.length === 0 || decodeCursor(options.cursor)) return false
    const now = Date.now()
    const ftsQuery = toFtsQuery(terms)
    return ![...this.#searchSnapshots.values()].some(
      (kept) =>
        kept.expiresAt > now &&
        kept.revision === this.#searchRevision &&
        kept.ftsQuery === ftsQuery &&
        kept.projectPath === (options.projectPath ?? null) &&
        kept.provider === (options.provider ?? null),
    )
  }

  /** The statement that ranks every match of a search. */
  #searchRanking(options: SessionSearchOptions) {
    const parameters: Array<string | number> = [toFtsQuery(searchTerms(options.query))]
    let filterMask = 0
    if (options.projectPath) {
      filterMask |= 1
      parameters.push(options.projectPath)
    }
    if (options.provider) {
      filterMask |= 2
      parameters.push(options.provider)
    }
    if (this.#threadDeletes.pending.size > 0) filterMask |= 4
    const statement = this.#selectSearchSnapshot.get(filterMask)
    if (!statement) throw new Error('search filter statement is unavailable')
    return { statement, parameters }
  }

  /** One page of a kept ranking, of the one given, or else of one made here and now. */
  #searchPage(
    options: SessionSearchOptions,
    given?: { rowIds: string; revision: number },
  ): SessionSearchPage {
    const requestedLimit = options.limit ?? 25
    const limit = Number.isSafeInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), MAX_SEARCH_PAGE_SIZE)
      : 25
    const terms = searchTerms(options.query)
    if (terms.length === 0) return { results: [], nextCursor: null }
    const ftsQuery = toFtsQuery(terms)
    const cursor = decodeCursor(options.cursor)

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
        const revision = given?.revision ?? this.#searchRevision
        const { statement, parameters } = this.#searchRanking(options)
        const rowIds =
          given?.rowIds ??
          sqliteRow<SearchRowIdsRow>(statement, ...parameters)?.search_rowids ??
          '[]'
        snapshotId = randomUUID()
        snapshot = {
          ftsQuery,
          terms,
          projectPath,
          provider,
          revision,
          expiresAt: now + SEARCH_SNAPSHOT_TTL_MS,
          rowIds: parseSearchRowIds(rowIds),
        }
        this.#searchSnapshots.set(snapshotId, snapshot)
      }
    }

    let position = cursor?.position ?? 0
    const rows: SearchResultRow[] = []
    let pageSize = limit + 1
    // A retained ranking may outlive a project, thread, or indexed event.
    // Advance through its positions until there is a full visible page plus lookahead.
    while (rows.length <= limit && position < snapshot.rowIds.length) {
      const pageRowIds = searchRowIdPage(snapshot.rowIds, position, position + pageSize)
      const visible = sqliteRows<SearchResultRow>(
        this.#readSearchResults,
        position,
        JSON.stringify(pageRowIds),
      ).filter((row) => toProviderId(row.provider) !== undefined)
      rows.push(...visible)
      position += pageRowIds.length
      // An older store's tool output can fill long runs of the ranking; reading
      // those page by page took hundreds of queries before the first message.
      if (visible.length < pageRowIds.length) {
        pageSize = Math.min(pageSize * 4, MAX_SEARCH_SKIP_PAGE_SIZE)
      }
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

  /** Whether one of the thread's recently indexed deltas named the same item and turn. */
  #continuesHistoryDeltaRun(
    threadId: string,
    event: Extract<DomainEvent, { type: 'item.delta' }>,
  ): boolean {
    return (
      this.#historyDeltaRuns.get(threadId)?.has(historyDeltaRunKey(event)) === true &&
      this.#historyOrder.continues(threadId, event.turnId)
    )
  }

  #rememberHistoryDeltaRun(
    threadId: string,
    event: Extract<DomainEvent, { type: 'item.delta' }>,
  ): void {
    const runs = this.#historyDeltaRuns.get(threadId)
    if (!runs) {
      this.#historyDeltaRuns.set(threadId, new Set([historyDeltaRunKey(event)]))
      return
    }
    runs.add(historyDeltaRunKey(event))
    if (runs.size > HISTORY_DELTA_RUNS_PER_THREAD) runs.delete(runs.values().next().value!)
  }

  #indexHistory(seq: number, threadId: string, at: number, event: DomainEvent): void {
    this.#historyOrder.record(threadId, seq, at, event)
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

  /**
   * `reportedNow`: the event is being appended, so the chat's provider and account are the
   * ones that spent it. A rebuild or restore of older rows cannot know and records neither,
   * unless a rebuild passes what the row it replaces had recorded (`recorded`).
   */
  #indexUsageEvent(
    seq: number,
    threadId: string,
    at: number,
    payload: string,
    reportedNow = false,
    recorded?: UsageOwner,
  ): void {
    const owner = reportedNow ? this.thread(threadId) : undefined
    // Prepared on first use: an older database gains the columns in #migrate, after the
    // statements the constructor prepares.
    this.#insertUsageEventStatement ??= this.#db.prepare(
      `INSERT OR REPLACE INTO usage_events (event_seq, thread_id, at, payload, provider, account_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    this.#insertUsageEventStatement.run(
      seq,
      threadId,
      at,
      payload,
      owner?.provider ?? recorded?.provider ?? null,
      owner ? (owner.accountId ?? null) : (recorded?.account_id ?? null),
    )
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
    const deleted = this.#threadDeletes.available
      ? 'AND thread_id NOT IN (SELECT thread_id FROM thread_deletions)'
      : ''
    const batch = this.#db.prepare(
      `SELECT seq, thread_id, at, payload FROM events
       WHERE seq > ?
         AND json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.type') IN (${placeholders})
         AND seq NOT IN (SELECT event_seq FROM provider_history_events WHERE active = 0)
         ${deleted}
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
      // The events do not say who spent a usage report; keep what its row recorded.
      const usageOwners = new Map<number, UsageOwner>()
      if (rebuild.usage) {
        for (const row of sqliteRows<UsageOwner & { event_seq: number | bigint }>(
          this.#db.prepare(
            `SELECT event_seq, provider, account_id FROM usage_events WHERE provider IS NOT NULL`,
          ),
        ))
          usageOwners.set(Number(row.event_seq), {
            provider: row.provider,
            account_id: row.account_id,
          })
        this.#db.exec(`DELETE FROM usage_events`)
      }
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
            this.#indexUsageEvent(seq, row.thread_id, at, row.payload, false, usageOwners.get(seq))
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
          if (rebuild.recovery) this.#indexRecoveryEvent(seq, row.thread_id, event, row.payload)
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

  /**
   * What the rows after `seq` left of the chat's recovery state, by lifecycle: under which key the
   * history index has the first row that can name it. Undefined while that index is not complete:
   * then only a look at every row of the chat tells what is left without them.
   */
  #lifecyclesAfter(threadId: string, seq: number): Map<string, string | undefined> | undefined {
    if (!this.historyIndexed(threadId)) return undefined
    const rows = sqliteRows<{ lifecycle_key: string; seq: SqliteInteger }>(
      this.#db.prepare(
        `SELECT lifecycle_key, COALESCE(terminal_seq, started_seq) AS seq FROM recovery_lifecycles
         WHERE thread_id = ?1 AND (started_seq > ?2 OR terminal_seq > ?2)`,
      ),
      threadId,
      seq,
    )
    return new Map(
      rows.map((row) => {
        const { kind, id } = lifecycleOf(row.lifecycle_key)
        if (kind === 'turn') return [row.lifecycle_key, `t:${id}`]
        if (kind === 'item') return [row.lifecycle_key, `i:${id}`]
        // A review has no key of its own. All its rows name its turn, which has one.
        const event =
          kind === 'review' ? this.#entryAt(threadId, Number(row.seq))[0]?.event : undefined
        const turn = event && historyTurnKey(event)
        return [row.lifecycle_key, turn && `t:${turn}`]
      }),
    )
  }

  /** Brings the recovery state of those lifecycles back to what the rows up to `seq` say. */
  #rebuildLifecycles(
    threadId: string,
    seq: number,
    lifecycles: ReadonlyMap<string, string | undefined>,
  ): void {
    const forget = this.#db.prepare(
      'DELETE FROM recovery_lifecycles WHERE thread_id = ? AND lifecycle_key = ?',
    )
    const naming = this.#db.prepare(
      `${SHOWN_ROWS} AND e.seq <= ? AND instr(e.payload, ?) > 0 AND json_valid(e.payload)
         AND json_extract(e.payload, '$.type') IN (?, ?) ORDER BY e.seq`,
    )
    // The index names only rows that are left; most lifecycles began after them.
    const keys = [...lifecycles.values()].filter((key) => key !== undefined)
    const began = new Map<string, number>()
    for (let index = 0; index < keys.length; index += 500)
      for (const [key, first] of this.historyKeyFirstSeqs(threadId, keys.slice(index, index + 500)))
        began.set(key, first)
    for (const [lifecycle, key] of lifecycles) {
      forget.run(threadId, lifecycle)
      const { kind, id } = lifecycleOf(lifecycle)
      const [start, end] = LIFECYCLE_EVENTS[kind]
      const first = key === undefined ? undefined : began.get(key)
      const rows =
        kind === 'approval' || kind === 'input'
          ? this.#historyStateBetween.iterate(threadId, start, end, 0, seq + 1)
          : first !== undefined && first <= seq
            ? naming.iterate(threadId, first - 1, seq, JSON.stringify(id), start, end)
            : []
      for (const row of rows as Iterable<HistoryRow>)
        this.#indexRecoveryRow(threadId, row, lifecycle)
    }
    const errors = this.#db.prepare('SELECT 1 FROM recovery_errors WHERE thread_id = ?')
    if (errors.get(threadId)) return
    const error = this.#lastHistoryStateEvent(threadId, 'thread.error', seq + 1)
    if (error) this.#upsertRecoveryError.run(threadId, error.seq)
  }

  /** Counts a row for the recovery state, or only what it says of one lifecycle. */
  #indexRecoveryRow(threadId: string, row: HistoryRow, only?: string): void {
    const event = parseDomainEvent(row.payload, `recovery index rebuild for thread ${threadId}`)
    if (event) this.#indexRecoveryEvent(Number(row.seq), threadId, event, row.payload, only)
  }

  /** As when the row was written: a restart ends what this server left running, never what a
      provider saved. */
  #indexRecoveryEvent(
    seq: number,
    threadId: string,
    event: DomainEvent,
    payload: string,
    only?: string,
  ): void {
    const mutation = recoveryMutation(event)
    if (!mutation || orderedTurnId(event)?.startsWith('import:')) return
    if (only !== undefined && (mutation.kind === 'error' || mutation.lifecycleKey !== only)) return
    this.#indexRecoveryMutation(seq, threadId, mutation, payload)
  }

  #rebuildThreadRecoveryState(threadId: string): void {
    this.#db.prepare(`DELETE FROM recovery_lifecycles WHERE thread_id = ?`).run(threadId)
    this.#db.prepare(`DELETE FROM recovery_errors WHERE thread_id = ?`).run(threadId)
    // One row at a time: all of them at once were gigabytes in a long chat.
    const rows = this.#db.prepare(
      `SELECT seq, payload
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
    )
    for (const row of rows.iterate(threadId) as Iterable<HistoryRow>)
      this.#indexRecoveryRow(threadId, row)
  }

  #rebuildThreadInboxState(threadId: string): void {
    this.#deleteThreadInboxEvents.run(threadId)
    // The chat's index names the few rows that count; without it every row has to be looked at.
    const indexed = `SELECT e.seq, e.thread_id, e.at, e.payload
       FROM history_state_events h JOIN events e ON e.seq = h.seq
       WHERE h.thread_id = ? AND h.type IN (
           'approval.requested', 'approval.resolved',
           'user_input.requested', 'user_input.resolved',
           'thread.error', 'turn.completed'
         )
         AND NOT EXISTS (SELECT 1 FROM provider_history_events p
           WHERE p.event_seq = h.seq AND p.active = 0)
       ORDER BY h.seq`
    const all = `SELECT seq, thread_id, at, payload
         FROM events
         WHERE thread_id = ?
           AND seq NOT IN (SELECT event_seq FROM provider_history_events WHERE active = 0)
           AND json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.type') IN (
             'approval.requested', 'approval.resolved',
             'user_input.requested', 'user_input.resolved',
             'thread.error', 'turn.completed'
           )
         ORDER BY seq`
    const rows = sqliteRows<EventRow>(
      this.#db.prepare(this.historyIndexed(threadId) ? indexed : all),
      threadId,
    )
    for (const row of rows) {
      const event = parseDomainEvent(row.payload, `inbox index rebuild for thread ${threadId}`)
      if (event === undefined) continue
      this.#indexInboxEvent(Number(row.seq), row.thread_id, event, row.payload)
    }
  }

  /**
   * Read indexed usage rows rather than scanning every streamed event. `without` leaves out
   * accounts whose usage is counted elsewhere: a long history has 100,000 rows and more.
   */
  usageEvents(without?: ReadonlyMap<ProviderId, ReadonlySet<AccountId>>): StoredUsageEvent[] {
    const left = [...(without ?? [])].flatMap(([provider, accounts]) =>
      [...accounts].map((account) => `${provider}/${account}`),
    )
    const rows = sqliteRows<{
      thread_id: string
      at: SqliteInteger
      payload: string
      provider: string
      account_id: string | null
    }>(
      this.#db.prepare(
        `SELECT u.thread_id, u.at, u.payload,
                COALESCE(u.provider, t.provider) AS provider,
                CASE WHEN u.provider IS NULL THEN t.account_id ELSE u.account_id END AS account_id
         FROM usage_events u JOIN threads t ON t.id = u.thread_id
         WHERE COALESCE(u.provider, t.provider) || '/' ||
               COALESCE(CASE WHEN u.provider IS NULL THEN t.account_id ELSE u.account_id END, ?)
               NOT IN (SELECT value FROM json_each(?))
         ORDER BY u.thread_id, u.event_seq`,
      ),
      DEFAULT_ACCOUNT_ID,
      JSON.stringify(left),
    )
    const events: StoredUsageEvent[] = []
    for (const row of rows) {
      const provider = toProviderId(row.provider)
      if (!provider) continue
      const usage = storedUsage(row.payload, `usage history for thread ${row.thread_id}`)
      if (!usage) continue
      events.push({
        threadId: row.thread_id,
        provider,
        ...(row.account_id === null ? {} : { accountId: row.account_id }),
        at: Number(row.at),
        usage,
      })
    }
    return events
  }

  /** Changes whenever `usageEvents` may, without reading its rows. */
  usageRevision(): string {
    const row = requiredSqliteRow<Record<'rows' | 'last' | 'threads', SqliteInteger | null>>(
      this.#db.prepare(
        `SELECT (SELECT COUNT(*) FROM usage_events) AS rows,
                (SELECT MAX(event_seq) FROM usage_events) AS last,
                (SELECT COUNT(*) FROM threads) AS threads`,
      ),
    )
    return [row.rows, row.last, row.threads, this.#usageRewrites].join('/')
  }

  /**
   * What each chat's usage reports add up to. A chat's rows are read again only once it has
   * more or other ones: the profile page asks after every turn, over the whole history.
   */
  #tokensByThread(): Map<string, ThreadTokens> {
    const known = this.#threadTokens
    const current: typeof known = new Map()
    const read = this.#db.prepare(
      `SELECT thread_id, payload FROM usage_events WHERE thread_id = ? ORDER BY event_seq`,
    )
    for (const row of sqliteRows<{
      thread_id: string
      rows: SqliteInteger
      last: SqliteInteger
    }>(
      this.#db.prepare(
        `SELECT thread_id, COUNT(*) AS rows, MAX(event_seq) AS last
         FROM usage_events GROUP BY thread_id ORDER BY thread_id`,
      ),
    )) {
      const threadId = row.thread_id
      const revision = `${row.rows}/${row.last}`
      const before = known.get(threadId)
      if (before?.revision === revision) {
        current.set(threadId, before)
        continue
      }
      const reports = sqliteRows<ThreadPayloadRow>(read, threadId).flatMap(
        ({ payload }) => storedUsage(payload, `profile of thread ${threadId}`) ?? [],
      )
      current.set(threadId, { revision, tokens: threadTokens(reports) })
    }
    this.#threadTokens = current
    return new Map([...current].map(([threadId, { tokens }]) => [threadId, tokens]))
  }

  /**
   * What the profile page counts, read from the indexes the store keeps anyway (threads, the
   * turn lifecycles of the recovery index, user submissions and usage rows), never by scanning
   * the event log. A turn whose rows were rewritten away (undo, restore) is not counted.
   */
  profileStats(timeZone?: string, now = Date.now()): ProfileStats {
    const threads: ProfileThread[] = []
    for (const row of sqliteRows<{
      id: string
      provider: string
      agent: string | null
      connection_id: string | null
      account_id: string | null
      created_at: SqliteInteger
      ephemeral: SqliteInteger
    }>(
      this.#db.prepare(
        `SELECT id, provider, agent, connection_id, account_id, created_at, ephemeral FROM threads`,
      ),
    )) {
      const provider = toProviderId(row.provider)
      if (!provider || this.#deleting(row.id)) continue
      threads.push({
        id: row.id,
        provider,
        agent: row.agent ?? undefined,
        connectionId: row.connection_id ?? undefined,
        accountId: row.account_id ?? undefined,
        createdAt: Number(row.created_at),
        hidden: Number(row.ephemeral) !== 0,
      })
    }
    const turns = sqliteRows<{ thread_id: string; at: SqliteInteger }>(
      this.#db.prepare(
        `SELECT r.thread_id, COALESCE(done.at, began.at) AS at
         FROM recovery_lifecycles r
         LEFT JOIN events done ON done.seq = r.terminal_seq
         LEFT JOIN events began ON began.seq = r.started_seq
         WHERE r.lifecycle_key LIKE 'turn:%' AND COALESCE(done.at, began.at) IS NOT NULL`,
      ),
    ).map((row) => ({ threadId: row.thread_id, at: Number(row.at) }))
    const messages = new Map<string, number>()
    for (const row of sqliteRows<{ thread_id: string; sent: SqliteInteger }>(
      this.#db.prepare(
        `SELECT thread_id, COUNT(*) AS sent FROM user_submission_items GROUP BY thread_id`,
      ),
    ))
      messages.set(row.thread_id, Number(row.sent))
    const tokens = this.#tokensByThread()
    return profileStats({ threads, turns, messages, tokens, now, timeZone })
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
      const usage = storedUsage(payload, `usage summary for thread ${owner}`)
      return usage && { total: withoutContext(usage), cumulative: usage.cumulative === true }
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
        const current = sample.cumulative ? runningTotal(sample.total, previous) : sample.total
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
          `SELECT u.thread_id, u.payload, COALESCE(u.provider, t.provider) AS provider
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
        const current = sample.cumulative
          ? runningTotal(sample.total, previous.get(row.thread_id))
          : sample.total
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
    // Saved order, spelled out: an index covering the narrow columns would reorder them.
    for (const row of sqliteRows<Pick<CheckpointRow, 'thread_id' | 'commit_sha'>>(
      this.#db.prepare('SELECT thread_id, commit_sha FROM checkpoints ORDER BY id'),
    ))
      add(row.thread_id, row.commit_sha)
    // events_json holds the whole saved tail; reading it here would copy it for nothing.
    for (const row of sqliteRows<
      Pick<RestoreUndoRow, 'thread_id' | 'snapshot_commit' | 'checkpoints_json'>
    >(
      this.#db.prepare(
        'SELECT thread_id, snapshot_commit, checkpoints_json FROM restore_undos ORDER BY rowid',
      ),
    )) {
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
    if (this.#deleting(threadId)) return []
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
    if (!row || this.#deleting(row.thread_id)) return undefined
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
  #truncateAfter(
    threadId: string,
    seq: number,
    stay: readonly number[],
    gone: string | null,
  ): void {
    const lifecycles = this.#lifecyclesAfter(threadId, seq)
    this.#deleteReplaySnapshot.run(threadId)
    this.#forgetReplaySnapshot(threadId)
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
         WHERE rowid IN (SELECT seq FROM events WHERE thread_id = ?1 AND seq > ?2
           AND (?3 IS NULL OR seq IN (SELECT value FROM json_each(?3))))`,
      )
      .run(threadId, seq, gone)
    this.#searchRevision += 1
    const hidden =
      gone !== null &&
      this.#db
        .prepare(
          `SELECT 1 FROM provider_history_events
           WHERE active = 0 AND event_seq IN (SELECT value FROM json_each(?)) LIMIT 1`,
        )
        .get(gone) !== undefined
    const goes = (row: string) =>
      `WHERE thread_id = ?1 AND ${row} > ?2
         AND (?3 IS NULL OR ${row} IN (SELECT value FROM json_each(?3)))`
    this.#db.prepare(`DELETE FROM events ${goes('seq')}`).run(threadId, seq, gone)
    this.#db.prepare(`DELETE FROM checkpoints WHERE thread_id = ? AND seq > ?`).run(threadId, seq)
    // Keys whose first row was removed name no remaining row: of a turn, nothing stays after
    // `seq` or all of it. The complete mark (first_seq 0) stays.
    this.#db.prepare(`DELETE FROM history_keys ${goes('first_seq')}`).run(threadId, seq, gone)
    this.#db.prepare(`DELETE FROM history_state_events ${goes('seq')}`).run(threadId, seq, gone)
    if (gone === null) this.#historyOrder.removeAfter(threadId, seq)
    else this.#historyOrder.removeAfterBut(threadId, seq, stay)
    this.#historyDeltaRuns.delete(threadId)
    this.#historyRowsRemoved(threadId)
    // The inbox index keeps only current state. Rebuild this one thread so a
    // removed resolution or terminal event exposes the retained state again.
    this.#rebuildThreadInboxState(threadId)
    // Terminal rows are compact tombstones. Rebuild what the removed rows said, so a
    // removed terminal event exposes the retained start again.
    if (lifecycles) this.#rebuildLifecycles(threadId, seq, lifecycles)
    else this.#rebuildThreadRecoveryState(threadId)
    if (gone !== null) this.#goOnAfterRewrite(threadId)
    // A row that was not shown can have been the first that names what a row that stays names.
    if (hidden) this.#forgetHistoryIndex(threadId)
    this.#rebuildLastSaid(threadId)
  }

  /** What a restore to `seq` takes out. What it leaves there can be a whole long session. */
  *#eventsGoneAfter(threadId: string, seq: number): Generator<DomainEvent> {
    const stay = this.#stayAfter(threadId, seq)
    if (stay.length > 0) {
      const shown = this.#db.prepare(`${SHOWN_ROWS} AND e.seq = ?`)
      for (const gone of this.#rowsAfterBut(threadId, seq, stay)) {
        const row = sqliteRow<HistoryRow>(shown, threadId, seq, gone)
        const event = row && parseDomainEvent(row.payload, `removed turns of thread ${threadId}`)
        if (event) yield event
      }
      return
    }
    for (const row of this.#threadHistory.iterate(threadId, seq) as Iterable<HistoryRow>) {
      const event = parseDomainEvent(row.payload, `removed turns of thread ${threadId}`)
      if (event) yield event
    }
  }

  #rowsAfterBut(threadId: string, seq: number, stay: readonly number[]): number[] {
    const kept = new Set(stay)
    return sqliteRows<{ seq: SqliteInteger }>(
      this.#db.prepare('SELECT seq FROM events WHERE thread_id = ? AND seq > ?'),
      threadId,
      seq,
    ).flatMap((row) => (kept.has(Number(row.seq)) ? [] : [Number(row.seq)]))
  }

  /**
   * Writes the chat's last saved row once more, at the end. A client's place in the log tells that
   * it has the chat as it is now, so the log has to go on after rows in front of others changed.
   */
  #goOnAfterRewrite(threadId: string): void {
    const row = sqliteRow<{ seq: SqliteInteger; key: string; at: SqliteInteger; payload: string }>(
      this.#db.prepare(
        `SELECT e.seq, p.event_key AS key, e.at, e.payload FROM provider_history_events p
         JOIN events e ON e.seq = p.event_seq
         WHERE p.thread_id = ? AND p.active = 1 ORDER BY p.event_seq DESC LIMIT 1`,
      ),
      threadId,
    )
    const event = row && parseDomainEvent(row.payload, `last saved row of thread ${threadId}`)
    if (!event) return
    const next = this.#appendEventPayload(threadId, event, Number(row.at), row.payload, true)
    this.#db
      .prepare(
        'INSERT INTO provider_history_events (thread_id, event_key, event_seq) VALUES (?, ?, ?)',
      )
      .run(threadId, row.key, next)
    this.#deleteImportedEvents(threadId, [Number(row.seq)])
    this.#moveRestoreUndo.run(next, threadId)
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
    this.#transaction(() => {
      const left = current.providerSessionId ?? current.id
      if (left !== next.providerSessionId || current.provider !== next.provider) {
        this.#markReplacedImports(threadId)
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
      // is a copy that holds those turns, so there reading it replaces them.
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

  /**
   * Whether any turn of this chat ever ended, on any provider session it ran on: also one that
   * was stopped, failed or cut off, for its message and its work are part of the chat.
   */
  threadHasEndedTurn(threadId: string): boolean {
    if (this.#deleting(threadId)) return false
    return (
      this.#lastHistoryStateEvent(threadId, 'turn.completed', Number.MAX_SAFE_INTEGER) !== undefined
    )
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

  /**
   * Keeps a session that got a copy of a chat's conversation, but not the chat, out of history
   * imports. It is entered as its own, for the chat has left nothing.
   */
  leaveCopiedSession(provider: ProviderId, sessionId: string): void {
    this.#db
      .prepare(
        `INSERT INTO left_provider_sessions (provider, session_id, thread_id, left_at)
         SELECT ?, ?, ?, ? WHERE NOT EXISTS (
           SELECT 1 FROM threads WHERE provider = ? AND COALESCE(provider_session_id, id) = ?)
         ON CONFLICT(provider, session_id) DO NOTHING`,
      )
      .run(provider, sessionId, sessionId, Date.now(), provider, sessionId)
  }

  /** The handover did not reach the new session after all; the next prompt carries it again. */
  rearmThreadHandover(threadId: string): void {
    this.#db.prepare('UPDATE threads SET handover_pending = 1 WHERE id = ?').run(threadId)
  }

  /** Whether the user deleted the chat of this id, or the one that ran on this session. */
  wasChatDeleted(
    threadId: string,
    session?: { provider: ProviderId; sessionId: string } | undefined,
  ): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM left_provider_sessions l
           WHERE (l.thread_id = ? OR (l.provider = ? AND l.session_id = ?))
             AND NOT EXISTS (SELECT 1 FROM threads t WHERE t.id = l.thread_id) LIMIT 1`,
        )
        .get(threadId, session?.provider ?? null, session?.sessionId ?? null) !== undefined
    )
  }

  /** Sessions of this provider that chats ran on before they moved elsewhere. */
  leftProviderSessions(provider: ProviderId): string[] {
    return sqliteRows<{ session_id: string }>(
      this.#db.prepare('SELECT session_id FROM left_provider_sessions WHERE provider = ?'),
      provider,
    ).map((row) => row.session_id)
  }

  /** Run lists need only the last boundary, even in a chat with thousands of events. */
  lastTurnBoundary(threadId: string): DomainEvent | undefined {
    if (this.#deleting(threadId)) return undefined
    const row = sqliteRow<{ payload: string }>(
      this.#db.prepare(
        `SELECT e.payload FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND (p.active IS NULL OR p.active = 1)
         AND json_valid(e.payload)
         AND json_extract(e.payload, '$.type') IN ('turn.started','turn.completed','thread.error')
       ORDER BY e.seq DESC LIMIT 1`,
      ),
      threadId,
    )
    return row && parseDomainEvent(row.payload, 'last turn boundary')
  }

  /**
   * How the chat's latest turn stands, from its stored transcript (so it survives restarts):
   * whether it only planned, and how it ended. Undefined when the chat has no turns yet.
   */
  latestTurnState(
    threadId: string,
    { own = false }: { own?: boolean } = {},
  ):
    | {
        turnId: string
        plan: boolean
        status: 'running' | 'completed' | 'failed' | 'stopped' | 'restart_interrupted'
        /** When it ended; now while it runs. */
        endedAt: number
        /** With `own`: when the newest turn after it in the agent's own saved session began. */
        importedAt?: number
      }
    | undefined {
    if (this.#deleting(threadId)) return undefined
    const stmt = this.#db.prepare(
      `SELECT e.payload, e.at FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND (p.active IS NULL OR p.active = 1)
       ORDER BY e.seq DESC`,
    )
    let importedAt: number | undefined
    let endedAt = Date.now()
    let endedTurnId: string | undefined
    let endedStatus: 'completed' | 'failed' | 'stopped' | undefined
    let sawRestartNotice = false
    let sawNonRestartError = false
    for (const row of stmt.iterate(threadId) as Iterable<{ payload: string; at: number }>) {
      const event = parseDomainEvent(row.payload, `latest turn state for thread ${threadId}`)
      if (!event) continue
      if (own && event.type === 'turn.completed' && event.turnId.startsWith('import:')) continue
      if (own && event.type === 'turn.started' && event.turn.id.startsWith('import:')) {
        importedAt = Math.max(importedAt ?? 0, event.turn.createdAt)
        continue
      }
      if (event.type === 'thread.error') {
        if (RESTART_INTERRUPTION_MESSAGES.has(event.message)) sawRestartNotice = true
        else if (endedStatus === undefined) sawNonRestartError = true
      } else if (event.type === 'turn.completed' && endedStatus === undefined) {
        endedTurnId = event.turnId
        endedStatus = event.status === 'interrupted' ? 'stopped' : event.status
        endedAt = event.completedAt ?? row.at
      } else if (event.type === 'turn.started') {
        const plan = event.turn.plan !== undefined
        const status =
          endedTurnId === event.turn.id && endedStatus !== undefined
            ? endedStatus === 'stopped' && sawRestartNotice
              ? 'restart_interrupted'
              : endedStatus
            : sawNonRestartError
              ? 'failed'
              : sawRestartNotice
                ? 'restart_interrupted'
                : 'running'
        return {
          turnId: event.turn.id,
          plan,
          status,
          endedAt,
          ...(importedAt === undefined ? {} : { importedAt }),
        }
      }
    }
    return undefined
  }

  /** A provider saves no times: those its turns have say nothing about what came first. */
  noteEstimatedTimes(provider: ProviderId): void {
    this.#estimatedTimes.add(provider)
  }

  /** From when to when the chat's restores withdrew what it had, oldest first. */
  #restoredSpans(threadId: string): Array<[from: number, until: number]> {
    const row = sqliteRow<{ at: SqliteInteger | null; spans: string | null }>(
      this.#db.prepare(
        'SELECT restored_at AS at, restored_spans AS spans FROM threads WHERE id = ?',
      ),
      threadId,
    )
    if (row?.at == null) return []
    const spans = JSON.parse(row.spans ?? '[]') as Array<[number, number]>
    // An older build restored the chat last, and withdrew all there was until then.
    return spans.at(-1)?.[1] === Number(row.at) ? spans : [[0, Number(row.at)]]
  }

  /**
   * Which turns of the chat's saved session came before a time. Not those as old as the session:
   * where a step has no time of its own, readers give it that. Undefined for a session without
   * times.
   */
  #turnsBefore(threadId: string, before: number): { after: number; before: number } | undefined {
    const row = sqliteRow<{ provider: string; metadata: string }>(
      this.#db.prepare('SELECT provider, metadata FROM provider_history WHERE thread_id = ?'),
      threadId,
    )
    if (!row || this.#estimatedTimes.has(row.provider)) return undefined
    const session = JSON.parse(row.metadata) as { createdAt?: number }
    return { after: session.createdAt ?? before, before }
  }

  /**
   * When what follows `seq` in the chat began, by the first turn run here or, where none did, the
   * checkpoint. To the second: some providers save no more. Undefined where nothing tells.
   */
  #beganAfter(threadId: string, seq: number): number | undefined {
    const turn = this.#db.prepare(
      `SELECT CASE WHEN json_valid(e.payload) THEN json_extract(e.payload, '$.turn.createdAt') END AS at
       FROM events e
       WHERE e.thread_id = ? AND e.seq > ?
         AND CASE
           WHEN EXISTS (SELECT 1 FROM provider_history_events p WHERE p.event_seq = e.seq) THEN 0
           WHEN json_valid(e.payload) THEN json_extract(e.payload, '$.type') = 'turn.started'
             AND json_extract(e.payload, '$.turn.id') NOT LIKE 'import:%' END
       ORDER BY e.seq LIMIT 1`,
    )
    const checkpoint = this.#db.prepare(
      'SELECT MAX(created_at) AS at FROM checkpoints WHERE thread_id = ? AND seq = ?',
    )
    const at =
      sqliteRow<{ at: SqliteInteger | null }>(turn, threadId, seq)?.at ??
      sqliteRow<{ at: SqliteInteger | null }>(checkpoint, threadId, seq)?.at
    return at == null ? undefined : Math.floor(Number(at) / 1000) * 1000
  }

  /**
   * The rows after `seq` that a restore to there leaves in the chat, oldest first: turns taken
   * outside the app that began before the message it goes back to. A long session is read long
   * after them, and they are shown above that message.
   */
  #stayAfter(threadId: string, seq: number): number[] {
    if (!this.#historyOrdered(threadId)) return []
    const from = this.#beganAfter(threadId, seq)
    const span = from === undefined ? undefined : this.#turnsBefore(threadId, from)
    if (!span) return []
    const partOf = partFinder(this.#historyOrder.savedTurns(threadId, seq, span))
    const rows = this.#db.prepare(
      `SELECT event_seq FROM provider_history_events
       WHERE thread_id = ? AND active = 1 AND event_seq > ? ORDER BY event_seq`,
    )
    const stay: number[] = []
    for (const row of rows.iterate(threadId, seq) as Iterable<{ event_seq: SqliteInteger }>)
      if (partOf(Number(row.event_seq)) >= 0) stay.push(Number(row.event_seq))
    return stay
  }

  /**
   * The turns and newly created sub-agent items that exist only after `seq`, so a Restore can
   * stop and dismiss only the sub-agent runs belonging to the removed tail.
   */
  subagentRunsAfter(threadId: string, seq: number) {
    const turnIds = new Set<string>()
    const afterItemIds = new Set<string>()
    for (const event of this.#eventsGoneAfter(threadId, seq)) {
      if (event.type === 'turn.started') turnIds.add(event.turn.id)
      else if (
        (event.type === 'item.started' || event.type === 'item.completed') &&
        event.item.subagent !== undefined
      ) {
        afterItemIds.add(event.item.id)
      }
    }
    // Where the chat's index is complete, it says which of them an older row can name at all.
    const began = this.historyIndexed(threadId)
      ? this.historyKeyFirstSeqs(
          threadId,
          [...afterItemIds].map((id) => `i:${id}`),
        )
      : undefined
    let from = began ? Infinity : 0
    for (const first of began?.values() ?? []) from = Math.min(from, first)
    if (afterItemIds.size > 0 && from <= seq) {
      const keptRows = this.#db.prepare(
        `${SHOWN_ROWS} AND e.seq <= ? AND instr(e.payload, '"subagent"') > 0
           AND json_valid(e.payload)
           AND json_extract(e.payload, '$.type') IN ('item.started', 'item.completed')
           AND json_extract(e.payload, '$.item.subagent') IS NOT NULL ORDER BY e.seq`,
      )
      for (const row of keptRows.iterate(threadId, from - 1, seq) as Iterable<HistoryRow>) {
        const event = parseDomainEvent(row.payload, `kept subagents of thread ${threadId}`)
        if (
          event &&
          (event.type === 'item.started' || event.type === 'item.completed') &&
          event.item.subagent !== undefined
        ) {
          afterItemIds.delete(event.item.id)
        }
      }
    }
    return { itemIds: afterItemIds, turnIds }
  }

  /**
   * Save and remove the conversation tail so a restore remains reversible.
   * `files`: the ones the restore put back, the only ones its Undo touches.
   * `restored`: the checkpoint's own commit, which those files hold now.
   */
  saveRestoreUndo(
    threadId: string,
    seq: number,
    commit: string,
    files?: readonly string[],
    restored?: string,
    dismissedSubagents?: ReadonlyArray<{ itemId: string; deliveredAt: number | null }>,
  ): string {
    this.#returnHiddenImportsNow(threadId)
    const token = randomUUID()
    const stay = this.#stayAfter(threadId, seq)
    /** The rows that go, where not all after `seq` do. */
    const gone = stay.length > 0 ? JSON.stringify(this.#rowsAfterBut(threadId, seq, stay)) : null
    const from = this.#beganAfter(threadId, seq) ?? 0
    const checkpoints = sqliteRows<CheckpointRow>(
      this.#db.prepare(`SELECT * FROM checkpoints WHERE thread_id = ? AND seq > ? ORDER BY seq`),
      threadId,
      seq,
    )

    this.#db.exec('BEGIN IMMEDIATE')
    try {
      // Keep stacked earlier restores while the chat has not continued past them; drop any
      // restore whose checkpoint lies behind `seq` (meaning the chat had already moved on).
      this.#dropPassedRestoreUndo.run(threadId, seq)
      this.#db
        .prepare(
          `INSERT INTO restore_undos
             (token, thread_id, checkpoint_seq, snapshot_commit, events_json, checkpoints_json,
              files_json, restored_before, restored_spans_before, restored_commit,
              subagent_delivered_json)
           VALUES (?, ?, ?, ?, ?, ?, ?,
             (SELECT COALESCE(restored_at, 0) FROM threads WHERE id = ?),
             (SELECT restored_spans FROM threads WHERE id = ?), ?, ?)`,
        )
        .run(
          token,
          threadId,
          seq,
          commit,
          REMOVED_IN_ROWS,
          JSON.stringify(checkpoints),
          files === undefined ? null : JSON.stringify(files),
          threadId,
          threadId,
          restored ?? null,
          dismissedSubagents && dismissedSubagents.length > 0
            ? JSON.stringify(dismissedSubagents)
            : null,
        )
      this.#db
        .prepare(
          `INSERT INTO restore_undo_events (seq, token, at, payload, event_key, active)
           SELECT e.seq, ?1, e.at, e.payload, p.event_key, p.active FROM events e
           LEFT JOIN provider_history_events p ON p.event_seq = e.seq
           WHERE e.thread_id = ?2 AND e.seq > ?3
             AND (?4 IS NULL OR e.seq IN (SELECT value FROM json_each(?4))) ORDER BY e.seq`,
        )
        .run(token, threadId, seq, gone)
      this.#db
        .prepare(
          `INSERT OR REPLACE INTO withdrawn_prompts (thread_id, seq, payload)
           SELECT e.thread_id, e.seq, e.payload FROM user_submission_items u
           JOIN events e ON e.seq = u.event_seq
           WHERE u.thread_id = ?1 AND u.event_seq > ?2
             AND (?3 IS NULL OR u.event_seq IN (SELECT value FROM json_each(?3)))`,
        )
        .run(threadId, seq, gone)
      this.#truncateAfter(threadId, seq, stay, gone)
      const before = this.#restoredSpans(threadId)
      const until = Math.max(before.at(-1)?.[1] ?? 0, Date.now())
      const spans = [...before.filter(([began]) => began < from), [from, until]]
      this.#db
        .prepare(
          `UPDATE threads SET restore_context_pending = 1, restored_at = ?, restored_spans = ?
           WHERE id = ?`,
        )
        .run(until, JSON.stringify(spans), threadId)
      this.tellAgain(threadId)
      this.#db.exec('COMMIT')
      this.#countRestore(threadId)
      return token
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /** Whether the chat's last restore can still be undone: it has not gone on since. */
  hasRestoreUndo(threadId: string): boolean {
    return (
      this.#db.prepare('SELECT 1 FROM restore_undos WHERE thread_id = ?').get(threadId) !==
      undefined
    )
  }

  /** The newest undo token on the chat's restore stack, if one remains. */
  latestRestoreUndoToken(threadId: string): string | undefined {
    const row = sqliteRow<{ token: string }>(
      this.#db.prepare(
        'SELECT token FROM restore_undos WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1',
      ),
      threadId,
    )
    return row?.token
  }

  /** How many restores of the chat were undone since this server began. */
  undoneRestores(threadId: string): number {
    return this.#undone.get(threadId) ?? 0
  }

  #countRestore(threadId: string): void {
    this.#restores.set(threadId, (this.#restores.get(threadId) ?? 0) + 1)
  }

  /**
   * What the latest stacked restore replaced; `files` when it put back only those (an older row:
   * the folder), `restored`, the commit it put back (an older row does not say), and the
   * sub-agents it dismissed. Only the newest restore on the stack can be undone next.
   */
  restoreUndo(
    threadId: string,
    token: string,
  ):
    | { commit: string; files?: string[]; restored?: string; dismissedSubagents: string[] }
    | undefined {
    const row = sqliteRow<
      SnapshotCommitRow & { token: string; subagent_delivered_json: string | null }
    >(
      this.#db.prepare(
        `SELECT token, snapshot_commit, files_json, restored_commit, subagent_delivered_json
         FROM restore_undos
         WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1`,
      ),
      threadId,
    )
    if (!row || row.token !== token) return undefined
    const files =
      row.files_json === null ? undefined : z.array(z.string()).parse(JSON.parse(row.files_json))
    return {
      commit: row.snapshot_commit,
      ...(files ? { files } : {}),
      ...(row.restored_commit ? { restored: row.restored_commit } : {}),
      dismissedSubagents: RestoredSubagentDeliveredSchema.parse(
        JSON.parse(row.subagent_delivered_json ?? '[]'),
      ).map(({ itemId }) => itemId),
    }
  }

  /** Whether a chat's history holds a step, by its id. */
  hasItem(threadId: string, itemId: string): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM events WHERE thread_id = ? AND json_valid(payload)
             AND json_extract(payload, '$.item.id') = ? LIMIT 1`,
        )
        .get(threadId, itemId) !== undefined
    )
  }

  /**
   * The shell commands a chat's agent ran up to `seq`, oldest first: they can have moved it.
   * Read a few rows at a time: a long chat has hundreds of megabytes of what they answered.
   */
  async readCommands(
    threadId: string,
    seq: number,
    read: (ran: RanCommandRow) => void,
  ): Promise<void> {
    const rows = this.#db.prepare(
      `SELECT e.seq, CASE WHEN (p.active IS NULL OR p.active = 1)
           AND instr(e.payload, '"command"') > 0 AND json_valid(e.payload)
         THEN e.payload END AS payload
       FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq > ? AND e.seq <= ? ORDER BY e.seq`,
    )
    await this.#eachPayload(rows, threadId, 0, seq, (payload) => {
      const { type, item } = JSON.parse(payload) as {
        type?: string
        item?: Partial<Omit<RanCommandRow, 'answered'>> & { type?: string; text?: string | null }
      }
      if (type !== 'item.completed' || item?.type !== 'command' || item.command == null) return
      read({
        id: item.id!,
        command: item.command,
        cwd: item.cwd ?? null,
        status: item.status ?? null,
        exitCode: item.exitCode ?? null,
        background: item.background ?? null,
        answered: item.background == null ? (item.text ?? null) : null,
      })
    })
  }

  /**
   * What a chat's agent said it wrote after `afterSeq`: its file changes, shell
   * commands and turn diffs, oldest first. Read for a restore, not as a chat streams, and
   * without what one to there leaves in the chat.
   */
  async readWrites(
    threadId: string,
    afterSeq: number,
    read: (event: WriteEvent) => void,
  ): Promise<void> {
    const rows = this.#db.prepare(
      `SELECT e.seq, CASE WHEN (p.active IS NULL OR p.active = 1) AND json_valid(e.payload)
           AND (json_extract(e.payload, '$.type') = 'diff.updated'
             OR (json_extract(e.payload, '$.type') IN ('item.started', 'item.completed')
               AND json_extract(e.payload, '$.item.type') IN ('file_change', 'command')))
         THEN e.payload END AS payload
       FROM events e
       LEFT JOIN provider_history_events p ON p.event_seq = e.seq
       WHERE e.thread_id = ? AND e.seq > ? AND e.seq <= ? ORDER BY e.seq`,
    )
    // Which turns came first is told by the index.
    if (this.#turnsBefore(threadId, 0)) await this.indexHistory(threadId)
    const stay = new Set(this.#stayAfter(threadId, afterSeq))
    await this.#eachPayload(rows, threadId, afterSeq, this.lastSeq(threadId), (payload, seq) => {
      if (stay.has(seq)) return
      const event = parseDomainEvent(payload, `file changes of thread ${threadId}`)
      if (
        event?.type === 'diff.updated' ||
        event?.type === 'item.started' ||
        event?.type === 'item.completed'
      )
        read(event)
    })
  }

  /** Gives each payload of a part of the log that a statement keeps, with other work in between. */
  async #eachPayload(
    rows: StatementSync,
    threadId: string,
    afterSeq: number,
    through: number,
    read: (payload: string, seq: number) => void,
  ): Promise<void> {
    let after = afterSeq
    for (let done = false; !done && !this.#closed && !this.#deleting(threadId);) {
      const until = performance.now() + SLICE_MS
      done = true
      for (const row of rows.iterate(threadId, after, through) as Iterable<{
        seq: SqliteInteger
        payload: string | null
      }>) {
        after = Number(row.seq)
        if (row.payload !== null) read(row.payload, after)
        if (performance.now() < until) continue
        done = false
        break
      }
      if (!done) await nextTurn()
    }
  }

  /** The rows a restore took out, oldest first; an older build kept them as one text. */
  *#removedEvents(undo: RestoreUndoRow): Generator<z.infer<typeof StoredEventRowsSchema>[number]> {
    if (undo.events_json !== REMOVED_IN_ROWS) {
      yield* StoredEventRowsSchema.parse(JSON.parse(undo.events_json))
      return
    }
    const rows = this.#db.prepare(
      'SELECT seq, at, payload, event_key, active FROM restore_undo_events WHERE token = ? ORDER BY seq',
    )
    for (const row of rows.iterate(undo.token) as Iterable<{
      seq: SqliteInteger
      at: SqliteInteger
      payload: string
      event_key: string | null
      active: SqliteInteger | null
    }>)
      yield {
        ...row,
        thread_id: undo.thread_id,
        seq: Number(row.seq),
        at: Number(row.at),
        active: row.active === null ? null : Number(row.active) === 0 ? 0 : 1,
      }
  }

  /**
   * Put back the exact event/checkpoint rows removed by the latest stacked restore.
   * Returns the next remaining undo token on the stack, if any.
   */
  applyRestoreUndo(threadId: string, token: string): string | undefined {
    const row = sqliteRow<RestoreUndoRow>(
      this.#db.prepare(
        `SELECT * FROM restore_undos WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1`,
      ),
      threadId,
    )
    if (!row || row.token !== token) throw new Error('restore can no longer be undone')
    // The row of a sub-agent from before the restore moves on by itself; the chat has not.
    const continued = this.#db
      .prepare(
        `SELECT 1 FROM events WHERE thread_id = ? AND seq > ?
           AND NOT (json_valid(payload)
             AND COALESCE(json_extract(payload, '$.type'), '') IN ('item.started', 'item.completed')
             AND json_extract(payload, '$.item.subagent') IS NOT NULL)
         LIMIT 1`,
      )
      .get(threadId, Number(row.checkpoint_seq))
    if (continued) throw new Error('restore can only be undone before the session continues')

    const checkpoints = StoredCheckpointRowsSchema.parse(JSON.parse(row.checkpoints_json))

    this.#db.exec('BEGIN IMMEDIATE')
    try {
      // Newer versions of hidden rows come back in their old places, where nobody looks again.
      this.#db.prepare('DELETE FROM app_settings WHERE key = ?').run(LOOKED_THROUGH_IMPORTS_SETTING)
      this.#deleteReplaySnapshot.run(threadId)
      this.#forgetReplaySnapshot(threadId)
      const insertEvent = this.#db.prepare(
        `INSERT INTO events (seq, thread_id, at, payload) VALUES (?, ?, ?, ?)`,
      )
      const insertProviderEvent = this.#db.prepare(
        `INSERT INTO provider_history_events (thread_id, event_key, event_seq, active)
         VALUES (?, ?, ?, ?)`,
      )
      let imports = false
      const last = this.lastSeq(threadId)
      let first: number | undefined
      for (const event of this.#removedEvents(row)) {
        first ??= event.seq
        insertEvent.run(event.seq, event.thread_id, event.at, event.payload)
        if (event.event_key != null) {
          insertProviderEvent.run(event.thread_id, event.event_key, event.seq, event.active ?? 1)
          if (event.active === 0) continue
          imports = true
        }
        // The row is restored verbatim even when this build cannot read it —
        // the transcript is the user's; only derived indexing is skipped.
        const parsed = parseDomainEvent(
          event.payload,
          `restored transcript for thread ${event.thread_id}`,
        )
        if (parsed === undefined) continue
        this.#indexHistory(event.seq, event.thread_id, event.at, parsed)
        this.#indexEvent(event.seq, event.thread_id, event.at, parsed)
        this.#noteSaid(event.thread_id, parsed)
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
        this.#indexRecoveryEvent(event.seq, event.thread_id, parsed, event.payload)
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
      // A read since can have shown an older version of an entry whose newer one is back now.
      const older = imports
        ? sqliteRows<{ event_seq: SqliteInteger }>(
            this.#db.prepare(
              `SELECT event_seq FROM provider_history_events
               WHERE thread_id = ?1 AND active = 1 AND event_seq < ?2 AND event_key IN
                 (SELECT event_key FROM provider_history_events
                  WHERE thread_id = ?1 AND active = 1 AND event_seq >= ?2)`,
            ),
            threadId,
            first ?? 0,
          )
        : []
      this.#hideImportedEvents(
        threadId,
        older.map(({ event_seq }) => Number(event_seq)),
      )
      this.#db.prepare(`DELETE FROM restore_undos WHERE token = ?`).run(token)
      if (row.subagent_delivered_json !== null) {
        const dismissed = RestoredSubagentDeliveredSchema.parse(
          JSON.parse(row.subagent_delivered_json),
        )
        this.subagents.restoreDelivered(dismissed)
      }
      this.#db
        .prepare(
          `DELETE FROM withdrawn_prompts WHERE thread_id = ?1
             AND seq IN (SELECT seq FROM events WHERE thread_id = ?1)`,
        )
        .run(threadId)
      // The log holds again what it held before, so what the provider saved until then and
      // was not read yet is new to it once more.
      this.#db
        .prepare(
          `UPDATE threads SET restore_context_pending = 1,
             restored_at = NULLIF(COALESCE(?, restored_at), 0), restored_spans = ? WHERE id = ?`,
        )
        .run(row.restored_before, row.restored_spans_before, threadId)
      this.tellAgain(threadId)
      // Also where the reads since went past it: a read that goes on from there never sees it.
      this.#db
        .prepare(
          `UPDATE provider_history SET loaded_revision = '', read_mark = NULL
           WHERE thread_id = ? AND loaded_revision IS NOT NULL`,
        )
        .run(threadId)
      if (first !== undefined && first < last) {
        // They came back in front of rows that stayed, which a client has already.
        this.#db
          .prepare(
            `UPDATE threads SET
               history_rewrite_after = MIN(COALESCE(history_rewrite_after, ?1), ?1),
               history_rewrite_through = MAX(COALESCE(history_rewrite_through, 0), ?2)
             WHERE id = ?3`,
          )
          .run(first - 1, last, threadId)
        this.#forgetHistoryIndex(threadId)
        this.#goOnAfterRewrite(threadId)
        this.#rebuildLastSaid(threadId)
      }
      this.#db.exec('COMMIT')
      this.#countRestore(threadId)
      this.#undone.set(threadId, this.undoneRestores(threadId) + 1)
      return this.latestRestoreUndoToken(threadId)
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  lastSeq(threadId: string): number {
    if (this.#deleting(threadId)) return 0
    const row = sqliteRow<MaxSequenceRow>(this.#lastSequence, threadId)
    const seq = row?.seq ?? null
    return seq ? Number(seq) : 0
  }
}

export type ProviderHistoryEntry = { key: string; event: DomainEvent }
/** How far a chat's saved session was read, for a source that reads on. */
export type ProviderHistoryProgress = {
  /** Where the next read goes on; the source's own. */
  mark: string
  /** The chat's own turns that the session holds too, and its prompts by the turn each is in. */
  own: string[]
  matched: Array<[item: string, turn: string]>
}
/** What `localHistory` found up to a row, and how many rows of the chat's own there are by then. */
export type LocalHistory = {
  rows: Array<{ seq: number; event: DomainEvent }>
  through: number
  count: number
  /** Of their numbers: with the count it tells that they are the same rows. */
  sum: number
}
export const noLocalHistory = (): LocalHistory => ({ rows: [], through: 0, count: 0, sum: 0 })

/** Of what the entries are when they are not all of a session; everything else stays as it is. */
export type ProviderHistoryPart = {
  /** Turns the entries hold whole, or the session no longer has. */
  turns: ReadonlySet<string>
  /** Turns whose earlier entries are missing: what the chat has of them stays. */
  cut: ReadonlySet<string>
  /** Single entries of those that are gone. */
  goneItems?: ReadonlySet<string>
  /**
   * The parts so far go through the session from its beginning. After the last one, which has
   * no `until`, what the chat has and none of them held is gone.
   */
  reading?: {
    kept: ReadonlySet<string>
    from: number
    until?: number | undefined
  }
  /**
   * Handed on from one part of a reading to the next: looking up all rows of a long chat again
   * for each took longer than reading the part.
   */
  rows?: { known?: Map<string, ImportedRow> } | undefined
}
/** `turn` is null where a row has none. Both are absent until they were looked up. */
type ImportedRow = { seqs: number[]; at?: number; turn: string | null | undefined }
type ImportsSurvey = {
  /** Of the rows that are shown: how many, and the sum of their numbers. */
  count: number
  sum: number
  /** Ranges, from after the first number to the second, that hold hidden rows. */
  hidden: Array<[after: number, last: number]>
}

function tellsOf(rows: ReadonlyMap<string, ImportedRow>, { count, sum }: ImportsSurvey): boolean {
  for (const { seqs } of rows.values())
    for (const seq of seqs) {
      count -= 1
      sum -= seq
    }
  return count === 0 && sum === 0
}

function turnOfItem(event: DomainEvent): string | undefined {
  return event.type === 'item.completed' || event.type === 'item.started'
    ? event.item.turnId
    : undefined
}

type EarlierImportRow = {
  provider: string | null
  prompt: string | null
}

/**
 * What an imported entry holds, without the names its reader gave it; nothing where that does
 * not tell it from others. A turn is known by its beginning, `turnAt`.
 */
function heldContent(event: DomainEvent, turnAt: number): string | undefined {
  let held: unknown[]
  if (event.type === 'item.completed' || event.type === 'item.started') {
    const { type, role, text, command, path, createdAt } = event.item
    held = [type, role, text, command, path, createdAt]
  } else if (event.type === 'usage.updated') held = [event]
  else if (
    event.type === 'turn.started' ||
    event.type === 'turn.completed' ||
    event.type === 'diff.updated' ||
    event.type === 'plan.updated'
  )
    held = [event.type, turnAt]
  else return undefined
  return createHash('sha256').update(JSON.stringify(held)).digest('base64')
}

/** The turn an imported entry belongs to, where its key says so: an item's does not. */
function turnOfKey(key: string): string | undefined {
  const [, kind, turn] =
    /^(start|turn\.completed|diff\.updated|plan\.updated|usage):(.*)$/s.exec(key) ?? []
  // A usage report names no turn; its key has the one it stood in, and its number there.
  return kind === 'usage' ? `import:${turn!.replace(/:\d+$/, '')}` : turn
}

/** What the user wrote, of an event that holds a prompt. */
function promptText(event: DomainEvent): string | undefined {
  if (event.type !== 'item.started' && event.type !== 'item.completed') return undefined
  return event.item.role === 'user' ? event.item.text : undefined
}

/** A chat parted in two, each part in the order it is shown. */
export type ChatPart = { newest: readonly HistoryRange[]; older: readonly HistoryRange[] }

/** Tells which of some parts of a chat's log a row is in; -1 for none. */
function partFinder(ranges: readonly HistoryRange[]): (seq: number) => number {
  const sorted = ranges.map((range, part) => ({ ...range, part })).sort((a, b) => a.from - b.from)
  return (seq) => {
    let low = 0
    let high = sorted.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (sorted[middle]!.from <= seq) low = middle + 1
      else high = middle
    }
    const found = sorted[low - 1]
    return found && seq < found.to ? found.part : -1
  }
}

/** How long work on a long chat runs before other requests get a turn. */
const SLICE_MS = 8

/** Whether a newer report takes the place of an older one: the last is the one that counts. */
function saysHowTurnStands(event: DomainEvent): boolean {
  return (
    event.type === 'turn.completed' ||
    event.type === 'diff.updated' ||
    event.type === 'plan.updated' ||
    (event.type === 'usage.updated' && !countsTokens(event))
  )
}

type HistoryIndexRow = {
  seq: SqliteInteger
  at: SqliteInteger
  /** Whether the row is longer than its `head`. */
  long: SqliteInteger
  /** Null for a row that is no longer shown. */
  head: string | null
}

const JSON_TEXT = String.raw`("(?:[^"\\]|\\.)*")`
/** How a long row begins, as every adapter and import writes it. */
const LONG_STEP = new RegExp(
  `^\\{"type":"(item\\.(?:started|completed))","item":\\{"id":${JSON_TEXT},"turnId":${JSON_TEXT}`,
)
const LONG_DIFF = new RegExp(`^\\{"type":"diff\\.updated","turnId":${JSON_TEXT}`)

/** An agent's whole message as one short line; nothing for any other event. */
function agentSaid(event: DomainEvent): string | undefined {
  if (event.type !== 'item.completed') return undefined
  const { item } = event
  return item.type === 'message' && item.role === 'assistant' && item.text
    ? saidLine(item.text)
    : undefined
}

/** The start and the end of each kind of lifecycle, by what its key begins with. */
const LIFECYCLE_EVENTS = {
  turn: ['turn.started', 'turn.completed'],
  item: ['item.started', 'item.completed'],
  approval: ['approval.requested', 'approval.resolved'],
  input: ['user_input.requested', 'user_input.resolved'],
  review: ['approval.review.started', 'approval.review.completed'],
} as const satisfies Record<string, readonly [DomainEvent['type'], DomainEvent['type']]>

/** What a key of `recoveryMutation` names. */
function lifecycleOf(key: string) {
  const at = key.indexOf(':')
  return { kind: key.slice(0, at) as keyof typeof LIFECYCLE_EVENTS, id: key.slice(at + 1) }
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

/**
 * The terminal events that settle every lifecycle a dead runtime left open.
 *
 * Work a dead runtime left running failed. Work the user stopped did not: it
 * ends still `started`, which the transcript shows as interrupted.
 */
function interruptedLifecycleEvents(
  state: InterruptedThreadState,
  at: number,
  {
    launchedSubagents = true,
    stoppedByUser = false,
    endedAt,
  }: { launchedSubagents?: boolean; stoppedByUser?: boolean; endedAt?: number | undefined } = {},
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
        ...(item.status === 'started'
          ? stoppedByUser
            ? started
            : { ...started, status: 'failed' as const }
          : item),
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
    events.push({
      type: 'turn.completed',
      turnId,
      status: 'interrupted',
      ...(endedAt === undefined ? {} : { completedAt: endedAt }),
    })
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
  return readsContextOnly(usage) ? { ...total, totalTokens: 0 } : total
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

/**
 * A running total that reports no cost leaves the cost where the previous one put it. ACP
 * sends context-only updates without a cost; read as $0, the next cost would look like a
 * fresh start and count the earlier spend again.
 */
function runningTotal(current: UsageTotal, previous: UsageTotal | undefined): UsageTotal {
  return current.costUsd === undefined && previous?.costUsd !== undefined
    ? { ...current, costUsd: previous.costUsd }
    : current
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

/** The provider's session a chat is in, as what it was told is noted with it. */
const sessionOf = ({ provider, providerSessionId, id }: StoredThread): string =>
  `${provider} ${providerSessionId ?? id}`

function toMemory(row: MemoryRow): Memory {
  return {
    id: Number(row.id),
    text: row.text,
    ...(row.project_path === null ? {} : { projectPath: row.project_path }),
    ...(row.thread_id === null ? {} : { threadId: row.thread_id }),
    createdAt: Number(row.created_at),
    changedAt: Number(row.changed_at),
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

const USAGE_COUNTERS = [
  'inputTokens',
  'cachedInputTokens',
  'outputTokens',
  'reasoningTokens',
  'totalTokens',
] as const
const USAGE_DETAILS = {
  model: 'string',
  cumulative: 'boolean',
  inputIncludesCached: 'boolean',
  costUsd: 'number',
  contextWindow: 'number',
} as const

/**
 * The usage of a stored `usage.updated` row. The rows were checked when they were written and
 * are read by the ten thousand, so only their shape is looked at again; one that is off goes
 * through the whole schema, which says so in the log.
 */
function storedUsage(payload: string, context: string): Usage | undefined {
  try {
    const event = JSON.parse(payload) as { type?: unknown; usage?: Record<string, unknown> } | null
    const usage = event?.type === 'usage.updated' ? event.usage : undefined
    if (
      usage &&
      USAGE_COUNTERS.every((key) => typeof usage[key] === 'number') &&
      Object.entries(USAGE_DETAILS).every(
        ([key, type]) => usage[key] === undefined || typeof usage[key] === type,
      )
    )
      return usage as Usage
  } catch {
    // Reported below.
  }
  const event = parseDomainEvent(payload, context)
  return event?.type === 'usage.updated' ? event.usage : undefined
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
    ...(row.pin_order ? { pinOrder: row.pin_order } : {}),
    createdAt: Number(row.created_at),
    ...(row.closed_at === null ? {} : { closedAt: Number(row.closed_at) }),
    ...(row.worktree_path === null ? {} : { worktreePath: row.worktree_path }),
    ...(row.worktree_branch === null ? {} : { worktreeBranch: row.worktree_branch }),
    lifecycle: toThreadLifecycle(row),
    unread: row.unread === 1,
    ...(row.continued_from === null ? {} : { continuedFrom: row.continued_from }),
    ...(row.settings_model ? { model: row.settings_model } : {}),
    ...(row.last_said ? { lastSaid: row.last_said } : {}),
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
