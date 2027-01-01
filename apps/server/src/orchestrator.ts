import { isDesignBriefAttachment } from '@harness/design-agent/attachment'
import { isCreatifyAttachment } from './creatify.js'
import {
  namesRunAsCommand,
  pickedCommand,
  pickedNames,
  pickedNote,
  pickedServer,
  pickedSkill,
  readAsSkillName,
  type Picked,
  type PickedName,
} from './picked.js'
import { memoryMark, memoryNote, runsAsCommand, saysCompacted, UNSURE_TOLD } from './memory-note.js'
import { MemoryTools, type MemoryToolsHost } from './memory-tools.js'
import type { MemoryBook } from './memories.js'
import { PLAN_ONLY_INSTRUCTION, planModeFor } from './plan-mode.js'
import {
  ApprovalModeSchema,
  BackgroundTaskSchema,
  DEFAULT_ACCOUNT_ID,
  FORM_REPLY_PREFIX,
  PASSED_ON_PREFIX,
  ProviderIdSchema,
  PRODUCT_NAME,
  UNTIL_PROMPT_PREFIX,
} from '@harness/contracts'
import type {
  BackgroundTask,
  EndedBackgroundTask,
  LostBackground,
  Remembered,
  ThreadBackground,
} from '@harness/contracts'
import {
  providerRuntime,
  verifyCustomHarness as verifyCustomHarnessCompatibility,
  type AgentSession,
  type ProviderRuntime,
  type SavedSession,
  type StartOptions,
  type SwitchedModel,
  type TurnOptions,
} from './runtime-loader.js'
import { existsSync, lstatSync } from 'node:fs'
import {
  createChatFolder,
  isBorrowedChatFolder,
  isChatFolder,
  removeEmptyChatFolder,
} from './chat-folder.js'
import { chatFoldersRoot } from './product-paths.js'
import { rm } from 'node:fs/promises'
import { AsyncLocalStorage } from 'node:async_hooks'
import os from 'node:os'
import path from 'node:path'
import { checkoutsFolder, dataFolder } from '@harness/proc/data-folder'
import {
  restorePreview,
  checkoutVersion,
  changedSinceRestore,
  filesRestored,
  patchSince,
  restoreSnapshot,
  type Snapshot,
  takeSnapshot,
  releaseCheckpoints,
  retainCheckpoints,
  NotARepositoryForCheckpoint,
  checkpointRepository,
  RestoreSnapshotError,
} from './checkpoint.js'
import {
  accountForNewThread,
  DEFAULT_ACCOUNTS_ONLY,
  existingAccountHome,
  sourceAccount,
  threadAccountHome,
  type AccountDirectory,
} from './account-directory.js'
import { accountNames, DEFAULT_LABEL } from './account-names.js'
import { accountPool } from './account-pool.js'
import { accountRead, type AccountIdentity } from './account-identity.js'
import { checkpointLabel } from './slice-code-units.js'
import {
  checkoutFiles,
  ChatShell,
  ranBehind,
  RECOVERY_CHECKPOINT_LABEL,
  WrittenPaths,
} from './restore-scope.js'
import { canonicalCheckoutRoot, CheckoutAccess } from './checkout-access.js'
import { checkoutOwner, inCheckoutBeingRemoved } from './checkout-owner.js'
import {
  ProviderControls,
  type CommandInventory,
  type McpInventory,
  type ProviderControlsOptions,
} from './provider-controls.js'
import { ModelListCache } from './model-list-cache.js'
import { listPrice } from './model-prices.js'
import {
  PROVIDER_CAPABILITIES,
  PROVIDER_NAMES,
  type ProviderControlCapabilities,
} from './provider-capabilities.js'
import { assertProviderOffered } from './provider-edition.js'
import {
  contextForLaunch,
  providerContextControl,
  validateContextSettings,
} from './provider-context.js'
import { runtimeForLaunch, validateRuntime } from './provider-runtimes.js'
import { currentBranch, switchWorkspaceBranch, workspaceChanges } from './workspace.js'
import { compactHistoryReplay, compactOrderedReplay } from './history-replay.js'
import { decodeHistoryCursor, type HistoryPage } from './history-page.js'
import { historyHas, readHistoryAfter, readHistoryItem, readHistoryPage } from './history-tail.js'
import { BackgroundLedger, type LostWork } from './background-ledger.js'
import { GoOnAfterCrash, type GoOnLimits } from './go-on-after-crash.js'
import {
  GO_ON_PROMPT,
  isProviderSessionMissing,
  lostTasksNotice,
  mapProviderSession,
  DESIGN_FOLLOW_UP_NOTICE,
  RESTORE_CONTEXT_NOTICE,
  StartupCleanupError,
  WENT_ON_LINE,
} from './provider-session.js'
import { handoverBudget, handoverPrompt } from './handover.js'
import { agentStartFailure } from './agent-start.js'
import { REPLY_STYLE_INSTRUCTIONS } from './reply-style.js'
import { REPLY_FIRST_INSTRUCTIONS } from './reply-first.js'
import { ABOUT_APP_INSTRUCTIONS } from './about-app.js'
import { VISUAL_FORMAT_INSTRUCTIONS } from './visual-format.js'
import { LimitResets, openInFreshFolder, sweepResetFolders } from './limit-reset.js'
import { LOCAL_SKILL_CAPABILITIES, listLocalSkills, mergeSkills } from './skill-inventory.js'
import { isDefaultSkillId, loadDefaultSkills, type DefaultSkills } from './default-skills.js'
import { hasDesignBrief } from './design-brief.js'
import type { ProviderAccountSnapshotKind, Store, StoredCheckpoint, StoredThread } from './store.js'
import {
  carryUncommittedChanges,
  createWorktree,
  checkoutState,
  type CheckoutState,
  ignoredCheckoutFiles,
  isLeftover,
  leftoverState,
  pruneWorktrees,
  removeWorktree,
  type Worktree,
  WorktreeDirty,
  restoreWorktree,
} from './worktree.js'
import { copyLocalFiles, dropLocalCopies } from './worktree-files.js'
import type {
  Account,
  AccountId,
  ApprovalDecision,
  ApprovalMode,
  BackgroundModelPreference,
  BackgroundModelSettings,
  BackgroundModelSource,
  ComputerUseStatus,
  CustomHarness,
  DiffDecision,
  DomainEvent,
  Item,
  McpCapabilities,
  McpServer,
  McpServerConfig,
  McpAudience,
  McpKey,
  SharedMcpServer,
  Model,
  PanicStopResult,
  ParamsOf,
  PlanMode,
  AccountContextSettings,
  AccountRuntimeSetting,
  ProviderContextSettings,
  ProviderContextSettingsMap,
  ProviderAccount,
  ProviderId,
  ProviderLimitSource,
  ProviderRuntimeSettings,
  QuestionSettings,
  ResultOf,
  QueuedTurn,
  SeenChange,
  SessionDiff,
  Skill,
  SkillCapabilities,
  SkillDiscoveryError,
  Thread,
  ThreadInboxStatus,
  ThreadLifecycle,
  ThreadSubagent,
  ThreadUntil,
  UsageReadIntent,
} from '@harness/contracts'
import {
  readSessionDiff,
  restoreRejectedFiles,
  restoreReversedFiles,
  reviewDiffFile,
  reviewDiffHunk,
  LostLettersError,
  reverseUnifiedDiff,
  StaleDiffSnapshotError,
  type RejectedFiles,
  type ReversedFile,
  UndoStoppedError,
} from './diff-review.js'
import { markSeen, readSeen, seenPatch } from './seen-changes.js'
import { McpConfigStore } from './mcp-config.js'
import {
  assertNotShared,
  isSharedMcpId,
  SharedMcpServers,
  type KeyVault,
} from './shared-servers.js'
import { OWN_BROWSER_SERVER_IDS } from './own-browser.js'
import { readCredential } from './credentials.js'
import { CustomHarnessStore } from './custom-harnesses.js'
import { findAgentSpec } from '@harness/adapter-acp/agents'
import { TerminalManager } from './terminal.js'
import { insideSkillFolder, installLocalSkill, sameSkillFolder } from './skill-install.js'
import {
  continuationPromptFromReplay,
  type EarlierChanges,
  projectHistoryItems,
  sideChatInstructionsFromReplay,
  type UnreadConversation,
} from './side-chat.js'
import {
  AGENT_TOOLS_SERVER_ID,
  AgentToolError,
  AgentToolsEndpoint,
  type AgentToolsCaller,
  type AgentToolsGrant,
  type AppToolsBroker,
  type BrowserToolsBroker,
  type FleetToolsBroker,
  type ScheduleToolsBroker,
  type StartThreadArgs,
} from './agent-tools-mcp.js'
import { ComputerUseBroker, type ApprovalClient } from './computer-use/broker.js'
import { BROWSER_TURN_SITE, BrowserTurnGrants } from './browser-turn-grant.js'
import { needsNoYes, pingWords, type Ping, type PingAnswer } from './pings.js'
import type { ComputerDriver } from './computer-use/driver.js'
import type { ComputerUseIndicator } from './computer-use/indicator.js'
import {
  CHECK_INSTRUCTIONS,
  namesAgentChoice,
  resolveAgentChoice,
  subagentInstructions,
  SubagentBroker,
  type AgentModelChoice,
  type SubagentAccountFailure,
  type SubagentCheckSpec,
  type SubagentChildSpec,
  type SubagentOutcome,
  type SubagentParent,
  type SubagentPlacement,
  type SubagentPlacementRequest,
  type SubagentCheckoutLeft,
  subagentName,
} from './subagent-broker.js'
import { AppAsks, type AppAsk } from './app-asks.js'
import { saveWork } from './run-keep.js'
import { runGitCommand } from './workspace-git.js'
import { SUBAGENT_LIMITS, subagentSlots } from './subagent-limits.js'
import { SCHEDULED_PREFIX } from './schedules.js'
import { formAnswers, typedText, withoutPlaces } from './typed-words.js'
import { readsOnlyBy, turnCheckTask } from './turn-check.js'
import { QUESTION_DEFAULTS, QuestionWait } from './question-wait.js'
import { endedByRestart, runUntilCheck, UntilRuns } from './until.js'
import {
  accountRoom,
  availableAgainAt,
  agentAccountRoom,
  noAccountText,
  pickHelperAccount,
  type AgentAccountRoom,
  type HelperAccount,
} from './subagent-account.js'
import {
  usageLimitsAnswer,
  type UsageLimitsAnswer,
  type UsageLimitsProvider,
} from './usage-limits.js'
import { IDLE_THREAD_RUNTIME_MS, idleThreadRuntimeLimit } from './runtime-retention.js'
import {
  cleanGeneratedCommitMessage,
  cleanGeneratedTitle,
  commitMessagePrompt,
  resolveBackgroundModel,
  resolveBackgroundModelFrom,
  runBackgroundCompletion,
  titlePrompt,
  type AvailableBackgroundModelSource,
  type BackgroundModelSourceLoader,
} from './background-model.js'
import { VoiceService, type VoiceTranscriber } from './voice.js'
import {
  RecordedDeltaBuffer,
  type ItemDeltaEvent,
  type RecordedDelta,
} from './recorded-delta-buffer.js'
import { StepTimes } from './step-times.js'
import { isDiskFull, isStorageFailure } from './sqlite.js'
import { NotSavedError, UnsavedEvents } from './unsaved-events.js'
import { LatestWrite } from './latest-write.js'
import { TaskEnds, type ReportedTask } from './task-ends.js'
import {
  affectsInboxProjection,
  applyInboxProjectionEvent,
  emptyInboxProjection,
  isEmptyInboxProjection,
  type InboxProjection,
} from './inbox-projection.js'
import {
  filesLeftOut,
  limitTurnDiff,
  MAX_TURN_DIFF_CHARS,
  tooLargeToUndo,
} from './turn-diff-limit.js'

type RecordedEventHandler = (
  threadId: string,
  event: DomainEvent,
  seq: number,
  serializedEvent?: string,
) => void

/** A sub-agent chat's event, with the chat that started it. */
type SubagentEventHandler = (
  threadId: string,
  parentThreadId: string,
  event: DomainEvent,
  seq: number,
  serializedEvent?: string,
) => void

/** The header value's credential reference in the reserved `tastecode` server. */
const AGENT_TOOLS_CREDENTIAL = 'tastecode-agent-tools'
/** Every prompt that finished sub-agents send by themselves has an id that starts so. */
const WAKE_PREFIX = 'subagents-done-'
/** The prompt of a chat that goes on by itself after a crash; apps/ui knows both prefixes. */
const WENT_ON_PREFIX = 'went-on-'
/** Whether nobody sent it: the transcript shows its text as a line, not as a message. */
const startsItself = (submissionId: string | undefined): boolean =>
  submissionId?.startsWith(WAKE_PREFIX) === true ||
  submissionId?.startsWith(WENT_ON_PREFIX) === true
/** On the row of a sub-agent that could not take less access while it worked. */
const SUBAGENT_ACCESS_LOWERED =
  'Stopped because the access of this chat was lowered. This agent cannot change it while it works.'

/** What a provider's sessions can do, before one runs. Loaded when first asked, as at start. */
const declaredCapabilities = async (provider: ProviderId) =>
  (await import('./providers.js')).declaredCapabilities(provider)

export type SimulatorAgentBridge = {
  readonly serverId: string
  readonly instructions: string
  mcpConfigForThread(threadId: string):
    | {
        readonly server: McpServerConfig
        readonly credentials: Record<string, string>
      }
    | undefined
  rebindThread(fromId: string, toThreadId: string): void
  onThreadClosed(threadId: string): void
}

/** The user's own browser for chats (own-browser.ts): its servers, and what to use it for. */
export type OwnBrowserBridge = {
  servers(): McpServerConfig[]
  instructions(): string | undefined
}

const SIDE_CHAT_RECONNECT_GRACE_MS = 15_000

type SideChatView = {
  connection?: object | undefined
  expiry?: ReturnType<typeof setTimeout>
  parent: string
  start: Promise<Thread>
  threadId?: string
  released: boolean
}

type HistoryEntry = { seq: number; event: DomainEvent }
type HistoryRead = { events: HistoryEntry[]; serializedEvents?: string | undefined }
/** What an agent that goes on from a chat is told of it. */
type Conversation = {
  entries: HistoryEntry[]
  /** Only for a chat too long to read whole: the row it began with, and what `entries` lack. */
  start?: number | undefined
  unread?: UnreadConversation | undefined
}

/** The most of a chat that is taken into memory at once, as it is stored: it takes about four times that. */
const WHOLE_HISTORY_BYTES = 64_000_000
/** The most of the user's older messages that goes along with the newest part of such a chat. */
const OLDER_MESSAGES_BYTES = 4_000_000
/** How far back a continued chat's first prompt follows chats that continued one another. */
const MAX_CONTINUED_CHATS = 8
/**
 * How long a handover waits for its engine to say how large the model's
 * context is. A lookup is a local call; one that hangs gets the default size
 * rather than holding the turn.
 */
const MODEL_WINDOW_WAIT_MS = 2_000
/**
 * How long a send right after launch waits for the provider's own sign-in
 * read when what was shown so far is the last launch's. A read that takes
 * longer lets the send through, as a failed read does.
 */
const LAUNCH_SIGN_IN_WAIT_MS = 20_000
/** Each file is one pathspec on the git command line, which Windows caps at 32k characters. */
const MAX_CHECKPOINT_TURN_DIFF_FILES = 200

export type LifecycleScheduleHint = 'later' | number | undefined

/** Push channel that owns a queued turn's events: the main thread stream or Side chat. */
type QueuedTurnChannel = 'main' | 'side'
type UserSubmission = {
  id: string
  text: string
  attachments: string[]
  createdAt: number
  queueId?: string
  /** Push channel chosen when a queued item was submitted. */
  channel?: QueuedTurnChannel
}
type QueuedTurnEntry = QueuedTurn & {
  options: TurnOptions
  clientSubmissionId?: string
  channel?: QueuedTurnChannel
  /**
   * The server saw this prompt come into this chat from this computer's proven window. Set
   * by the server only and kept in memory only: a prompt without it (from a phone, from
   * anywhere else, or reloaded from the database) takes back the chat's computer-use
   * permission when it starts or joins a turn. It goes away with the entry.
   */
  fromDesktop?: true
}
type QueueState = {
  resetAt?: number
  scheduled?: boolean
  items: QueuedTurn[]
  canSteer: boolean
  held: boolean
}
type PendingTurnStart = {
  /** Preparation may take seconds. An unrelated turn can start in that time. */
  dispatched?: true
  interruptedByBackground?: true
  acceptedAt: number
  submission?: UserSubmission
  /** The turn only plans, run this way; stamped on its turn.started. */
  plan?: PlanMode
  /** How many Stops the chat had been asked for when this turn's prompt was sent. */
  stopsBefore: number
}
class BackgroundTurnStarted extends Error {}
/** The agent of the prompt being prepared still has the old sign-in: the next try starts a new one. */
class SignInChanged extends Error {}

type QueueDrain = {
  queueId: string
  completedTurnId?: string
  ended: Ended
  /** A Stop came while the prompt was on its way: should it come back, it waits for the user. */
  stoppedBy?: StopCause
  /** The session its turn needed in place of the attached one, or why there is none. */
  replaced?: { entry: AttachedThreadRuntime } | { failed: string }
}
/** Something under way that others wait for: it ends once, however it goes. */
type Ended = { done: Promise<void>; end: () => void }
function untilEnded(): Ended {
  let end!: () => void
  const done = new Promise<void>((resolve) => (end = resolve))
  return { done, end }
}
/** What of a background task can change while it runs: a list that says the same is not told. */
const TASK_FIELDS = ['id', 'description', 'kind', 'command', 'itemId'] as const
/** The longest description the contract lets a background task carry (BackgroundTaskSchema). */
const TASK_DESCRIPTION_MAX = 2000
/** A background task's description within that bound: cut on a character boundary, with an ellipsis. */
function fitTaskDescription(text: string): string {
  if (text.length <= TASK_DESCRIPTION_MAX) return text
  let end = TASK_DESCRIPTION_MAX - 1
  // Never half of a surrogate pair.
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return `${text.slice(0, end)}…`
}
/** Whether an agent has begun to answer, or will not in this turn. */
const saysSomething = (event: DomainEvent): boolean =>
  event.type === 'item.delta' ||
  event.type === 'turn.completed' ||
  event.type === 'thread.error' ||
  event.type === 'approval.requested' ||
  event.type === 'user_input.requested' ||
  ((event.type === 'item.started' || event.type === 'item.completed') && event.item.role !== 'user')
/** Who asked a Stop, for the queue's log lines: client is a client's thread.interrupt (the
    window's Stop, or any other client). */
type StopCause = string
type TurnStartBarrier = {
  done: Promise<void>
  release: () => void
  /** Set while the agent is asked: fails the start, as a Stop gives up on its answer. */
  abandon?: (error: Error) => void
  /** The turn that agent had begun without answering, when it had. */
  abandonedTurnId?: string
  turnCompleted?: boolean
}
/** A folder's snapshot begun before the turn it is for, and where the checkout stood then. */
type EarlySnapshot = {
  repoPath: string
  mark: number
  taken: Promise<Snapshot>
  /** Git no longer reads the folder, however that went. */
  over: Promise<void>
  /** Until when it is the state the prompt was sent in; afterwards it is only confirmed faster. */
  goodUntil: number
}
/** A Stop's limit on how long it waits for the turn it is for to start. */
type OverdueStart = {
  /** Set once the limit has ended the agent: the end of its process. */
  stopped?: Promise<void>
  clear: () => void
}
/** How a prompt still on its way to its session hears a Stop; set once it starts listening. */
type PromptStopListener = { cancel?: (error: Error) => void; cancelled?: Promise<never> }
/** A turn Stop already ended for the user, while its agent has not reported its end yet. */
type SettlingStop = {
  turnId: string
  entry: AttachedThreadRuntime
  timer: ReturnType<typeof setTimeout>
  ended: Ended
  /** The agent accepted the Stop request. */
  confirmed?: boolean
  /** The agent started new work after that, and was asked to stop once more. */
  stoppedAgain?: boolean
  /** A held prompt the user sent meanwhile; it goes first once the agent has ended the turn. */
  sendFirst?: string
}
type BackgroundSourceEntry = {
  reading: Promise<AvailableBackgroundModelSource | undefined>
  /** Infinite while the read is in flight. */
  expiresAt: number
}
type OperationGeneration = {
  cancelled: boolean
  revision: number
  /** Aborted when the generation is cancelled, for a start that would otherwise run on. */
  stop: AbortController
}

/** Why a chat stays where it is after a Stop while its next agent started. */
const MOVE_STOPPED = 'The move was stopped.'

/** A cancelled operation keeps its token, even if another starts for the same key. */
class OperationGenerations {
  #current = new Map<string, OperationGeneration & { readers: number }>()

  async run<T>(
    key: string,
    operation: (generation: OperationGeneration) => Promise<T>,
  ): Promise<T> {
    let generation = this.#current.get(key)
    if (!generation) {
      generation = { cancelled: false, readers: 0, revision: 0, stop: new AbortController() }
      this.#current.set(key, generation)
    }
    generation.readers++
    try {
      return await operation(generation)
    } finally {
      if (--generation.readers === 0 && this.#current.get(key) === generation)
        this.#current.delete(key)
    }
  }

  /** Let observers distinguish an intervening Stop that need not cancel their work. */
  advance(key: string): void {
    const generation = this.#current.get(key)
    if (generation) generation.revision++
  }

  invalidate(key: string): void {
    const generation = this.#current.get(key)
    if (generation) {
      generation.cancelled = true
      this.#current.delete(key)
      generation.stop.abort()
    }
  }
}

type AttachedThreadRuntime = {
  thread: Thread
  session: AgentSession
  projectPath: string
  /** Its session can be opened again once this process is gone. */
  resumable: boolean
  /** Its chat goes on once this process is gone: in that session, or in a new one told of it. */
  replaceable: boolean
  discarded?: true
  worktree?: Worktree
}
/** One provider account's sign-in, limits, control process and model lists. */
type AccountScope = {
  controls: ProviderControls
  modelLists: ModelListCache
  /** The account each provider's model lists were read for, to notice a switch made outside the app. */
  modelListAccounts: Map<ProviderId, AccountIdentity>
  /** Absent for the default account. */
  accountId?: AccountId
}
const accountScopeKey = (provider: ProviderId, accountId: AccountId) =>
  `${provider}\u0000${accountId}`
const userTurnKey = (threadId: string, turnId: string) => JSON.stringify([threadId, turnId])

/** Whether two queue entries are the same prompt, as the server stored it. */
function sameQueuedPrompt(a: QueuedTurnEntry, b: QueuedTurnEntry): boolean {
  return (
    a.id === b.id &&
    a.clientSubmissionId === b.clientSubmissionId &&
    a.createdAt === b.createdAt &&
    a.text === b.text &&
    a.attachments.length === b.attachments.length &&
    a.attachments.every((attachment, index) => attachment === b.attachments[index])
  )
}

/** How long a message waits for the lists that say what the names picked in it are. */
const PICKED_LIST_MS = 2_500

/** TasteCode's own markers among a prompt's attachments: Creatify's, and Design mode's before it. */
const isModeMarker = (attachment: string): boolean =>
  isCreatifyAttachment(attachment) || isDesignBriefAttachment(attachment)
const composeInstructions = (instructions?: string): string =>
  instructions?.trim()
    ? `${REPLY_STYLE_INSTRUCTIONS}\n\n${instructions.trim()}`
    : REPLY_STYLE_INSTRUCTIONS
/**
 * The source an install, update or sign-in terminal works on, from its target:
 * `provider`, `provider:agent` or `update:provider`.
 */
export function providerTerminalSource(
  target: string,
): { provider: ProviderId; agent?: string | undefined } | undefined {
  const [first, ...rest] = target.split(':')
  const [provider, agent] = first === 'update' ? [rest.join(':'), ''] : [first, rest.join(':')]
  if (!provider || !Object.hasOwn(PROVIDER_CAPABILITIES, provider)) return undefined
  return agent ? { provider: provider as ProviderId, agent } : { provider: provider as ProviderId }
}

export function resolveWorkspacePath(workspacePath: string): string {
  if (workspacePath === '~') return os.homedir()
  if (workspacePath.startsWith('~/') || workspacePath.startsWith('~\\')) {
    return path.join(os.homedir(), workspacePath.slice(2))
  }
  return workspacePath
}

/** Why a chat cannot start or resume in a project folder that is no longer there. */
export function goneFolderMessage(folder: string): string {
  return `This chat's folder ${folder} is gone (moved or deleted). Put it back, or start a new chat in another project.`
}

/** Whether a file is in a folder, at any depth. */
function isInFolder(folder: string, file: string): boolean {
  const relative = path.relative(folder, file)
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

/** One key per file whichever way an agent named it; Windows paths ignore case. */
function checkoutPathKey(folder: string, file: string): string {
  const resolved = path.resolve(folder, file)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** A folder of the repository that holds a chat's checkpoints. */
function checkpointFolder(entry: { projectPath: string; worktreePath?: string }): string {
  return entry.worktreePath && existsSync(entry.worktreePath)
    ? entry.worktreePath
    : resolveWorkspacePath(entry.projectPath)
}

/**
 * The private checkout a chat's stored folder belongs to.
 *
 * A nested project's chat stores a folder inside its checkout, but git reports
 * on and removes a worktree only by its root. Deleting that folder leaves the
 * checkout, and any uncommitted work in it, behind, so the root is still the
 * answer. Only a linked worktree (a `.git` file) counts: once the whole
 * checkout is gone, the walk up can reach an unrelated repository above the
 * worktree directory.
 */
function privateCheckoutPath(worktreePath: string): string {
  const root = canonicalCheckoutRoot(worktreePath)
  // The entry itself: a `.git` that is a link is no worktree's, wherever it leads.
  const marker = lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })
  return marker?.isFile() ? root : worktreePath
}

/** Where a chat moves to; what is absent stays the chat's own or the provider's default. */
type MoveTarget = {
  provider: ProviderId
  agent?: string | undefined
  accountId?: AccountId | undefined
  model?: string | undefined
  serviceTier?: string | undefined
  effort?: string | undefined
  approval?: ApprovalMode | undefined
}

/** Whether a move changes nothing but the account. */
const sameAgent = (thread: StoredThread, target: MoveTarget): boolean =>
  thread.provider === target.provider && thread.agent === target.agent

const projectTerminalKey = (projectPath: string): string => `project:${projectPath}`

/** Limits read for another account say whose they are. */
function withAccount(source: ProviderLimitSource, scope: AccountScope): ProviderLimitSource {
  return scope.accountId === undefined ? source : { ...source, accountId: scope.accountId }
}

/** A chat's thread names the account it is pinned to; the default account is left out. */
function onAccount(thread: Thread, accountId: string | undefined): Thread {
  return accountId === undefined || accountId === DEFAULT_ACCOUNT_ID
    ? thread
    : { ...thread, accountId }
}

/** A user's MCP server may not take the id TasteCode's agent tools use. */
function assertUserMcpServerId(id: string): void {
  if (id === AGENT_TOOLS_SERVER_ID) {
    throw new Error(`"${AGENT_TOOLS_SERVER_ID}" is reserved for ${PRODUCT_NAME}'s own agent tools.`)
  }
}

/**
 * A server name a provider's own MCP command (`codex mcp logout <name>`,
 * `claude mcp remove <name>`) gets as an argument. One that starts with "-"
 * would be read as an option of that command instead.
 */
function assertMcpServerArgument(id: string): void {
  if (id.startsWith('-')) throw new Error(`"${id}" is not an MCP server name.`)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => {}
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      }),
    ])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

const PANIC_STOP_TIMEOUT_MS = 5_000
/**
 * How long a stopped turn's agent may take to report the turn's end before its process
 * is ended. Longer than an adapter's own stop deadline (Claude's is 10 s), which then
 * decides first.
 */
const STOP_SETTLE_TIMEOUT_MS = 12_000
/** So many times longer beside background work: the user did not stop that, and it would end
    with the process. An adapter's own deadline is longer then, too. */
const STOP_SETTLE_WITH_BACKGROUND = 2.5
/** How long after a chat's start its first prompt still counts as the one it was started for. */
const FIRST_PROMPT_FOLLOWS_MS = 10_000
/** How long a new chat's title waits for its agent to say something. */
const TITLE_WAITS_MS = 30_000
const IDLE_RUNTIME_PRUNE_RETRY_MS = 30_000
/** How long after hearing that the disk is full the user hears it again. */
const DISK_FULL_AGAIN_MS = 10 * 60_000
/** When a waiting prompt goes on that a full disk kept in the queue. */
const QUEUE_RETRY_MS = 5_000
/** How long a failed sub-agent waits for its account's sign-in check before it just fails. */
const SUBAGENT_ACCOUNT_CHECK_MS = 15_000

/** The promise's answer, or a rejection once `ms` pass without one. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms)
    timer.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
const UNSUPPORTED_MCP_CAPABILITIES: McpCapabilities = {
  inventory: false,
  add: false,
  update: false,
  remove: false,
  reload: false,
  startOAuth: false,
  cancelOAuth: false,
}
/** A provider without a skill inventory of its own lists none. */
const NO_SKILL_CAPABILITIES: SkillCapabilities = {
  inventory: false,
  configure: false,
  install: false,
}
/** TasteCode-managed project servers only: no vendor inventory, no OAuth. */
const PROJECT_MCP_MANAGEMENT_CAPABILITIES: McpCapabilities = {
  inventory: false,
  add: true,
  update: true,
  remove: true,
  reload: false,
  startOAuth: false,
  cancelOAuth: false,
}
const MAX_SIDEBAR_STATUS_CHANGES = 2_048
const BACKGROUND_SOURCE_TTL_MS = 60_000
/** Background model sources in source order; custom harnesses follow them. */
const BACKGROUND_PROVIDERS = [
  ['claude-code', 'Claude Code'],
  ['codex', 'Codex'],
  ['grok', 'Grok'],
] as const
const EMPTY_QUEUE_CACHE_LIMIT = 128

/**
 * At most this much of a chat's undone files (their bytes before and after) is kept for Put
 * back until its next turn; past it the oldest undo goes first. Each undo is also capped
 * (diff-review.ts), so a chat's newest undo is always kept.
 */
export const REVIEW_UNDO_LIMITS = { bytesPerChat: 64 * 1024 * 1024 }

const undoBytes = (rejected: RejectedFiles) =>
  rejected.files.reduce((sum, one) => sum + (one.before?.length ?? 0) + (one.after?.length ?? 0), 0)

/** What empties a chat's conversation in the agents that have it. Not every one reports it. */
const CLEARS_CHAT = /^\s*\/(?:clear|new|reset)(?:\s|$)/i

/**
 * Owns every live agent session.
 *
 * Sessions are independent: each has its own adapter and child process, and a
 * turn running in one does not block another. The only thing they share is
 * this map and the store.
 *
 * Every event is written to the log before it is broadcast. That ordering
 * matters — a client that reconnects mid-turn replays from the log, and an
 * event that went out but was never recorded would be one the client can never
 * get back.
 */
export class Orchestrator {
  #threads = new Map<string, AttachedThreadRuntime>()
  #runtimeThreadIdsByProject = new Map<ProviderId, Map<string, Set<string>>>()
  #runtimeRecency = new Map<string, number>()
  #idleRuntimeTimer: ReturnType<typeof setTimeout> | undefined
  #idleRuntimeTimerExpiresAt: number | undefined
  #idleRuntimePruneScheduled = false
  #idleRuntimeEligible = new Set<string>()
  /** Runtimes that started before their project's MCP servers changed, released once idle. */
  #mcpStaleRuntimes = new Map<string, AgentSession>()
  #staleSignIns = new WeakSet<AgentSession>()
  /**
   * Runtimes whose agent still runs work a turn started in the background and starts a
   * turn of its own when it ends. Releasing one would end that work and lose the turn.
   */
  #backgroundWorkThreads = new Set<string>()
  /**
   * What each chat goes on with outside its turn, and the work whose completion its next prompt
   * can no longer expect, across runtime replacements and restarts.
   */
  #background: BackgroundLedger
  #backgroundWrite: LatestWrite<string>
  /**
   * Requests an agent's runtime waits on the user for, by thread. A background agent can ask
   * after its turn ended; releasing the runtime would leave a card nothing can answer.
   */
  #openRequests = new Map<string, Set<string>>()
  #runtimeOperationCounts = new Map<string, number>()
  /**
   * MCP sign-ins that keep a runtime alive, per thread. `early` holds results
   * that arrived before their start reply so that reply does not re-add them.
   */
  #mcpOAuthThreads = new Map<
    string,
    { starting: number; logins: Map<string, string>; early: Set<string> }
  >()
  /** Approval mode selected for each attached or pending-resume thread; not persisted. */
  #threadApprovals = new Map<string, ApprovalMode>()
  #approvalChanges = new Map<string, Promise<void>>()
  /** First prompts of chats left for their provider to name, until named. */
  #providerNamePrompts = new Map<string, string>()
  /**
   * Chats whose newest user prompt went to their provider as more than the
   * user's words: the Design follow-up notice, a handover, earlier context.
   */
  #wrappedPrompts = new Set<string>()
  /** What the person wants every agent to hold to; without it agents are told nothing. */
  #memories: Pick<MemoryBook, 'on' | 'of' | 'save'> | undefined
  /** The turn whose message carried that list to a chat's agent, until the turn ends. */
  #memoryTurns = new Map<
    string,
    { turnId: string; mark: string; answered?: true; steered?: true }
  >()
  #sideThreads = new Map<string, string>()
  #sideParents = new Map<string, string>()
  #sideViews = new Map<string, SideChatView>()
  #startingSideThreads = new Map<string, Promise<Thread>>()
  #discardedSideThreads = new Map<string, symbol>()
  /** Sub-agent chats this process runs, and the chat that started each. */
  #subagentParents = new Map<string, string>()
  /**
   * What the user wrote last in each chat, without what it quotes: it may ask for a sub-agent on
   * another provider. `typed` has every message of the turn that they typed themselves, which a
   * schedule's prompt is not: a webhook's text can be a part of that.
   */
  #latestUserPrompts = new Map<string, { text: string; typed: readonly string[] }>()
  #onSubagentEvent: SubagentEventHandler
  #subagents: SubagentBroker
  /** The chats that work until a command passes. */
  #until: UntilRuns
  #untilWrite: LatestWrite<Array<{ threadId: string; command: string }>>
  /** The app's prompts towards a command that were stopped before their turn had begun. */
  #takenBack = new Set<string>()
  /** The chats whose newest prompt asked for a plan only. */
  #planAsked = new Set<string>()
  /** Turns in a row that finished sub-agents started in a chat, since the user last wrote. */
  #wakesInARow = new Map<string, number>()
  /** The chats that go on by themselves because the server before this one crashed. */
  #afterCrash: GoOnAfterCrash
  /** The prompt with which each of them goes on now, until its turn runs. */
  #goingOn = new Map<string, string>()
  /** Reads what happened in a chat outside the app, as a prompt from a window has it read. */
  #loadBeforeGoingOn: (threadId: string) => Promise<void> = async () => {}
  /** Sub-agents' own checkouts being saved and removed. */
  #settlingCheckouts = new Map<string, Promise<SubagentCheckoutLeft>>()
  /** What the app itself asks in a chat, about something that outlives the turn. */
  #appAsks = new AppAsks((threadId, event) => {
    if (this.#store.thread(threadId)) this.#record(threadId, event)
  })
  /** TasteCode's agent tools; absent when this orchestrator serves none. */
  #agentTools: AgentToolsEndpoint | undefined
  /** Optional local iOS/Android simulator MCP bridge. */
  #simulatorAgent: SimulatorAgentBridge | undefined
  #ownBrowser: OwnBrowserBridge | undefined
  /** Computer use: its setting, each chat's permission, who controls the computer, Stop. */
  #computerUse: ComputerUseBroker
  /** Each parent chat's token for the agent tools, kept while it exists. */
  #agentToolGrants = new Map<string, AgentToolsGrant>()
  /** Chats started `confined`: they never get the app's own tools, a later resume included. */
  #confinedThreads = new Set<string>()
  #activeTurns = new Set<string>()
  #activeTurnIds = new Map<string, string>()
  /** One Browser card per turn and site (browser-turn-grant.ts). */
  readonly #browserGrants = new BrowserTurnGrants()
  /** Browser asks the turn's grant answered: their own resolved events are not recorded. */
  readonly #grantedAsks = new Set<string>()
  /** Questions the person has not answered: told to go on when the chat's time for one is up. */
  readonly #questions = new QuestionWait({
    settings: (threadId) => this.#questionSettings(threadId),
    answer: (threadId, requestId, answers, by) => {
      // Nobody is there to see what the agent does to the computer next. Turned off, the person
      // is at the window and said so.
      if (by === 'wait') this.respondToUserInput(threadId, requestId, answers)
      else this.#get(threadId).session.respondToUserInput?.(requestId, answers)
    },
    log: (line) => this.#onLog(line),
  })
  /** The turn of each chat that only plans, while it runs (set by #commitRecord). */
  #planTurnIds = new Map<string, string>()
  /**
   * For each chat's active turn, how many Stops had been asked for when its prompt was sent.
   * A Stop ends only a turn whose prompt came before it.
   */
  #activeTurnStopsBefore = new Map<string, number>()
  #serverOwnedUserTurns = new Set<string>()
  #suppressedUserItems = new Map<string, Set<string>>()
  #inFlightSubmissionIds = new Map<string, Set<string>>()
  /** Prompts on their way to each thread that have not started or queued yet. */
  #incomingSubmissions = new Map<string, Set<Promise<unknown>>>()
  #startingTurns = new Set<string>()
  /** Each chat's last turn the user stopped, until its next turn starts. */
  #userStoppedTurns = new Map<string, string>()
  /** The checkpoint each chat's latest turn started from, for agents that report no turn diff. */
  #turnStartSnapshots = new Map<string, { repoPath: string; commit: string }>()
  /** Restore points begun beside the start of the agent whose turn they are for. */
  #earlySnapshots = new Map<string, EarlySnapshot>()
  /** The chat whose agent was brought back for a prompt that has not come yet (`prepareThread`). */
  #preparedThread: string | undefined
  /** The git runs behind those and behind `prepareThread`, which end with the server. */
  #readingAhead = new Set<Promise<void>>()
  #snapshotsAhead = new AbortController()
  /**
   * The files each chat's running turn reported changing, as the agent named them, by the item
   * that reported each: an edit that then failed or was refused leaves the list again.
   */
  #turnWrittenPaths = new Map<string, Map<string, string>>()
  /** Where each chat's shell stands, for the relative names its commands write. */
  #chatShells = new Map<string, ChatShell>()
  /** The files each chat's last finished turn reported changing. */
  #lastTurnWrittenPaths = new Map<string, ReadonlyMap<string, string>>()
  /** The chats whose running turn has changed a file in the checkout it works in. */
  #changedCheckout = new Set<string>()
  /** Turn diffs being built from a checkpoint, per chat. */
  #turnDiffBuilds = new Map<string, Promise<void>>()
  /** Chats resuming their provider session for a prompt the user just sent. */
  #resumingForPrompt = new Set<string>()
  /** When a prompt that had to wait for its chat's resume was sent, until its turn starts. */
  #resumedPromptSentAt = new Map<string, number>()
  #turnStartBarriers = new Map<string, TurnStartBarrier>()
  #pendingTurnStarts = new Map<string, PendingTurnStart>()
  #acceptedTurnStarts = new Map<string, Map<string, PendingTurnStart>>()
  /**
   * Turns a Stop ended for the user before their agent confirmed it. The agent is still
   * busy with them: prompts sent meanwhile wait in the queue, and the turn's late events
   * are not recorded.
   */
  #settlingStops = new Map<string, SettlingStop>()
  /** Chats whose next prompt waits for such an agent (`#onceStopped`); what is queued follows it. */
  #promptsAfterStop = new Set<string>()
  readonly #stopSettleMs: number
  #restoringThreads = new Map<string, Promise<void>>()
  #reviewingDiffs = new Set<string>()
  /**
   * Per chat, the review action (Keep, Undo, Put back) running or started last, and the Keep
   * running or started last. A Keep waits for what runs before it and an Undo or Put back for a
   * running Keep, so no answer lists a file as it was before another action's write.
   */
  #reviewRuns = new Map<string, Promise<unknown>>()
  #keepRuns = new Map<string, Promise<unknown>>()
  /** Chat -> what each reject in Changes took out, by its undo token, until the next turn. */
  #reviewUndos = new Map<string, Map<string, RejectedFiles>>()
  /** Chat -> what the Undo of its newest changes took out, by its token, until the next turn. */
  #turnUndos = new Map<
    string,
    { token: string; turnId: string; diff: string; files: ReversedFile[] }
  >()
  #queuedTurns = new Map<string, QueuedTurnEntry[]>()
  /** Chat -> ids of the engine's own sub-agents that run now (see #noteEngineSubagent). */
  #engineSubagents = new Map<string, Map<string, ThreadSubagent>>()
  #emptyQueuedTurns = new Set<string>()
  #drainingQueues = new Map<string, QueueDrain>()
  /**
   * Chats whose queued prompts a Stop holds: they wait for the user instead of going out when
   * the stopped turn ends. The user's next prompt, or sending a held one, lets them go. So do
   * those a restart left waiting, once an access mode change has attached the chat's agent.
   */
  #heldQueues = new Set<string>()
  /**
   * The same from before this server started. Every queue waits for the user after a restart; this
   * tells the ones that did already, which a chat going on by itself must not let go.
   */
  #heldBefore = new Set<string>()
  /**
   * Never retry a refused prompt just because another message arrived, or the server started
   * again: the chat goes on around it.
   */
  #refusedPrompts = new Map<string, Set<string>>()
  #resumingThreads = new Map<string, Promise<void>>()
  /** The runtime generation each resume started in; a Stop moves the thread past it. */
  #resumeGenerations = new Map<string, OperationGeneration>()
  /** Prompts waiting on a resume, rejected at once by a Stop. */
  #resumeCancels = new Map<string, Array<(error: Error) => void>>()
  /** What waits for a chat's agent to say something (`#untilAnswering`). */
  #untilAnswered = new Map<string, Set<() => void>>()
  /** In-flight prompts and held queues that a Stop while resuming must cancel. */
  #resumeStops = new OperationGenerations()
  /** The Stops a prompt on its way had seen when it was sent. */
  #submissionStops = new AsyncLocalStorage<{
    threadId: string
    stops: OperationGeneration
    stopRequests: number
    /** The chat's Stop count when the prompt was sent; `stops` counts only while it runs. */
    stopCount: number
  }>()
  /** How many Stops each chat has been asked for, for as long as the chat exists. */
  #stopCounts = new Map<string, number>()
  /** Chats whose provider session is being replaced; nothing may start a turn meanwhile. */
  #changingProvider = new Set<string>()
  /** Those of them whose next agent may still be starting, for a Stop to call that off. */
  #moveStarts = new Map<string, AbortController>()
  /**
   * The moves to another account of the same agent under way: why one failed, or undefined. A
   * prompt sent meanwhile waits for it, and the queue goes on after it.
   */
  #accountMoves = new Map<
    string,
    { to: AccountId | undefined; done: Promise<string | undefined> }
  >()
  /** Chats that leave without waiting for their agent's helpers, or for its start: the user
      said now. */
  #leavesHelpers = new Set<string>()
  #onAccountPick: (threadId: string, moved: boolean) => void
  /** The commands an agent last listed in a project, by `provider:agent@project`. */
  #agentCommands = new Map<string, CommandInventory['commands']>()
  /** What the last sign-in check of an agent said, by `provider:agent`. */
  #agentsSignedIn = new Map<string, boolean>()
  /**
   * The turn that carried a chat's handover, until it ends. An engine that
   * runs a process per turn accepts the prompt before it reads it, so a turn
   * that ends without any answer may never have delivered the handover.
   */
  #handoverTurns = new Map<string, { turnId: string; answered: boolean; carried?: true }>()
  /**
   * Chats whose session carries on a saved provider session, until their
   * first turn there starts. That turn is watched as `carried` in
   * `#handoverTurns`: a provider may refuse what another account saved.
   */
  #carriedThreads = new Set<string>()
  /** Chats whose carried session failed its first turn; the next turn replaces it. */
  #failedCarries = new Set<string>()
  #panicGeneration = 0
  #panicStopping = false
  #panicStop: Promise<PanicStopResult> | undefined
  #checkoutAccess = new CheckoutAccess()
  #stoppingSessions = new Map<string, AgentSession>()
  #runtimeStops = new Map<string, Promise<void>>()
  #runtimeGenerations = new OperationGenerations()
  #disposeGeneration = 0
  #projectGenerations = new OperationGenerations()
  #store: Store
  #recordedDeltas: RecordedDeltaBuffer
  /** Events whose row could not be written yet, as on a full disk. */
  #unsavedEvents: UnsavedEvents
  #onDiskFull: () => void
  /** When the user was last told that the disk is full. */
  #toldDiskFullAt: number | undefined
  /** The latest patch recorded for each running turn. */
  #recordedTurnDiffs = new Map<string, { turnId: string; diff: string }>()
  readonly #stepTimes = new StepTimes()
  #worktreeRoot: string
  /** Where limit-reset terminals run; absent, beside the database (read when one opens). */
  readonly #attachmentPath: (file: string) => string
  #limitResetRoot: string | undefined
  readonly #wholeHistoryBytes: number
  readonly #defaultSkillsRoot: string | undefined
  #defaultSkills: DefaultSkills | undefined
  #onEvent: RecordedEventHandler
  #onSideEvent: RecordedEventHandler
  #onQueue: (threadId: string, state: QueueState) => void
  #onBackgroundTasks: (tasks: BackgroundTask[], ended: EndedBackgroundTask[]) => void
  #onChatRow: () => void
  /** The chats that change files in the same checkout as this one right now, by chat. */
  #writingBeside = new Map<string, readonly string[]>()
  /** Each chat's background work a user can see and stop, by chat, in the order it started. */
  #backgroundTaskLists = new Map<string, BackgroundTask[]>()
  readonly #taskEnds: TaskEnds
  readonly #taskEndsWrite: LatestWrite<string>
  #onLog: (line: string) => void
  #onLogin: (
    provider: ProviderId,
    result: { loginId: string | null; success: boolean; error: string | null },
    accountId?: AccountId,
  ) => void
  #onMcpOAuth: (
    provider: ProviderId,
    projectPath: string,
    result: { serverId: string; loginId: string; success: boolean; error: string | null },
    accountId?: AccountId,
  ) => void
  #onMcpChanged: (provider: ProviderId, projectPath: string, accountId?: AccountId) => void
  #onSkillsChanged: (provider: ProviderId, projectPath: string, accountId?: AccountId) => void
  #onCommandsChanged: (provider: ProviderId, projectPath: string) => void
  #onUsageChanged: (provider: ProviderId, accountId?: AccountId) => void
  #onLimitsChanged: (source: ProviderLimitSource) => void
  #onModelsChanged: (provider: ProviderId, agent: string | undefined, accountId?: AccountId) => void
  #onModelSwitched: (threadId: string, model: string) => void
  #ping: ((threadId: string, ping: Ping) => Promise<PingAnswer>) | undefined
  #onLifecycle: (threadId: string, lifecycle: ThreadLifecycle) => void
  #onLifecycleScheduleChanged: (hint?: LifecycleScheduleHint) => void
  #inboxProjections = new Map<string, InboxProjection>()
  #inboxProjectionsLoaded = false
  #staleInboxProjectionThreads = new Set<string>()
  #sidebarStatusRevision = 0
  #sidebarStatusChanges: Array<{ revision: number; threadId: string }> = []
  #mcpConfig: McpConfigStore
  #sharedMcp: SharedMcpServers
  /** The servers for every project a chat's agent started without, until the chat was told. */
  #startedWithout = new Map<string, { line: string; told: boolean }>()
  /**
   * Servers removed here, by provider and project, that a running chat may still hold until
   * it resumes (`listMcpServers`). Kept only while some chat still reports one.
   */
  #removedMcp = new Map<string, Set<string>>()
  #customHarnesses: CustomHarnessStore
  /** Keyed by source id. */
  #backgroundSources = new Map<string, BackgroundSourceEntry>()
  #backgroundSourcesRevision = 0
  #readCredential: (reference: string) => string
  #voice: VoiceService
  #terminals: TerminalManager
  #endDesktopTerminals: (folder: string) => Promise<void>
  /**
   * How a provider is turned into a running session. Injectable so the
   * concurrency behaviour can be tested without spawning real agents — the
   * property worth protecting is that sessions do not block or cross-wire each
   * other, and that is about this class, not about any vendor.
   */
  #runtimeFor: (
    provider: ProviderId,
    onLog: (line: string) => void,
    accountHome?: string,
  ) => ProviderRuntime
  #folderExists: (folder: string) => boolean
  /** Which folder each provider account runs in. */
  #accounts: AccountDirectory
  #maxIdleThreadRuntimes: number
  #idleThreadRuntimeMs: number
  #controls: ProviderControls
  #modelLists: ModelListCache
  #providerBinary: ((provider: ProviderId) => Promise<string | undefined>) | undefined
  /** The account each provider's model lists were read for, to notice a switch made outside the app. */
  #modelListAccounts = new Map<ProviderId, AccountIdentity>()
  /** The default account's controls and model lists. */
  #defaultScope: AccountScope
  /** Other accounts' controls and model lists, by provider and account, made when first used. */
  #accountScopes = new Map<string, AccountScope>()
  /** What every account's controls share with the default account's. */
  #scopeOptions: Pick<
    ProviderControlsOptions,
    'controlIdleMs' | 'beforeLimitRead' | 'services' | 'createCodex'
  >
  /** Install, update and sign-in terminals, by terminal id, and the source they change. */
  #providerTerminals = new Map<
    string,
    { provider: ProviderId; agent?: string | undefined; accountId?: AccountId }
  >()
  /** Open limit-reset terminals, one per account (limit-reset.ts). */
  #limitResets = new LimitResets((line) => this.#onLog(line))

  constructor(
    store: Store,
    handlers: {
      onEvent: RecordedEventHandler
      onSideEvent?: RecordedEventHandler
      /** Events of sub-agent chats, which stay off the chat stream. */
      onSubagentEvent?: SubagentEventHandler
      /** Serve TasteCode's agent tools to chats on providers that take them. */
      agentTools?: boolean
      /** Ends the desktop app's own terminals in a folder that is about to be deleted. */
      endDesktopTerminals?: (folder: string) => Promise<void>
      /** Runs agent browser commands; without it the browser tools are not offered. */
      browserTools?: BrowserToolsBroker
      /** Reads and changes the app's look settings in a window; without it the app tools are not offered. */
      appTools?: AppToolsBroker
      /** Calls a chat's person; without it agents have no ping. */
      ping?: (threadId: string, ping: Ping) => Promise<PingAnswer>
      /** This computer's screen and input; without it computer use is not available. */
      computerDriver?: ComputerDriver
      /** What an agent is told when there is no driver; a general line when absent. */
      computerUseUnavailable?: string
      /** The desktop's pill and stop key; without it no computer action runs. */
      computerIndicator?: ComputerUseIndicator
      /** Computer use was turned on or off, or a chat began or ended controlling the computer. */
      onComputerUseChanged?: (status: ComputerUseStatus) => void
      onQueue?: (threadId: string, state: QueueState) => void
      /** What a chat works towards changed (`setUntil`); null once it ended. */
      onUntil?: (threadId: string, until: ThreadUntil | null) => void
      /** How the command a chat works towards runs; tests give their own. */
      runUntilCheck?: typeof runUntilCheck
      /** A chat's background work that still runs changed: every chat's, oldest first. */
      /** What runs now, and what ended with this or has more known of its end. */
      onBackgroundTasks?: (tasks: BackgroundTask[], ended: EndedBackgroundTask[]) => void
      /**
       * A chat's row in the list says something new that no event of the chat carries: what it
       * goes on with in the background, what was lost, who writes beside it.
       */
      onChatRow?: () => void
      /** A chat cannot be saved because the disk is full; told again only after a while. */
      onDiskFull?: () => void
      onLog: (line: string) => void
      /** `accountId` is absent for the default account. */
      onLogin: (
        provider: ProviderId,
        result: { loginId: string | null; success: boolean; error: string | null },
        accountId?: AccountId,
      ) => void
      /** `accountId` is absent for the default account. */
      onMcpOAuth?: (
        provider: ProviderId,
        projectPath: string,
        result: { serverId: string; loginId: string; success: boolean; error: string | null },
        accountId?: AccountId,
      ) => void
      /**
       * `accountId` names the one account whose list changed; absent, every
       * account's list for the project may have (the project's own files are
       * every account's, and the default account's watch cannot tell them apart).
       */
      onMcpChanged?: (provider: ProviderId, projectPath: string, accountId?: AccountId) => void
      onSkillsChanged?: (provider: ProviderId, projectPath: string, accountId?: AccountId) => void
      onCommandsChanged?: (provider: ProviderId, projectPath: string) => void
      /** `accountId` is absent for the default account. */
      onUsageChanged?: (provider: ProviderId, accountId?: AccountId) => void
      /** A provider's held plan limits changed, for example from a live session. */
      onLimitsChanged?: (source: ProviderLimitSource) => void
      /** A source's model list changed after `models.list` answered; `accountId` absent for default. */
      onModelsChanged?: (
        provider: ProviderId,
        agent: string | undefined,
        accountId?: AccountId,
      ) => void
      /** An agent moved a chat to another model of its list by itself. */
      onModelSwitched?: (threadId: string, model: string) => void
      /** The account picked for a chat during its turn changed; `moved`: the chat runs on it now. */
      onAccountPick?: (threadId: string, moved: boolean) => void
      onLifecycle?: (threadId: string, lifecycle: ThreadLifecycle) => void
      onLifecycleScheduleChanged?: (hint?: LifecycleScheduleHint) => void
      mcpConfig?: McpConfigStore
      simulatorAgent?: SimulatorAgentBridge
      /** Absent where the user's browser is not on this computer. */
      ownBrowser?: OwnBrowserBridge
      customHarnesses?: CustomHarnessStore
      readCredential?: (reference: string) => string
      /** Where the keys of the servers for every project are kept; absent, the system's key store. */
      sharedMcpKeys?: KeyVault
      voiceTranscriber?: VoiceTranscriber
      onTerminalOutput?: (terminalId: string, data: string, outputOffset: number) => void
      onTerminalClosing?: (terminalId: string) => void
      onTerminalExit?: (terminalId: string, exitCode: number | null) => void
      /** `accountHome` is the folder of the provider account the sessions run as; absent, default. */
      runtimeFor?: (
        provider: ProviderId,
        onLog: (line: string) => void,
        accountHome?: string,
      ) => ProviderRuntime
      /**
       * Whether a chat's project folder is still there before an agent starts
       * in it. Defaults to the file system with the real runtimes; with
       * `runtimeFor` (runtimes that run nowhere) every folder counts as there.
       */
      folderExists?: (folder: string) => boolean
      /** The provider accounts chats can run as. Without it, every provider has its default only. */
      accounts?: AccountDirectory
      /** The schedules of a chat's project, for its agent; without it agents get no tool for them. */
      scheduleTools?: ScheduleToolsBroker
      /** What the person wants remembered: agents are told it, and keep what the person says. */
      memories?: Pick<MemoryBook, 'on' | 'of' | 'save'>
      /** The user's paired devices, for a chat's agent; without it agents get no tool for them. */
      fleetTools?: FleetToolsBroker
      /** Test override for the memory-scaled number of sub-agents that work at once. */
      subagentSlots?: number
      /** Test override for the hardware-scaled warm idle runtime limit. */
      maxIdleThreadRuntimes?: number
      /** Test override for the shared idle runtime expiry window. */
      idleThreadRuntimeMs?: number
      /** Test override for releasing one-shot Codex control processes. */
      controlIdleMs?: number
      /** Test override for how long a stopped turn's agent may take to report its end. */
      stopSettleMs?: number
      /** Test override for when and how often chats go on by themselves after a crash. */
      goOnLimits?: Partial<GoOnLimits>
      /** Waited on before an uncached limit read; the server holds it while a turn streams. */
      beforeLimitRead?: () => Promise<void>
      /** Test override for the provider services behind settings and inventories. */
      providerServices?: ProviderControlsOptions['services']
      /** Test override for the Codex control process behind its settings and inventories. */
      createCodex?: ProviderControlsOptions['createCodex']
      /** Names the binary a provider's own model lists come from (path and version). */
      providerBinary?: (provider: ProviderId) => Promise<string | undefined>
      /** Whether a provider's own CLI is on this computer, without starting it; absent: it is. */
      providerInstalled?: (provider: ProviderId) => Promise<boolean>

      /** Where a file a queued message names is now; absent, where the message says. */
      attachmentPath?: (file: string) => string

      /** Where isolated checkouts live. Outside any repository, on purpose. */
      worktreeRoot?: string
      /** Under which folder each limit reset gets its own (limit-reset.ts `openInFreshFolder`); absent, beside the database. */
      limitResetRoot?: string
      /** The most of a chat that is read whole; the server's own bound unless a test sets it. */
      wholeHistoryBytes?: number
      /** The folder of the skills that ship with TasteCode; absent, sessions get none. */
      defaultSkillsRoot?: string
    },
  ) {
    this.#store = store
    this.#backgroundWrite = new LatestWrite({
      name: 'the background work of the chats',
      write: (value) => store.setBackgroundWorkSnapshot(value),
      onLog: (message) => handlers.onLog(message),
    })
    this.#background = new BackgroundLedger({
      read: () => store.backgroundWorkSnapshot(),
      write: (value) => this.#backgroundWrite.write(value),
      exists: (threadId) => store.thread(threadId) !== undefined,
      goesOn: (threadId) =>
        store.subagents
          .unfinished()
          .filter((run) => run.parentThreadId === threadId && run.state === 'running')
          .map(subagentName),
      changed: (threadId) => this.#chatRowChanged(threadId),
      log: (line) => handlers.onLog(line),
    })
    this.#taskEndsWrite = new LatestWrite({
      name: 'how background tasks ended',
      write: (value) => store.setTaskEndsSnapshot(value),
      onLog: (message) => handlers.onLog(message),
    })
    this.#taskEnds = new TaskEnds({
      read: () => store.taskEndsSnapshot(),
      write: (value) => this.#taskEndsWrite.write(value),
      exists: (threadId) => store.thread(threadId) !== undefined,
      log: (line) => handlers.onLog(line),
    })
    this.#afterCrash = new GoOnAfterCrash(
      {
        read: () => store.goOnSnapshot(),
        write: (value) => store.setGoOnSnapshot(value),
        holds: (threadId) => this.#holdsAfterCrash(threadId),
        prepare: (threadId) => this.#loadBeforeGoingOn(threadId),
        start: (threadId) => this.#goOnByItself(threadId),
        changed: (threadId) => this.#chatRowChanged(threadId),
        log: (line) => handlers.onLog(line),
      },
      handlers.goOnLimits,
    )
    this.#recordedDeltas = new RecordedDeltaBuffer(
      (threadId, event) => this.#commitRecordedDelta(threadId, event),
      { commitBatch: (records) => this.#commitRecordedDeltas(records) },
    )
    this.#unsavedEvents = new UnsavedEvents({
      write: (threadId, event) => this.#writeEvent(threadId, event),
      onLog: (message) => this.#onLog(message),
    })
    this.#onDiskFull = handlers.onDiskFull ?? (() => {})
    this.#worktreeRoot = handlers.worktreeRoot ?? checkoutsFolder()
    this.#attachmentPath = handlers.attachmentPath ?? ((file) => file)
    this.#limitResetRoot = handlers.limitResetRoot
    this.#wholeHistoryBytes = handlers.wholeHistoryBytes ?? WHOLE_HISTORY_BYTES
    this.#defaultSkillsRoot = handlers.defaultSkillsRoot
    this.#onEvent = handlers.onEvent
    this.#onSideEvent = handlers.onSideEvent ?? handlers.onEvent
    this.#onSubagentEvent = handlers.onSubagentEvent ?? (() => {})
    this.#subagents = new SubagentBroker(
      store.subagents,
      {
        parent: (threadId) => this.#subagentParent(threadId),
        choices: () => this.#agentModelChoices(),
        otherProvidersAllowed: () => this.#store.subagentSettings().otherProviders !== false,
        unfit: async (choice) =>
          this.#knownSignedOut(choice)
            ? 'signed_out'
            : choice.agent === undefined &&
                (await handlers.providerInstalled?.(choice.provider)) === false
              ? 'missing'
              : undefined,
        canPlan: async (provider) => (await declaredCapabilities(provider))?.plan !== undefined,
        placeChild: (request) => this.#placeSubagent(request),
        accountFailure: (provider, accountId) => this.#subagentAccountFailure(provider, accountId),
        accountRooms: (provider) => this.#subagentAccountRooms(provider),
        accountFull: (provider, accountId) => this.#accountFull(provider, accountId),
        usageLimits: (threadId) => this.#usageLimits(threadId),
        createChild: (spec) => this.#startSubagentThread(spec),
        // The task goes past submitTurn: it is the broker's prompt, not the user's.
        sendToChild: async (threadId, task, options) => {
          // An agent that cannot ask before it writes checks in a turn that only plans.
          const session = options.check && this.#threads.get(threadId)?.session
          const plan =
            options.plan === true || (session && readsOnlyBy(session.capabilities) === 'plan')
          // A sub-agent started in plan mode stays on Ask until a building turn messages it.
          if (!options.check && !plan) await this.#followParentApproval(threadId)
          await this.trackSubmission(threadId, () =>
            this.#submitTurn(
              threadId,
              task,
              [],
              {
                ...(options.model ? { model: options.model } : {}),
                ...(options.effort ? { effort: options.effort } : {}),
                ...(plan ? { plan: true } : {}),
              },
              `subagent-task-${crypto.randomUUID()}`,
            ),
          )
        },
        steerChild: (threadId, text) => this.#steerSubagent(threadId, text),
        hasBackgroundWork: (threadId) => this.#reportsBackgroundWork(threadId),
        parentWakeMode: (threadId) => this.#parentWakeMode(threadId),
        saveRunOptions: (itemId, options) => this.#store.subagents.setOptions(itemId, options),
        wakeParent: (threadId, options) => this.#wakeWithResults(threadId, options),
        settleCheckout: (threadId, after) => this.#settleSubagentCheckout(threadId, after),
        stopChild: (threadId) => this.interrupt(threadId, 'sub-agents (stopping a sub-agent chat)'),
        // Closing a sub-agent's chat ends its runtime and keeps its transcript.
        releaseChild: (threadId) => this.close(threadId),
        declineChild: (threadId, request) => this.#declineCheck(threadId, request),
        outcome: (threadId, turnId) => this.#subagentOutcome(threadId, turnId),
        recordOnParent: (parentThreadId, event) => {
          if (!this.#store.thread(parentThreadId)) return
          this.#record(parentThreadId, event)
          this.#noteWorkingSubagents(parentThreadId)
        },
        showsItem: (threadId, itemId) => this.#store.hasItem(threadId, itemId),
        interruptParent: (parentThreadId) =>
          this.interrupt(parentThreadId, 'a sub-agent (its parent chat)'),
      },
      { slots: handlers.subagentSlots ?? subagentSlots(os.totalmem()) },
    )
    const onComputerUseChanged = handlers.onComputerUseChanged ?? (() => {})
    this.#computerUse = new ComputerUseBroker(
      {
        turnOf: (threadId) => this.#computerUseTurn(threadId),
        record: (threadId, event) => {
          if (this.#store.thread(threadId)) this.#record(threadId, event)
        },
        interrupt: (threadId) => this.interrupt(threadId, 'computer use'),
        enabled: () => this.#store.computerUseEnabled(),
        setEnabled: (enabled) => this.#store.setComputerUseEnabled(enabled),
        changed: (status) => onComputerUseChanged(status),
      },
      handlers.computerDriver,
      {
        ...(handlers.computerUseUnavailable
          ? { unavailable: handlers.computerUseUnavailable }
          : {}),
        ...(handlers.computerIndicator ? { indicator: handlers.computerIndicator } : {}),
      },
    )
    this.#agentTools = handlers.agentTools
      ? new AgentToolsEndpoint(
          this.#subagents,
          handlers.browserTools && {
            // Each answer says which page the chat's Browser shows, so the turn's grant knows
            // when the page has left the site the user allowed.
            run: async (caller, request, signal) => {
              this.#browserGrants.starting(caller.threadId, request.action)
              try {
                const answer = await handlers.browserTools!.run(caller, request, signal)
                this.#browserGrants.saw(caller.threadId, request.action, answer.url)
                return answer
              } catch (error) {
                // A step that failed may still have moved the page: its site is unknown.
                this.#browserGrants.saw(caller.threadId, request.action, undefined)
                throw error
              }
            },
          },
          this.#computerUse,
          handlers.appTools && {
            read: handlers.appTools.read,
            change: handlers.appTools.change,
            planning: (caller) => this.isPlanning(caller.threadId),
            themes: handlers.appTools.themes,
          },
          handlers.scheduleTools,
          handlers.fleetTools && this.#fleetToolsOfChats(handlers.fleetTools),
          (caller, args, signal) => this.#startIndependentThread(caller.threadId, args, signal),
          handlers.ping && ((caller, ping) => handlers.ping!(caller.threadId, ping)),
          handlers.memories &&
            new MemoryTools({
              memories: handlers.memories,
              chat: (threadId) => this.#chatThatKeeps(threadId),
              say: (threadId, turnId, kept) => this.#sayRemembered(threadId, turnId, kept),
            }),
        )
      : undefined
    this.#ping = handlers.ping
    this.#memories = handlers.memories
    this.#onQueue = handlers.onQueue ?? (() => {})
    const runCheck = handlers.runUntilCheck ?? runUntilCheck
    this.#untilWrite = new LatestWrite({
      name: 'what the chats work towards',
      write: (runs) => store.setUntilRuns(runs),
      onLog: (message) => handlers.onLog(message),
    })
    this.#until = new UntilRuns({
      stands: (threadId) => this.#standsAt(threadId),
      run: async (threadId, command, signal) => {
        const folder = this.#repoPath(threadId)
        this.#assertFolderExists(folder)
        return runCheck(command, folder, signal)
      },
      prompt: (threadId, text, signal) => this.#promptUntil(threadId, text, signal),
      say: (threadId, text) => this.#sayInChat(threadId, text),
      changed: handlers.onUntil ?? (() => {}),
      keep: (runs) => this.#untilWrite.write(runs),
      log: (message) => handlers.onLog(message),
      now: () => Date.now(),
    })
    this.#onBackgroundTasks = handlers.onBackgroundTasks ?? (() => {})
    this.#onChatRow = handlers.onChatRow ?? (() => {})
    this.#onLog = handlers.onLog
    this.#onLogin = handlers.onLogin
    this.#onMcpOAuth = handlers.onMcpOAuth ?? (() => {})
    this.#onMcpChanged = handlers.onMcpChanged ?? (() => {})
    this.#onSkillsChanged = handlers.onSkillsChanged ?? (() => {})
    this.#onCommandsChanged = handlers.onCommandsChanged ?? (() => {})
    this.#onUsageChanged = handlers.onUsageChanged ?? (() => {})
    this.#onLimitsChanged = handlers.onLimitsChanged ?? (() => {})
    this.#onModelsChanged = handlers.onModelsChanged ?? (() => {})
    this.#onModelSwitched = handlers.onModelSwitched ?? (() => {})
    this.#onAccountPick = handlers.onAccountPick ?? (() => {})
    this.#onLifecycle = handlers.onLifecycle ?? (() => {})
    this.#onLifecycleScheduleChanged = handlers.onLifecycleScheduleChanged ?? (() => {})
    this.#mcpConfig = handlers.mcpConfig ?? new McpConfigStore()
    this.#sharedMcp = new SharedMcpServers(this.#mcpConfig, handlers.sharedMcpKeys, (line) =>
      this.#onLog(line),
    )
    this.#simulatorAgent = handlers.simulatorAgent
    this.#ownBrowser = handlers.ownBrowser
    this.#customHarnesses = handlers.customHarnesses ?? new CustomHarnessStore()
    this.#readCredential = handlers.readCredential ?? readCredential
    this.#voice = new VoiceService(handlers.voiceTranscriber)
    this.#endDesktopTerminals = handlers.endDesktopTerminals ?? (() => Promise.resolve())
    const onTerminalExit = handlers.onTerminalExit ?? (() => {})
    this.#terminals = new TerminalManager({
      onClosing: (id) => handlers.onTerminalClosing?.(id),
      onOutput: handlers.onTerminalOutput ?? (() => {}),
      onExit: (terminalId, exitCode) => {
        this.#providerTerminalExited(terminalId)
        this.#limitResets.exited(terminalId)
        onTerminalExit(terminalId, exitCode)
      },
      onLog: (message) => this.#onLog(message),
    })
    this.#runtimeFor =
      handlers.runtimeFor ??
      ((provider, onLog, accountHome) =>
        providerRuntime(provider, onLog, (id) => this.#customHarnesses.find(id), accountHome))
    this.#folderExists =
      handlers.folderExists ?? (handlers.runtimeFor === undefined ? existsSync : () => true)
    this.#accounts = handlers.accounts ?? DEFAULT_ACCOUNTS_ONLY
    this.#maxIdleThreadRuntimes =
      handlers.maxIdleThreadRuntimes === undefined
        ? idleThreadRuntimeLimit(os.totalmem())
        : Math.max(1, Math.floor(handlers.maxIdleThreadRuntimes))
    this.#idleThreadRuntimeMs = Math.max(
      0,
      Math.floor(handlers.idleThreadRuntimeMs ?? IDLE_THREAD_RUNTIME_MS),
    )
    this.#stopSettleMs = Math.max(1, handlers.stopSettleMs ?? STOP_SETTLE_TIMEOUT_MS)
    this.#scopeOptions = {
      ...(handlers.controlIdleMs !== undefined ? { controlIdleMs: handlers.controlIdleMs } : {}),
      ...(handlers.beforeLimitRead ? { beforeLimitRead: handlers.beforeLimitRead } : {}),
      ...(handlers.providerServices ? { services: handlers.providerServices } : {}),
      ...(handlers.createCodex ? { createCodex: handlers.createCodex } : {}),
    }
    this.#controls = new ProviderControls({
      listModels: (provider, agent, read) =>
        this.#runtimeFor(provider, this.#onLog).listModels(
          agent,
          read,
          this.#runtimeLaunch(provider, agent),
        ),
      onLog: (_provider, line) => this.#onLog(line),
      onLogin: this.#onLogin,
      onUsageChanged: this.#onUsageChanged,
      ...(handlers.onLimitsChanged
        ? { onLimitsChanged: (_provider, source) => handlers.onLimitsChanged?.(source) }
        : {}),
      onMcpChanged: this.#onMcpChanged,
      onSkillsChanged: this.#onSkillsChanged,
      onCommandsChanged: this.#onCommandsChanged,
      onAuthChanged: (provider) => {
        this.#modelLists.invalidate(provider)
        this.#signInChanged(provider)
        this.#invalidateBackgroundSources()
      },
      limitSnapshot: {
        read: () => this.#store.limitSnapshot(),
        write: (value) => this.#store.setLimitSnapshot(value),
      },
      chosenRuntime: (provider) => this.#chosenRuntime(provider),
      ...this.#scopeOptions,
    })
    this.#modelLists = new ModelListCache({
      list: (provider, agent, read) => {
        const control = this.#controls.forProvider(provider)
        return control.listModels ? control.listModels(agent, read) : Promise.resolve([])
      },
      onChanged: (provider, agent) => this.#onModelsChanged(provider, agent),
      onLog: (line) => this.#onLog(line),
      snapshot: {
        read: () => this.#store.modelListSnapshot(),
        write: (value) => this.#store.setModelListSnapshot(value),
      },
      binary: handlers.providerBinary,
      onBinaryChanged: (provider) => this.#controls.cliChanged(provider),
    })
    this.#providerBinary = handlers.providerBinary
    this.#defaultScope = {
      controls: this.#controls,
      modelLists: this.#modelLists,
      modelListAccounts: this.#modelListAccounts,
    }
    // What chats worked towards ended with the app's last run; each says so itself.
    const worked = store.untilRuns()
    if (worked.length > 0) this.#untilWrite.write([])
    for (const { threadId, command } of worked) this.#sayInChat(threadId, endedByRestart(command))
  }

  /**
   * The controls and model lists of the account a request names; absent or
   * `default`, the default account's. Another account's are made when first
   * used and serve only its provider, so its sign-in, limits, model lists and
   * Codex control process never mix with another account's.
   */
  #scope(provider: ProviderId, accountId: AccountId | undefined): AccountScope {
    const accountHome = existingAccountHome(this.#accounts, provider, accountId)
    if (accountHome === undefined || accountId === undefined) return this.#defaultScope
    const key = accountScopeKey(provider, accountId)
    let scope = this.#accountScopes.get(key)
    if (!scope) {
      scope = this.#newAccountScope(provider, accountId, accountHome)
      this.#accountScopes.set(key, scope)
    }
    return scope
  }

  #newAccountScope(provider: ProviderId, accountId: AccountId, accountHome: string): AccountScope {
    // Its last limits and model lists answer at once after a restart, as the default account's do.
    const snapshot = (kind: ProviderAccountSnapshotKind) => ({
      read: () => this.#store.providerAccountSnapshot(provider, accountId, kind),
      write: (value: string) =>
        this.#store.setProviderAccountSnapshot(provider, accountId, kind, value),
    })
    const controls = new ProviderControls({
      providers: [provider],
      accountHome,
      listModels: (_provider, agent, read) =>
        this.#runtimeFor(provider, this.#onLog, accountHome).listModels(
          agent,
          read,
          this.#runtimeLaunch(provider, agent, accountId),
        ),
      onLog: (_provider, line) => this.#onLog(line),
      onLogin: (_provider, result) => this.#onLogin(provider, result, accountId),
      onUsageChanged: () => this.#onUsageChanged(provider, accountId),
      onLimitsChanged: (_provider, source) => this.#onLimitsChanged({ ...source, accountId }),
      // Its own skills and servers live in its folder, so their changes are its own.
      onMcpChanged: (_provider, projectPath) =>
        this.#onMcpChanged(provider, projectPath, accountId),
      onSkillsChanged: (_provider, projectPath) =>
        this.#onSkillsChanged(provider, projectPath, accountId),
      onCommandsChanged: (_provider, projectPath) => this.#onCommandsChanged(provider, projectPath),
      onAuthChanged: () => {
        modelLists.invalidate(provider)
        this.#signInChanged(provider, accountId)
      },
      limitSnapshot: snapshot('limits'),
      chosenRuntime: () => this.#chosenRuntime(provider, accountId),
      ...this.#scopeOptions,
    })
    const modelLists = new ModelListCache({
      list: (_provider, agent, read) =>
        controls.forProvider(provider).listModels?.(agent, read) ?? Promise.resolve([]),
      onChanged: (_provider, agent) => this.#onModelsChanged(provider, agent, accountId),
      onLog: (line) => this.#onLog(line),
      snapshot: snapshot('models'),
      // Every account runs the same CLI, so its lists follow the same binary.
      binary: this.#providerBinary,
      onBinaryChanged: () => controls.cliChanged(provider),
    })
    return { accountId, controls, modelLists, modelListAccounts: new Map() }
  }

  /** The scope of the account a chat runs as; none once that account is gone. */
  #threadScope(thread: Pick<Thread, 'provider' | 'accountId'>): AccountScope | undefined {
    try {
      return this.#scope(thread.provider, thread.accountId)
    } catch {
      return undefined
    }
  }

  /** Whether a chat runs as the account a call names; absent names the default account. */
  #onAccount(thread: Pick<Thread, 'accountId'>, accountId: AccountId | undefined): boolean {
    return (thread.accountId ?? DEFAULT_ACCOUNT_ID) === (accountId ?? DEFAULT_ACCOUNT_ID)
  }

  /** The account a push names: none for the default account, as older clients expect. */
  #pushAccount(accountId: AccountId | undefined): AccountId | undefined {
    return accountId === DEFAULT_ACCOUNT_ID ? undefined : accountId
  }

  /** The default account's scope for a provider, then those of its accounts in use. */
  #everyScope(provider: ProviderId): AccountScope[] {
    const scopes = [this.#defaultScope]
    for (const [key, scope] of this.#accountScopes)
      if (key.startsWith(accountScopeKey(provider, ''))) scopes.push(scope)
    return scopes
  }

  #voiceRequests = new Map<string, AbortController>()

  watchProvider(
    provider: ProviderId,
    projectPath: string,
    targets: ParamsOf<'providers.watch'>['targets'],
    accountId?: AccountId,
  ) {
    return this.#scope(provider, accountId)
      .controls.forProvider(provider)
      .watch(projectPath, targets)
  }

  /**
   * Every model list is shared: see `ModelListCache` for when it asks the provider
   * again. Each account has lists of its own, since its plan may offer other models.
   */
  async listModels(provider: ProviderId, agent?: string, accountId?: AccountId): Promise<Model[]> {
    const scope = this.#scope(provider, sourceAccount(agent, accountId))
    if (!scope.controls.forProvider(provider).listModels) return []
    const models = await scope.modelLists.list(provider, agent)
    const today = new Date().toISOString().slice(0, 10)
    return models.map((model) => {
      const price = model.price ?? listPrice(model, today)
      return price ? { ...model, price } : model
    })
  }

  listCustomHarnesses() {
    return this.#customHarnesses.list()
  }

  upsertCustomHarness(harness: Parameters<CustomHarnessStore['upsert']>[0]) {
    const saved = this.#customHarnesses.upsert(harness)
    this.#modelLists.forgetAgent(saved.id)
    this.#invalidateBackgroundSources()
    return saved
  }

  verifyCustomHarness(
    harness: Parameters<CustomHarnessStore['upsert']>[0],
    workspacePath?: string,
  ) {
    return verifyCustomHarnessCompatibility(harness, workspacePath, this.#onLog)
  }

  removeCustomHarness(harnessId: string): void {
    this.#customHarnesses.remove(harnessId)
    this.#modelLists.forgetAgent(harnessId)
    this.#invalidateBackgroundSources()
  }

  contextSettings(): ProviderContextSettingsMap {
    return this.#store.providerContextSettings()
  }

  updateContextSettings(
    provider: ProviderId,
    settings: ProviderContextSettings,
  ): ProviderContextSettingsMap {
    validateContextSettings(providerContextControl(provider), settings)
    return this.#store.updateProviderContextSettings(provider, settings)
  }

  accountContextSettings(): readonly AccountContextSettings[] {
    return this.#store.accountContextSettings()
  }

  runtimeSettings(): ProviderRuntimeSettings {
    return this.#store.providerRuntimeSettings()
  }

  /** The default account's new sessions, model lists and limit reads use it; running ones keep theirs. */
  updateRuntimeSettings(provider: ProviderId, runtime: string | null): ProviderRuntimeSettings {
    validateRuntime(provider, runtime)
    return this.#store.updateProviderRuntimeSettings(provider, runtime)
  }

  accountRuntimeSettings(): readonly AccountRuntimeSetting[] {
    return this.#store.accountRuntimeSettings()
  }

  /** A further account's runtime, used as {@link updateRuntimeSettings} uses the default account's. */
  updateAccountRuntimeSetting(
    provider: ProviderId,
    accountId: AccountId,
    runtime: string | null,
  ): readonly AccountRuntimeSetting[] {
    if (accountId === DEFAULT_ACCOUNT_ID) {
      throw new Error("The default account uses its provider's runtime setting.")
    }
    validateRuntime(provider, runtime)
    // Throws for an account that is gone or one this provider cannot have.
    this.#accounts.home(provider, accountId)
    return this.#store.updateAccountRuntimeSetting(provider, accountId, runtime)
  }

  /**
   * The account's chosen runtime, or undefined for the default one. Each account
   * chooses alone: one without a choice does not follow another account's.
   */
  #chosenRuntime(provider: ProviderId, accountId?: AccountId): string | undefined {
    const chosen =
      accountId === undefined || accountId === DEFAULT_ACCOUNT_ID
        ? this.#store.providerRuntimeSettings()[provider]
        : this.#store
            .accountRuntimeSettings()
            .find((entry) => entry.provider === provider && entry.accountId === accountId)?.runtime
    return runtimeForLaunch(provider, chosen)
  }

  /** Custom harnesses start their own engine; only the provider's own CLI follows the choice. */
  #runtimeLaunch(
    provider: ProviderId,
    agent: string | undefined,
    accountId?: AccountId,
  ): Pick<StartOptions, 'runtime'> {
    const runtime = agent ? undefined : this.#chosenRuntime(provider, accountId)
    return runtime === undefined ? {} : { runtime }
  }

  /** A further account's own settings; the default account always uses its provider's. */
  updateAccountContextSettings(entry: AccountContextSettings): readonly AccountContextSettings[] {
    if (entry.accountId === DEFAULT_ACCOUNT_ID) {
      throw new Error("The default account uses its provider's context settings.")
    }
    validateContextSettings(providerContextControl(entry.provider), entry.settings)
    // Throws for an account that is gone or one this provider cannot have.
    this.#accounts.home(entry.provider, entry.accountId)
    return this.#store.updateAccountContextSettings(entry)
  }

  /**
   * Custom harnesses configure their own engine, so only the provider's own
   * CLI is tuned. A further account's own context settings come first; without
   * any it runs with its provider's. Each account runs through its own chosen
   * runtime.
   */
  #contextRuntimeOptions(
    provider: ProviderId,
    agent: string | undefined,
    accountId: string | undefined,
  ): StartOptions {
    if (agent) return {}
    const launch = this.#runtimeLaunch(provider, agent, accountId)
    const own =
      accountId === undefined || accountId === DEFAULT_ACCOUNT_ID
        ? undefined
        : this.#store
            .accountContextSettings()
            .find((entry) => entry.provider === provider && entry.accountId === accountId)
    const context = contextForLaunch(
      providerContextControl(provider),
      own?.settings ?? this.#store.providerContextSettings()[provider],
    )
    return context ? { ...launch, context } : launch
  }

  async backgroundModelSettings(): Promise<BackgroundModelSettings> {
    const preference = this.#store.backgroundModelPreference()
    const loaded = await Promise.all(this.#backgroundSourceLoaders().map((loader) => loader.load()))
    const available = loaded.filter(
      (source): source is AvailableBackgroundModelSource => source !== undefined,
    )
    const resolved = resolveBackgroundModel(preference, available)
    const sources: BackgroundModelSource[] = available.map((source) => ({
      id: source.id,
      displayName: source.displayName,
      provider: source.provider,
      ...(source.connectionId ? { connectionId: source.connectionId } : {}),
      ...(source.agent ? { agent: source.agent } : {}),
      models: source.models,
    }))
    return { preference, sources, ...(resolved ? { resolved } : {}) }
  }

  async updateBackgroundModelPreference(
    preference: BackgroundModelPreference,
  ): Promise<BackgroundModelSettings> {
    this.#store.updateBackgroundModelPreference(preference)
    return this.backgroundModelSettings()
  }

  async generateBackgroundTitle(
    threadId: string,
    request: string,
    expectedTitle: string,
  ): Promise<{ title: string; applied: boolean }> {
    const before = this.#store.thread(threadId)
    if (!before) throw new Error(`no such thread: ${threadId}`)
    if (before.title !== expectedTitle) return { title: before.title, applied: false }
    // A provider that names its chats does so unasked, and provider history puts
    // that name in place of this one; a title model would only write a second
    // name. History reads the default account's folder only.
    if (
      PROVIDER_CAPABILITIES[before.provider].nativeTitles &&
      threadAccountHome(this.#accounts, before) === undefined
    ) {
      // The provider names a chat after its first prompt, which may still be on
      // its way. One that went out wrapped, such as a handover, would get
      // the chat named after TasteCode's wrapping, so the title model names it.
      await Promise.allSettled(this.#incomingSubmissions.get(threadId) ?? [])
      if (!this.#wrappedPrompts.has(threadId)) {
        this.#store.setProvisionalTitle(threadId, expectedTitle)
        this.#providerNamePrompts.set(threadId, request)
        return { title: expectedTitle, applied: false }
      }
    }

    await this.#untilAnswering(threadId)
    const output = await this.#runBackgroundTask(titlePrompt(request), before)
    const title = cleanGeneratedTitle(output, expectedTitle)
    const current = this.#store.thread(threadId)
    const applied = current?.title === expectedTitle
    if (applied) this.#store.renameThread(threadId, title)
    return { title: applied ? title : (current?.title ?? expectedTitle), applied }
  }

  /**
   * Waits for the first sign of the chat's agent when a prompt is on its way to it. A title is
   * written by another process, whose start took the computer from the agent the user waits for.
   */
  async #untilAnswering(threadId: string): Promise<void> {
    if (!this.#incomingSubmissions.has(threadId) && !this.isTurnRunning(threadId)) return
    // It may have begun before anything waited here; its next word can be a long command away.
    if (this.#store.someEvent(threadId, saysSomething)) return
    const answered = untilEnded()
    const waiting = this.#untilAnswered.get(threadId) ?? new Set()
    this.#untilAnswered.set(threadId, waiting.add(answered.end))
    const timer = setTimeout(answered.end, TITLE_WAITS_MS)
    timer.unref?.()
    try {
      await answered.done
    } finally {
      clearTimeout(timer)
      waiting.delete(answered.end)
      if (waiting.size === 0 && this.#untilAnswered.get(threadId) === waiting)
        this.#untilAnswered.delete(threadId)
    }
  }

  /** Whether a chat still has the stand-in title it got while its provider was to name it. */
  awaitsProviderTitle(threadId: string): boolean {
    return (
      !this.#store.threadMarkedThisRun(threadId, 'fallbackTitled') &&
      this.#store.provisionalTitle(threadId) !== undefined
    )
  }

  /**
   * Writes a title for a chat whose provider was left to name it and has not by
   * the end of a turn: Claude Code leaves a chat that opens with a bare greeting
   * unnamed. Call once provider history has had its chance to bring the
   * provider's name in. True when the chat was renamed.
   */
  async nameUnnamedChat(threadId: string): Promise<boolean> {
    const provisional = this.#store.provisionalTitle(threadId)
    const chat = this.#store.thread(threadId)
    if (
      provisional === undefined ||
      !chat ||
      this.#store.threadMarkedThisRun(threadId, 'fallbackTitled')
    )
      return false
    this.#store.markThreadThisRun(threadId, 'fallbackTitled')
    // A chat from before this run is known only by its stand-in, the start of its first prompt.
    const request = this.#providerNamePrompts.get(threadId) ?? provisional
    this.#providerNamePrompts.delete(threadId)
    const output = await this.#runBackgroundTask(titlePrompt(request), chat)
    // The provider's name, or the user's own, wins if it arrived meanwhile.
    if (this.#store.provisionalTitle(threadId) !== provisional) return false
    this.#store.renameThread(threadId, cleanGeneratedTitle(output, provisional))
    return true
  }

  /**
   * Notes whether a user prompt goes to the provider as the user's own words.
   * A chat already left for its provider to name keeps its stand-in, the start
   * of the user's request, instead of a name that describes the wrapping.
   */
  #notePromptWrapping(threadId: string, wrapped: boolean): void {
    if (!wrapped) {
      this.#wrappedPrompts.delete(threadId)
      return
    }
    this.#wrappedPrompts.add(threadId)
    if (!this.#providerNamePrompts.delete(threadId)) return
    const standIn = this.#store.provisionalTitle(threadId)
    if (standIn !== undefined) this.#store.renameThread(threadId, standIn)
  }

  /** `threadId`: the chat whose checkout the diff is, when the request names one. */
  async generateBackgroundCommitMessage(diff: SessionDiff, threadId?: string): Promise<string> {
    if (diff.files.length === 0) throw new Error('The working tree is clean.')
    const chat = threadId ? this.#store.thread(threadId) : undefined
    const output = await this.#runBackgroundTask(commitMessagePrompt(diff), chat)
    return cleanGeneratedCommitMessage(output)
  }

  /**
   * `chat`: the chat this writing is for. When the background source is that
   * chat's own provider, the prompt (its first message, its diff) goes through
   * the chat's account, never through the default one.
   */
  async #runBackgroundTask(
    prompt: string,
    chat?: { provider: ProviderId; accountId?: AccountId | undefined },
  ): Promise<string> {
    const preference = this.#store.backgroundModelPreference()
    // Each source read can start vendor processes; read only what this choice needs.
    const failed: Array<Pick<BackgroundModelSourceLoader, 'provider' | 'connectionId' | 'agent'>> =
      []
    let lastError: unknown
    for (;;) {
      const loaders = this.#backgroundSourceLoaders(chat).filter(
        (loader) =>
          !failed.some(
            (source) =>
              source.provider === loader.provider &&
              source.connectionId === loader.connectionId &&
              source.agent === loader.agent,
          ),
      )
      const resolved = await resolveBackgroundModelFrom(preference, loaders)
      if (!resolved) break
      // A custom harness keeps its own sign-in; another provider has no account of this chat.
      const ownAccount = chat && !resolved.agent && resolved.provider === chat.provider
      const runtime = this.#runtimeFor(
        resolved.provider,
        this.#onLog,
        ownAccount ? threadAccountHome(this.#accounts, chat) : undefined,
      )
      // The account's own runtime choice, as its chats and model lists use it.
      const { runtime: runtimeChoice } = this.#runtimeLaunch(
        resolved.provider,
        resolved.agent,
        ownAccount ? chat.accountId : undefined,
      )
      try {
        return await runBackgroundCompletion({
          runtime,
          runtimeChoice,
          selection: resolved,
          prompt,
          onCleanupError: (error) =>
            this.#onLog(`[background] provider cleanup failed: ${errorMessage(error)}`),
        })
      } catch (error) {
        if (preference.mode === 'manual') throw error
        failed.push({
          provider: resolved.provider,
          connectionId: resolved.connectionId,
          agent: resolved.agent,
        })
        lastError = error
      }
    }
    if (lastError !== undefined) throw lastError
    throw new Error(
      preference.mode === 'manual'
        ? 'The selected background model is unavailable. Choose another one in Settings.'
        : 'Connect a provider with an available model before using background writing.',
    )
  }

  /**
   * `chat`: its own provider answers as its account, whose sign-in and plan
   * decide what can write for it, whatever the default account has.
   */
  #backgroundSourceLoaders(chat?: {
    provider: ProviderId
    accountId?: AccountId | undefined
  }): BackgroundModelSourceLoader[] {
    // The desktop starts only the providers the user added; background writing
    // is no exception. Custom harnesses are not part of the roster.
    const roster = this.#store.providerRoster()
    const added = BACKGROUND_PROVIDERS.filter(
      ([provider]) => roster === null || roster.includes(provider),
    )
    const builtIns = added.map(([provider, displayName]) => {
      const accountId =
        chat?.provider === provider && chat.accountId !== DEFAULT_ACCOUNT_ID
          ? chat.accountId
          : undefined
      return {
        provider,
        load: async () => {
          // A chat whose account is gone gets no writing, rather than another account's.
          if (accountId) threadAccountHome(this.#accounts, { provider, accountId })
          return this.#backgroundSource(accountId ? `${provider}@${accountId}` : provider, () =>
            this.#discoverProviderSource(provider, displayName, accountId),
          )
        },
      }
    })
    const custom = this.#customHarnesses.list().map((harness) => ({
      provider: harness.provider,
      agent: harness.id,
      load: () =>
        this.#backgroundSource(`${harness.provider}:${harness.id}`, () =>
          this.#discoverHarnessSource(harness),
        ),
    }))
    return [...builtIns, ...custom]
  }

  /** One read per source serves concurrent callers and, for a minute, later ones. */
  #backgroundSource(
    id: string,
    discover: () => Promise<AvailableBackgroundModelSource | undefined>,
  ): Promise<AvailableBackgroundModelSource | undefined> {
    const current = this.#backgroundSources.get(id)
    if (current && current.expiresAt > Date.now()) return current.reading

    const revision = this.#backgroundSourcesRevision
    const entry: BackgroundSourceEntry = {
      reading: discover(),
      expiresAt: Number.POSITIVE_INFINITY,
    }
    this.#backgroundSources.set(id, entry)
    // A read an invalidation overtook still answers its callers, but nobody later.
    const settle = (succeeded: boolean) => {
      if (this.#backgroundSources.get(id) !== entry) return
      if (succeeded && this.#backgroundSourcesRevision === revision) {
        entry.expiresAt = Date.now() + BACKGROUND_SOURCE_TTL_MS
      } else {
        this.#backgroundSources.delete(id)
      }
    }
    void entry.reading.then(
      () => settle(true),
      () => settle(false),
    )
    return entry.reading
  }

  async #discoverProviderSource(
    provider: (typeof BACKGROUND_PROVIDERS)[number][0],
    displayName: string,
    accountId?: AccountId,
  ): Promise<AvailableBackgroundModelSource | undefined> {
    try {
      const account = await this.account(provider, undefined, accountId)
      if (!account.signedIn) return undefined
      const models = await this.listModels(provider, undefined, accountId)
      if (models.length === 0) return undefined
      return {
        id: provider,
        displayName,
        provider,
        models,
        ...(provider === 'codex'
          ? {
              codexSubscription: Boolean(account.plan && account.plan.toLowerCase() !== 'api key'),
            }
          : {}),
      } satisfies AvailableBackgroundModelSource
    } catch {
      return undefined
    }
  }

  async #discoverHarnessSource(
    harness: CustomHarness,
  ): Promise<AvailableBackgroundModelSource | undefined> {
    try {
      const models = await this.listModels(harness.provider, harness.id)
      if (models.length === 0) return undefined
      return {
        id: `${harness.provider}:${harness.id}`,
        displayName: harness.displayName,
        provider: harness.provider,
        agent: harness.id,
        models,
      } satisfies AvailableBackgroundModelSource
    } catch {
      return undefined
    }
  }

  #invalidateBackgroundSources(): void {
    this.#backgroundSourcesRevision += 1
    this.#backgroundSources.clear()
  }

  /**
   * The servers a project's chats on one account load: the ones the provider
   * inherits from that account's folder, and TasteCode's own for the project,
   * which every account's chats load.
   */
  async listMcpServers(
    provider: ProviderId,
    projectPath: string,
    accountId?: AccountId,
  ): Promise<McpInventory> {
    const control = this.#scope(provider, accountId).controls.forProvider(provider)
    if (!control.capabilities.managedMcp && !control.listMcpServers) {
      return { capabilities: UNSUPPORTED_MCP_CAPABILITIES, servers: [] }
    }
    this.watchProvider(provider, projectPath, ['mcp'], accountId)
    const active = this.#findProjectRuntime(
      provider,
      projectPath,
      ({ session }) => session.listMcpServers !== undefined,
      accountId,
    )
    const inventory: McpInventory = control.listMcpServers
      ? await control.listMcpServers(
          projectPath,
          active
            ? () =>
                this.#withThreadRuntimeOperation(active[0], async () => {
                  const { session, thread } = active[1]
                  const servers = await session.listMcpServers!(thread.id)
                  return session.isMcpLoading?.(thread.id)
                    ? { servers, loading: true }
                    : { servers }
                })
            : undefined,
        )
      : { capabilities: PROJECT_MCP_MANAGEMENT_CAPABILITIES, servers: [] }
    // TasteCode's own agent tools are not one of the user's servers, and neither is one removed
    // here that a running chat still holds until it resumes: it names no origin of its own, so
    // it would read as the agent's own settings. One that names an origin is the agent's own.
    const removedKey = `${provider}\0${projectPath}`
    const removed = this.#removedMcp.get(removedKey)
    // The user's own browser is set in its own place, unless this project has a server of that name.
    const ownBrowser = (id: string) =>
      this.#ownBrowser !== undefined &&
      OWN_BROWSER_SERVER_IDS.has(id) &&
      !this.#mcpConfig.list(provider, projectPath).some((config) => config.id === id)
    const shared = this.#sharedMcp.of(provider, accountId)
    const inherited = inventory.servers.filter(
      (server) =>
        server.id !== AGENT_TOOLS_SERVER_ID &&
        // One for every project that was taken away, and that a running chat still holds.
        (!isSharedMcpId(server.id) || shared.some((entry) => entry.id === server.id)) &&
        !(server.origin === undefined && (removed?.has(server.id) || ownBrowser(server.id))),
    )
    if (removed && !inventory.loading) {
      // Gone from every running chat: nothing is left to keep out.
      for (const id of removed)
        if (!inventory.servers.some((server) => server.id === id)) removed.delete(id)
      if (removed.size === 0) this.#removedMcp.delete(removedKey)
    }
    const servers = new Map(inherited.map((server) => [server.id, server]))
    const unseen = (id: string, enabled: boolean): McpServer => ({
      id,
      scope: 'project',
      enabled,
      auth: { status: 'not_required' },
      startup: { state: 'stopped' },
      tools: [],
      resources: [],
      resourceTemplates: [],
    })
    for (const config of this.#projectMcpServers(provider, projectPath)) {
      const current = servers.get(config.id)
      const base = current ?? unseen(config.id, config.enabled)
      // TasteCode's entry decides it here, wherever the provider would load it from. One of
      // the provider's own that is only turned off here keeps where it comes from, so it reads
      // as the provider's server turned off, not as one added here.
      const { origin, ...own } = base
      servers.set(config.id, {
        ...own,
        ...(current && !config.enabled && origin ? { origin } : {}),
        scope: 'project',
        enabled: config.enabled,
        ...(config.enabled ? {} : { startup: { state: 'stopped' as const } }),
        ...(config.transport ? { transport: config.transport, added: true } : {}),
        ...(config.displayName ? { displayName: config.displayName } : {}),
      })
    }
    for (const entry of shared) {
      const { origin: _origin, ...current } =
        servers.get(entry.id) ?? unseen(entry.id, entry.enabled)
      const lacksKey = this.#sharedMcp.lacksKey(entry)
      servers.set(entry.id, {
        ...current,
        scope: 'project',
        enabled: entry.enabled,
        added: true,
        shared: true,
        transport: entry.transport,
        ...(entry.displayName ? { displayName: entry.displayName } : {}),
        ...(entry.enabled && !lacksKey ? {} : { startup: { state: 'stopped' } }),
        ...(lacksKey ? { auth: { status: 'sign_in_required', method: 'bearer' } } : {}),
      })
    }
    if (this.#simulatorAgent) servers.delete(this.#simulatorAgent.serverId)
    return {
      capabilities: inventory.capabilities,
      servers: [...servers.values()],
      ...(inventory.loading ? { loading: true } : {}),
    }
  }

  /**
   * The chat's own session answers first, then any chat in the project, then
   * the provider's discovery service; a provider with none of them has none.
   * With a chat, all of them are its account's: custom commands and skills
   * live in the account's folder, also while the chat has no live session.
   */
  async listCommands(
    provider: ProviderId,
    projectPath: string,
    threadId?: string,
  ): Promise<CommandInventory> {
    const own = threadId === undefined ? undefined : this.#threads.get(threadId)
    const chat = own?.thread ?? (threadId === undefined ? undefined : this.#store.thread(threadId))
    const accountId = chat?.provider === provider ? chat.accountId : undefined
    const control = this.#scope(provider, accountId).controls.forProvider(provider)
    // A provider's agents (ACP agents, custom harnesses) have commands of their own.
    const agentOf = (id: string) => this.#store.thread(id)?.agent
    const agent =
      threadId !== undefined && chat?.provider === provider ? agentOf(threadId) : undefined
    const active: [string, AttachedThreadRuntime] | undefined =
      threadId !== undefined &&
      own?.session.listCommands &&
      own.thread.provider === provider &&
      own.projectPath === projectPath
        ? [threadId, own]
        : this.#findProjectRuntime(
            provider,
            projectPath,
            ({ session, thread }) =>
              session.listCommands !== undefined && agentOf(thread.id) === agent,
            accountId,
          )
    // Only a running agent says which it has; between two messages it rests, and they stay.
    const kept = agent ? `${provider}:${agent}@${projectPath}` : undefined
    const readActive = active
      ? async () => {
          const commands = await this.#withThreadRuntimeOperation(active[0], () =>
            active[1].session.listCommands!(active[1].thread.id),
          )
          if (kept) this.#agentCommands.set(kept, commands)
          return commands
        }
      : undefined
    if (control.listCommands) this.watchProvider(provider, projectPath, ['commands'], accountId)
    const inventory: CommandInventory = control.listCommands
      ? await control.listCommands(projectPath, readActive)
      : {
          commands:
            (await readActive?.()) ?? (kept ? this.#agentCommands.get(kept) : undefined) ?? [],
          loading: false,
        }
    return control.capabilities.defaultSkillsPlugin
      ? this.#withBundledCommands(inventory)
      : inventory
  }

  /**
   * A provider that loads the bundled skills as a plugin runs them as that
   * plugin's commands, but a list read before any of its chats loaded the
   * plugin (a probe, a file read) leaves them out. The slash menu then offered
   * them as `$name`, which such a provider does not expand.
   */
  #withBundledCommands(inventory: CommandInventory): CommandInventory {
    const bundled = this.#bundledSkills().commands
    // A live probe reports the plugin-qualified alias. Keep just the bare row,
    // while letting the user's own command keep precedence over a bundled skill.
    const aliases = new Set(bundled.flatMap((command) => command.aliases ?? []))
    const commands = inventory.commands.filter((command) => !aliases.has(command.name))
    const listed = new Set(commands.map((command) => command.name))
    const missing = bundled.filter((command) => !listed.has(command.name))
    return missing.length || commands.length !== inventory.commands.length
      ? { ...inventory, commands: [...commands, ...missing] }
      : inventory
  }

  /** The skills a project's chats on one account can use; absent names the default account. */
  async listSkills(
    provider: ProviderId,
    projectPath: string | undefined,
    accountId?: AccountId,
  ): Promise<{
    capabilities: SkillCapabilities
    skills: Skill[]
    errors: SkillDiscoveryError[]
  }> {
    const control = this.#scope(provider, accountId).controls.forProvider(provider)
    // No project named (a chat with no folder): the bundled skills only, never a project's.
    if (!projectPath)
      return {
        capabilities: NO_SKILL_CAPABILITIES,
        skills: this.#bundledSkills().skills,
        errors: [],
      }
    // `.agents/skills` is Codex's folder. Listing it for a CLI that never loads
    // it offered skills that did nothing when picked.
    const local = control.capabilities.agentsSkillsDir
      ? await listLocalSkills(projectPath)
      : undefined
    // Every provider's chats can use the skills that ship with TasteCode, so
    // they are listed even where the provider has no inventory of its own.
    const bundled = this.#bundledSkills().skills
    if (!control.listSkills) {
      const own = local
        ? { capabilities: LOCAL_SKILL_CAPABILITIES, ...local }
        : { capabilities: NO_SKILL_CAPABILITIES, skills: [], errors: [] }
      return { ...own, skills: mergeSkills(own.skills, bundled) }
    }
    this.watchProvider(provider, projectPath, ['skills'], accountId)
    const vendor = await control.listSkills(projectPath)
    return {
      capabilities: vendor.capabilities,
      skills: mergeSkills(mergeSkills(vendor.skills, local?.skills ?? []), bundled),
      errors: [...vendor.errors, ...(local?.errors ?? [])],
    }
  }

  /** Read once per server: the bundled files do not change while it runs. */
  #bundledSkills(): DefaultSkills {
    const root = this.#defaultSkillsRoot
    this.#defaultSkills ??= root
      ? loadDefaultSkills(root)
      : { root: '', skills: [], commands: [], catalog: '', creatify: '' }
    return this.#defaultSkills
  }

  /**
   * The instructions a session starts with: reply style, what the app is and
   * reply first (for sessions a person writes to), the format of the
   * visuals the chat draws, then the default skills (as a plugin where the
   * provider loads them itself, as a short catalog everywhere else), then any
   * instructions of the caller. Side work that is not a chat of its own leaves
   * the skills out. Sub-agents do not start here: their reply goes to the
   * agent that started them, not to the chat.
   */
  #sessionStart(
    provider: ProviderId,
    instructions?: string,
    {
      skills = true,
      threadId,
      person = skills,
    }: {
      skills?: boolean
      threadId?: string | undefined
      /** Whether a person writes to this session and waits for its first reply. */
      person?: boolean
    } = {},
  ): Pick<StartOptions, 'instructions' | 'skillPlugin'> {
    const bundled = skills ? this.#bundledSkills() : undefined
    const native = this.#controls.forProvider(provider).capabilities.defaultSkillsPlugin
    const catalog = bundled && !native ? bundled.catalog : ''
    // Side work nobody writes to has nobody waiting for a first reply.
    const replyFirst =
      person && this.#store.agentNoteSettings().replyFirst ? REPLY_FIRST_INSTRUCTIONS : undefined
    const simulatorInstructions =
      threadId !== undefined &&
      (PROVIDER_CAPABILITIES[provider].managedMcp || PROVIDER_CAPABILITIES[provider].agentTools) &&
      this.#simulatorFor(threadId)
        ? this.#simulatorAgent?.instructions
        : undefined
    const ownBrowserInstructions =
      this.#ownBrowserServers(provider, threadId).length > 0
        ? this.#ownBrowser?.instructions()
        : undefined
    return {
      instructions: composeInstructions(
        [
          person ? ABOUT_APP_INSTRUCTIONS : undefined,
          replyFirst,
          VISUAL_FORMAT_INSTRUCTIONS,
          catalog,
          instructions?.trim(),
          simulatorInstructions,
          ownBrowserInstructions,
        ]
          .filter(Boolean)
          .join('\n\n'),
      ),
      ...(bundled?.skills.length && native ? { skillPlugin: bundled.root } : {}),
    }
  }

  async setSkillEnabled(
    provider: ProviderId,
    projectPath: string,
    skillId: string,
    enabled: boolean,
    accountId?: AccountId,
  ): Promise<boolean> {
    if (isDefaultSkillId(skillId))
      throw new Error(`Skills included with ${PRODUCT_NAME} cannot be turned off yet.`)
    const control = this.#scope(provider, accountId).controls.forProvider(provider)
    if (!control.setSkillEnabled)
      throw new Error(`provider "${provider}" cannot configure skills yet`)
    this.watchProvider(provider, projectPath, ['skills'], accountId)
    return control.setSkillEnabled(projectPath, skillId, enabled)
  }

  async installSkillFromFolder(
    provider: ProviderId,
    projectPath: string,
    folderPath: string,
    accountId?: AccountId,
  ): Promise<Skill> {
    const control = this.#scope(provider, accountId).controls.forProvider(provider)
    if (!control.capabilities.skillsInstall || !control.listSkills) {
      throw new Error(`provider "${provider}" cannot install skills yet`)
    }

    const destination = await installLocalSkill(projectPath, folderPath)
    try {
      this.watchProvider(provider, projectPath, ['skills'], accountId)
      const inventory = await control.listSkills(projectPath)
      const installed = inventory.skills.find(
        (skill) =>
          skill.source.type === 'folder' && sameSkillFolder(skill.source.path, destination),
      )
      if (installed) return installed

      const discoveryError = inventory.errors.find((error) =>
        insideSkillFolder(error.path, destination),
      )
      throw new Error(discoveryError?.message ?? 'Provider did not discover the installed skill')
    } catch (error) {
      await rm(destination, { recursive: true, force: true })
      throw error
    }
  }

  /** The servers added in this project alone. An id of those for every project counts only there. */
  #projectMcpServers(provider: ProviderId, projectPath: string): McpServerConfig[] {
    return this.#mcpConfig.list(provider, projectPath).filter((server) => !isSharedMcpId(server.id))
  }

  addMcpServer(provider: ProviderId, projectPath: string, server: McpServerConfig): void {
    this.#requireMcpManagement(provider)
    assertUserMcpServerId(server.id)
    assertNotShared(server)
    this.#controls.forProvider(provider).validateMcpServer?.(server)
    this.#mcpConfig.add(provider, projectPath, server)
    this.#removedMcp.get(`${provider}\0${projectPath}`)?.delete(server.id)
    this.#projectMcpConfigChanged(provider, projectPath)
  }

  updateMcpServer(provider: ProviderId, projectPath: string, server: McpServerConfig): void {
    this.#requireMcpManagement(provider)
    assertUserMcpServerId(server.id)
    assertNotShared(server)
    // One added here that is switched off is only kept: no provider has to be able to hide it.
    if (server.enabled || !server.transport)
      this.#controls.forProvider(provider).validateMcpServer?.(server)
    this.#mcpConfig.update(provider, projectPath, server)
    this.#projectMcpConfigChanged(provider, projectPath)
  }

  removeMcpServer(provider: ProviderId, projectPath: string, serverId: string): void {
    this.#requireMcpManagement(provider)
    assertNotShared({ id: serverId })
    const removed = this.#mcpConfig
      .list(provider, projectPath)
      .some((server) => server.id === serverId)
    this.#mcpConfig.remove(provider, projectPath, serverId)
    if (removed) {
      const key = `${provider}\0${projectPath}`
      const ids = this.#removedMcp.get(key) ?? new Set<string>()
      ids.add(serverId)
      this.#removedMcp.set(key, ids)
    }
    this.#projectMcpConfigChanged(provider, projectPath)
  }

  /** TasteCode's project servers reach every account's chats, so every account's list is stale. */
  #projectMcpConfigChanged(provider: ProviderId, projectPath: string): void {
    for (const scope of this.#everyScope(provider))
      scope.controls.projectMcpConfigChanged(provider, projectPath)
  }

  /** Adds a server for every project, or replaces what it runs (`mcp.saveShared`). */
  async saveSharedMcpServer(server: SharedMcpServer, key?: McpKey): Promise<void> {
    for (const { provider, accountId } of server.for) {
      this.#requireMcpManagement(provider)
      // An account that is gone is refused here.
      existingAccountHome(this.#accounts, provider, accountId)
      const { id, transport } = server
      this.#controls.forProvider(provider).validateMcpServer?.({ id, enabled: true, transport })
    }
    const changed = this.#sharedMcp.save(
      server,
      key,
      (provider) => this.#controls.forProvider(provider).keepsMcpKeys,
    )
    await this.#sharedMcpChanged(changed)
  }

  async removeSharedMcpServer(serverId: string): Promise<void> {
    await this.#sharedMcpChanged(this.#sharedMcp.remove(serverId))
  }

  /** The running chats of these agents and accounts follow once idle, in whatever project they are. */
  async #sharedMcpChanged(audience: readonly McpAudience[]): Promise<void> {
    await Promise.all(
      [...new Set(audience.map((one) => one.provider))].flatMap((provider) => {
        for (const scope of this.#everyScope(provider))
          scope.controls.projectMcpConfigChanged(provider)
        const concerns = ({ thread }: AttachedThreadRuntime) =>
          audience.some(
            (one) =>
              one.provider === provider &&
              (one.accountId === undefined || this.#onAccount(thread, one.accountId)),
          )
        const projects = [...(this.#runtimeThreadIdsByProject.get(provider)?.keys() ?? [])]
        return projects.map((projectPath) =>
          this.#takeUpMcpServers(provider, projectPath, concerns).catch((error: unknown) =>
            this.#onLog(`[connections] ${errorMessage(error)}`),
          ),
        )
      }),
    )
  }

  async reloadMcpServers(provider: ProviderId, projectPath: string): Promise<void> {
    this.#requireMcpManagement(provider)
    if (!PROVIDER_CAPABILITIES[provider].inheritedMcp) {
      throw new Error(`provider "${provider}" applies MCP changes to new sessions`)
    }
    await this.#takeUpMcpServers(provider, projectPath)
  }

  /**
   * A project's running chats load the servers they would start with now: in place, or resumed.
   * With `concerns`, only those it names; a chat held to its folder has none to take up then.
   */
  async #takeUpMcpServers(
    provider: ProviderId,
    projectPath: string,
    concerns?: (entry: AttachedThreadRuntime) => boolean,
  ): Promise<void> {
    const active = new Map<string, AttachedThreadRuntime>()
    for (const threadId of this.#runtimeThreadIdsByProject.get(provider)?.get(projectPath) ?? []) {
      const entry = this.#threads.get(threadId)
      if (!entry || (concerns && (this.#confinedThreads.has(threadId) || !concerns(entry))))
        continue
      active.set(threadId, entry)
    }
    // A runtime that starts from here reads the saved servers.
    if (active.size === 0) return
    const results = await Promise.allSettled(
      [...active].map(async ([threadId, entry]) => {
        if (entry.session.reloadMcpServers) {
          const options = this.#mcpRuntimeOptions(
            provider,
            projectPath,
            entry.thread.accountId,
            threadId,
          )
          // A chat with agent tools keeps them through a reload.
          const own = this.#agentToolGrants.has(threadId)
            ? (await this.#agentToolsOptions(provider, threadId, options)).options
            : options
          return this.#withThreadRuntimeOperation(threadId, () =>
            entry.session.reloadMcpServers!(
              entry.thread.id,
              own.mcpServers ?? [],
              own.mcpCredentials ?? {},
            ),
          )
        }
        // Without a live reload, only a resumed runtime starts with the current servers.
        if (this.#isSideThread(threadId)) {
          throw new Error('Temporary chats keep the MCP servers they started with.')
        }
        if (!entry.resumable) throw new Error('A chat that cannot resume keeps its MCP servers.')
        this.#mcpStaleRuntimes.set(threadId, entry.session)
      }),
    )
    this.#pruneIdleThreadRuntimes()
    const failures = results.filter((result) => result.status === 'rejected')
    if (failures.length === 1) throw failures[0]!.reason
    if (failures.length > 1)
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        'Could not reload MCP servers for every session',
      )
  }

  async startMcpOAuth(
    provider: ProviderId,
    projectPath: string,
    serverId: string,
    accountId?: AccountId,
  ): Promise<{ loginId: string; authUrl: string }> {
    this.#requireMcpManagement(provider)
    if (isSharedMcpId(serverId))
      return this.#startSharedMcpOAuth(provider, projectPath, serverId, accountId)
    const active = this.#findProjectRuntime(
      provider,
      projectPath,
      ({ session }) => session.startMcpOAuth !== undefined,
      accountId,
    )
    if (!active) {
      // Without a chat, a provider that can signs in from a process of its own.
      const control = this.#scope(provider, accountId).controls.forProvider(provider)
      if (control.startMcpOAuth) {
        return control.startMcpOAuth(projectPath, serverId, (result) => {
          this.#onMcpOAuth(provider, projectPath, result, this.#pushAccount(accountId))
          if (result.success)
            void this.#afterProviderMcpChange(provider, projectPath, serverId, {
              accountId,
            })
        })
      }
      throw new Error(
        'start a compatible session for this project before signing in to an MCP server',
      )
    }
    const [threadId, entry] = active
    const pending = this.#mcpOAuthThreads.get(threadId) ?? {
      starting: 0,
      logins: new Map<string, string>(),
      early: new Set<string>(),
    }
    this.#mcpOAuthThreads.set(threadId, pending)
    pending.starting += 1
    this.#touchThreadRuntime(threadId)
    try {
      const login = await entry.session.startMcpOAuth!(serverId, entry.thread.id)
      if (!pending.early.delete(login.loginId)) {
        // A newer sign-in to the same server replaces the older one, which
        // will never report a result.
        for (const [loginId, server] of pending.logins)
          if (server === serverId) pending.logins.delete(loginId)
        pending.logins.set(login.loginId, serverId)
      }
      return login
    } finally {
      pending.starting -= 1
      this.#settleMcpOAuth(threadId, pending)
    }
  }

  /**
   * Signs an account in to a server for every project, in a process of its own: until that ended
   * well no chat is told of the server, so none could sign in to it. Then the account's chats
   * get it, in every project.
   */
  async #startSharedMcpOAuth(
    provider: ProviderId,
    projectPath: string,
    serverId: string,
    accountId: AccountId | undefined,
  ): Promise<{ loginId: string; authUrl: string }> {
    const server = this.#sharedMcp.get(serverId)
    if (!server) throw new Error('This connection is not there any more.')
    const control = this.#scope(provider, accountId).controls.forProvider(provider)
    if (!control.startMcpOAuth)
      throw new Error(`${PROVIDER_NAMES[provider]} cannot sign in to a connection from here yet.`)
    const audience = { provider, accountId: accountId ?? DEFAULT_ACCOUNT_ID }
    return control.startMcpOAuth(projectPath, serverId, (result) => {
      let ended = result
      try {
        if (result.success && !this.#sharedMcp.admit(server, audience))
          ended = {
            ...result,
            success: false,
            error: 'This connection was changed or removed meanwhile.',
          }
      } catch (error) {
        ended = { ...result, success: false, error: errorMessage(error) }
      }
      const account = this.#pushAccount(accountId)
      this.#onMcpOAuth(provider, projectPath, ended, account)
      if (!ended.success) return
      // A sign-in can end after its account was removed: then no list of it is left to renew.
      this.#threadScope({ provider, accountId })?.controls.providerMcpChanged(provider, projectPath)
      void this.#sharedMcpChanged([audience])
      this.#onMcpChanged(provider, projectPath, account)
    })
  }

  #finishMcpOAuth(threadId: string, loginId: string): void {
    const pending = this.#mcpOAuthThreads.get(threadId)
    if (!pending) return
    if (!pending.logins.delete(loginId) && pending.starting > 0) pending.early.add(loginId)
    this.#settleMcpOAuth(threadId, pending)
  }

  #settleMcpOAuth(
    threadId: string,
    pending: { starting: number; logins: Map<string, string>; early: Set<string> },
  ): void {
    if (pending.starting > 0) return
    pending.early.clear()
    if (pending.logins.size > 0 || this.#mcpOAuthThreads.get(threadId) !== pending) return
    this.#mcpOAuthThreads.delete(threadId)
    this.#pruneIdleThreadRuntimes()
  }

  /**
   * Clears the server's stored sign-in. A chat of the project clears it
   * itself, which drops that chat's connection too; without one, the
   * provider's own tool does. The project's other chats reconnect, so none
   * keeps using the old sign-in.
   */
  async signOutMcpServer(
    provider: ProviderId,
    projectPath: string,
    serverId: string,
    accountId?: AccountId,
  ): Promise<void> {
    this.#requireMcpManagement(provider)
    const active = this.#findProjectRuntime(
      provider,
      projectPath,
      ({ session }) => session.signOutMcpServer !== undefined,
      accountId,
    )
    if (active) {
      const [threadId, entry] = active
      await this.#withThreadRuntimeOperation(threadId, () =>
        entry.session.signOutMcpServer!(serverId, entry.thread.id),
      )
    } else {
      const control = this.#scope(provider, accountId).controls.forProvider(provider)
      if (!control.signOutMcpServer) {
        throw new Error(`provider "${provider}" cannot sign out of an MCP server`)
      }
      assertMcpServerArgument(serverId)
      this.#requireProject(projectPath)
      await control.signOutMcpServer(projectPath, serverId)
    }
    await this.#afterProviderMcpChange(provider, projectPath, serverId, {
      ...(active ? { exceptThreadId: active[0] } : {}),
      accountId,
    })
  }

  /**
   * Connects the project's chats on the account to the server again. Without
   * a chat there is no connection, so the project's list is read anew.
   */
  async reconnectMcpServer(
    provider: ProviderId,
    projectPath: string,
    serverId: string,
    accountId?: AccountId,
  ): Promise<void> {
    this.#requireMcpManagement(provider)
    const controls = this.#scope(provider, accountId).controls
    const chats = this.#projectRuntimes(provider, projectPath, accountId).filter(
      ([, entry]) => entry.session.reconnectMcpServer !== undefined,
    )
    const results = await Promise.allSettled(
      chats.map(([threadId, entry]) =>
        this.#withThreadRuntimeOperation(threadId, () =>
          entry.session.reconnectMcpServer!(serverId, entry.thread.id),
        ),
      ),
    )
    controls.providerMcpChanged(provider, projectPath)
    this.#onMcpChanged(provider, projectPath, this.#pushAccount(accountId))
    const failures = results.filter((result) => result.status === 'rejected')
    if (failures.length === 1) throw failures[0]!.reason
    if (failures.length > 1)
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        'Could not reconnect the MCP server in every chat',
      )
  }

  /**
   * Removes a server from the provider's own configuration, which every
   * project and the provider's own tools share. A provider that reloads its
   * configuration hands it to the open chats; the others keep the server
   * until they start again.
   */
  async removeInheritedMcpServer(
    provider: ProviderId,
    projectPath: string,
    serverId: string,
    accountId?: AccountId,
  ): Promise<void> {
    this.#requireMcpManagement(provider)
    assertUserMcpServerId(serverId)
    assertMcpServerArgument(serverId)
    const controls = this.#scope(provider, accountId).controls
    const control = controls.forProvider(provider)
    if (!control.removeInheritedMcpServer) {
      throw new Error(`provider "${provider}" cannot remove an MCP server from its own settings`)
    }
    this.#requireProject(projectPath)
    await control.removeInheritedMcpServer(projectPath, serverId)
    controls.providerMcpChanged(provider, projectPath, { removedServerId: serverId })
    if (PROVIDER_CAPABILITIES[provider].inheritedMcp) {
      await this.reloadMcpServers(provider, projectPath).catch((error: unknown) =>
        this.#onLog(`MCP reload after removing ${serverId} failed: ${errorMessage(error)}`),
      )
    }
    this.#onMcpChanged(provider, projectPath, this.#pushAccount(accountId))
  }

  /**
   * After a sign-in changed outside a chat's own connection: the project's
   * chats on that account reconnect to the server (Codex's, which cannot,
   * reload when they next run), and its list is read anew. Failures only log;
   * the change itself happened.
   */
  async #afterProviderMcpChange(
    provider: ProviderId,
    projectPath: string,
    serverId: string,
    { exceptThreadId, accountId }: { exceptThreadId?: string; accountId?: AccountId | undefined },
  ): Promise<void> {
    const chats = this.#projectRuntimes(provider, projectPath, accountId).filter(
      ([threadId]) => threadId !== exceptThreadId,
    )
    await Promise.all(
      chats.map(async ([threadId, entry]) => {
        if (!entry.session.reconnectMcpServer) return
        try {
          await this.#withThreadRuntimeOperation(threadId, () =>
            entry.session.reconnectMcpServer!(serverId, entry.thread.id),
          )
        } catch (error) {
          this.#onLog(`MCP reconnect of ${serverId} failed: ${errorMessage(error)}`)
        }
      }),
    )
    if (
      PROVIDER_CAPABILITIES[provider].inheritedMcp &&
      chats.some(([, entry]) => !entry.session.reconnectMcpServer)
    ) {
      await this.reloadMcpServers(provider, projectPath).catch((error: unknown) =>
        this.#onLog(`MCP reload after a sign-in change failed: ${errorMessage(error)}`),
      )
    }
    // A sign-in can end after its account was removed: then no list of it is left to renew.
    this.#threadScope({ provider, accountId })?.controls.providerMcpChanged(provider, projectPath)
    this.#onMcpChanged(provider, projectPath, this.#pushAccount(accountId))
  }

  /**
   * The project's chats on one account (absent: the default account), whose
   * MCP sign-ins live in that account's folder.
   */
  #projectRuntimes(
    provider: ProviderId,
    projectPath: string,
    accountId?: AccountId,
  ): Array<[string, AttachedThreadRuntime]> {
    const chats: Array<[string, AttachedThreadRuntime]> = []
    for (const threadId of this.#runtimeThreadIdsByProject.get(provider)?.get(projectPath) ?? []) {
      const entry = this.#threads.get(threadId)
      if (entry && this.#onAccount(entry.thread, accountId)) chats.push([threadId, entry])
    }
    return chats
  }

  /**
   * The person gave up on a sign-in to an MCP server: nothing waits for it any more, and its
   * process ends where it had one of its own. The server may be signed out by now (an agent
   * can drop the old sign-in to start a new one), so its list is read anew.
   */
  async cancelMcpOAuth(provider: ProviderId, projectPath: string, loginId: string): Promise<void> {
    const changed = (accountId: AccountId | undefined) => {
      this.#threadScope({ provider, accountId })?.controls.providerMcpChanged(provider, projectPath)
      this.#onMcpChanged(provider, projectPath, this.#pushAccount(accountId))
    }
    for (const [threadId, pending] of this.#mcpOAuthThreads) {
      if (!pending.logins.has(loginId)) continue
      const entry = this.#threads.get(threadId)
      entry?.session.cancelMcpOAuth?.(loginId)
      this.#finishMcpOAuth(threadId, loginId)
      return changed(entry?.thread.accountId)
    }
    for (const scope of [this.#defaultScope, ...this.#accountScopes.values()]) {
      const cancelled = scope.controls.cancelMcpOAuth(loginId)
      if (!cancelled) continue
      await cancelled
      return changed(scope.accountId)
    }
  }

  /**
   * A chat of the project that answers for the project's views (MCP servers,
   * their sign-in, commands) on one account (absent: the default account).
   * Only a chat on that account qualifies: each account keeps its own MCP
   * tokens and commands in its own folder.
   */
  #findProjectRuntime(
    provider: ProviderId,
    projectPath: string,
    accepts?: (entry: AttachedThreadRuntime) => boolean,
    accountId?: AccountId,
  ): [string, AttachedThreadRuntime] | undefined {
    const threadIds = this.#runtimeThreadIdsByProject.get(provider)?.get(projectPath)
    if (!threadIds) return undefined
    let stale: [string, AttachedThreadRuntime] | undefined
    for (const threadId of threadIds) {
      const entry = this.#threads.get(threadId)
      if (!entry || !this.#onAccount(entry.thread, accountId) || (accepts && !accepts(entry)))
        continue
      // A runtime still waiting to resume does not know the saved MCP servers.
      if (this.#mcpStaleRuntimes.get(threadId) !== entry.session) return [threadId, entry]
      stale ??= [threadId, entry]
    }
    return stale
  }

  /** A provider's MCP command runs in this folder: one of TasteCode's projects, never any path. */
  #requireProject(projectPath: string): void {
    if (!this.#store.project(projectPath)) throw new Error('project is not registered')
  }

  #requireMcpManagement(provider: ProviderId): void {
    assertProviderOffered(provider)
    if (!PROVIDER_CAPABILITIES[provider].managedMcp)
      throw new Error(`provider "${provider}" cannot manage MCP servers yet`)
  }

  /** `accountId` is the account the chat runs as: a server for every project names whose chats get it. */
  #mcpRuntimeOptions(
    provider: ProviderId,
    projectPath: string,
    accountId: AccountId | undefined,
    threadId?: string,
  ): StartOptions {
    if (threadId && this.#confinedThreads.has(threadId)) return { mcpServers: [] }
    const canManage = PROVIDER_CAPABILITIES[provider].managedMcp
    const canInjectSimulator = canManage || PROVIDER_CAPABILITIES[provider].agentTools
    if (!canInjectSimulator) return {}
    // One added here that is switched off is left out: to a provider `enabled: false` is one of
    // its own to hide, and it may not know this name at all.
    const mcpServers = canManage
      ? this.#projectMcpServers(provider, projectPath).filter(
          (server) => server.enabled || !server.transport,
        )
      : []
    const mcpCredentials: Record<string, string> = {}
    for (const server of mcpServers) {
      if (!server.enabled) continue
      const values =
        server.transport.type === 'stdio'
          ? Object.values(server.transport.environment ?? {})
          : Object.values(server.transport.headers ?? {})
      for (const value of values) {
        if (value.source === 'credential' && mcpCredentials[value.credentialRef] === undefined) {
          mcpCredentials[value.credentialRef] = this.#readCredential(value.credentialRef)
        }
      }
    }
    if (canManage) {
      const shared = this.#sharedMcp.launch(provider, accountId)
      mcpServers.push(...shared.servers)
      Object.assign(mcpCredentials, shared.credentials)
    }
    if (threadId !== undefined) {
      const injected = this.#simulatorFor(threadId)
      if (injected && !mcpServers.some((entry) => entry.id === injected.server.id)) {
        mcpServers.push(injected.server)
        Object.assign(mcpCredentials, injected.credentials)
      }
    }
    // The project's own server of the same name, or its turning that name off, goes first.
    for (const server of this.#ownBrowserServers(provider, threadId))
      if (!mcpServers.some((entry) => entry.id === server.id)) mcpServers.push(server)
    if (!canManage && mcpServers.length === 0) return {}
    return { mcpServers, mcpCredentials }
  }

  /** Keeps which connections an agent just started without, for the chat's next turn to say. */
  #noteMissingKeys({ id, provider, accountId }: Thread): void {
    const missing = PROVIDER_CAPABILITIES[provider].managedMcp
      ? this.#sharedMcp.launch(provider, accountId).withoutKey
      : []
    if (missing.length === 0) {
      this.#startedWithout.delete(id)
      return
    }
    const keys = missing.length === 1 ? 'its key is' : 'their keys are'
    const line = `Started without ${new Intl.ListFormat('en-GB').format(missing)}: ${keys} no longer on this computer.`
    // Said once, not each time an agent that was put to rest starts again.
    if (this.#startedWithout.get(id)?.line !== line)
      this.#startedWithout.set(id, { line, told: false })
  }

  #sayMissingKeys(threadId: string, turnId: string): void {
    const without = this.#startedWithout.get(threadId)
    if (!without || without.told) return
    // Neither was given any: one is held to its folder, the other writes to an agent, not a person.
    if (this.#confinedThreads.has(threadId) || this.#subagentParents.has(threadId)) return
    without.told = true
    this.#sayInChat(threadId, without.line, turnId)
  }

  /**
   * The user's own browser, for a chat they write to whose agent takes MCP servers. Not for a
   * sub-agent, which does not get the app's Browser either, nor for a chat held to its folder.
   */
  #ownBrowserServers(provider: ProviderId, threadId: string | undefined): McpServerConfig[] {
    if (!this.#ownBrowser || threadId === undefined) return []
    if (!PROVIDER_CAPABILITIES[provider].managedMcp || this.#confinedThreads.has(threadId))
      return []
    if (this.#store.thread(threadId)?.ownerThreadId !== undefined) return []
    return this.#ownBrowser.servers()
  }

  /** The user connected or disconnected their own browser: every running chat follows, once idle. */
  async ownBrowserChanged(): Promise<void> {
    const running = [...this.#runtimeThreadIdsByProject].flatMap(([provider, projects]) =>
      PROVIDER_CAPABILITIES[provider].managedMcp
        ? [...projects.keys()].map((projectPath) => ({ provider, projectPath }))
        : [],
    )
    await Promise.all(
      running.map(({ provider, projectPath }) =>
        this.#takeUpMcpServers(provider, projectPath).catch((error) =>
          this.#onLog(`[own-browser] ${errorMessage(error)}`),
        ),
      ),
    )
  }

  /** The simulator tools of a chat; a confined one works in its folder only. */
  #simulatorFor(threadId: string) {
    return this.#confinedThreads.has(threadId)
      ? undefined
      : this.#simulatorAgent?.mcpConfigForThread(threadId)
  }

  /** Whether a chat on `provider` gets the agent tools. Synchronous, so other starts keep their timing. */
  #offersAgentTools(provider: ProviderId): boolean {
    return this.#agentTools !== undefined && PROVIDER_CAPABILITIES[provider].agentTools
  }

  /**
   * Adds TasteCode's agent tools as the reserved `tastecode` server for a chat
   * whose provider takes them. Its token names the chat once `threadId` is
   * known; a new chat's caller binds it after the chat exists. A sub-agent's
   * token reaches only the sub-agent tools.
   */
  async #agentToolsOptions(
    provider: ProviderId,
    threadId: string | undefined,
    mcp: StartOptions,
    subagent = false,
  ): Promise<{ options: StartOptions; grant?: AgentToolsGrant }> {
    const endpoint = this.#agentTools
    if (!endpoint || !PROVIDER_CAPABILITIES[provider].agentTools) return { options: mcp }
    if (threadId && this.#confinedThreads.has(threadId)) return { options: mcp }
    let url: string
    try {
      url = await endpoint.url()
    } catch (error) {
      this.#onLog(`[agent-tools] not offered: ${errorMessage(error)}`)
      return { options: mcp }
    }
    const grant = (threadId && this.#agentToolGrants.get(threadId)) || endpoint.grant({ subagent })
    if (threadId) {
      grant.bind(threadId)
      this.#agentToolGrants.set(threadId, grant)
    }
    const server: McpServerConfig = {
      id: AGENT_TOOLS_SERVER_ID,
      enabled: true,
      displayName: `${PRODUCT_NAME} tools`,
      transport: {
        type: 'http',
        url,
        headers: { Authorization: { source: 'credential', credentialRef: AGENT_TOOLS_CREDENTIAL } },
      },
    }
    return {
      options: {
        mcpServers: [
          ...(mcp.mcpServers ?? []).filter((entry) => entry.id !== AGENT_TOOLS_SERVER_ID),
          server,
        ],
        mcpCredentials: { ...mcp.mcpCredentials, [AGENT_TOOLS_CREDENTIAL]: grant.authorization },
      },
      grant,
    }
  }

  #revokeAgentTools(threadId: string): void {
    this.#agentToolGrants.get(threadId)?.revoke()
    this.#agentToolGrants.delete(threadId)
    this.#engineSubagents.delete(threadId)
    this.#computerUse.forget(threadId)
  }

  /**
   * Follows the sub-agents an engine runs itself (no chat of their own here) that the engine
   * reports, from the snapshot it puts on the spawning call. Such a sub-agent calls the agent tools
   * through its parent's connection, as if it were the parent.
   */
  #noteEngineSubagent(threadId: string, item: Item): void {
    const subagent = item.subagent
    if (!subagent || subagent.threadId !== undefined) return
    // The app's own sub-agents and checks have a chat and a session of their own, though their
    // rows name none until it has started.
    if (this.#store.subagents.get(item.id)) return
    let running = this.#engineSubagents.get(threadId)
    if (subagent.state === 'running') {
      if (!running) this.#engineSubagents.set(threadId, (running = new Map()))
      running.set(subagent.id, { itemId: item.id, createdAt: item.createdAt, subagent })
    } else if (running?.delete(subagent.id) && running.size === 0) {
      this.#engineSubagents.delete(threadId)
      this.#moveToPicked(threadId)
    }
  }

  /** Whether computer use is available, turned on, and which chats control the computer. */
  computerUseStatus(): ComputerUseStatus {
    return this.#computerUse.status()
  }

  /** Turning it off also ends every chat's control and permission. */
  setComputerUseEnabled(enabled: boolean): ComputerUseStatus {
    return this.#computerUse.setEnabled(enabled)
  }

  /**
   * A paired phone gave the chat new input: a computer-use permission given at the computer
   * does not cover it, so the chat's next action asks again.
   */
  withdrawComputerUse(threadId: string): void {
    this.#computerUse.withdraw(threadId)
  }

  /** The user's Stop: one chat's control (and its turn), or every chat's. */
  stopComputerUse(threadId?: string): ComputerUseStatus {
    return this.#computerUse.stop(threadId)
  }

  /**
   * The device tools, held back while the provider reports a sub-agent of its own: that one calls
   * through its chat's connection, and only the chat itself may use the user's devices.
   */
  #fleetToolsOfChats(fleet: FleetToolsBroker): FleetToolsBroker {
    const chat = (caller: AgentToolsCaller) => {
      if (this.#engineSubagents.has(caller.threadId))
        throw new AgentToolError(
          'Devices are not available while a sub-agent of this chat is running. Try again when it is done.',
        )
      return caller
    }
    return {
      offered: (caller) => fleet.offered(caller),
      list: async (caller) => fleet.list(chat(caller)),
      run: async (caller, args) => fleet.run(chat(caller), args),
      runs: async (caller, args) => fleet.runs(chat(caller), args),
    }
  }

  /** The chat's running turn, for computer use; only a chat the user talks to may use it. */
  #computerUseTurn(threadId: string): string {
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined) throw new AgentToolError('This chat is closed.')
    if (
      stored.ephemeral ||
      this.#subagentParents.has(threadId) ||
      this.#sideParents.has(threadId)
    ) {
      throw new AgentToolError(
        'Only the chat the user talks to can use the computer, not a sub-agent or a side chat.',
      )
    }
    // A call through this chat's connection may come from one of the provider's own
    // sub-agents, which the server cannot tell from the chat: nothing uses the computer while
    // the provider REPORTS one running. A sub-agent it does not report (several from one call,
    // nested, or reported late) is not covered and acts under the chat's permission.
    if (this.#engineSubagents.has(threadId)) {
      throw new AgentToolError(
        'Computer use is not available while a sub-agent of this chat is running. Continue without it, or try again when it is done.',
      )
    }
    const turnId = this.#activeTurnIds.get(threadId)
    if (turnId === undefined) throw new AgentToolError('Computer use works from a running turn.')
    return turnId
  }

  /**
   * Right after a launch a provider's sign-in reads as the last launch left it
   * until this launch's own read answers (ProviderControls). A chat's start or
   * send waits for that read and is refused when it says signed out, so a
   * sign-in that ended since never starts a turn; what was written stays with
   * the client. Undefined, so nothing waits at all, once that read has
   * answered or when the account's sign-in was never answered that way.
   */
  #launchSignInWait(
    provider: ProviderId,
    agent: string | undefined,
    accountId: AccountId | undefined,
  ): Promise<void> | undefined {
    if (agent !== undefined) return undefined
    // Only scopes that exist can have answered a sign-in; none is made here.
    const scope =
      accountId === undefined || accountId === DEFAULT_ACCOUNT_ID
        ? this.#defaultScope
        : this.#accountScopes.get(accountScopeKey(provider, accountId))
    const pending = scope?.controls.launchSignIn(provider)
    if (!pending) return undefined
    return (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const signedIn = await Promise.race([
        pending,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), LAUNCH_SIGN_IN_WAIT_MS)
          timer.unref?.()
        }),
      ]).finally(() => clearTimeout(timer))
      if (signedIn === false) {
        throw new Error(
          `You're not signed in to ${PROVIDER_NAMES[provider]}. Sign in, then send it again.`,
        )
      }
    })()
  }

  async account(provider: ProviderId, agent?: string, accountId?: AccountId): Promise<Account> {
    const scope = this.#scope(provider, sourceAccount(agent, accountId))
    const account = await scope.controls.forProvider(provider).account(agent)
    if (agent === undefined) {
      // A sign-in or switch in the provider's own CLI shows up only here, and
      // another account may offer other models.
      const { identity, switched } = accountRead(scope.modelListAccounts.get(provider), account)
      scope.modelListAccounts.set(provider, identity)
      if (switched) {
        scope.modelLists.invalidate(provider)
        this.#signInChanged(provider, scope.accountId)
      }
    } else this.#agentsSignedIn.set(`${provider}:${agent}`, account.signedIn)
    return account
  }

  /** A running turn may finish, but no new prompt can use the previous credentials. */
  #signInChanged(provider: ProviderId, accountId: AccountId = DEFAULT_ACCOUNT_ID): void {
    if (!PROVIDER_CAPABILITIES[provider].signInReadAtStart) return
    for (const [id, entry] of this.#threads) {
      const thread = entry.thread
      if (
        thread.provider !== provider ||
        !this.#onAccount(thread, accountId) ||
        this.#store.thread(id)?.agent !== undefined
      )
        continue
      this.#staleSignIns.add(entry.session)
      if (this.#canReleaseIdleRuntime(id, this.#store.queuedThreadIds()))
        this.#releaseIdleRuntime(id)
    }
  }

  /**
   * A chat's agent refused a run because its account is signed out: that account's sign-in
   * is read again once, so Settings › Agents and the chat's note show it without waiting for
   * the held answer to run out.
   */
  #signInRefused(threadId: string): void {
    const thread = this.#store.thread(threadId)
    if (!thread) return
    const { controls } = this.#scope(thread.provider, sourceAccount(thread.agent, thread.accountId))
    void controls
      .recheckAccount(thread.provider, thread.agent)
      .catch((error: unknown) =>
        this.#onLog(`Could not read the sign-in again: ${errorMessage(error)}`),
      )
  }

  /**
   * The id the chat's model list has for a model its agent named by its own: a list may show an
   * alias. Undefined when the list has no such model or is not read yet; a chat set to a model
   * outside its list would run on the default one. Clients list models for the active account
   * only: a chat on another one whose list was never read has the list the picker shows.
   */
  #listedModel(
    { provider, agent, accountId }: StoredThread,
    model: SwitchedModel,
  ): string | undefined {
    const scope = this.#threadScope({ provider, accountId: sourceAccount(agent, accountId) })
    const models =
      scope?.modelLists.peek(provider, agent) ??
      (agent === undefined ? this.#heldModelList(provider) : undefined) ??
      []
    const same =
      models.find((entry) => entry.id === model.id) ??
      models.find(
        (entry) =>
          model.family !== undefined &&
          entry.family === model.family &&
          entry.generation === model.generation,
      )
    return same?.id
  }

  /** Spends a reset the account earned, in its own folder; absent, the default account's. */
  async consumeRateLimitReset(
    provider: ProviderId,
    idempotencyKey: string,
    creditId?: string,
    accountId?: AccountId,
  ): Promise<{ outcome: 'reset' | 'nothingToReset' | 'noCredit' | 'alreadyRedeemed' }> {
    const { controls } = this.#scope(provider, accountId)
    const consume = controls.forProvider(provider).consumeRateLimitReset
    if (!consume) throw new Error(`provider "${provider}" cannot consume a rate-limit reset`)
    return consume(idempotencyKey, creditId)
  }

  async usageLimitSource(
    provider: ProviderId,
    intent?: UsageReadIntent,
    accountId?: AccountId,
  ): Promise<ProviderLimitSource> {
    const scope = this.#scope(provider, accountId)
    return withAccount(await scope.controls.forProvider(provider).usageLimitSource(intent), scope)
  }

  /** The provider's held limits, without starting a read; see ProviderControl. */
  heldLimitSource(
    provider: ProviderId,
    intent?: UsageReadIntent,
    accountId?: AccountId,
  ): ProviderLimitSource | undefined {
    const scope = this.#scope(provider, accountId)
    const held = scope.controls.forProvider(provider).heldLimitSource(intent)
    return held && withAccount(held, scope)
  }

  /**
   * The provider's accounts as one pool, from the limits already held for each; it
   * never asks a vendor. An account whose folder is gone shows as unavailable.
   */
  accountPool(provider: ProviderId): ResultOf<'accounts.pool'> {
    const listed = this.#accounts.accounts?.(provider) ?? []
    const accounts: readonly ProviderAccount[] =
      listed.length > 0
        ? listed
        : [{ id: DEFAULT_ACCOUNT_ID, provider, label: DEFAULT_LABEL, managed: false }]
    // Whoever reads the pool is told which account is meant, not the label it was made with.
    const names = accountNames(provider, accounts)
    const members = accounts.map((kept) => {
      const account = { ...kept, label: names.get(kept.id) ?? kept.label }
      const weights = this.#accounts.planWeights?.(provider, account.plan)
      try {
        const source = this.heldLimitSource(provider, 'background', account.id)
        return { account, weights, source }
      } catch {
        return { account, weights, source: undefined, unavailable: true }
      }
    })
    return accountPool(provider, members, Date.now(), (limitId) =>
      this.#accounts.overallLimit ? this.#accounts.overallLimit(provider, limitId) : true,
    )
  }

  /**
   * A new chat the user did not pin moves off an account whose last sign-in
   * check said signed out when another account of the provider was last seen
   * signed in, the first in the provider's order (default first). Only held
   * readings: no sign-in check starts here, and without one the account stays.
   * A pinned account and a custom harness keep theirs.
   */
  #awayFromSignedOut(
    provider: ProviderId,
    pinned: AccountId | undefined,
    chosen: AccountId,
    agent: string | undefined,
  ): AccountId {
    if (pinned !== undefined || agent !== undefined) return chosen
    const accounts = this.#accounts.accounts?.(provider) ?? []
    if (accounts.length < 2 || this.#heldSignIn(provider, chosen) !== false) return chosen
    const signedIn = accounts.find(
      (account) => account.id !== chosen && this.#heldSignIn(provider, account.id) === true,
    )
    if (!signedIn) return chosen
    this.#onLog(
      `[accounts] new ${provider} chat starts on ${signedIn.id}: ${chosen} was last seen signed out`,
    )
    return signedIn.id
  }

  /** Signs in as the account, in its own folder; absent, the default account. */
  async startLogin(
    provider: ProviderId,
    accountId?: AccountId,
  ): Promise<{ loginId: string; authUrl?: string }> {
    const start = this.#scope(provider, accountId).controls.forProvider(provider).startLogin
    if (!start) throw new Error(`provider "${provider}" cannot sign in yet`)
    return start()
  }

  async cancelLogin(provider: ProviderId, loginId: string, accountId?: AccountId): Promise<void> {
    await this.#scope(provider, accountId).controls.forProvider(provider).cancelLogin?.(loginId)
  }

  async useApiKey(provider: ProviderId, apiKey: string, accountId?: AccountId): Promise<Account> {
    const use = this.#scope(provider, accountId).controls.forProvider(provider).useApiKey
    if (!use) throw new Error(`provider "${provider}" cannot sign in yet`)
    return use(apiKey)
  }

  async signOut(provider: ProviderId, agent?: string, accountId?: AccountId): Promise<void> {
    const scope = this.#scope(provider, sourceAccount(agent, accountId))
    await scope.controls.forProvider(provider).signOut(agent)
  }

  async voiceStatus(provider: ProviderId): Promise<{
    available: boolean
    reason?: 'provider_unsupported' | 'sign_in_required' | 'unsupported_auth' | 'codex_too_old'
  }> {
    return this.#voice.status(provider)
  }

  async transcribeVoice(input: ParamsOf<'voice.transcribe'>): Promise<{ text: string }> {
    if (this.#voiceRequests.has(input.requestId)) {
      throw new Error('A voice transcription with this request id is already running.')
    }
    const controller = new AbortController()
    this.#voiceRequests.set(input.requestId, controller)
    try {
      const text = await this.#voice.transcribe(input, controller.signal)
      return { text }
    } finally {
      this.#voiceRequests.delete(input.requestId)
    }
  }

  cancelVoice(requestId: string): void {
    this.#voiceRequests.get(requestId)?.abort()
  }

  /**
   * `options.accountId` pins the chat to that provider account; absent, the
   * provider's active one. The chat runs as that account from then on.
   *
   * `options.confined`: the chat never gets the app's own tools (sub-agents, browser,
   * schedules, simulators), so its work stays in its folder and with its agent.
   */
  async startThread(
    provider: ProviderId,
    workspacePath: string,
    options: StartOptions & {
      accountId?: AccountId | undefined
      /** An earlier chat whose conversation this one carries on. */
      continueFrom?: string | undefined
      firstPrompt?: string | undefined
      confined?: boolean | undefined
    } = {},
  ): Promise<Thread> {
    const resolved = resolveWorkspacePath(workspacePath)
    if (this.#panicStopping) throw new Error('task start cancelled by panic stop')
    // Before the base-branch switch below, which would move the user's checkout
    // for a chat that can never start.
    assertProviderOffered(provider)
    this.#assertFolderExists(resolved)
    this.#assertNotBeingRemoved(resolved)
    return this.#projectGenerations.run(resolved, async (project) => {
      const generation = {
        dispose: this.#disposeGeneration,
        panic: this.#panicGeneration,
        project,
      }
      // An agent whose program exits before it has started is named, with where to look.
      const start = () =>
        this.#startThread(provider, workspacePath, options, generation).catch((error: unknown) => {
          throw agentStartFailure(error, this.#sourceName(provider, options.agent))
        })
      if (options.isolate) return start()
      const owner = `start-${crypto.randomUUID()}`
      this.#checkoutAccess.beginStart(resolved, owner)
      try {
        if (!options.baseRef) return await start()
        if (options.baseRef !== 'HEAD') {
          const branch = await currentBranch(resolved)
          // A git that timed out on a busy machine says nothing about the
          // checkout. Switching on that guess timed out as well and failed the
          // chat ("could not switch to main"); starting where it is does not.
          if (branch === undefined || branch === options.baseRef) return await start()
        }
      } finally {
        this.#checkoutAccess.endTurn(owner)
      }
      // Prevent a restore or turn from slipping between branch selection and
      // attaching the new runtime. Branch selection is a server operation.
      return this.#checkoutAccess.exclusive(resolved, async () => {
        if (options.baseRef) await switchWorkspaceBranch(resolved, options.baseRef)
        return start()
      })
    })
  }

  /**
   * A chat carries on an earlier one whose conversation the server still has,
   * on any provider: the conversation goes into its first prompt as text, so
   * it does not depend on the earlier provider's session. It is checked before
   * an agent starts.
   */
  #assertContinuable(earlierId: string): void {
    const earlier = this.#store.thread(earlierId)
    if (!earlier || earlier.ephemeral) {
      throw new Error('The chat to continue does not exist any more.')
    }
  }

  /**
   * The provider session a chat's conversation can be carried on from, where
   * its provider saved it: undefined while the session lacks part of the
   * conversation (a handover, a continuation or a restore not sent yet) or a
   * turn is still writing to it.
   */
  #savedSession(threadId: string, ended?: AgentSession): SavedSession | undefined {
    const stored = this.#store.thread(threadId)
    if (
      !stored ||
      stored.ephemeral ||
      this.#sideParents.has(threadId) ||
      this.isTurnRunning(threadId) ||
      this.#store.threadNeedsHandover(threadId) ||
      this.#store.threadNeedsContinueContext(threadId) ||
      this.#store.threadNeedsRestoreContext(threadId)
    )
      return undefined
    try {
      const accountHome = threadAccountHome(this.#accounts, stored)
      const through = (this.#threads.get(threadId)?.session ?? ended)?.savedThrough?.()
      return {
        providerSessionId: stored.providerSessionId ?? stored.id,
        ...(accountHome === undefined ? {} : { accountHome }),
        ...(through === undefined ? {} : { through }),
      }
    } catch {
      // Its account was removed: nothing is left to carry on.
      return undefined
    }
  }

  /**
   * A session that starts with the conversation of a saved one, or undefined
   * when the provider cannot carry that session on; the conversation then
   * goes as text with the first prompt.
   */
  async #carryOn(
    runtime: ProviderRuntime,
    workspacePath: string,
    saved: SavedSession | undefined,
    options: StartOptions,
  ): Promise<{ thread: Thread; session: AgentSession } | undefined> {
    if (!saved || !runtime.fork) return undefined
    try {
      return await runtime.fork(workspacePath, saved, options)
    } catch (error) {
      if (error instanceof StartupCleanupError) throw error
      this.#onLog(`[carry] the conversation goes as text instead: ${errorMessage(error)}`)
      return undefined
    }
  }

  /**
   * A chat that continues an isolated one gets a checkout of its own, made from
   * the earlier chat's branch; two chats never share one. Whatever the earlier
   * chat had not committed is copied into it, and the earlier checkout is only
   * read. Undefined when there was nothing to carry.
   */
  async #carryEarlierChanges(
    earlierId: string,
    worktree: Worktree,
  ): Promise<'carried' | 'kept' | undefined> {
    const earlier = this.#store.thread(earlierId)?.worktreePath
    if (earlier === undefined) return undefined
    let result
    try {
      result = await carryUncommittedChanges(privateCheckoutPath(earlier), worktree)
    } catch (error) {
      result = { carried: false, reason: errorMessage(error) } as const
    }
    if (result === undefined) return undefined
    if (result.carried) return 'carried'
    this.#onLog(`[continue] uncommitted changes stay in ${earlier}: ${result.reason}`)
    return 'kept'
  }

  /** A new checkout gets the project's local files (`.env`); a chat starts without them too. */
  async #bringLocalFiles(worktree: Worktree): Promise<void> {
    await copyLocalFiles(worktree).catch((error: unknown) =>
      this.#onLog(`[worktree] local files not copied: ${errorMessage(error)}`),
    )
  }

  /** The folder a continued chat worked in, when its project is another one than `projectPath`. */
  #movedFrom(earlierId: string, projectPath: string): string | undefined {
    const earlier = this.#store.thread(earlierId)
    if (!earlier) return undefined
    const key = (folder: string) => {
      const full = path.resolve(resolveWorkspacePath(folder))
      return process.platform === 'win32' ? full.toLowerCase() : full
    }
    if (key(earlier.projectPath) === key(projectPath)) return undefined
    return earlier.worktreePath ?? earlier.projectPath
  }

  /**
   * Where the uncommitted changes of the chat this one continues went, for its
   * first prompt and its note. Undefined when there were none to carry.
   */
  earlierChanges(threadId: string): EarlierChanges | undefined {
    const thread = this.#store.thread(threadId)
    if (thread?.continuedChanges === 'carried') return { carried: true }
    if (thread?.continuedChanges !== 'kept' || thread.continuedFrom === undefined) return undefined
    const keptIn = this.#store.thread(thread.continuedFrom)?.worktreePath
    // A checkout discarded since holds nothing any more, so the prompt names none.
    return keptIn !== undefined && existsSync(keptIn) ? { carried: false, keptIn } : undefined
  }

  /**
   * Moves an open chat to another provider, agent or account. The chat keeps
   * its id, conversation and checkout. A session starts at the new place
   * first; only once it runs does the chat's own session stop, so a chat
   * whose move fails stays where it was. A move to another account of the
   * same provider carries the provider's own session on there; any other move
   * sends the conversation with the next prompt (see `#handoverPrompt`). A
   * notice in the transcript marks the move.
   */
  async changeProvider(threadId: string, target: MoveTarget): Promise<Thread> {
    this.#staysAfterCrash(threadId)
    return this.#changeProvider(threadId, target)
  }

  /** The move itself, also one the chat makes by itself (`#goToPicked`). */
  async #changeProvider(threadId: string, target: MoveTarget): Promise<Thread> {
    const stored = this.#store.thread(threadId)
    if (!stored || !sameAgent(stored, target) || this.#accountMoves.has(threadId))
      return this.#moveThread(threadId, target)
    const queueWaited = this.#queueWaitsForUser(threadId)
    const move = this.#moveThread(threadId, target)
    this.#accountMoves.set(threadId, {
      to: target.accountId,
      done: move.then(() => undefined, errorMessage),
    })
    let thread: Thread
    try {
      thread = await move
    } catch (error) {
      this.#accountMoves.delete(threadId)
      // Whoever made a pick that failed decides about the queue (see #goToPicked).
      const picked = this.#store.nextAccount(threadId)
      if (picked === undefined || picked !== target.accountId) {
        void this.#drainQueue(threadId)
        this.#subagents.resultsReady(threadId)
      }
      throw error
    }
    this.#accountMoves.delete(threadId)
    // Prompts that waited for the user still do: he changed the account, and sent nothing.
    if (queueWaited && !this.#incomingSubmissions.has(threadId))
      this.#holdQueue(threadId, 'a move to another account')
    void this.#drainQueue(threadId)
    this.#subagents.resultsReady(threadId)
    return thread
  }

  /**
   * Another account of its agent, picked for a chat whose turn may still run. An idle chat moves
   * now. Otherwise the pick is kept, over a restart too, and the chat moves by itself once the
   * turn has ended, before its queue goes on; `stop` ends the turn for it. The account the chat
   * is on takes a pick back. Resolves whether the chat still waits to move.
   */
  async switchAccount(
    threadId: string,
    target: MoveTarget,
    when: 'afterTurn' | 'stop',
  ): Promise<boolean> {
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined) throw new Error(`no such thread: ${threadId}`)
    this.#staysAfterCrash(threadId)
    if (!sameAgent(stored, target))
      throw new Error('Wait for the current turn to finish, or stop it, before the chat moves.')
    const accountId = accountForNewThread(
      this.#accounts,
      target.provider,
      target.agent,
      target.accountId,
    )
    const moving = this.#accountMoves.has(threadId)
    if (!moving && this.#onAccount(stored, accountId)) {
      this.#staysOnAccount(threadId)
      return false
    }
    if (!moving && !this.#holdsMove(threadId)) {
      this.#pickAccount(threadId, undefined)
      const generations = [this.#panicGeneration, this.#disposeGeneration]
      try {
        await this.#changeProvider(threadId, target)
        return false
      } catch (error) {
        // Its agent began to work by itself meanwhile: the chat moves after that turn.
        if (this.#moveCancelled(generations) || !this.#holdsMove(threadId)) throw error
      }
    }
    // Said now rather than when the turn has ended and nobody looks.
    await this.#assertAccountTakes(stored, accountId, target.model)
    this.#pickAccount(threadId, accountId)
    if (when === 'stop') {
      this.#leavesHelpers.add(threadId)
      // After a Stop there is nothing more to stop: what was written since goes along.
      if (this.isTurnRunning(threadId) || this.#drainingQueues.has(threadId))
        await this.interrupt(threadId)
      // Its agent is only being brought back: that ends, and the prompt it is for goes along.
      else if (this.#resumingThreads.has(threadId)) this.#runtimeGenerations.invalidate(threadId)
    }
    const waits = this.#moveToPicked(threadId)
    const now = this.#store.thread(threadId)
    // The move failed, or the pick was taken back, while the turn ended.
    if (!waits && !(now && this.#onAccount(now, accountId)))
      throw new Error('The chat stays on its account.')
    return waits
  }

  /** A pick taken back: what waited for the move goes on where the chat is. */
  #staysOnAccount(threadId: string): void {
    if (this.#store.nextAccount(threadId) === undefined) return
    this.#pickAccount(threadId, undefined)
    void this.#drainQueue(threadId)
    this.#subagents.resultsReady(threadId)
  }

  /** Whether Stop all, or the app's end, came since these were read. */
  #moveCancelled([panic, dispose]: number[]): boolean {
    return panic !== this.#panicGeneration || dispose !== this.#disposeGeneration
  }

  #pickAccount(threadId: string, accountId: AccountId | undefined, moved = false): void {
    this.#leavesHelpers.delete(threadId)
    if (this.#store.nextAccount(threadId) === accountId && !moved) return
    this.#store.setNextAccount(threadId, accountId)
    this.#onAccountPick(threadId, moved)
  }

  /** What a chat finishes on its account before it moves to the one picked for it. */
  #holdsMove(threadId: string): boolean {
    return (
      this.#panicStopping ||
      this.isTurnRunning(threadId) ||
      this.#drainingQueues.has(threadId) ||
      this.#restoringThreads.has(threadId) ||
      this.#reviewingDiffs.has(threadId) ||
      this.#resumingForPrompt.has(threadId) ||
      (this.#ownHelpersWork(threadId) && !this.#leavesHelpers.has(threadId))
    )
  }

  /**
   * Whether helpers inside the agent's own process work, or their report is still to come: they
   * end with that process. The app's sub-agents have their own, and go on through a move.
   */
  #ownHelpersWork(threadId: string): boolean {
    const session = this.#threads.get(threadId)?.session
    return (
      this.#engineSubagents.has(threadId) ||
      (session?.backgroundAgents?.().length ?? 0) > 0 ||
      session?.hasPendingBackgroundAgentReport?.() === true
    )
  }

  /**
   * Whether the chat has an account picked that it is not on yet. Begins the move when nothing
   * holds it any more, so the queue and a new prompt go on there.
   */
  #moveToPicked(threadId: string): boolean {
    if (this.#disposeGeneration > 0) return false
    const accountId = this.#store.nextAccount(threadId)
    if (accountId === undefined) return false
    if (this.#accountMoves.has(threadId)) return true
    const stored = this.#store.thread(threadId)
    if (stored && this.#onAccount(stored, accountId)) {
      this.#staysOnAccount(threadId)
      return false
    }
    if (!this.#holdsMove(threadId)) void this.#goToPicked(threadId, accountId, true)
    return true
  }

  /** Makes a picked move; resolves why the chat stays where it is, if it does. */
  async #goToPicked(
    threadId: string,
    accountId: AccountId,
    /** Nobody waits for the answer: the chat says why it stays. */
    say: boolean,
  ): Promise<string | undefined> {
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined || this.#onAccount(stored, accountId)) {
      if (stored) this.#pickAccount(threadId, undefined)
      return undefined
    }
    const { model, effort, serviceTier } = this.#store.threadSettings(threadId)
    const { provider, agent } = stored
    const generations = [this.#panicGeneration, this.#disposeGeneration]
    try {
      await this.#changeProvider(threadId, {
        provider,
        agent,
        accountId,
        model,
        effort,
        serviceTier,
      })
      return undefined
    } catch (error) {
      // Stop all and the app's end cancel the move, not the pick: the next prompt makes it.
      if (this.#moveCancelled(generations)) return errorMessage(error)
      // Another account was picked meanwhile, and the chat goes there.
      if (!this.#store.thread(threadId) || this.#store.nextAccount(threadId) !== accountId)
        return errorMessage(error)
      // Its agent began to work by itself meanwhile: the chat moves after that turn.
      if (this.#holdsMove(threadId)) return errorMessage(error)
      // What waits was meant for the other account, so it stays for the user to send.
      this.#holdQueue(threadId, 'a move to another account that failed')
      this.#pickAccount(threadId, undefined)
      if (say)
        this.#record(threadId, {
          type: 'item.completed',
          item: {
            id: `notice-${crypto.randomUUID()}`,
            turnId: '',
            type: 'notice',
            status: 'completed',
            text: `The chat stays on its account. ${errorMessage(error)}`,
            createdAt: Date.now(),
          },
        })
      this.#subagents.resultsReady(threadId)
      return errorMessage(error)
    }
  }

  /** Lets a prompt wait for the chat's move to another account; undefined when there is none. */
  #movedFirst(threadId: string): Promise<void> | undefined {
    const accountId = this.#store.nextAccount(threadId)
    const under = this.#accountMoves.get(threadId)
    const to = under ? under.to : accountId
    const move =
      under?.done ??
      (accountId === undefined || this.#holdsMove(threadId)
        ? undefined
        : this.#goToPicked(threadId, accountId, false))
    return move?.then((failed) => {
      if (failed === undefined) return undefined
      if (this.#panicStopping) throw new Error(failed)
      // The agent began to work by itself: the prompt waits as during any other turn.
      if (this.#holdsMove(threadId)) return undefined
      // Another account was picked meanwhile, and it goes there.
      const next = this.#store.nextAccount(threadId)
      if (next !== undefined && next !== to) return this.#movedFirst(threadId)
      throw new Error(failed)
    })
  }

  /**
   * An account can take a chat on only while it is signed in and offers the chat's model. Read
   * from what is held; only a held "signed out" is asked again, as the user may just have signed
   * in. An account that is at its limit takes it: the reading may be old, and it says so itself.
   */
  async #assertAccountTakes(
    stored: StoredThread,
    accountId: AccountId,
    model: string | undefined,
  ): Promise<void> {
    const { provider, agent } = stored
    if (agent !== undefined) return
    if (this.#heldSignIn(provider, accountId) === false) {
      const signedIn = await withTimeout(
        this.account(provider, undefined, accountId),
        SUBAGENT_ACCOUNT_CHECK_MS,
      ).then(
        (account) => account.signedIn,
        () => false,
      )
      if (!signedIn)
        throw new Error('That account is signed out. Sign in to it in Settings, then switch again.')
    }
    if (
      model !== undefined &&
      this.#heldOffersModel(provider, accountId, model) === false &&
      this.#heldOffersModel(provider, stored.accountId ?? DEFAULT_ACCOUNT_ID, model) === true
    )
      throw new Error(
        'That account does not offer the model of this chat. Pick another model, then switch again.',
      )
  }

  async #moveThread(threadId: string, target: MoveTarget): Promise<Thread> {
    if (this.#panicStopping) throw new Error('The move was cancelled by panic stop.')
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined) throw new Error(`no such thread: ${threadId}`)
    if (stored.ephemeral || this.#sideParents.has(threadId)) {
      throw new Error('A Side chat stays with the provider of its chat.')
    }
    if (target.provider === 'api') {
      throw new Error('A chat cannot move to an API connection.')
    }
    const accountId = accountForNewThread(
      this.#accounts,
      target.provider,
      target.agent,
      target.accountId,
    )
    if (
      stored.provider === target.provider &&
      stored.agent === target.agent &&
      (stored.accountId ?? DEFAULT_ACCOUNT_ID) === accountId
    ) {
      throw new Error('The chat already runs there.')
    }
    if (this.#changingProvider.has(threadId)) {
      throw new Error('This chat is already moving to another provider.')
    }
    const accountOnly = sameAgent(stored, target)
    this.#assertCanChangeProvider(threadId, accountOnly)
    // Taken before the first wait: a second move that came in meanwhile passed the check
    // above, then stopped this one's new session and took the chat.
    this.#changingProvider.add(threadId)
    const off = new AbortController()
    this.#moveStarts.set(threadId, off)
    const panicGeneration = this.#panicGeneration
    const disposeGeneration = this.#disposeGeneration
    try {
      const approvalChange = this.#approvalChanges.get(threadId)
      if (approvalChange) {
        await approvalChange.catch(() => undefined)
        // The chat may have been closed, or started a turn, while the mode changed.
        const current = this.#store.thread(threadId)
        if (!current || current.closedAt !== undefined)
          throw new Error(`no such thread: ${threadId}`)
        this.#assertCanChangeProvider(threadId, accountOnly)
      }
      if (accountOnly) await this.#assertAccountTakes(stored, accountId, target.model)
      // The agent of a turn stopped just now may still work, and write how the turn ended; one
      // that does not end it is ended itself, and is asked here what it saved.
      const leaving = this.#threads.get(threadId)?.session
      await this.#settlingStops.get(threadId)?.ended.done
      // One only brought back ahead is not waited for: it would answer nobody.
      if (this.#preparedThread === threadId) this.#dropPrepared()
      // A resume already under way would attach the session the chat leaves.
      await this.#resumingThreads.get(threadId)?.catch(() => undefined)
      await this.#runtimeStops.get(threadId)?.catch(() => undefined)
      // The next agent is told the whole conversation, also what an earlier move hid.
      await this.#store.returnHiddenImportsOf(threadId)
      this.#assertCheckoutWhole(stored)
      const workspacePath = stored.worktreePath ?? resolveWorkspacePath(stored.projectPath)
      if (!stored.worktreePath) this.#assertFolderExists(workspacePath)
      const runtime = this.#runtimeFor(
        target.provider,
        this.#onLog,
        existingAccountHome(this.#accounts, target.provider, accountId),
      )
      const approval =
        target.approval ??
        this.#threadApprovals.get(threadId) ??
        this.#store.threadApproval(threadId)
      const startOptions: StartOptions = {
        ...(target.agent ? { agent: target.agent } : {}),
        ...(target.model ? { model: target.model } : {}),
        ...(target.effort ? { effort: target.effort } : {}),
        ...(target.serviceTier ? { serviceTier: target.serviceTier } : {}),
        ...(approval ? { approval } : {}),
        ...this.#sessionStart(target.provider, undefined, { threadId }),
        ...(this.#offersAgentTools(target.provider)
          ? (
              await this.#agentToolsOptions(
                target.provider,
                threadId,
                this.#mcpRuntimeOptions(target.provider, stored.projectPath, accountId, threadId),
              )
            ).options
          : this.#mcpRuntimeOptions(target.provider, stored.projectPath, accountId, threadId)),
        ...this.#contextRuntimeOptions(target.provider, target.agent, accountId),
        cancel: off.signal,
      }
      // Another account of the same provider can take the session itself.
      const saved = accountOnly ? this.#savedSession(threadId, leaving) : undefined
      let started
      let carried = false
      try {
        if (off.signal.aborted) throw new Error(MOVE_STOPPED)
        started = await this.#carryOn(runtime, workspacePath, saved, startOptions)
        carried = started !== undefined
        if (!started && off.signal.aborted) throw new Error(MOVE_STOPPED)
        started ??= await runtime.start(workspacePath, startOptions)
      } catch (error) {
        const why = off.signal.aborted ? new Error(MOVE_STOPPED) : undefined
        if (!(error instanceof StartupCleanupError)) throw why ?? error
        void this.#stopFailedStartup(threadId, workspacePath, error).catch((stopError: unknown) =>
          this.#onLog(`[startup] agent still not stopped: ${errorMessage(stopError)}`),
        )
        throw why ?? error.startError
      }
      const nativeId = started.thread.id
      const moved = mapProviderSession(threadId, started)
      const stopStarted = async (reason: string) => {
        // It holds a copy of the conversation, which is not to come back as a chat of its own.
        if (carried) this.#store.leaveCopiedSession(target.provider, nativeId)
        await this.#disposeSession(moved.session).catch((error: unknown) =>
          this.#onLog(`Could not stop the session a chat did not move to: ${errorMessage(error)}`),
        )
        throw new Error(reason)
      }
      if (panicGeneration !== this.#panicGeneration || this.#panicStopping) {
        return await stopStarted('The move was cancelled by panic stop.')
      }
      if (off.signal.aborted) return await stopStarted(MOVE_STOPPED)
      const current = this.#store.thread(threadId)
      if (
        disposeGeneration !== this.#disposeGeneration ||
        !current ||
        current.closedAt !== undefined
      ) {
        return await stopStarted('The chat was closed while it moved.')
      }
      try {
        this.#assertCanChangeProvider(threadId, accountOnly)
      } catch (error) {
        return await stopStarted(errorMessage(error))
      }
      // Stop the session the chat leaves before the new one is attached, so
      // two agents never answer for one chat. A stop that fails is tried
      // again: macOS can refuse to signal a process group that is going away.
      let stopFailure: unknown
      for (const wait of [0, 250, 1_000]) {
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
        try {
          await (stopFailure === undefined
            ? this.#disposeThreadRuntime(threadId, 'disconnect')
            : this.#stopThreadProvider(threadId))
          stopFailure = undefined
          break
        } catch (error) {
          stopFailure = error
        }
      }
      if (stopFailure !== undefined) {
        return await stopStarted(
          `The current agent did not stop, so the chat stays where it is: ${errorMessage(stopFailure)}`,
        )
      }
      try {
        this.#store.moveThreadToProvider(threadId, {
          provider: target.provider,
          ...(target.agent ? { agent: target.agent } : {}),
          ...(accountId === DEFAULT_ACCOUNT_ID ? {} : { accountId }),
          providerSessionId: nativeId,
          carried,
        })
      } catch (error) {
        return await stopStarted(errorMessage(error))
      }
      if (carried) this.#carriedThreads.add(threadId)
      const thread = onAccount(moved.thread, accountId)
      this.#attachThread(thread, moved.session, stored.projectPath, runtime.resume !== undefined)
      if (approval) {
        this.#threadApprovals.set(threadId, approval)
        this.#store.setThreadApproval(threadId, approval)
      }
      this.#markIdleRuntimeEligible(threadId)
      this.#record(threadId, {
        type: 'item.completed',
        item: {
          id: `notice-${crypto.randomUUID()}`,
          turnId: '',
          type: 'notice',
          status: 'completed',
          notice: {
            kind: 'provider',
            provider: target.provider,
            ...(target.agent ? { agent: target.agent } : {}),
            ...(accountId === DEFAULT_ACCOUNT_ID ? {} : { accountId }),
            ...(target.model ? { model: target.model } : {}),
            ...(accountOnly ? { accountOnly: true as const } : {}),
          },
          createdAt: Date.now(),
        },
      })
      if (approval) await this.#subagentsFollowApproval(threadId)
      // A pick of this account is made; one made meanwhile, of any other, comes next.
      if (!accountOnly || this.#store.nextAccount(threadId) === accountId)
        this.#pickAccount(threadId, undefined, accountOnly)
      return thread
    } finally {
      this.#changingProvider.delete(threadId)
      if (this.#moveStarts.get(threadId) === off) this.#moveStarts.delete(threadId)
    }
  }

  /**
   * A handover turn that ends stopped or failed before the agent produced
   * anything may never have reached it, as when its CLI could not start; the
   * next prompt then carries the handover again. Context sent twice costs
   * little, context missing costs the work.
   */
  #watchHandoverTurn(threadId: string, event: DomainEvent): void {
    const watched = this.#handoverTurns.get(threadId)
    if (!watched) return
    if (
      (event.type === 'item.started' || event.type === 'item.completed') &&
      event.item.turnId === watched.turnId &&
      event.item.role !== 'user' &&
      event.item.type !== 'error'
    ) {
      watched.answered = true
    } else if (event.type === 'item.delta' && event.turnId === watched.turnId) {
      watched.answered = true
    } else if (event.type === 'turn.completed' && event.turnId === watched.turnId) {
      this.#handoverTurns.delete(threadId)
      if (event.status === 'completed' || watched.answered || !this.#store.thread(threadId)) return
      if (!watched.carried) {
        this.#store.rearmThreadHandover(threadId)
      } else if (event.status === 'failed') {
        // The provider would not take on what another account saved, as when
        // Codex cannot read reasoning another account encrypted. A fresh
        // session gets the conversation as a handover instead.
        this.#store.rearmThreadHandover(threadId)
        this.#failedCarries.add(threadId)
      }
    }
  }

  /**
   * What the person wants remembered, for an agent that does not know the list as it is now: the
   * note that goes behind this message, and the mark that says later that it was told. A run sent
   * here from another computer is told nothing: the list is about this one's chats.
   */
  #memoryToTell(threadId: string, text: string): { note: string; mark: string } | undefined {
    const thread = this.#store.thread(threadId)
    if (!this.#memories || !thread || this.#confinedThreads.has(threadId)) return undefined
    const memories = this.#memories.of(thread.projectPath)
    const mark = memoryMark(memories)
    if (mark === this.#store.memoryTold(threadId)) return undefined
    const { readsSkillNames } = PROVIDER_CAPABILITIES[thread.provider]
    if (runsAsCommand(text, readsSkillNames)) return undefined
    const canKeep = this.#agentToolGrants.has(threadId) && !this.#subagentParents.has(threadId)
    return { mark, note: memoryNote(memories, { canKeep }) }
  }

  /** A chat of the person's whose agent works now, and what they typed in this turn's messages. */
  #chatThatKeeps(threadId: string): ReturnType<MemoryToolsHost['chat']> {
    const thread = this.#store.thread(threadId)
    const turnId = this.#activeTurnIds.get(threadId)
    if (
      !thread ||
      turnId === undefined ||
      thread.closedAt !== undefined ||
      thread.ephemeral ||
      thread.ownerThreadId !== undefined ||
      this.#sideParents.has(threadId) ||
      this.#subagentParents.has(threadId) ||
      this.#confinedThreads.has(threadId)
    )
      return undefined
    const { projectPath } = thread
    return {
      projectPath,
      standalone: isChatFolder(chatFoldersRoot(), projectPath) || isBorrowedChatFolder(projectPath),
      turnId,
      typed: this.#latestUserPrompts.get(threadId)?.typed ?? [],
    }
  }

  /** The line that says what was kept. The window offers Undo on it by `memory`. */
  #sayRemembered(threadId: string, turnId: string, memory: Remembered): void {
    this.#record(threadId, {
      type: 'item.completed',
      item: {
        id: `memory-${crypto.randomUUID()}`,
        turnId,
        type: 'notice',
        status: 'completed',
        text: `Remembered for ${memory.projectPath === undefined ? 'every' : 'this'} project: ${memory.text}`,
        memory,
        createdAt: Date.now(),
      },
    })
  }

  /**
   * Notes that a chat was told the list once its agent has answered the message that carried it.
   * Before that the message is only on its way: a turn that fails at a sign-in, a limit or the
   * network may never have reached the agent, and the next message then carries the list again.
   * One that joined a running turn is answered when that turn has come to its end.
   */
  #watchMemoryTurn(threadId: string, event: DomainEvent): void {
    if (saysCompacted(event)) {
      this.#memoryTurns.delete(threadId)
      this.#saveMemoryTold(() => this.#store.tellMemoryAgain(threadId))
      return
    }
    const watched = this.#memoryTurns.get(threadId)
    if (!watched) return
    if (event.type === 'turn.completed') {
      if (event.turnId !== watched.turnId) return
      this.#memoryTurns.delete(threadId)
      // Again after an answer: the provider may have named its session only since.
      if (event.status === 'completed' || watched.answered)
        this.#saveMemoryTold(() => this.#store.noteMemoryTold(threadId, watched.mark))
      return
    }
    if (watched.answered || watched.steered) return
    const answers =
      event.type === 'item.delta'
        ? event.turnId === watched.turnId
        : (event.type === 'item.started' || event.type === 'item.completed') &&
          event.item.turnId === watched.turnId &&
          event.item.role !== 'user' &&
          // A notice can say that the service did not answer and is asked again.
          event.item.type !== 'error' &&
          event.item.type !== 'notice'
    if (!answers) return
    watched.answered = true
    this.#saveMemoryTold(() => this.#store.noteMemoryTold(threadId, watched.mark))
  }

  /**
   * The list goes to a chat's agent now. Until it answers nobody can say whether it has it: a
   * stopped or refused message can be in its conversation all the same. So whatever the list is
   * by then, the next message tells it, also when it is as it was before, or empty.
   */
  #memoryGoesOut(threadId: string): void {
    this.#memoryTurns.delete(threadId)
    this.#saveMemoryTold(() => this.#store.noteMemoryTold(threadId, UNSURE_TOLD))
  }

  /** What an agent says must not be lost, nor a message held up, because this can't be written. */
  #saveMemoryTold(save: () => void): void {
    try {
      save()
    } catch (error) {
      this.#onLog(`[memory] what a chat was told is not saved: ${errorMessage(error)}`)
    }
  }

  /**
   * What has to be settled before a chat may move to another provider. Prompts that wait name a
   * model of the agent they were written for, so they go along only to another account of it.
   */
  #assertCanChangeProvider(threadId: string, accountOnly: boolean): void {
    // A prompt on its way out of the queue is a turn that has not begun yet.
    if (this.isTurnRunning(threadId) || this.#drainingQueues.has(threadId)) {
      throw new Error('Wait for the current turn to finish, or stop it, before the chat moves.')
    }
    if (!accountOnly && this.#hasQueuedTurns(threadId)) {
      throw new Error('Send or remove the queued prompts before the chat moves.')
    }
    if (this.#restoringThreads.has(threadId) || this.#reviewingDiffs.has(threadId)) {
      throw new Error('Wait for the restore or the change review to finish before the chat moves.')
    }
  }

  /**
   * An agent starts only in a project folder that is still there. Spawned in
   * one that was moved or deleted, it fails with ENOENT, which reads as a
   * missing program and sends the user to reinstall the agent. A private
   * checkout has its own check; a folder made for a chat without a project is
   * left as it was.
   */
  #assertFolderExists(folder: string): void {
    if (this.#folderExists(folder) || isChatFolder(chatFoldersRoot(), folder)) return
    throw new Error(goneFolderMessage(folder))
  }

  async switchBranch(
    workspacePath: string,
    branch: string,
    check?: (path: string) => Promise<void>,
  ) {
    const resolved = resolveWorkspacePath(workspacePath)
    return this.#checkoutAccess.exclusive(resolved, () =>
      switchWorkspaceBranch(resolved, branch, check),
    )
  }

  /** Run a git write such as a commit while no chat works in this checkout or starts to. */
  async whileCheckoutIdle<T>(checkout: string, operation: () => Promise<T>): Promise<T> {
    return this.#checkoutAccess.exclusive(checkout, operation)
  }

  async #startThread(
    provider: ProviderId,
    workspacePath: string,
    {
      confined = false,
      ...options
    }: StartOptions & {
      accountId?: AccountId | undefined
      continueFrom?: string | undefined
      firstPrompt?: string | undefined
      confined?: boolean | undefined
    },
    generation: { dispose: number; panic: number; project: OperationGeneration },
  ): Promise<Thread> {
    const ownTools = !options.ephemeral && !confined
    const simulatorThreadKey = ownTools ? `${provider}-${crypto.randomUUID()}` : undefined
    const accountId = this.#awayFromSignedOut(
      provider,
      options.accountId,
      // Without one named, the account the user made active. Never one picked by how much room
      // it has: going round accounts by itself can go against a provider's terms.
      accountForNewThread(this.#accounts, provider, options.agent, options.accountId),
      options.agent,
    )
    const mcp = confined
      ? { mcpServers: [] }
      : this.#mcpRuntimeOptions(provider, workspacePath, accountId, simulatorThreadKey)
    // Awaited only when offered, so other starts keep their timing.
    const agentTools =
      ownTools && this.#offersAgentTools(provider)
        ? await this.#agentToolsOptions(provider, undefined, mcp)
        : { options: mcp, grant: undefined }
    try {
      const thread = await this.#launchThread(
        provider,
        workspacePath,
        { ...options, accountId },
        generation,
        agentTools.options,
        simulatorThreadKey,
      )
      if (confined) this.#confinedThreads.add(thread.id)
      if (agentTools.grant) {
        agentTools.grant.bind(thread.id)
        this.#agentToolGrants.set(thread.id, agentTools.grant)
      }
      return thread
    } catch (error) {
      if (simulatorThreadKey !== undefined) {
        this.#simulatorAgent?.onThreadClosed(simulatorThreadKey)
      }
      agentTools.grant?.revoke()
      throw error
    }
  }

  async #launchThread(
    provider: ProviderId,
    workspacePath: string,
    {
      accountId,
      firstPrompt,
      continueFrom,
      ...options
    }: StartOptions & {
      accountId: AccountId
      continueFrom?: string | undefined
      firstPrompt?: string | undefined
    },
    generation: { dispose: number; panic: number; project: OperationGeneration },
    mcpOptions: StartOptions,
    simulatorThreadKey?: string,
  ): Promise<Thread> {
    const cancelled = () =>
      generation.dispose !== this.#disposeGeneration ||
      generation.panic !== this.#panicGeneration ||
      generation.project.cancelled ||
      options.cancel?.aborted === true
    if (cancelled()) throw new Error('task start cancelled by shutdown or panic stop')
    const signIn = this.#launchSignInWait(provider, options.agent, accountId)
    if (signIn) {
      await signIn
      if (cancelled()) throw new Error('task start cancelled by shutdown or panic stop')
    }
    const accountHome = existingAccountHome(this.#accounts, provider, accountId)
    if (continueFrom !== undefined) this.#assertContinuable(continueFrom)
    // The id has to exist before the worktree, and the worktree before the
    // agent — it is the directory the agent will be spawned in.
    const threadId = simulatorThreadKey ?? `${provider}-${crypto.randomUUID()}`
    const resolvedWorkspacePath = resolveWorkspacePath(workspacePath)
    // Beside a chat with a checkout of its own: it works there, in that chat's project.
    const host = checkoutOwner(this.#store, resolvedWorkspacePath)
    const projectPath = host?.projectPath ?? workspacePath
    const runtime = this.#runtimeFor(provider, this.#onLog, accountHome)
    const runtimeOptions = {
      ...options,
      ...this.#sessionStart(provider, options.instructions, {
        skills: !options.ephemeral,
        threadId: simulatorThreadKey,
      }),
      ...mcpOptions,
      ...this.#contextRuntimeOptions(provider, options.agent, accountId),
    }
    const worktree = options.isolate
      ? await createWorktree(resolvedWorkspacePath, threadId, this.#worktreeRoot, options.baseRef)
      : undefined
    if (worktree) await this.#bringLocalFiles(worktree)
    const continuedChanges =
      worktree && continueFrom !== undefined
        ? await this.#carryEarlierChanges(continueFrom, worktree)
        : undefined
    const directory = worktree?.workPath ?? worktree?.path ?? resolvedWorkspacePath
    if (cancelled()) {
      if (worktree) await removeWorktree(worktree, true)
      throw new Error('task start cancelled by shutdown or panic stop')
    }

    // A chat that continues another of the same provider carries its session on;
    // one on another provider gets the conversation in its first prompt only.
    // So does one in another project: a copied session would go on working in the
    // folder it was about, and has no place to be told otherwise.
    const saved =
      continueFrom !== undefined &&
      options.agent === undefined &&
      this.#movedFrom(continueFrom, projectPath) === undefined &&
      this.#store.thread(continueFrom)?.provider === provider
        ? this.#savedSession(continueFrom)
        : undefined
    let started
    let carried = false
    const early = this.#snapshotEarly(directory)
    try {
      started = await this.#carryOn(runtime, directory, saved, runtimeOptions)
      carried = started !== undefined
      started ??= await runtime.start(directory, runtimeOptions)
    } catch (error) {
      if (error instanceof StartupCleanupError) {
        // The agent may still be running in the new checkout. Keep the session
        // for shutdown to retry, and remove the checkout only after it stops.
        void this.#stopFailedStartup(threadId, directory, error)
          .then(() => early?.over)
          .then(() => (worktree ? removeWorktree(worktree, true) : undefined))
          .catch((stopError: unknown) =>
            this.#onLog(`[startup] agent still not stopped: ${errorMessage(stopError)}`),
          )
        throw error.startError
      }
      // A worktree for a session that never started is litter, and the next
      // attempt would trip over it. Windows removes no folder that git still reads.
      if (worktree) {
        await early?.over
        await removeWorktree(worktree, true).catch(() => undefined)
      }
      throw error
    }

    const { session } = started
    const thread = onAccount(started.thread, accountId)
    if (simulatorThreadKey !== undefined) {
      this.#simulatorAgent?.rebindThread(simulatorThreadKey, thread.id)
    }
    if (cancelled()) {
      if (simulatorThreadKey !== undefined) this.#simulatorAgent?.onThreadClosed(thread.id)
      this.#checkoutAccess.retainStopping(directory, thread.id)
      await this.#stopThreadProvider(thread.id, session)
      // Its folder may be about to go with its project.
      await early?.over
      if (worktree) await removeWorktree(worktree, true)
      throw new Error('task start cancelled by shutdown or panic stop')
    }
    try {
      this.#store.addProject(projectPath)
      this.#store.addThread(
        {
          id: thread.id,
          // The project is the repository, not the private checkout. A session
          // still belongs to the folder the user chose.
          projectPath,
          provider,
          ...(options.agent ? { agent: options.agent } : {}),
          ...(thread.accountId ? { accountId: thread.accountId } : {}),
          ...(continueFrom === undefined ? {} : { continuedFrom: continueFrom }),
          ...(continuedChanges === undefined ? {} : { continuedChanges }),
          title: 'New session',
          createdAt: thread.createdAt,
          ...(worktree
            ? {
                worktreePath: directory,
                worktreeBranch: worktree.branch,
              }
            : // Without a branch: the checkout stays the other chat's.
              host
              ? { worktreePath: directory }
              : {}),
        },
        firstPrompt,
      )
    } catch (error) {
      // Nothing records this session. Stop it through the tracked path so a
      // failed stop stays owned, and remove its checkout only once it stopped.
      this.#checkoutAccess.retainStopping(directory, thread.id)
      await this.#stopThreadProvider(thread.id, session)
        .then(() => (worktree ? removeWorktree(worktree, true) : undefined))
        .catch((cleanupError: unknown) =>
          this.#onLog(`[startup] agent cleanup failed: ${errorMessage(cleanupError)}`),
        )
      throw error
    }
    // Attach before any further storage read so a failure there leaves the
    // session owned by the thread rather than by nobody.
    this.#attachThread(thread, session, projectPath, runtime.resume !== undefined, worktree)
    if (early)
      this.#earlySnapshots.set(thread.id, {
        ...early,
        goodUntil: Date.now() + FIRST_PROMPT_FOLLOWS_MS,
      })
    if (carried) {
      // Its session already holds the earlier conversation.
      this.#store.clearThreadContinueContext(thread.id)
      if (continueFrom !== undefined) this.#store.carryMemoryTold(continueFrom, thread.id)
      this.#carriedThreads.add(thread.id)
    }
    const autoSettleDays = this.#store.sidebarSettings().autoSettleDays
    this.#onLifecycleScheduleChanged(
      autoSettleDays === null ? 'later' : thread.createdAt + autoSettleDays * 24 * 60 * 60 * 1_000,
    )
    if (options.approval) {
      this.#threadApprovals.set(thread.id, options.approval)
      this.#store.setThreadApproval(thread.id, options.approval)
    }
    return thread
  }

  /**
   * Starts one temporary conversation at the current parent boundary.
   *
   * This deliberately uses the same adapter start path for every provider.
   * Native fork APIs are uneven and would make Side chat silently weaker on
   * exactly the providers the shared UI promises to support.
   */
  async startSideThread(
    parentThreadId: string,
    options: Pick<StartOptions, 'model' | 'serviceTier' | 'effort' | 'approval'> = {},
    viewId?: string,
    connection?: object,
  ): Promise<Thread> {
    const start = this.#ensureSideThread(parentThreadId, options)
    if (!viewId) return start
    clearTimeout(this.#sideViews.get(viewId)?.expiry)
    const view: SideChatView = { parent: parentThreadId, start, released: false, connection }
    this.#sideViews.set(viewId, view)
    try {
      const thread = await start
      view.threadId = thread.id
      return thread
    } catch (error) {
      if (this.#sideViews.get(viewId) === view) this.#sideViews.delete(viewId)
      throw error
    }
  }

  /**
   * Re-attaches a reconnected window to a Side chat view this server still holds.
   * It never starts one: after a restart, or once the view expired, the chat is gone.
   */
  async reclaimSideThread(
    parentThreadId: string,
    viewId: string,
    connection?: object,
  ): Promise<Thread> {
    const view = this.#sideViews.get(viewId)
    if (!view || view.released || view.parent !== parentThreadId)
      throw new Error('Side chat view not found')
    clearTimeout(view.expiry)
    view.connection = connection
    const thread = await view.start
    if (this.#sideViews.get(viewId) !== view || view.released)
      throw new Error('Side chat view not found')
    return thread
  }

  async #ensureSideThread(
    parentThreadId: string,
    options: Pick<StartOptions, 'model' | 'serviceTier' | 'effort' | 'approval'>,
  ): Promise<Thread> {
    if (this.#panicStopping) throw new Error('Side chat start cancelled by panic stop')
    const existingId = this.#sideThreads.get(parentThreadId)
    const existing = existingId ? this.#threads.get(existingId) : undefined
    if (existing) return existing.thread
    if (existingId) {
      this.#sideThreads.delete(parentThreadId)
      this.#forgetSideParent(existingId)
    }

    const starting = this.#startingSideThreads.get(parentThreadId)
    if (starting) return starting
    const pending = this.#createSideThread(parentThreadId, options).finally(() => {
      if (this.#startingSideThreads.get(parentThreadId) === pending) {
        this.#startingSideThreads.delete(parentThreadId)
      }
      this.#pruneIdleThreadRuntimes()
    })
    this.#startingSideThreads.set(parentThreadId, pending)
    return pending
  }

  async #createSideThread(
    parentThreadId: string,
    options: Pick<StartOptions, 'model' | 'serviceTier' | 'effort' | 'approval'>,
  ): Promise<Thread> {
    const panicGeneration = this.#panicGeneration
    const disposeGeneration = this.#disposeGeneration
    const assertCurrent = () => {
      if (
        panicGeneration !== this.#panicGeneration ||
        disposeGeneration !== this.#disposeGeneration
      )
        throw new Error('Side chat start cancelled by shutdown or panic stop')
    }
    // The main chat's own process is not needed: a Side chat reads its saved
    // history. Resuming it cost a second agent process (about 300 MB for
    // Claude Code) and, for Codex, 10-15 s before the Side chat could start.
    const storedParent = this.#store.thread(parentThreadId)
    if (!storedParent) throw new Error(`no such thread: ${parentThreadId}`)
    if (storedParent.ephemeral) throw new Error('Side chat cannot be opened inside Side chat.')
    const parentHistory = (await this.#conversation(parentThreadId)).entries

    const provider = storedParent.provider
    const workspacePath =
      storedParent.worktreePath ?? resolveWorkspacePath(storedParent.projectPath)
    const approval =
      options.approval ??
      this.#threadApprovals.get(parentThreadId) ??
      this.#store.threadApproval(parentThreadId) ??
      'ask'
    // Side chat runs as the main chat's account.
    const accountHome = threadAccountHome(this.#accounts, storedParent)
    const runtime = this.#runtimeFor(provider, this.#onLog, accountHome)
    this.#assertCheckoutWhole(storedParent)
    if (!storedParent.worktreePath) this.#assertFolderExists(workspacePath)
    const runtimeOptions: StartOptions = {
      ...options,
      approval,
      ...(storedParent.agent ? { agent: storedParent.agent } : {}),
      ...this.#sessionStart(provider, sideChatInstructionsFromReplay(parentHistory), {
        skills: false,
        person: true,
        threadId: parentThreadId,
      }),
      ...this.#mcpRuntimeOptions(
        provider,
        storedParent.projectPath,
        storedParent.accountId,
        parentThreadId,
      ),
      ...this.#contextRuntimeOptions(provider, storedParent.agent, storedParent.accountId),
    }

    let started: Awaited<ReturnType<ProviderRuntime['start']>> | undefined
    try {
      assertCurrent()
      started = await runtime.start(workspacePath, runtimeOptions)
      const { session } = started
      const thread = onAccount(started.thread, storedParent.accountId)
      this.#saveSideHistoryTombstone(thread)
      assertCurrent()
      const currentParent = this.#store.thread(parentThreadId)
      if (!currentParent || currentParent.closedAt !== undefined) {
        throw new Error('The main chat closed while Side chat was starting.')
      }
      this.#store.addThread({
        id: thread.id,
        projectPath: storedParent.projectPath,
        provider,
        ...(storedParent.agent ? { agent: storedParent.agent } : {}),
        ...(thread.accountId ? { accountId: thread.accountId } : {}),
        title: 'Side chat',
        createdAt: thread.createdAt,
        ephemeral: true,
        parentThreadId,
        ...(storedParent.worktreePath ? { worktreePath: storedParent.worktreePath } : {}),
      })
      // Only a new side chat inherits its starting choices. Reopening one must
      // keep any model changes already made inside it.
      this.#store.setThreadSettings(thread.id, options)
      this.#sideThreads.set(parentThreadId, thread.id)
      this.#sideParents.set(thread.id, parentThreadId)
      this.#attachThread(thread, session, storedParent.projectPath, runtime.resume !== undefined)
      this.#threadApprovals.set(thread.id, approval)
      this.#store.setThreadApproval(thread.id, approval)
      return thread
    } catch (error) {
      if (error instanceof StartupCleanupError) {
        // No Side chat exists yet, so the stop is owned by a key of its own.
        void this.#stopFailedStartup(
          `side-start-${crypto.randomUUID()}`,
          workspacePath,
          error,
        ).catch((stopError: unknown) =>
          this.#onLog(`[startup] agent still not stopped: ${errorMessage(stopError)}`),
        )
        throw error.startError
      }
      await started?.session.dispose()
      const sideThreadId = started?.thread.id
      if (sideThreadId) {
        this.#forgetSideParent(sideThreadId)
        if (this.#store.thread(sideThreadId)?.ephemeral) {
          this.#store.forgetWorktree(sideThreadId)
          this.#store.deleteThread(sideThreadId)
          this.forgetDeletedThread(sideThreadId)
        }
      }
      if (this.#sideThreads.get(parentThreadId) === sideThreadId) {
        this.#sideThreads.delete(parentThreadId)
      }
      throw error
    }
  }

  /**
   * The sub-agents TasteCode started for a chat, and those its engine runs itself and that work
   * now, newest first: a client that has not read the chat knows of the second kind by this only.
   */
  subagents(threadId: string): ThreadSubagent[] {
    const own = this.#subagents.list(threadId)
    const engine = [...(this.#engineSubagents.get(threadId)?.values() ?? [])]
    return engine.length ? [...own, ...engine].sort((a, b) => b.createdAt - a.createdAt) : own
  }

  /** What the chat works towards, if anything. */
  until(threadId: string): ThreadUntil | null {
    return this.#until.view(threadId)
  }

  /** Works towards a command that passes: see until.ts. */
  setUntil(threadId: string, command: string, rounds?: number, deviceId?: string): ThreadUntil {
    if (this.#panicStopping) throw new Error('Everything is being stopped. Try again.')
    const stored = this.#store.thread(threadId)
    if (!stored || stored.ephemeral || stored.closedAt !== undefined)
      throw new Error('This chat is closed.')
    this.#assertFolderExists(this.#repoPath(threadId))
    const until = this.#until.set(threadId, command, rounds, deviceId)
    this.#takeBackQueuedUntil(threadId)
    return until
  }

  stopPhoneChecks(deviceId: string): void {
    for (const id of this.#until.ownedBy(deviceId)) this.stopUntil(id)
  }

  stopUntil(threadId: string): void {
    this.#until.stop(threadId)
    this.#takeBackQueuedUntil(threadId)
  }

  /** What still waits in the chat's queue for a command the chat no longer works towards goes. */
  #takeBackQueuedUntil(threadId: string): void {
    const draining = this.#drainingQueues.get(threadId)
    if (draining?.queueId.startsWith(UNTIL_PROMPT_PREFIX)) this.#takenBack.add(draining.queueId)
    const queued = this.#queueEntries(threadId).filter((one) =>
      one.id.startsWith(UNTIL_PROMPT_PREFIX),
    )
    for (const { id } of queued) this.deleteQueuedTurn(threadId, id)
  }

  /**
   * Whether the chat's agent has finished and nothing waits to go to it (see UntilHost). A turn
   * can end before its start has returned, or while a queued prompt is still being handed over:
   * no later turn's end tells that those are done, so they are waited for here.
   */
  async #standsAt(threadId: string): Promise<'rests' | 'busy' | 'held'> {
    // What a turn's end sets off (the queue going on) has begun after this.
    await Promise.resolve()
    for (let busy = this.#underWay(threadId); busy; busy = this.#underWay(threadId)) await busy
    if (this.isTurnRunning(threadId)) return 'busy'
    // Nothing sends what still waits now: a Stop or a restart held it, or it could not start.
    return this.#hasQueuedTurns(threadId) ? 'held' : 'rests'
  }

  /** What is under way in a chat beside its turn, if anything. */
  #underWay(threadId: string): Promise<unknown> | undefined {
    const incoming = this.#incomingSubmissions.get(threadId)
    return (
      this.#turnStartBarriers.get(threadId)?.done ??
      this.#drainingQueues.get(threadId)?.ended.done ??
      this.#settlingStops.get(threadId)?.ended.done ??
      this.#restoringThreads.get(threadId) ??
      (incoming && Promise.allSettled(incoming)) ??
      // Their results start the chat again: until then its agent has only paused.
      this.#subagents.settled(threadId)
    )
  }

  /**
   * The app's own prompt towards a command that passes, on the setup the chat shows. Taking the
   * folder's checkpoint or the chat's session up again can take seconds, in which the user may
   * stop the work: then it is not sent, and a turn the agent was only beginning ends.
   */
  async #promptUntil(threadId: string, text: string, signal: AbortSignal): Promise<void> {
    const { approval: _approval, ...options } = this.#store.threadSettings(threadId)
    const id = `${UNTIL_PROMPT_PREFIX}${crypto.randomUUID()}`
    const takeBack = () => this.#takenBack.add(id)
    signal.addEventListener('abort', takeBack, { once: true })
    try {
      const sent = await this.trackSubmission(threadId, () =>
        this.submitTurn(threadId, text, [], options, id),
      )
      if (!sent.queued) await this.#endTakenBack(threadId, id, sent.turnId)
    } catch (error) {
      // What the user wrote meanwhile waits behind it.
      if (this.#takenBack.has(id)) void this.#drainQueue(threadId)
      throw error
    } finally {
      signal.removeEventListener('abort', takeBack)
      this.#takenBack.delete(id)
    }
  }

  /** Keeps a prompt from the agent that was stopped on its way there. */
  #refuseTakenBack(submissionId: string | undefined): void {
    if (submissionId !== undefined && this.#takenBack.has(submissionId))
      throw new Error('The work towards the command was stopped.')
  }

  /** Ends the turn of a prompt that was stopped while the agent was beginning it. */
  async #endTakenBack(threadId: string, submissionId: string, turnId: string): Promise<void> {
    const entry = this.#threads.get(threadId)
    if (entry && this.#takenBack.has(submissionId) && this.#activeTurnIds.get(threadId) === turnId)
      await this.#endRunningTurn(threadId, entry)
  }

  /** A line of the app's own, between turns unless one is named. */
  #sayInChat(threadId: string, text: string, turnId = ''): void {
    if (!this.#store.thread(threadId)) return
    this.#record(threadId, {
      type: 'item.completed',
      item: {
        id: `notice-${crypto.randomUUID()}`,
        turnId,
        type: 'notice',
        status: 'completed',
        text,
        createdAt: Date.now(),
      },
    })
  }

  /**
   * Has another agent look over what a finished turn changed, for the user. Returns the row
   * that shows it; what goes wrong before it starts is thrown.
   */
  checkTurn(threadId: string, check: Omit<SubagentCheckSpec, 'task'>): string {
    if (this.#panicStopping) throw new Error('Everything is being stopped. Try again.')
    const stored = this.#store.thread(threadId)
    if (!stored || stored.ephemeral || stored.closedAt !== undefined)
      throw new Error('This chat is closed.')
    if (this.#activeTurnIds.get(threadId) === check.turnId)
      throw new Error('This turn is still running.')
    const items = projectHistoryItems(this.#store.turnHistory(threadId, check.turnId)).filter(
      (item) => item.turnId === check.turnId && !item.subagent?.check,
    )
    const task = turnCheckTask(items, this.#store.turnDiff(threadId, check.turnId))
    if (task === undefined) throw new Error('This turn changed no files.')
    return this.#subagents.startCheck(threadId, { ...check, task })
  }

  /** The user stops a check of a turn. */
  stopCheck(threadId: string, itemId: string): Promise<void> {
    return this.#subagents.stopCheck(threadId, itemId)
  }

  /** A check asked for something; nobody sits beside it, so the answer is no. */
  #declineCheck(threadId: string, request: { approval: string } | { question: string }): void {
    try {
      if ('approval' in request)
        this.#get(threadId).session.respondToApproval(request.approval, 'deny')
      else this.respondToUserInput(threadId, request.question, {})
    } catch (error) {
      this.#onLog(`Could not answer a check of ${threadId}: ${errorMessage(error)}`)
    }
  }

  /**
   * Goes on with the sub-agents the app closed under, once the server is up, and saves the
   * checkouts of the ones that ended with it.
   */
  async continueSubagents(): Promise<void> {
    this.#subagents.continueAfterRestart()
    for (const threadId of this.#store.subagentsWithCheckout()) {
      const folder = this.#subagentCheckout(threadId)?.path
      if (folder === undefined || !existsSync(folder)) continue
      await this.#subagents.settleLeftCheckout(threadId)
    }
  }

  /**
   * This server started, and what the last one's end cut off is settled. `crashed`: the desktop
   * says that it ended by itself. `cut`: the chats whose turn ended with it. They and the ones
   * that lost background work with it then go on (`goOnAfterCrash`), unless they waited for an
   * answer: what they asked stands above their card.
   */
  noteStart({ crashed, cut }: { crashed: boolean; cut: readonly string[] }): void {
    // A version that did not note it leaves them all in doubt: they wait.
    this.#heldBefore = new Set(this.#store.heldQueues() ?? this.#store.queuedThreadIds())
    this.#refusedPrompts = this.#store.refusedPrompts()
    this.#saveHeldQueues()
    if (!crashed) return this.#afterCrash.started(undefined)
    const chats = new Set([...cut, ...this.#background.endedAtStart()])
    this.#afterCrash.started(
      [...chats].filter(
        (threadId) =>
          this.#store.thread(threadId)?.ephemeral === false && !this.#store.askedWhenCut(threadId),
      ),
    )
  }

  /** The server serves: after a crash the chats it cut off go on by themselves in a moment. */
  goOnAfterCrash(loadHistory: (threadId: string) => Promise<void>): void {
    this.#loadBeforeGoingOn = loadHistory
    this.#afterCrash.begin()
  }

  /**
   * Why a chat a crash cut off must not go on by itself now; undefined when it may. What holds
   * it leaves its card with Continue, or shows that the person or the chat was faster.
   */
  #holdsAfterCrash(threadId: string): string | undefined {
    if (this.#store.subagentSettings().continueAfterRestart === false) return 'it is switched off'
    const stored = this.#store.thread(threadId)
    if (!stored) return 'it was deleted'
    if (stored.closedAt !== undefined || stored.lifecycle.state !== 'active')
      return 'it was put away'
    // The app goes on with its sub-agents' chats itself, and a Side chat ends with the app.
    if (stored.ephemeral || stored.ownerThreadId !== undefined) return 'it is no chat of its own'
    if (this.#panicStopping) return 'everything is being stopped'
    const status = this.inboxStatus(threadId)
    if (status === 'approval' || status === 'input') return 'it waits for an answer'
    if (this.#heldQueues.has(threadId)) return 'messages wait in it'
    if (this.#heldBefore.has(threadId) && this.#hasQueuedTurns(threadId))
      return 'messages wait in it'
    if (
      this.isTurnRunning(threadId) ||
      this.#drainingQueues.has(threadId) ||
      this.#settlingStops.has(threadId) ||
      this.#changingProvider.has(threadId) ||
      this.#restoringThreads.has(threadId) ||
      this.#reviewingDiffs.has(threadId)
    )
      return 'it works already'
    // A turn nobody asked for would end the Undo, and with it the messages taken back.
    if (this.#store.hasRestoreUndo(threadId)) return 'its last restore can still be undone'
    // A turn read from the agent's own saved session, as at this start, tells nothing of ours,
    // but that the person went on in the agent's own program when it began after ours ended.
    const latest = this.#store.latestTurnState(threadId, { own: true })
    if (latest?.importedAt !== undefined && latest.importedAt >= latest.endedAt)
      return 'it went on in the agent’s own program'
    const cut = latest?.status === 'restart_interrupted'
    // Behind a turn that was cut off they waited for its end, which comes now. At rest they
    // waited for the person already.
    if (!cut && this.#hasQueuedTurns(threadId)) return 'messages wait in it'
    if (latest && !cut) {
      if (!this.#background.lostOfAgent(threadId)) return 'nothing is left to go on with'
      // As with sub-agents that finish: not after a Stop or a failure, or beside a plan.
      if (latest.status !== 'completed' || latest.plan)
        return 'its last turn was stopped, failed or made a plan'
    }
    const account = this.#store.nextAccount(threadId) ?? stored.accountId ?? DEFAULT_ACCOUNT_ID
    if (stored.agent === undefined && this.#heldSignIn(stored.provider, account) === false)
      return 'its account is signed out'
    if (this.#accountFull(stored.provider, account)) return 'its account is at its limit'
    return undefined
  }

  /**
   * The person took the chat over, stopped it or put it away: it does not go on by itself any
   * more. A start under way is refused before its prompt reaches the agent.
   */
  #staysAfterCrash(threadId: string): void {
    this.#afterCrash.overtaken(threadId)
    const goingOn = this.#goingOn.get(threadId)
    if (goingOn) this.#takenBack.add(goingOn)
  }

  /**
   * What Continue on the chat's card does, without the person: a turn on the chat's own settings
   * whose prompt says what was lost. Anything sent to the chat before that turn runs takes its
   * place (`#takenBack`).
   */
  async #goOnByItself(threadId: string): Promise<void> {
    const id = `${WENT_ON_PREFIX}${crypto.randomUUID()}`
    const { approval: _approval, ...options } = this.#store.threadSettings(threadId)
    // A turn that only planned goes on planning.
    const latest = this.#store.latestTurnState(threadId, { own: true })
    const plan = latest?.status === 'restart_interrupted' && latest.plan
    this.#goingOn.set(threadId, id)
    try {
      await this.submitTurn(
        threadId,
        WENT_ON_LINE,
        [],
        { ...options, ...(plan ? { plan: true } : {}) },
        id,
      )
      // What waits behind it goes once it ends, no longer when the person sends again.
      if (this.#hasQueuedTurns(threadId)) this.#pushQueue(threadId)
    } catch (error) {
      // It is no use to them: they wait for the person as after any restart.
      if (
        !this.#takenBack.has(id) &&
        !this.isTurnRunning(threadId) &&
        !this.#drainingQueues.has(threadId)
      )
        this.#holdQueue(threadId, 'a restart')
      throw error
    } finally {
      this.#goingOn.delete(threadId)
      // What was sent meanwhile may wait behind it.
      if (this.#takenBack.delete(id)) void this.#drainQueue(threadId)
    }
  }

  /** How many chats up a sub-agent's own user chat is; 0 for a chat that is none. */
  #subagentLevel(threadId: string): number {
    let level = 0
    for (
      let owner = this.#store.thread(threadId)?.ownerThreadId;
      owner !== undefined;
      owner = this.#store.thread(owner)?.ownerThreadId
    )
      level += 1
    return level
  }

  /** The user's chat a sub-agent works for, through the sub-agents between them. */
  #subagentRoot(threadId: string): string {
    let root = threadId
    for (
      let owner = this.#store.thread(root)?.ownerThreadId;
      owner !== undefined;
      owner = this.#store.thread(root)?.ownerThreadId
    )
      root = owner
    return root
  }

  /** Whether a chat is a sub-agent, on any level, of the other one. */
  #worksFor(threadId: string, other: string): boolean {
    for (
      let owner = this.#store.thread(threadId)?.ownerThreadId;
      owner !== undefined;
      owner = this.#store.thread(owner)?.ownerThreadId
    )
      if (owner === other) return true
    return false
  }

  /** Whether a sub-agent of this level gets the tools to start its own. */
  #offersSubagentTools(provider: ProviderId, level: number): boolean {
    return level < SUBAGENT_LIMITS.levels && this.#offersAgentTools(provider)
  }

  /** A regular sidebar chat. No ownership, history or result channel links the two chats. */
  async #startIndependentThread(threadId: string, args: StartThreadArgs, signal: AbortSignal) {
    const stored = this.#store.thread(threadId)
    if (
      !stored ||
      stored.closedAt !== undefined ||
      stored.ephemeral ||
      stored.ownerThreadId ||
      this.#sideParents.has(threadId) ||
      this.#engineSubagents.has(threadId)
    ) {
      throw new AgentToolError(
        'Only a regular chat with no native subagent running can start a new chat.',
      )
    }
    if (!this.#activeTurnIds.has(threadId) || !this.#latestUserPrompts.get(threadId)?.text)
      throw new AgentToolError('A user message in a running chat is required to start a new chat.')
    const parent = this.#subagentParent(threadId)
    if (parent.planning) throw new AgentToolError('This turn only plans. Do not start a new chat.')
    const choice = resolveAgentChoice(this.#agentModelChoices(), parent, args, 'new chats')
    const selected = choice.models.find((m) => (args.model ? m.id === args.model : m.default))
    if (args.effort && !selected?.efforts?.includes(args.effort))
      throw new AgentToolError('Choose an effort listed for this model by list_agent_models.')
    const title =
      args.title?.replace(/\s+/g, ' ') ?? checkpointLabel(args.prompt.replace(/\s+/g, ' '))
    const different = choice.provider !== parent.provider || choice.agent !== parent.agent
    // Permission to pick another provider for subagents does not extend to an independent chat.
    if (
      parent.approval === 'ask' ||
      (different && !namesAgentChoice(parent.prompt, choice, args.model))
    ) {
      const target = [choice.name, selected?.name].filter(Boolean).join(' · ')
      const ask = this.askInChat(
        threadId,
        `Start a separate chat with ${target}?\n\n${title}\n\n${args.prompt}`,
      )
      try {
        const allowed = await abortable(
          ask.answered,
          AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
        )
        if (!allowed) return { status: 'declined', note: 'Do not ask again.' }
      } catch {
        throw new AgentToolError('The request to start a chat expired. No chat was started.')
      } finally {
        ask.withdraw()
      }
    }
    const approval = await this.#subagentApproval(threadId, choice.provider)
    if (
      signal.aborted ||
      this.#activeTurnIds.get(threadId) !== parent.turnId ||
      this.#engineSubagents.has(threadId) ||
      this.threadApproval(threadId) !== parent.approval
    )
      throw new AgentToolError(
        'The initiating turn or its permissions changed. No chat was started.',
      )
    const settings = { model: selected?.id, effort: args.effort }
    const root = chatFoldersRoot()
    const standalone = isChatFolder(root, stored.projectPath)
    const folder = standalone ? createChatFolder(root) : (stored.worktreePath ?? stored.projectPath)
    let thread: Thread
    try {
      thread = await this.startThread(choice.provider, folder, {
        ...settings,
        agent: choice.agent,
        approval,
        cancel: signal,
      })
    } catch (error) {
      if (standalone) removeEmptyChatFolder(root, folder)
      throw new AgentToolError(`Could not start a chat with ${choice.name}: ${errorMessage(error)}`)
    }
    this.#store.markThreadThisRun(thread.id, 'started')
    this.#store.setThreadSettings(thread.id, settings)
    this.#store.renameThread(thread.id, title)
    this.#chatRowChanged(thread.id)
    // The model wrote the first message. It cannot grant permissions or launch more chats.
    try {
      await this.submitTurn(
        thread.id,
        args.prompt,
        [],
        settings,
        `${PASSED_ON_PREFIX}${crypto.randomUUID()}`,
      )
    } catch (error) {
      this.#sayInChat(thread.id, `The first message could not be sent. ${errorMessage(error)}`)
      throw new AgentToolError(
        `Chat "${title}" was created (${thread.id}) but the first send failed. Do not launch it again.`,
      )
    }
    return {
      status: 'started',
      thread_id: thread.id,
      title,
      provider: choice.provider,
      agent: choice.agent,
      model: settings.model,
    }
  }

  /** The calling chat as a parent that may start sub-agents now. */
  #subagentParent(threadId: string): SubagentParent {
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined) throw new AgentToolError('This chat is closed.')
    if (
      stored.ephemeral &&
      (stored.ownerThreadId === undefined ||
        this.#subagentLevel(threadId) >= SUBAGENT_LIMITS.levels)
    )
      throw new AgentToolError('This chat cannot start sub-agents. Do the work yourself.')
    const turnId = this.#activeTurnIds.get(threadId)
    if (turnId === undefined) throw new AgentToolError('Sub-agents start from a running turn.')
    const prompt = this.#latestUserPrompts.get(this.#subagentRoot(threadId))
    return {
      provider: stored.provider,
      ...(stored.agent !== undefined ? { agent: stored.agent } : {}),
      providerName: this.#sourceName(stored.provider, stored.agent),
      turnId,
      approval:
        this.#threadApprovals.get(threadId) ?? this.#store.threadApproval(threadId) ?? 'ask',
      planning: this.isPlanning(threadId),
      // A sub-agent's own prompts are agents' words; the user's are in the chat it works for.
      prompt: prompt && withoutPlaces(prompt.text),
    }
  }

  /** A provider's or one of its agents' name, as the app shows it. */
  #sourceName(provider: ProviderId, agent: string | undefined): string {
    if (agent === undefined) return PROVIDER_NAMES[provider]
    const harness = this.#customHarnesses.find(agent)
    if (harness?.provider === provider) return harness.displayName
    return findAgentSpec(agent)?.name ?? agent
  }

  /**
   * Providers in the roster, and their agents (an ACP agent in the roster, a
   * custom harness the user added), with a model list this launch already read,
   * minus hidden models. Listing never starts a vendor process: a source the app
   * has not listed is left out rather than probed from inside a turn.
   */
  #agentModelChoices(): AgentModelChoice[] {
    const roster = this.#store.providerRoster()
    const hidden = new Set(this.#store.hiddenModels())
    const choices: AgentModelChoice[] = []
    const add = (
      provider: ProviderId,
      agent: string | undefined,
      listed: readonly Model[],
      runsUnnamed = false,
    ) => {
      const key = agent === undefined ? provider : `${provider}:${agent}`
      const models = listed.filter(
        (model) =>
          !hidden.has(`${key}:${model.id}`) &&
          !hidden.has(`${key}:${encodeURIComponent(model.id)}`),
      )
      if (models.length === 0 && !(runsUnnamed && listed.length === 0)) return
      choices.push({
        provider,
        ...(agent !== undefined ? { agent } : {}),
        name: this.#sourceName(provider, agent),
        models: models.map((model) => ({
          id: model.id,
          name: model.displayName,
          ...(model.isDefault ? { default: true as const } : {}),
          ...(model.reasoningEfforts.length > 0 ? { efforts: model.reasoningEfforts } : {}),
        })),
      })
    }
    for (const provider of ProviderIdSchema.options) {
      if (roster === null || roster.includes(provider)) {
        const listed = this.#heldModelList(provider)
        if (listed) add(provider, undefined, listed)
      }
      // An agent signs in by itself, so its list is the default scope's.
      for (const { agent, models } of this.#defaultScope.modelLists.peekAgents(provider)) {
        const harness = this.#customHarnesses.find(agent)
        const offered =
          harness !== undefined
            ? harness.provider === provider
            : roster === null || roster.includes(`${provider}:${agent}`)
        // One that names no models runs what it is set up to run, as the model picker has it.
        // An agent that is signed out names none either: only one known to be signed in counts.
        const runsUnnamed =
          harness !== undefined || this.#agentsSignedIn.get(`${provider}:${agent}`) === true
        if (offered) add(provider, agent, models, runsUnnamed)
      }
    }
    return choices
  }

  /**
   * A provider's model list as the app last read it: its active account's, which
   * the model picker shows, else the default account's. Never reads one, and
   * never makes an account's scope for it.
   */
  #heldModelList(provider: ProviderId): readonly Model[] | undefined {
    const active = this.#accounts.active(provider)
    const scope =
      active === DEFAULT_ACCOUNT_ID
        ? undefined
        : this.#accountScopes.get(accountScopeKey(provider, active))
    return scope?.modelLists.peek(provider) ?? this.#defaultScope.modelLists.peek(provider)
  }

  /**
   * The account a sub-agent runs as (see `pickHelperAccount`), from readings
   * already held. Its home is the chat's own account on the chat's provider,
   * else the provider's active account. A provider with one account, or a pool
   * that cannot be read, leaves it at home.
   */
  #placeSubagent(request: SubagentPlacementRequest): SubagentPlacement {
    const { provider } = request
    // An agent runs with its own sign-in, as its chats do.
    if (request.agent !== undefined) return { accountId: DEFAULT_ACCOUNT_ID, movable: false }
    const parent = this.#store.thread(request.parentThreadId)
    const home =
      parent?.provider === provider
        ? (parent.accountId ?? DEFAULT_ACCOUNT_ID)
        : this.#accounts.active(provider)
    const listed = this.#accounts.accounts?.(provider) ?? []
    if (listed.length < 2) return { accountId: home, movable: false }
    const names = accountNames(provider, listed)
    const label = (accountId: AccountId) => names.get(accountId)
    let pool: ResultOf<'accounts.pool'>
    try {
      pool = this.accountPool(provider)
    } catch (error) {
      this.#onLog(`[subagents] no ${provider} account pool: ${errorMessage(error)}`)
      return { accountId: home, label: label(home), movable: false }
    }
    const now = Date.now()
    const choice = pickHelperAccount({
      accounts: this.#helperAccounts(pool, request.model, request.running),
      home,
      mode: this.#store.subagentSettings().accounts ?? 'same',
      pinned: parent !== undefined && this.#needsProjectMcpSignIn(provider, parent.projectPath),
      tried: request.tried,
      now,
    })
    if (choice.kind === 'account') {
      return { accountId: choice.accountId, label: label(choice.accountId), movable: choice.placed }
    }
    return {
      refused: noAccountText(PROVIDER_NAMES[provider], choice, {
        now,
        model: request.model,
        othersWithRoom: this.#providersWithRoom(provider),
      }),
    }
  }

  #helperAccounts(
    pool: ResultOf<'accounts.pool'>,
    model: string | undefined,
    running: ReadonlyMap<AccountId, number>,
  ): HelperAccount[] {
    return pool.accounts.map((entry) => ({
      pool: entry,
      signedIn: this.#heldSignIn(pool.provider, entry.accountId),
      offersModel:
        model === undefined
          ? undefined
          : this.#heldOffersModel(pool.provider, entry.accountId, model),
      running: running.get(entry.accountId) ?? 0,
    }))
  }

  /** From the account's last sign-in check; never starts one. */
  #heldSignIn(provider: ProviderId, accountId: AccountId): boolean | undefined {
    try {
      return this.#scope(provider, accountId).controls.forProvider(provider).heldAccount?.()
        ?.signedIn
    } catch {
      return undefined
    }
  }

  /**
   * Whether the last sign-in check of every account of a provider said signed out. An
   * agent signs in by itself, so nothing is known of its sign-in here.
   */
  #knownSignedOut({ provider, agent }: Pick<AgentModelChoice, 'provider' | 'agent'>): boolean {
    if (agent !== undefined || !PROVIDER_CAPABILITIES[provider].account) return false
    const listed = this.#accounts.accounts?.(provider) ?? []
    const ids = listed.length > 0 ? listed.map(({ id }) => id) : [DEFAULT_ACCOUNT_ID]
    return ids.every((id) => this.#heldSignIn(provider, id) === false)
  }

  /** Whether the account's held model list offers the model; undefined without a list. */
  #heldOffersModel(provider: ProviderId, accountId: AccountId, model: string): boolean | undefined {
    try {
      return this.#scope(provider, accountId)
        .modelLists.peek(provider)
        ?.some((entry) => entry.id === model)
    } catch {
      return undefined
    }
  }

  /**
   * Whether a chat on this provider in this project uses a project MCP server that
   * signs in by itself: an HTTP one TasteCode passes no headers for, such as an
   * OAuth one. That sign-in lives in an account's own folder, so another account
   * lacks it.
   */
  #needsProjectMcpSignIn(provider: ProviderId, projectPath: string): boolean {
    if (!PROVIDER_CAPABILITIES[provider].managedMcp) return false
    return this.#mcpConfig
      .list(provider, projectPath)
      .some(
        (server) =>
          server.enabled &&
          server.transport.type === 'http' &&
          Object.keys(server.transport.headers ?? {}).length === 0,
      )
  }

  /** Other providers for sub-agents with an account that has room, by name. */
  #providersWithRoom(except: ProviderId): string[] {
    const now = Date.now()
    return this.#agentModelChoices().flatMap((choice) => {
      // An agent's sign-in is its own; the provider's accounts say nothing of it.
      if (choice.agent !== undefined || choice.provider === except) return []
      try {
        const room = this.accountPool(choice.provider).accounts.some(
          (entry) =>
            entry.status !== 'unavailable' &&
            this.#heldSignIn(choice.provider, entry.accountId) !== false &&
            !['full', 'nearly_full'].includes(accountRoom(entry, now)),
        )
        return room ? [choice.name] : []
      } catch {
        return []
      }
    })
  }

  /**
   * Whether a sub-agent failed because of its account: a limit or a missing folder
   * from the readings held now, else one sign-in check. A removed account stopped
   * its chats on purpose, so that is not the account failing.
   */
  async #subagentAccountFailure(
    provider: ProviderId,
    accountId: AccountId,
  ): Promise<SubagentAccountFailure | undefined> {
    let entry: ResultOf<'accounts.pool'>['accounts'][number] | undefined
    try {
      entry = this.accountPool(provider).accounts.find((account) => account.accountId === accountId)
    } catch {
      return undefined
    }
    if (!entry) return undefined
    if (entry.status === 'unavailable') return 'missing'
    const room = accountRoom(entry, Date.now())
    if (room === 'full' || room === 'nearly_full') return 'limit'
    try {
      const control = this.#scope(provider, accountId).controls.forProvider(provider)
      const account = await withTimeout(control.account(), SUBAGENT_ACCOUNT_CHECK_MS)
      return account.signedIn ? undefined : 'signed_out'
    } catch {
      return undefined
    }
  }

  /**
   * What `usage_limits` tells the calling chat: the chat's provider and every
   * provider sub-agents can use, each account with the limits held for it. Only
   * held readings: no limit read, sign-in check or model list starts here.
   */
  #usageLimits(threadId: string): UsageLimitsAnswer {
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined) throw new AgentToolError('This chat is closed.')
    const order = [
      stored.provider,
      ...this.#agentModelChoices()
        .filter((choice) => choice.agent === undefined)
        .map((choice) => choice.provider)
        .filter((provider) => provider !== stored.provider),
    ]
    const providers = order.flatMap((provider): UsageLimitsProvider[] => {
      let pool: ResultOf<'accounts.pool'>
      try {
        pool = this.accountPool(provider)
      } catch (error) {
        this.#onLog(`[agent-tools] no ${provider} account pool: ${errorMessage(error)}`)
        return []
      }
      const held = new Map(
        pool.accounts.map((entry) => {
          let source: ProviderLimitSource | undefined
          try {
            source = this.heldLimitSource(provider, 'background', entry.accountId)
          } catch {
            source = undefined
          }
          // A provider that declares no plan limits will never hold a reading.
          if (!source && !PROVIDER_CAPABILITIES[provider].usageLimits)
            source = { provider, status: 'unavailable', reason: 'unsupported' }
          return [
            entry.accountId,
            { source, signedIn: this.#heldSignIn(provider, entry.accountId) },
          ]
        }),
      )
      return [{ provider, name: PROVIDER_NAMES[provider], pool, held }]
    })
    return usageLimitsAnswer({
      chat: { provider: stored.provider, accountId: stored.accountId ?? DEFAULT_ACCOUNT_ID },
      providers,
      now: Date.now(),
    })
  }

  /**
   * Each account's room, for `list_agent_models`; undefined for a provider with one, and
   * while sub-agents stay on the chat's account: then the others are none of its business.
   */
  #subagentAccountRooms(provider: ProviderId): AgentAccountRoom[] | undefined {
    if (this.#store.subagentSettings().accounts !== 'spread') return undefined
    if ((this.#accounts.accounts?.(provider).length ?? 0) < 2) return undefined
    try {
      const now = Date.now()
      return this.accountPool(provider).accounts.map((entry) =>
        agentAccountRoom(entry, this.#heldSignIn(provider, entry.accountId), now),
      )
    } catch {
      return undefined
    }
  }

  /**
   * Hands a sub-agent words in its running turn, as steering a chat does. False when its engine
   * cannot take them or no turn runs that could.
   */
  async #steerSubagent(threadId: string, text: string): Promise<boolean> {
    const entry = this.#threads.get(threadId)
    const turnId = this.#activeTurnIds.get(threadId)
    const session = entry?.session
    if (!session?.capabilities.steer || !session.steer || turnId === undefined) return false
    await session.steer(threadId, text, [])
    this.#recordUserSubmission(threadId, turnId, {
      id: `subagent-message-${crypto.randomUUID()}`,
      text,
      attachments: [],
      createdAt: Date.now(),
    })
    return true
  }

  /**
   * How a chat stands for an automatic sub-agent wake, derived from stored history so it
   * survives restarts: holds while a plan awaits a decision or after a failed/stopped turn,
   * and preserves plan mode when the newest user turn planned.
   */
  #parentWakeMode(threadId: string): 'hold' | 'plan' | 'normal' {
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined) return 'hold'
    const childRun = this.#store.subagents.forThread(threadId)
    if (childRun) return childRun.options?.plan ? 'plan' : 'normal'
    const latest = this.#store.latestTurnState(threadId)
    if (!latest) return this.#planAsked.has(threadId) ? 'plan' : 'normal'
    if (latest.status === 'failed' || latest.status === 'stopped') return 'hold'
    if (latest.plan && latest.status === 'completed') return 'hold'
    if (latest.plan || this.#planAsked.has(threadId)) return 'plan'
    return 'normal'
  }

  /**
   * Starts a turn in a chat whose sub-agents are done, with their results alone. It runs with
   * the chat's own settings, and with none of the user's one-time permissions: nobody at the
   * window sent it. False when the chat takes none now; the results then go with its next prompt.
   */
  async #wakeWithResults(threadId: string, options: { plan?: true }): Promise<boolean> {
    // The turn that just ended gets its edits card first: a newer turn would take its place.
    await this.#turnDiffBuilds.get(threadId)
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined || this.#panicStopping) return false
    const wakeMode = this.#parentWakeMode(threadId)
    if (wakeMode === 'hold') return false
    if (
      this.isTurnRunning(threadId) ||
      this.#drainingQueues.has(threadId) ||
      this.#settlingStops.has(threadId) ||
      this.#incomingSubmissions.has(threadId) ||
      this.#changingProvider.has(threadId) ||
      this.#store.nextAccount(threadId) !== undefined ||
      this.#restoringThreads.has(threadId) ||
      this.#reviewingDiffs.has(threadId) ||
      // A turn nobody asked for would end the Undo, and with it the messages taken back.
      this.#store.hasRestoreUndo(threadId) ||
      // The next of them takes the results along, or waits for the user after a Stop.
      this.#hasQueuedTurns(threadId) ||
      this.#accountFull(stored.provider, stored.accountId ?? DEFAULT_ACCOUNT_ID)
    )
      return false
    const woken = this.#wakesInARow.get(threadId) ?? 0
    if (woken >= SUBAGENT_LIMITS.wakesInARow) {
      this.#onLog(`[subagents] ${threadId} was started ${woken} times in a row; it waits now`)
      return false
    }
    const count = this.#subagents.unreadResults(threadId)?.itemIds.length ?? 0
    if (count === 0) return false
    // A sub-agent's chat has no settings of its own; its run says what it was started with.
    const run = this.#store.subagents.forThread(threadId)
    const settings = run
      ? { model: run.model, effort: run.options?.effort }
      : this.#store.threadSettings(threadId)
    this.#wakesInARow.set(threadId, woken + 1)
    try {
      await this.trackSubmission(threadId, () =>
        this.#submitTurn(
          threadId,
          count === 1 ? 'A subagent finished' : `${count} subagents finished`,
          [],
          {
            ...(settings.model ? { model: settings.model } : {}),
            ...(settings.effort ? { effort: settings.effort } : {}),
            ...('serviceTier' in settings && settings.serviceTier
              ? { serviceTier: settings.serviceTier }
              : {}),
            ...(options.plan || wakeMode === 'plan' ? { plan: true } : {}),
          },
          `${WAKE_PREFIX}${crypto.randomUUID()}`,
        ),
      )
      return true
    } catch (error) {
      this.#onLog(`[subagents] ${threadId} was not started again: ${errorMessage(error)}`)
      return false
    }
  }

  /** The checkout a sub-agent got of its own; undefined for one that works beside its parent. */
  #subagentCheckout(threadId: string): Worktree | undefined {
    const stored = this.#store.thread(threadId)
    if (stored?.ownerThreadId === undefined || !stored.worktreePath || !stored.worktreeBranch)
      return undefined
    // The stored folder can be the project's inside the checkout, and can be gone for now.
    const own = path.join(this.#worktreeRoot, stored.worktreeBranch.replace(/^harness\//, ''))
    const inside = path.relative(own, stored.worktreePath)
    return {
      path: inside.startsWith('..') || path.isAbsolute(inside) ? stored.worktreePath : own,
      branch: stored.worktreeBranch,
      repoPath: resolveWorkspacePath(stored.projectPath),
    }
  }

  /**
   * Commits what a sub-agent left in its own checkout to its branch and removes the checkout,
   * so none stays behind; the branch stays when it holds something. One that git cannot save
   * or that holds work a commit does not (in a submodule) stays, and the answer says where.
   * `after`: what has to end first. Known from now on, so a prompt sent meanwhile waits for it all.
   */
  #settleSubagentCheckout(threadId: string, after?: Promise<void>): Promise<SubagentCheckoutLeft> {
    let settling = this.#settlingCheckouts.get(threadId)
    if (!settling) {
      const save = () => this.#saveSubagentCheckout(threadId)
      settling = (after ? after.then(save) : save()).finally(() =>
        this.#settlingCheckouts.delete(threadId),
      )
      this.#settlingCheckouts.set(threadId, settling)
    }
    return settling
  }

  async #saveSubagentCheckout(threadId: string): Promise<SubagentCheckoutLeft> {
    const worktree = this.#subagentCheckout(threadId)
    if (!worktree) throw new Error('it has no checkout of its own')
    const { branch: own, path: folder, repoPath } = worktree
    if (!existsSync(folder)) return { branch: own, text: `Its commits are on the branch ${own}.` }
    const stored = this.#store.thread(threadId)!
    // Its agent works in there: that process ends first, and so do the turns of those below it. One
    // may have taken its Stop already and still end what it does.
    await this.#disposeThreadRuntime(threadId)
    const below = this.#store.ownedThreadIds(threadId)
    await Promise.all(below.map((id) => this.#settlingStops.get(id)?.ended.done))
    // Theirs are cleaned of the local files they got from here, so this one goes after them.
    await Promise.all(below.map((id) => this.#settlingCheckouts.get(id)?.catch(() => undefined)))
    return this.#checkoutAccess.exclusive(folder, async () => {
      const saved = await saveWork(runGitCommand, folder, `Save the work of ${stored.title}`, own)
      const head = await runGitCommand(folder, ['symbolic-ref', '--short', '-q', 'HEAD'])
      const branch = saved?.branch ?? (head.stdout.trim() || own)
      const ownerFolder = this.#checkoutSource(threadId, repoPath)
      const base = await runGitCommand(ownerFolder, ['rev-parse', '--verify', 'HEAD'])
      const counted =
        base.code === 0
          ? await runGitCommand(folder, [
              'rev-list',
              '--count',
              'HEAD',
              '--not',
              base.stdout.trim(),
            ])
          : undefined
      const commits = counted?.code === 0 ? Number(counted.stdout.trim()) : undefined
      const reportedPaths: string[] = []
      for (const id of [threadId, ...this.#store.ownedThreadIds(threadId)])
        for (const file of await this.#writtenAfter(id, 0))
          if (!file.endsWith('/')) reportedPaths.push(file)
      // The project's own local files are no work of the sub-agent's.
      const local = { ...worktree, repoPath: ownerFolder }
      await dropLocalCopies(local).catch(() => undefined)
      const ignored = await ignoredCheckoutFiles(folder, {
        reportedPaths,
        ...(worktree.workPath ? { workPath: worktree.workPath } : {}),
      })
      if (ignored === undefined || ignored.length > 0) {
        await this.#bringLocalFiles(local)
        const why =
          ignored === undefined
            ? 'Git could not check it for ignored files'
            : `it has ignored files Git did not commit (${ignored.slice(0, 5).join(', ')}${ignored.length > 5 ? ', …' : ''})`
        const lead =
          commits !== undefined && commits > 0
            ? `Its work is on the branch ${branch} (${commits} ${commits === 1 ? 'commit' : 'commits'} your checkout does not have). Its`
            : branch !== own || saved || commits === undefined
              ? `Its work is on the branch ${branch}. Its`
              : 'It left no tracked changes, but its'
        return {
          branch,
          text: `${lead} checkout stays at ${folder} because ${why}.`,
        }
      }
      try {
        await removeWorktree(worktree)
      } catch (error) {
        // It stays, so it can be worked in again: with the project's settings.
        await this.#bringLocalFiles(local)
        return {
          branch,
          text: `Its work is on the branch ${branch}; its checkout stays at ${folder}: ${errorMessage(error)}`,
        }
      }
      if (commits === 0 && branch === own) {
        await runGitCommand(repoPath, ['branch', '-D', own])
        return { text: 'It left no changes of its own; its checkout and branch are gone.' }
      }
      return {
        branch,
        text: `Its work is on the branch ${branch}${commits === undefined ? '' : ` (${commits} ${commits === 1 ? 'commit' : 'commits'} your checkout does not have)`}. Nothing of it is in your checkout: merge or cherry-pick what you want.`,
      }
    })
  }

  /**
   * The folder a sub-agent's own checkout is made from: that of the one that started it. When that
   * one's checkout is gone first, the next one up that still has its own, else the project's.
   */
  #checkoutSource(threadId: string, repoPath: string): string {
    const seen = new Set([threadId])
    for (
      let owner = this.#store.thread(threadId)?.ownerThreadId;
      owner !== undefined && !seen.has(owner);
      owner = this.#store.thread(owner)?.ownerThreadId
    ) {
      seen.add(owner)
      const folder = this.#store.thread(owner)?.worktreePath
      if (folder && existsSync(folder)) return folder
    }
    return repoPath
  }

  /** A sub-agent whose checkout was removed gets it back before it goes on. */
  async #reopenSubagentCheckout(threadId: string): Promise<void> {
    const worktree = this.#subagentCheckout(threadId)
    if (!worktree) return
    await this.#settlingCheckouts.get(threadId)?.catch(() => undefined)
    if (existsSync(worktree.path)) return
    const from = this.#checkoutSource(threadId, worktree.repoPath)
    await restoreWorktree(worktree, from)
    await this.#bringLocalFiles({ ...worktree, repoPath: from })
  }

  /**
   * Starts a sub-agent's hidden chat in its parent's checkout, or in a new one of its own, at
   * the parent's access level and on the account the broker placed it on, else the provider's
   * account for new chats. Modelled on Side chat; the chat gets the project's MCP servers, and
   * of the agent tools only the ones for sub-agents, down to the last level.
   */
  async #startSubagentThread(
    spec: SubagentChildSpec,
  ): Promise<string | { threadId: string; branch: string }> {
    const panicGeneration = this.#panicGeneration
    const disposeGeneration = this.#disposeGeneration
    const assertCurrent = () => {
      if (
        panicGeneration !== this.#panicGeneration ||
        disposeGeneration !== this.#disposeGeneration
      )
        throw new Error('The sub-agent start was cancelled by Stop all or shutdown.')
    }
    const storedParent = this.#store.thread(spec.parentThreadId)
    if (!storedParent || storedParent.closedAt !== undefined) {
      throw new Error('The chat that started this sub-agent closed.')
    }
    const parentPath = storedParent.worktreePath ?? resolveWorkspacePath(storedParent.projectPath)
    // Never a higher access level than the chat that starts it. A check asks for all it may
    // not do by itself, and is told no; a plan turn's sub-agent asks before anything its plan
    // mode lets through.
    const approval =
      spec.check || spec.plan
        ? 'ask'
        : await this.#subagentApproval(spec.parentThreadId, spec.provider)
    const accountId = accountForNewThread(this.#accounts, spec.provider, spec.agent, spec.accountId)
    const accountHome = existingAccountHome(this.#accounts, spec.provider, accountId)
    const runtime = this.#runtimeFor(spec.provider, this.#onLog, accountHome)
    if (!storedParent.worktreePath) this.#assertFolderExists(parentPath)
    const mcp = this.#mcpRuntimeOptions(spec.provider, storedParent.projectPath, accountId)
    // Awaited only when offered, so other starts keep their timing.
    // A check of a turn gets neither the project's servers nor sub-agents of its own.
    const tools = spec.check
      ? { options: {}, grant: undefined }
      : this.#offersSubagentTools(spec.provider, this.#subagentLevel(spec.parentThreadId) + 1)
        ? await this.#agentToolsOptions(spec.provider, undefined, mcp, true)
        : { options: mcp, grant: undefined }
    const runtimeOptions: StartOptions = {
      approval,
      ...(spec.check ? { readOnly: true } : {}),
      ...(spec.agent !== undefined ? { agent: spec.agent } : {}),
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.effort ? { effort: spec.effort } : {}),
      instructions: composeInstructions(
        spec.check ? CHECK_INSTRUCTIONS : subagentInstructions(spec.isolated),
      ),
      ...tools.options,
      ...this.#contextRuntimeOptions(spec.provider, spec.agent, accountId),
    }
    let started: Awaited<ReturnType<ProviderRuntime['start']>> | undefined
    let worktree: Worktree | undefined
    try {
      assertCurrent()
      if (spec.isolated) {
        worktree = await createWorktree(
          parentPath,
          `${spec.provider}-${crypto.randomUUID()}`,
          this.#worktreeRoot,
        )
        await this.#bringLocalFiles(worktree)
        assertCurrent()
      }
      const workspacePath = worktree?.workPath ?? worktree?.path ?? parentPath
      started = await runtime.start(workspacePath, runtimeOptions)
      if (spec.check && !readsOnlyBy(started.session.capabilities))
        throw new Error(
          `${this.#sourceName(spec.provider, spec.agent)} cannot look at changes without being able to make some.`,
        )
      const thread = onAccount(started.thread, accountId)
      this.#saveSubagentHistoryRecord(thread)
      assertCurrent()
      const parent = this.#store.thread(spec.parentThreadId)
      if (!parent || parent.closedAt !== undefined) {
        throw new Error('The chat that started this sub-agent closed.')
      }
      this.#store.addThread({
        id: thread.id,
        projectPath: storedParent.projectPath,
        provider: spec.provider,
        ...(spec.agent !== undefined ? { agent: spec.agent } : {}),
        ...(thread.accountId ? { accountId: thread.accountId } : {}),
        title: spec.name ?? 'Subagent',
        createdAt: thread.createdAt,
        ephemeral: true,
        ownerThreadId: spec.parentThreadId,
        ...(worktree
          ? { worktreePath: workspacePath, worktreeBranch: worktree.branch }
          : storedParent.worktreePath
            ? { worktreePath: storedParent.worktreePath }
            : {}),
      })
      if (tools.grant) {
        tools.grant.bind(thread.id)
        this.#agentToolGrants.set(thread.id, tools.grant)
      }
      this.#subagentParents.set(thread.id, spec.parentThreadId)
      this.#attachThread(
        thread,
        started.session,
        storedParent.projectPath,
        runtime.resume !== undefined,
      )
      this.#threadApprovals.set(thread.id, approval)
      this.#store.setThreadApproval(thread.id, approval)
      // The chat's access may have changed while the agent started, before it had a chat to
      // change; from here on every change reaches it.
      if (!spec.plan && !spec.check) await this.#followParentApproval(thread.id)
      return worktree ? { threadId: thread.id, branch: worktree.branch } : thread.id
    } catch (error) {
      tools.grant?.revoke()
      // Nothing ran in it yet: it and its branch go.
      const dropCheckout = async () => {
        if (!worktree) return
        await removeWorktree(worktree, true)
        await runGitCommand(worktree.repoPath, ['branch', '-D', worktree.branch])
      }
      if (error instanceof StartupCleanupError) {
        void this.#stopFailedStartup(
          `subagent-start-${crypto.randomUUID()}`,
          worktree?.path ?? parentPath,
          error,
        )
          .then(dropCheckout)
          .catch((stopError: unknown) =>
            this.#onLog(`[startup] agent still not stopped: ${errorMessage(stopError)}`),
          )
        throw error.startError
      }
      await started?.session.dispose()
      const childId = started?.thread.id
      if (childId) {
        this.#subagentParents.delete(childId)
        if (this.#store.thread(childId)) {
          this.#store.forgetWorktree(childId)
          this.#store.deleteThread(childId)
          this.forgetDeletedThread(childId)
        }
      }
      await dropCheckout().catch((cleanupError: unknown) =>
        this.#onLog(`[subagents] a checkout stays behind: ${errorMessage(cleanupError)}`),
      )
      throw error
    }
  }

  /** What a sub-agent's turn left, read once when it ends, never per delta. */
  #subagentOutcome(threadId: string, turnId: string): SubagentOutcome {
    const items = projectHistoryItems(this.#store.turnHistory(threadId, turnId)).filter(
      (item) => item.turnId === turnId,
    )
    const message = items.findLastIndex(
      (item) => item.type === 'message' && item.role === 'assistant' && item.text?.trim(),
    )
    // An engine with a plan mode hands its plan over as an item of its own.
    const plan = items.findLastIndex((item) => item.type === 'plan' && item.text?.trim())
    // For a check in a turn that only planned, that plan is the whole answer.
    const parts =
      plan >= 0 && this.#store.subagents.forThread(threadId)?.check ? [plan] : [message, plan]
    const answer =
      [...new Set(parts)]
        .filter((index) => index >= 0)
        .sort((a, b) => a - b)
        .map((index) => items[index]!.text)
        .join('\n\n') || undefined
    const error = items.findLast((item) => item.type === 'error' && item.text?.trim())?.text
    const changedPaths = [
      ...new Set(
        items.flatMap((item) =>
          // A failed one was refused, or did not go through.
          item.type === 'file_change' && item.path && item.status !== 'failed' ? [item.path] : [],
        ),
      ),
    ]
    return { answer, error, changedPaths }
  }

  /**
   * Keeps the words the user typed; whatever the prompt carries in front of them is not theirs,
   * nor is what the message quotes or passes on, or what a command printed that the app sends
   * on by itself: a log, or another agent, can name any provider. Such a message leaves the
   * words of the turn it joins, and a turn it starts has none.
   */
  #noteUserPrompt(
    threadId: string,
    text: string,
    submissionId: string | undefined,
    into: 'new turn' | 'running turn',
  ): void {
    // Results that started a turn are no word of the user, and go on with what they last asked.
    // Nor is what goes on after a crash.
    if (startsItself(submissionId)) return
    // Nor is what the app sends on towards a command: only the user ends a row of such turns.
    const untilPrompt = submissionId?.startsWith(UNTIL_PROMPT_PREFIX) === true
    if (!untilPrompt) this.#wakesInARow.delete(threadId)
    if (untilPrompt || submissionId?.startsWith(PASSED_ON_PREFIX)) {
      if (into === 'new turn') this.#latestUserPrompts.delete(threadId)
      return
    }
    const own = submissionId?.startsWith(FORM_REPLY_PREFIX) ? formAnswers(text) : text
    const said = typedText(own)
    const before =
      into === 'running turn' ? this.#latestUserPrompts.get(threadId)?.typed : undefined
    const typed = submissionId?.startsWith(SCHEDULED_PREFIX) ? [] : [...(before ?? []), said]
    this.#latestUserPrompts.set(threadId, { text: said, typed })
  }

  async sendTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    options: TurnOptions = {},
    submission?: UserSubmission,
  ): Promise<string> {
    const turnBefore = this.#activeTurnIds.get(threadId)
    this.#noteUserPrompt(threadId, text, submission?.id, 'new turn')
    if (options.plan) this.#planAsked.add(threadId)
    else this.#planAsked.delete(threadId)
    // Creatify's marker is no file. It asks for the creative skills note behind
    // the words; without a skill installed the prompt goes as written. The old
    // Design marker of an earlier client or queue starts nothing; it goes too.
    const wantsCreatify = attachments.some(isCreatifyAttachment)
    const creatify = wantsCreatify ? this.#bundledSkills().creatify : ''
    attachments = attachments.filter((attachment) => !isModeMarker(attachment))
    // A failed change leaves the session on its last applied mode, which is
    // the mode this turn runs under. Its error belongs to whoever changed it.
    const approvalChange = this.#approvalChanges.get(threadId)
    if (approvalChange) await approvalChange.catch(() => undefined)
    if (this.#panicStopping) throw new Error('turn cancelled by panic stop')
    if (this.#reviewingDiffs.has(threadId)) {
      throw new Error('cannot start a turn while a diff rejection is running')
    }
    if (this.#restoringThreads.has(threadId)) {
      throw new Error('cannot start a turn while restoring a checkpoint')
    }
    if (this.#changingProvider.has(threadId)) {
      throw new Error('This chat is moving to another provider. Send again once it has moved.')
    }
    const attached = this.#threads.get(threadId)
    const stale = attached && this.#staleSignIns.has(attached.session)
    if ((stale || this.#failedCarries.has(threadId)) && !this.isTurnRunning(threadId)) {
      // Stopping it starts a fresh session, which the handover reaches. A queued prompt this
      // sends stays claimed by its drain meanwhile.
      const draining = this.#drainingQueues.get(threadId)
      const stopped = this.#disposeThreadRuntime(threadId, 'disconnect')
      if (draining) this.#drainingQueues.set(threadId, draining)
      try {
        await stopped
        await this.#ensureThread(threadId, options)
      } catch (error) {
        if (draining) draining.replaced = { failed: errorMessage(error) }
        throw error
      }
      if (draining) draining.replaced = { entry: this.#get(threadId) }
    }
    const entry = this.#get(threadId)
    // A plan turn runs only where the engine declared how; an `instructed` one carries the
    // plan-only instruction in front of the user's words.
    const planMode = planModeFor(options.plan, entry.session.capabilities.plan)
    const instructed = planMode === 'instructed'
    // A chat that moved carries everything, a continuation and a restore included.
    const handover = this.#store.threadNeedsHandover(threadId)
    // Only a continued chat asks the store; the cached row says which ones are.
    const continuation =
      !handover &&
      this.#store.thread(threadId)?.continuedFrom !== undefined &&
      this.#store.threadNeedsContinueContext(threadId)
    // Nobody typed this one: `text` is only the line the transcript shows for it.
    const woken = submission?.id.startsWith(WAKE_PREFIX) === true
    const wentOn = submission?.id.startsWith(WENT_ON_PREFIX) === true
    // Sub-agent results its agent has not read go in front of the prompt.
    const unreadSubagents = this.#subagents.unreadResults(threadId, woken)
    if (woken && !unreadSubagents) throw new Error('its sub-agents’ results were read meanwhile')
    // The prompt carries more than the user's words; the transcript keeps the words.
    if (
      (handover ||
        continuation ||
        unreadSubagents ||
        creatify ||
        instructed ||
        this.#store.threadNeedsRestoreContext(threadId)) &&
      !submission
    ) {
      submission = { id: crypto.randomUUID(), text, attachments, createdAt: Date.now() }
    }
    // The conversation the handover carries ends before this prompt is recorded.
    const handoverThrough = handover ? this.#store.lastSeq(threadId) : 0
    this.#touchThreadRuntime(threadId)
    if (!this.#sideParents.has(threadId) && !this.#subagentParents.has(threadId))
      this.#wakeForActivity(threadId)
    const submissionId = submission?.id
    this.#refuseTakenBack(submissionId)
    const panicGeneration = this.#panicGeneration
    const pendingStart = this.#beginTurnStart(threadId, submission, planMode)
    this.#addSidebarStatus(this.#startingTurns, threadId)
    // An undo, in Changes or under an answer, can be put back only until the next turn.
    this.#reviewUndos.delete(threadId)
    this.#turnUndos.delete(threadId)
    let releaseTurnStart: () => void = () => undefined
    const turnStartBarrier: TurnStartBarrier = {
      done: new Promise<void>((resolve) => {
        releaseTurnStart = resolve
      }),
      release: () => releaseTurnStart(),
    }
    /** The agent's answer, or the end of the wait for it when a Stop gives up on it. */
    const answered = <T>(answer: Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        const end = (settle: () => void) => {
          delete turnStartBarrier.abandon
          settle()
        }
        turnStartBarrier.abandon = reject
        answer.then(
          (value) => end(() => resolve(value)),
          (error: unknown) => end(() => reject(error)),
        )
      })
    this.#turnStartBarriers.set(threadId, turnStartBarrier)
    const disposeGeneration = this.#disposeGeneration
    let lostWork: readonly LostWork[] | undefined
    try {
      const early = this.#earlySnapshot(threadId)
      this.#checkoutAccess.beginTurn(this.#repoPath(threadId), threadId)
      // Before the agent writes, not after. A checkpoint taken afterwards would
      // record the damage rather than the state worth returning to.
      await this.#checkpoint(threadId, text, early)
      if (panicGeneration !== this.#panicGeneration) {
        throw new Error('turn cancelled by panic stop')
      }
      if (this.#threads.get(threadId) !== entry) {
        throw new Error('turn cancelled because the provider session changed')
      }
      const assertNoOtherTurn = () => {
        if (this.#activeTurnIds.has(threadId) && this.#activeTurnIds.get(threadId) !== turnBefore)
          throw new BackgroundTurnStarted(
            'The agent started another turn while preparing the prompt.',
          )
      }
      assertNoOtherTurn()
      // Changing a turn setting can replace the process. Its lost work belongs on this prompt.
      const prepare = async () => {
        const preparation = entry.session.prepareTurn?.(threadId, options)
        if (preparation) await answered(preparation)
        return preparation !== undefined
      }
      // An agent refuses it while a turn runs. One of its own is waited for, as further down.
      const prepared = await prepare().catch((error: unknown) => {
        assertNoOtherTurn()
        throw error
      })
      if (prepared) {
        if (this.#threads.get(threadId) !== entry || panicGeneration !== this.#panicGeneration) {
          throw new Error('turn cancelled during provider configuration')
        }
      }
      const brief = hasDesignBrief(this.#repoPath(threadId))
      const picked = woken || wentOn ? '' : await this.#pickedNote(entry, text)
      const toTell = woken || wentOn ? undefined : this.#memoryToTell(threadId, text)
      // A provider runs its own slash command only when the prompt starts with
      // it, so a command goes as typed and whatever would go in front of it waits
      // for the next prompt. Only a turn that would carry something reads the list.
      const command =
        (brief ||
          handover ||
          continuation ||
          instructed ||
          this.#background.hasLost(threadId) ||
          unreadSubagents !== undefined ||
          creatify !== '' ||
          picked !== '' ||
          toTell !== undefined ||
          this.#store.threadNeedsRestoreContext(threadId)) &&
        !woken &&
        (await this.#isProviderCommand(threadId, entry, text))
      // A command out of a folder of them (`/git/commit`) is only known by that list.
      const memory = command ? undefined : toTell
      const remembered = memory?.note ?? ''
      const words = woken ? '' : wentOn ? GO_ON_PROMPT : `${text}${creatify}${picked}${remembered}`
      const own = brief ? `${DESIGN_FOLLOW_UP_NOTICE}${words}` : words
      const ownPrompt = instructed ? `${PLAN_ONLY_INSTRUCTION}${own}` : own
      let prompt = unreadSubagents ? `${unreadSubagents.text}${ownPrompt}` : ownPrompt
      if (!command) lostWork = this.#background.takeLost(threadId)
      const lostTasks = lostWork?.flatMap((one) => (one.reported ? [] : [one.name]))
      if (lostTasks?.length) {
        prompt = lostTasksNotice(lostTasks) + prompt
      }
      // The prompt carries more than the user's words; the transcript keeps the words.
      if (lostTasks?.length || picked || memory) {
        pendingStart.submission ??= {
          id: crypto.randomUUID(),
          text,
          attachments,
          createdAt: Date.now(),
        }
      }
      const sent = command
        ? text
        : handover
          ? await this.#handoverPrompt(
              threadId,
              prompt,
              handoverThrough,
              entry.session,
              options.model,
            )
          : this.#promptAfterRestore(
              threadId,
              continuation ? await this.#promptWithEarlierChat(threadId, prompt) : prompt,
            )
      this.#refuseTakenBack(submissionId)
      if (this.#staleSignIns.has(entry.session))
        throw new SignInChanged(
          'The account changed while the message was starting. Send it again.',
        )
      assertNoOtherTurn()
      // What the person wants remembered stands behind their words, and with nearly every first
      // message: it is no reason for the title model to name the chat instead of its provider.
      this.#notePromptWrapping(threadId, sent !== `${text}${remembered}`)
      if (memory) this.#memoryGoesOut(threadId)
      pendingStart.dispatched = true
      const turnId = await answered(entry.session.sendTurn(threadId, sent, attachments, options))
      // Once the provider accepts the prompt, a later disconnect must not repeat its note.
      lostWork = undefined
      if (panicGeneration !== this.#panicGeneration) {
        await entry.session.interrupt(threadId)
        throw new Error('turn cancelled by panic stop')
      }
      if (entry.discarded) {
        throw new Error('Side chat was closed while its turn was starting.')
      }
      if (this.#threads.get(threadId) !== entry) {
        throw new Error('turn cancelled because the provider session changed')
      }
      this.#acceptTurnStart(threadId, turnId, pendingStart)
      // A command delivered none of it; the next prompt still does.
      if (!command) {
        this.#store.clearThreadRestoreContext(threadId)
        if (continuation) this.#store.clearThreadContinueContext(threadId)
        if (unreadSubagents) this.#subagents.markRead(unreadSubagents.itemIds)
      }
      if (handover && !command) {
        this.#store.clearThreadHandover(threadId)
        this.#handoverTurns.set(threadId, { turnId, answered: false })
      } else if (this.#carriedThreads.delete(threadId)) {
        this.#handoverTurns.set(threadId, { turnId, answered: false, carried: true })
      }
      if (memory) this.#memoryTurns.set(threadId, { turnId, mark: memory.mark })
      else this.#memoryTurns.delete(threadId)
      if (CLEARS_CHAT.test(text)) this.#store.tellMemoryAgain(threadId)
      return turnId
    } catch (error) {
      // The agent had begun the turn a Stop ended with it: the prompt was sent, and is recorded.
      if (turnStartBarrier.abandonedTurnId !== undefined) return turnStartBarrier.abandonedTurnId
      if (
        lostWork &&
        this.#disposeGeneration === disposeGeneration &&
        this.#store.thread(threadId)
      ) {
        this.#background.giveBack(threadId, lostWork)
      }
      if (this.#threads.get(threadId) === entry) this.#markIdleRuntimeEligible(threadId)
      const preempted =
        pendingStart.interruptedByBackground &&
        this.#pendingTurnStarts.get(threadId) === pendingStart &&
        this.#threads.get(threadId) === entry &&
        panicGeneration === this.#panicGeneration
      this.#forgetPendingTurnStart(threadId, pendingStart)
      if (preempted) throw new BackgroundTurnStarted('The agent started a background turn.')
      throw error
    } finally {
      if (this.#turnStartBarriers.get(threadId) === turnStartBarrier) {
        this.#deleteSidebarStatus(this.#startingTurns, threadId)
        this.#turnStartBarriers.delete(threadId)
      }
      turnStartBarrier.release()
      this.#releaseCheckoutIfIdle(threadId)
      // The completion's own drain found this start still running. A queued
      // dispatch retries through #drainQueue; a direct send retries here.
      if (
        turnStartBarrier.turnCompleted &&
        this.#threads.get(threadId) === entry &&
        !this.isTurnRunning(threadId)
      ) {
        void this.#drainQueue(threadId)
        this.#subagents.resultsReady(threadId)
      }
      this.#pruneIdleThreadRuntimes()
      this.#moveToPicked(threadId)
    }
  }

  /** Send now when idle, otherwise put the prompt behind the active turn. */
  submitTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    options: TurnOptions = {},
    clientSubmissionId?: string,
    /**
     * Who sent it. Anything but this computer's proven window (left out included) takes back
     * the chat's computer-use permission when the prompt starts as a turn.
     */
    origin: ApprovalClient = 'unknown',
    /** Before the prompts that wait for the user, not behind them (`thread.sendTurn`). */
    ahead = false,
    /** A client may send before the provider's saved history has been read. */
    loadHistory?: () => Promise<void>,
  ): Promise<{ queued: false; turnId: string } | { queued: true; queuedTurn: QueuedTurn }> {
    // The user prompted a sub-agent's chat from the Agents tab: its run may reopen.
    // Read from the store, since a released child is not attached until it resumes.
    const thread = this.#store.thread(threadId)
    if (thread?.ownerThreadId !== undefined) {
      this.#subagents.userPrompted(threadId, text)
    }
    // An agent whose program exits before it has started (or resumed) is named, with where
    // to look; the chat's agent is read when it fails, as a move may have changed it.
    let claim: string | undefined
    const submit = () =>
      this.#onceStopped(threadId, claim ? undefined : clientSubmissionId, (stoppedSince) =>
        this.#submitTurn(
          threadId,
          text,
          attachments,
          options,
          clientSubmissionId,
          origin,
          ahead,
          claim,
          stoppedSince,
        ),
      ).catch((error: unknown) => {
        const stored = this.#store.thread(threadId)
        throw stored
          ? agentStartFailure(error, this.#sourceName(stored.provider, stored.agent))
          : error
      })
    // Written to: from here on its agent is one like any other.
    if (this.#preparedThread === threadId) this.#preparedThread = undefined
    if (!clientSubmissionId?.startsWith(WENT_ON_PREFIX)) {
      // Whoever sent it was faster than the chat that was to go on by itself.
      this.#staysAfterCrash(threadId)
    }
    return this.trackSubmission(threadId, async () => {
      const generation = this.#disposeGeneration
      const panic = this.#panicGeneration
      const early = this.#threads.has(threadId) ? undefined : this.#snapshotForPrompt(threadId)
      // Save before the first wait. The store puts dispatching rows back in the queue
      // on startup. A successful turn records the message and deletes its row atomically.
      if (loadHistory && thread && thread.closedAt === undefined && !this.#threads.has(threadId)) {
        const id = clientSubmissionId ?? crypto.randomUUID()
        this.#assertFreshSubmissionId(threadId, id)
        this.#store.enqueueQueuedTurn({
          threadId,
          id,
          clientSubmissionId: id,
          text,
          attachments,
          options,
          createdAt: Date.now(),
          channel: this.#isSideThread(threadId) ? 'side' : 'main',
        })
        if (!this.#store.claimQueuedTurn(threadId, id, 'normal'))
          throw new Error('Could not reserve the saved message.')
        claim = id
      }
      try {
        if (loadHistory) {
          if (claim) await this.#readBeforeResume(threadId, loadHistory)
          else await loadHistory()
        }
        const signIn =
          thread && this.#launchSignInWait(thread.provider, thread.agent, thread.accountId)
        if (signIn) await signIn
        if (generation !== this.#disposeGeneration || panic !== this.#panicGeneration)
          throw new Error('turn cancelled by panic stop or shutdown')
        return await submit()
      } catch (error) {
        // A live refusal hands the draft back to the client. A shutdown leaves it for restart.
        if (claim && generation === this.#disposeGeneration && panic === this.#panicGeneration)
          this.#store.completeQueuedTurn(threadId, claim)
        throw error
      } finally {
        if (early && this.#earlySnapshots.get(threadId) === early)
          this.#earlySnapshots.delete(threadId)
      }
    })
  }

  /**
   * Brings a chat's agent back while its next prompt is being written, so the prompt finds it
   * there. The agent is asked nothing, so this costs no tokens. Only one that got no prompt yet
   * is kept: getting the next chat ready ends it, and so does the time every idle one has, from
   * the last letter on. What fails here says so when the prompt itself is sent.
   */
  async prepareThread(threadId: string, loadHistory: () => Promise<void>): Promise<void> {
    const stored = this.#store.thread(threadId)
    if (this.#preparedThread === threadId) this.#touchThreadRuntime(threadId)
    const busy = () =>
      this.#panicStopping ||
      this.#threads.has(threadId) ||
      this.#resumingThreads.has(threadId) ||
      this.#stoppingSessions.has(threadId) ||
      this.#incomingSubmissions.has(threadId) ||
      this.#approvalChanges.has(threadId) ||
      this.#changingProvider.has(threadId) ||
      this.#restoringThreads.has(threadId)
    // A sub-agent's chat may first need its checkout back, which is more than getting ready.
    if (!stored || stored.closedAt !== undefined || stored.ownerThreadId !== undefined) return
    // An agent beside waiting messages never counts as idle, so nothing would end this one.
    if (busy() || this.#hasQueuedTurns(threadId)) return
    // The first restore point of a folder reads all of it, the next only what changed since.
    const repoPath = this.#repoPath(threadId)
    if (existsSync(repoPath) && this.#checkoutAccess.mark(repoPath) !== undefined) {
      void this.#readsAhead(
        repoPath,
        takeSnapshot(repoPath, { signal: this.#snapshotsAhead.signal }),
      )
    }
    this.#dropPrepared()
    this.#preparedThread = threadId
    const panicGeneration = this.#panicGeneration
    const disposeGeneration = this.#disposeGeneration
    const signIn = this.#launchSignInWait(stored.provider, stored.agent, stored.accountId)
    await Promise.all([loadHistory(), signIn])
    if (
      panicGeneration !== this.#panicGeneration ||
      disposeGeneration !== this.#disposeGeneration ||
      this.#store.thread(threadId)?.closedAt !== undefined ||
      this.#preparedThread !== threadId ||
      busy() ||
      // The agent got ready is the one of the account picked for the chat.
      this.#moveToPicked(threadId)
    )
      return
    // As the chat is set now. An engine that takes some of it only at its launch would start a
    // second time with the prompt; a change until then goes with the prompt, as in any chat.
    const { model, effort, serviceTier } = this.#store.threadSettings(threadId)
    await this.#ensureThread(threadId, {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(serviceTier ? { serviceTier } : {}),
    })
  }

  /** Ends the agent brought back ahead of a prompt that has not come, or its start. */
  #dropPrepared(): void {
    const threadId = this.#preparedThread
    this.#preparedThread = undefined
    if (threadId === undefined || this.#incomingSubmissions.has(threadId)) return
    // Its access mode is being changed, which needs the agent.
    if (this.#approvalChanges.has(threadId)) return
    if (this.#resumingThreads.has(threadId)) this.#runtimeGenerations.invalidate(threadId)
    else if (this.#canReleaseIdleRuntime(threadId, this.#store.queuedThreadIds()))
      this.#releaseIdleRuntime(threadId)
  }

  /** The restore point of a prompt whose chat has no agent yet, begun as the prompt comes in. */
  #snapshotForPrompt(threadId: string): EarlySnapshot | undefined {
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined || this.#earlySnapshots.has(threadId))
      return undefined
    const early = this.#snapshotEarly(this.#repoPath(threadId))
    if (early) this.#earlySnapshots.set(threadId, early)
    return early
  }

  /**
   * Hands a prompt on, one sent right after a Stop once the agent has ended what it was told to
   * stop: put in the queue instead, it stood in the chat as waiting and then jumped out of it.
   * `send` gets the time it was sent when it waited. One more prompt queues behind it, and a
   * further Stop takes it back.
   */
  async #onceStopped<T>(
    threadId: string,
    clientSubmissionId: string | undefined,
    send: (sentAt?: number) => Promise<T>,
  ): Promise<T> {
    const settling = this.#settlingStops.get(threadId)
    if (
      !settling ||
      this.#promptsAfterStop.has(threadId) ||
      this.#drainingQueues.has(threadId) ||
      this.#queueEntries(threadId).length > 0
    )
      return send()
    // A further Stop that came while the chat's history was read: it was for this prompt.
    const sent = this.#submissionStops.getStore()
    if (sent?.threadId === threadId && sent.stopRequests !== sent.stops.revision)
      throw new Error('turn cancelled while resuming')
    if (clientSubmissionId) this.#assertFreshSubmissionId(threadId, clientSubmissionId)
    const sentAt = Date.now()
    const panicGeneration = this.#panicGeneration
    const disposeGeneration = this.#disposeGeneration
    const claimed = this.#inFlightSubmissionIds.get(threadId) ?? new Set<string>()
    let cancel!: (error: Error) => void
    const cancelled = new Promise<never>((_resolve, reject) => (cancel = reject))
    this.#promptsAfterStop.add(threadId)
    try {
      this.#resumeCancels.set(threadId, [...(this.#resumeCancels.get(threadId) ?? []), cancel])
      if (clientSubmissionId) {
        claimed.add(clientSubmissionId)
        this.#inFlightSubmissionIds.set(threadId, claimed)
      }
      this.#addSidebarStatus(this.#resumingForPrompt, threadId)
      try {
        await Promise.race([settling.ended.done, cancelled])
      } finally {
        this.#deleteSidebarStatus(this.#resumingForPrompt, threadId)
        this.#removeResumeCancel(threadId, cancel)
        if (clientSubmissionId) claimed.delete(clientSubmissionId)
        if (claimed.size === 0 && this.#inFlightSubmissionIds.get(threadId) === claimed)
          this.#inFlightSubmissionIds.delete(threadId)
      }
      if (
        panicGeneration !== this.#panicGeneration ||
        disposeGeneration !== this.#disposeGeneration
      )
        throw new Error('turn cancelled by panic stop or shutdown')
      return await send(sentAt)
    } finally {
      this.#promptsAfterStop.delete(threadId)
      // What came in behind it goes on when its turn ends; without a turn, now.
      if (this.#hasQueuedTurns(threadId)) void this.#drainQueue(threadId)
      // An account picked while it waited; a prompt that went on has made the move itself.
      else this.#moveToPicked(threadId)
    }
  }

  /**
   * The answer to a prompt this server has already, for a client that sends it again because the
   * line went before it heard: its turn, or its place in the queue. Undefined for a new one, and
   * at once, not as a promise: a Stop read together with a new prompt has to find it on its way.
   * After a restart the queue waits for the user (see #queueWaitsForUser), and sending is what
   * it waits for: it goes on in its order, as with a new prompt.
   */
  sentBefore(
    threadId: string,
    clientSubmissionId: string,
  ):
    | Promise<
        { queued: false; turnId: string } | { queued: true; queuedTurn: QueuedTurn } | undefined
      >
    | undefined {
    const turnId = this.#store.userSubmissionTurn(threadId, clientSubmissionId)
    if (turnId !== undefined) return Promise.resolve({ queued: false, turnId })
    const item = this.#queueEntries(threadId).find(
      (turn) => turn.clientSubmissionId === clientSubmissionId,
    )
    if (!item) {
      // Claimed from the queue, it is on its way to the agent: that has to end first.
      const draining = this.#drainingQueues.get(threadId)
      if (!draining || !this.#store.hasQueuedSubmission(threadId, clientSubmissionId))
        return undefined
      return draining.ended.done.then(() => this.sentBefore(threadId, clientSubmissionId))
    }
    return this.#sendQueuedAgain(threadId, item)
  }

  /** The queue goes on for one of its prompts that was sent again. A Stop ends the start of the
      agent for it, and the prompt goes back to its client as a new one does. */
  async #sendQueuedAgain(
    threadId: string,
    item: QueuedTurnEntry,
  ): Promise<{ queued: true; queuedTurn: QueuedTurn }> {
    const disposed = this.#disposeGeneration
    try {
      await this.trackSubmission(threadId, async () => {
        const stops = this.#submissionStops.getStore()?.stops
        const goOn = async () => {
          if (!stops?.cancelled) await this.#movedFirst(threadId)
          if (stops?.cancelled) throw new Error('turn cancelled while resuming')
          await this.#ensureThread(threadId)
        }
        await (this.#threads.has(threadId) ? goOn() : this.#readBeforeResume(threadId, goOn))
        // Goes nowhere while a turn runs or a Stop holds the queue.
        void this.#drainQueue(threadId)
      })
    } catch (error) {
      // Refused, its words go back to the client: they must not wait here as well.
      if (disposed === this.#disposeGeneration) this.deleteQueuedTurn(threadId, item.id)
      throw error
    }
    return { queued: true, queuedTurn: this.#publicQueuedTurn(item) }
  }

  /** Stop can withdraw an older chat's prompt before even starting its provider, or during it. */
  async #readBeforeResume(threadId: string, read: () => Promise<void>): Promise<void> {
    let cancel!: (error: Error) => void
    const cancelled = new Promise<never>((_, reject) => {
      cancel = reject
    })
    this.#resumeCancels.set(threadId, [...(this.#resumeCancels.get(threadId) ?? []), cancel])
    try {
      await Promise.race([read(), cancelled])
    } finally {
      this.#removeResumeCancel(threadId, cancel)
    }
  }

  #removeResumeCancel(threadId: string, cancel: (error: Error) => void): void {
    const rest = (this.#resumeCancels.get(threadId) ?? []).filter((item) => item !== cancel)
    if (rest.length) this.#resumeCancels.set(threadId, rest)
    else this.#resumeCancels.delete(threadId)
  }

  /**
   * Runs `submit`, which hands a prompt to `threadId`, as a prompt on its way: a Stop sent
   * meanwhile reaches the agent once the prompt has started or queued. The server also runs
   * the work it does before `submitTurn` under this, so a Stop cannot overtake that either.
   */
  trackSubmission<T>(threadId: string, submit: () => Promise<T>): Promise<T> {
    let submission: Promise<T>
    try {
      // The server's own tracking wraps submitTurn's; the prompt was sent under the outer one.
      const outer = this.#submissionStops.getStore()
      submission =
        outer?.threadId === threadId
          ? submit()
          : this.#resumeStops.run(threadId, (stops) =>
              this.#submissionStops.run(
                {
                  threadId,
                  stops,
                  stopRequests: stops.revision,
                  stopCount: this.#stopCounts.get(threadId) ?? 0,
                },
                submit,
              ),
            )
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    const incoming = this.#incomingSubmissions.get(threadId) ?? new Set<Promise<unknown>>()
    incoming.add(submission)
    this.#incomingSubmissions.set(threadId, incoming)
    const arrived = () => {
      incoming.delete(submission)
      if (incoming.size === 0 && this.#incomingSubmissions.get(threadId) === incoming)
        this.#incomingSubmissions.delete(threadId)
    }
    void submission.then(arrived, arrived)
    return submission
  }

  async #submitTurn(
    threadId: string,
    text: string,
    attachments: string[],
    options: TurnOptions,
    clientSubmissionId: string | undefined,
    origin: ApprovalClient = 'unknown',
    ahead = false,
    claim?: string,
    /** When it was sent, for one that waited for a stopped turn to end (`#onceStopped`). */
    waitedSince?: number,
  ): Promise<{ queued: false; turnId: string } | { queued: true; queuedTurn: QueuedTurn }> {
    const panicGeneration = this.#panicGeneration
    const disposeGeneration = this.#disposeGeneration
    if (this.#panicStopping) throw new Error('turn cancelled by panic stop')
    const tracked = this.#submissionStops.getStore()
    const sentUnder = tracked?.threadId === threadId ? tracked.stops : undefined
    // A prompt that was on its way when a Stop came while the chat resumed goes with it.
    const stoppedOnTheWay = () => {
      if (sentUnder?.cancelled) throw new Error('turn cancelled while resuming')
    }
    // At once, before it waits for anything, and without releasing what the Stop held.
    stoppedOnTheWay()
    const byItself = startsItself(clientSubmissionId)
    // The user is writing again after a Stop: what they queued before it may go, in order.
    // A prompt that was already on its way when the Stop came is not that.
    const sentBeforeAStop =
      tracked?.threadId === threadId && tracked.stopRequests !== tracked.stops.revision
    const first = (ahead && this.#queueWaitsForUser(threadId)) || this.#refusedHead(threadId)
    // It goes to the account picked for the chat; should the move fail, it is not sent at all.
    const moved = this.#movedFirst(threadId)
    if (moved) {
      await moved
      stoppedOnTheWay()
    }
    if (!sentBeforeAStop) this.#releaseHeldQueue(threadId, 'a new prompt')
    if (this.#changingProvider.has(threadId)) {
      throw new Error('This chat is moving to another provider. Send again once it has moved.')
    }
    // A Stop while the session resumes cancels this prompt at once; the resume
    // itself can take 10-15 s more to wind down, and the chat must not wait for it.
    // So does a Stop while it waits for an access mode change to the chat first.
    const stop: PromptStopListener = {}
    const listenForStop = () => {
      if (stop.cancelled || this.#threads.has(threadId)) return
      stop.cancelled = new Promise<never>((_resolve, reject) => {
        stop.cancel = reject
      })
      this.#resumeCancels.set(threadId, [
        ...(this.#resumeCancels.get(threadId) ?? []),
        stop.cancel!,
      ])
    }
    let sentAt = 0
    let resuming = false
    let resumed = false
    try {
      const approvalChange = this.#approvalChanges.get(threadId)
      if (approvalChange) {
        listenForStop()
        const changed = approvalChange.catch(() => undefined)
        await (stop.cancelled ? Promise.race([changed, stop.cancelled]) : changed)
      }
      stoppedOnTheWay()
      // A resume can take many seconds. The chat shows the prompt starting from
      // the moment it was sent, not only once the provider session is back.
      // From there, the turn start (or the queue) that follows sets its status.
      resuming = !this.#threads.has(threadId)
      sentAt = waitedSince ?? Date.now()
      if (resuming) this.#addSidebarStatus(this.#resumingForPrompt, threadId)
      listenForStop()
      const ensured = this.#subagentCheckout(threadId)
        ? this.#reopenSubagentCheckout(threadId).then(() => this.#ensureThread(threadId, options))
        : this.#ensureThread(threadId, options)
      await (stop.cancelled ? Promise.race([ensured, stop.cancelled]) : ensured).catch(
        (error: unknown) => {
          // The chat leaves that agent now (`switchAccount`): the prompt goes on with the next.
          if (!this.#leavesHelpers.has(threadId)) throw error
        },
      )
      stoppedOnTheWay()
      // An access mode change that came while the chat resumed. sendTurn would
      // wait for it after the queue check below, and a prompt sent meanwhile
      // would pass that check as well and start beside this one.
      let waited: Promise<void> | undefined
      for (
        let change = this.#approvalChanges.get(threadId);
        change !== undefined && change !== waited;
        change = this.#approvalChanges.get(threadId)
      ) {
        waited = change
        const changed = change.catch(() => undefined)
        await (stop.cancelled ? Promise.race([changed, stop.cancelled]) : changed)
        stoppedOnTheWay()
      }
      resumed = true
    } finally {
      if (resuming) this.#deleteSidebarStatus(this.#resumingForPrompt, threadId)
      if (stop.cancel) this.#removeResumeCancel(threadId, stop.cancel)
      if (!resumed) this.#moveToPicked(threadId)
    }
    // An account picked while the agent was brought back: the prompt goes there as well.
    const movedMeanwhile = this.#movedFirst(threadId)
    if (movedMeanwhile) {
      await movedMeanwhile
      stoppedOnTheWay()
    }
    if (panicGeneration !== this.#panicGeneration || disposeGeneration !== this.#disposeGeneration)
      throw new Error('turn cancelled by panic stop or shutdown')
    if (this.#changingProvider.has(threadId)) {
      throw new Error('This chat is moving to another provider. Send again once it has moved.')
    }
    this.#refuseTakenBack(clientSubmissionId)
    if (clientSubmissionId && !claim) this.#assertFreshSubmissionId(threadId, clientSubmissionId)
    // Refused now rather than when the queue reaches it.
    planModeFor(options.plan, this.#threads.get(threadId)?.session.capabilities.plan)
    const submittedAt = Date.now()
    const id = claim ?? clientSubmissionId
    const submission = id
      ? { id, text, attachments, createdAt: submittedAt, ...(claim ? { queueId: claim } : {}) }
      : undefined
    const queue = this.#queueEntries(threadId)
    const underWay =
      this.#activeTurns.has(threadId) ||
      this.#acceptedTurnStarts.has(threadId) ||
      this.#startingTurns.has(threadId) ||
      this.#drainingQueues.has(threadId) ||
      // The agent is still ending a turn the user stopped and cannot take a prompt yet.
      this.#settlingStops.has(threadId) ||
      // It goes to the account picked for the chat, which waits for the agent's helpers.
      this.#store.nextAccount(threadId) !== undefined
    const enqueue = (before: boolean) => {
      const currentQueue = this.#queueEntries(threadId)
      // Whatever came first takes the results, or the note about lost work, along.
      if (byItself) throw new Error('the chat works again already')
      const queuedTurn: QueuedTurnEntry = {
        id: id ?? crypto.randomUUID(),
        text,
        attachments,
        createdAt: submittedAt,
        options,
        channel: this.#isSideThread(threadId) ? 'side' : 'main',
        ...(id ? { clientSubmissionId: id } : {}),
      }
      if (!claim) this.#store.enqueueQueuedTurn({ ...queuedTurn, threadId })
      else if (!this.#store.restoreQueuedTurn(threadId, claim))
        throw new Error('The saved message was cancelled.')
      // Where it came from is what this server saw on this request, never the id it carries.
      const entry: QueuedTurnEntry =
        origin === 'desktop' ? { ...queuedTurn, fromDesktop: true } : queuedTurn
      // Nothing sends what waits here, though its agent is attached: an access mode change
      // since the restart attached it, or does so while this prompt comes in.
      if (before) {
        // In the database too: the next start reads the order from there.
        for (const _waiting of currentQueue)
          this.#store.moveQueuedTurn(threadId, queuedTurn.id, 'up')
        currentQueue.unshift(entry)
      } else currentQueue.push(entry)
      this.#retainQueueEntries(threadId, currentQueue)
      this.#notifyQueue(threadId)
      if (!this.#activeTurns.has(threadId) && !this.#startingTurns.has(threadId)) {
        void this.#drainQueue(threadId)
      }
      return { queued: true as const, queuedTurn: this.#publicQueuedTurn(queuedTurn) }
    }
    const waited = waitedSince !== undefined
    // What a chat goes on with is the turn those messages waited for.
    const goesOn = clientSubmissionId?.startsWith(WENT_ON_PREFIX) === true
    if (underWay || (queue.length > 0 && !waited && !goesOn))
      return enqueue(first || waited || (ahead && !underWay))

    // Its turn started when it was sent: the chat counted the working time
    // from there, and must not jump back by the resume once the turn starts.
    if (resuming || waited) this.#resumedPromptSentAt.set(threadId, sentAt)
    if (origin !== 'desktop') this.#computerUse.withdraw(threadId)
    let turnId: string
    try {
      turnId = await this.sendTurn(threadId, text, attachments, options, submission)
    } catch (error) {
      // The agent woke up during the checkpoint. Keep this prompt ahead of any that
      // arrived while it was preparing, with the original submission id.
      if (
        error instanceof BackgroundTurnStarted &&
        panicGeneration === this.#panicGeneration &&
        disposeGeneration === this.#disposeGeneration
      )
        return enqueue(true)
      throw error
    } finally {
      this.#resumedPromptSentAt.delete(threadId)
    }
    if (this.#activeTurnIds.get(threadId) === turnId) {
      this.#addSidebarStatus(this.#activeTurns, threadId)
    }
    return { queued: false, turnId }
  }

  queue(threadId: string): QueueState {
    return {
      items: this.#queueEntries(threadId).map((item) => this.#publicQueuedTurn(item)),
      canSteer: this.#canSteerQueue(threadId),
      held: this.#queueWaitsForUser(threadId),
      ...(this.#queueResets.has(threadId)
        ? { resetAt: this.#queueResets.get(threadId)!, scheduled: this.#queueTimers.has(threadId) }
        : {}),
    }
  }

  #canSteerQueue(threadId: string): boolean {
    // A prompt a Stop held can be sent on its own, whatever the agent supports: as a turn
    // of its own, the way steerQueuedTurn sends it.
    if (this.#sendsHeldQueue(threadId)) return true
    const session = this.#threads.get(threadId)?.session
    return session?.capabilities.steer === true && session.steer !== undefined
  }

  /**
   * Whether the chat's waiting prompts go only when the user sends again: a Stop held them, or
   * the server started since (store.ts puts prompts it was sending back in the queue, and
   * nothing attaches the chat's agent for them until the user sends). Not while they go one
   * per turn, also not in the gap between two turns. Send now asks it too (steerQueuedTurn).
   */
  #queueWaitsForUser(threadId: string): boolean {
    if (this.#heldQueues.has(threadId) || this.#refusedHead(threadId)) return true
    return (
      this.#hasQueuedTurns(threadId) &&
      !this.#threads.has(threadId) &&
      !this.#resumingThreads.has(threadId)
    )
  }

  #refusedHead(threadId: string): boolean {
    const refused = this.#refusedPrompts.get(threadId)
    return !!refused && refused.has(this.#queueEntries(threadId)[0]?.id ?? '')
  }

  #forgetRefusal(threadId: string, id: string): void {
    const refused = this.#refusedPrompts.get(threadId)
    if (!refused?.delete(id)) return
    if (!refused.size) this.#refusedPrompts.delete(threadId)
    this.#saveRefusedPrompts()
  }

  /** For the next server, which would take them for waiting ones like any other. */
  #saveRefusedPrompts(): void {
    try {
      this.#store.setRefusedPrompts(this.#refusedPrompts)
    } catch (error) {
      this.#onLog(`the refused prompts could not be noted: ${errorMessage(error)}`)
    }
  }

  #sendsHeldQueue(threadId: string): boolean {
    return (
      (this.#heldQueues.has(threadId) || this.#refusedHead(threadId)) &&
      !this.#activeTurns.has(threadId) &&
      !this.isTurnRunning(threadId)
    )
  }

  /** One line about a chat's queue in the server's log (ids and counts, never prompt text), so
      a prompt that stays queued can be explained afterwards. */
  #logQueue(threadId: string, what: string): void {
    this.#onLog(`queue of ${threadId}: ${what}`)
  }

  /**
   * Whether the chat's account is full by the readings the server holds now (a window every
   * model shares at 100 %, as `accountRoom` reads it). It names no provider and reads no error
   * text: it covers the providers whose adapters report plan limits; without a reading the
   * answer is no, and the queue goes on as before.
   */
  #accountFullNow(threadId: string): boolean {
    const stored = this.#store.thread(threadId)
    return !!stored && this.#accountFull(stored.provider, stored.accountId ?? DEFAULT_ACCOUNT_ID)
  }

  #accountFull(provider: ProviderId, accountId: AccountId): boolean {
    try {
      const entry = this.accountPool(provider).accounts.find((one) => one.accountId === accountId)
      return !!entry && accountRoom(entry, Date.now()) === 'full'
    } catch {
      return false
    }
  }

  /** A Stop holds what waits in the chat's queue until the user sends again. */
  #queueResets = new Map<string, number>()
  #queueTimers = new Map<string, NodeJS.Timeout>()

  restoreQueueWakeups(): void {
    for (const { thread_id: id, wake_at: at } of this.#store.queueWakeups()) {
      const thread = this.#store.thread(id)
      if (
        !thread ||
        thread.closedAt !== undefined ||
        thread.lifecycle.state === 'settled' ||
        !this.#hasQueuedTurns(id)
      ) {
        this.#store.setQueueWakeup(id)
        continue
      }
      this.#heldQueues.add(id)
      this.#queueResets.set(id, at)
      this.#armQueue(id, at)
    }
  }

  #cancelContinue(threadId: string): void {
    if (this.#queueTimers.has(threadId)) this.#store.setQueueWakeup(threadId)
    clearTimeout(this.#queueTimers.get(threadId))
    this.#queueTimers.delete(threadId)
    this.#queueResets.delete(threadId)
  }

  cancelPhoneContinues(device: string): void {
    for (const { thread_id: id } of this.#store.phoneWakeups(device)) {
      clearTimeout(this.#queueTimers.get(id))
      this.#queueTimers.delete(id)
      this.#store.setQueueWakeup(id)
      this.#pushQueue(id)
    }
  }

  continueQueue(threadId: string, head: string, at: number, device?: string): void {
    const reset = this.#queueResets.get(threadId)
    if (
      !reset ||
      !this.#heldQueues.has(threadId) ||
      this.#queueEntries(threadId)[0]?.id !== head ||
      (at !== 0 && (at !== reset || at <= Date.now()))
    )
      throw Error('The queue changed. Check the reset time.')
    this.#store.setQueueWakeup(threadId, at || undefined, device)
    this.#armQueue(threadId, at)
    this.#pushQueue(threadId)
  }

  #armQueue(threadId: string, at: number): void {
    clearTimeout(this.#queueTimers.get(threadId))
    this.#queueTimers.delete(threadId)
    if (at) {
      let retries = 0
      const wake = () => {
        if (this.#queueResets.get(threadId) !== at) return
        if (at > Date.now()) {
          const timer = setTimeout(wake, Math.min(2147483647, at - Date.now()))
          timer.unref()
          this.#queueTimers.set(threadId, timer)
          return
        }
        try {
          this.#cancelContinue(threadId)
        } catch {
          // A restart still sees this wakeup. Never dispatch before its removal commits.
          if (retries++ < 3) {
            this.#queueTimers.set(threadId, setTimeout(wake, QUEUE_RETRY_MS).unref())
          } else {
            this.#logQueue(threadId, 'could not clear the saved wakeup; prompts remain paused')
          }
          return
        }
        const first = this.#queueEntries(threadId)[0]
        const thread = this.#store.thread(threadId)
        if (
          !first ||
          !thread ||
          thread.closedAt !== undefined ||
          thread.lifecycle.state === 'settled' ||
          !this.#heldQueues.has(threadId) ||
          this.#accountFullNow(threadId)
        ) {
          this.#pushQueue(threadId)
          return
        }
        void this.steerQueuedTurn(threadId, first.id, 'phone').catch((error) =>
          this.#reportQueueNotResumed(threadId, errorMessage(error)),
        )
      }
      const timer = setTimeout(wake, Math.max(0, Math.min(2147483647, at - Date.now())))
      timer.unref()
      this.#queueTimers.set(threadId, timer)
    }
  }

  #holdQueue(threadId: string, by: StopCause): void {
    this.#cancelContinue(threadId)
    const draining = this.#drainingQueues.get(threadId)
    if (draining) draining.stoppedBy ??= by
    if (!this.#hasQueuedTurns(threadId) || this.#heldQueues.has(threadId)) return
    this.#heldQueues.add(threadId)
    this.#saveHeldQueues()
    if (by === 'a plan limit') {
      const thread = this.#store.thread(threadId)
      if (thread) {
        const account = this.accountPool(thread.provider).accounts.find(
          (a) => a.accountId === (thread.accountId ?? DEFAULT_ACCOUNT_ID),
        )
        const at = account && availableAgainAt(account, Date.now())
        if (at) this.#queueResets.set(threadId, at)
      }
    }
    const count = this.#queueEntries(threadId).length
    this.#logQueue(threadId, `held ${count} prompt(s) on a Stop by ${by}`)
    // The window says they wait for the user from now, not once the stopped turn has ended.
    this.#pushQueue(threadId)
  }

  /** Which queues wait for the user, for the next server. The chat itself never waits for this. */
  #saveHeldQueues(): void {
    try {
      this.#store.setHeldQueues(
        [...new Set([...this.#heldBefore, ...this.#heldQueues])].filter((threadId) =>
          this.#hasQueuedTurns(threadId),
        ),
      )
    } catch (error) {
      this.#onLog(`the queues that wait could not be noted: ${errorMessage(error)}`)
    }
  }

  /** Ends a Stop's hold on the queue, and tells clients what that does to its actions. */
  #releaseHeldQueue(threadId: string, by: string): void {
    this.#cancelContinue(threadId)
    delete this.#drainingQueues.get(threadId)?.stoppedBy
    const heldBefore = this.#heldBefore.delete(threadId)
    const held = this.#heldQueues.delete(threadId)
    if (held || heldBefore) this.#saveHeldQueues()
    if (!held) return
    this.#logQueue(
      threadId,
      `released ${this.#queueEntries(threadId).length} held prompt(s) by ${by}`,
    )
    // Always told: the window stops saying they wait for the user, whatever the agent can steer.
    this.#pushQueue(threadId)
  }

  /**
   * A prompt claimed for dispatch or steering has not been accepted yet, and its drain gives
   * up once the runtime is gone. Return it to the queue before the runtime goes, or it stays
   * hidden until a restart runs it.
   */
  #returnClaimedPrompt(threadId: string): void {
    const draining = this.#drainingQueues.get(threadId)
    if (!draining || !this.#store.restoreQueuedTurn(threadId, draining.queueId)) return
    this.#reloadQueueEntries(threadId, this.#queuedTurns.get(threadId) ?? [])
    if (draining.stoppedBy) this.#holdQueue(threadId, draining.stoppedBy)
    this.#pushQueue(threadId)
  }

  #notifySteerChange(threadId: string, previous: boolean): void {
    if (previous === this.#canSteerQueue(threadId)) return
    // Detached runtimes still need to revoke the capability clients cached.
    this.#pushQueue(threadId)
  }

  /** Tells clients the chat's queue, attached or not. */
  #pushQueue(threadId: string): void {
    try {
      this.#onQueue(threadId, this.queue(threadId))
    } catch {
      // A failed client notification must not interrupt runtime attachment or cleanup.
    }
  }

  deleteQueuedTurn(threadId: string, queuedTurnId: string): void {
    const queue = this.#queueEntries(threadId)
    const index = queue.findIndex((item) => item.id === queuedTurnId)
    if (index < 0 || !this.#store.deleteQueuedTurn(threadId, queuedTurnId)) {
      throw new Error('That queued prompt already started or was removed.')
    }
    const retryRemaining = index === 0 && this.#refusedHead(threadId)
    this.#forgetRefusal(threadId, queuedTurnId)
    queue.splice(index, 1)
    if (!queue.length) this.#cancelContinue(threadId)
    this.#retainQueueEntries(threadId, queue)
    this.#pushQueue(threadId)
    if (retryRemaining && queue.length) void this.#drainQueue(threadId)
    this.#pruneIdleThreadRuntimes()
  }

  updateQueuedTurn(
    threadId: string,
    id: string,
    change: { text: string } | { index: number },
    desktop: boolean,
  ): void {
    const queue = this.#queueEntries(threadId)
    const from = queue.findIndex((item) => item.id === id)
    if (from < 0) throw Error('That queued prompt already started or was removed.')
    const refused = this.#refusedHead(threadId)
    this.#store.updateQueuedTurn(threadId, id, change)
    const item = queue[from]!
    if ('text' in change) {
      item.text = change.text
      // Editing a window's prompt from a phone cannot inherit computer use.
      if (!desktop) delete item.fromDesktop
    } else {
      queue.splice(from, 1)
      queue.splice(change.index, 0, item)
    }
    this.#pushQueue(threadId)
    if (refused && !this.#refusedHead(threadId)) void this.#drainQueue(threadId)
  }

  moveQueuedTurn(threadId: string, queuedTurnId: string, direction: 'up' | 'down'): void {
    const queue = this.#queueEntries(threadId)
    const from = queue.findIndex((item) => item.id === queuedTurnId)
    const to = from + (direction === 'up' ? -1 : 1)
    if (from < 0 || to < 0 || to >= queue.length) return
    const refused = this.#refusedHead(threadId)
    if (!this.#store.moveQueuedTurn(threadId, queuedTurnId, direction)) return
    ;[queue[from], queue[to]] = [queue[to]!, queue[from]!]
    this.#pushQueue(threadId)
    if (refused && !this.#refusedHead(threadId)) void this.#drainQueue(threadId)
  }

  async steerQueuedTurn(
    threadId: string,
    queuedTurnId: string,
    /** Who moved it forward; anything but the proven window takes back computer use. */
    origin: ApprovalClient = 'unknown',
  ): Promise<void> {
    if (origin !== 'desktop') this.#computerUse.withdraw(threadId)
    // A Stop held the queue, or a restart left it waiting: the prompt the user picks goes now,
    // as a turn of its own. The Stop may have ended an agent that would not stop, and after a
    // restart no agent is attached, so its chat resumes first.
    if (
      this.#queueWaitsForUser(threadId) &&
      !this.#activeTurns.has(threadId) &&
      !this.isTurnRunning(threadId)
    ) {
      // A Stop or Stop all while it waits wins, as it does for a prompt the user sends.
      return this.#resumeStops.run(threadId, async (stops) => {
        const panicGeneration = this.#panicGeneration
        const disposeGeneration = this.#disposeGeneration
        const stoppedMeanwhile = () => {
          if (
            this.#panicStopping ||
            panicGeneration !== this.#panicGeneration ||
            disposeGeneration !== this.#disposeGeneration
          )
            throw new Error('turn cancelled by panic stop or shutdown')
          if (stops.cancelled) throw new Error('turn cancelled while resuming')
        }
        const ready = async () => {
          // An access mode change resumes the chat itself, in its new mode.
          const approvalChange = this.#approvalChanges.get(threadId)
          if (approvalChange) await approvalChange.catch(() => undefined)
          stoppedMeanwhile()
          // It goes to the account picked for the chat, as a new prompt does.
          await this.#movedFirst(threadId)
          stoppedMeanwhile()
          await this.#ensureThread(threadId)
        }
        // Before anything is awaited: a Stop can be read right behind it.
        await this.#readBeforeResume(threadId, ready)
        stoppedMeanwhile()
        return this.#sendHeldQueuedTurn(threadId, queuedTurnId)
      })
    }
    const session = this.#get(threadId).session
    // No turn runs and nothing holds the queue: it goes on by itself, in its order. "Send next
    // now" then sends the picked prompt as a turn of its own. While a waiting prompt is on its
    // way, or the agent still ends a stopped turn, the queue goes on once that is done; a
    // prompt picked first before stays first. One that has gone already is not sent again.
    if (!this.#activeTurns.has(threadId)) {
      if (this.#drainingQueues.has(threadId)) return
      if (!this.isTurnRunning(threadId)) {
        if (!this.#queueEntries(threadId).some((item) => item.id === queuedTurnId)) return
        const settling = this.#settlingStops.get(threadId)
        if (settling) {
          settling.sendFirst ??= queuedTurnId
          return
        }
        return this.#drainQueueOnce(threadId, queuedTurnId, true)
      }
      throw new Error('there is no running turn to steer')
    }
    if (!session.capabilities.steer || !session.steer) {
      throw new Error('this agent does not support steering a running turn')
    }
    if (this.#drainingQueues.has(threadId))
      throw new Error('a queued prompt is already being steered')

    const queue = this.#queueEntries(threadId)
    const index = queue.findIndex((item) => item.id === queuedTurnId)
    if (index < 0) throw new Error('queued prompt not found')
    const queued = queue[index]!
    const activeTurnId = this.#activeTurnIds.get(threadId)
    if (queued.clientSubmissionId && !activeTurnId) {
      throw new Error('running turn identity is not available yet')
    }
    // A prompt joins the turn it is handed to: one for plan mode must not join a turn that
    // builds, nor one to build a turn that only plans. It goes on its own when the turn ends.
    const planning = activeTurnId !== undefined && this.#planTurnIds.get(threadId) === activeTurnId
    if (Boolean(queued.options.plan) !== planning) {
      throw new Error(
        planning
          ? 'This turn only plans. Your message goes when it ends.'
          : 'This message is for plan mode. It goes when this turn ends.',
      )
    }
    const claimed = this.#store.claimQueuedTurn(threadId, queuedTurnId, 'steer')
    if (!claimed) throw new Error('queued prompt is no longer available')
    const [item] = queue.splice(index, 1)
    if (!item) return
    // Its words join the running turn: a permission given before must not cover a prompt
    // that did not come from this computer's window.
    if (!item.fromDesktop) this.#computerUse.withdraw(threadId)
    this.#retainQueueEntries(threadId, queue)
    const claimedIds = this.#inFlightSubmissionIds.get(threadId) ?? new Set<string>()
    if (item.clientSubmissionId) {
      claimedIds.add(item.clientSubmissionId)
      this.#inFlightSubmissionIds.set(threadId, claimedIds)
    }
    this.#notifyQueue(threadId)
    const ownedTurnKey = activeTurnId ? userTurnKey(threadId, activeTurnId) : undefined
    const alreadyOwned = ownedTurnKey ? this.#serverOwnedUserTurns.has(ownedTurnKey) : false
    // The creative skills note of a prompt queued with Creatify on. It needs the
    // turn's id: the transcript must show the words, not what the agent got.
    const creatifyNote =
      activeTurnId && item.attachments.some(isCreatifyAttachment)
        ? this.#bundledSkills().creatify
        : ''
    // So does the note that says what the names picked in it are, read before it is handed over.
    const names = activeTurnId !== undefined && pickedNames(item.text).length > 0
    const memory = activeTurnId ? this.#memoryToTell(threadId, item.text) : undefined
    // The agent's own copy of the steered words is left out of a turn TasteCode
    // records the prompts of, so there TasteCode records these too.
    const recordsSteer = Boolean(
      activeTurnId && (item.clientSubmissionId || alreadyOwned || creatifyNote || names || memory),
    )
    if (ownedTurnKey && recordsSteer) this.#serverOwnedUserTurns.add(ownedTurnKey)
    const generation = this.#panicGeneration
    const draining: QueueDrain = { queueId: item.id, ended: untilEnded() }
    this.#drainingQueues.set(threadId, draining)
    const current = () =>
      generation === this.#panicGeneration && this.#threads.get(threadId)?.session === session
    const restore = () => {
      if (!current() || !this.#store.restoreQueuedTurn(threadId, item.id)) return
      // The empty array may have been evicted or replaced while steering.
      // Reload durable order so prompts added or moved meanwhile stay intact.
      this.#reloadQueueEntries(threadId, [...(this.#queuedTurns.get(threadId) ?? []), item])
      if (draining.stoppedBy) this.#holdQueue(threadId, draining.stoppedBy)
      this.#notifyQueue(threadId)
    }
    const attachments = item.attachments.map(this.#attachmentPath)
    try {
      this.#noteUserPrompt(threadId, item.text, item.clientSubmissionId, 'running turn')
      // A prompt queued with Creatify on (or, before it, Design mode) carries TasteCode's
      // marker. It is no file: an agent handed it as one tries to read tastecode://….
      const picked = names ? await this.#pickedNote(this.#get(threadId), item.text) : ''
      if (!current() || (names && this.#activeTurnIds.get(threadId) !== activeTurnId))
        throw new Error('there is no running turn to steer')
      if (memory) this.#memoryGoesOut(threadId)
      await session.steer(
        threadId,
        `${item.text}${creatifyNote}${picked}${memory?.note ?? ''}`,
        attachments.filter((attachment) => !isModeMarker(attachment)),
      )
      if (!current()) return
      if (memory && activeTurnId && this.#activeTurnIds.get(threadId) === activeTurnId)
        this.#memoryTurns.set(threadId, { turnId: activeTurnId, mark: memory.mark, steered: true })
      // An acknowledged steer belongs to the captured turn even when that turn
      // finished before this continuation ran; restoring it would run it twice.
      if (activeTurnId && recordsSteer) {
        this.#recordUserSubmission(threadId, activeTurnId, {
          id: item.clientSubmissionId ?? item.id,
          text: item.text,
          attachments,
          createdAt: item.createdAt,
          queueId: item.id,
          ...(item.channel ? { channel: item.channel } : {}),
        })
      } else {
        this.#store.completeQueuedTurn(threadId, item.id)
      }
    } catch (error) {
      if (!current()) throw error
      if (ownedTurnKey && !alreadyOwned) this.#serverOwnedUserTurns.delete(ownedTurnKey)
      restore()
      throw error
    } finally {
      if (item.clientSubmissionId) {
        claimedIds.delete(item.clientSubmissionId)
        if (claimedIds.size === 0 && this.#inFlightSubmissionIds.get(threadId) === claimedIds)
          this.#inFlightSubmissionIds.delete(threadId)
      }
      if (this.#drainingQueues.get(threadId) === draining) {
        this.#drainingQueues.delete(threadId)
        void this.#drainQueue(threadId)
      }
      draining.ended.end()
    }
  }

  /**
   * Log first, then broadcast.
   *
   * A client that reconnects mid-turn catches up from the log. An event that
   * went out but was never recorded would be one it can never get back, so the
   * write has to happen first even though it is the slower half. One whose write
   * fails waits and is tried again; the caller hears nothing of it.
   */
  #record(threadId: string, event: DomainEvent): void {
    if (this.#discardedSideThreads.has(threadId)) return
    if (event.type === 'item.delta') {
      this.#unsavedEvents.write(threadId, event)
      return
    }
    this.#trackOpenRequest(threadId, event)
    if (event.type === 'diff.updated') {
      // Codex repeats the whole unchanged turn patch after most items. Each
      // copy would be another full patch in the log that replay then discards.
      const recorded = this.#recordedTurnDiffs.get(threadId)
      const diff = limitTurnDiff(event.diff)
      if (recorded?.turnId === event.turnId && recorded.diff === diff) return
      if (diff !== event.diff) {
        this.#onLog(`Turn patch cut to its smaller files: ${event.diff.length} characters`)
        event = { ...event, diff }
      }
    }
    if ((event.type === 'item.started' || event.type === 'item.completed') && event.item.subagent)
      this.#noteEngineSubagent(threadId, event.item)
    this.#unsavedEvents.write(threadId, event)
  }

  #writeEvent(threadId: string, event: DomainEvent): void {
    if (event.type === 'item.delta') {
      this.#recordedDeltas.push(threadId, event)
      return
    }
    this.#recordedDeltas.flush(threadId)
    this.#commitRecord(threadId, event)
  }

  /** Writes to a chat's log. A failure says that nothing was written, and a full disk is told. */
  #saved<T>(write: () => T): T {
    try {
      return write()
    } catch (error) {
      const now = performance.now()
      if (
        isDiskFull(error) &&
        (this.#toldDiskFullAt === undefined || now - this.#toldDiskFullAt > DISK_FULL_AGAIN_MS)
      ) {
        this.#toldDiskFullAt = now
        this.#onDiskFull()
      }
      throw new NotSavedError(error)
    }
  }

  /** For a step after a saved row: a full disk there must not keep the row from the window. */
  #afterSaved(step: () => void): void {
    try {
      step()
    } catch (error) {
      if (!isStorageFailure(error)) throw error
      this.#onLog(`Could not save what follows from an event: ${errorMessage(error)}`)
    }
  }

  /** Buffered text goes out now; what cannot be saved stays buffered and is tried again. */
  #flushDeltas(threadId: string): void {
    try {
      this.#recordedDeltas.flush(threadId)
    } catch (error) {
      if (!(error instanceof NotSavedError)) throw error
    }
  }

  /** Persist and publish one coalesced stream after the write commits. */
  #commitRecordedDelta(threadId: string, event: ItemDeltaEvent): void {
    if (this.#discardedSideThreads.has(threadId)) return
    const { seq, serializedEvent } = this.#saved(() =>
      this.#store.appendWithSerializedEvent(threadId, event),
    )
    if (this.#sideParents.has(threadId)) {
      this.#onSideEvent(threadId, event, seq, serializedEvent)
    } else if (this.#subagentParents.size > 0 && this.#subagentParents.has(threadId)) {
      this.#onSubagentEvent(
        threadId,
        this.#subagentParents.get(threadId)!,
        event,
        seq,
        serializedEvent,
      )
    } else {
      this.#onEvent(threadId, event, seq, serializedEvent)
    }
  }

  /** Persist and then publish one shared multi-thread delta window atomically. */
  #commitRecordedDeltas(records: RecordedDelta[]): void {
    const accepted =
      this.#discardedSideThreads.size === 0
        ? records
        : records.filter(({ threadId }) => !this.#discardedSideThreads.has(threadId))
    const only = accepted[0]
    if (accepted.length === 1 && only) {
      this.#commitRecordedDelta(only.threadId, only.event)
      return
    }
    if (accepted.length === 0) return
    const persisted = this.#saved(() => this.#store.appendBatchWithSerializedEvents(accepted))
    for (let index = 0; index < accepted.length; index += 1) {
      const { threadId, event } = accepted[index]!
      const { seq, serializedEvent } = persisted[index]!
      if (this.#sideParents.has(threadId)) {
        this.#onSideEvent(threadId, event, seq, serializedEvent)
      } else if (this.#subagentParents.size > 0 && this.#subagentParents.has(threadId)) {
        this.#onSubagentEvent(
          threadId,
          this.#subagentParents.get(threadId)!,
          event,
          seq,
          serializedEvent,
        )
      } else {
        this.#onEvent(threadId, event, seq, serializedEvent)
      }
    }
  }

  #commitRecord(threadId: string, event: DomainEvent): void {
    if (this.#discardedSideThreads.has(threadId)) return
    if (
      event.type === 'turn.completed' &&
      this.#activeTurnIds.has(threadId) &&
      this.#activeTurnIds.get(threadId) !== event.turnId
    ) {
      return
    }
    if (event.type === 'turn.started') this.#userStoppedTurns.delete(threadId)
    // An agent reports the work the user stopped as failed once it has killed
    // it, often after the turn ended ("runner pipe closed"). It was stopped.
    if (
      event.type === 'item.completed' &&
      event.item.status === 'failed' &&
      event.item.turnId === this.#userStoppedTurns.get(threadId)
    ) {
      event = { ...event, item: { ...event.item, status: 'started' } }
    }
    event = this.#stepTimes.timed(threadId, event)
    let matchedStart: PendingTurnStart | undefined
    if (event.type === 'turn.started') {
      const pending = this.#pendingTurnStarts.get(threadId)
      const unsolicited =
        pending?.dispatched &&
        this.#threads.get(threadId)?.session.isPromptTurn?.(event.turn.id) === false
      if (unsolicited) pending.interruptedByBackground = true
      matchedStart =
        this.#acceptedTurnStarts.get(threadId)?.get(event.turn.id) ??
        (pending?.dispatched && !unsolicited ? pending : undefined)
      if (matchedStart) {
        event = {
          ...event,
          turn: {
            ...event.turn,
            createdAt: matchedStart.acceptedAt,
            ...(matchedStart.plan ? { plan: matchedStart.plan } : {}),
          },
        }
      }
    }
    if (event.type === 'turn.completed') event = { ...event, completedAt: Date.now() }
    // The store ends the undo of a restore with this row: git may drop what only that kept.
    const release =
      event.type === 'turn.started' && this.#store.hasRestoreUndo(threadId)
        ? this.checkpointRelease(threadId)
        : undefined
    // Before anything else: when this fails, the chat stands where it stood and the event is
    // tried again (unsaved-events.ts).
    const { seq, serializedEvent } = this.#saved(() =>
      this.#store.appendWithSerializedEvent(threadId, event),
    )
    if (release) this.#releaseLater(release)
    if (event.type === 'turn.started') {
      if (matchedStart && this.#pendingTurnStarts.get(threadId) === matchedStart)
        this.#pendingTurnStarts.delete(threadId)
      else this.#deleteAcceptedTurnStart(threadId, event.turn.id)
      // Which turn plans, for a prompt that would be handed to it mid-turn (steerQueuedTurn).
      if (matchedStart?.plan) this.#planTurnIds.set(threadId, event.turn.id)
      else this.#planTurnIds.delete(threadId)
    }
    if (event.type === 'turn.completed') {
      if (event.status === 'completed') {
        const thread = this.#store.thread(threadId)
        if (thread) {
          this.#scope(
            thread.provider,
            sourceAccount(thread.agent, thread.accountId),
          ).controls.clearSignInRefused(thread.provider, thread.agent)
        }
      }
      this.#noteTurnDiffFromCheckpoint(threadId, event.turnId)
      this.#deleteAcceptedTurnStart(threadId, event.turnId)
      const draining = this.#drainingQueues.get(threadId)
      if (draining) draining.completedTurnId = event.turnId
      const starting = this.#turnStartBarriers.get(threadId)
      if (starting) starting.turnCompleted = true
    }
    if (event.type === 'thread.error') {
      if (this.#pendingTurnStarts.get(threadId)?.dispatched)
        this.#pendingTurnStarts.delete(threadId)
      this.#acceptedTurnStarts.delete(threadId)
    }
    if (event.type === 'turn.started') {
      this.#touchThreadRuntime(threadId)
      this.#addSidebarStatus(this.#activeTurns, threadId)
      // A turn the agent began without a prompt of ours dates from now.
      if (this.#activeTurnIds.get(threadId) !== event.turn.id)
        this.#activeTurnStopsBefore.set(
          threadId,
          matchedStart?.stopsBefore ?? this.#stopCounts.get(threadId) ?? 0,
        )
      this.#activeTurnIds.set(threadId, event.turn.id)
      this.#turnWrittenPaths.delete(threadId)
    }
    if (
      (event.type === 'item.started' || event.type === 'item.completed') &&
      event.item.type === 'file_change' &&
      event.item.path
    ) {
      const paths = this.#turnWrittenPaths.get(threadId) ?? new Map<string, string>()
      if (event.item.status === 'failed') paths.delete(event.item.id)
      // Only a folder that was removed has a `/` at its end here.
      else paths.set(event.item.id, event.item.path.replace(/\/+$/, ''))
      this.#turnWrittenPaths.set(threadId, paths)
      // A change that only began may still wait for a yes, or get a no.
      if (event.type === 'item.completed' && event.item.status === 'completed')
        this.#noteChangedCheckout(threadId, event.item.path)
    }
    if (
      event.type === 'item.completed' &&
      event.item.type === 'command' &&
      event.item.command &&
      this.#store.thread(threadId)
    ) {
      let shell = this.#chatShells.get(threadId)
      if (!shell) {
        shell = this.#shellOf(threadId)
        this.#chatShells.set(threadId, shell)
      }
      const succeeded =
        event.item.status === 'completed' &&
        (event.item.exitCode === undefined || event.item.exitCode === 0)
      const targets = shell.ran(
        event.item.id,
        event.item.command,
        event.item.cwd,
        !succeeded || ranBehind(event.item.background, event.item.text),
      )
      if (targets.length > 0 && succeeded) {
        const paths = this.#turnWrittenPaths.get(threadId) ?? new Map<string, string>()
        const prefix = `${event.item.id}:`
        for (const key of [...paths.keys()]) {
          if (key.startsWith(prefix)) paths.delete(key)
        }
        targets.forEach((target, index) => paths.set(`${prefix}${index}`, target))
        // Clearing a build folder is no sign that a chat edits files beside another one.
        for (const target of targets)
          if (!target.endsWith('/')) this.#noteChangedCheckout(threadId, target)
        this.#turnWrittenPaths.set(threadId, paths)
      }
    }
    let endedPlanTurn = false
    if (event.type === 'turn.completed' || event.type === 'thread.error') {
      this.#markIdleRuntimeEligible(threadId)
      this.#deleteSidebarStatus(this.#activeTurns, threadId)
      const activeTurnId =
        event.type === 'turn.completed' ? event.turnId : this.#activeTurnIds.get(threadId)
      this.#activeTurnIds.delete(threadId)
      this.#browserGrants.ended(threadId)
      endedPlanTurn = this.#planTurnIds.has(threadId)
      this.#planTurnIds.delete(threadId)
      this.#activeTurnStopsBefore.delete(threadId)
      if (activeTurnId) this.#serverOwnedUserTurns.delete(userTurnKey(threadId, activeTurnId))
      this.#suppressedUserItems.delete(threadId)
      this.#recordedTurnDiffs.delete(threadId)
      this.#endWritingBeside(threadId)
      this.#releaseCheckoutIfIdle(threadId)
    }
    if (event.type === 'diff.updated' && this.#activeTurnIds.get(threadId) === event.turnId) {
      this.#recordedTurnDiffs.set(threadId, { turnId: event.turnId, diff: event.diff })
    }
    const affectsInbox = affectsInboxProjection(event)
    if (
      affectsInbox &&
      this.#inboxProjectionsLoaded &&
      !this.#staleInboxProjectionThreads.has(threadId)
    ) {
      const inboxProjection = this.#inboxProjections.get(threadId) ?? emptyInboxProjection()
      applyInboxProjectionEvent(inboxProjection, event)
      if (isEmptyInboxProjection(inboxProjection)) this.#inboxProjections.delete(threadId)
      else this.#inboxProjections.set(threadId, inboxProjection)
    }
    if (affectsInbox) this.#recordSidebarStatusChange(threadId)
    const sideChat = this.#sideParents.has(threadId)
    const subagentParent = this.#subagentParents.get(threadId)
    if (
      !sideChat &&
      subagentParent === undefined &&
      (event.type === 'turn.started' ||
        event.type === 'approval.requested' ||
        event.type === 'user_input.requested')
    ) {
      this.#afterSaved(() => this.#wakeForActivity(threadId))
    }
    if (
      !sideChat &&
      subagentParent === undefined &&
      (event.type === 'turn.completed' || event.type === 'thread.error')
    ) {
      this.#afterSaved(() => this.#wakeForActivity(threadId, true))
    }
    if (sideChat) this.#onSideEvent(threadId, event, seq, serializedEvent)
    else if (subagentParent !== undefined) {
      this.#onSubagentEvent(threadId, subagentParent, event, seq, serializedEvent)
      this.#subagents.childEvent(threadId, event)
    } else {
      this.#onEvent(threadId, event, seq, serializedEvent)
      if (event.type === 'turn.started') this.#until.turnStarted(threadId)
      if (event.type === 'turn.completed' || event.type === 'thread.error') {
        // A plan waits for the user's word before anything is done towards the command.
        this.#until.turnEnded(
          threadId,
          event.type === 'turn.completed' &&
            event.status === 'completed' &&
            !this.#planAsked.has(threadId),
        )
        this.#computerUse.turnEnded(threadId)
      }
    }
    // What its turn started carries on in the background, a sub-agent's own included.
    if (!sideChat && event.type === 'turn.started') {
      const plan = event.turn.plan !== undefined
      this.#afterSaved(() => this.#subagents.parentTurnStarted(threadId, { plan }))
    }
    if (!sideChat && (event.type === 'turn.completed' || event.type === 'thread.error')) {
      const how =
        event.type === 'thread.error'
          ? 'failed'
          : event.status === 'interrupted'
            ? 'stopped'
            : event.status
      this.#afterSaved(() =>
        this.#subagents.parentTurnEnded(threadId, how, { plan: endedPlanTurn }),
      )
    }
    if (
      event.type === 'turn.started' &&
      matchedStart?.submission &&
      !this.#serverOwnedUserTurns.has(userTurnKey(threadId, event.turn.id))
    ) {
      this.#recordUserSubmission(threadId, event.turn.id, matchedStart.submission)
    }
    if (event.type === 'turn.completed' && this.#hasQueuedTurns(threadId)) {
      // A turn that failed on an account its readings now show full stopped at a plan or rate
      // limit: what waits would go to the same full account and be refused one after another,
      // so it is held as after a Stop, until the user sends again or sends one of them.
      // Not where the user picked another account meanwhile: what waits goes there.
      if (
        event.status === 'failed' &&
        this.#store.nextAccount(threadId) === undefined &&
        this.#accountFullNow(threadId)
      )
        this.#holdQueue(threadId, 'a plan limit')
      // A held queue does not drain; its prompts can now be sent on their own instead.
      if (this.#sendsHeldQueue(threadId)) this.#notifySteerChange(threadId, false)
      void this.#drainQueue(threadId)
    }
    if (event.type === 'turn.completed' || event.type === 'thread.error') {
      this.#moveToPicked(threadId)
      const attached = this.#threads.get(threadId)
      if (
        attached &&
        this.#staleSignIns.has(attached.session) &&
        this.#canReleaseIdleRuntime(threadId, this.#store.queuedThreadIds())
      )
        this.#releaseIdleRuntime(threadId)
      if (this.#activeTurns.size > 0) this.#scheduleIdleRuntimePrune()
      else this.#pruneIdleThreadRuntimes()
    }
  }

  #recordUserSubmission(threadId: string, turnId: string, submission: UserSubmission): void {
    this.#serverOwnedUserTurns.add(userTurnKey(threadId, turnId))
    if (startsItself(submission.id)) {
      // The user wrote nothing: a line says what started the turn.
      this.#record(threadId, {
        type: 'item.completed',
        item: {
          id: submission.id,
          turnId,
          type: 'notice',
          status: 'completed',
          text: submission.text,
          createdAt: submission.createdAt,
        },
      })
      return
    }
    const visibleAttachments = submission.attachments.filter(
      (attachment) => !isModeMarker(attachment),
    )
    const event: DomainEvent = {
      type: 'item.completed',
      item: {
        id: submission.id,
        turnId,
        type: 'message',
        role: 'user',
        status: 'completed',
        text: submission.text,
        ...(visibleAttachments.length > 0
          ? {
              attachments: visibleAttachments,
            }
          : {}),
        createdAt: submission.createdAt,
      },
    }
    const { queueId, channel } = submission
    if (queueId) {
      this.#unsavedEvents.run(threadId, () =>
        this.#commitQueuedSubmission(threadId, queueId, event, channel),
      )
    } else {
      this.#record(threadId, event)
    }
  }

  #commitQueuedSubmission(
    threadId: string,
    queueId: string,
    event: DomainEvent,
    channel: UserSubmission['channel'],
  ): void {
    const { seq, serializedEvent } = this.#saved(() =>
      this.#store.appendAndCompleteQueuedTurn(threadId, queueId, event),
    )
    // A queued Side-chat prompt must stay on the Side-chat stream when it
    // replays: the stored channel wins, and rows written before the channel
    // was persisted fall back to the thread's side-chat linkage.
    const side = channel !== undefined ? channel === 'side' : this.#isSideThread(threadId)
    // A sub-agent's chat streams on its own channel, as #record sends its other
    // events; its open detail would otherwise miss the prompt until reopened.
    const subagentParent = this.#subagentParents.get(threadId)
    if (side) this.#onSideEvent(threadId, event, seq, serializedEvent)
    else if (subagentParent !== undefined)
      this.#onSubagentEvent(threadId, subagentParent, event, seq, serializedEvent)
    else this.#onEvent(threadId, event, seq, serializedEvent)
  }

  /** A thread's history, for a client opening or reattaching to it. */
  async history(threadId: string, afterSeq = 0): Promise<HistoryEntry[]> {
    return (await this.#readHistory(threadId, afterSeq)).events
  }

  /** Preserve fresh snapshot JSON so the server does not encode a long replay twice. */
  async historyForResponse(threadId: string, afterSeq = 0): Promise<HistoryRead> {
    return this.#readHistory(threadId, afterSeq)
  }

  /** The newest turns, or the ones before a cursor, as much of them as one page holds. */
  async historyPage(
    threadId: string,
    request: { before?: string | undefined; turnLimit?: number | undefined },
  ): Promise<HistoryPage> {
    const before =
      request.before === undefined ? undefined : decodeHistoryCursor(threadId, request.before)
    await this.#readyToRead(threadId)
    return readHistoryPage(this.#store, threadId, { before, turnLimit: request.turnLimit })
  }

  /** What happened after `afterSeq`; undefined when it is more than one answer holds. */
  async historyAfter(threadId: string, afterSeq: number): Promise<HistoryEntry[] | undefined> {
    await this.#readyToRead(threadId)
    return readHistoryAfter(this.#store, threadId, afterSeq)
  }

  /** One step whole, for a page that sent it shortened. */
  async historyItem(threadId: string, itemId: string): Promise<Item> {
    await this.#readyToRead(threadId)
    const item = await readHistoryItem(this.#store, threadId, itemId)
    if (!item) throw new Error('This step is no longer in the chat.')
    return item
  }

  /** Whether a row of a chat's history passes a test; the newest rows are looked at first. */
  async historyHas(threadId: string, test: (entry: HistoryEntry) => boolean): Promise<boolean> {
    await this.#readyToRead(threadId)
    return historyHas(this.#store, threadId, test)
  }

  /** A turn's change whole, for a page that sent it shortened. */
  async turnVersion(threadId: string) {
    return this.#store.lastSeq(threadId) + ':' + (await checkoutVersion(this.#repoPath(threadId)))
  }

  turnDiff(threadId: string, turnId: string): string {
    return this.#store.turnDiff(threadId, turnId) ?? ''
  }

  async #readyToRead(threadId: string): Promise<void> {
    await this.#restoringThreads.get(threadId)
    // A chat deleted meanwhile, for example under an older page's cursor, has nothing to read.
    if (!this.#store.thread(threadId)) throw new Error('Thread not found')
    this.#touchThreadRuntime(threadId)
    this.#flushDeltas(threadId)
  }

  async #readHistory(threadId: string, afterSeq: number): Promise<HistoryRead> {
    await this.#restoringThreads.get(threadId)
    this.#touchThreadRuntime(threadId)
    this.#flushDeltas(threadId)
    if (afterSeq !== 0) return { events: this.#store.history(threadId, afterSeq) }
    return this.#wholeHistory(threadId) ?? { events: await this.#newestHistory(threadId) }
  }

  /** All of a chat, as it is shown; undefined when that is more than this process may hold. */
  #wholeHistory(threadId: string): HistoryRead | undefined {
    const most = this.#wholeHistoryBytes
    const snapshot = this.#store.tailReplaySnapshotForResponse(threadId, most)
    if (snapshot) {
      return {
        events: snapshot.entries,
        serializedEvents: snapshot.serializedEntries,
      }
    }
    // A thread deleted meanwhile, for example under an older-page cursor, has no
    // replay to build; saving it used to fail on the missing thread, and so does this.
    if (!this.#store.thread(threadId)) throw new Error('Thread not found')
    // A saved replay counts as well: a chat with one never reached the bound by its newer rows.
    const base = this.#store.replaySnapshotBase(
      threadId,
      (seq, bytes) =>
        bytes <= most && this.#store.historyWithin(threadId, seq, most - bytes) === seq,
    )
    const from = base?.seq ?? 0
    if (!base && this.#store.historyWithin(threadId, 0, most) > 0) return undefined
    const tail = this.#store.history(threadId, from)
    const compacted = compactHistoryReplay(base ? [...base.entries, ...tail] : tail)
    const seq = tail.at(-1)?.seq ?? base?.seq ?? 0
    // History skips unreadable and retired rows, so `seq` can name an older
    // event than the thread's newest row; this replay still read to the end.
    const serializedEvents = this.#store.saveReplaySnapshot(threadId, seq, compacted, {
      readToEnd: true,
      most,
    })
    return { events: compacted, serializedEvents }
  }

  /** The newest turns of a chat too long to read whole, or as much of the newest one as fits. */
  async #newestHistory(threadId: string): Promise<HistoryEntry[]> {
    const store = this.#store
    const before = store.lastSeq(threadId) + 1
    const part = await store.newestPart(threadId, this.#wholeHistoryBytes, before)
    const opening = await store.historyOpening(threadId, part)
    const rows = await store.historyInSlices(threadId, part.newest)
    // What came meanwhile was told to the client already, so it has to be in the answer.
    this.#flushDeltas(threadId)
    const newest = compactHistoryReplay([
      ...opening,
      ...rows,
      ...store.history(threadId, before - 1),
    ])
    // The last row says how far the answer goes, also where older turns were saved after it.
    const last = newest.at(-1)
    if (last && last.seq < before - 1 && store.historyHasImportedTurns(threadId))
      newest[newest.length - 1] = { ...last, seq: before - 1 }
    return newest
  }

  /**
   * A chat as an agent that goes on from it is told of it, up to before the row `before`. One too
   * long to read whole gives its newest part, whatever turn that begins in, and in front of it
   * what the user said earlier: the first message says what the work is, and the rules in it hold.
   */
  async #conversation(threadId: string, before = Number.MAX_SAFE_INTEGER): Promise<Conversation> {
    await this.#restoringThreads.get(threadId)
    this.#touchThreadRuntime(threadId)
    this.#flushDeltas(threadId)
    const whole = this.#wholeHistory(threadId)
    if (whole) return { entries: whole.events.filter((entry) => entry.seq < before) }
    const store = this.#store
    const end = Math.min(before, store.lastSeq(threadId) + 1)
    const part = await store.newestPart(threadId, this.#wholeHistoryBytes, end, { anywhere: true })
    const start = store.historyStart(threadId)
    const rows = await store.historyInSlices(threadId, part.newest)
    const newest = store.historyHasImportedTurns(threadId)
      ? compactOrderedReplay(rows)
      : compactHistoryReplay(rows)
    if (part.older.length === 0) return { entries: newest, start }
    const said = store.userMessagesIn(threadId, part.older, OLDER_MESSAGES_BYTES)
    const items = store.itemsIn(threadId, part.older)
    const told = said.entries.length + said.left
    return {
      entries: [...said.entries, ...newest],
      start,
      unread: {
        messages: said.left,
        others: items === undefined ? undefined : Math.max(0, items - told),
      },
    }
  }

  async diff(threadId: string): Promise<SessionDiff> {
    return readSessionDiff(this.#diffRepoPath(threadId), threadId, this.#store)
  }

  /** What the user has looked at of these changed files (Changes), as they are now. */
  async seenChanges(threadId: string, paths: readonly string[]): Promise<SeenChange[]> {
    const root = canonicalCheckoutRoot(this.#diffRepoPath(threadId))
    const began = this.#store.thread(threadId)?.createdAt ?? 0
    return readSeen(root, threadId, paths, began, this.#store.seenChanges)
  }

  /** Notes what the user looked at (`seen`), or wants as new again (`unseen`); with a mark's
      `undo` it is that mark that is taken back, while it is known. */
  async markChanges(
    threadId: string,
    seen: readonly { path: string; id: string }[],
    unseen: readonly string[],
    undo?: string,
  ): Promise<{ files: SeenChange[]; undo?: string }> {
    const root = canonicalCheckoutRoot(this.#diffRepoPath(threadId))
    const table = this.#store.seenChanges
    const back = undo !== undefined && table.undo(threadId, undo)
    const done = back ? undefined : await markSeen(root, threadId, seen, unseen, table)
    const files = await this.seenChanges(threadId, [...seen.map((one) => one.path), ...unseen])
    return { files, ...(done ? { undo: done } : {}) }
  }

  /** What is new in one file since the user looked at it. */
  async changesSince(threadId: string, file: string): Promise<string | null> {
    const root = canonicalCheckoutRoot(this.#diffRepoPath(threadId))
    return seenPatch(root, threadId, file, this.#store.seenChanges)
  }

  /**
   * Reverse only the exact provider patch shown in the latest edit block. Answers what
   * `putBackTurnChanges` takes to put it back, where that can be done.
   */
  async undoTurnChanges(
    threadId: string,
    turnId: string,
    expectedDiff: string,
    expectedVersion?: string,
  ): Promise<string | undefined> {
    if (this.isTurnRunning(threadId)) {
      throw new Error('cannot undo changes while the agent turn is running')
    }
    if (this.#restoringThreads.has(threadId)) {
      throw new Error('cannot undo changes while restoring a checkpoint')
    }
    if (this.#reviewingDiffs.has(threadId)) throw new StaleDiffSnapshotError()

    return this.#withRestoreLock(threadId, async () => {
      this.#reviewingDiffs.add(threadId)
      try {
        const diff = this.#store.turnDiff(threadId, turnId)
        if (
          !diff ||
          diff !== expectedDiff ||
          (expectedVersion !== undefined && (await this.turnVersion(threadId)) !== expectedVersion)
        ) {
          throw new Error('This edit block changed. Reload the session and try again.')
        }
        // Undone without them the turn would read as wholly undone, and going back to before it
        // would leave them changed.
        const leftOut = filesLeftOut(diff)
        if (leftOut.length > 0) throw new Error(tooLargeToUndo(leftOut))
        let files: ReversedFile[] | undefined
        try {
          files = await reverseUnifiedDiff(
            this.#repoPath(threadId),
            diff,
            this.#commitBeforeTurn(threadId, turnId),
          )
        } catch (error) {
          if (error instanceof LostLettersError) throw error
          if (error instanceof UndoStoppedError) {
            this.#onLog(`Undo of an edit block stopped: ${errorMessage(error.cause)}`)
            throw error
          }
          const reason =
            error instanceof Error && error.cause instanceof Error ? error.cause : error
          this.#onLog(`Undo of an edit block did not apply: ${errorMessage(reason)}`)
          throw new Error('These files changed after this edit block. Undo did not change them.', {
            cause: error,
          })
        }
        this.#record(threadId, { type: 'diff.updated', turnId, diff: '' })
        this.#turnUndos.delete(threadId)
        if (!files) return undefined
        const token = crypto.randomUUID()
        this.#turnUndos.set(threadId, { token, turnId, diff, files })
        return token
      } finally {
        this.#reviewingDiffs.delete(threadId)
        this.#pruneIdleThreadRuntimes()
      }
    })
  }

  /**
   * Puts back what `undoTurnChanges` took out (`undo`, as it answered). Good until the chat's
   * next turn; refused with nothing written when the files changed since.
   */
  async putBackTurnChanges(threadId: string, undo: string): Promise<void> {
    return this.#withRestoreLock(threadId, async () => {
      const undone = this.#turnUndos.get(threadId)
      if (undone?.token !== undo) throw new Error('This undo can’t be put back any more.')
      this.#reviewingDiffs.add(threadId)
      try {
        await restoreReversedFiles(this.#repoPath(threadId), undone.files)
        this.#turnUndos.delete(threadId)
        // The turn's changes stand again, so they can be undone again.
        this.#record(threadId, { type: 'diff.updated', turnId: undone.turnId, diff: undone.diff })
      } finally {
        this.#reviewingDiffs.delete(threadId)
        this.#pruneIdleThreadRuntimes()
      }
    })
  }

  /** The checkpoint taken before a turn, which its patch was made against. */
  #commitBeforeTurn(threadId: string, turnId: string): string | undefined {
    const whole = { from: 0, before: Number.MAX_SAFE_INTEGER }
    const reported = this.#store.latestTurnDiff(threadId, turnId, whole)?.seq
    if (reported === undefined) return undefined
    return this.#store.checkpoints(threadId).findLast((point) => point.seq < reported)?.commit
  }

  async reviewHunk(
    threadId: string,
    version: string,
    filePath: string,
    hunkId: string,
    decision: DiffDecision,
  ): Promise<{ diff: SessionDiff; undo?: string }> {
    let undo: string | undefined
    const review = () =>
      reviewDiffHunk(
        this.#diffRepoPath(threadId),
        threadId,
        version,
        filePath,
        hunkId,
        decision,
        this.#store,
        (rejected) => (undo = this.#keepReviewUndo(threadId, rejected)),
      )
    const diff = await (decision === 'reject'
      ? this.#rejectDiff(threadId, review)
      : this.#keepDiff(threadId, review))
    return undo ? { diff, undo } : { diff }
  }

  async reviewFile(
    threadId: string,
    version: string,
    filePath: string,
    decision: DiffDecision,
  ): Promise<{ diff: SessionDiff; undo?: string }> {
    let undo: string | undefined
    const review = () =>
      reviewDiffFile(
        this.#diffRepoPath(threadId),
        threadId,
        version,
        filePath,
        decision,
        this.#store,
        (rejected) => (undo = this.#keepReviewUndo(threadId, rejected)),
      )
    const diff = await (decision === 'reject'
      ? this.#rejectDiff(threadId, review)
      : this.#keepDiff(threadId, review))
    return undo ? { diff, undo } : { diff }
  }

  /**
   * Puts back what one reject in Changes took out (`undo`, as the reject answered). Good until
   * the chat's next turn; refused with nothing written when the files changed since.
   */
  async undoReview(threadId: string, undo: string): Promise<SessionDiff> {
    const rejected = this.#reviewUndos.get(threadId)?.get(undo)
    if (!rejected) throw new Error('This undo can’t be put back any more.')
    return this.#rejectDiff(threadId, async () => {
      const diff = await restoreRejectedFiles(
        this.#diffRepoPath(threadId),
        threadId,
        rejected,
        this.#store,
      )
      this.#reviewUndos.get(threadId)?.delete(undo)
      return diff
    })
  }

  #keepReviewUndo(threadId: string, rejected: RejectedFiles): string {
    const token = crypto.randomUUID()
    let undos = this.#reviewUndos.get(threadId)
    if (!undos) this.#reviewUndos.set(threadId, (undos = new Map()))
    undos.set(token, rejected)
    // Each undo holds its files' bytes in memory until the chat's next turn: past the chat's
    // limit the oldest go first, and their rows say what an expired undo says.
    let total = 0
    for (const one of undos.values()) total += undoBytes(one)
    for (const [oldest, one] of undos) {
      if (total <= REVIEW_UNDO_LIMITS.bytesPerChat || undos.size <= 1) break
      undos.delete(oldest)
      total -= undoBytes(one)
    }
    return token
  }

  /** Whether a session is still live, as opposed to merely on record. */
  isRunning(threadId: string): boolean {
    return this.#threads.has(threadId)
  }

  /** Whether the agent works on after its turn ended, such as a background sub-agent. */
  hasBackgroundWork(threadId: string): boolean {
    return this.#backgroundWorkThreads.has(threadId)
  }

  /** Whether the agent starts a turn of its own once that work is done. */
  #reportsBackgroundWork(threadId: string): boolean {
    return (
      this.hasBackgroundWork(threadId) &&
      this.#threads.get(threadId)?.session.reportsBackgroundWork?.() !== false
    )
  }

  /** Whether a chat at rest works again without the person: its command ends, or it goes on after
      a crash. */
  startsByItself(threadId: string): boolean {
    return this.#reportsBackgroundWork(threadId) || this.#afterCrash.waits(threadId)
  }

  /**
   * Whether the chat has native background agents still running or awaiting their follow-up turn
   * (excluding long-lived background shell commands, dev servers, and monitors).
   */
  hasBackgroundAgents(threadId: string): boolean {
    if (this.#engineSubagents.has(threadId)) return true
    if ((this.#background.running(threadId)?.agents ?? 0) > 0) return true
    return this.#threads.get(threadId)?.session.hasPendingBackgroundAgentReport?.() === true
  }

  /** Every chat's background work a user can see and stop (a local server, a monitor). */
  backgroundTasks(): BackgroundTask[] {
    return [...this.#backgroundTaskLists.values()].flat().sort((a, b) => a.startedAt - b.startedAt)
  }

  /** The last background tasks that ended, oldest first, with what is known of their end. */
  endedBackgroundTasks(): EndedBackgroundTask[] {
    return this.#taskEnds.list()
  }

  /** Ends one background task of a chat's agent; one that already ended is no error. */
  async stopBackgroundTask(threadId: string, taskId: string): Promise<void> {
    this.#staysAfterCrash(threadId)
    if (!this.#runsTask(threadId, taskId)) {
      // Asked for from a list that is out of date: every window hears the current one.
      this.#onBackgroundTasks(this.backgroundTasks(), [])
      return
    }
    const session = this.#threads.get(threadId)?.session
    if (!session?.stopBackgroundTask) throw new Error('This agent cannot stop a background task.')
    this.#taskEnds.stopAsked(threadId, taskId, true)
    try {
      await session.stopBackgroundTask(taskId)
    } catch (error) {
      if (this.#runsTask(threadId, taskId)) this.#taskEnds.stopAsked(threadId, taskId, false)
      throw error
    }
  }

  #runsTask(threadId: string, taskId: string): boolean {
    return this.#backgroundTaskLists.get(threadId)?.some((task) => task.id === taskId) === true
  }

  /** Ends one sub-agent the chat's engine runs, named by its row; one that ended is no error. */
  async stopSubagent(threadId: string, itemId: string): Promise<void> {
    this.#staysAfterCrash(threadId)
    const { subagent } = await this.historyItem(threadId, itemId)
    if (subagent?.state !== 'running') return
    if (subagent.threadId !== undefined) return this.interrupt(subagent.threadId)
    const session = this.#threads.get(threadId)?.session
    if (!session?.stopSubagent) throw new Error('This agent cannot stop a single subagent.')
    await session.stopSubagent(subagent.id)
  }

  /** What a chat goes on with outside its turn, for its row in the list. */
  background(threadId: string): ThreadBackground | undefined {
    return this.#background.running(threadId)
  }

  /** The background work a chat lost and its agent has not heard of. */
  lostBackground(threadId: string): LostBackground | undefined {
    return this.#background.lost(threadId)
  }

  /** The other listed chats that change files in this chat's checkout right now. */
  writingBeside(threadId: string): readonly string[] | undefined {
    return this.#writingBeside.get(threadId)
  }

  /** The sub-agents that work for a chat, for its row in the list. */
  #noteWorkingSubagents(threadId: string): void {
    this.#background.set(
      threadId,
      'subagents',
      this.#subagents.working(threadId).map((one) => ({ ...one, kind: 'agent' as const })),
    )
  }

  /** What a chat's agent goes on with as it now reports it; nothing without a session. */
  #noteBackground(threadId: string, session?: AgentSession): void {
    const agents = session?.backgroundAgents?.() ?? []
    this.#setBackgroundTasks(threadId, session?.backgroundTasks?.() ?? [])
    const helpers = new Set(agents.map((one) => one.id))
    const workflows = new Set(
      (this.#backgroundTaskLists.get(threadId) ?? []).flatMap((one) =>
        one.kind === 'workflow' ? [one.id] : [],
      ),
    )
    this.#background.set(threadId, 'process', [
      ...agents.map(({ id, description }) => ({
        id,
        description,
        kind: 'agent' as const,
        ...(workflows.has(id) ? { workflow: true as const } : {}),
      })),
      ...(this.#backgroundTaskLists.get(threadId) ?? []).flatMap(
        ({ id, description, startedAt }) =>
          helpers.has(id) ? [] : [{ id, description, startedAt, kind: 'command' as const }],
      ),
    ])
  }

  /** A chat's background tasks as its agent now reports them; a known one keeps its start. */
  #setBackgroundTasks(threadId: string, tasks: ReadonlyArray<ReportedTask>): void {
    const was = this.#backgroundTaskLists.get(threadId) ?? []
    if (!was.length && !tasks.length) return
    const now = Date.now()
    // Whatever agent reports them: a row the contract would refuse is never sent, because a
    // client drops a whole list for one such row. A long description is cut to fit.
    const next = tasks.flatMap((task): BackgroundTask[] => {
      const row: BackgroundTask = {
        threadId,
        id: task.id,
        description: fitTaskDescription(task.description),
        startedAt: was.find((one) => one.id === task.id)?.startedAt ?? now,
        ...(task.kind ? { kind: task.kind } : {}),
        ...(task.command ? { command: fitTaskDescription(task.command) } : {}),
        ...(task.itemId ? { itemId: task.itemId } : {}),
      }
      return BackgroundTaskSchema.safeParse(row).success ? [row] : []
    })
    if (
      next.length === was.length &&
      next.every((task, i) => TASK_FIELDS.every((field) => task[field] === was[i]![field]))
    )
      return
    if (next.length) this.#backgroundTaskLists.set(threadId, next)
    else this.#backgroundTaskLists.delete(threadId)
    for (const { id } of next)
      if (!was.some((task) => task.id === id)) this.#taskEnds.runs(threadId, id)
    this.#onBackgroundTasks(
      this.backgroundTasks(),
      was.flatMap((task) =>
        next.some((one) => one.id === task.id) ? [] : [this.#taskEnds.ended(task, now)],
      ),
    )
  }

  /** Whether the agent is inside a turn, rather than merely attached to the session. */
  isTurnRunning(threadId: string): boolean {
    return (
      this.#activeTurns.has(threadId) ||
      this.#acceptedTurnStarts.has(threadId) ||
      this.#startingTurns.has(threadId)
    )
  }

  /** How many chats and agents of chats are inside a turn. */
  runningTurns(): number {
    return this.#activeTurns.size
  }

  /** Whether a chat is on its way to another account or agent, whose session no chat has yet. */
  isMovingChat(): boolean {
    return this.#changingProvider.size > 0
  }

  /** Whether a prompt for the chat was accepted and has not started or queued yet. */
  isSubmissionIncoming(threadId: string): boolean {
    return this.#incomingSubmissions.has(threadId)
  }

  /** Changes only when an in-memory value used by `projects.list` can change. */
  sidebarStatusRevision(): number {
    return this.#sidebarStatusRevision
  }

  /** Exact changed rows for an incremental projects.list projection, when still retained. */
  sidebarStatusChangesSince(revision: number): readonly string[] | undefined {
    if (revision === this.#sidebarStatusRevision) return []
    if (revision < 0 || revision > this.#sidebarStatusRevision) return undefined
    const first = this.#sidebarStatusChanges[0]
    if (!first || revision < first.revision - 1) return undefined

    const changed = new Set<string>()
    for (let index = this.#sidebarStatusChanges.length - 1; index >= 0; index -= 1) {
      const entry = this.#sidebarStatusChanges[index]!
      if (entry.revision <= revision) break
      changed.add(entry.threadId)
    }
    return [...changed]
  }

  inboxStatus(threadId: string, queued?: boolean, unread?: boolean): ThreadInboxStatus {
    const projection = this.#inboxProjection(threadId)
    if ((projection?.approvals?.size ?? 0) > 0) return 'approval'
    if ((projection?.inputs?.size ?? 0) > 0) return 'input'
    if (this.#startingTurns.has(threadId) || this.#resumingForPrompt.has(threadId)) {
      return 'starting'
    }
    if (this.#activeTurns.has(threadId) || this.#acceptedTurnStarts.has(threadId)) return 'working'
    if (queued ?? this.#hasQueuedTurns(threadId)) return 'queued'
    if (!projection) return (unread ?? this.#store.thread(threadId)?.unread) ? 'ready' : 'idle'
    if (projection.last === 'failed') return 'failed'
    return (unread ?? this.#store.thread(threadId)?.unread) ? 'ready' : projection.last
  }

  /** Whether the chat's last turn was cut when the app closed and none has ended since. */
  isStopped(threadId: string): boolean {
    return this.#inboxProjection(threadId)?.stopped === true
  }

  /**
   * Whether the chat goes on by itself in a moment with what a crash or an update cut off, so
   * that its window offers no Continue meanwhile. Asked of every row of the list: only the few
   * that wait are looked at closely.
   */
  goesOnSoon(threadId: string): boolean {
    return this.#afterCrash.waits(threadId) && this.#holdsAfterCrash(threadId) === undefined
  }

  #inboxProjection(threadId: string): InboxProjection | undefined {
    // The first sidebar read folds only non-default status rows in one bulk
    // query. After that, #commitRecord advances the sparse cache without
    // another SQLite read. A history rewrite pays for only that thread once.
    if (!this.#inboxProjectionsLoaded) {
      this.#inboxProjections = this.#store.inboxProjections()
      this.#inboxProjectionsLoaded = true
    }
    let projection = this.#inboxProjections.get(threadId)
    if (this.#staleInboxProjectionThreads.delete(threadId)) {
      projection = this.#store.inboxProjection(threadId)
      if (projection) this.#inboxProjections.set(threadId, projection)
      else this.#inboxProjections.delete(threadId)
    }
    return projection
  }

  /** Forget the inbox projection after anything that rewrites history. */
  #dropInboxProjection(threadId: string): void {
    this.#inboxProjections.delete(threadId)
    this.#staleInboxProjectionThreads.add(threadId)
    this.#recordSidebarStatusChange(threadId)
  }

  /** Remove sparse read-model state after the owning durable thread is deleted. */
  invalidateImportedHistory(threadId: string): void {
    this.#dropInboxProjection(threadId)
  }

  forgetDeletedThread(threadId: string): void {
    this.#forgetDeletedTurnPaths(threadId)
    this.#confinedThreads.delete(threadId)
    this.#startedWithout.delete(threadId)
    this.#reviewUndos.delete(threadId)
    this.#turnUndos.delete(threadId)
    this.#background.forget(threadId)
    this.#taskEnds.forget(threadId)
    this.#latestUserPrompts.delete(threadId)
    this.#planAsked.delete(threadId)
    this.#until.stop(threadId)
    this.#wrappedPrompts.delete(threadId)
    this.#memoryTurns.delete(threadId)
    this.#resumeStops.invalidate(threadId)
    this.#stopCounts.delete(threadId)
    this.#runtimeGenerations.invalidate(threadId)
    this.#revokeAgentTools(threadId)
    this.#unsavedEvents.discard(threadId)
    this.#subagents.forget(threadId)
    this.#wakesInARow.delete(threadId)
    this.#appAsks.withdrawAll(threadId)
    // The store deleted a chat's sub-agent chats with it, and those chats' own. Each was
    // noted after the chat that started it.
    const gone = [threadId]
    for (const [childId, parentId] of this.#subagentParents) {
      if (gone.includes(parentId) || childId === threadId) {
        gone.push(childId)
        this.#subagents.forget(childId)
        this.#wakesInARow.delete(childId)
        this.#revokeAgentTools(childId)
        this.#forgetDeletedTurnPaths(childId)
        this.#reviewUndos.delete(childId)
        this.#turnUndos.delete(childId)
        this.#unsavedEvents.discard(childId)
        this.#subagentParents.delete(childId)
        this.#background.forget(childId)
        this.#taskEnds.forget(childId)
      }
    }
    this.#inboxProjections.delete(threadId)
    this.#staleInboxProjectionThreads.delete(threadId)
    this.#simulatorAgent?.onThreadClosed(threadId)
    this.#releaseHeldQueue(threadId, 'the chat being deleted')
    this.#refusedPrompts.delete(threadId)
  }

  #forgetDeletedTurnPaths(threadId: string): void {
    // Deletion also retires the owned children. A surviving unrelated writer
    // fails the ownership check before consulting the deleted chat's paths.
    this.#turnStartSnapshots.delete(threadId)
    this.#earlySnapshots.delete(threadId)
    this.#turnWrittenPaths.delete(threadId)
    this.#lastTurnWrittenPaths.delete(threadId)
    this.#chatShells.delete(threadId)
    this.#endWritingBeside(threadId)
  }

  /** The files a chat's agent said it wrote after `seq`, as it named them. */
  async #writtenAfter(threadId: string, seq: number): Promise<string[]> {
    const shell = this.#shellOf(threadId)
    // What ran before only tells where a shell stands that goes on from command to command.
    if (shell.keepsFolder)
      await this.#store.readCommands(threadId, seq, (ran) => {
        const failed = ran.status !== 'completed' || (ran.exitCode ?? 0) !== 0
        const stays = failed || ranBehind(ran.background ?? undefined, ran.answered)
        shell.ran(ran.id, ran.command, ran.cwd ?? undefined, stays)
      })
    const written = new WrittenPaths(shell)
    await this.#store.readWrites(threadId, seq, (event) => written.add(event))
    return written.paths()
  }

  /** The shell of a chat that has run no command yet. */
  #shellOf(threadId: string): ChatShell {
    const provider = this.#store.thread(threadId)?.provider
    const capabilities: ProviderControlCapabilities | undefined =
      provider && PROVIDER_CAPABILITIES[provider]
    return new ChatShell(this.#repoPath(threadId), capabilities?.keepsShellFolder)
  }

  #addSidebarStatus(set: Set<string>, threadId: string): void {
    if (set.has(threadId)) return
    set.add(threadId)
    this.#recordSidebarStatusChange(threadId)
  }

  #deleteSidebarStatus(set: Set<string>, threadId: string): void {
    if (!set.delete(threadId)) return
    this.#recordSidebarStatusChange(threadId)
  }

  /** A chat's row changed by something no event of the chat tells the clients. */
  #chatRowChanged(threadId: string): void {
    this.#recordSidebarStatusChange(threadId)
    this.#onChatRow()
  }

  #recordSidebarStatusChange(threadId: string): void {
    this.#sidebarStatusRevision += 1
    this.#sidebarStatusChanges.push({ revision: this.#sidebarStatusRevision, threadId })
    if (this.#sidebarStatusChanges.length > MAX_SIDEBAR_STATUS_CHANGES * 2) {
      this.#sidebarStatusChanges.splice(0, MAX_SIDEBAR_STATUS_CHANGES)
    }
  }

  settleThread(threadId: string): ThreadLifecycle {
    // The server settles idle chats on its own, and the classic sidebar keeps listing them with
    // an Archive action. Archiving one makes it the user's own archive instead of an error.
    const thread = this.#store.thread(threadId)
    const settled = thread?.closedAt === undefined ? thread?.lifecycle : undefined
    if (settled?.state === 'settled') {
      if (settled.reason === 'manual') return settled
      this.#assertCanHide(threadId)
      return this.#notifyLifecycle(threadId, this.#store.settleThread(threadId, 'manual'))
    }
    this.#assertLifecycleState(threadId, 'active')
    this.#assertCanHide(threadId)
    return this.#notifyLifecycle(threadId, this.#store.settleThread(threadId, 'manual'))
  }

  /** `undo`: the archiving is taken back, and the chat keeps the place it had in the list. */
  unsettleThread(threadId: string, undo = false): ThreadLifecycle {
    this.#assertLifecycleState(threadId, 'settled')
    return this.#notifyLifecycle(threadId, this.#unshelve(threadId, undo))
  }

  #unshelve(threadId: string, undo: boolean): ThreadLifecycle {
    return undo ? this.#store.activateThread(threadId) : this.#store.touchThread(threadId)
  }

  snoozeThread(threadId: string, wakeAt: number): ThreadLifecycle {
    if (wakeAt <= Date.now()) throw new Error('wake time must be in the future')
    // One the server settled by itself is still in the classic list, as for `settleThread`.
    const thread = this.#store.thread(threadId)
    const quiet = thread?.lifecycle.state === 'settled' && thread.lifecycle.reason !== 'manual'
    if (!quiet || thread.closedAt !== undefined) this.#assertLifecycleState(threadId, 'active')
    this.#assertCanHide(threadId)
    return this.#notifyLifecycle(threadId, this.#store.snoozeThread(threadId, wakeAt))
  }

  unsnoozeThread(threadId: string, undo = false): ThreadLifecycle {
    this.#assertLifecycleState(threadId, 'snoozed')
    return this.#notifyLifecycle(threadId, this.#unshelve(threadId, undo))
  }

  setThreadKeepActive(threadId: string, keepActive: boolean): ThreadLifecycle {
    this.#assertLifecycleState(threadId, 'active')
    return this.#notifyLifecycle(threadId, this.#store.setThreadKeepActive(threadId, keepActive))
  }

  markThreadRead(threadId: string): void {
    this.#store.markThreadRead(threadId)
  }

  refreshLifecycle(now = Date.now()): void {
    // Clients only hear about changes the batch actually committed.
    const changed: Array<[string, ThreadLifecycle]> = []
    this.#store.batchLifecycleUpdates(() => {
      for (const threadId of this.#store.dueSnoozedThreadIds(now)) {
        const lifecycle = this.#store.wakeSnoozedThread(threadId, now, now)
        if (lifecycle) changed.push([threadId, lifecycle])
      }

      const days = this.#store.sidebarSettings().autoSettleDays
      if (days === null) return
      const cutoff = now - days * 24 * 60 * 60 * 1_000
      for (const thread of this.#store.inactiveThreadCandidates(cutoff)) {
        if (!this.#canHide(thread)) continue
        const lifecycle = this.#store.settleInactiveThread(thread.id, cutoff, now)
        if (lifecycle) changed.push([thread.id, lifecycle])
      }
    })
    for (const [threadId, lifecycle] of changed) this.#notifyLifecycle(threadId, lifecycle)
  }

  #wakeForActivity(threadId: string, unread = false): void {
    const before = this.#store.thread(threadId)
    if (!before) return
    const at = Date.now()
    const lifecycle = this.#store.touchThread(threadId, unread, at)
    if (before.lifecycle.state !== 'active') this.#notifyLifecycle(threadId, lifecycle)
    else this.#onLifecycleScheduleChanged(at >= before.lastActiveAt ? 'later' : undefined)
  }

  #assertCanHide(threadId: string): void {
    const thread = this.#store.thread(threadId)
    if (!thread) throw new Error('thread not found')
    if (thread.closedAt !== undefined) throw new Error('archived threads cannot change inbox shelf')
    const status = this.inboxStatus(threadId)
    if (['starting', 'working', 'queued', 'approval', 'input'].includes(status)) {
      throw new Error(`cannot hide a thread while its status is ${status}`)
    }
  }

  #assertLifecycleState(threadId: string, expected: 'active' | 'settled' | 'snoozed'): void {
    const thread = this.#store.thread(threadId)
    if (!thread) throw new Error('thread not found')
    if (thread.closedAt !== undefined) throw new Error('archived threads cannot change inbox shelf')
    if (thread.lifecycle.state !== expected) {
      throw new Error(`thread is ${thread.lifecycle.state}, expected ${expected}`)
    }
  }

  #canHide(thread: { id: string; unread: boolean }): boolean {
    try {
      const status = this.inboxStatus(thread.id, undefined, thread.unread)
      return !['starting', 'working', 'queued', 'approval', 'input'].includes(status)
    } catch {
      return false
    }
  }

  #notifyLifecycle(threadId: string, lifecycle: ThreadLifecycle): ThreadLifecycle {
    // Not even when that is taken back at once.
    if (lifecycle.state !== 'active') this.#staysAfterCrash(threadId)
    this.#onLifecycle(threadId, lifecycle)
    this.#onLifecycleScheduleChanged()
    return lifecycle
  }

  openTerminal(
    threadId: string,
    columns: number,
    rows: number,
    terminalKey?: string,
    script?: string,
  ): string {
    return this.#terminals.open(
      threadId,
      this.#repoPath(threadId),
      columns,
      rows,
      terminalKey,
      script,
    )
  }

  openProjectTerminal(
    projectPath: string,
    columns: number,
    rows: number,
    terminalKey?: string,
    script?: string,
  ): string {
    const project = this.#store.project(projectPath)
    if (!project) throw new Error('project is not registered')
    return this.#terminals.open(
      projectTerminalKey(project.path),
      resolveWorkspacePath(project.path),
      columns,
      rows,
      terminalKey,
      script,
    )
  }

  /**
   * Run a provider install command in its own terminal session. Keyed by
   * target so clicking install twice attaches to the run already going, and
   * rooted in the home directory because a global CLI install has no business
   * inside any particular project checkout.
   */
  installProvider(
    target: string,
    command: string,
    columns: number,
    rows: number,
    deviceId?: string,
  ): string {
    const key = deviceId ? JSON.stringify([deviceId, 'install', target]) : `install:${target}`
    return this.#trackProviderTerminal(
      target,
      this.#terminals.run(key, command, os.homedir(), columns, rows),
    )
  }

  /**
   * Run a provider's interactive sign-in CLI in its own terminal session.
   * Keyed by target so a second Sign in click reattaches to the session
   * already going, and rooted in the home directory because signing in to a
   * global CLI has no business inside any particular project checkout. As
   * another `account`, the CLI runs with that account's variables and signs
   * its folder in, in a terminal of its own.
   */
  /** Whether the chat's running turn only plans (plan mode). */
  isPlanning(threadId: string): boolean {
    const activeTurnId = this.#activeTurnIds.get(threadId)
    return activeTurnId !== undefined && this.#planTurnIds.get(threadId) === activeTurnId
  }

  launchProviderLogin(
    target: string,
    command: string,
    columns: number,
    rows: number,
    account?: { id: AccountId; environment: NodeJS.ProcessEnv },
    /** Variables kept for this CLI (signed-out-start.ts), under the account's own. */
    kept?: NodeJS.ProcessEnv,
    deviceId?: string,
  ): string {
    const key = deviceId
      ? JSON.stringify([deviceId, 'login', target, account?.id])
      : account
        ? `login:${target}@${account.id}`
        : `login:${target}`
    const environment = kept ? { ...kept, ...account?.environment } : account?.environment
    return this.#trackProviderTerminal(
      target,
      this.#terminals.run(key, command, os.homedir(), columns, rows, environment),
      account?.id ?? DEFAULT_ACCOUNT_ID,
    )
  }

  /**
   * Opens a provider's own limit-reset dialog in a terminal, as the account in its folder,
   * for the person to read and confirm; the app types nothing into it. `closed` runs when the
   * terminal exits (the caller reads the account's limits again then). It runs in a new, empty
   * folder of its own, removed when it closes (limit-reset.ts `openInFreshFolder`).
   */
  launchLimitReset(
    key: string,
    command: string,
    columns: number,
    rows: number,
    environment: NodeJS.ProcessEnv | undefined,
    closed: () => void,
  ): string {
    return openInFreshFolder(
      this.#limitResets,
      key,
      this.#limitResetRoot ?? dataFolder(),
      (folder) => this.#terminals.run(`reset:${key}`, command, folder, columns, rows, environment),
      closed,
      { log: (line) => this.#onLog(line) },
    )
  }

  /**
   * Removes reset folders left by earlier runs (limit-reset.ts `sweepResetFolders`): the server
   * calls it once at its start, when no reset is open.
   */
  sweepLimitResetFolders(): number {
    try {
      return sweepResetFolders(this.#limitResetRoot ?? dataFolder(), this.#limitResets.folders, {
        log: (line) => this.#onLog(line),
      })
    } catch {
      // No data folder to read: nothing of ours to sweep.
      return 0
    }
  }

  /**
   * Installs, updates and sign-ins run as `provider`, `provider:agent` or
   * `update:provider` terminals. Whatever they changed, the source may list
   * other models once they exit, and may be signed in as someone else. A sign-in
   * is one account's; an install or update is every account's, which all run the
   * same CLI.
   */
  #trackProviderTerminal(target: string, terminalId: string, signIn?: AccountId): string {
    const source = providerTerminalSource(target)
    if (source)
      this.#providerTerminals.set(terminalId, signIn ? { ...source, accountId: signIn } : source)
    return terminalId
  }

  #providerTerminalExited(terminalId: string): void {
    const source = this.#providerTerminals.get(terminalId)
    if (!source) return
    this.#providerTerminals.delete(terminalId)
    for (const scope of this.#everyScope(source.provider)) {
      if (source.accountId && (scope.accountId ?? DEFAULT_ACCOUNT_ID) !== source.accountId) continue
      scope.modelLists.invalidate(source.provider, source.agent)
      scope.controls.cliChanged(source.provider)
    }
    this.#invalidateBackgroundSources()
  }

  /**
   * Stops what runs as a provider account before it is removed: its chats'
   * sessions, its sign-in terminal, its control process and its cached reads.
   * Windows cannot delete a folder a running CLI still uses, and a removed
   * account's chats must not go on in it. A chat that is still working keeps
   * the account until the user stops it. `unregister` runs once nothing
   * refuses and before anything stops, so nothing new starts as the account
   * while it is released.
   */
  async releaseAccount(
    provider: ProviderId,
    accountId: AccountId,
    unregister?: () => void,
  ): Promise<void> {
    const runsAs = (thread: { provider: ProviderId; accountId?: string | undefined } | undefined) =>
      thread?.provider === provider && thread.accountId === accountId
    const attached = [...this.#threads]
      .filter(([, entry]) => runsAs(entry.thread))
      .map(([threadId]) => threadId)
    const busy =
      [...this.#resumingThreads.keys()].some((threadId) => runsAs(this.#store.thread(threadId))) ||
      attached.some((threadId) => this.isTurnRunning(threadId) || this.#hasQueuedTurns(threadId))
    if (busy) {
      throw new Error(
        'A chat on this account is still working. Stop it first, then remove the account.',
      )
    }
    unregister?.()
    const key = accountScopeKey(provider, accountId)
    const scope = this.#accountScopes.get(key)
    this.#accountScopes.delete(key)
    scope?.modelLists.dispose()
    const terminals = [...this.#providerTerminals]
      .filter(([, source]) => runsAs(source))
      .map(([terminalId]) => terminalId)
    await Promise.all([
      ...attached.map((threadId) => this.#disposeThreadRuntime(threadId, 'disconnect')),
      ...terminals.map((terminalId) => this.#terminals.close(terminalId)),
      scope?.controls.disposeAll(),
    ])
  }

  writeTerminal(terminalId: string, data: string): void {
    this.#terminals.write(terminalId, data)
  }

  resizeTerminal(terminalId: string, columns: number, rows: number): void {
    this.#terminals.resize(terminalId, columns, rows)
  }

  async closeTerminal(terminalId: string, waitForJob = false): Promise<void> {
    await this.#terminals.close(terminalId, waitForJob)
  }

  /**
   * Start closing every terminal. Server shutdown calls this before anything
   * else: terminal jobs get a fixed budget inside the desktop's force stop,
   * and disposeAll later waits for this same close.
   */
  closeAllTerminals(): Promise<void> {
    return this.#terminals.closeAll()
  }

  terminalForeground(terminalId: string) {
    return this.#terminals.foreground(terminalId)
  }

  terminalStatus(terminalId: string) {
    return this.#terminals.status(terminalId)
  }

  #repoPath(threadId: string): string {
    const stored = this.#store.thread(threadId)
    if (!stored) throw new Error(`no such thread: ${threadId}`)
    return stored.worktreePath ?? resolveWorkspacePath(stored.projectPath)
  }

  /**
   * The folder whose changes a chat reviews: its own checkout when isolated, else the project
   * folder it works in, which Changes shows and the user may also edit. Reads and rejects are
   * scoped to that folder, never its repository's other folders.
   */
  #diffRepoPath(threadId: string): string {
    return this.#repoPath(threadId)
  }

  async #rejectDiff(threadId: string, review: () => Promise<SessionDiff>): Promise<SessionDiff> {
    if (this.isTurnRunning(threadId)) {
      throw new Error('cannot reject a diff while the agent turn is running')
    }
    if (this.#restoringThreads.has(threadId)) throw new StaleDiffSnapshotError()
    // One rejection at a time per thread: two concurrent reverse-applies pass
    // the same staleness check and then patch the same worktree, and git's
    // fuzz can land the second one at the wrong offset silently. The client
    // retries with a fresh diff on this error.
    if (this.#reviewingDiffs.has(threadId)) throw new StaleDiffSnapshotError()
    this.#reviewingDiffs.add(threadId)
    const keeping = this.#keepRuns.get(threadId)
    const run = (async () => {
      try {
        await keeping?.catch(() => undefined)
        return await this.#checkoutAccess.exclusive(this.#diffRepoPath(threadId), review)
      } finally {
        this.#reviewingDiffs.delete(threadId)
        this.#pruneIdleThreadRuntimes()
        this.#moveToPicked(threadId)
      }
    })()
    this.#trackReview(threadId, run, this.#reviewRuns)
    return run
  }

  /** A Keep: writes nothing, but waits for the review action running before it (see #reviewRuns). */
  #keepDiff(threadId: string, review: () => Promise<SessionDiff>): Promise<SessionDiff> {
    const before = this.#reviewRuns.get(threadId)
    const run = (async () => {
      await before?.catch(() => undefined)
      return review()
    })()
    this.#trackReview(threadId, run, this.#reviewRuns, this.#keepRuns)
    return run
  }

  #trackReview(threadId: string, run: Promise<unknown>, ...lists: Map<string, Promise<unknown>>[]) {
    for (const list of lists) list.set(threadId, run)
    const forget = () => {
      for (const list of lists) if (list.get(threadId) === run) list.delete(threadId)
    }
    void run.then(forget, forget)
  }

  /** Detached callers never await this, so a storage failure is logged rather than thrown. */
  #drainQueue(threadId: string, queuedTurnId?: string): Promise<void> {
    return this.#drainQueueOnce(threadId, queuedTurnId).catch((error: unknown) => {
      this.#onLog(`could not start the next queued turn; it remains queued: ${errorMessage(error)}`)
      // Nothing else would send it once the disk takes writes again.
      if (isStorageFailure(error))
        setTimeout(() => void this.#drainQueue(threadId, queuedTurnId), QUEUE_RETRY_MS).unref()
    })
  }

  /** The user sends one prompt a Stop held, ahead of the others; the rest follow it in order. */
  async #sendHeldQueuedTurn(threadId: string, queuedTurnId: string): Promise<void> {
    if (!this.#queueEntries(threadId).some((item) => item.id === queuedTurnId))
      throw new Error('queued prompt not found')
    if (this.#drainingQueues.has(threadId)) throw new Error('a queued prompt is already being sent')
    this.#releaseHeldQueue(threadId, `the user sending held prompt ${queuedTurnId}`)
    // The agent is still ending the stopped turn: the picked prompt goes first once it has.
    const settling = this.#settlingStops.get(threadId)
    if (settling) {
      settling.sendFirst = queuedTurnId
      return
    }
    await this.#drainQueueOnce(threadId, queuedTurnId, true)
  }

  /**
   * Sends the queue's first prompt, or `queuedTurnId` when the user picked one; the first
   * when the picked one has left the queue meanwhile.
   */
  async #drainQueueOnce(threadId: string, queuedTurnId?: string, explicit = false): Promise<void> {
    // The queue goes on once the chat has moved.
    if (this.#moveToPicked(threadId)) return
    const entry = this.#threads.get(threadId)
    const skipped = !entry
      ? 'no agent runtime attached'
      : // A panic stop empties every queue; a drain that was already in flight
        // must not start the turn it grabbed before the panic landed.
        this.#panicStopping
        ? 'Stop all under way'
        : this.#changingProvider.has(threadId)
          ? 'the chat is moving'
          : this.#drainingQueues.has(threadId)
            ? 'another queued prompt is being sent'
            : this.isTurnRunning(threadId)
              ? 'a turn runs'
              : this.#promptsAfterStop.has(threadId)
                ? 'the prompt sent after a Stop goes first'
                : // A Stop holds what was queued before it until the user sends again.
                  this.#heldQueues.has(threadId)
                  ? 'held by a Stop'
                  : // The agent is still ending a stopped turn; the queue drains once it has.
                    this.#settlingStops.has(threadId)
                    ? 'the agent still ends a stopped turn'
                    : undefined
    if (!entry || skipped) {
      if (skipped && this.#hasQueuedTurns(threadId))
        this.#logQueue(
          threadId,
          `not sending its next of ${this.#queueEntries(threadId).length} prompt(s): ${skipped}`,
        )
      return
    }
    const queue = this.#queueEntries(threadId)
    const index = Math.max(
      0,
      queuedTurnId === undefined ? 0 : queue.findIndex((item) => item.id === queuedTurnId),
    )
    const next = queue[index]
    if (!next) {
      this.#pruneIdleThreadRuntimes()
      return
    }

    if (queuedTurnId === undefined && this.#refusedPrompts.get(threadId)?.has(next.id)) return
    const claimed = this.#store.claimQueuedTurn(threadId, next.id, 'normal')
    if (!claimed) {
      this.#logQueue(threadId, `not sending prompt ${next.id}: the store no longer has it queued`)
      return
    }
    this.#forgetRefusal(threadId, next.id)
    queue.splice(index, 1)
    if (!queue.length) this.#cancelContinue(threadId)
    this.#retainQueueEntries(threadId, queue)

    const draining: QueueDrain = { queueId: next.id, ended: untilEnded() }
    this.#drainingQueues.set(threadId, draining)
    this.#notifyQueue(threadId)
    const generation = this.#panicGeneration
    const disposeGeneration = this.#disposeGeneration
    /** Whether the chat still has the session this prompt goes to. */
    const attached = () => {
      const current = this.#threads.get(threadId)
      if (!draining.replaced) return current === entry
      return 'entry' in draining.replaced && current === draining.replaced.entry
    }
    let drainNext = false
    let again: string | undefined
    // A Creatify prompt is recorded by TasteCode in any case; its record then
    // also takes it off the queue, so a start that fails after the record
    // cannot leave it queued and shown twice.
    const submissionId =
      next.clientSubmissionId ?? (next.attachments.some(isCreatifyAttachment) ? next.id : undefined)
    const attachments = next.attachments.map(this.#attachmentPath)
    // A prompt that did not come from this computer's window starts without the permission
    // the turns before it had, "Always" included: its next action asks again.
    if (!next.fromDesktop) this.#computerUse.withdraw(threadId)
    try {
      const turnId = await this.sendTurn(
        threadId,
        next.text,
        attachments,
        next.options,
        submissionId
          ? {
              id: submissionId,
              text: next.text,
              attachments,
              createdAt: next.createdAt,
              queueId: next.id,
              ...(next.channel ? { channel: next.channel } : {}),
            }
          : undefined,
      )
      if (!attached()) return
      if (generation !== this.#panicGeneration) {
        // A panic landed while the adapter call was in flight: the user said
        // stop-everything, so this turn must neither run on nor re-queue.
        await this.#threads.get(threadId)?.session.interrupt(threadId)
        return
      }
      if (!submissionId && !this.#store.completeQueuedTurn(threadId, next.id)) return
      if (!this.#threads.has(threadId) || this.#store.thread(threadId)?.closedAt !== undefined)
        return
      if (this.#activeTurnIds.get(threadId) === turnId) {
        this.#addSidebarStatus(this.#activeTurns, threadId)
      }
      await this.#endTakenBack(threadId, next.id, turnId)
      // Completion can arrive before the provider acknowledges the send. Its
      // drain was blocked by this dispatch, so retry after releasing the latch.
      drainNext = draining.completedTurnId === turnId && !this.isTurnRunning(threadId)
    } catch (error) {
      const failed =
        draining.replaced && 'failed' in draining.replaced ? draining.replaced.failed : undefined
      if (failed === undefined && !attached()) return
      // After a panic the queue was emptied on purpose; putting the grabbed
      // prompt back would resurrect it.
      let restored = false
      if (generation === this.#panicGeneration) {
        restored = this.#store.restoreQueuedTurn(threadId, next.id)
        if (restored) {
          // An empty cached array can be evicted while the send is pending.
          // Restore from storage so newer queued prompts remain visible.
          this.#reloadQueueEntries(threadId, [...(this.#queuedTurns.get(threadId) ?? []), next])
          if (this.#takenBack.has(next.id)) {
            this.deleteQueuedTurn(threadId, next.id)
            drainNext = true
          }
          if (draining.stoppedBy) this.#holdQueue(threadId, draining.stoppedBy)
          const goesAgain = error instanceof BackgroundTurnStarted || error instanceof SignInChanged
          const refused =
            !draining.stoppedBy &&
            !this.#takenBack.has(next.id) &&
            disposeGeneration === this.#disposeGeneration &&
            !goesAgain &&
            !isStorageFailure(error)
          // A failure to launch the session says nothing about the prompt. After
          // sign-in the original order still applies, as it does after a restart.
          if (refused && failed === undefined) {
            const ids = this.#refusedPrompts.get(threadId) ?? new Set<string>()
            ids.add(next.id)
            this.#refusedPrompts.set(threadId, ids)
            this.#saveRefusedPrompts()
          }
          this.#pushQueue(threadId)
          if (refused) {
            // Providers may include the whole prompt and private file names in an error.
            const reason =
              failed ??
              'The agent could not start the queued message. Check its attachments and settings'
            this.#reportQueueNotResumed(threadId, reason)
            if (explicit) throw new Error(reason)
          }
          if (goesAgain && !this.isTurnRunning(threadId)) {
            drainNext = true
            // The one the user picked stays first.
            if (!this.#takenBack.has(next.id)) again = next.id
          }
        }
      }
      this.#onLog(
        restored
          ? 'could not start queued turn; it remains queued'
          : 'queued turn ended after acceptance or cancellation',
      )
    } finally {
      this.#takenBack.delete(next.id)
      if (this.#drainingQueues.get(threadId) === draining) {
        this.#drainingQueues.delete(threadId)
        this.#pruneIdleThreadRuntimes()
        if (drainNext) void this.#drainQueue(threadId, again)
        else this.#moveToPicked(threadId)
      }
      draining.ended.end()
    }
  }

  #notifyQueue(threadId: string): void {
    if (!this.#threads.has(threadId)) return
    this.#onQueue(threadId, this.queue(threadId))
  }

  #publicQueuedTurn(item: QueuedTurnEntry): QueuedTurn {
    return {
      id: item.id,
      text: item.text,
      attachments: item.attachments.filter((path) => !isModeMarker(path)),
      createdAt: item.createdAt,
      ...(item.options.plan ? { plan: true } : {}),
    }
  }

  #queueEntries(threadId: string): QueuedTurnEntry[] {
    const cached = this.#queuedTurns.get(threadId)
    if (cached) return this.#retainQueueEntries(threadId, cached)
    const restored = this.#store.queuedTurns(threadId).map((turn) => {
      const { threadId: _threadId, intent: _intent, clientSubmissionId, channel, ...entry } = turn
      return {
        ...entry,
        ...(clientSubmissionId ? { clientSubmissionId } : {}),
        ...(channel ? { channel } : {}),
      }
    })
    return this.#retainQueueEntries(threadId, restored)
  }

  /**
   * Reloads the chat's queue from the database, in its durable order, after a prompt went back
   * onto it. A prompt this server itself marked as coming from this computer's window keeps the
   * mark: `held` are the entries this process holds in memory (the cached queue and the prompt
   * that went back), and a mark goes only to the one stored row that is the same prompt (same
   * id, time, text and attachments). Nothing read from the database ever marks a prompt by
   * itself, so a row only the database knows (from before a restart, or written by anything
   * else) still takes back computer use when it starts.
   */
  #reloadQueueEntries(threadId: string, held: readonly QueuedTurnEntry[]): void {
    this.#queuedTurns.delete(threadId)
    const marked = held.filter((entry) => entry.fromDesktop)
    if (marked.length === 0) return
    for (const entry of this.#queueEntries(threadId)) {
      const same = marked.filter((mark) => sameQueuedPrompt(mark, entry))
      if (same.length === 1) entry.fromDesktop = true
    }
  }

  #retainQueueEntries(threadId: string, entries: QueuedTurnEntry[]): QueuedTurnEntry[] {
    this.#queuedTurns.set(threadId, entries)
    if (entries.length > 0) {
      this.#emptyQueuedTurns.delete(threadId)
      return entries
    }

    this.#emptyQueuedTurns.delete(threadId)
    this.#emptyQueuedTurns.add(threadId)
    while (this.#emptyQueuedTurns.size > EMPTY_QUEUE_CACHE_LIMIT) {
      const oldestThreadId = this.#emptyQueuedTurns.values().next().value
      if (oldestThreadId === undefined) break
      this.#emptyQueuedTurns.delete(oldestThreadId)
      if (this.#queuedTurns.get(oldestThreadId)?.length === 0) {
        this.#queuedTurns.delete(oldestThreadId)
      }
    }
    return entries
  }

  #hasQueuedTurns(threadId: string): boolean {
    const cached = this.#queuedTurns.get(threadId)
    return cached ? cached.length > 0 : this.#store.queuedThreadIds().has(threadId)
  }

  /**
   * Begins a prompt's restore point beside the start of the agent it is for. The two ran one
   * after the other: up to eight git runs, each of up to seconds on a busy computer, while the
   * agent was already waiting for its prompt. What it holds is the folder as the prompt was
   * sent. Undefined where that cannot be said: another chat works in the checkout, or its files
   * are being replaced.
   */
  #snapshotEarly(repoPath: string): EarlySnapshot | undefined {
    const mark = existsSync(repoPath) ? this.#checkoutAccess.mark(repoPath) : undefined
    if (mark === undefined) return undefined
    const taken = takeSnapshot(repoPath, {
      retainIn: this.#store.checkpointNamespace,
      signal: this.#snapshotsAhead.signal,
    })
    return {
      repoPath,
      mark,
      taken,
      over: this.#readsAhead(repoPath, taken),
      goodUntil: Number.POSITIVE_INFINITY,
    }
  }

  /** Git reads a checkout before anybody waits for it. Its failure is for the checkpoint to report. */
  #readsAhead(repoPath: string, snapshot: Promise<Snapshot>): Promise<void> {
    const over = snapshot.then(
      () => undefined,
      () => undefined,
    )
    this.#checkoutAccess.reading(repoPath, over)
    this.#readingAhead.add(over)
    void over.then(() => this.#readingAhead.delete(over))
    return over
  }

  /** The restore point begun for this chat's next turn, if it still says how the folder stood
      when the prompt was sent: no other chat has worked in the checkout since. */
  #earlySnapshot(threadId: string): Promise<Snapshot> | undefined {
    const early = this.#earlySnapshots.get(threadId)
    this.#earlySnapshots.delete(threadId)
    if (!early || early.repoPath !== this.#repoPath(threadId) || Date.now() > early.goodUntil)
      return undefined
    return this.#checkoutAccess.mark(early.repoPath) === early.mark ? early.taken : undefined
  }

  /** Where the working tree stood before a turn. Silent when there is no repo. */
  async #checkpoint(threadId: string, label: string, early?: Promise<Snapshot>): Promise<void> {
    const stored = this.#store.thread(threadId)
    if (!stored) return
    const repoPath = this.#repoPath(threadId)
    // Its snapshot and the last turn's diff would race for the same refs.
    await this.#turnDiffBuilds.get(threadId)

    try {
      const snapshot = await (early ??
        takeSnapshot(repoPath, { retainIn: this.#store.checkpointNamespace }))
      if (snapshot.skippedUntracked?.length) {
        this.#onLog(
          `Skipped ${snapshot.skippedUntracked.length} large untracked file(s) when saving a checkpoint.`,
        )
      }
      this.#store.recordCheckpointRepository(canonicalCheckoutRoot(repoPath))
      this.#store.addCheckpoint({
        threadId,
        seq: this.#store.lastSeq(threadId),
        commit: snapshot.commit,
        label: checkpointLabel(label),
      })
      this.#turnStartSnapshots.set(threadId, { repoPath, commit: snapshot.commit })
    } catch (error) {
      this.#turnStartSnapshots.delete(threadId)
      // A folder that is not a repository is a normal case. Failing the turn
      // over a backup the user never asked for would be the wrong trade.
      if (!(error instanceof NotARepositoryForCheckpoint))
        this.#onLog(`No restore point for this turn in ${repoPath}: ${errorMessage(error)}`)
    }
  }

  /**
   * The edits card and its Undo read a turn's diff, which only some agents
   * report. For the others it is what changed in the checkout since the
   * checkpoint the turn started from, unless another chat wrote in the same
   * checkout meanwhile: its changes would then count as this turn's. Either way the folder is
   * snapshotted once a turn that wrote files ends, which the next message builds on.
   */
  #noteTurnDiffFromCheckpoint(threadId: string, turnId: string): void {
    const start = this.#turnStartSnapshots.get(threadId)
    this.#turnStartSnapshots.delete(threadId)
    const reported = this.#turnWrittenPaths.get(threadId)
    this.#turnWrittenPaths.delete(threadId)
    // A chat that shared this checkout and ends later compares its files with these.
    if (reported?.size) this.#lastTurnWrittenPaths.set(threadId, reported)
    else this.#lastTurnWrittenPaths.delete(threadId)
    if (!start || !reported?.size) return
    const provider = this.#store.thread(threadId)?.provider
    if (!provider) return
    const track = (work: Promise<void>) => {
      const build = work.finally(() => {
        if (this.#turnDiffBuilds.get(threadId) === build) this.#turnDiffBuilds.delete(threadId)
      })
      this.#turnDiffBuilds.set(threadId, build)
      this.#checkoutAccess.reading(start.repoPath, build)
    }
    if (PROVIDER_CAPABILITIES[provider].turnDiffs) {
      // The restore point of the next message, now that nobody waits for it: with nothing
      // changed until then, sending only confirms it (takeSnapshot). A prompt already in the
      // queue takes its own at once.
      if (!this.#hasQueuedTurns(threadId))
        track(
          takeSnapshot(start.repoPath).then(
            () => undefined,
            () => undefined,
          ),
        )
      return
    }
    if (this.#recordedTurnDiffs.get(threadId)?.turnId === turnId) return
    // Only the files the agent said it changed: the user may have edited
    // others meanwhile, and Undo must never revert those. A file changed only
    // by a command (a formatter, a generator) is therefore not on the card.
    const folder = path.resolve(start.repoPath)
    const written = new Set(reported.values())
    if (!this.#checkoutWasOwn(threadId, folder, written)) return
    const files = [...written].flatMap((file) => {
      const relative = path.relative(folder, path.resolve(folder, file))
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return []
      // A removed folder: without it Undo would take back the rest of the turn only.
      return [file.endsWith('/') ? `${relative}/` : relative]
    })
    if (files.length === 0 || files.length > MAX_CHECKPOINT_TURN_DIFF_FILES) return
    track(this.#recordTurnDiffFromCheckpoint(threadId, turnId, start, files))
  }

  /**
   * Whether the files this turn wrote hold its changes only. Another chat that
   * worked in the same checkout meanwhile may have changed them too. The
   * exception is a sub-agent that works for the chat, or the chat this one works
   * for, when the two wrote different files.
   */
  #checkoutWasOwn(threadId: string, folder: string, written: ReadonlySet<string>): boolean {
    const others = this.#checkoutAccess.coWritersSinceBegin(threadId)
    if (others.size === 0) return true
    const own = new Set([...written].map((file) => checkoutPathKey(folder, file)))
    for (const other of others) {
      if (!this.#worksFor(threadId, other) && !this.#worksFor(other, threadId)) return false
      const theirs = [
        ...(this.#turnWrittenPaths.get(other)?.values() ?? []),
        ...(this.#lastTurnWrittenPaths.get(other)?.values() ?? []),
      ]
      const otherFolder = path.resolve(this.#repoPath(other))
      if (theirs.some((file) => own.has(checkoutPathKey(otherFolder, file)))) return false
    }
    return true
  }

  async #recordTurnDiffFromCheckpoint(
    threadId: string,
    turnId: string,
    start: { repoPath: string; commit: string },
    files: string[],
  ): Promise<void> {
    try {
      const diff = await patchSince(start.repoPath, start.commit, files)
      if (!diff) return
      if (diff.length > MAX_TURN_DIFF_CHARS) {
        this.#onLog(`Turn diff from checkpoint left out: ${diff.length} characters`)
        return
      }
      // A newer turn has started meanwhile; the card is its own now.
      if (this.#activeTurnIds.has(threadId) || this.#startingTurns.has(threadId)) return
      if (!this.#store.thread(threadId)) return
      this.#record(threadId, { type: 'diff.updated', turnId, diff })
    } catch (error) {
      this.#onLog(`Turn diff from checkpoint failed: ${errorMessage(error)}`)
    }
  }

  checkpoints(threadId: string): StoredCheckpoint[] {
    return this.#store.checkpoints(threadId)
  }

  async #withRestoreLock<T>(threadId: string, restore: () => Promise<T>): Promise<T> {
    if (this.isTurnRunning(threadId)) {
      throw new Error('cannot restore during a running turn')
    }
    if (this.#restoringThreads.has(threadId)) {
      throw new Error('cannot restore while another restore is running')
    }
    if (this.#reviewingDiffs.has(threadId)) {
      throw new Error('cannot restore while a diff rejection is running')
    }

    let finishRestore!: () => void
    this.#restoringThreads.set(threadId, new Promise((resolve) => (finishRestore = resolve)))
    try {
      return await this.#checkoutAccess.exclusive(this.#repoPath(threadId), restore)
    } finally {
      this.#restoringThreads.delete(threadId)
      finishRestore()
      this.#pruneIdleThreadRuntimes()
      this.#moveToPicked(threadId)
    }
  }

  /**
   * Put a session back to a checkpoint — files and conversation together.
   *
   * Returns where the replaced state was saved, because restoring is itself an
   * action someone can regret. Nothing reachable this way is unrecoverable.
   */
  async restoreCheckpoint(
    threadId: string,
    checkpointId: number,
    version?: string,
  ): Promise<{ undo: string }> {
    return this.#withRestoreLock(threadId, async () => {
      const seq = this.#store.lastSeq(threadId)
      if (
        version !== undefined &&
        (!version.startsWith(seq + ':') ||
          version !== (await this.checkpointPreview(threadId, checkpointId)).version)
      )
        throw new Error('The files changed. Check the list again before restoring.')
      // The turns they look over may go, and the files under them change.
      await this.#subagents.stopChecks(threadId)
      this.#until.stop(threadId)
      const stored = this.#store.thread(threadId)
      const checkpoint = this.#store.checkpoint(checkpointId)
      if (!stored || !checkpoint || checkpoint.threadId !== threadId) {
        throw new Error('no such checkpoint')
      }

      // What a move hid in the chat is told by rows the restore can take out.
      await this.#store.returnHiddenImportsOf(threadId)
      // With its index complete, the chat is not read whole for what the restore takes out.
      await this.#store.indexHistory(threadId)
      const removedSubagents = this.#store.subagentRunsAfter(threadId, checkpoint.seq)
      const dismissedSubagents = await this.#subagents.dismissForRestore(
        threadId,
        removedSubagents.itemIds,
        removedSubagents.turnIds,
      )
      // They end without a word in the chat, and nothing else says that they no longer work.
      this.#noteWorkingSubagents(threadId)
      const keepSubagents = () => {
        this.#store.subagents.restoreDelivered(dismissedSubagents)
        this.#subagents.showDismissed(dismissedSubagents.map(({ itemId }) => itemId))
      }
      const repoPath = this.#repoPath(threadId)
      const replaced = await this.#restoredFiles(threadId, checkpoint)
        .then((files) =>
          this.#restoreSnapshotWithRecovery(threadId, repoPath, checkpoint.commit, files, {
            guardUnpairedMoves: true,
            expectedVersion: version?.slice(String(seq).length + 1),
          }),
        )
        .catch((error: unknown) => {
          keepSubagents()
          throw error
        })

      // Rolling the files back without this would leave the transcript
      // describing work that no longer exists on disk.
      try {
        this.#dropInboxProjection(threadId)
        // The turn may be gone from the chat, and its files are no longer as its Undo left them.
        this.#turnUndos.delete(threadId)
        // Stacked restores keep earlier undo refs alive until the chat continues or each is undone.
        const release = this.checkpointRelease(threadId)
        const undo = this.#store.saveRestoreUndo(
          threadId,
          checkpoint.seq,
          replaced.commit,
          replaced.files,
          checkpoint.commit,
          dismissedSubagents,
        )
        if (this.#store.latestTurnState(threadId)?.plan) this.#planAsked.add(threadId)
        else this.#planAsked.delete(threadId)
        this.#releaseLater(release)
        return { undo }
      } catch (error) {
        keepSubagents()
        const files =
          replaced.files ?? (await filesRestored(repoPath, checkpoint.commit, replaced.commit))
        await restoreSnapshot(repoPath, replaced.commit, undefined, files)
        throw error
      }
    })
  }

  /**
   * The files going back to a checkpoint touches: the ones this chat changed
   * since, as git names them in its checkout. Other chats, the user, an editor
   * or a generator may have changed files in the same folder meanwhile; theirs
   * stay. What the chat changed is what its agent, and the sub-agents it
   * started, said they wrote after the checkpoint (see restore-scope.ts).
   *
   * Undefined (the whole folder) for the checkpoint a failed restore leaves:
   * it holds the folder as it was before, and is there to bring all of it back.
   */
  async #restoredFiles(
    threadId: string,
    checkpoint: StoredCheckpoint,
  ): Promise<string[] | undefined> {
    if (checkpoint.label === RECOVERY_CHECKPOINT_LABEL) return undefined
    const folder = this.#repoPath(threadId)
    const root = canonicalCheckoutRoot(folder)
    // A sub-agent with a checkout of its own changed the files there. The same names in this
    // checkout are the user's.
    const beside = this.#store.ownedThreadIds(threadId).filter((id) => {
      const own = this.#repoPath(id)
      return existsSync(own) && canonicalCheckoutRoot(own) === root
    })
    const written: string[] = []
    for (const id of [threadId, ...beside])
      for (const file of await this.#writtenAfter(id, checkpoint.seq)) written.push(file)
    return checkoutFiles(folder, written)
  }

  /**
   * Reverse the latest restore, including both files and conversation. Refused with nothing
   * written when a file it would put back was edited since: only this chat's next message
   * ends the Undo, and the edit has no other copy.
   */
  async undoRestore(threadId: string, token: string): Promise<void> {
    await this.#withRestoreLock(threadId, async () => {
      const stored = this.#store.thread(threadId)
      const undo = this.#store.restoreUndo(threadId, token)
      if (!stored || !undo) throw new Error('restore can no longer be undone')

      const repoPath = this.#repoPath(threadId)
      // The files the restore put back, and no others. An undo saved by an older version does
      // not say what was restored, so it brings the whole folder back as it did then.
      const files =
        undo.files ??
        (undo.restored ? await filesRestored(repoPath, undo.restored, undo.commit) : undefined)
      const edited =
        undo.restored && files
          ? await changedSinceRestore(repoPath, undo.restored, undo.commit, files)
          : []
      if (edited.length > 0) {
        const more = edited.length > 3 ? ` and ${edited.length - 3} more` : ''
        throw new Error(
          `${edited.slice(0, 3).join(', ')}${more} changed since the restore, so nothing was undone.`,
        )
      }
      const replaced = await this.#restoreSnapshotWithRecovery(
        threadId,
        repoPath,
        undo.commit,
        files,
      )
      try {
        const release = this.checkpointRelease(threadId, [replaced.commit])
        this.#store.applyRestoreUndo(threadId, token)
        if (this.#store.latestTurnState(threadId)?.plan) this.#planAsked.add(threadId)
        else this.#planAsked.delete(threadId)
        this.#releaseLater(release)
        this.#dropInboxProjection(threadId)
      } catch (error) {
        await restoreSnapshot(repoPath, replaced.commit, undefined, replaced.files)
        throw error
      }
      // Their rows are back as they were before the restore stopped them.
      this.#subagents.showDismissed(undo.dismissedSubagents)
    })
    // A result that came meanwhile started no turn, for that would have ended the Undo.
    if (!this.#store.hasRestoreUndo(threadId)) this.#subagents.resultsReady(threadId)
  }

  /**
   * The first prompt of a chat that continues an earlier one carries that
   * chat's conversation as it stands now. A chat's own transcript keeps only
   * the user's words of its first prompt, so when the earlier chat continued
   * another one itself, that one's conversation up to where it was continued
   * comes first; otherwise a second continuation loses the original request.
   * An earlier chat deleted since ends the chain there, and with none left the
   * prompt stays as it is.
   */
  async #promptWithEarlierChat(threadId: string, prompt: string): Promise<string> {
    const { chats, unread } = await this.#earlierChats(threadId)
    const continued = chats.pop()
    if (!continued) return prompt
    const thread = this.#store.thread(threadId)
    return (
      continuationPromptFromReplay(continued, prompt, {
        earlier: chats,
        unread,
        changes: this.earlierChanges(threadId),
        movedFrom:
          thread?.continuedFrom === undefined
            ? undefined
            : this.#movedFrom(thread.continuedFrom, thread.projectPath),
      }) ?? prompt
    )
  }

  /**
   * The chats this one carries on, oldest first, each as far as it went
   * before the next one took over. Events share one sequence across chats, so
   * a chat's first event marks where it left the one it continued; what that
   * one did later is another branch. `laterStart` cuts the chat this one
   * continued; without it that chat counts as it stands now.
   */
  async #earlierChats(
    threadId: string,
    laterStart = Number.POSITIVE_INFINITY,
  ): Promise<{ chats: HistoryEntry[][]; unread: UnreadConversation[] }> {
    const chats: HistoryEntry[][] = []
    const unread: UnreadConversation[] = []
    const seen = new Set([threadId])
    let earlierId = this.#store.thread(threadId)?.continuedFrom
    while (
      earlierId !== undefined &&
      !seen.has(earlierId) &&
      chats.length < MAX_CONTINUED_CHATS &&
      this.#store.thread(earlierId)
    ) {
      seen.add(earlierId)
      const chat = await this.#conversation(earlierId, laterStart)
      chats.unshift(chat.entries)
      if (chat.unread) unread.push(chat.unread)
      if (chat.start !== undefined) laterStart = Math.min(laterStart, chat.start)
      for (const entry of chat.entries) laterStart = Math.min(laterStart, entry.seq)
      earlierId = this.#store.thread(earlierId)?.continuedFrom
    }
    return { chats, unread }
  }

  /**
   * The first prompt a chat sends after it moved to another provider: its
   * conversation up to `through`, any chats it carried on before that, and
   * where the work stands, sized for the session that gets it.
   */
  async #handoverPrompt(
    threadId: string,
    request: string,
    through: number,
    session: AgentSession,
    model: string | undefined,
  ): Promise<string> {
    const stored = this.#store.thread(threadId)
    // git and the engine answer while the history is read; the prompt waits on all three.
    const [conversation, workspace, modelWindow] = await Promise.all([
      this.#conversation(threadId, through + 1),
      workspaceChanges(this.#repoPath(threadId)).catch(() => undefined),
      session.modelContextWindow
        ? abortable(
            session.modelContextWindow(model),
            AbortSignal.timeout(MODEL_WINDOW_WAIT_MS),
          ).catch(() => undefined)
        : undefined,
    ])
    const own = conversation.entries
    const earlier = await this.#earlierChats(threadId, conversation.start ?? own[0]?.seq)
    const context = stored
      ? this.#contextRuntimeOptions(stored.provider, stored.agent, stored.accountId).context
      : undefined
    // The user's chosen window first, then what the engine knows of this model,
    // then the engine's default.
    return handoverPrompt({
      conversations: [...earlier.chats, own],
      unread: [...earlier.unread, ...(conversation.unread ? [conversation.unread] : [])],
      request,
      budget: handoverBudget({
        contextWindow: context?.window ?? modelWindow ?? session.capabilities.context?.windows[0],
        promptLimit: session.promptLimit,
        request,
      }),
      workspace,
      keepAttachment: (file) => existsSync(file),
    })
  }

  #promptAfterRestore(threadId: string, prompt: string): string {
    if (!this.#store.threadNeedsRestoreContext(threadId)) return prompt
    return `${RESTORE_CONTEXT_NOTICE}${prompt}`
  }

  /**
   * What the names picked in a message are (picked.ts), as the note behind it. A list that
   * can't be read, or takes too long, leaves the message as written: it is never held up by one.
   */
  async #pickedNote(entry: AttachedThreadRuntime, text: string): Promise<string> {
    const names = pickedNames(text)
    if (names.length === 0) return ''
    const { provider, accountId } = entry.thread
    const { projectPath } = entry
    const soon = async <T>(list: Promise<T>): Promise<T | undefined> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          list,
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), PICKED_LIST_MS)
          }),
        ])
      } catch {
        return undefined
      } finally {
        clearTimeout(timer)
      }
    }
    const skillNames = names.filter((one) => one.marker === '$')
    const serverNames = names.filter((one) => one.marker === '@')
    const reads = PROVIDER_CAPABILITIES[provider].readsSkillNames
    const bundled = this.#bundledSkills().skills
    const ownNames = skillNames.filter((one) => !pickedSkill(one, bundled))
    // Those an adapter may run as a command; one of them, the first the agent has.
    const mayRun = reads === 'first' ? namesRunAsCommand(text, skillNames) : []
    // An agent that gets a `$name` as its own skill needs to be told only of the skills that
    // come with the app, and lists are read only where a name could need telling.
    const reached = (one: PickedName) =>
      reads === 'all'
        ? readAsSkillName(one)
        : mayRun.length === 1 && ownNames.length === 1 && mayRun[0] === ownNames[0]
    const asks = skillNames.filter((one) => !ownNames.includes(one) || !reached(one))
    const [listed, servers] = await Promise.all([
      asks.length ? soon(this.listSkills(provider, projectPath, accountId)) : undefined,
      serverNames.length ? soon(this.listMcpServers(provider, projectPath, accountId)) : undefined,
    ])
    const skills = listed?.skills ?? bundled
    const commands =
      reads !== 'all' && asks.some((one) => !pickedSkill(one, skills))
        ? await soon(this.listCommands(provider, projectPath, entry.thread.id))
        : undefined
    const commandOf = (as: PickedName) => pickedCommand(as, commands?.commands ?? [])
    const runs = mayRun.find(commandOf)
    const picked = names.flatMap((as): Picked[] => {
      if (as.marker === '@') {
        const server = pickedServer(as, servers?.servers ?? [])
        return server ? [server] : []
      }
      if (!asks.includes(as)) return []
      const skill = pickedSkill(as, skills)
      if (skill) {
        if (reads === 'all' && reached(as) && !isDefaultSkillId(skill.id)) return []
        const file =
          skill.source.type === 'folder' ? path.join(skill.source.path, 'SKILL.md') : undefined
        return [{ as, skill: skill.name, ...(file ? { file } : {}) }]
      }
      // A skill only the agent lists, as a command: a plugin's, or one of its account's.
      const command = as === runs ? undefined : commandOf(as)
      return command ? [{ as, skill: command.name }] : []
    })
    return pickedNote(picked)
  }

  /**
   * Whether `text` starts with a command the chat's provider lists, the list
   * the slash menu offers. Text that only looks like one, or a list that
   * cannot be read, leaves the turn an ordinary prompt.
   */
  async #isProviderCommand(
    threadId: string,
    entry: AttachedThreadRuntime,
    text: string,
  ): Promise<boolean> {
    // Codex runs its commands whatever their case. Taking one for prose would put text
    // around it and break it; taking prose for a command only leaves that text out once.
    const name = /^\/([^/\s]\S*)(?:\s|$)/.exec(text.trimStart())?.[1]?.toLowerCase()
    if (name === undefined) return false
    const inventory = await this.listCommands(
      entry.thread.provider,
      entry.projectPath,
      threadId,
    ).catch(() => undefined)
    return (
      inventory?.commands.some(
        (command) =>
          command.name.toLowerCase() === name ||
          command.aliases?.some((alias) => alias.toLowerCase() === name),
      ) === true
    )
  }

  async #restoreSnapshotWithRecovery(
    threadId: string,
    repoPath: string,
    commit: string,
    files: readonly string[] | undefined,
    options?: { guardUnpairedMoves: boolean; expectedVersion?: string | undefined },
  ) {
    try {
      return await restoreSnapshot(
        repoPath,
        commit,
        this.#store.checkpointNamespace,
        files,
        options,
      )
    } catch (error) {
      if (error instanceof RestoreSnapshotError) {
        try {
          this.#store.addCheckpoint({
            threadId,
            seq: this.#store.lastSeq(threadId),
            commit: error.snapshot.commit,
            label: RECOVERY_CHECKPOINT_LABEL,
          })
        } catch {
          // The original message still names the commit holding the files.
          throw error
        }
        throw new Error(
          `${error.message} Select "Recovery: original files before failed restore" in this chat's checkpoints to recover them.`,
          { cause: error },
        )
      }
      throw error
    }
  }

  /**
   * What going back to a checkpoint would put back, so a restore is informed:
   * the files that changed since, of those this chat changed itself.
   */
  async changedSinceCheckpoint(threadId: string, checkpointId: number): Promise<string[]> {
    return (await this.checkpointPreview(threadId, checkpointId)).files
  }

  async checkpointPreview(threadId: string, checkpointId: number) {
    const stored = this.#store.thread(threadId)
    const checkpoint = this.#store.checkpoint(checkpointId)
    if (!stored || !checkpoint || checkpoint.threadId !== threadId) {
      throw new Error('no such checkpoint')
    }
    // Before the list: what comes while it is made has to make its version an old one.
    const seq = this.#store.lastSeq(threadId)
    const own = await this.#restoredFiles(threadId, checkpoint)
    const preview = await restorePreview(this.#repoPath(threadId), checkpoint.commit, own)
    return { files: preview.files, version: seq + ':' + preview.version }
  }

  /**
   * Upgrade saved checkpoints from versions that did not create Git refs. It runs at every
   * start; `signal` stops it between two Git commands, and the next start goes on.
   */
  async protectStoredCheckpoints(signal?: AbortSignal): Promise<void> {
    const repositories = new Map<string, Set<string>>()
    const roots = new Map<string, string>()
    for (const entry of this.#store.checkpointReferences()) {
      const directory = checkpointFolder(entry)
      try {
        let root = roots.get(directory)
        if (!root) {
          root = await checkpointRepository(directory)
          if (signal?.aborted) return
          roots.set(directory, root)
        }
        const commits = repositories.get(root) ?? new Set<string>()
        for (const commit of entry.commits) commits.add(commit)
        repositories.set(root, commits)
        this.#store.recordCheckpointRepository(root)
      } catch (error) {
        if (signal?.aborted) return
        this.#onLog(`Could not locate saved checkpoints in ${directory}: ${errorMessage(error)}`)
      }
    }
    const namespace = this.#store.checkpointNamespace
    for (const [repoPath, commits] of repositories) {
      if (signal?.aborted) return
      try {
        const missing = await retainCheckpoints(repoPath, namespace, commits, signal)
        if (missing > 0)
          this.#onLog(`${missing} saved checkpoints are no longer in the repository ${repoPath}`)
      } catch (error) {
        this.#onLog(`Could not protect saved checkpoints in ${repoPath}: ${errorMessage(error)}`)
      }
    }
  }

  /**
   * Call before a chat is deleted or restored, and the answer after: Git then drops the
   * saved states only that chat and its sub-agents had, and have no more. Each can hold a
   * copy of every changed and untracked file, and nothing else in the app knows of them.
   * `unsaved`: commits kept for the chat that it never noted down.
   */
  checkpointRelease(threadId: string, unsaved: readonly string[] = []): () => Promise<void> {
    const ids = [threadId, ...this.#store.ownedThreadIds(threadId)]
    const namespace = this.#store.checkpointNamespace
    const gone = this.#store.checkpointReferences().filter((entry) => ids.includes(entry.threadId))
    return async () => {
      // Another chat can have the same one, in this repository or a second clone of it.
      const kept = new Set(
        this.#store.checkpointReferences().flatMap((entry) => [...entry.commits]),
      )
      const byFolder = new Map<string, Set<string>>()
      for (const entry of gone) {
        const folder = checkpointFolder(entry)
        const commits = byFolder.get(folder) ?? new Set<string>()
        const own = entry.threadId === threadId ? unsaved : []
        for (const commit of [...entry.commits, ...own]) if (!kept.has(commit)) commits.add(commit)
        byFolder.set(folder, commits)
      }
      for (const [folder, commits] of byFolder) {
        if (!existsSync(folder)) continue
        try {
          await releaseCheckpoints(folder, namespace, commits)
        } catch (error) {
          this.#onLog(`Could not remove old checkpoints in ${folder}: ${errorMessage(error)}`)
        }
      }
    }
  }

  /** Not waited for: it only tidies up, and git can take seconds in a large repository. */
  #releaseLater(release: () => Promise<void>): void {
    void release().catch((error: unknown) =>
      this.#onLog(`Could not remove old checkpoints: ${errorMessage(error)}`),
    )
  }

  // The provider may resolve later or synchronously during answer(). Claim before either.
  #answer(threadId: string, key: string, answer: () => void): ResultOf<'thread.respondToApproval'> {
    const open = this.#openRequests.get(threadId)
    if (!open?.delete(key)) return { alreadyAnswered: true }
    try {
      answer()
      return {}
    } catch (error) {
      if (this.#openRequests.get(threadId) === open) open.add(key)
      throw error
    } finally {
      if (!open.size && this.#openRequests.get(threadId) === open) {
        this.#openRequests.delete(threadId)
        this.#touchThreadRuntime(threadId)
        this.#scheduleIdleRuntimePrune()
      }
    }
  }

  /**
   * `client` says where the answer came from; computer use may be allowed only from the
   * window on this computer (ComputerUseAllowRefusedError otherwise).
   */
  respondToApproval(
    threadId: string,
    approvalId: string,
    decision: ApprovalDecision,
    client: ApprovalClient,
  ): ResultOf<'thread.respondToApproval'> {
    return this.#answer(threadId, `approval:${approvalId}`, () => {
      // TasteCode asked this one itself, about starting a sub-agent.
      if (this.#subagents.answer(threadId, approvalId, decision)) return
      // Or about something that outlives the turn, such as a schedule an agent wants.
      if (this.#appAsks.answer(threadId, approvalId, decision, client)) return
      // Or about using the computer.
      if (this.#computerUse.answer(threadId, approvalId, decision, client)) return
      this.#browserGrants.answered(
        threadId,
        approvalId,
        decision === 'approve' || decision === 'approve-session',
      )
      this.#get(threadId).session.respondToApproval(approvalId, decision)
    })
  }

  /**
   * Change a thread's access level. Persisted threads are resumed with the
   * selected mode; attached sessions receive the change directly when their
   * adapter supports it.
   */
  async setThreadApproval(threadId: string, approval: ApprovalMode): Promise<void> {
    this.#refuseApprovalDuringMove(threadId)
    const previous = this.#approvalChanges.get(threadId)
    // A Stop all or shutdown after this request cancels a resume it would start.
    const asked = { panic: this.#panicGeneration, dispose: this.#disposeGeneration }
    const changing = (async () => {
      await previous?.catch(() => undefined)
      await this.#applyThreadApproval(threadId, approval, asked)
    })()
    this.#approvalChanges.set(threadId, changing)
    try {
      await changing
    } finally {
      if (this.#approvalChanges.get(threadId) === changing) this.#approvalChanges.delete(threadId)
    }
  }

  async #applyThreadApproval(
    threadId: string,
    approval: ApprovalMode,
    asked: { panic: number; dispose: number },
  ): Promise<void> {
    // Wait out every resume, a prompt's own after a Stop included: one that started from
    // the old mode attaches first and then gets this one, like any attached session.
    for (
      let resuming = this.#resumingThreads.get(threadId);
      resuming;
      resuming = this.#resumingThreads.get(threadId)
    ) {
      // Its own cleanup forgets its generation before the wait below ends.
      const resumeGeneration = this.#resumeGenerations.get(threadId)
      try {
        await resuming
      } catch (error) {
        // A resume a Stop cancelled, before or during this wait, ends on its own; the
        // change then resumes afresh. A resume that fails for a real reason still fails it.
        if (resumeGeneration && !resumeGeneration.cancelled) throw error
      }
    }
    // A move may have begun while this change waited behind another one.
    this.#refuseApprovalDuringMove(threadId)
    const previous = this.#threadApprovals.get(threadId)
    const hadPrevious = this.#threadApprovals.has(threadId)
    const queueWaited = this.#queueWaitsForUser(threadId)
    try {
      const attached = this.#threads.get(threadId)
      if (attached && !attached.session.setApproval) {
        if (this.isTurnRunning(threadId)) {
          throw new Error('Stop the running turn before changing access mode for this agent.')
        }
        if (!attached.resumable) {
          throw new Error('This agent cannot change access mode. Start a new chat with that mode.')
        }
        await this.#disposeThreadRuntime(threadId, 'disconnect')
      }
      this.#threadApprovals.set(threadId, approval)
      if (attached?.session.setApproval) {
        await this.#withThreadRuntimeOperation(threadId, () =>
          attached.session.setApproval!(approval),
        )
      } else {
        if (asked.panic !== this.#panicGeneration || asked.dispose !== this.#disposeGeneration)
          throw new Error('access mode change cancelled by panic stop or shutdown')
        await this.#ensureThread(threadId)
        // Prompts a restart left waiting still wait: the user changed the mode, and sent
        // nothing. One they sent meanwhile lets them go.
        if (queueWaited && !this.#incomingSubmissions.has(threadId))
          this.#holdQueue(threadId, 'a restart')
      }
      this.#store.setThreadApproval(threadId, approval)
      // The app's own question before a sub-agent starts follows the mode as well.
      this.#subagents.allowWaitingStarts(threadId, approval)
    } catch (error) {
      if (hadPrevious) this.#threadApprovals.set(threadId, previous!)
      else this.#threadApprovals.delete(threadId)
      throw error
    }
    await this.#subagentsFollowApproval(threadId)
  }

  /** The chat's access mode changed: its sub-agents never keep a higher one. */
  async #subagentsFollowApproval(threadId: string): Promise<void> {
    await Promise.all(
      this.#store.ownedThreadIds(threadId).map((childId) =>
        this.#followParentApproval(childId).catch((error: unknown) => {
          this.#onLog(
            `[subagents] could not change the access of ${childId}: ${errorMessage(error)}`,
          )
        }),
      ),
    )
  }

  /** The access mode of a chat's sub-agents on `provider`: the chat's own, never a higher one. */
  async #subagentApproval(parentThreadId: string, provider: ProviderId): Promise<ApprovalMode> {
    const reviews = (await declaredCapabilities(provider))?.autoReview === true
    // The user's own chat decides for every level: the ones between may not have followed yet.
    const root = this.#subagentRoot(parentThreadId)
    const approval = this.#threadApprovals.get(root) ?? this.#store.threadApproval(root) ?? 'ask'
    // Without a reviewer of its own the engine asks the person, as Auto does.
    return approval === 'auto-review' && !reviews ? 'auto' : approval
  }

  /**
   * Gives a sub-agent the access its chat has now, working or not: a prompt the user sends it
   * later runs in it too. One that cannot take less access while it works is stopped, and its
   * row says why; one that cannot take more keeps less.
   */
  async #followParentApproval(threadId: string): Promise<void> {
    // A resume under way attaches with the old mode first.
    await this.#resumingThreads.get(threadId)?.catch(() => undefined)
    const stored = this.#store.thread(threadId)
    if (stored?.ownerThreadId === undefined) return
    // A check only reads, whatever its chat may do: it goes on asking, and is told no.
    if (this.#store.subagents.forThread(threadId)?.check) return
    const approval = await this.#subagentApproval(stored.ownerThreadId, stored.provider)
    const before =
      this.#threadApprovals.get(threadId) ?? this.#store.threadApproval(threadId) ?? 'ask'
    if (approval === before) return
    const levels = ApprovalModeSchema.options
    const lowered = levels.indexOf(approval) < levels.indexOf(before)
    // It only plans, so it goes on asking.
    if (
      !lowered &&
      (this.isPlanning(threadId) ||
        this.#store.subagents.forThread(threadId)?.options?.plan === true)
    )
      return
    const attached = this.#threads.get(threadId)
    const working = this.isTurnRunning(threadId)
    if (!attached) {
      this.#store.setThreadApproval(threadId, approval)
      return
    }
    let taken = false
    if (attached.session.setApproval) {
      try {
        await this.#withThreadRuntimeOperation(threadId, () =>
          attached.session.setApproval!(approval),
        )
        taken = true
      } catch (error) {
        this.#onLog(`[subagents] ${threadId} kept its access mode: ${errorMessage(error)}`)
      }
    }
    if (!taken && !lowered && (working || !attached.resumable || attached.session.setApproval))
      return
    this.#store.setThreadApproval(threadId, approval)
    if (this.#threads.get(threadId) === attached) this.#threadApprovals.set(threadId, approval)
    if (taken && !(lowered && working && attached.session.approvalNextTurn)) return
    if (working) await this.#subagents.stopWith(threadId, SUBAGENT_ACCESS_LOWERED)
    // Its next prompt resumes it in the stored mode.
    if (!taken && this.#threads.get(threadId) === attached)
      await this.#disposeThreadRuntime(threadId, 'disconnect')
  }

  /** A move starts its session in the mode it was given; a change meanwhile would be lost. */
  #refuseApprovalDuringMove(threadId: string): void {
    if (this.#changingProvider.has(threadId)) {
      throw new Error(
        'This chat is moving to another provider. Choose the mode again once it has moved.',
      )
    }
  }

  respondToUserInput(
    threadId: string,
    requestId: string,
    answers: Record<string, string[]>,
    /** Who answered; anything but the proven window takes back computer use. */
    origin: ApprovalClient = 'unknown',
  ): ResultOf<'thread.respondToUserInput'> {
    return this.#answer(threadId, `input:${requestId}`, () => {
      const session = this.#get(threadId).session
      if (!session.respondToUserInput)
        throw new Error('this agent does not support structured input')
      if (origin !== 'desktop') this.#computerUse.withdraw(threadId)
      session.respondToUserInput(requestId, answers)
    })
  }

  /** How much longer an open question may stand unanswered; `hold`: the person is on it, so
      its time starts over first. Null: as long as it takes. */
  questionWait(
    threadId: string,
    requestId: string,
    hold: boolean,
  ): { leftMs: number; ofMs: number } | null {
    if (hold) this.#questions.held(threadId, requestId)
    return this.#questions.left(threadId, requestId)
  }

  /** The chat's question settings changed: its open questions, and its sub-agents', follow. */
  questionSettingsChanged(threadId: string): void {
    for (const asking of this.#questions.chats())
      if (asking === threadId || this.#questionOwner(asking) === threadId)
        this.#questions.changed(asking)
  }

  /** The chat a sub-agent's or a side chat's questions belong to; its own for any other. */
  #questionOwner(threadId: string): string {
    const root = this.#subagentRoot(threadId)
    return this.#sideParents.get(root) ?? root
  }

  #questionSettings(threadId: string): QuestionSettings {
    return (
      this.#store.threadQuestions(threadId) ??
      this.#store.threadQuestions(this.#questionOwner(threadId)) ??
      QUESTION_DEFAULTS
    )
  }

  async interrupt(threadId: string, by: StopCause = 'client'): Promise<void> {
    // Also one that was pressed before the app was back and reaches this server only now.
    this.#staysAfterCrash(threadId)
    // Every Stop of the chat ends its computer use, "Always" included.
    this.#computerUse.stopped(threadId)
    this.#appAsks.withdrawAll(threadId)
    // The chat stays where it is, and what waited for its next agent goes back to who sent it.
    this.#moveStarts.get(threadId)?.abort()
    // A chat's sub-agents stop with it, a background one included. A chat
    // without any keeps the exact timing it had.
    const children = this.#subagents.stopFor(threadId)
    this.#until.pause(threadId)
    try {
      this.#resumeStops.advance(threadId)
      // Only prompts already on their way when Stop came can start the turn it stops.
      const incoming = [...(this.#incomingSubmissions.get(threadId) ?? [])]
      // "Stop" on a thread that is not live must be a no-op, not an error the
      // user cannot act on.
      if (!this.#threads.has(threadId)) {
        // A persisted thread is not attached until resume resolves. Invalidate
        // that resume so its pending submission cannot run after the user stops it.
        // A prompt that waits to resume, behind an access mode change or for the
        // old session to stop, goes the same way.
        if (this.#resumingThreads.has(threadId) || this.#resumeCancels.has(threadId)) {
          this.#runtimeGenerations.invalidate(threadId)
          this.#resumeStops.invalidate(threadId)
          // Nothing goes out on its own after a Stop, queued prompts a resume was for included.
          this.#holdQueue(threadId, by)
          if (this.#sendsHeldQueue(threadId)) this.#notifySteerChange(threadId, false)
          // The prompt is cancelled now; the resume it waits on may take seconds to end.
          this.#deleteSidebarStatus(this.#resumingForPrompt, threadId)
          const cancels = this.#resumeCancels.get(threadId) ?? []
          this.#resumeCancels.delete(threadId)
          for (const cancel of cancels) cancel(new Error('turn cancelled while resuming'))
          return
        }
        if (incoming.length === 0) return
      } else if (
        (this.#settlingStops.has(threadId) && this.#promptsAfterStop.has(threadId)) ||
        (this.#resumeCancels.has(threadId) && !this.isTurnRunning(threadId))
      ) {
        // The agent still ends what the last Stop was for; this one is for the prompt sent since,
        // which waits for that and goes nowhere now. So does a held one picked to go now.
        this.#resumeStops.invalidate(threadId)
        this.#holdQueue(threadId, by)
        this.#deleteSidebarStatus(this.#resumingForPrompt, threadId)
        for (const cancel of this.#resumeCancels.get(threadId) ?? [])
          cancel(new Error('turn cancelled while resuming'))
        return
      }
      // Counted only where the Stop can still reach a turn: a chat that is gone, or has
      // nothing to stop, keeps no entry.
      const stopsBefore = this.#stopCounts.get(threadId) ?? 0
      this.#stopCounts.set(threadId, stopsBefore + 1)
      // An agent asked to stop before its turn exists has nothing to stop and
      // drops the request; the turn then ran to its end behind "Stopping…". A new
      // chat stopped while it starts sends its prompt and the Stop back to back,
      // and the Stop overtook the prompt on its way in. Wait for those prompts to
      // start or queue first. The queue is held meanwhile: a turn that ends in
      // the wait must not start a queued prompt that the Stop then catches.
      this.#holdQueue(threadId, by)
      const overdue = this.#endStartOverdueAtStop(threadId)
      try {
        await Promise.allSettled(incoming)
        // Nothing goes out on its own after a Stop: what waits in the queue now
        // waits for the user, not for the stopped turn to end.
        this.#holdQueue(threadId, by)
        // The checkpoint runs before the provider starts. An interrupt sent in
        // that window used to hit an idle adapter and disappear, after which the
        // turn started anyway. Wait until the adapter has accepted or rejected
        // the start, then deliver the interrupt against its real active turn.
        const barrier = this.#turnStartBarriers.get(threadId)?.done
        await barrier
      } finally {
        overdue.clear()
      }
      if (overdue.stopped) return await overdue.stopped
      const entry = this.#threads.get(threadId)
      if (!entry) return
      // While the Stop waited, the turn it was for may have ended and a prompt sent after the
      // click started another. That one is not this Stop's to end.
      if (
        this.#activeTurnIds.has(threadId) &&
        (this.#activeTurnStopsBefore.get(threadId) ?? 0) > stopsBefore
      )
        return
      await this.#endRunningTurn(threadId, entry)
    } finally {
      if (children) await children
    }
  }

  /** Ends the turn an agent has begun, for the user at once. */
  async #endRunningTurn(threadId: string, entry: AttachedThreadRuntime): Promise<void> {
    // The chat shows the turn stopped now. An agent can take seconds to confirm a Stop,
    // or never do so, and the chat must not keep running behind "Stopping…" meanwhile.
    const stop = this.#settleStoppedTurn(threadId, entry)
    try {
      await entry.session.interrupt(threadId)
      if (stop) stop.confirmed = true
    } catch (error) {
      if (!stop) throw error
      // The turn has ended meanwhile, by the agent or with its process.
      if (this.#settlingStops.get(threadId) !== stop) return
      if (!entry.replaceable) {
        // The agent runs on and nothing can end it without losing the chat; say so.
        this.#finishSettlingStop(threadId, stop)
        throw error
      }
      // The chat already shows the turn as stopped, so end the agent that refused to stop.
      // The next prompt resumes the session in a new process, or hands the chat to a new one.
      await this.#endUnconfirmedStop(
        threadId,
        stop,
        `The agent refused Stop (${errorMessage(error)})`,
      )
    }
  }

  /**
   * A Stop waits for the prompt before it to start, so that it reaches the turn. An agent that
   * never answers that start would keep the Stop waiting for good: once the settle deadline has
   * passed, its process ends as one that never ends a stopped turn does. An agent whose chat
   * could not go on keeps running, and the Stop reaches its turn when it starts.
   */
  #endStartOverdueAtStop(threadId: string): OverdueStart {
    const overdue: OverdueStart = { clear: () => clearInterval(timer) }
    // Repeats: the snapshot of a large folder may still run at the first deadline, before the
    // agent has been asked anything.
    const timer = setInterval(() => {
      const entry = this.#threads.get(threadId)
      const barrier = this.#turnStartBarriers.get(threadId)
      const abandon = barrier?.abandon
      if (!entry?.replaceable || !abandon) return
      const why = `The agent did not answer a turn's start within ${Math.ceil(this.#stopSettleMs / 1000)} s of a Stop`
      // Some agents report the turn they begin before they answer the request for it.
      const begun = this.#settleStoppedTurn(threadId, entry)
      if (begun) {
        barrier.abandonedTurnId = begun.turnId
        overdue.stopped = this.#endUnconfirmedStop(threadId, begun, why)
      } else {
        overdue.stopped = this.#endStoppedAgent(threadId, why)
      }
      // Ends the waits of the prompt, and with them those of the Stop.
      abandon(new Error('it was stopped before the agent answered.'))
    }, this.#stopSettleMs)
    timer.unref?.()
    return overdue
  }

  /**
   * Ends a stopped turn for the user: its open items, requests and the turn itself settle
   * as interrupted, the way a restart settles them. The agent is still asked to stop and
   * stays busy until it reports the end, or until the settle deadline ends its process.
   */
  #settleStoppedTurn(threadId: string, entry: AttachedThreadRuntime): SettlingStop | undefined {
    const turnId = this.#activeTurnIds.get(threadId)
    if (!turnId || this.#settlingStops.has(threadId)) return undefined
    this.#userStoppedTurns.set(threadId, turnId)
    const since = Date.now()
    const wait = (ms: number, lastRead: boolean): ReturnType<typeof setTimeout> => {
      const timer = setTimeout(() => {
        const limit = this.hasBackgroundWork(threadId)
          ? this.#stopSettleMs * STOP_SETTLE_WITH_BACKGROUND
          : this.#stopSettleMs
        const left = since + limit - Date.now()
        // On a busy computer this can run late, before what the agent said meanwhile was read.
        if (left > 0) stop.timer = wait(left, false)
        else if (!lastRead) stop.timer = wait(Math.min(limit, 250), true)
        else
          void this.#endUnconfirmedStop(
            threadId,
            stop,
            `The agent did not end the stopped turn within ${Math.ceil(limit / 1000)} s`,
          )
      }, ms)
      timer.unref?.()
      return timer
    }
    const stop: SettlingStop = {
      turnId,
      entry,
      timer: wait(this.#stopSettleMs, false),
      ended: untilEnded(),
    }
    this.#settlingStops.set(threadId, stop)
    this.#flushDeltas(threadId)
    let open: DomainEvent[] = []
    try {
      // Stop ends the running turn only. A background sub-agent whose launching call already
      // completed keeps running in the live session, which reports how it ends.
      open = this.#store.interruptedLifecycleEvents(threadId, {
        launchedSubagents: false,
        stoppedByUser: true,
      })
    } catch (error) {
      this.#onLog(`Could not settle the stopped turn's open work: ${errorMessage(error)}`)
    }
    for (const event of open) if (event.type !== 'turn.completed') this.#record(threadId, event)
    // Through the session path, so a handover sees its turn end. Marked, so a chat read back
    // from its log knows a step that failed before the Stop really failed.
    this.#handleSessionEvent(threadId, {
      type: 'turn.completed',
      turnId,
      status: 'interrupted',
      stoppedByUser: true,
    })
    return stop
  }

  /**
   * While a stopped turn settles, its agent's events belong to the turn the user already saw
   * end. Returns whether the event is consumed here instead of recorded.
   */
  #settlingStopEvent(threadId: string, event: DomainEvent): boolean {
    const stop = this.#settlingStops.get(threadId)
    if (!stop) return false
    switch (event.type) {
      case 'turn.completed':
        if (event.turnId === stop.turnId) this.#finishSettlingStop(threadId, stop)
        return true
      case 'thread.error':
        // Once the agent accepted the Stop, its errors belong to the run it is ending, or to
        // work nobody asked for: an agent may report a stopped run as failed, for instance
        // after a repeat Stop it turned down. The user already saw the turn end as stopped,
        // so a banner now would be spurious. Before that, an error is still news.
        if (!stop.confirmed) return false
        this.#onLog(`The agent reported an error while ending a stopped turn: ${event.message}`)
        return true
      // Spend still counts, and a resolution only closes a request.
      case 'usage.updated':
      case 'approval.resolved':
      case 'user_input.resolved':
        return false
      case 'item.completed': {
        // A background sub-agent outlives the stopped turn, and its agent reports its end once.
        const subagent = event.item.subagent
        const reportsEnd =
          subagent !== undefined &&
          subagent.state !== 'running' &&
          this.#engineSubagents.get(threadId)?.has(subagent.id) === true
        return !reportsEnd
      }
      default:
        // Every prompt waits while a Stop settles, so any turn the agent runs now is the
        // stopped one, or work of its own that nobody asked for.
        if (event.type === 'item.started' && stop.confirmed && !stop.stoppedAgain) {
          // New work after the agent accepted the Stop, such as a steer Claude keeps
          // queued through it, would run unseen. Stop that too.
          stop.stoppedAgain = true
          this.#onLog('The agent started new work in a stopped turn; stopping it again')
          void stop.entry.session
            .interrupt(threadId)
            .catch((error: unknown) =>
              this.#onLog(`Could not stop the agent's new work: ${errorMessage(error)}`),
            )
        }
        return true
    }
  }

  #finishSettlingStop(threadId: string, stop: SettlingStop): void {
    if (this.#settlingStops.get(threadId) !== stop) return
    clearTimeout(stop.timer)
    this.#settlingStops.delete(threadId)
    stop.ended.end()
    this.#releaseCheckoutIfIdle(threadId)
    // Prompts sent after the Stop waited for the agent to finish it. Prompts queued before
    // it stay held until the user sends again.
    if (
      this.#threads.get(threadId) === stop.entry &&
      this.#hasQueuedTurns(threadId) &&
      !this.#heldQueues.has(threadId)
    ) {
      void this.#drainQueue(threadId, stop.sendFirst)
    } else {
      if (this.#sendsHeldQueue(threadId)) this.#notifySteerChange(threadId, false)
      this.#pruneIdleThreadRuntimes()
    }
  }

  /**
   * The agent did not end a stopped turn in time, or refused the Stop: end its process, as
   * a disconnect would. The chat continues in a new one with its next prompt: an agent that
   * cannot open its session again gets the conversation in a new session.
   */
  #endUnconfirmedStop(threadId: string, stop: SettlingStop, why: string): Promise<void> {
    if (this.#settlingStops.get(threadId) !== stop) return Promise.resolve()
    if (this.#threads.get(threadId) !== stop.entry || !stop.entry.replaceable) {
      if (this.#threads.get(threadId) === stop.entry)
        this.#onLog(`${why}; it keeps its process because the chat could not go on without it`)
      this.#finishSettlingStop(threadId, stop)
      return Promise.resolve()
    }
    return this.#endStoppedAgent(threadId, why, stop.sendFirst)
  }

  #endStoppedAgent(threadId: string, why: string, sendFirst?: string): Promise<void> {
    this.#onLog(`${why}; ending its process`)
    this.#returnClaimedPrompt(threadId)
    const stopped = this.#disposeThreadRuntime(threadId, 'disconnect')
    void this.#resumeQueuedAfterDisconnect(threadId, stopped, sendFirst)
    return stopped.catch((error: unknown) =>
      this.#onLog(`Could not end the stopped agent: ${errorMessage(error)}`),
    )
  }

  /** Overlapping callers share one stop, so none can lift the guard while another still runs. */
  panicStop(): Promise<PanicStopResult> {
    if (this.#panicStop) return this.#panicStop
    const stop = this.#runPanicStop().finally(() => {
      if (this.#panicStop === stop) this.#panicStop = undefined
    })
    this.#panicStop = stop
    return stop
  }

  async #runPanicStop(): Promise<PanicStopResult> {
    const sessions = [...this.#threads.entries()]
    // An idle chat has nothing to stop, and some agents reject an interrupt
    // without a running turn; that failure must not close the chat.
    const busy = sessions.filter(([threadId]) => this.isTurnRunning(threadId))
    this.#panicStopping = true
    this.#panicGeneration += 1
    // A resume under way ends with the Stop all, as at a chat's own Stop: what the
    // user asks after it waits that resume out and resumes afresh.
    for (const threadId of this.#resumingThreads.keys()) {
      this.#runtimeGenerations.invalidate(threadId)
      this.#resumeStops.invalidate(threadId)
    }
    this.#cancelResumingPrompts('turn cancelled by panic stop')
    // Every sub-agent ends as stopped; the busy chats below include theirs.
    this.#subagents.release()
    this.#until.stopAll()
    this.#afterCrash.forget()
    // No chat keeps the computer; the busy chats below stop.
    this.#computerUse.release()
    try {
      let queueClearFailed = false
      const hideQueues = (threadIds: Iterable<string>) => {
        for (const threadId of threadIds) {
          clearTimeout(this.#queueTimers.get(threadId))
          this.#queueTimers.delete(threadId)
          this.#queueResets.delete(threadId)
          this.#heldQueues.delete(threadId)
          this.#retainQueueEntries(threadId, [])
          try {
            // A phone can still show a restored queue with no runtime attached.
            this.#onQueue(threadId, this.queue(threadId))
          } catch {
            queueClearFailed = true
          }
        }
      }
      try {
        hideQueues(this.#store.clearAllQueuedTurns())
        this.#refusedPrompts.clear()
      } catch {
        queueClearFailed = true
        hideQueues(
          new Set([...sessions.map(([threadId]) => threadId), ...this.#queuedTurns.keys()]),
        )
      }

      const stoppedSessions = await Promise.all(
        busy.map(async ([threadId, entry]) => {
          let timeout: NodeJS.Timeout | undefined
          try {
            await Promise.race([
              (async () => {
                await this.#turnStartBarriers.get(threadId)?.done
                if (this.#threads.get(threadId) === entry) await entry.session.interrupt(threadId)
              })(),
              new Promise<never>((_, reject) => {
                timeout = setTimeout(
                  () => reject(new Error('interrupt timed out; session was force-stopped')),
                  PANIC_STOP_TIMEOUT_MS,
                )
              }),
            ])
            return { threadId, status: 'interrupted' as const }
          } catch (error) {
            // Force-stop the runtime only. Stop all is not the user closing the chat.
            // A runtime that replaced it meanwhile was not the one that hung.
            if (this.#threads.get(threadId) === entry) {
              const disposed = this.#disposeThreadRuntime(threadId, 'disconnect')
              // The detached runtime's own cleanup events are dropped, so settle
              // its turn and requests here, before anything can start another.
              this.#settleInterruptedLifecycles(threadId)
              await disposed
            }
            return {
              threadId,
              status: 'failed' as const,
              error: (error instanceof Error ? error.message : String(error)) || 'Unknown error',
            }
          } finally {
            if (timeout) clearTimeout(timeout)
          }
        }),
      )
      if (queueClearFailed) throw new Error('could not clear every queued prompt during Stop all')
      return { sessions: stoppedSessions }
    } finally {
      this.#panicStopping = false
    }
  }

  /** Record what restart recovery would for a runtime that is gone. */
  #settleInterruptedLifecycles(threadId: string, onlySubagents = false): void {
    try {
      for (const event of this.#store.interruptedLifecycleEvents(threadId)) {
        if (
          onlySubagents &&
          (event.type !== 'item.completed' ||
            event.item.subagent?.state !== 'interrupted' ||
            // TasteCode's own sub-agents run in chats of their own and outlive this runtime.
            // The broker settles them: on close and Stop, and after a restart.
            event.item.subagent.threadId !== undefined ||
            this.#store.subagents.get(event.item.id) !== undefined)
        )
          continue
        this.#record(threadId, event)
      }
    } catch (error) {
      this.#onLog(`Could not settle the force-stopped turn: ${errorMessage(error)}`)
    }
  }

  async close(threadId: string): Promise<void> {
    // A sub-agent's chat goes with the chat that started it; closing stops it.
    if (this.#store.thread(threadId)?.ownerThreadId !== undefined) {
      await this.#disposeThreadRuntime(threadId)
      return
    }
    if (this.#store.thread(threadId)?.ephemeral) {
      await this.closeSideThread(threadId)
      return
    }
    this.#staysAfterCrash(threadId)
    const sideThreadId = this.#sideThreads.get(threadId)
    const runtimeDisposed = this.#disposeThreadRuntime(threadId)
    this.#flushDeltas(threadId)
    // Always mark closed, live entry or not: closing is the user's statement
    // about the thread. Early-returning when no session was attached left a
    // thread mid-resume unmarked, so the resume guard never saw the close
    // and attached a zombie anyway.
    //
    // Marked closed, not deleted. Ending the process is not the same as
    // wanting the transcript gone.
    //
    // The worktree deliberately survives: it may hold work the agent did not
    // commit, and closing a session is not a statement about that work.
    //
    // Recorded before waiting for the Side chat to stop, so a replacement Side
    // chat that starts meanwhile sees the closed parent and refuses to attach.
    this.#store.closeThread(threadId)
    this.#until.stop(threadId)
    this.#reviewUndos.delete(threadId)
    this.#turnUndos.delete(threadId)
    this.#revokeAgentTools(threadId)
    this.#simulatorAgent?.onThreadClosed(threadId)
    this.#onLifecycleScheduleChanged()
    await Promise.all([
      sideThreadId ? this.closeSideThread(sideThreadId) : undefined,
      runtimeDisposed,
      ...this.#endSubagents(threadId),
    ])
  }

  /** A chat's sub-agents end with its process; their chats stay readable. */
  #endSubagents(threadId: string): Array<Promise<void>> {
    this.#appAsks.withdrawAll(threadId)
    const owned = this.#store.ownedThreadIds(threadId)
    for (const id of [threadId, ...owned]) this.#subagents.release(id)
    const ended = owned.map((childId) => this.#disposeThreadRuntime(childId))
    // One can work in the checkout of another, which is saved only once nobody writes there.
    const allEnded = Promise.allSettled(ended)
    return owned.map(async (childId, index) => {
      await allEnded
      await ended[index]
      const folder = this.#subagentCheckout(childId)?.path
      if (folder === undefined || !existsSync(folder)) return
      // A checkout that cannot be saved stays, with the work in it.
      await this.#settleSubagentCheckout(childId).catch((error: unknown) =>
        this.#onLog(`[subagents] ${folder} stays: ${errorMessage(error)}`),
      )
    })
  }

  /** Puts a question of the app's own on a chat (see `AppAsks`). */
  askInChat(threadId: string, reason: string): AppAsk {
    return this.#appAsks.ask(threadId, reason)
  }

  /** What a turn left: its answer, or the error it ended on. */
  turnOutcome(threadId: string, turnId: string): Pick<SubagentOutcome, 'answer' | 'error'> {
    const { answer, error } = this.#subagentOutcome(threadId, turnId)
    return { ...(answer ? { answer } : {}), ...(error ? { error } : {}) }
  }

  /** A provider's or one of its agents' name, as the app shows it. */
  sourceName(provider: ProviderId, agent: string | undefined): string {
    return this.#sourceName(provider, agent)
  }

  /** The access level a chat runs at now. */
  threadApproval(threadId: string): ApprovalMode {
    return this.#threadApprovals.get(threadId) ?? this.#store.threadApproval(threadId) ?? 'ask'
  }

  /** Whether a chat, or a sub-agent it waits for, still works. */
  isWorking(threadId: string): boolean {
    return this.isTurnRunning(threadId) || this.#subagents.isWorking(threadId)
  }

  /**
   * Ends a chat's agent process without archiving the chat, so the next
   * message resumes it. Removing a project uses this: the project can be added
   * back, and its chats must still accept messages then.
   */
  async stopThread(threadId: string): Promise<void> {
    if (this.#store.thread(threadId)?.ownerThreadId !== undefined) {
      await this.#disposeThreadRuntime(threadId, 'close')
      return
    }
    if (this.#store.thread(threadId)?.ephemeral) {
      await this.closeSideThread(threadId)
      return
    }
    this.#returnClaimedPrompt(threadId)
    const sideThreadId = this.#sideThreads.get(threadId)
    const runtimeDisposed = this.#disposeThreadRuntime(threadId, 'close')
    this.#until.stop(threadId)
    this.#flushDeltas(threadId)
    const subagentsEnded = this.#endSubagents(threadId)
    // The detached runtimes' own cleanup events are dropped, so settle their turns and
    // requests here: a chat that comes back must not wait for an answer nobody can take. After
    // the broker has settled TasteCode's own sub-agents, which no runtime owns.
    for (const id of [threadId, ...this.#store.ownedThreadIds(threadId)])
      this.#settleInterruptedLifecycles(id)
    await Promise.all([
      sideThreadId ? this.closeSideThread(sideThreadId) : undefined,
      runtimeDisposed,
      ...subagentsEnded,
    ])
  }

  disconnectSideChatViews(connection: object): void {
    for (const [viewId, view] of this.#sideViews) {
      if (view.connection !== connection) continue
      view.connection = undefined
      view.expiry = setTimeout(() => {
        if (this.#sideViews.get(viewId) !== view) return
        void this.closeSideThread(viewId).catch((error: unknown) =>
          this.#onLog(`[side chat] could not close disconnected view: ${errorMessage(error)}`),
        )
      }, SIDE_CHAT_RECONNECT_GRACE_MS)
      view.expiry.unref?.()
    }
  }

  async closeSideThread(threadId: string, scope?: string): Promise<void> {
    const viewId = scope ?? threadId
    const view = this.#sideViews.get(viewId)
    if (view) {
      clearTimeout(view.expiry)
      view.released = true
      const child = await view.start.catch(() => undefined)
      if (!child || this.#sideViews.get(viewId) !== view) return
      if (!this.#hasSideChatView(child.id, view.parent)) await this.closeSideThread(child.id)
      if (this.#sideViews.get(viewId) === view) this.#sideViews.delete(viewId)
      return
    }
    const stored = this.#store.thread(threadId)
    // A retry after a failed stop finds the row gone but the agent still owned.
    if (!stored) return this.#stopThreadProvider(threadId)
    if (!stored.ephemeral) throw new Error('thread is not a Side chat')
    // After a restart only the child ID may survive. Another window can already own it.
    if (scope && this.#hasSideChatView(threadId, stored.parentThreadId)) return
    this.#saveSideHistoryTombstone(
      {
        id: stored.id,
        provider: stored.provider,
        workspacePath: stored.worktreePath ?? resolveWorkspacePath(stored.projectPath),
        createdAt: stored.createdAt,
      },
      stored.providerSessionId,
    )
    const discard = Symbol()
    this.#discardedSideThreads.set(threadId, discard)
    const entry = this.#threads.get(threadId)
    if (entry) entry.discarded = true
    // An Undo or diff already reading this chat may still try to publish.
    const writes = [
      this.#restoringThreads.get(threadId),
      this.#turnDiffBuilds.get(threadId),
    ].filter((pending) => pending !== undefined)
    const retire = () => {
      if (this.#discardedSideThreads.get(threadId) === discard)
        this.#discardedSideThreads.delete(threadId)
    }
    try {
      this.#recordedDeltas.discard(threadId)
      const runtimeDisposed = this.#disposeThreadRuntime(threadId)
      if (stored.parentThreadId && this.#sideThreads.get(stored.parentThreadId) === threadId) {
        this.#sideThreads.delete(stored.parentThreadId)
      }
      this.#forgetSideParent(threadId)
      const release = this.checkpointRelease(threadId)
      // This is a borrowed checkout, never owned by the temporary chat.
      this.#store.forgetWorktree(threadId)
      this.#store.deleteThread(threadId)
      this.forgetDeletedThread(threadId)
      this.#releaseLater(release)
      await runtimeDisposed
    } finally {
      if (writes.length) void Promise.allSettled(writes).then(retire)
      else retire()
    }
    for (const [id, view] of this.#sideViews) {
      if (view.threadId === threadId) {
        clearTimeout(view.expiry)
        this.#sideViews.delete(id)
      }
    }
  }

  #hasSideChatView(threadId: string, parent: string | undefined): boolean {
    for (const view of this.#sideViews.values()) {
      if (view.released || view.parent !== parent) continue
      if (view.threadId === threadId) return true
      if (!view.threadId && this.#sideThreads.get(view.parent) === threadId) return true
    }
    return false
  }

  #saveSideHistoryTombstone(thread: Thread, providerSessionId = thread.id): void {
    this.#store.replaceProviderHistory(thread.provider, thread.id, {
      id: providerSessionId,
      workspacePath: thread.workspacePath,
      title: 'Side chat',
      createdAt: thread.createdAt,
      updatedAt: thread.createdAt,
      revision: 'side-chat',
      internal: true,
    })
  }

  /**
   * Whether a thread owns the Side-chat stream rather than the main one.
   * Stored `ephemeral` is the durable side-chat marker; the runtime
   * `#sideParents` map only covers threads created by this process.
   */
  #isSideThread(threadId: string): boolean {
    if (this.#sideParents.has(threadId)) return true
    const stored = this.#store.thread(threadId)
    // A sub-agent's chat is stored ephemeral too, but has an owner.
    return stored?.ephemeral === true && stored.ownerThreadId === undefined
  }

  /** Keeps provider history import from listing a sub-agent's session as a chat of its own. */
  #saveSubagentHistoryRecord(thread: Thread, providerSessionId = thread.id): void {
    this.#store.replaceProviderHistory(thread.provider, thread.id, {
      id: providerSessionId,
      workspacePath: thread.workspacePath,
      title: 'Sub-agent',
      createdAt: thread.createdAt,
      updatedAt: thread.createdAt,
      revision: 'subagent',
      internal: true,
    })
  }

  #disposeThreadRuntime(threadId: string, reason: 'close' | 'disconnect' = 'close'): Promise<void> {
    this.#runtimeGenerations.invalidate(threadId)
    // The engine's own sub-agents end with its process.
    this.#engineSubagents.delete(threadId)
    const terminalsClosed =
      reason === 'close'
        ? this.#terminals
            .closeThread(threadId)
            .catch((error) => this.#onLog(`[terminal] thread close failed: ${errorMessage(error)}`))
        : Promise.resolve()
    const entry = this.#threads.get(threadId)
    if (entry) {
      const couldSteer = this.#canSteerQueue(threadId)
      this.#threads.delete(threadId)
      this.#notifySteerChange(threadId, couldSteer)
      this.#unindexThreadRuntime(threadId, entry)
      this.#runtimeRecency.delete(threadId)
      // Detached sessions can no longer publish their sub-agents' final snapshots.
      this.#settleInterruptedLifecycles(threadId, true)
    }
    // A stopped turn's agent goes with its runtime; nothing is left to wait for.
    const settlingStop = this.#settlingStops.get(threadId)
    if (settlingStop) clearTimeout(settlingStop.timer)
    this.#settlingStops.delete(threadId)
    settlingStop?.ended.end()
    const providerStopped = this.#stopThreadProvider(threadId, entry?.session)
    // A session gone before its handover turn ended may never have read it.
    const handover = this.#handoverTurns.get(threadId)
    this.#handoverTurns.delete(threadId)
    if (handover && !handover.answered && !handover.carried && this.#store.thread(threadId)) {
      this.#store.rearmThreadHandover(threadId)
    }
    this.#failedCarries.delete(threadId)
    this.#idleRuntimeEligible.delete(threadId)
    this.#mcpStaleRuntimes.delete(threadId)
    this.#backgroundWorkThreads.delete(threadId)
    this.#subagents.childBackgroundWorkChanged(threadId, false, { ended: true })
    this.#noteBackground(threadId)
    this.#openRequests.delete(threadId)
    this.#questions.forget(threadId)
    this.#runtimeOperationCounts.delete(threadId)
    this.#mcpOAuthThreads.delete(threadId)
    this.#threadApprovals.delete(threadId)
    this.#deleteSidebarStatus(this.#activeTurns, threadId)
    const activeTurnId = this.#activeTurnIds.get(threadId)
    this.#activeTurnIds.delete(threadId)
    // The turn ends with its runtime whether or not the provider said so: a process that
    // died, was killed or was replaced sends no turn.completed or thread.error that reaches
    // this chat any more, so computer use lets go here (pill down, an open ask and the action
    // under way end, other chats may act). Ending control only ever takes something away.
    try {
      this.#computerUse.turnEnded(threadId)
    } catch (error) {
      // Its transcript write or broadcast must not leave the chat half disposed.
      this.#onLog(
        `Computer use could not end with the chat's runtime: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    this.#planTurnIds.delete(threadId)
    this.#activeTurnStopsBefore.delete(threadId)
    if (activeTurnId) this.#serverOwnedUserTurns.delete(userTurnKey(threadId, activeTurnId))
    this.#suppressedUserItems.delete(threadId)
    this.#recordedTurnDiffs.delete(threadId)
    this.#inFlightSubmissionIds.delete(threadId)
    this.#deleteSidebarStatus(this.#startingTurns, threadId)
    this.#turnStartBarriers.get(threadId)?.release()
    this.#turnStartBarriers.delete(threadId)
    this.#pendingTurnStarts.delete(threadId)
    this.#acceptedTurnStarts.delete(threadId)
    this.#reviewingDiffs.delete(threadId)
    this.#queuedTurns.delete(threadId)
    this.#emptyQueuedTurns.delete(threadId)
    this.#drainingQueues.delete(threadId)
    return Promise.all([terminalsClosed, providerStopped]).then(() => undefined)
  }

  /**
   * Whether a session's private checkout still holds work nobody has seen.
   *
   * Asked before offering to discard it, so the choice is put to the user in
   * terms of what they would lose rather than as a routine tidy-up.
   */
  async hasUnsavedWork(threadId: string): Promise<boolean> {
    return (await this.unsavedWork(threadId)) !== 'clean'
  }

  /** Git forgot this chat's checkout, but its folder could not go: what is left of it. */
  async checkoutLeftBehind(threadId: string): Promise<boolean> {
    const stored = this.#store.thread(threadId)
    const removing = this.#store.worktreeRemoval(threadId)
    if (!stored || removing === undefined) return false
    return isLeftover({
      path: removing,
      branch: stored.worktreeBranch ?? '',
      repoPath: resolveWorkspacePath(stored.projectPath),
    })
  }

  /** The same, with `unknown` told apart: git could not say, as on a timeout. */
  async unsavedWork(threadId: string): Promise<CheckoutState> {
    const stored = this.#store.thread(threadId)
    if (!stored?.worktreePath) return 'clean'
    const removing = this.#store.worktreeRemoval(threadId)
    // The failed cleanup may have been days ago. A leftover folder can contain new work.
    if (
      removing !== undefined &&
      (await isLeftover({
        path: removing,
        branch: stored.worktreeBranch ?? '',
        repoPath: resolveWorkspacePath(stored.projectPath),
      }))
    )
      return leftoverState(removing)
    return checkoutState(privateCheckoutPath(stored.worktreePath), { linked: true })
  }

  /** No agent starts in a checkout that is gone, or that is on its way out. */
  #assertCheckoutWhole({ worktreePath }: StoredThread): void {
    if (!worktreePath) return
    if (!existsSync(worktreePath))
      throw new Error(
        'The private checkout for this chat is missing. Restore the checkout or start a new chat.',
      )
    this.#assertNotBeingRemoved(worktreePath)
  }

  /** Do not start new work in a checkout that Git is removing. */
  #assertNotBeingRemoved(folder: string): void {
    if (inCheckoutBeingRemoved(this.#store, folder))
      throw new Error('This checkout is being removed. Start a new chat in its project.')
  }

  /**
   * Remove a session's private checkout.
   *
   * Refuses when the agent left uncommitted work unless `force` — which is the
   * user answering "yes, discard it", never a default. The branch is kept
   * either way; it holds whatever was committed.
   */
  async discardWorktree(threadId: string, force = false): Promise<void> {
    const stored = this.#store.thread(threadId)
    if (!stored?.worktreePath || !stored.worktreeBranch) return
    const root = canonicalCheckoutRoot(stored.worktreePath)
    const removing = this.#store.worktreeRemoval(threadId)
    const worktree = {
      path: removing ?? privateCheckoutPath(stored.worktreePath),
      branch: stored.worktreeBranch,
      repoPath: resolveWorkspacePath(stored.projectPath),
    }

    const others = () =>
      this.#store
        .threads()
        .filter(
          (thread) =>
            thread.id !== threadId &&
            canonicalCheckoutRoot(
              thread.worktreePath ?? resolveWorkspacePath(thread.projectPath),
            ) === root,
        )
    /** A chat without a checkout of its own that works in this one, as a side chat beside it. */
    const isGuest = (thread: StoredThread) => !!thread.worktreePath && !thread.worktreeBranch
    const assertUnshared = () => {
      const project = this.#store
        .projects()
        .find((entry) => canonicalCheckoutRoot(resolveWorkspacePath(entry.path)) === root)
      if (project)
        throw new Error(
          `Its checkout is also the project “${project.name}”. Remove that project first.`,
        )
      const chat = others().find((thread) => !isGuest(thread))
      if (chat)
        throw new Error(`The chat “${chat.title}” works in its checkout. Delete that chat first.`)
      if (this.#sideThreads.has(threadId))
        throw new Error('Its side chat is open in its checkout. Close the side chat first.')
    }
    assertUnshared()
    await this.#checkoutAccess.exclusive(stored.worktreePath, async () => {
      assertUnshared()
      const begun = removing !== undefined && (await isLeftover(worktree))
      const state = force
        ? 'clean'
        : begun
          ? await leftoverState(worktree.path)
          : await checkoutState(worktree.path, { linked: true })
      if (state !== 'clean') throw new WorktreeDirty(worktree.path, state)
      // Only now: a refused removal costs nobody a terminal.
      await this.#terminals.closeThread(threadId)
      await this.#endDesktopTerminals(worktree.path)
      // The agent process works inside this checkout. Stop it first without marking
      // the chat closed, so a refused or failed removal does not leave a closed zombie chat.
      await this.stopThread(threadId)
      const guests = others().filter(isGuest)
      this.#store.noteWorktreeRemoval(threadId, worktree.path)
      try {
        // Their agents work in here too. Only stopped, so that they stay in the list when the
        // removal fails; the note above keeps them from starting again meanwhile.
        for (const guest of guests) await this.stopThread(guest.id)
        await removeWorktree(worktree, force, begun)
      } catch (error) {
        // Git refused before it touched anything: the checkout is in use as before.
        if (!(await isLeftover(worktree))) this.#store.noteWorktreeRemoval(threadId, undefined)
        throw error
      }
      await this.close(threadId)
      this.#store.forgetWorktree(threadId)
      for (const guest of guests) {
        // One the person may have started as a chat like any other stays in the list, to read.
        // It keeps its path, so that it does not silently go on in the project's own folder.
        if (this.#store.cameFromCheckoutProject(guest.id)) continue
        await this.close(guest.id)
        this.#store.forgetWorktree(guest.id)
      }
    })
  }

  /**
   * Clear up after a crash.
   *
   * A process killed mid-session leaves git believing in checkouts that are
   * gone, and the next session on that path fails with a message about a path
   * being "already registered" — our leftovers, reported to someone who did
   * nothing wrong. Git can forget the stale registration, but the chat keeps
   * its private path so it cannot silently resume in the main project.
   */
  async recoverWorktrees(): Promise<void> {
    const repos = new Set(
      this.#store.worktrees().map((entry) => resolveWorkspacePath(entry.repoPath)),
    )
    for (const repo of repos) {
      await pruneWorktrees(repo).catch(() => undefined)
    }
  }

  async disposeAll(): Promise<void> {
    this.#store.noteClosing()
    this.#disposeGeneration += 1
    this.#afterCrash.close()
    for (const timer of this.#queueTimers.values()) clearTimeout(timer)
    this.#queueTimers.clear()
    this.#queueResets.clear()
    this.#cancelResumingPrompts('turn cancelled by panic stop or shutdown')
    // An agent still starting belongs to no session yet, so nothing below would end it.
    for (const generation of this.#resumeGenerations.values()) generation.stop.abort()
    // What was only read ahead is of no use any more. Its git ends beside the rest: the desktop
    // gives all of this three seconds, and what the agents wrote is still to be saved.
    this.#snapshotsAhead.abort()
    const readsEnded = Promise.allSettled(this.#readingAhead)
    // Their git runs work in the checkouts.
    await Promise.allSettled(this.#turnDiffBuilds.values())
    this.#subagents.dispose()
    this.#until.dispose()
    this.#questions.dispose()
    this.#computerUse.dispose()
    const agentToolsClosed = this.#agentTools?.close()
    this.#agentToolGrants.clear()
    const accountScopes = [...this.#accountScopes.values()]
    this.#accountScopes.clear()
    const controlStopped = Promise.all([
      this.#controls.disposeAll(),
      ...accountScopes.map((scope) => scope.controls.disposeAll()),
    ])
    this.#modelLists.dispose()
    for (const scope of accountScopes) scope.modelLists.dispose()
    this.#modelListAccounts.clear()
    const terminalsClosed = this.#terminals.closeAll()
    for (const controller of this.#voiceRequests.values()) controller.abort()
    this.#voiceRequests.clear()
    for (const [threadId, entry] of this.#threads) {
      this.#stoppingSessions.set(threadId, entry.session)
      const couldSteer = this.#canSteerQueue(threadId)
      this.#threads.delete(threadId)
      this.#notifySteerChange(threadId, couldSteer)
    }
    this.#threads.clear()
    for (const threadId of this.#stoppingSessions.keys())
      this.#settleInterruptedLifecycles(threadId, true)
    const providerStops = [...this.#stoppingSessions.keys()].map((threadId) =>
      this.#stopThreadProvider(threadId),
    )
    const stopped = Promise.allSettled([
      terminalsClosed,
      controlStopped,
      agentToolsClosed,
      readsEnded,
      ...providerStops,
    ])
    this.#unsavedEvents.close()
    this.#untilWrite.close()
    this.#backgroundWrite.close()
    this.#taskEndsWrite.close()
    this.#recordedDeltas.flushAll()
    this.#threads.clear()
    this.#runtimeThreadIdsByProject.clear()
    this.#runtimeRecency.clear()
    this.#clearIdleRuntimeTimer()
    this.#idleRuntimeEligible.clear()
    this.#mcpStaleRuntimes.clear()
    this.#backgroundWorkThreads.clear()
    this.#backgroundTaskLists.clear()
    this.#background.end()
    this.#writingBeside.clear()
    this.#changedCheckout.clear()
    this.#openRequests.clear()
    this.#runtimeOperationCounts.clear()
    this.#mcpOAuthThreads.clear()
    this.#sideThreads.clear()
    this.#sideParents.clear()
    for (const view of this.#sideViews.values()) clearTimeout(view.expiry)
    this.#sideViews.clear()
    this.#subagentParents.clear()
    this.#startingSideThreads.clear()
    this.#discardedSideThreads.clear()
    this.#activeTurns.clear()
    this.#activeTurnIds.clear()
    this.#serverOwnedUserTurns.clear()
    this.#suppressedUserItems.clear()
    this.#inFlightSubmissionIds.clear()
    this.#startingTurns.clear()
    for (const barrier of this.#turnStartBarriers.values()) barrier.release()
    this.#turnStartBarriers.clear()
    this.#pendingTurnStarts.clear()
    this.#acceptedTurnStarts.clear()
    for (const stop of this.#settlingStops.values()) {
      clearTimeout(stop.timer)
      stop.ended.end()
    }
    this.#settlingStops.clear()
    this.#reviewingDiffs.clear()
    this.#queuedTurns.clear()
    this.#emptyQueuedTurns.clear()
    this.#drainingQueues.clear()
    this.#heldQueues.clear()
    this.#refusedPrompts.clear()
    this.#resumingThreads.clear()
    this.#resumeGenerations.clear()
    this.#resumeCancels.clear()
    this.#inboxProjections.clear()
    this.#inboxProjectionsLoaded = false
    this.#staleInboxProjectionThreads.clear()
    this.#invalidateBackgroundSources()
    const failures = (await stopped).filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    )
    this.#snapshotsAhead = new AbortController()
    if (failures.length)
      throw new AggregateError(
        [...new Set(failures.map((result) => result.reason))],
        'Some app processes could not be stopped',
      )
  }

  #releaseCheckoutIfIdle(threadId: string): void {
    // An agent still ending a stopped turn may still write to the checkout.
    if (
      !this.isTurnRunning(threadId) &&
      !this.#stoppingSessions.has(threadId) &&
      !this.#settlingStops.has(threadId)
    ) {
      this.#endWritingBeside(threadId)
      this.#checkoutAccess.endTurn(threadId)
    }
  }

  /** A side chat's files count as its parent's until here: the parent is worked out again. */
  #forgetSideParent(threadId: string): void {
    this.#endWritingBeside(threadId)
    this.#sideParents.delete(threadId)
  }

  /**
   * A chat's turn changed a file. Its first one in the checkout it works in is news for the chats
   * that change files there too; a scratch file elsewhere is nobody else's business.
   */
  #noteChangedCheckout(threadId: string, file: string): void {
    if (this.#changedCheckout.has(threadId) || !this.#checkoutAccess.isWriting(threadId)) return
    const stored = this.#store.thread(threadId)
    if (!stored) return
    const folder = path.resolve(stored.worktreePath ?? resolveWorkspacePath(stored.projectPath))
    const changed = path.resolve(folder, file)
    // The folder may be one of several in its repository, or a link to where the files are.
    if (!isInFolder(folder, changed) && !isInFolder(canonicalCheckoutRoot(folder), changed)) return
    this.#changedCheckout.add(threadId)
    this.#noteWritingBeside([threadId, ...this.#checkoutAccess.writersBeside(threadId)])
  }

  /** A chat no longer changes files: its turn ended, its agent stopped, or the chat is gone. */
  #endWritingBeside(threadId: string): void {
    if (this.#changedCheckout.delete(threadId))
      this.#noteWritingBeside([threadId, ...this.#checkoutAccess.writersBeside(threadId)])
  }

  /**
   * Works out again which chats change files side by side, among the chats of one checkout. A
   * sub-agent's or side chat's files count as its parent chat's: a chat is never beside itself.
   */
  #noteWritingBeside(threadIds: readonly string[]): void {
    const chatOf = (threadId: string) => {
      let chat = this.#sideParents.get(threadId) ?? threadId
      // A sub-agent's own sub-agents belong to the same chat.
      for (let up = this.#subagentParents.get(chat); up; up = this.#subagentParents.get(chat))
        chat = up
      return chat
    }
    const writing = new Set(threadIds.filter((one) => this.#changedCheckout.has(one)).map(chatOf))
    for (const chat of new Set(threadIds.map(chatOf))) {
      const beside = writing.has(chat) ? [...writing].filter((other) => other !== chat) : []
      const was = this.#writingBeside.get(chat) ?? []
      if (beside.length === was.length && beside.every((other) => was.includes(other))) continue
      if (beside.length) this.#writingBeside.set(chat, beside)
      else this.#writingBeside.delete(chat)
      this.#chatRowChanged(chat)
    }
  }

  /** A start whose cleanup failed may leave its agent running; a later stop retries it. */
  #stopFailedStartup(
    owner: string,
    /** The folder it may still write to; none for one stopped before it got a prompt. */
    directory: string | undefined,
    error: StartupCleanupError,
  ): Promise<void> {
    this.#onLog(`[startup] agent cleanup failed: ${errorMessage(error.cleanupError)}`)
    if (directory !== undefined) this.#checkoutAccess.retainStopping(directory, owner)
    return this.#stopThreadProvider(owner, error.session as AgentSession)
  }

  #stopThreadProvider(threadId: string, session?: AgentSession): Promise<void> {
    if (session) this.#stoppingSessions.set(threadId, session)
    const existing = this.#runtimeStops.get(threadId)
    if (existing) return existing
    const stopping = this.#stoppingSessions.get(threadId)
    if (!stopping) {
      this.#releaseCheckoutIfIdle(threadId)
      return Promise.resolve()
    }
    const stopped = this.#disposeSession(stopping)
      .then(() => {
        if (this.#stoppingSessions.get(threadId) === stopping) {
          this.#stoppingSessions.delete(threadId)
          this.#releaseCheckoutIfIdle(threadId)
        }
      })
      .finally(() => {
        if (this.#runtimeStops.get(threadId) === stopped) this.#runtimeStops.delete(threadId)
      })
    this.#runtimeStops.set(threadId, stopped)
    return stopped
  }

  #disposeSession(session: AgentSession): Promise<void> {
    try {
      return Promise.resolve(session.dispose())
    } catch (error) {
      return Promise.reject(error)
    }
  }

  #get(threadId: string) {
    const entry = this.#threads.get(threadId)
    if (!entry) throw new Error(`no such thread: ${threadId}`)
    return entry
  }

  /** `turnOptions` are the model options of the turn that needs the runtime, if any. */
  /** Rejects every prompt waiting on a resume now, not once its resume has ended. */
  #cancelResumingPrompts(message: string): void {
    const waiting = [...this.#resumeCancels.values()].flat()
    this.#resumeCancels.clear()
    for (const cancel of waiting) cancel(new Error(message))
  }

  async #ensureThread(threadId: string, turnOptions: TurnOptions = {}): Promise<void> {
    // What this caller may still resume for; a later Stop, Stop all or shutdown cancels it.
    if (!this.#stoppingSessions.has(threadId) && this.#threads.has(threadId)) return
    return this.#runtimeGenerations.run(threadId, async (generation) => {
      const panicGeneration = this.#panicGeneration
      const disposeGeneration = this.#disposeGeneration
      // One frame for every wait, so callers that waited out a cancelled resume take
      // the next one in the order they came.
      let waited = false
      for (;;) {
        if (this.#stoppingSessions.has(threadId)) {
          await this.#stopThreadProvider(threadId)
          waited = true
        }
        // Whatever happened during a wait decides before anything resumes.
        if (waited) {
          // A resume now would attach the session the chat leaves. First, as the move
          // itself may have ended this caller's generation.
          if (this.#changingProvider.has(threadId))
            throw new Error(
              'This chat is moving to another provider. Send again once it has moved.',
            )
          if (
            panicGeneration !== this.#panicGeneration ||
            disposeGeneration !== this.#disposeGeneration
          )
            throw new Error('turn cancelled by panic stop or shutdown')
          if (generation.cancelled) throw new Error('turn cancelled while resuming')
        }
        if (this.#threads.has(threadId)) return
        const existing = this.#resumingThreads.get(threadId)
        if (!existing) {
          const pending = this.#resumeThread(threadId, turnOptions, generation).finally(() => {
            if (this.#resumingThreads.get(threadId) === pending) {
              this.#resumingThreads.delete(threadId)
              this.#resumeGenerations.delete(threadId)
            }
            this.#pruneIdleThreadRuntimes()
          })
          this.#resumingThreads.set(threadId, pending)
          this.#resumeGenerations.set(threadId, generation)
          return pending
        }
        if (this.#resumeGenerations.get(threadId) === generation) return existing
        // A Stop cancelled that resume. It winds down on its own; this one follows it.
        await existing.catch(() => undefined)
        waited = true
      }
    })
  }
  async #resumeThread(
    threadId: string,
    turnOptions: TurnOptions,
    generation: OperationGeneration,
  ): Promise<void> {
    const disposeGeneration = this.#disposeGeneration
    const panicGeneration = this.#panicGeneration
    const stored = this.#store.thread(threadId)
    if (!stored || stored.closedAt !== undefined) throw new Error(`no such thread: ${threadId}`)
    this.#assertCheckoutWhole(stored)

    // Its sessions live in its account's folder, so a chat resumes only there.
    const accountHome = threadAccountHome(this.#accounts, stored)
    const runtime = this.#runtimeFor(stored.provider, this.#onLog, accountHome)
    // A chat that moved and has sent nothing there yet left no conversation in
    // its new session. Some engines create theirs only at the first turn, so
    // there may be nothing to resume; a fresh session loses nothing.
    const fresh = this.#store.threadNeedsHandover(threadId)
    const resume = runtime.resume
    if (!fresh && !resume) {
      throw new Error(
        `${stored.provider} sessions cannot resume after ${PRODUCT_NAME} restarts yet`,
      )
    }
    const workspacePath = stored.worktreePath ?? resolveWorkspacePath(stored.projectPath)
    if (!stored.worktreePath) this.#assertFolderExists(workspacePath)
    const approval = this.#threadApprovals.get(threadId) ?? this.#store.threadApproval(threadId)
    const resumeState = this.#store.threadRuntimeState(threadId)
    const check = stored.ephemeral && this.#store.subagents.forThread(threadId)?.check === true
    const options: StartOptions = {
      // Opening without the turn's model options would make an engine that
      // applies them at launch (Claude effort) restart right after resuming.
      ...(turnOptions.model ? { model: turnOptions.model } : {}),
      ...(turnOptions.effort ? { effort: turnOptions.effort } : {}),
      ...(turnOptions.serviceTier ? { serviceTier: turnOptions.serviceTier } : {}),
      ...(stored.agent ? { agent: stored.agent } : {}),
      ...(approval ? { approval } : {}),
      cancel: generation.stop.signal,
      // Side chats never get the agent tools; sub-agents only those for sub-agents of their own,
      // and a check of a turn, held to reading, neither those nor the project's servers.
      ...(check
        ? { readOnly: true }
        : (
              stored.ownerThreadId !== undefined
                ? !this.#offersSubagentTools(stored.provider, this.#subagentLevel(threadId))
                : stored.ephemeral || !this.#offersAgentTools(stored.provider)
            )
          ? this.#mcpRuntimeOptions(
              stored.provider,
              stored.projectPath,
              stored.accountId,
              stored.ephemeral ? undefined : threadId,
            )
          : (
              await this.#agentToolsOptions(
                stored.provider,
                threadId,
                this.#mcpRuntimeOptions(
                  stored.provider,
                  stored.projectPath,
                  stored.accountId,
                  stored.ephemeral ? undefined : threadId,
                ),
                stored.ownerThreadId !== undefined,
              )
            ).options),
      ...this.#contextRuntimeOptions(stored.provider, stored.agent, stored.accountId),
    }
    const sessionStart = this.#sessionStart(stored.provider, undefined, {
      skills: !stored.ephemeral,
      threadId: stored.ephemeral ? undefined : threadId,
    })
    let freshSessionId: string | undefined
    // The provider has no saved conversation for this chat's session. With no turn ever
    // begun there is nothing to carry; otherwise (another account's folder, a moved file)
    // the conversation goes to the new session as a handover, and the transcript says so.
    let missingSession: { carried: boolean } | undefined
    const startFresh = () =>
      runtime.start(workspacePath, { ...options, ...sessionStart }).then((started) => {
        freshSessionId = started.thread.id
        return mapProviderSession(threadId, started)
      })
    const result = await (
      fresh || !resume
        ? startFresh()
        : resume(threadId, workspacePath, {
            ...options,
            ...(stored.providerSessionId ? { providerSessionId: stored.providerSessionId } : {}),
            ...(resumeState === undefined ? {} : { resumeState }),
            ...sessionStart,
          }).catch((error: unknown) => {
            if (!isProviderSessionMissing(error)) throw error
            missingSession = { carried: !this.#store.threadHasEndedTurn(threadId) }
            this.#onLog(
              `[resume] ${errorMessage(error)}; continuing in a new ${stored.provider} session${missingSession.carried ? '' : ' with the conversation so far'}`,
            )
            return startFresh()
          })
    ).catch((error: unknown) => {
      if (!(error instanceof StartupCleanupError)) throw error
      const folder = generation.cancelled ? undefined : workspacePath
      void this.#stopFailedStartup(threadId, folder, error).catch((stopError: unknown) =>
        this.#onLog(`[startup] agent still not stopped: ${errorMessage(stopError)}`),
      )
      throw error.startError
    })
    if (result.thread.id !== threadId) {
      this.#checkoutAccess.retainStopping(workspacePath, threadId)
      await this.#stopThreadProvider(threadId, result.session)
      throw new Error(`provider resumed unexpected thread ${result.thread.id}`)
    }
    // The thread may have been closed while the provider was resuming; a
    // late attach would leave a zombie agent process nobody can reach.
    const current = this.#store.thread(threadId)
    if (panicGeneration !== this.#panicGeneration) {
      this.#checkoutAccess.retainStopping(workspacePath, threadId)
      await this.#stopThreadProvider(threadId, result.session)
      throw new Error('turn cancelled by panic stop')
    }
    if (
      disposeGeneration !== this.#disposeGeneration ||
      !current ||
      current.closedAt !== undefined
    ) {
      this.#checkoutAccess.retainStopping(workspacePath, threadId)
      await this.#stopThreadProvider(threadId, result.session)
      throw new Error(`thread ${threadId} was closed while resuming`)
    }
    if (generation.cancelled) {
      // It never got the prompt and writes nothing, so its folder is free while it ends.
      await this.#stopThreadProvider(threadId, result.session)
      throw new Error('turn cancelled while resuming')
    }
    if (freshSessionId !== undefined) {
      // The session it replaces never ran a turn; it stays the chat's own.
      this.#store.moveThreadToProvider(threadId, {
        provider: stored.provider,
        ...(stored.agent ? { agent: stored.agent } : {}),
        ...(stored.accountId ? { accountId: stored.accountId } : {}),
        providerSessionId: freshSessionId,
        // A pending handover stays pending; a missing session with turns starts one.
        ...(missingSession?.carried ? { carried: true } : {}),
      })
    }
    this.#attachThread(
      onAccount(result.thread, stored.accountId),
      result.session,
      stored.projectPath,
      runtime.resume !== undefined,
    )
    if (missingSession && !missingSession.carried) {
      this.#record(threadId, {
        type: 'item.completed',
        item: {
          id: `notice-${crypto.randomUUID()}`,
          turnId: '',
          type: 'notice',
          status: 'completed',
          notice: {
            kind: 'provider',
            provider: stored.provider,
            ...(stored.agent ? { agent: stored.agent } : {}),
            ...(stored.accountId && stored.accountId !== DEFAULT_ACCOUNT_ID
              ? { accountId: stored.accountId }
              : {}),
            reason: 'session_missing',
          },
          createdAt: Date.now(),
        },
      })
    }
    // A resumed Side chat must rejoin its stream: the runtime routing maps
    // only cover threads created by this process, while the side-chat linkage
    // survives in the store across an orchestrator restart.
    if (stored.ownerThreadId !== undefined) {
      this.#subagentParents.set(threadId, stored.ownerThreadId)
    } else if (stored.ephemeral && stored.parentThreadId !== undefined) {
      this.#sideParents.set(threadId, stored.parentThreadId)
      if (!this.#sideThreads.has(stored.parentThreadId)) {
        this.#sideThreads.set(stored.parentThreadId, threadId)
      }
    }
    this.#markIdleRuntimeEligible(threadId)
  }

  #acceptTurnStart(threadId: string, turnId: string, pendingStart: PendingTurnStart): void {
    if (this.#pendingTurnStarts.get(threadId) !== pendingStart) return
    this.#pendingTurnStarts.delete(threadId)
    this.#activeTurnIds.set(threadId, turnId)
    this.#activeTurnStopsBefore.set(threadId, pendingStart.stopsBefore)
    const starts = this.#acceptedTurnStarts.get(threadId) ?? new Map<string, PendingTurnStart>()
    starts.set(turnId, pendingStart)
    this.#acceptedTurnStarts.set(threadId, starts)
    if (pendingStart.submission) {
      this.#recordUserSubmission(threadId, turnId, pendingStart.submission)
    }
    this.#sayMissingKeys(threadId, turnId)
  }

  #beginTurnStart(
    threadId: string,
    submission?: UserSubmission,
    plan?: PlanMode,
  ): PendingTurnStart {
    const sentAt = this.#resumedPromptSentAt.get(threadId)
    this.#resumedPromptSentAt.delete(threadId)
    // A prompt on its way since before a Stop counts from when it was sent.
    const tracked = this.#submissionStops.getStore()
    const pending = {
      acceptedAt: sentAt ?? Date.now(),
      ...(submission ? { submission } : {}),
      ...(plan ? { plan } : {}),
      stopsBefore:
        tracked?.threadId === threadId ? tracked.stopCount : (this.#stopCounts.get(threadId) ?? 0),
    }
    this.#pendingTurnStarts.set(threadId, pending)
    return pending
  }

  #forgetPendingTurnStart(threadId: string, pending: PendingTurnStart): void {
    if (this.#pendingTurnStarts.get(threadId) === pending) {
      this.#pendingTurnStarts.delete(threadId)
    }
  }

  #deleteAcceptedTurnStart(threadId: string, turnId: string): void {
    const starts = this.#acceptedTurnStarts.get(threadId)
    if (!starts) return
    starts.delete(turnId)
    if (starts.size === 0) this.#acceptedTurnStarts.delete(threadId)
  }

  async receivedSubmission(threadId: string, id: string): Promise<boolean> {
    // Include a send still loading history before it can reserve its id.
    await Promise.allSettled(this.#incomingSubmissions.get(threadId)?.keys() ?? [])
    return this.#submissionKnown(threadId, id)
  }

  #assertFreshSubmissionId(threadId: string, clientSubmissionId: string): void {
    if (this.#submissionKnown(threadId, clientSubmissionId))
      throw new Error(`clientSubmissionId "${clientSubmissionId}" was already used for this thread`)
  }

  #submissionKnown(threadId: string, clientSubmissionId: string): boolean {
    const pending = this.#pendingTurnStarts.get(threadId)?.submission?.id === clientSubmissionId
    let accepted = false
    for (const start of this.#acceptedTurnStarts.get(threadId)?.values() ?? []) {
      if (start.submission?.id !== clientSubmissionId) continue
      accepted = true
      break
    }
    const queued = this.#queueEntries(threadId).some(
      (turn) => turn.clientSubmissionId === clientSubmissionId,
    )
    const inFlight = this.#inFlightSubmissionIds.get(threadId)?.has(clientSubmissionId)
    return (
      pending ||
      accepted ||
      queued ||
      inFlight ||
      (clientSubmissionId.startsWith('local:') &&
        this.#store.removedPrompt(threadId, clientSubmissionId)) ||
      this.#store.hasQueuedSubmission(threadId, clientSubmissionId) ||
      this.#store.hasUserSubmission(threadId, clientSubmissionId)
    )
  }

  #handleSessionEvent(threadId: string, given: DomainEvent): void {
    let event = given
    // Every delta comes by here, so it costs one look at a size unless a title waits.
    if (this.#untilAnswered.size > 0 && saysSomething(event))
      for (const answered of this.#untilAnswered.get(threadId) ?? []) answered()
    this.#watchHandoverTurn(threadId, event)
    this.#watchMemoryTurn(threadId, event)
    // A further Browser step of a turn whose first Browser step the user allowed, on the same
    // site: answered here, without a card (browser-turn-grant.ts says what still asks).
    // A ping asks nobody: the question would call the person to ask whether they may be called.
    // Nor does remember: it keeps only the words the person just typed, and the chat says so.
    if (
      event.type === 'approval.requested' &&
      ((needsNoYes(event.request) && this.#browserGrants.first(threadId, event.request.id)) ||
        this.#browserGrants.covers(threadId, this.#activeTurnIds.get(threadId), event.request))
    ) {
      const id = event.request.id
      this.#grantedAsks.add(id)
      queueMicrotask(() => this.#threads.get(threadId)?.session.respondToApproval(id, 'approve'))
      return
    }
    if (event.type === 'approval.resolved' && this.#grantedAsks.delete(event.id)) return
    // Asked on a card after all: what settles it is recorded.
    if (event.type === 'approval.requested') this.#grantedAsks.delete(event.request.id)
    // With the chat's questions off the agent is told to decide for itself, without a card.
    if (event.type === 'user_input.requested' && this.#questions.asked(threadId, event.request))
      return
    if (event.type === 'user_input.resolved') {
      const letGo = this.#questions.resolved(threadId, event.id)
      if (letGo?.unseen) return
      if (letGo?.by === 'wait') event = { ...event, by: 'wait', waitedMinutes: letGo.waitedMinutes }
      else if (letGo) event = { ...event, by: 'off' }
    }
    // A card whose yes would allow the turn's further looking steps names that site, so the
    // chat can say so on the card (its last line; every reader of the ask skips it).
    const scope =
      event.type === 'approval.requested' ? this.#browserGrants.scope(event.request.id) : undefined
    if (scope && event.type === 'approval.requested') {
      event = {
        ...event,
        request: {
          ...event.request,
          reason: `${event.request.reason ?? ''}\n${BROWSER_TURN_SITE}${scope.site}`,
        },
      }
    }
    const suppressedUserItems = this.#suppressedUserItems.get(threadId)
    if (event.type === 'item.delta' && suppressedUserItems?.has(event.itemId)) return
    if (
      (event.type === 'item.started' || event.type === 'item.completed') &&
      event.item.type === 'message' &&
      event.item.role === 'user' &&
      (this.#serverOwnedUserTurns.has(userTurnKey(threadId, event.item.turnId)) ||
        this.#pendingTurnStarts.get(threadId)?.submission !== undefined ||
        this.#acceptedTurnStarts.get(threadId)?.get(event.item.turnId)?.submission !== undefined)
    ) {
      if (event.type === 'item.started') {
        const itemIds = suppressedUserItems ?? new Set<string>()
        itemIds.add(event.item.id)
        this.#suppressedUserItems.set(threadId, itemIds)
      } else {
        suppressedUserItems?.delete(event.item.id)
      }
      return
    }
    this.#record(threadId, event)
  }

  #trackOpenRequest(threadId: string, event: DomainEvent): void {
    const key =
      event.type === 'approval.requested'
        ? `approval:${event.request.id}`
        : event.type === 'user_input.requested'
          ? `input:${event.request.id}`
          : event.type === 'approval.resolved'
            ? `approval:${event.id}`
            : event.type === 'user_input.resolved'
              ? `input:${event.id}`
              : undefined
    if (key === undefined) return
    const open = this.#openRequests.get(threadId)
    if (event.type === 'approval.requested' || event.type === 'user_input.requested') {
      if (open) open.add(key)
      else this.#openRequests.set(threadId, new Set([key]))
      return
    }
    if (!open?.delete(key) || open.size > 0) return
    this.#openRequests.delete(threadId)
    // The idle window starts when the last answer is given, not when the turn ended.
    this.#touchThreadRuntime(threadId)
    this.#scheduleIdleRuntimePrune()
  }

  /** Drop per-project watch state when a project leaves the sidebar. */
  forgetProject(projectPath: string): void {
    const resolved = resolveWorkspacePath(projectPath)
    this.#projectGenerations.invalidate(resolved)
    void this.#terminals
      .closeThread(projectTerminalKey(projectPath))
      .catch((error) => this.#onLog(`[terminal] project close failed: ${errorMessage(error)}`))
    this.#controls.forgetProject(projectPath)
    for (const scope of this.#accountScopes.values()) scope.controls.forgetProject(projectPath)
  }

  // This map is the release-candidate LRU, not an index of every attached
  // thread. Adding fresh or non-resumable sessions makes each attach scan the
  // whole live thread set and turns a many-thread start into quadratic work.
  #markIdleRuntimeEligible(threadId: string): void {
    if (!this.#threads.get(threadId)?.resumable) {
      this.#idleRuntimeEligible.delete(threadId)
      this.#runtimeRecency.delete(threadId)
      return
    }
    this.#idleRuntimeEligible.add(threadId)
    this.#touchThreadRuntime(threadId)
  }

  #touchThreadRuntime(threadId: string): void {
    const entry = this.#threads.get(threadId)
    if (!entry?.resumable || !this.#idleRuntimeEligible.has(threadId)) {
      this.#runtimeRecency.delete(threadId)
      return
    }
    this.#runtimeRecency.delete(threadId)
    this.#runtimeRecency.set(threadId, performance.now())
  }

  async #withThreadRuntimeOperation<T>(
    threadId: string,
    operation: () => T | Promise<T>,
  ): Promise<T> {
    this.#runtimeOperationCounts.set(
      threadId,
      (this.#runtimeOperationCounts.get(threadId) ?? 0) + 1,
    )
    this.#touchThreadRuntime(threadId)
    try {
      return await operation()
    } finally {
      const remaining = (this.#runtimeOperationCounts.get(threadId) ?? 1) - 1
      if (remaining === 0) this.#runtimeOperationCounts.delete(threadId)
      else this.#runtimeOperationCounts.set(threadId, remaining)
      this.#pruneIdleThreadRuntimes()
    }
  }

  #canReleaseIdleRuntime(threadId: string, queuedThreadIds: ReadonlySet<string>): boolean {
    const entry = this.#threads.get(threadId)
    return Boolean(
      entry?.resumable &&
      this.#idleRuntimeEligible.has(threadId) &&
      !queuedThreadIds.has(threadId) &&
      !this.#sideParents.has(threadId) &&
      !this.#startingSideThreads.has(threadId) &&
      !this.#runtimeOperationCounts.has(threadId) &&
      !this.#mcpOAuthThreads.has(threadId) &&
      !this.#backgroundWorkThreads.has(threadId) &&
      !this.#subagents.isHoldingChild(threadId) &&
      !this.#openRequests.has(threadId) &&
      !this.#activeTurns.has(threadId) &&
      !this.#startingTurns.has(threadId) &&
      !this.#turnStartBarriers.has(threadId) &&
      !this.#pendingTurnStarts.has(threadId) &&
      !this.#acceptedTurnStarts.has(threadId) &&
      !this.#settlingStops.has(threadId) &&
      !this.#inFlightSubmissionIds.has(threadId) &&
      !this.#restoringThreads.has(threadId) &&
      !this.#reviewingDiffs.has(threadId) &&
      !this.#drainingQueues.has(threadId) &&
      !this.#resumingThreads.has(threadId),
    )
  }

  #releaseIdleRuntime(threadId: string): void {
    const entry = this.#threads.get(threadId)
    if (!entry) return
    const couldSteer = this.#canSteerQueue(threadId)
    this.#threads.delete(threadId)
    this.#notifySteerChange(threadId, couldSteer)
    this.#settleInterruptedLifecycles(threadId, true)
    this.#unindexThreadRuntime(threadId, entry)
    this.#runtimeRecency.delete(threadId)
    this.#idleRuntimeEligible.delete(threadId)
    this.#mcpStaleRuntimes.delete(threadId)
    this.#backgroundWorkThreads.delete(threadId)
    this.#subagents.childBackgroundWorkChanged(threadId, false, { ended: true })
    this.#noteBackground(threadId)
    this.#openRequests.delete(threadId)
    // The tracked stop path keeps a failed stop for shutdown to retry, and a
    // resume waits for it rather than starting a second process alongside.
    void this.#stopThreadProvider(threadId, entry.session).catch((error) =>
      this.#onLog(`Could not stop idle agent: ${errorMessage(error)}`),
    )
  }

  #clearIdleRuntimeTimer(): void {
    clearTimeout(this.#idleRuntimeTimer)
    this.#idleRuntimeTimer = undefined
    this.#idleRuntimeTimerExpiresAt = undefined
  }

  #hasIdleRuntimeReleaseBlockers(queuedThreadIds: ReadonlySet<string>): boolean {
    // Keep this conservative list in sync with #canReleaseIdleRuntime. A false
    // positive only uses the slower scan; a false negative could evict work.
    return (
      queuedThreadIds.size > 0 ||
      this.#sideParents.size > 0 ||
      this.#startingSideThreads.size > 0 ||
      this.#runtimeOperationCounts.size > 0 ||
      this.#mcpOAuthThreads.size > 0 ||
      this.#backgroundWorkThreads.size > 0 ||
      this.#openRequests.size > 0 ||
      this.#activeTurns.size > 0 ||
      this.#startingTurns.size > 0 ||
      this.#turnStartBarriers.size > 0 ||
      this.#pendingTurnStarts.size > 0 ||
      this.#acceptedTurnStarts.size > 0 ||
      this.#settlingStops.size > 0 ||
      this.#inFlightSubmissionIds.size > 0 ||
      this.#restoringThreads.size > 0 ||
      this.#reviewingDiffs.size > 0 ||
      this.#drainingQueues.size > 0 ||
      this.#resumingThreads.size > 0
    )
  }

  #scheduleIdleRuntimeExpiry(nextExpiresAt: number, now: number): void {
    // A timer that fires sooner is still safe. Keep it and recompute once at
    // that boundary instead of creating and cancelling a timer for every
    // completion in a many-thread event burst.
    if (
      this.#idleRuntimeTimer !== undefined &&
      this.#idleRuntimeTimerExpiresAt !== undefined &&
      this.#idleRuntimeTimerExpiresAt <= nextExpiresAt
    ) {
      return
    }
    this.#clearIdleRuntimeTimer()
    this.#idleRuntimeTimerExpiresAt = nextExpiresAt
    this.#idleRuntimeTimer = setTimeout(
      () => {
        this.#idleRuntimeTimer = undefined
        this.#idleRuntimeTimerExpiresAt = undefined
        this.#pruneIdleThreadRuntimesInBackground()
      },
      Math.max(1, nextExpiresAt - now),
    )
    this.#idleRuntimeTimer.unref?.()
  }

  #scheduleIdleRuntimePrune(): void {
    if (this.#idleRuntimePruneScheduled) return
    this.#idleRuntimePruneScheduled = true
    queueMicrotask(() => {
      if (!this.#idleRuntimePruneScheduled) return
      this.#idleRuntimePruneScheduled = false
      this.#pruneIdleThreadRuntimesInBackground()
    })
  }

  /** Timer and microtask callbacks have no caller to report to; a throw there would crash the server. */
  #pruneIdleThreadRuntimesInBackground(): void {
    try {
      this.#pruneIdleThreadRuntimes()
    } catch (error) {
      this.#onLog(`Could not release idle agents: ${errorMessage(error)}`)
      const now = performance.now()
      this.#scheduleIdleRuntimeExpiry(now + IDLE_RUNTIME_PRUNE_RETRY_MS, now)
    }
  }

  #pruneIdleThreadRuntimes(): void {
    this.#idleRuntimePruneScheduled = false
    if (this.#runtimeRecency.size === 0) {
      this.#clearIdleRuntimeTimer()
      return
    }
    const queuedThreadIds = this.#store.queuedThreadIds()
    for (const [threadId, session] of this.#mcpStaleRuntimes) {
      if (this.#threads.get(threadId)?.session !== session) {
        this.#mcpStaleRuntimes.delete(threadId)
      } else if (this.#canReleaseIdleRuntime(threadId, queuedThreadIds)) {
        this.#releaseIdleRuntime(threadId)
      }
    }
    const now = performance.now()

    // The normal idle state has no release blockers. Map insertion order is
    // the LRU order, so expiry and capacity pruning only need the oldest rows.
    // Avoid rebuilding and rescanning the retained candidate list for every
    // completion in a large burst.
    if (!this.#hasIdleRuntimeReleaseBlockers(queuedThreadIds)) {
      let oldest = this.#runtimeRecency.entries().next().value
      while (
        oldest &&
        (oldest[1] + this.#idleThreadRuntimeMs <= now ||
          this.#runtimeRecency.size > this.#maxIdleThreadRuntimes)
      ) {
        this.#releaseIdleRuntime(oldest[0])
        oldest = this.#runtimeRecency.entries().next().value
      }
      if (!oldest) {
        this.#clearIdleRuntimeTimer()
        return
      }
      this.#scheduleIdleRuntimeExpiry(oldest[1] + this.#idleThreadRuntimeMs, now)
      return
    }

    const retained: Array<{ threadId: string; expiresAt: number }> = []
    for (const [threadId, touchedAt] of this.#runtimeRecency) {
      if (!this.#canReleaseIdleRuntime(threadId, queuedThreadIds)) continue
      const expiresAt = touchedAt + this.#idleThreadRuntimeMs
      if (expiresAt <= now) this.#releaseIdleRuntime(threadId)
      else retained.push({ threadId, expiresAt })
    }

    const releaseCount = Math.max(0, retained.length - this.#maxIdleThreadRuntimes)
    for (let index = 0; index < releaseCount; index += 1) {
      this.#releaseIdleRuntime(retained[index]!.threadId)
    }

    let nextExpiresAt = Number.POSITIVE_INFINITY
    for (let index = releaseCount; index < retained.length; index += 1) {
      nextExpiresAt = Math.min(nextExpiresAt, retained[index]!.expiresAt)
    }
    if (!Number.isFinite(nextExpiresAt)) {
      this.#clearIdleRuntimeTimer()
      return
    }
    this.#scheduleIdleRuntimeExpiry(nextExpiresAt, now)
  }

  #indexThreadRuntime(threadId: string, entry: AttachedThreadRuntime): void {
    let projects = this.#runtimeThreadIdsByProject.get(entry.thread.provider)
    if (!projects) {
      projects = new Map()
      this.#runtimeThreadIdsByProject.set(entry.thread.provider, projects)
    }
    let threadIds = projects.get(entry.projectPath)
    if (!threadIds) {
      threadIds = new Set()
      projects.set(entry.projectPath, threadIds)
    }
    threadIds.add(threadId)
  }

  #unindexThreadRuntime(threadId: string, entry: AttachedThreadRuntime): void {
    const projects = this.#runtimeThreadIdsByProject.get(entry.thread.provider)
    const threadIds = projects?.get(entry.projectPath)
    if (!projects || !threadIds) return
    threadIds.delete(threadId)
    if (threadIds.size === 0) projects.delete(entry.projectPath)
    if (projects.size === 0) this.#runtimeThreadIdsByProject.delete(entry.thread.provider)
  }

  #attachThread(
    thread: Thread,
    session: AgentSession,
    projectPath: string,
    resumable: boolean,
    worktree?: Worktree,
  ): void {
    // A racing double-attach must not silently drop the previous session's
    // process — dispose it before overwriting.
    const couldSteer = this.#canSteerQueue(thread.id)
    const previous = this.#threads.get(thread.id)
    if (previous) {
      this.#threads.delete(thread.id)
      this.#settleInterruptedLifecycles(thread.id, true)
    }
    if (previous)
      void this.#disposeSession(previous.session).catch((error) =>
        this.#onLog(`Could not stop replaced agent: ${errorMessage(error)}`),
      )
    if (
      previous &&
      (previous.thread.provider !== thread.provider || previous.projectPath !== projectPath)
    ) {
      this.#unindexThreadRuntime(thread.id, previous)
    }
    const entry: AttachedThreadRuntime = {
      thread,
      session,
      projectPath,
      resumable: resumable && session.resumable !== false,
      replaceable: resumable,
      ...(worktree ? { worktree } : {}),
    }
    this.#threads.set(thread.id, entry)
    this.#indexThreadRuntime(thread.id, entry)
    this.#touchThreadRuntime(thread.id)
    this.#noteMissingKeys(thread)
    session.onMcpOAuth?.((result) => {
      if (this.#threads.get(thread.id)?.session !== session) return
      this.#onMcpOAuth(thread.provider, projectPath, result, this.#pushAccount(thread.accountId))
      this.#finishMcpOAuth(thread.id, result.loginId)
      // The project's other chats on its account still hold the connection from before the sign-in.
      if (result.success) {
        void this.#afterProviderMcpChange(thread.provider, projectPath, result.serverId, {
          exceptThreadId: thread.id,
          accountId: thread.accountId,
        })
      }
    })
    // A chat's usage and live limit windows are its account's.
    const accountControls = this.#threadScope(thread)?.controls
    session.onUsageChanged?.(() => {
      if (this.#threads.get(thread.id)?.session === session) {
        accountControls?.usageChanged(thread.provider)
      }
    })
    session.onLimitsUpdated?.((limits) => {
      if (this.#threads.get(thread.id)?.session === session) {
        accountControls?.applyLimitRows(thread.provider, limits)
      }
    })
    session.onMcpChanged?.(() => {
      if (this.#threads.get(thread.id)?.session === session && this.#store.thread(thread.id)) {
        this.#onMcpChanged(thread.provider, projectPath, this.#pushAccount(thread.accountId))
      }
    })
    session.onCommandsChanged?.(() => {
      if (this.#threads.get(thread.id)?.session === session && this.#store.thread(thread.id)) {
        this.#onCommandsChanged(thread.provider, projectPath)
      }
    })
    // A replaced session's background work and requests ended with its process.
    this.#backgroundWorkThreads.delete(thread.id)
    this.#noteBackground(thread.id)
    this.#openRequests.delete(thread.id)
    session.onBackgroundTasksChanged?.(() => {
      if (this.#threads.get(thread.id)?.session !== session || !this.#store.thread(thread.id))
        return
      this.#noteBackground(thread.id, session)
      this.#moveToPicked(thread.id)
    })
    // A final loss report also counts during dispose, after the runtime has been detached.
    const disposeGeneration = this.#disposeGeneration
    session.onBackgroundTaskEnded?.((end) => {
      // One that is over may be told of late, also by a session that was let go meanwhile.
      if (this.#disposeGeneration !== disposeGeneration) return
      const running = this.#runsTask(thread.id, end.id)
      if (running && this.#threads.get(thread.id)?.session !== session) return
      const more = this.#taskEnds.told(thread.id, end, running)
      if (more) this.#onBackgroundTasks(this.backgroundTasks(), [more])
    })
    session.onBackgroundTasksLost?.((tasks) => {
      if (
        !tasks.length ||
        this.#disposeGeneration !== disposeGeneration ||
        !this.#store.thread(thread.id)
      )
        return
      this.#background.lose(thread.id, tasks)
    })
    session.onBackgroundWorkChanged?.(() => {
      if (this.#threads.get(thread.id)?.session !== session) return
      if (session.hasBackgroundWork?.() === true) {
        this.#backgroundWorkThreads.add(thread.id)
        if (this.#reportsBackgroundWork(thread.id))
          this.#subagents.childBackgroundWorkChanged(thread.id, true)
        return
      }
      if (!this.#backgroundWorkThreads.delete(thread.id)) return
      this.#subagents.childBackgroundWorkChanged(thread.id, false)
      // The idle window starts when the work ends, not when the turn that started it did.
      this.#touchThreadRuntime(thread.id)
      this.#scheduleIdleRuntimePrune()
    })
    session.onDisconnected?.(() => {
      if (this.#threads.get(thread.id)?.session !== session || !this.#store.thread(thread.id)) {
        return
      }
      // A terminal event can claim the next queued prompt before disconnect
      // arrives. Return that unaccepted prompt before removing its runtime.
      this.#returnClaimedPrompt(thread.id)
      this.#flushDeltas(thread.id)
      const stopped = this.#disposeThreadRuntime(thread.id, 'disconnect')
      void this.#resumeQueuedAfterDisconnect(thread.id, stopped)
    })
    session.onProviderSessionId?.((providerSessionId) => {
      // A disposed provider may still flush its terminal frame. Only the
      // session currently attached to this TasteCode thread may rotate the
      // persisted resume identity.
      if (this.#threads.get(thread.id)?.session === session) {
        this.#store.setProviderSessionId(thread.id, providerSessionId)
        if (this.#isSideThread(thread.id)) this.#saveSideHistoryTombstone(thread, providerSessionId)
        else if (this.#subagentParents.has(thread.id))
          this.#saveSubagentHistoryRecord(thread, providerSessionId)
      }
    })
    session.onSignedOut?.(() => {
      if (this.#threads.get(thread.id)?.session === session) this.#signInRefused(thread.id)
    })
    session.onPing?.((message) => {
      // A sub-agent reports to the chat that started it.
      if (this.#threads.get(thread.id)?.session !== session || this.#subagentParents.has(thread.id))
        return
      if (pingWords(message))
        void this.#ping?.(thread.id, { message, why: 'ready' }).catch((error: unknown) =>
          this.#onLog(`[ping] ${errorMessage(error)}`),
        )
    })
    session.onModelSwitched?.((model) => {
      const stored = this.#store.thread(thread.id)
      if (this.#threads.get(thread.id)?.session !== session || !stored) return
      const listed = this.#listedModel(stored, model)
      if (listed) this.#onModelSwitched(thread.id, listed)
    })
    session.on('event', (event) => {
      if (this.#threads.get(thread.id)?.session === session && this.#store.thread(thread.id)) {
        if (event.type === 'turn.completed' && session.snapshot) {
          const state = session.snapshot()
          this.#unsavedEvents.run(thread.id, () =>
            this.#saved(() => this.#store.saveThreadRuntimeState(thread.id, state)),
          )
        }
        if (this.#settlingStopEvent(thread.id, event)) return
        this.#handleSessionEvent(thread.id, event)
      }
    })
    if (session.snapshot) this.#store.saveThreadRuntimeState(thread.id, session.snapshot())
    this.#notifySteerChange(thread.id, couldSteer)
    this.#pruneIdleThreadRuntimes()
  }

  async #resumeQueuedAfterDisconnect(
    threadId: string,
    stopped: Promise<void>,
    /** A held prompt the user picked to go first. */
    sendFirst?: string,
  ): Promise<void> {
    const panic = this.#panicGeneration
    const dispose = this.#disposeGeneration
    let stops: OperationGeneration | undefined
    try {
      await stopped
      if (
        panic !== this.#panicGeneration ||
        dispose !== this.#disposeGeneration ||
        this.#panicStopping ||
        !this.#hasQueuedTurns(threadId) ||
        // A Stop held them, so they wait for the user; no process is started for them.
        this.#heldQueues.has(threadId) ||
        !this.#store.thread(threadId) ||
        this.#store.thread(threadId)?.closedAt !== undefined ||
        // They go on where the chat moves to, and its agent must not come back here meanwhile.
        this.#moveToPicked(threadId) ||
        this.#changingProvider.has(threadId)
      )
        return
      await this.#resumeStops.run(threadId, async (generation) => {
        stops = generation
        await this.#ensureThread(threadId)
        if (panic === this.#panicGeneration && dispose === this.#disposeGeneration)
          await this.#drainQueue(threadId, sendFirst)
      })
    } catch (error) {
      if (panic !== this.#panicGeneration || dispose !== this.#disposeGeneration) return
      // A Stop ended the resume and held the queue; it waits for the user, or goes
      // behind the prompt they sent since, which already released the hold.
      if (this.#heldQueues.has(threadId)) return
      if (stops?.cancelled) return
      this.#reportQueueNotResumed(threadId, errorMessage(error))
    }
  }

  #reportQueueNotResumed(threadId: string, why: string): void {
    this.#onLog(`Could not resume queued prompts: ${why}`)
    if (this.#store.thread(threadId) && this.#hasQueuedTurns(threadId)) {
      this.#record(threadId, {
        type: 'thread.error',
        threadId,
        message: `Could not resume queued prompts: ${why}. They remain queued; retry or remove them.`,
      })
    }
  }
}
