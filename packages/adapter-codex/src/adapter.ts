import { EventEmitter } from 'node:events'
import path from 'node:path'
import type {
  Account,
  ApprovalDecision,
  ApprovalMode,
  ApprovalRequest,
  ApprovalReview,
  BackgroundTaskKind,
  BackgroundTaskOutcome,
  Capabilities,
  DomainEvent,
  Item,
  McpServer,
  McpServerConfig,
  McpStartupStatus,
  Model,
  ProviderContextSettings,
  Skill,
  SkillDiscoveryError,
  Thread,
  Usage,
  UserInputRequest,
} from '@harness/contracts'
import { UserInputRequestSchema, PRODUCT_NAME, isVoiceMessage } from '@harness/contracts'
import { patience, type Patience } from '@harness/proc/patience'
import { mapThreadItem, type CodexThreadItem } from './map-item.js'
import { codexLineage, orderCodexModels } from './model-order.js'
import {
  JsonRpcError,
  spawnCli,
  StdioJsonRpc,
  type JsonRpcRequestOptions,
  type JsonRpcResultParser,
  type JsonRpcValue,
  type ParsedJsonRpcRequestOptions,
  type ServerRequestHandler,
} from '@harness/proc'
import { z, ZodError } from 'zod'
import type { JsonValue } from './generated/serde_json/JsonValue.js'
import type { McpServerElicitationAction } from './generated/v2/McpServerElicitationAction.js'
import type { RequestId } from './generated/RequestId.js'
import { CODEX_ACCOUNT_HOME, codexAccountEnvironment } from './account-home.js'
import { codexTurnInput } from './attached-files.js'
import { CODEX_CAPABILITIES } from './capabilities.js'
import {
  codexCommandRequest,
  codexPromptCommand,
  describeGoalReply,
  GoalResponseSchema,
  ReviewStartResponseSchema,
  type CodexCommandRequest,
} from './commands.js'
import {
  configuredMcpInventory,
  type ConfiguredMcpServer,
  filterDisabledMcpServers,
  hasDisabledMcpOverride,
  mapMcpServerStatus,
  mapMcpStartupStatus,
  mcpShellEnvironmentConfig,
  prepareMcpConfig,
  withoutMcpKeys,
} from './mcp.js'
import { copyCodexThread } from './session-copy.js'
import { mapSkillList } from './skills.js'
import { CodexRetries } from './retries.js'
import { CodexSubagents } from './subagents.js'
import {
  AccountLoginCompletedNotificationSchema,
  AccountResponseSchema,
  ApprovalParamsSchema,
  BackgroundTerminalsListResponseSchema,
  CodexInitializeHomeSchema,
  CodexRateLimitResponseSchema,
  CodexRateLimitUpdateSchema,
  ConfiguredMcpServersSchema,
  ConfiguredServiceTierSchema,
  ConsumeRateLimitResetResponseSchema,
  CommandOutputDeltaNotificationSchema,
  ErrorNotificationSchema,
  GuardianReviewCompletedSchema,
  GuardianReviewStartedSchema,
  ItemCompletedNotificationSchema,
  ItemDeltaNotificationSchema,
  ItemStartedNotificationSchema,
  ListMcpServerStatusResponseSchema,
  LoginAccountResponseSchema,
  McpServerOauthLoginCompletedNotificationSchema,
  McpServerOauthLoginResponseSchema,
  McpServerStatusUpdatedNotificationSchema,
  McpToolApprovalParamsSchema,
  ModelListResponseSchema,
  PermissionsRequestApprovalParamsSchema,
  ReasoningSummaryPartAddedNotificationSchema,
  SkillsConfigWriteResponseSchema,
  SkillsListResponseSchema,
  ThreadResumeResponseSchema,
  ThreadStartResponseSchema,
  ThreadStartedNotificationSchema,
  ThreadTokenUsageUpdatedNotificationSchema,
  ToolRequestUserInputParamsSchema,
  TurnCompletedNotificationSchema,
  TurnDiffUpdatedNotificationSchema,
  TurnPlanUpdatedNotificationSchema,
  TurnStartedNotificationSchema,
  TurnStartResponseSchema,
  WarningNotificationSchema,
  type CodexResetOutcome,
  type ApprovalParams,
  type BackgroundTerminal,
  type ErrorNotification,
  type GuardianReviewAction,
  type GuardianReviewNotification,
  type McpToolApprovalParams,
  type RequestPermissionProfile,
  type PermissionsRequestApprovalParams,
  type ThreadTokenUsageUpdatedNotification,
  type ToolRequestUserInputParams,
  type WarningNotification,
} from './schemas.js'
import {
  codexLimitMemory,
  mapCodexRateLimits,
  type CodexLimitMemory,
  type CodexLimitSource,
  type ProviderLimit,
} from './limits.js'

export { CODEX_CAPABILITIES } from './capabilities.js'

/**
 * Tier 1 adapter: drives `codex app-server` over JSON-RPC.
 *
 * This is the richest integration any vendor offers, which is why it is the
 * first one built — designing the internal domain model against the best
 * available protocol keeps it from collapsing to a lowest common denominator.
 *
 * Note what this adapter does NOT do: it never reads `~/.codex/auth.json` or
 * any other credential. The binary authenticates itself. See rules/security.md.
 */

const CLIENT_NAME = 'tastecode'
/** JSON-RPC "invalid params". */
const INVALID_PARAMS = -32602
const CONTROL_READ_TIMEOUT_MS = 10_000
/**
 * How long each of the two processes a start may use has for its first answer. A process that
 * ends is noticed at once; this is only for one that hangs. A healthy one is slow too on a
 * computer whose processor is full, and stopping it for that means starting again from nothing,
 * so the second gets longer.
 */
const INITIALIZE_TIMEOUTS_MS = [90_000, 180_000]
/**
 * Reading the settings a chat or a turn starts with. Without them Codex may refuse the chat, or
 * the turn runs without the speed config.toml sets.
 */
const START_READ_TIMEOUT_MS = 60_000
/** Codex 0.164+ answers thread/resume this way when it has no saved rollout for the thread. */
const MISSING_ROLLOUT = /no rollout found for thread id/i
/** The error code the server reads on a resume whose saved session the provider cannot find. */
const PROVIDER_SESSION_MISSING = 'provider_session_missing'
/**
 * Codex lets one process write a thread at a time and refuses every other: "thread-store
 * conflict: thread … already has an active writer" in 0.163, "thread … already has an active
 * writer" in 0.172 (#2374, #2667). Each TasteCode chat runs in a Codex process of its own, and
 * one that is replaced has stopped before the chat resumes, so the other writer is Codex's own
 * app, CLI or IDE extension with the same chat open. The chat resumes once that one lets go.
 */
const ACTIVE_WRITER = /already has an active writer/i
export const CODEX_ACTIVE_WRITER_MESSAGE =
  'This chat is open in Codex somewhere else, such as the Codex app or CLI, and Codex lets only one place write to it at a time. Close it there or let its turn finish, then send again.'

/** The refusal in words the user can act on, keeping Codex's own as the cause; else `error`. */
function activeWriterError<Cause>(error: Cause): Cause | Error {
  if (!(error instanceof Error) || !ACTIVE_WRITER.test(error.message)) return error
  return new Error(CODEX_ACTIVE_WRITER_MESSAGE, { cause: error })
}

/**
 * Codex refuses to start with one "Error: <reason>" line on stderr and exit
 * code 1, such as 0.166's `CODEX_HOME points to "…", but that path does not
 * exist`; a bad flag gets clap's "error: <reason>". The exit alone only says
 * "Codex exited (code 1)", so the last such line goes with it.
 */
const START_REFUSAL = /^error:\s*(.+)$/i
const PROCESS_EXIT = /^Codex exited \(code /
/** How much of what Codex wrote to stderr before answering initialize is kept for that. */
const STARTUP_STDERR_CHARS = 8192

/** The exit alone, with nothing after the code. */
const BARE_PROCESS_EXIT = /^Codex exited \(code (-?\d+)\)$/

/**
 * A start that ended with the process gone says why Codex refused, keeping the exit as the
 * cause. Without a known refusal it carries the exit code as `startExitCode` and the last line
 * Codex wrote to stderr, if any, as `startExitDetail`, from which the server says the chat's
 * agent couldn't start, what it said and where to check it.
 */
function startError<Cause>(error: Cause, stderr: string): Cause | Error {
  if (!(error instanceof Error) || !PROCESS_EXIT.test(error.message)) return error
  let reason: string | undefined
  let last: string | undefined
  for (const raw of stderr.split(/\r?\n/)) {
    const line = raw.replace(ANSI, '').trim()
    if (line) last = line
    reason = START_REFUSAL.exec(line)?.[1] ?? reason
  }
  if (reason) return new Error(`${error.message}: ${reason}`, { cause: error })
  const code = BARE_PROCESS_EXIT.exec(error.message)?.[1]
  if (code === undefined) return error
  return Object.assign(error, {
    startExitCode: Number(code),
    ...(last ? { startExitDetail: last } : {}),
  })
}

/** Terminal colour and cursor codes, which a line shown in the window must not carry. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g

/**
 * How long a new thread may wait without a single frame from Codex.
 * thread/start answers only after Codex set the session up, which includes
 * starting the chat's MCP servers; those report progress while they start, and
 * any frame resets this window. Silence this long means the process is stuck, also
 * on a computer whose processor is full.
 */
const THREAD_START_IDLE_MS = 120_000
/** A thread start that keeps reporting progress still gives up here. */
const THREAD_START_LIMIT_MS = 600_000
/** How long a command whose request answers with nothing waits for its turn to start. */
const COMMAND_TURN_START_TIMEOUT_MS = 60_000
/** The id of the next turn a thread starts; undefined when none started in time. */
type TurnStartWait = { turnId: Promise<string | undefined>; cancel: () => void }
const ServerRequestResolvedSchema = z.object({
  threadId: z.string(),
  requestId: z.union([z.number(), z.string()]),
})
const ServerRequestContextSchema = z.object({
  threadId: z.string().optional(),
  turnId: z.string().optional(),
})

const IGNORABLE_NOTIFICATIONS = new Set([
  'remoteControl/status/changed',
  'thread/status/changed',
  // Account state is read on demand through account/read, and sign-in results
  // already arrive as account/login/completed.
  'account/updated',
  // The app-server writes the same warning to stderr, which is already
  // forwarded to the log; mapping this too would print every warning twice.
  'configWarning',
  // Experimental, and not guaranteed to add up to the plan item that completes it.
  'item/plan/delta',
])

/** Provider state TasteCode either does not expose or already derives from shared events. */
export function isIgnorableCodexNotification(method: string): boolean {
  return IGNORABLE_NOTIFICATIONS.has(method)
}

/**
 * Notifications that name a thread but are not part of its chat. A subagent's
 * request must still resolve, and MCP state can arrive before thread/start
 * answers, so these pass for every thread on the connection.
 */
const CONNECTION_NOTIFICATIONS = new Set([
  'serverRequest/resolved',
  'warning',
  'mcpServer/startupStatus/updated',
  'mcpServer/oauthLogin/completed',
])

/** thread/start got no answer in time; the message says how long and why, for the log. */
class CodexThreadStartStall extends Error {}

/** What the user reads when a new chat could not open; never the raw method name. */
export function codexThreadStartStalledMessage(
  restarted: boolean,
  startingMcpServers: readonly string[],
): string {
  return [
    restarted
      ? 'Codex did not finish starting this chat, even after one restart.'
      : 'Codex did not finish starting this chat.',
    ...(startingMcpServers.length
      ? [`MCP servers still starting: ${startingMcpServers.join(', ')}.`]
      : []),
    'Try sending again.',
  ].join(' ')
}

/** The thread a notification reports on; one property read, since deltas pass here too. */
function notificationThreadId(params: JsonRpcValue | undefined): string | undefined {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return undefined
  const threadId = params['threadId']
  return typeof threadId === 'string' ? threadId : undefined
}

export function formatCodexWarning(notification: WarningNotification): string {
  return `Codex warning: ${notification.message}`
}

export function mapCodexError(notification: ErrorNotification): DomainEvent | undefined {
  if (notification.willRetry) return undefined
  return {
    type: 'thread.error',
    threadId: notification.threadId,
    message:
      requestTooLargeMessage(notification.error.message) ??
      (ACTIVE_WRITER.test(notification.error.message)
        ? CODEX_ACTIVE_WRITER_MESSAGE
        : notification.error.message),
  }
}

/**
 * Codex sends the whole chat, every image included, with each request, and the API refuses a
 * body over its limit with raw JSON (#2240). The shape is from a user's report, not a capture.
 */
function requestTooLargeMessage(message: string): string | undefined {
  const limit = /Encoded request body exceeds (\d+) bytes/u.exec(message)?.[1]
  if (!limit) return undefined
  const megabytes = Math.round(Number(limit) / (1024 * 1024))
  return `This chat is too large for Codex to send: one request would pass its ${megabytes} MB limit, usually because of the images the chat holds. Continue in a new chat.`
}

export function mapCodexUsage(
  notification: ThreadTokenUsageUpdatedNotification,
  model?: string,
): Usage {
  const total = notification.tokenUsage.total
  // Codex's total is cumulative spend; its last counter is context occupancy.
  // Usage cannot carry both numerators, so exposing the window beside total
  // would render an impossible context percentage after a few turns.
  return {
    ...(model ? { model } : {}),
    inputTokens: total.inputTokens,
    cachedInputTokens: total.cachedInputTokens,
    outputTokens: total.outputTokens,
    reasoningTokens: total.reasoningOutputTokens,
    totalTokens: total.totalTokens,
    cumulative: true,
    inputIncludesCached: true,
  }
}

/**
 * How full the context window is after the last request, as a reading of its
 * own. Codex's `last` counter is that occupancy. The reading carries no
 * accounting counters, the shape ACP's context reports have, so session totals
 * never count it. Nothing is reported while Codex does not know the window.
 */
export function mapCodexContextUsage(
  notification: ThreadTokenUsageUpdatedNotification,
  model?: string,
): Usage | undefined {
  const window = notification.tokenUsage.modelContextWindow
  const tokens = notification.tokenUsage.last.totalTokens
  if (!window || window <= 0 || tokens <= 0) return undefined
  return {
    ...(model ? { model } : {}),
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: tokens,
    contextWindow: window,
  }
}

/** Command output arrives base64-encoded because it is raw bytes, not text. */
function decodeBase64(value: string): string {
  try {
    return Buffer.from(value, 'base64').toString('utf8')
  } catch {
    return ''
  }
}

type BackgroundRow = { id: string; description: string; kind?: BackgroundTaskKind }
type TrackedCommand = {
  threadId: string
  turnId: string
  itemId: string
  processId?: string
  command: string
}

const TERMINAL_GONE = /not found|no such|already (?:exited|terminated|closed)|unknown process/i

/** How a command ended, by its completed item: the code decides, else Codex's own status. */
function commandEnd(
  id: string,
  item: { status?: string | undefined; exitCode: number | null; aggregatedOutput: string | null },
): CodexAdapterEvents['backgroundTaskEnded'][0] {
  const { status, exitCode, aggregatedOutput } = item
  const failed = exitCode === null ? status === 'failed' : exitCode !== 0
  return {
    id,
    ...(failed
      ? { how: 'failed' as const }
      : exitCode === 0 || status === 'completed'
        ? { how: 'done' as const }
        : {}),
    ...(exitCode === null ? {} : { exitCode }),
    ...(aggregatedOutput ? { output: aggregatedOutput } : {}),
  }
}

function commandDescription(command: string): string {
  return command.trim() || 'Background command'
}

function sameRows(a: readonly BackgroundRow[], b: readonly BackgroundRow[]): boolean {
  return (
    a.length === b.length &&
    a.every((row, index) => row.id === b[index]!.id && row.description === b[index]!.description)
  )
}

export type StartOptions = {
  instructions?: string | undefined
  model?: string | undefined
  serviceTier?: string | undefined
  effort?: string | undefined
  approval?: ApprovalMode | undefined
  ephemeral?: boolean | undefined
  context?: ProviderContextSettings | undefined
}

/**
 * Codex takes both settings as config overrides, and counts the compaction
 * point in tokens rather than as a share of the window.
 */
export function codexContextConfig(context: ProviderContextSettings | undefined) {
  if (!context) return {}
  const window = context.window ?? CODEX_CAPABILITIES.context!.windows[0]!
  return {
    ...(context.window !== undefined ? { model_context_window: context.window } : {}),
    ...(typeof context.compactAt === 'number'
      ? { model_auto_compact_token_limit: Math.round((window * context.compactAt) / 100) }
      : {}),
  }
}

export type TurnOptions = Pick<StartOptions, 'model' | 'serviceTier' | 'effort'> & {
  /** The turn only plans, in Codex's Plan collaboration mode and a read-only sandbox. */
  plan?: boolean | undefined
}
type Spawn = typeof spawnCli

/** Codex's workspace-write sandbox as TasteCode asks for it. */
const WORKSPACE_WRITE = {
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
}
const READ_ONLY = { type: 'readOnly', networkAccess: false }

/**
 * The sandbox a turn runs in. A plan turn reads only: Codex's Plan mode tells the model not
 * to change anything but leaves the sandbox as it was (0.166), so the adapter closes it.
 */
function turnSandbox(mode: ApprovalMode, plan: boolean) {
  if (plan || mode === 'ask') return READ_ONLY
  return mode === 'full' ? { type: 'dangerFullAccess' } : WORKSPACE_WRITE
}

export interface CodexRpc {
  onStderr(handler: (text: string) => void): void
  onNotification(handler: (method: string, params: JsonRpcValue | undefined) => void): void
  onServerRequest(handler: ServerRequestHandler): void
  request(
    method: string,
    params?: unknown,
    options?: JsonRpcRequestOptions,
  ): Promise<JsonRpcValue | undefined>
  request<Result>(
    method: string,
    params: unknown,
    options: ParsedJsonRpcRequestOptions<Result>,
  ): Promise<Result>
  notify(method: string, params?: unknown): void
  dispose(): void | Promise<void>
}

export type { CodexLimitSource, ProviderLimit } from './limits.js'

/**
 * Our four user-facing modes onto Codex's approval policy and sandbox.
 *
 * `full` is genuinely dangerous, which is why the UI never makes it the quiet
 * default and never remembers it silently across sessions.
 */
export const CODEX_APPROVAL = {
  ask: { approvalPolicy: 'untrusted', sandbox: 'read-only', approvalsReviewer: 'user' },
  auto: { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'user' },
  'auto-review': {
    approvalPolicy: 'on-request',
    sandbox: 'workspace-write',
    approvalsReviewer: 'auto_review',
  },
  full: { approvalPolicy: 'never', sandbox: 'danger-full-access', approvalsReviewer: 'user' },
} satisfies Record<
  ApprovalMode,
  { approvalPolicy: string; sandbox: string; approvalsReviewer: 'user' | 'auto_review' }
>

const REVIEW_STATUS = {
  inProgress: 'in_progress',
  approved: 'approved',
  denied: 'denied',
  timedOut: 'timed_out',
  aborted: 'aborted',
} satisfies Record<GuardianReviewNotification['review']['status'], ApprovalReview['status']>

/** Codex sends blank strings rather than omitting text, so blank counts as missing. */
function presentText(text: string): string | undefined {
  return text.trim() ? text : undefined
}

/**
 * Codex's wire schema allows blank text and any timeout; the shared contract
 * does not, and every consumer drops a request that fails it. Blank text is
 * filled from its neighbour, unlabelled options are dropped, and a timeout
 * the contract cannot carry is left out. Ids are answer keys Codex matches,
 * so they are never invented; the caller rejects what still does not fit.
 */
export function mapUserInputRequest(params: ToolRequestUserInputParams): UserInputRequest {
  const autoResolutionMs = UserInputRequestSchema.shape.autoResolutionMs.safeParse(
    params.autoResolutionMs,
  )
  return {
    id: params.itemId,
    turnId: params.turnId,
    questions: params.questions.map((question) => {
      const header = presentText(question.header)
      const text = presentText(question.question)
      return {
        id: question.id,
        header: header ?? text ?? '',
        question: text ?? header ?? '',
        allowOther: question.isOther,
        secret: question.isSecret,
        options:
          question.options?.flatMap(({ label, description }) =>
            presentText(label) ? [{ label, description: presentText(description) ?? label }] : [],
          ) ?? null,
      }
    }),
    autoResolutionMs: autoResolutionMs.success ? autoResolutionMs.data : null,
    createdAt: Date.now(),
  }
}

function describeApprovalReviewAction(action: GuardianReviewAction): string {
  switch (action.type) {
    case 'command':
      return `Run ${action.command}`
    case 'execve':
      return `Run ${[action.program, ...action.argv].join(' ')}`
    case 'applyPatch':
      return action.files.length === 1
        ? `Edit ${action.files[0]}`
        : `Edit ${action.files.length} files`
    case 'networkAccess':
      return `Connect to ${action.target}`
    case 'mcpToolCall':
      return `Use ${action.toolTitle ?? `${action.server}.${action.toolName}`}`
    case 'requestPermissions':
      return action.reason
        ? `Request extra permissions: ${action.reason}`
        : 'Request extra permissions'
  }
}

export function mapAutoApprovalReview(params: GuardianReviewNotification): ApprovalReview {
  const completedAt = 'completedAtMs' in params ? params.completedAtMs : undefined
  return {
    id: params.reviewId,
    turnId: params.turnId,
    status: REVIEW_STATUS[params.review.status],
    description: describeApprovalReviewAction(params.action),
    ...(params.review.rationale ? { rationale: params.review.rationale } : {}),
    ...(params.review.riskLevel ? { riskLevel: params.review.riskLevel } : {}),
    startedAt: params.startedAtMs,
    ...(completedAt
      ? {
          completedAt: completedAt,
        }
      : {}),
  }
}

/** The vendor's plan ids are not display strings. */
function planLabel(plan: string): string {
  return PLAN_LABELS.find(([id]) => id === plan)?.[1] ?? 'Signed in'
}

const PLAN_LABELS = [
  ['free', 'Free'],
  ['go', 'Go'],
  ['plus', 'Plus'],
  ['pro', 'Pro x20'],
  ['prolite', 'Pro x5'],
  ['team', 'Team'],
  ['business', 'Business'],
  ['enterprise', 'Enterprise'],
  ['edu', 'Edu'],
] as const

/** Which server requests are approval prompts, and what they are about. */
const APPROVAL_KIND = new Map<string, ApprovalRequest['kind']>([
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'file_change'],
  ['item/permissions/requestApproval', 'permissions'],
  ['execCommandApproval', 'command'],
  ['applyPatchApproval', 'file_change'],
])

/**
 * Our four answers onto Codex's per-kind decision vocabulary.
 *
 * `abort` maps to cancel, which stops the turn rather than just this step —
 * "no, and stop" is a different intent from "not this one".
 */
const DECISION = {
  command: {
    approve: 'accept',
    'approve-session': 'acceptForSession',
    deny: 'decline',
    abort: 'cancel',
  },
  file_change: {
    approve: 'accept',
    'approve-session': 'acceptForSession',
    deny: 'decline',
    abort: 'cancel',
  },
  permissions: {
    approve: 'accept',
    'approve-session': 'acceptForSession',
    deny: 'decline',
    abort: 'cancel',
  },
} satisfies Record<ApprovalRequest['kind'], Record<ApprovalDecision, string>>

export function mapApprovalResponse(
  kind: ApprovalRequest['kind'],
  decision: ApprovalDecision,
  requested?: RequestPermissionProfile,
): CodexApprovalResponse {
  if (kind !== 'permissions') {
    return { decision: DECISION[kind][decision] }
  }
  const permissions: Record<string, JsonRpcValue> = {}
  if (decision === 'approve' || decision === 'approve-session') {
    if (requested?.network) permissions['network'] = { enabled: requested.network.enabled }
    if (requested?.fileSystem) {
      const fileSystem = {
        read: requested.fileSystem.read,
        write: requested.fileSystem.write,
        ...(requested.fileSystem.globScanMaxDepth === undefined
          ? {}
          : { globScanMaxDepth: requested.fileSystem.globScanMaxDepth }),
        ...(requested.fileSystem.entries === undefined
          ? {}
          : { entries: requested.fileSystem.entries }),
      }
      permissions['fileSystem'] = fileSystem
    }
  }
  return {
    permissions,
    scope: decision === 'approve-session' ? 'session' : 'turn',
  }
}

type CodexApprovalResponse =
  | { decision: string }
  | {
      permissions: Record<string, JsonRpcValue>
      scope: 'session' | 'turn'
    }

/**
 * MCP tool approvals are elicitations, answered with an action. `cancel` only
 * skips the tool in Codex, so aborting also interrupts the turn.
 */
const MCP_TOOL_ACTION = {
  approve: 'accept',
  'approve-session': 'accept',
  deny: 'decline',
  abort: 'cancel',
} satisfies Record<ApprovalDecision, McpServerElicitationAction>

export function mapMcpToolApprovalResponse(
  decision: ApprovalDecision,
  rememberForSession: boolean,
) {
  return {
    action: MCP_TOOL_ACTION[decision],
    content: null,
    _meta: decision === 'approve-session' && rememberForSession ? { persist: 'session' } : null,
  }
}

export function mapMcpToolApprovalRequest(params: McpToolApprovalParams): ApprovalRequest {
  const toolParams = params._meta.tool_params
  const shownParams =
    toolParams === undefined || toolParams === null || JSON.stringify(toolParams) === '{}'
      ? ''
      : `\n${JSON.stringify(toolParams, null, 2)}`
  // The ask names its call as the call's own row does (`server.tool`, its arguments as a JSON
  // line; the convention the Claude Code adapter's asks follow), so the card reads like that
  // row ("Open a page in the Browser · site") instead of an extra-access request with the
  // tool's description. Codex names the tool only inside its message (0.162.1).
  const tool = /\brun tool "([^"]+)"/.exec(params.message)?.[1]
  const description = params._meta.tool_description ?? undefined
  const reason =
    params.serverName && tool
      ? [`${params.serverName}.${tool}`, description, JSON.stringify(toolParams ?? {})]
          .filter(Boolean)
          .join('\n')
      : description
  return {
    id: crypto.randomUUID(),
    kind: 'permissions',
    ...(reason ? { reason } : {}),
    command: `${params.message}${shownParams}`,
    createdAt: Date.now(),
  }
}

type PendingApproval = {
  kind: ApprovalRequest['kind']
  respond: (result: JsonRpcValue) => void
  rpcId?: RequestId | undefined
  permissions?: RequestPermissionProfile
  threadId?: string
  turnId?: string
  /** Present when Codex asked through an MCP elicitation. */
  mcpTool?: { rememberForSession: boolean }
}

function approvalReply(pending: PendingApproval, decision: ApprovalDecision): JsonRpcValue {
  if (pending.mcpTool) {
    return mapMcpToolApprovalResponse(decision, pending.mcpTool.rememberForSession)
  }
  return mapApprovalResponse(pending.kind, decision, pending.permissions)
}

type ParsedApprovalRequest =
  | { kind: 'permissions'; params: PermissionsRequestApprovalParams }
  | { kind: 'command' | 'file_change'; params: ApprovalParams }

/**
 * The model's reason for more access, never readable as a tool call: a card shows an ask whose
 * first line is a tool's name alone as that call, and not the access asked for.
 */
function ownWords(reason: string): string {
  return /^\s*[\w.:-]+\s*(?:\n|$)/.test(reason) ? `Reason: ${reason.trim()}` : reason
}

export function mapApprovalRequest(input: ParsedApprovalRequest): ApprovalRequest {
  const { kind, params } = input
  if (kind === 'permissions') {
    return {
      id: params.itemId,
      kind,
      ...(params.reason ? { reason: ownWords(params.reason) } : {}),
      command: `Requested access:\n${JSON.stringify(params.permissions, null, 2)}`,
      cwd: params.cwd,
      createdAt: Date.now(),
    }
  }

  // A host to reach is more access, not a command: nothing runs by allowing it.
  const network = params.networkApprovalContext
  const reason = [
    ...(network ? [`Connect to ${network.host} (${network.protocol})`] : []),
    ...(params.reason ? [params.reason] : []),
  ].join('\n')
  return {
    id:
      ('approvalId' in params ? params.approvalId : undefined) ??
      params.itemId ??
      crypto.randomUUID(),
    kind: network ? 'permissions' : kind,
    ...(reason ? { reason } : {}),
    ...(params.command ? { command: params.command } : {}),
    ...(params.cwd ? { cwd: String(params.cwd) } : {}),
    ...(params.grantRoot ? { path: params.grantRoot } : {}),
    createdAt: Date.now(),
  }
}

export function permissionInterruptParams(threadId: string, turnId: string) {
  return { threadId, turnId }
}

export type CodexAdapterEvents = {
  event: [DomainEvent]
  log: [string]
  /** Emitted when the browser half of an OAuth flow finishes. */
  login: [{ loginId: string | null; success: boolean; error: string | null }]
  mcpOAuth: [{ serverId: string; loginId: string; success: boolean; error: string | null }]
  mcpChanged: [{ threadId?: string }]
  skillsChanged: []
  /** Provider-owned subscription usage changed; consumers should refetch. */
  usageChanged: []
  /** Plan-limit windows a rolling update reported, by stable row id. */
  limitsUpdated: [ProviderLimit[]]
  /** Background commands or subagents started, finished, or changed. */
  backgroundTasksChanged: []
  /** How a background command ended, in Codex's words for its item. */
  backgroundTaskEnded: [
    { id: string; how?: BackgroundTaskOutcome; exitCode?: number; output?: string },
  ]
  /** Whether this process has background work keeping it alive changed. */
  backgroundWorkChanged: []
  /** Background tasks that were still running when this process ended. */
  backgroundTasksLost: [readonly string[]]
  /** Unexpected transport loss, after pending cards and active turns are settled. */
  disconnected: []
  /** Emitted when a turn ends on an unauthorized/expired sign-in error. */
  signedOut: []
}

export class CodexAdapter extends EventEmitter<CodexAdapterEvents> {
  #processStop: Promise<void> = Promise.resolve()
  readonly #spawn: Spawn
  readonly #liveLimits: boolean
  readonly #limitMemory: CodexLimitMemory
  /** The home `initialize` reported; it keys the newest limit read across processes. */
  #codexHome = ''
  /** The Codex release this process runs, from its initialize answer; undefined when unread. */
  #codexVersion: readonly number[] | undefined
  #rpc: CodexRpc | undefined
  /** The newest process, kept after dispose so a stop that failed can be retried. */
  #lastRpc: CodexRpc | undefined
  #started = false
  #restartNeeded = false
  #starting: Promise<void> | undefined
  #startupGeneration = 0
  /** The silence each thread that is starting now is allowed; every frame starts it over. */
  readonly #threadStartSilences = new Set<Patience>()
  #mcpStartup = new Map<string, McpStartupStatus>()
  #mcpInventory = new Map<string, McpServer[]>()
  /** Resolves true once the status list landed, false when it failed or was replaced. */
  #mcpInventoryLoads = new Map<string, Promise<boolean>>()
  /** Configured server names, read once per status load. */
  #mcpConfigured = new Map<string, Promise<ConfiguredMcpServer[]>>()
  #threadModels = new Map<string, string>()
  /** The models that hear a recording, as Codex last listed them. Undefined: not listed yet. */
  #hearing: Set<string> | undefined
  /** Threads whose last turn ran in Plan mode: their next turn sets the default mode back. */
  #planThreads = new Set<string>()
  /**
   * The service tier Codex runs a thread on, by thread id. Codex keeps a turn's tier for the
   * turns after it and saves it with the thread, so a turn without one has to take it back.
   */
  #threadTiers = new Map<string, string>()
  /**
   * Threads this adapter started or resumed. Codex 0.163 streams the threads
   * its subagents run in over the same connection; their turns, items and
   * usage are not this chat's.
   */
  readonly #ownThreads = new Set<string>()
  readonly #subagents = new CodexSubagents(
    (event) => this.emit('event', event),
    () => this.#syncBackgroundState(),
  )
  readonly #retries = new CodexRetries((event) => this.emit('event', event))
  #activeTurns = new Map<string, string>()
  /** Open command executions owned by each turn, so Stop terminates only the stopped turn's. */
  readonly #turnCommands = new Map<string, Map<string, TrackedCommand>>()
  /** Commands that outlived their turn (or survived Stop), keyed by itemId. */
  readonly #backgroundTerminals = new Map<string, TrackedCommand>()
  /** Turns whose interrupt request and terminal cleanup are currently in flight. */
  readonly #interruptingTurns = new Set<string>()
  /** Turns explicitly interrupted, so late-arriving commands before turn/completed are cleaned up. */
  readonly #interruptedTurns = new Set<string>()
  /** Items already terminated via Stop or stopBackgroundTask, ignored by stale list replies. */
  readonly #terminatedItems = new Set<string>()
  #backgroundTaskRows: BackgroundRow[] = []
  /** Every command that was in those rows and whose item Codex has not completed yet. */
  readonly #unendedTasks = new Set<string>()
  #backgroundAgentRows: BackgroundRow[] = []
  #hadBackgroundWork = false
  /**
   * Items a turn started and Codex has not completed, by turn id. Codex 0.163 keeps a
   * command in progress for as long as its process runs, so a server the agent starts
   * (`npm run start`) stays in progress after the turn ends and completes minutes later,
   * when the process exits.
   */
  readonly #openItems = new Map<string, Map<string, Item>>()
  /**
   * Review turns whose reviewer is at work. Codex 0.166 sends the reviewer's prompt and
   * starts each reviewer message under the review turn, but never streams or completes
   * those; the review follows as exitedReviewMode and a message of its own
   * (fixtures/review-codex-0.166.jsonl).
   */
  readonly #reviewingTurns = new Set<string>()
  #pendingTurnCompletions = new Set<Set<string>>()
  /** A command waiting to learn the id of the turn its request started. */
  #turnStartWaiters = new Map<string, (turnId: string | undefined) => void>()
  #sessionThread: { id: string; workspacePath: string } | undefined
  /** See `savedThrough`. */
  #savedThrough: string | undefined
  readonly #saveWaitMs: number | undefined
  #mcpServers: Record<string, JsonValue>
  #mcpEnvironment: NodeJS.ProcessEnv
  readonly #accountEnvironment: NodeJS.ProcessEnv
  /** The Codex home this process runs in, where its threads are saved. */
  readonly #home: string
  #mcpShellConfig: Record<string, JsonValue>
  #mcpLogins = new Map<string, string>()
  /**
   * Approvals waiting on an answer, keyed by our id. Holds the JSON-RPC
   * responder because Codex is blocked on that specific request id.
   */
  #approvals = new Map<string, PendingApproval>()
  #threadApprovals = new Map<string, ApprovalMode>()
  #userInputs = new Map<
    string,
    {
      respond: (result: JsonRpcValue) => void
      rpcId?: RequestId | undefined
      threadId: string
      turnId: string
    }
  >()

  constructor(
    options: {
      mcpServers?: McpServerConfig[]
      mcpCredentials?: Record<string, string>
      spawn?: Spawn
      /**
       * False when this process may run on an account other than the default
       * one, such as a custom harness; its rolling limit updates then only
       * signal a usage change, as before.
       */
      liveLimits?: boolean
      limitMemory?: CodexLimitMemory
      /**
       * The config folder of the account this process runs as. Its sessions,
       * models, sign-in and limits are that account's. Absent: the default one.
       */
      accountHome?: string | undefined
      /** How long `forkThread` waits for the end of the conversation to be saved. */
      saveWaitMs?: number
    } = {},
  ) {
    super()
    this.#spawn = options.spawn ?? spawnCli
    this.#liveLimits = options.liveLimits ?? true
    this.#limitMemory = options.limitMemory ?? codexLimitMemory
    const prepared = prepareMcpConfig(options.mcpServers ?? [], options.mcpCredentials ?? {})
    this.#mcpServers = prepared.servers
    this.#mcpEnvironment = prepared.environment
    this.#accountEnvironment = codexAccountEnvironment(options.accountHome)
    this.#home = options.accountHome ?? CODEX_ACCOUNT_HOME.defaultHome()
    this.#saveWaitMs = options.saveWaitMs
    this.#mcpShellConfig = mcpShellEnvironmentConfig(prepared.environment)
  }

  get capabilities(): Capabilities {
    return CODEX_CAPABILITIES
  }

  /** Spawn the app-server and complete the handshake. Idempotent. */
  start(): Promise<void> {
    if (this.#started) return Promise.resolve()
    if (this.#starting) return this.#starting
    const generation = this.#startupGeneration
    this.#starting = (async () => {
      await this.#settleProcessStop()
      for (const [attempt, timeoutMs] of INITIALIZE_TIMEOUTS_MS.entries()) {
        if (generation !== this.#startupGeneration) throw new Error('Codex startup was cancelled')
        try {
          await this.#initialize(timeoutMs)
          return
        } catch (error) {
          if (
            generation !== this.#startupGeneration ||
            !(error instanceof Error) ||
            error.message !== 'Codex request timed out: initialize'
          )
            throw error
          // The chat shows this as the reason its message was not sent.
          if (attempt !== 0)
            throw new Error(
              'Codex did not start in time. It may be updating, or the computer is busy. Try again.',
              { cause: error },
            )
          this.emit('log', 'Codex initialization timed out; restarting the local process once.')
        }
      }
    })().finally(() => {
      this.#starting = undefined
    })
    return this.#starting
  }

  async #initialize(timeoutMs: number): Promise<void> {
    // Structured questions are gated in Codex's default collaboration mode.
    // Enable the native tool at process startup so every advertised user-input
    // capability is real rather than a request the model can never make.
    const rpc = new StdioJsonRpc(
      this.#spawn('codex', ['app-server', '--enable', 'default_mode_request_user_input'], {
        env: { ...this.#mcpEnvironment, ...this.#accountEnvironment },
      }),
      'Codex',
      {
        // Resume replies include full history; a captured Design chat exceeded
        // the shared 16 MiB frame limit. Keep a finite, history-sized allowance.
        maxFrameBytes: 128 * 1024 * 1024,
        onFailure: (error) => this.#onFailure(rpc, error),
      },
    )
    this.#rpc = rpc
    this.#lastRpc = rpc

    let initializing = true
    let startupStderr = ''
    rpc.onStderr((chunk) => {
      const text = withoutMcpKeys(chunk, this.#mcpEnvironment)
      if (this.#threadStartSilences.size > 0 && this.#rpc === rpc) this.#heardWhileStarting()
      if (initializing) startupStderr = (startupStderr + text).slice(-STARTUP_STDERR_CHARS)
      this.emit('log', text.trimEnd())
    })
    rpc.onNotification((method, params) => {
      if (this.#rpc !== rpc) return
      // One comparison per frame while no thread is starting; deltas pass here.
      if (this.#threadStartSilences.size > 0) this.#heardWhileStarting()
      this.#onNotification(method, params)
    })

    rpc.onServerRequest((method, params, respond, rpcId) => {
      if (this.#rpc !== rpc) return
      if (this.#threadStartSilences.size > 0) this.#heardWhileStarting()
      this.#onServerRequest(method, params, respond, rpcId)
    })

    let initialized: JsonRpcValue | undefined
    try {
      initialized = await rpc.request(
        'initialize',
        {
          clientInfo: { name: CLIENT_NAME, title: PRODUCT_NAME, version: '0.0.0' },
          // thread/resume.excludeTurns requires this protocol capability.
          capabilities: { experimentalApi: true },
        },
        { timeoutMs },
      )
    } catch (error) {
      this.#processStop = Promise.resolve(rpc.dispose())
      await this.#settleProcessStop()
      if (this.#rpc === rpc) this.#rpc = undefined
      throw startError(error, startupStderr)
    } finally {
      initializing = false
    }
    if (this.#rpc !== rpc) throw new Error('Codex startup was cancelled')
    rpc.notify('initialized', {})
    if (this.#rpc !== rpc) throw new Error('Codex startup was cancelled')
    this.#codexHome = CodexInitializeHomeSchema.safeParse(initialized).data?.codexHome ?? ''
    this.#codexVersion = codexVersionOf(initialized)
    this.#started = true
    this.#restartNeeded = false
  }

  /** A process that refused to stop is reported once, never left to block every restart. */
  async #settleProcessStop(): Promise<void> {
    const stopping = this.#processStop
    try {
      await stopping
    } catch (cause) {
      this.emit(
        'log',
        `Previous Codex process did not stop: ${cause instanceof Error ? cause.message : String(cause)}`,
      )
      if (this.#processStop === stopping) this.#processStop = Promise.resolve()
    }
  }

  #onFailure(rpc: CodexRpc, error: Error): void {
    if (this.#rpc !== rpc) return
    this.#rpc = undefined
    this.#started = false
    this.#restartNeeded = true
    this.#processStop = Promise.resolve(rpc.dispose())
    this.#sessionThread = undefined
    this.#threadModels.clear()
    this.#threadTiers.clear()
    this.#ownThreads.clear()
    this.#mcpStartup.clear()
    this.#mcpInventory.clear()
    this.#mcpInventoryLoads.clear()
    this.#mcpConfigured.clear()
    this.#mcpLogins.clear()
    const turns = [...this.#activeTurns]
    this.#activeTurns.clear()
    // A command waiting for the turn Codex was about to start hears now that none comes.
    for (const finish of this.#turnStartWaiters.values()) finish(undefined)
    this.#endBackgroundWork()
    // The provider is gone: settle cards without replying to its dead requests.
    for (const id of this.#approvals.keys()) {
      this.#approvals.delete(id)
      this.emit('event', { type: 'approval.resolved', id })
    }
    for (const id of this.#userInputs.keys()) {
      this.#userInputs.delete(id)
      this.emit('event', { type: 'user_input.resolved', id })
    }
    for (const [threadId, turnId] of turns) {
      this.emit('event', { type: 'thread.error', threadId, message: error.message })
      this.#retries.endTurn(turnId)
      this.#settleOpenItems(turnId, 'failed')
      this.emit('event', { type: 'turn.completed', turnId, status: 'failed' })
    }
    this.#openItems.clear()
    this.#reviewingTurns.clear()
    this.emit('disconnected')
  }

  /**
   * Who is signed in, asked of the binary itself.
   *
   * We never read ~/.codex/auth.json. The binary owns its credentials and
   * answers questions about them; that is the whole compliance posture.
   */
  async account(): Promise<Account> {
    const { account, requiresOpenaiAuth } = await this.#callParsed(
      'account/read',
      {},
      AccountResponseSchema,
    )
    if (!account) {
      return requiresOpenaiAuth === false
        ? { signedIn: true, plan: 'Own provider' }
        : { signedIn: false }
    }
    switch (account.type) {
      case 'apiKey':
        return { signedIn: true, plan: 'API key' }
      case 'chatgpt':
        return {
          signedIn: true,
          ...(account.email ? { email: account.email } : {}),
          plan: planLabel(account.planType),
        }
      default:
        return { signedIn: true }
    }
  }

  /**
   * Subscription availability and headroom, decided inside the adapter. A
   * `background` read skips the reset-credit detail lookup (codex 0.163
   * `GetAccountRateLimitsParams.excludeResetCreditDetails`); the available
   * count still arrives, and the answer says when details were left out.
   */
  async rateLimitSource(options: { background?: boolean } = {}): Promise<CodexLimitSource> {
    const { account } = await this.#callParsed(
      'account/read',
      {},
      AccountResponseSchema,
      CONTROL_READ_TIMEOUT_MS,
    ).catch((cause) => {
      if (cause instanceof ZodError) throw new Error('Codex account response was invalid.')
      throw cause
    })
    if (account?.type !== 'chatgpt') return { status: 'unavailable' }
    const read = (params: { excludeResetCreditDetails?: true }) =>
      this.#callParsed(
        'account/rateLimits/read',
        params,
        CodexRateLimitResponseSchema,
        CONTROL_READ_TIMEOUT_MS,
      )
    const background = options.background === true
    const response = await (background ? read({ excludeResetCreditDetails: true }) : read({}))
      .catch((cause) => {
        // A Codex older than 0.163 may refuse the parameter; it then reads in full.
        if (background && cause instanceof JsonRpcError && cause.code === INVALID_PARAMS) {
          return read({})
        }
        throw cause
      })
      .catch((cause) => {
        if (cause instanceof ZodError) throw new Error('Codex rate-limit response was invalid.')
        throw cause
      })
    this.#limitMemory.remember(this.#codexHome, response)
    const resets = response.rateLimitResetCredits
    const detailsOmitted = background && !resets?.credits && Number(resets?.availableCount) > 0
    return {
      status: 'ready',
      limits: mapCodexRateLimits(response),
      ...(detailsOmitted ? { detailsOmitted: true } : {}),
    }
  }

  /**
   * Spend one earned reset. The caller owns the idempotency key so a retry of
   * the same attempt cannot redeem a second credit.
   */
  async consumeRateLimitReset(
    idempotencyKey: string,
    creditId?: string,
  ): Promise<CodexResetOutcome> {
    const response = await this.#callParsed(
      'account/rateLimitResetCredit/consume',
      { idempotencyKey, ...(creditId === undefined ? {} : { creditId }) },
      ConsumeRateLimitResetResponseSchema,
      CONTROL_READ_TIMEOUT_MS,
    ).catch((cause) => {
      if (cause instanceof ZodError) throw new Error('Codex reset-credit response was invalid.')
      throw cause
    })
    return response.outcome
  }

  onUsageChanged(listener: () => void): void {
    this.on('usageChanged', listener)
  }

  onLimitsUpdated(listener: (limits: ProviderLimit[]) => void): void {
    this.on('limitsUpdated', listener)
  }

  onMcpChanged(listener: () => void): () => void {
    this.on('mcpChanged', listener)
    return () => this.off('mcpChanged', listener)
  }

  onDisconnected(listener: () => void): () => void {
    this.on('disconnected', listener)
    return () => this.off('disconnected', listener)
  }

  onSignedOut(listener: () => void): () => void {
    this.on('signedOut', listener)
    return () => this.off('signedOut', listener)
  }

  /**
   * Background commands or subagents still run in this Codex process, so an idle
   * runtime release would kill them.
   */
  hasBackgroundWork(): boolean {
    return this.#backgroundTerminals.size > 0 || this.#subagents.running().length > 0
  }

  onBackgroundWorkChanged(listener: () => void): () => void {
    this.on('backgroundWorkChanged', listener)
    return () => this.off('backgroundWorkChanged', listener)
  }

  onBackgroundTasksLost(listener: (tasks: readonly string[]) => void): void {
    this.on('backgroundTasksLost', listener)
  }

  backgroundTasks(): ReadonlyArray<BackgroundRow> {
    return this.#backgroundTaskRows
  }

  backgroundAgents(): ReadonlyArray<{ id: string; description: string }> {
    return this.#backgroundAgentRows
  }

  onBackgroundTaskEnded(
    listener: (...end: CodexAdapterEvents['backgroundTaskEnded']) => void,
  ): void {
    this.on('backgroundTaskEnded', listener)
  }

  onBackgroundTasksChanged(listener: () => void): () => void {
    this.on('backgroundTasksChanged', listener)
    return () => this.off('backgroundTasksChanged', listener)
  }

  /** Ends one background command of this process; one that already ended is no error. */
  async stopBackgroundTask(taskId: string): Promise<void> {
    const entry = this.#backgroundTerminals.get(taskId)
    if (!entry) return
    const rpc = this.#rpc
    if (!rpc) return
    let processId = entry.processId
    if (!processId) {
      const listed = await this.#listBackgroundTerminals(rpc, entry.threadId)
      if (this.#rpc !== rpc) return
      if (listed !== undefined) {
        const match = listed.find((term) => term.itemId === entry.itemId)
        if (!match) {
          this.#terminatedItems.add(taskId)
          this.#backgroundTerminals.delete(taskId)
          this.#syncBackgroundState()
          return
        }
        processId = match.processId
      } else {
        throw new Error('Could not find the running process for this background task.')
      }
    }
    try {
      await rpc.request('thread/backgroundTerminals/terminate', {
        threadId: entry.threadId,
        processId,
      })
    } catch (error) {
      if (!(error instanceof Error) || !TERMINAL_GONE.test(error.message)) throw error
    }
    if (this.#rpc !== rpc) return
    this.#terminatedItems.add(taskId)
    this.#backgroundTerminals.delete(taskId)
    this.#syncBackgroundState()
  }

  /**
   * Starts the vendor's own OAuth flow. Returns the URL to open in a browser —
   * the user authenticates on OpenAI's site, not in our window, and we are
   * never in a position to see the credential.
   */
  async startLogin(): Promise<{ loginId: string; authUrl: string }> {
    const response = await this.#callParsed(
      'account/login/start',
      { type: 'chatgpt' },
      LoginAccountResponseSchema,
    )
    if (response.type !== 'chatgpt') throw new Error('unexpected login response')
    return { loginId: response.loginId, authUrl: response.authUrl }
  }

  async cancelLogin(loginId: string): Promise<void> {
    await this.#call('account/login/cancel', { loginId })
  }

  /** Bring-your-own-key. The key is the user's to use with any client. */
  async useApiKey(apiKey: string): Promise<Account> {
    await this.#call('account/login/start', { type: 'apiKey', apiKey })
    return this.account()
  }

  async signOut(): Promise<void> {
    await this.#call('account/logout', {})
  }

  /**
   * The real catalogue, from the provider. We never ship a hardcoded model list
   * — vendors add models constantly and a stale dropdown is worse than none.
   */
  async listModels(): Promise<Model[]> {
    const response = await this.#callParsed('model/list', {}, ModelListResponseSchema)
    this.#hearing = new Set(
      response.data.filter((model) => model.inputModalities?.includes('audio')).map(({ id }) => id),
    )
    const models: Model[] = response.data
      .filter((model) => !model.hidden && model.id !== 'gpt-5.2')
      .map((model) => ({
        id: model.id,
        displayName: model.displayName,
        ...(model.description ? { description: model.description } : {}),
        isDefault: model.isDefault,
        reasoningEfforts: withPersistent(
          model.supportedReasoningEfforts.map((option) => String(option.reasoningEffort)),
          this.#codexVersion,
        ),
        ...(model.defaultReasoningEffort
          ? {
              defaultReasoningEffort: String(model.defaultReasoningEffort),
            }
          : {}),
        serviceTiers: model.serviceTiers.map((tier) => ({
          id: String(tier.id),
          name: String(tier.name),
          description: String(tier.description),
        })),
        ...(model.defaultServiceTier
          ? {
              defaultServiceTier: String(model.defaultServiceTier),
            }
          : {}),
        ...(model.inputModalities?.includes('audio') ? { audio: true } : {}),
        ...codexLineage(model.id),
      }))

    // Every listed model appears, so a release needs no change here. Untiered
    // rows keep their model/list order. Nothing is added: codex-cli 0.163 lists
    // gpt-5.5 only from its bundled catalog and drops it from the refreshed one,
    // and neither marks it hidden-but-runnable, so a row the CLI does not list
    // is a model it does not offer.
    return orderCodexModels(models)
  }

  async listMcpServers(threadId?: string): Promise<McpServer[]> {
    const key = threadId ?? ''
    const cached = this.#mcpInventory.get(key)
    if (cached) return cached
    if (!this.#mcpInventoryLoads.has(key)) {
      const loading: Promise<boolean> = this.#loadMcpServers(threadId)
        .then((servers) => {
          if (this.#mcpInventoryLoads.get(key) !== loading) return false
          this.#mcpInventory.set(key, servers)
          this.#mcpConfigured.delete(key)
          this.emit('mcpChanged', threadId ? { threadId } : {})
          return true
        })
        .catch((cause) => {
          if (this.#mcpInventoryLoads.get(key) !== loading) return false
          this.emit(
            'log',
            `MCP inventory refresh failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          )
          return false
        })
        .finally(() => {
          if (this.#mcpInventoryLoads.get(key) === loading) this.#mcpInventoryLoads.delete(key)
        })
      this.#mcpInventoryLoads.set(key, loading)
    }
    const configured = await this.#configuredMcpServers(key, threadId)
    // The status list may have landed while the config was read.
    return (
      this.#mcpInventory.get(key) ?? configuredMcpInventory(configured, this.#mcpStartup, threadId)
    )
  }

  /** True while the status list is still loading and the answer holds only configured servers. */
  isMcpLoading(threadId?: string): boolean {
    const key = threadId ?? ''
    return !this.#mcpInventory.has(key) && this.#mcpInventoryLoads.has(key)
  }

  /** Settles with the status list in flight: true when it landed, false otherwise. */
  whenMcpServersListed(threadId?: string): Promise<boolean> {
    const key = threadId ?? ''
    if (this.#mcpInventory.has(key)) return Promise.resolve(true)
    return this.#mcpInventoryLoads.get(key) ?? Promise.resolve(false)
  }

  /** A failed read leaves only the startup states Codex already reported. */
  #configuredMcpServers(key: string, threadId?: string): Promise<ConfiguredMcpServer[]> {
    let reading = this.#mcpConfigured.get(key)
    if (!reading) {
      const cwd =
        threadId !== undefined && this.#sessionThread?.id === threadId
          ? this.#sessionThread.workspacePath
          : undefined
      reading = this.#callParsed(
        'config/read',
        { includeLayers: false, ...(cwd ? { cwd } : {}) },
        ConfiguredMcpServersSchema,
        CONTROL_READ_TIMEOUT_MS,
      ).then(
        (response) =>
          Object.entries(response.config.mcp_servers ?? {}).map(([id, server]) => ({
            id,
            enabled: server.enabled !== false,
          })),
        (cause: unknown) => {
          this.emit(
            'log',
            `Could not read configured MCP servers: ${cause instanceof Error ? cause.message : String(cause)}`,
          )
          return []
        },
      )
      this.#mcpConfigured.set(key, reading)
    }
    return reading
  }

  async #loadMcpServers(threadId?: string): Promise<McpServer[]> {
    const servers: McpServer[] = []
    let cursor: string | undefined
    do {
      const response = await this.#callParsed(
        'mcpServerStatus/list',
        {
          detail: 'full',
          ...(threadId ? { threadId: threadId } : {}),
          ...(cursor ? { cursor: cursor } : {}),
        },
        ListMcpServerStatusResponseSchema,
      )
      servers.push(
        ...response.data.map((status) =>
          mapMcpServerStatus(status, this.#mcpStartup.get(mcpStartupKey(threadId, status.name))),
        ),
      )
      cursor = response.nextCursor ?? undefined
    } while (cursor)
    return servers
  }

  async listSkills(projectPath: string): Promise<{
    skills: Skill[]
    errors: SkillDiscoveryError[]
  }> {
    const response = await this.#callParsed(
      'skills/list',
      { cwds: [projectPath], forceReload: true },
      SkillsListResponseSchema,
    )
    return mapSkillList(response, projectPath)
  }

  async setSkillEnabled(skillId: string, enabled: boolean): Promise<boolean> {
    const response = await this.#callParsed(
      'skills/config/write',
      { path: skillId, name: null, enabled },
      SkillsConfigWriteResponseSchema,
    )
    return response.effectiveEnabled
  }

  async startMcpOAuth(
    serverId: string,
    threadId: string,
  ): Promise<{ loginId: string; authUrl: string }> {
    const response = await this.#callParsed(
      'mcpServer/oauth/login',
      { name: serverId, threadId },
      McpServerOauthLoginResponseSchema,
    )
    const loginId = crypto.randomUUID()
    this.#mcpLogins.set(mcpLoginKey(threadId, serverId), loginId)
    return { loginId, authUrl: response.authorizationUrl }
  }

  onMcpOAuth(
    listener: (result: {
      serverId: string
      loginId: string
      success: boolean
      error: string | null
    }) => void,
  ): void {
    this.on('mcpOAuth', listener)
  }

  async startThread(workspacePath: string, options: StartOptions = {}): Promise<Thread> {
    for (let attempt = 0; ; attempt += 1) {
      const rpc = await this.#readyRpc()
      const mcpServers = await this.#effectiveMcpServers(rpc, workspacePath)
      const params = this.#newThreadParams(workspacePath, options, mcpServers)
      let response: z.infer<typeof ThreadStartResponseSchema>
      try {
        response = await this.#requestThreadStart(rpc, 'thread/start', params)
      } catch (error) {
        if (!(error instanceof CodexThreadStartStall)) throw error
        if (this.#rpc !== rpc) throw new Error('Codex disconnected during the request')
        this.emit('log', error.message)
        const starting = this.#startingMcpServers()
        // A process that already holds a chat keeps running for that chat.
        if (this.#ownThreads.size > 0)
          throw new Error(codexThreadStartStalledMessage(false, starting))
        await this.#stopStalledProcess(rpc)
        if (attempt > 0) throw new Error(codexThreadStartStalledMessage(true, starting))
        // A stuck process cannot be asked again; a second stall on a fresh
        // one means the cause lies elsewhere, so that one is reported.
        this.emit('log', 'Codex did not start the thread; restarting the local process once.')
        continue
      }
      if (this.#rpc !== rpc) throw new Error('Codex disconnected during the request')
      return this.#adoptNewThread(response, workspacePath, options)
    }
  }

  /**
   * thread/start, thread/fork or thread/resume, given as long as Codex keeps reporting progress.
   * It rejects with a stall once the process went silent for the idle window, or
   * reached the overall limit while still busy.
   */
  #requestThreadStart(
    rpc: CodexRpc,
    method: 'thread/start' | 'thread/fork',
    params: object,
  ): Promise<z.infer<typeof ThreadStartResponseSchema>> {
    return this.#whileItReports(
      method,
      rpc.request(method, params, { result: ThreadStartResponseSchema }),
    )
  }

  async #whileItReports<Response>(method: string, request: Promise<Response>): Promise<Response> {
    let giveUp: (what: string) => void = () => {}
    const stalled = new Promise<never>((_resolve, reject) => {
      giveUp = (what) => reject(new CodexThreadStartStall(`Codex ${method} ${what}`))
    })
    const silence = patience(THREAD_START_IDLE_MS, () =>
      giveUp(`had no answer and no output for ${THREAD_START_IDLE_MS / 1000}s.`),
    )
    const limit = patience(THREAD_START_LIMIT_MS, () =>
      giveUp(`had no answer after ${THREAD_START_LIMIT_MS / 1000}s of startup progress.`),
    )
    this.#threadStartSilences.add(silence)
    // Whichever side loses the race settles later, or never; neither is an error then.
    request.catch(() => undefined)
    stalled.catch(() => undefined)
    try {
      return await Promise.race([request, stalled])
    } finally {
      this.#threadStartSilences.delete(silence)
      silence.end()
      limit.end()
    }
  }

  #heardWhileStarting(): void {
    for (const silence of this.#threadStartSilences) silence.refresh()
  }

  /** MCP servers Codex reported as starting and never as ready, failed or stopped. */
  #startingMcpServers(): string[] {
    const names = new Set<string>()
    for (const [key, status] of this.#mcpStartup) {
      if (status.state === 'starting') names.add(key.slice(key.indexOf('\0') + 1))
    }
    return [...names].sort()
  }

  /**
   * Stops a process that stalled before it held a chat, so the next request
   * starts a fresh one instead of queueing behind the stuck one.
   */
  async #stopStalledProcess(rpc: CodexRpc): Promise<void> {
    if (this.#rpc !== rpc) return
    this.#rpc = undefined
    this.#started = false
    this.#restartNeeded = true
    this.#mcpStartup.clear()
    this.#mcpInventory.clear()
    this.#mcpInventoryLoads.clear()
    this.#mcpConfigured.clear()
    this.#mcpLogins.clear()
    this.#processStop = Promise.resolve(rpc.dispose())
    await this.#settleProcessStop()
  }

  /**
   * The newest turn of this chat's thread. Codex writes a turn's end to the thread's rollout a
   * little after it reports it, so a copy of the thread is whole only once it holds that end. A
   * turn the process died in never gets one: that part of the conversation is not saved. Kept
   * when the process ends; undefined while it ran no turn.
   */
  savedThrough(): string | undefined {
    return this.#savedThrough
  }

  #noteTurn(threadId: string, turnId: string): void {
    if (this.#sessionThread?.id === threadId) this.#savedThrough = turnId
  }

  /**
   * Starts a new thread that already holds the conversation of a saved one.
   * The saved thread may belong to another account: `from.accountHome` is that
   * account's Codex home, absent for the default one. It stays as it was; its
   * rollout is copied into this account's home and forked there. It rejects,
   * and takes the copies back, when the saved thread does not come to hold the
   * end of the turn `from.through`, what the session it was saved by named
   * last (`savedThrough`), or cannot be opened here.
   */
  async forkThread(
    workspacePath: string,
    from: {
      threadId: string
      accountHome?: string | undefined
      through?: string | undefined
    },
    options: StartOptions = {},
  ): Promise<Thread> {
    const fromHome = path.resolve(from.accountHome ?? CODEX_ACCOUNT_HOME.defaultHome())
    const copy = await copyCodexThread(from.threadId, fromHome, this.#home, {
      through: from.through,
      waitMs: this.#saveWaitMs,
    })
    if (!copy) throw new Error('Codex has no saved conversation to carry on.')
    try {
      const copied = fromHome !== path.resolve(this.#home)
      return await this.#forkSaved(
        workspacePath,
        from.threadId,
        copied ? copy.lineage.slice(1) : [],
        options,
      )
    } catch (error) {
      await copy.remove()
      throw error
    }
  }

  /** Forks a thread saved in this home; `ancestors` were copied here with it, nearest first. */
  async #forkSaved(
    workspacePath: string,
    threadId: string,
    ancestors: readonly string[],
    options: StartOptions,
  ): Promise<Thread> {
    // Codex 0.163 reads a fork's earlier turns through the thread it was forked
    // from only once that thread was opened in this home; until then a fork of
    // a fork silently starts without them. Opening is enough, and needed only
    // for copies: in their own home those threads ran already, and one that
    // another chat holds open refuses to open twice ("already has an active
    // writer"). A copied thread's ancestor can be such a thread too: one a
    // chat in this home was continued from and still runs on. It is open here.
    for (const ancestor of [...ancestors].reverse()) {
      try {
        await this.#callParsed(
          'thread/resume',
          { threadId: ancestor, cwd: workspacePath, excludeTurns: true },
          ThreadResumeResponseSchema,
        )
      } catch (error) {
        if (error instanceof Error && /already has an active writer/i.test(error.message)) continue
        throw error
      }
      await this.#call('thread/unsubscribe', { threadId: ancestor })
    }
    const rpc = await this.#readyRpc()
    const mcpServers = await this.#effectiveMcpServers(rpc, workspacePath)
    const response = await this.#requestThreadStart(rpc, 'thread/fork', {
      ...this.#newThreadParams(workspacePath, options, mcpServers),
      threadId,
      // As for a resume. The generated types leave it out; the binary of 0.166 and 0.180 names it
      // among the fields of ThreadForkParams.
      excludeTurns: true,
    })
    if (this.#rpc !== rpc) throw new Error('Codex disconnected during the request')
    return this.#adoptNewThread(response, workspacePath, options)
  }

  /**
   * Filters `{ enabled: false }` overrides against this account and workspace's
   * effective Codex config so absent servers are never sent without a transport.
   */
  async #effectiveMcpServers(
    rpc: CodexRpc,
    workspacePath: string,
  ): Promise<Record<string, JsonValue>> {
    if (!hasDisabledMcpOverride(this.#mcpServers)) return this.#mcpServers
    try {
      const response = await rpc.request(
        'config/read',
        { includeLayers: false, cwd: workspacePath },
        { result: ConfiguredMcpServersSchema, timeoutMs: START_READ_TIMEOUT_MS },
      )
      if (this.#rpc !== rpc) throw new Error('Codex disconnected during the request')
      const configured = new Set(Object.keys(response.config.mcp_servers ?? {}))
      return filterDisabledMcpServers(this.#mcpServers, configured)
    } catch (cause) {
      if (this.#rpc !== rpc) throw new Error('Codex disconnected during the request')
      this.emit(
        'log',
        `Could not read configured MCP servers before starting thread: ${cause instanceof Error ? cause.message : String(cause)}`,
      )
      return this.#mcpServers
    }
  }

  /** The settings a new thread starts with. */
  #newThreadParams(
    workspacePath: string,
    options: StartOptions,
    mcpServers: Record<string, JsonValue> = this.#mcpServers,
  ) {
    const approval = options.approval ? CODEX_APPROVAL[options.approval] : undefined
    const config = {
      ...codexContextConfig(options.context),
      ...(options.effort
        ? {
            model_reasoning_effort: options.effort,
          }
        : {}),
      ...(Object.keys(mcpServers).length
        ? {
            mcp_servers: mcpServers,
          }
        : {}),
      ...this.#mcpShellConfig,
    }
    return {
      cwd: workspacePath,
      ...(options.model ? { model: options.model } : {}),
      ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}),
      ...(options.instructions
        ? {
            developerInstructions: options.instructions,
          }
        : {}),
      ...(options.ephemeral !== undefined
        ? {
            ephemeral: options.ephemeral,
          }
        : {}),
      ...(Object.keys(config).length ? { config } : {}),
      ...approval,
    }
  }

  #adoptNewThread(
    response: z.infer<typeof ThreadStartResponseSchema>,
    workspacePath: string,
    options: StartOptions,
  ): Thread {
    this.#ownThreads.add(response.thread.id)
    this.#threadModels.set(response.thread.id, response.model)
    this.#keepTier(response.thread.id, response.serviceTier ?? options.serviceTier)
    if (options.approval) this.#threadApprovals.set(response.thread.id, options.approval)
    const thread = {
      id: response.thread.id,
      provider: 'codex' as const,
      workspacePath,
      createdAt: Date.now(),
    }
    this.#sessionThread = { id: thread.id, workspacePath }
    this.#savedThrough = undefined
    return thread
  }

  async resumeThread(
    threadId: string,
    workspacePath: string,
    options: Pick<StartOptions, 'instructions' | 'approval' | 'context'> = {},
  ): Promise<Thread> {
    const rpc = await this.#readyRpc()
    const mcpServers = await this.#effectiveMcpServers(rpc, workspacePath)
    const approval = options.approval ? CODEX_APPROVAL[options.approval] : undefined
    const config = {
      ...codexContextConfig(options.context),
      ...(Object.keys(mcpServers).length ? { mcp_servers: mcpServers } : {}),
      ...this.#mcpShellConfig,
    }
    let response: z.infer<typeof ThreadResumeResponseSchema>
    try {
      response = await this.#whileItReports(
        'thread/resume',
        this.#callParsed(
          'thread/resume',
          {
            threadId,
            cwd: workspacePath,
            // We replay our own event log; full provider history can exceed the frame limit.
            excludeTurns: true,
            ...(options.instructions
              ? {
                  developerInstructions: options.instructions,
                }
              : {}),
            ...approval,
            ...(Object.keys(config).length ? { config } : {}),
          },
          ThreadResumeResponseSchema,
        ),
      )
    } catch (error) {
      if (error instanceof CodexThreadStartStall) {
        this.emit('log', error.message)
        throw new Error(codexThreadStartStalledMessage(false, this.#startingMcpServers()))
      }
      // "no rollout found for thread id …" (#2190): Codex has no saved conversation for this
      // thread here. It never completed a turn, or it ran under another account's folder, or its
      // file moved. Only the server knows which, so the error says what happened and it decides.
      if (!(error instanceof Error) || !MISSING_ROLLOUT.test(error.message))
        throw activeWriterError(error)
      throw Object.assign(new Error(error.message, { cause: error }), {
        code: PROVIDER_SESSION_MISSING,
      })
    }
    this.#ownThreads.add(response.thread.id)
    this.#threadModels.set(response.thread.id, response.model)
    this.#keepTier(response.thread.id, response.serviceTier)
    if (options.approval) this.#threadApprovals.set(response.thread.id, options.approval)
    // A chat whose last turn planned is still in Plan mode: its next turn leaves it.
    if (response.collaborationMode?.mode === 'plan') this.#planThreads.add(response.thread.id)
    const thread = {
      id: response.thread.id,
      provider: 'codex' as const,
      workspacePath,
      // Codex reports seconds; guard against it ever switching to millis,
      // which the blind ×1000 would launch fifty millennia into the future.
      createdAt:
        response.thread.createdAt < 100_000_000_000
          ? response.thread.createdAt * 1_000
          : response.thread.createdAt,
    }
    this.#sessionThread = { id: thread.id, workspacePath }
    this.#savedThrough = undefined
    return thread
  }

  /** A running turn keeps the policy it started with (see `setApproval`). */
  readonly approvalNextTurn = true

  async setApproval(approval: ApprovalMode): Promise<void> {
    const thread = this.#sessionThread
    if (!thread) throw new Error('no active Codex thread')
    // Resuming an already-loaded thread ignores configuration overrides.
    // Apply the selected policy on the next turn, including queued turns.
    this.#threadApprovals.set(thread.id, approval)
    // The running turn keeps the policy it started with, so Codex goes on asking under the
    // old one: what waits now, and what it asks later in this turn, the app answers by the
    // new mode where that mode would not have asked (`#asksIn`).
    for (const [id, pending] of [...this.#approvals]) {
      if (pending.threadId === thread.id && !this.#asksIn(thread.id, pending)) {
        this.#approvals.delete(id)
        pending.respond(approvalReply(pending, 'approve'))
        this.emit('event', { type: 'approval.resolved', id, by: 'mode', mode: approval })
      }
    }
  }

  /**
   * Whether this thread's mode puts the request to the person. Full access never asks about
   * a command, a file change or more access (Codex runs it with approval policy `never` and
   * no sandbox). A tool call of an MCP server asks by that server's own settings, so it is
   * always put to the person here. A plan turn stays read-only: the person answers there.
   */
  #asksIn(threadId: string, pending: PendingApproval): boolean {
    if (pending.mcpTool || this.#planThreads.has(threadId)) return true
    return this.#threadApprovals.get(threadId) !== 'full'
  }

  #keepTier(threadId: string, tier: string | null | undefined): void {
    if (tier) this.#threadTiers.set(threadId, tier)
    else this.#threadTiers.delete(threadId)
  }

  /**
   * The tier a turn names. Without one from the app the thread goes back to what the user's
   * own Codex configuration says: its tier, or null, which clears the thread's. Nothing is
   * named where the thread already runs like that.
   */
  async #turnTier(
    threadId: string,
    wanted: string | undefined,
  ): Promise<string | null | undefined> {
    if (wanted) return wanted
    const kept = this.#threadTiers.get(threadId)
    if (kept === undefined) return undefined
    const cwd = this.#sessionThread?.id === threadId ? this.#sessionThread.workspacePath : undefined
    const configured = await this.#callParsed(
      'config/read',
      { includeLayers: false, ...(cwd ? { cwd } : {}) },
      ConfiguredServiceTierSchema,
      START_READ_TIMEOUT_MS,
    ).then(
      ({ config }) => config.service_tier ?? null,
      () => null,
    )
    return configured === kept ? undefined : configured
  }

  async sendTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    options: TurnOptions = {},
  ): Promise<string> {
    if (!this.#threadModels.has(threadId)) {
      throw new Error('Start or resume the Codex thread before sending another turn')
    }
    const command = attachments.length === 0 ? codexCommandRequest(threadId, text) : undefined
    if (command) return this.#runCommand(threadId, command)
    // /init is a prompt in Codex's TUI, so it goes out as a normal turn.
    if (attachments.length === 0) text = codexPromptCommand(text) ?? text
    const rpc = this.#rpc
    const serviceTier = await this.#turnTier(threadId, options.serviceTier)
    const hears = await this.#hears(options.model ?? this.#threadModels.get(threadId), attachments)
    if (this.#rpc !== rpc)
      throw new Error('Codex disconnected while starting the turn; resume the thread')
    const planning = options.plan === true
    // Codex keeps a turn's collaboration mode and sandbox for the turns after it, so the turn
    // after a plan turn sets both back. A chat started without an access level goes back to
    // Ask first's, the strictest, rather than keep reading only by accident.
    const leavingPlan = !planning && this.#planThreads.has(threadId)
    const mode =
      this.#threadApprovals.get(threadId) ?? (planning || leavingPlan ? 'ask' : undefined)
    const approval = mode ? CODEX_APPROVAL[mode] : undefined
    const sandboxPolicy = mode ? turnSandbox(mode, planning) : undefined
    const collaborationMode =
      planning || leavingPlan
        ? {
            mode: planning ? 'plan' : 'default',
            // Codex's own instructions for the mode (null), on the model and effort the turn
            // runs with: a collaboration mode replaces both.
            settings: {
              model: options.model ?? this.#threadModels.get(threadId) ?? '',
              reasoning_effort: options.effort ?? null,
              developer_instructions: null,
            },
          }
        : undefined
    const completed = new Set<string>()
    this.#pendingTurnCompletions.add(completed)
    let response: z.infer<typeof TurnStartResponseSchema>
    try {
      response = await this.#callParsed(
        'turn/start',
        {
          threadId,
          ...(approval
            ? {
                approvalPolicy: approval.approvalPolicy,
                approvalsReviewer: approval.approvalsReviewer,
                sandboxPolicy,
              }
            : {}),
          ...(options.model ? { model: options.model } : {}),
          ...(serviceTier === undefined ? {} : { serviceTier }),
          ...(options.effort ? { effort: options.effort } : {}),
          ...(collaborationMode ? { collaborationMode } : {}),
          input: codexTurnInput(text, attachments, hears),
        },
        TurnStartResponseSchema,
      )
    } catch (error) {
      throw activeWriterError(error)
    } finally {
      this.#pendingTurnCompletions.delete(completed)
    }
    if (this.#rpc !== rpc)
      throw new Error('Codex disconnected while starting the turn; resume the thread')
    if (!completed.has(response.turn.id) && !this.#activeTurns.has(threadId)) {
      this.#activeTurns.set(threadId, response.turn.id)
      this.#noteTurn(threadId, response.turn.id)
    }
    if (options.model) this.#threadModels.set(threadId, options.model)
    this.#keepTier(threadId, options.serviceTier)
    if (planning) this.#planThreads.add(threadId)
    else if (leavingPlan) this.#planThreads.delete(threadId)
    return response.turn.id
  }

  /**
   * Runs a typed command as its app-server request. Review and compaction
   * run as Codex turns; a goal request answers at once, so its answer is shown
   * as a short turn of its own.
   */
  async #runCommand(threadId: string, command: CodexCommandRequest): Promise<string> {
    const rpc = this.#rpc
    let turnId: string
    if (command.method === 'review/start') {
      const completed = new Set<string>()
      this.#pendingTurnCompletions.add(completed)
      try {
        turnId = (await this.#callParsed(command.method, command.params, ReviewStartResponseSchema))
          .turn.id
      } finally {
        this.#pendingTurnCompletions.delete(completed)
      }
      // Codex 0.166 sends no turn/started for the review turn, only for the reviewer's
      // turn inside it (fixtures/review-codex-0.166.jsonl), so the answer starts it.
      if (!completed.has(turnId) && this.#rpc === rpc) {
        this.#activeTurns.set(threadId, turnId)
        this.#noteTurn(threadId, turnId)
        this.emit('event', {
          type: 'turn.started',
          turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
        })
      }
    } else if (command.method === 'thread/compact/start') {
      // The request answers with nothing; the turn it starts names itself.
      const started = this.#nextTurnStart(threadId)
      try {
        await this.#call(command.method, command.params)
      } catch (error) {
        started.cancel()
        throw error
      }
      const startedTurn = await started.turnId
      // Gone meanwhile: no turn of TasteCode's own stands in for the one Codex never started.
      if (this.#rpc !== rpc)
        throw new Error('Codex disconnected while starting the turn; resume the thread')
      turnId =
        startedTurn ??
        this.#commandReply(threadId, 'Codex accepted the compaction but reported no progress.')
    } else {
      const response = await this.#callParsed(command.method, command.params, GoalResponseSchema)
      turnId = this.#commandReply(threadId, describeGoalReply(command, response))
    }
    if (this.#rpc !== rpc)
      throw new Error('Codex disconnected while starting the turn; resume the thread')
    return turnId
  }

  #nextTurnStart(threadId: string): TurnStartWait {
    let settle: (turnId: string | undefined) => void = () => {}
    const turnId = new Promise<string | undefined>((resolve) => {
      settle = resolve
    })
    const timer = setTimeout(() => finish(undefined), COMMAND_TURN_START_TIMEOUT_MS)
    timer.unref?.()
    const finish = (id: string | undefined) => {
      clearTimeout(timer)
      if (this.#turnStartWaiters.get(threadId) === finish) this.#turnStartWaiters.delete(threadId)
      settle(id)
    }
    this.#turnStartWaiters.set(threadId, finish)
    return { turnId, cancel: () => finish(undefined) }
  }

  /** A turn TasteCode completes itself to show the answer to a request that runs no turn. */
  #commandReply(threadId: string, text: string): string {
    const turnId = `tastecode-command-${crypto.randomUUID()}`
    const createdAt = Date.now()
    // After the caller has accepted the returned turn id.
    setTimeout(() => {
      this.emit('event', {
        type: 'turn.started',
        turn: { id: turnId, threadId, status: 'running', createdAt },
      })
      this.emit('event', {
        type: 'item.completed',
        item: {
          id: `${turnId}-reply`,
          turnId,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          text,
          createdAt,
        },
      })
      this.emit('event', { type: 'turn.completed', turnId, status: 'completed' })
    }, 0)
    return turnId
  }

  async interrupt(threadId: string): Promise<void> {
    const turnId = this.#activeTurns.get(threadId)
    // The helpers of the chat work in threads of their own, and go on after its turn.
    const helpers = this.#interruptSubagents()
    if (!turnId) {
      // A Stop pressed as the turn ends finds nothing left to stop; that is not the user's error.
      const [failed] = await helpers
      if (failed) throw failed
      return
    }
    await this.#interruptTurn(threadId, turnId)
    for (const error of await helpers)
      this.emit('log', `Codex helper not stopped: ${error.message}`)
  }

  /** Ends the turns of the subagents that run; answers with why those that go on could not be. */
  async #interruptSubagents(): Promise<Error[]> {
    const turns = this.#subagents.runningTurns()
    if (turns.length === 0) return []
    const rpc = await this.#readyRpc()
    const answers = await Promise.allSettled(
      turns.map((turn) => rpc.request('turn/interrupt', turn)),
    )
    // One refused because it had just ended is none that goes on.
    const going = new Set(this.#subagents.runningTurns().map((turn) => turn.turnId))
    return answers.flatMap((answer, i) =>
      answer.status === 'rejected' && going.has(turns[i]!.turnId)
        ? [answer.reason instanceof Error ? answer.reason : new Error(String(answer.reason))]
        : [],
    )
  }

  /** Ends one subagent's turn while the chat's goes on; one that already ended is no error. */
  async stopSubagent(id: string): Promise<void> {
    const running = () => this.#subagents.runningTurns().find((turn) => turn.threadId === id)
    const turn = running()
    if (!turn) return
    const rpc = await this.#readyRpc()
    await rpc.request('turn/interrupt', turn).catch((error: unknown) => {
      // One refused because it had just ended is stopped all the same.
      if (running()?.turnId === turn.turnId) throw error
    })
  }

  async #interruptTurn(threadId: string, turnId: string): Promise<void> {
    const rpc = await this.#readyRpc()
    this.#interruptingTurns.add(turnId)
    this.#interruptedTurns.add(turnId)
    try {
      await rpc.request('turn/interrupt', { threadId, turnId }).catch((error: unknown) => {
        // Refused because the turn had just ended: what it left running is still ended below.
        if (this.#rpc !== rpc || this.#activeTurns.get(threadId) !== turnId) return
        // The turn goes on, and its own end must not take its commands along.
        this.#interruptedTurns.delete(turnId)
        throw error
      })
      if (this.#rpc !== rpc) throw new Error('Codex disconnected during the request')
      await this.#terminateTurnCommands(rpc, threadId, turnId)
    } finally {
      this.#interruptingTurns.delete(turnId)
      if (this.#activeTurns.get(threadId) !== turnId) {
        this.#turnCommands.delete(turnId)
        this.#interruptedTurns.delete(turnId)
      }
    }
  }

  /**
   * Answer a pending approval.
   *
   * The reply goes back on the exact JSON-RPC request that asked, which is why
   * the responder is held rather than the question re-derived — Codex is
   * blocked waiting on that specific id.
   */
  respondToApproval(approvalId: string, decision: ApprovalDecision): void {
    const pending = this.#approvals.get(approvalId)
    if (!pending) return
    this.#approvals.delete(approvalId)
    pending.respond(approvalReply(pending, decision))
    this.emit('event', { type: 'approval.resolved', id: approvalId })
    if (
      pending.kind === 'permissions' &&
      decision === 'abort' &&
      pending.threadId &&
      pending.turnId
    ) {
      const { threadId, turnId } = permissionInterruptParams(pending.threadId, pending.turnId)
      void this.#interruptTurn(threadId, turnId).catch(() =>
        this.emit('log', 'Codex permission abort failed to stop the turn'),
      )
    }
  }

  respondToUserInput(requestId: string, answers: Record<string, string[]>): void {
    const pending = this.#userInputs.get(requestId)
    if (!pending) return
    this.#userInputs.delete(requestId)
    pending.respond({
      answers: Object.fromEntries(
        Object.entries(answers).map(([questionId, values]) => [questionId, { answers: values }]),
      ),
    })
    this.emit('event', { type: 'user_input.resolved', id: requestId })
  }

  /** Inject input without restarting the turn. Codex is one of the few engines that can. */
  async steer(threadId: string, text: string, attachments: string[] = []): Promise<void> {
    const expectedTurnId = this.#activeTurns.get(threadId)
    if (!expectedTurnId) throw new Error('there is no running Codex turn to steer')
    const hears = await this.#hears(this.#threadModels.get(threadId), attachments)
    await this.#call('turn/steer', {
      threadId,
      expectedTurnId,
      input: codexTurnInput(text, attachments, hears),
    })
  }

  /**
   * Whether a turn's voice messages go to `model` as sound. Codex's own list says which models
   * hear; it is read here only for a turn that has one, in a session that never listed them.
   */
  async #hears(model: string | undefined, attachments: readonly string[]): Promise<boolean> {
    if (!model || !attachments.some(isVoiceMessage)) return false
    if (!this.#hearing) await this.listModels().catch(() => undefined)
    return this.#hearing?.has(model) ?? false
  }

  dispose(): Promise<void> {
    this.#startupGeneration += 1
    // A second dispose after a failed stop asks the process to stop again
    // instead of returning that failure forever.
    const rpc = this.#rpc ?? this.#lastRpc
    const stopped = rpc ? Promise.resolve(rpc.dispose()) : this.#processStop
    this.#rpc = undefined
    this.#started = false
    this.#restartNeeded = false
    this.#mcpStartup.clear()
    this.#mcpInventory.clear()
    this.#mcpInventoryLoads.clear()
    this.#mcpConfigured.clear()
    this.#threadModels.clear()
    this.#threadTiers.clear()
    this.#ownThreads.clear()
    this.#threadApprovals.clear()
    this.#activeTurns.clear()
    this.#openItems.clear()
    this.#retries.clear()
    this.#reviewingTurns.clear()
    for (const finish of this.#turnStartWaiters.values()) finish(undefined)
    this.#sessionThread = undefined
    // Held responders close over the dead transport; answering one after
    // disposal would write into nothing. Drop them with the process.
    this.#approvals.clear()
    this.#userInputs.clear()
    this.#mcpLogins.clear()
    // Their threads and background commands stop with the process; say so while someone still listens.
    this.#endBackgroundWork()
    this.removeAllListeners()
    this.#processStop = stopped
    return stopped
  }

  async #readyRpc(): Promise<CodexRpc> {
    if (this.#restartNeeded) await this.start()
    if (!this.#rpc) throw new Error('adapter not started')
    return this.#rpc
  }

  async #call(method: string, params: object | undefined): Promise<JsonRpcValue | undefined> {
    const rpc = await this.#readyRpc()
    const response = await rpc.request(method, params)
    if (this.#rpc !== rpc) throw new Error('Codex disconnected during the request')
    return response
  }

  async #callParsed<Result>(
    method: string,
    params: object,
    result: JsonRpcResultParser<Result>,
    timeoutMs?: number,
  ): Promise<Result> {
    const rpc = await this.#readyRpc()
    const response = await rpc.request(method, params, {
      result,
      ...(timeoutMs ? { timeoutMs: timeoutMs } : {}),
    })
    if (this.#rpc !== rpc) throw new Error('Codex disconnected during the request')
    return response
  }

  /**
   * Codex asks permission by making a request of us, not by sending an event.
   * Anything we do not recognise is declined — silently approving a request we
   * could not even parse is the worst possible default.
   */
  #onServerRequest(
    method: string,
    params: JsonRpcValue | undefined,
    respond: (result: JsonRpcValue) => void,
    rpcId?: RequestId,
  ): void {
    if (method === 'item/tool/requestUserInput') {
      const parsed = ToolRequestUserInputParamsSchema.parse(params)
      // Consumers drop a request that fails the shared contract, so holding
      // it would block Codex on a question nobody sees. Answer it with no
      // answers, as a turn that ends unanswered does.
      const mapped = UserInputRequestSchema.safeParse(mapUserInputRequest(parsed))
      if (!mapped.success) {
        this.emit(
          'log',
          `answered an unusable Codex question with no answers: ${z.prettifyError(mapped.error)}`,
        )
        respond({ answers: {} })
        return
      }
      const request = mapped.data
      this.#userInputs.set(request.id, {
        respond,
        rpcId,
        threadId: parsed.threadId,
        turnId: parsed.turnId,
      })
      this.emit('event', { type: 'user_input.requested', request })
      return
    }

    if (method === 'mcpServer/elicitation/request') {
      this.#onMcpElicitation(params, respond, rpcId)
      return
    }

    const kind = APPROVAL_KIND.get(method)
    if (!kind) {
      this.emit('log', `declined unhandled server request: ${method}`)
      respond({ decision: 'decline' })
      return
    }

    const approval: ParsedApprovalRequest =
      kind === 'permissions'
        ? { kind, params: PermissionsRequestApprovalParamsSchema.parse(params) }
        : { kind, params: ApprovalParamsSchema.parse(params) }
    const context = ServerRequestContextSchema.parse(params)
    const mapped = mapApprovalRequest(approval)
    const files = kind === 'file_change' ? this.#filesOfChange(context.turnId, mapped.id) : []
    // All of them, under the agent's own reason, unless the one there is stands as the path.
    const listed = files.length > (mapped.path ? 0 : 1) ? files.join('\n') : ''
    const reason = [mapped.reason, listed].filter(Boolean).join('\n')
    const path = mapped.path ?? files[0]
    const request: ApprovalRequest = {
      ...mapped,
      ...(path ? { path } : {}),
      ...(reason ? { reason } : {}),
    }
    const permission = approval.kind === 'permissions' ? approval.params : undefined
    const id = request.id
    // An id collision (a retried command reusing its itemId) would silently
    // drop the earlier responder and leave Codex blocked on it forever.
    const previous = this.#approvals.get(id)
    if (previous) {
      previous.respond(approvalReply(previous, 'deny'))
      this.emit('event', { type: 'approval.resolved', id })
    }
    const pending: PendingApproval = {
      kind,
      respond,
      rpcId,
      ...(context.threadId ? { threadId: context.threadId } : {}),
      ...(context.turnId ? { turnId: context.turnId } : {}),
      ...(permission
        ? {
            permissions: permission.permissions,
            threadId: permission.threadId,
          }
        : {}),
      ...(permission ? { turnId: permission.turnId } : {}),
    }
    // Asked by a turn that started before the chat moved to Full access: that mode would not
    // have asked, so it is allowed as it would have been, without a card.
    if (pending.threadId && !this.#asksIn(pending.threadId, pending)) {
      this.emit('log', `allowed ${kind} request ${id}: the chat is in Full access now`)
      respond(approvalReply(pending, 'approve'))
      return
    }
    this.#approvals.set(id, pending)

    this.emit('event', { type: 'approval.requested', request })
  }

  /** The files of an open `file_change` item: Codex's `item/fileChange/requestApproval` names
      none, so Waiting and other clients would have no file to show. */
  #filesOfChange(turnId: string | undefined, itemId: string): string[] {
    let item = turnId ? this.#openItems.get(turnId)?.get(itemId) : undefined
    if (!item) {
      for (const open of this.#openItems.values()) {
        item = open.get(itemId)
        if (item) break
      }
    }
    if (item?.type !== 'file_change') return []
    const paths: string[] = []
    const seen = new Set<string>()
    // Both sides of each file: a deleted one has no new side, a moved one names two. Only a
    // file's header counts, not a changed line that begins the same way.
    let inHeader = false
    for (const line of (item.text ?? '').split(/\r?\n/)) {
      if (line.startsWith('diff --git ')) inHeader = true
      else if (line.startsWith('@@')) inHeader = false
      if (!inHeader || !/^(?:---|\+\+\+) /.test(line)) continue
      let file = line.slice(4).split('\t')[0]!.trim()
      if (!file || file === '/dev/null') continue
      if (/^[ab]\//.test(file)) file = file.slice(2)
      const key = file.replace(/\\/g, '/').toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      paths.push(file)
    }
    return paths.length > 0 ? paths : item.path ? [item.path] : []
  }

  /**
   * Codex asks before an MCP tool call with an elicitation marked as an
   * approval. Forms an MCP server starts itself have no card yet; they are
   * declined in the elicitation shape, since Codex rejects any other reply.
   */
  #onMcpElicitation(
    params: JsonRpcValue | undefined,
    respond: (result: JsonRpcValue) => void,
    rpcId?: RequestId,
  ): void {
    const parsed = McpToolApprovalParamsSchema.safeParse(params)
    if (!parsed.success) {
      this.emit('log', 'declined unhandled server request: mcpServer/elicitation/request')
      respond(mapMcpToolApprovalResponse('deny', false))
      return
    }
    const { threadId, _meta: meta } = parsed.data
    const turnId = parsed.data.turnId ?? this.#activeTurns.get(threadId)
    const request = mapMcpToolApprovalRequest(parsed.data)
    this.#approvals.set(request.id, {
      kind: request.kind,
      respond,
      rpcId,
      threadId,
      ...(turnId ? { turnId } : {}),
      mcpTool: {
        rememberForSession: [meta.persist ?? []].flat().includes('session'),
      },
    })
    this.emit('event', { type: 'approval.requested', request })
  }

  #onNotification(method: string, params: JsonRpcValue | undefined): void {
    if (isIgnorableCodexNotification(method)) return
    const threadId = notificationThreadId(params)
    if (
      threadId !== undefined &&
      !this.#ownThreads.has(threadId) &&
      !CONNECTION_NOTIFICATIONS.has(method)
    ) {
      this.#onForeignNotification(threadId, method, params)
      return
    }

    const emit = (event: DomainEvent) => this.emit('event', event)
    this.#retries.onNotification(method)

    switch (method) {
      case 'serverRequest/resolved': {
        const p = ServerRequestResolvedSchema.parse(params)
        for (const [id, pending] of this.#approvals) {
          if (
            pending.rpcId !== p.requestId ||
            (pending.threadId !== undefined && pending.threadId !== p.threadId)
          )
            continue
          this.#approvals.delete(id)
          emit({ type: 'approval.resolved', id })
        }
        for (const [id, pending] of this.#userInputs) {
          if (pending.rpcId !== p.requestId || pending.threadId !== p.threadId) continue
          this.#userInputs.delete(id)
          emit({ type: 'user_input.resolved', id })
        }
        return
      }

      case 'skills/changed':
        this.emit('skillsChanged')
        return

      case 'thread/started': {
        const p = ThreadStartedNotificationSchema.parse(params)
        // A subagent's thread; its parent is the chat.
        if (p.thread.parentThreadId && !this.#ownThreads.has(p.thread.id)) {
          this.#subagents.onThreadStarted(p.thread)
          return
        }
        emit({
          type: 'thread.started',
          thread: {
            id: p.thread.id,
            provider: 'codex',
            workspacePath: String(p.thread.cwd ?? ''),
            createdAt: Date.now(),
          },
        })
        return
      }

      case 'turn/started': {
        const p = TurnStartedNotificationSchema.parse(params)
        // An inline review runs its reviewer as a turn inside the review turn. Codex 0.166
        // sends that turn's items under the review turn and never completes it on this
        // thread, so it is not a turn of this chat (fixtures/review-codex-0.166.jsonl).
        if (p.turn.rootTurnId && p.turn.rootTurnId !== p.turn.id) return
        this.#activeTurns.set(p.threadId, p.turn.id)
        this.#noteTurn(p.threadId, p.turn.id)
        this.#turnStartWaiters.get(p.threadId)?.(p.turn.id)
        emit({
          type: 'turn.started',
          turn: {
            id: p.turn.id,
            threadId: p.threadId,
            status: 'running',
            createdAt: Date.now(),
          },
        })
        return
      }

      case 'turn/completed': {
        const p = TurnCompletedNotificationSchema.parse(params)
        const activeTurn = this.#activeTurns.get(p.threadId)
        for (const completed of this.#pendingTurnCompletions) completed.add(p.turn.id)
        if (this.#activeTurns.get(p.threadId) === p.turn.id) this.#activeTurns.delete(p.threadId)
        if (!this.#activeTurns.has(p.threadId)) this.#noteTurn(p.threadId, p.turn.id)
        this.#reviewingTurns.delete(p.turn.id)
        this.#declineOpenRequests(p.threadId, p.turn.id, activeTurn)
        // `inProgress` should not reach us here, but map it rather than crash.
        const status = p.turn.status === 'inProgress' ? 'completed' : p.turn.status
        this.#retries.endTurn(p.turn.id)
        this.#settleOpenItems(p.turn.id, status)
        this.#onTurnCompletedBackground(p.threadId, p.turn.id)
        emit({ type: 'turn.completed', turnId: p.turn.id, status })
        return
      }

      case 'item/started': {
        const p = ItemStartedNotificationSchema.parse(params)
        if (this.#reviewerMessage(p.item, p.turnId)) return
        const item = this.#subagents.onItem(
          p.item,
          mapThreadItem(p.item, {
            turnId: p.turnId,
            status: 'started',
            createdAt: p.startedAtMs,
          }),
        )
        if (!item) return
        // A subagent's item keeps the state its tracker sends; an item without an id
        // cannot be matched to its completion.
        if (item.status === 'started' && !item.subagent && p.item.id !== undefined) {
          const open = this.#openItems.get(p.turnId) ?? new Map<string, Item>()
          open.set(item.id, item)
          this.#openItems.set(p.turnId, open)
        }
        if (p.item.type === 'commandExecution' && p.item.id !== undefined) {
          const commands = this.#turnCommands.get(p.turnId) ?? new Map<string, TrackedCommand>()
          commands.set(p.item.id, {
            threadId: p.threadId,
            turnId: p.turnId,
            itemId: p.item.id,
            ...(p.item.processId ? { processId: p.item.processId } : {}),
            command: p.item.command,
          })
          this.#turnCommands.set(p.turnId, commands)
          this.#terminatedItems.delete(p.item.id)
        }
        emit({ type: 'item.started', item })
        return
      }

      case 'item/completed': {
        const p = ItemCompletedNotificationSchema.parse(params)
        if (this.#reviewerMessage(p.item, p.turnId)) return
        const open = this.#openItems.get(p.turnId)
        const began = p.item.id === undefined ? undefined : open?.get(p.item.id)?.createdAt
        if (p.item.id !== undefined) {
          open?.delete(p.item.id)
          const commands = this.#turnCommands.get(p.turnId)
          commands?.delete(p.item.id)
          if (commands?.size === 0) this.#turnCommands.delete(p.turnId)
          // Before the list loses it. One that is off the list already was read as gone from
          // Codex's own, which says no more than that.
          if (this.#unendedTasks.delete(p.item.id) && p.item.type === 'commandExecution')
            this.emit('backgroundTaskEnded', commandEnd(p.item.id, p.item))
          if (this.#backgroundTerminals.delete(p.item.id)) {
            this.#syncBackgroundState()
          }
        }
        const item = this.#subagents.onItem(
          p.item,
          mapThreadItem(p.item, {
            turnId: p.turnId,
            status: 'completed',
            createdAt: p.completedAtMs,
          }),
        )
        if (!item) return
        // Codex says how long a command ran, but not how long it thought.
        const thought =
          item.type === 'reasoning' && began !== undefined && p.completedAtMs >= began
            ? { durationMs: p.completedAtMs - began }
            : {}
        emit({ type: 'item.completed', item: { ...item, ...thought } })
        return
      }

      case 'item/autoApprovalReview/started': {
        emit({
          type: 'approval.review.started',
          review: mapAutoApprovalReview(GuardianReviewStartedSchema.parse(params)),
        })
        return
      }

      case 'item/autoApprovalReview/completed': {
        emit({
          type: 'approval.review.completed',
          review: mapAutoApprovalReview(GuardianReviewCompletedSchema.parse(params)),
        })
        return
      }

      case 'item/agentMessage/delta': {
        const p = ItemDeltaNotificationSchema.parse(params)
        emit({ type: 'item.delta', turnId: p.turnId, itemId: p.itemId, textDelta: p.delta })
        return
      }

      // Reasoning streams as its own delta channel. Without this the thinking
      // row sits empty until the item completes, which reads as a hang.
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const p = ItemDeltaNotificationSchema.parse(params)
        emit({ type: 'item.delta', turnId: p.turnId, itemId: p.itemId, textDelta: p.delta })
        return
      }

      // The completed item joins summary parts with a blank line; match it live.
      case 'item/reasoning/summaryPartAdded': {
        const p = ReasoningSummaryPartAddedNotificationSchema.parse(params)
        if (p.summaryIndex > 0) {
          emit({ type: 'item.delta', turnId: p.turnId, itemId: p.itemId, textDelta: '\n\n' })
        }
        return
      }

      // Command output, live. A build that prints for a minute should show it
      // printing, not a spinner and then a wall of text.
      case 'item/commandExecution/outputDelta': {
        const p = CommandOutputDeltaNotificationSchema.parse(params)
        const text = p.delta ?? (p.deltaBase64 ? decodeBase64(p.deltaBase64) : '')
        if (text) emit({ type: 'item.delta', turnId: p.turnId, itemId: p.itemId, textDelta: text })
        return
      }

      case 'turn/plan/updated': {
        const p = TurnPlanUpdatedNotificationSchema.parse(params)
        emit({
          type: 'plan.updated',
          turnId: p.turnId,
          steps: p.plan.map((entry) => ({
            text: entry.step,
            status:
              entry.status === 'completed'
                ? 'done'
                : entry.status === 'inProgress'
                  ? 'running'
                  : 'pending',
          })),
        })
        return
      }

      case 'turn/diff/updated': {
        const p = TurnDiffUpdatedNotificationSchema.parse(params)
        emit({ type: 'diff.updated', turnId: p.turnId, diff: p.diff })
        return
      }

      case 'thread/tokenUsage/updated': {
        const p = ThreadTokenUsageUpdatedNotificationSchema.parse(params)
        const model = this.#threadModels.get(p.threadId)
        emit({ type: 'usage.updated', usage: mapCodexUsage(p, model) })
        // Last, so the latest usage a client replays is the context reading.
        const context = mapCodexContextUsage(p, model)
        if (context) emit({ type: 'usage.updated', usage: context })
        return
      }

      case 'account/login/completed': {
        const p = AccountLoginCompletedNotificationSchema.parse(params)
        this.emit('login', p)
        return
      }

      case 'account/rateLimits/updated': {
        const update = this.#liveLimits ? CodexRateLimitUpdateSchema.safeParse(params) : undefined
        // A frame this adapter cannot read still says the limits moved.
        if (!update?.success) {
          this.emit('usageChanged')
          return
        }
        const rows = this.#limitMemory.apply(this.#codexHome, update.data.rateLimits)
        if (rows.length) this.emit('limitsUpdated', rows)
        return
      }

      case 'warning':
        this.emit('log', formatCodexWarning(WarningNotificationSchema.parse(params)))
        return

      case 'error': {
        const p = ErrorNotificationSchema.parse(params)
        const event = mapCodexError(p)
        if (event) {
          emit(event)
          if (p.error.codexErrorInfo === 'unauthorized') this.emit('signedOut')
        } else {
          this.emit('log', `Codex retrying after error: ${p.error.message}`)
          this.#retries.onError(p)
        }
        return
      }

      case 'mcpServer/startupStatus/updated': {
        const p = McpServerStatusUpdatedNotificationSchema.parse(params)
        this.#mcpStartup.set(mcpStartupKey(p.threadId ?? undefined, p.name), mapMcpStartupStatus(p))
        const inventory = this.#mcpInventory.get(p.threadId ?? '')
        if (p.status === 'ready') {
          // A server that just connected reports tools and auth the cached copy lacks.
          this.#mcpInventory.delete(p.threadId ?? '')
          this.#mcpInventoryLoads.delete(p.threadId ?? '')
        } else if (inventory) {
          this.#mcpInventory.set(
            p.threadId ?? '',
            inventory.map((server) =>
              server.id === p.name ? { ...server, startup: mapMcpStartupStatus(p) } : server,
            ),
          )
        }
        this.emit('mcpChanged', p.threadId ? { threadId: p.threadId } : {})
        return
      }

      case 'mcpServer/oauthLogin/completed': {
        const p = McpServerOauthLoginCompletedNotificationSchema.parse(params)
        if (p.success) {
          // The sign-in is the server's, not one chat's: every cached copy is stale.
          this.#mcpInventory.clear()
          this.#mcpInventoryLoads.clear()
        }
        // A completion without a threadId still ends someone's login — match
        // by server name across threads rather than leaving the browser flow
        // finished and the UI waiting forever.
        const key = p.threadId
          ? mcpLoginKey(p.threadId, p.name)
          : [...this.#mcpLogins.keys()].find((candidate) => candidate.endsWith(`\0${p.name}`))
        const loginId = key ? this.#mcpLogins.get(key) : undefined
        if (!key || !loginId) return
        this.#mcpLogins.delete(key)
        this.emit('mcpOAuth', {
          serverId: p.name,
          loginId,
          success: p.success,
          error: p.error ?? null,
        })
        return
      }

      default:
        // Codex emits far more than we consume (realtime audio, MCP progress,
        // etc.). Ignoring the rest is correct; logging it is how we
        // notice when something worth mapping appears.
        this.emit('log', `unmapped notification: ${method}`)
    }
  }

  /**
   * A thread this chat did not start, a subagent's: nothing of it enters the chat. Its
   * progress becomes the snapshot on the item that spawned it.
   */
  #onForeignNotification(threadId: string, method: string, params: JsonRpcValue | undefined): void {
    // Its approvals reached the user like any other, so its finished turn still declines
    // the ones nobody answered.
    if (method === 'turn/completed') {
      const p = TurnCompletedNotificationSchema.parse(params)
      this.#declineOpenRequests(p.threadId, p.turn.id, undefined)
    }
    this.#subagents.onThreadNotification(threadId, method, params)
  }

  /**
   * Follows a turn into and out of review mode and says whether the item is a message of
   * the reviewer. Its prompt is not the user's, and Codex leaves its own messages empty
   * and open; settled with the turn, one would become its answer and fold the review that
   * follows it out of sight.
   */
  #reviewerMessage(item: CodexThreadItem, turnId: string): boolean {
    if (item.type === 'enteredReviewMode') this.#reviewingTurns.add(turnId)
    else if (item.type === 'exitedReviewMode') this.#reviewingTurns.delete(turnId)
    return (
      (item.type === 'agentMessage' || item.type === 'userMessage') &&
      this.#reviewingTurns.has(turnId)
    )
  }

  /**
   * A finished turn leaves none of its work running: the transcript folds a turn's work
   * only once nothing in it is still started. What Codex still reports in progress, such
   * as a server the agent started, did its part of the turn; Codex completes it when its
   * process exits, and that report replaces this one. A stopped turn keeps its unfinished
   * work as it is, which reads as interrupted.
   */
  #settleOpenItems(turnId: string, status: 'completed' | 'failed' | 'interrupted'): void {
    const open = this.#openItems.get(turnId)
    this.#openItems.delete(turnId)
    if (!open || status === 'interrupted') return
    for (const item of open.values()) {
      // Without text, so the output and answer that streamed in stay as they arrived.
      const { text: _streamed, ...started } = item
      // A compaction Codex never finished: the turn says itself how it ended.
      const ended = item.type === 'notice' ? 'failed' : status
      this.emit('event', { type: 'item.completed', item: { ...started, status: ended } })
    }
  }

  /**
   * A turn that ends with unanswered approvals must not leave the thread
   * pinned to 'approval' forever — the request is durably in the event log,
   * so without a resolved event even a restart keeps the ghost card. Decline
   * what nobody answered.
   */
  #declineOpenRequests(threadId: string, turnId: string, activeTurn: string | undefined): void {
    for (const [id, pending] of this.#approvals) {
      if (
        (pending.threadId !== undefined && pending.threadId !== threadId) ||
        (pending.turnId !== undefined && pending.turnId !== turnId) ||
        (pending.turnId === undefined && activeTurn !== undefined && activeTurn !== turnId)
      )
        continue
      this.#approvals.delete(id)
      pending.respond(approvalReply(pending, 'deny'))
      this.emit('event', { type: 'approval.resolved', id })
    }
    for (const [id, pending] of this.#userInputs) {
      if (pending.threadId !== threadId || pending.turnId !== turnId) continue
      this.#userInputs.delete(id)
      pending.respond({ answers: {} })
      this.emit('event', { type: 'user_input.resolved', id })
    }
  }

  #onTurnCompletedBackground(threadId: string, turnId: string): void {
    // An in-flight Stop owns this turn's open commands until its cleanup finishes.
    if (this.#interruptingTurns.has(turnId)) return
    const open = this.#turnCommands.get(turnId)
    if (this.#interruptedTurns.delete(turnId)) {
      if (open?.size && this.#rpc) {
        void this.#terminateTurnCommands(this.#rpc, threadId, turnId)
      }
      return
    }
    let promoted = false
    if (open?.size) {
      for (const cmd of open.values()) {
        this.#backgroundTerminals.set(cmd.itemId, cmd)
        promoted = true
      }
      this.#turnCommands.delete(turnId)
      this.#syncBackgroundState()
    }
    const hasThreadBackground =
      promoted || [...this.#backgroundTerminals.values()].some((cmd) => cmd.threadId === threadId)
    if (hasThreadBackground && this.#rpc) {
      void this.#reconcileBackgroundTerminals(this.#rpc, threadId)
    }
  }

  async #listBackgroundTerminals(
    rpc: CodexRpc,
    threadId: string,
  ): Promise<BackgroundTerminal[] | undefined> {
    const terminals: BackgroundTerminal[] = []
    let cursor: string | undefined
    try {
      do {
        const response = await rpc.request(
          'thread/backgroundTerminals/list',
          { threadId, ...(cursor ? { cursor } : {}) },
          { result: BackgroundTerminalsListResponseSchema, timeoutMs: CONTROL_READ_TIMEOUT_MS },
        )
        if (this.#rpc !== rpc) return undefined
        terminals.push(...response.data)
        cursor = response.nextCursor ?? undefined
      } while (cursor)
      return terminals
    } catch {
      return undefined
    }
  }

  async #terminateProcess(rpc: CodexRpc, threadId: string, processId: string): Promise<boolean> {
    try {
      await rpc.request('thread/backgroundTerminals/terminate', { threadId, processId })
      return true
    } catch (error) {
      if (error instanceof Error && TERMINAL_GONE.test(error.message)) return true
      this.emit(
        'log',
        `Could not terminate Codex background terminal ${processId}: ${error instanceof Error ? error.message : String(error)}`,
      )
      return false
    }
  }

  /**
   * Terminates only the live terminals belonging to the stopped turn; terminals
   * from earlier turns are left untouched. Any command of the stopped turn that
   * could not be terminated is promoted to `#backgroundTerminals` so the user
   * sees it and can stop it individually.
   */
  async #terminateTurnCommands(rpc: CodexRpc, threadId: string, turnId: string): Promise<void> {
    const open = this.#turnCommands.get(turnId)
    if (!open || open.size === 0) return
    const snapshot = [...open.values()]
    const listed = await this.#listBackgroundTerminals(rpc, threadId)
    if (this.#rpc !== rpc) return
    const listedByItemId = new Map(listed?.map((term) => [term.itemId, term]) ?? [])
    const survivors: TrackedCommand[] = []
    for (const cmd of snapshot) {
      if (!this.#turnCommands.get(turnId)?.has(cmd.itemId)) continue
      const live = listedByItemId.get(cmd.itemId)
      const processId = live?.processId ?? cmd.processId
      if (listed !== undefined && !live && !processId) {
        this.#turnCommands.get(turnId)?.delete(cmd.itemId)
        continue
      }
      if (!processId) {
        survivors.push(cmd)
        continue
      }
      const terminated = await this.#terminateProcess(rpc, threadId, processId)
      if (this.#rpc !== rpc) return
      if (terminated) {
        this.#terminatedItems.add(cmd.itemId)
        this.#turnCommands.get(turnId)?.delete(cmd.itemId)
        this.#backgroundTerminals.delete(cmd.itemId)
      } else {
        survivors.push({ ...cmd, processId })
      }
    }
    for (const survivor of survivors) {
      if (!this.#turnCommands.get(turnId)?.has(survivor.itemId)) continue
      this.#turnCommands.get(turnId)?.delete(survivor.itemId)
      this.#backgroundTerminals.set(survivor.itemId, survivor)
    }
    if (this.#turnCommands.get(turnId)?.size === 0) this.#turnCommands.delete(turnId)
    this.#syncBackgroundState()
  }

  async #reconcileBackgroundTerminals(rpc: CodexRpc, threadId: string): Promise<void> {
    const checked = new Set(
      [...this.#backgroundTerminals.values()]
        .filter((cmd) => cmd.threadId === threadId)
        .map((cmd) => cmd.itemId),
    )
    const listed = await this.#listBackgroundTerminals(rpc, threadId)
    if (this.#rpc !== rpc || listed === undefined) return
    const liveIds = new Set<string>()
    for (const term of listed) {
      if (this.#terminatedItems.has(term.itemId)) continue
      if (this.#isOpenTurnCommand(term.itemId)) continue
      liveIds.add(term.itemId)
      const existing = this.#backgroundTerminals.get(term.itemId)
      if (existing) {
        this.#backgroundTerminals.set(term.itemId, {
          ...existing,
          processId: term.processId,
          command: term.command || existing.command,
        })
      } else {
        this.#backgroundTerminals.set(term.itemId, {
          threadId,
          turnId: '',
          itemId: term.itemId,
          processId: term.processId,
          command: term.command,
        })
      }
    }
    for (const itemId of checked) {
      if (!liveIds.has(itemId)) this.#backgroundTerminals.delete(itemId)
    }
    this.#syncBackgroundState()
  }

  #isOpenTurnCommand(itemId: string): boolean {
    for (const commands of this.#turnCommands.values()) {
      if (commands.has(itemId)) return true
    }
    return false
  }

  #syncBackgroundState(): void {
    const tasks: BackgroundRow[] = [...this.#backgroundTerminals.values()].map((cmd) => ({
      id: cmd.itemId,
      description: commandDescription(cmd.command),
      kind: 'command',
    }))
    const agents: BackgroundRow[] = [...this.#subagents.running()]
    const listsChanged =
      !sameRows(tasks, this.#backgroundTaskRows) || !sameRows(agents, this.#backgroundAgentRows)
    if (listsChanged) {
      this.#backgroundTaskRows = tasks
      for (const { id } of tasks) this.#unendedTasks.add(id)
      this.#backgroundAgentRows = agents
      this.emit('backgroundTasksChanged')
    }
    const working = this.hasBackgroundWork()
    if (working !== this.#hadBackgroundWork) {
      this.#hadBackgroundWork = working
      this.emit('backgroundWorkChanged')
    }
  }

  #endBackgroundWork(): void {
    const lost = [
      ...[...this.#backgroundTerminals.values()].map((cmd) => commandDescription(cmd.command)),
      ...this.#subagents.running().map((agent) => agent.description),
    ]
    this.#turnCommands.clear()
    this.#interruptingTurns.clear()
    this.#interruptedTurns.clear()
    this.#terminatedItems.clear()
    this.#backgroundTerminals.clear()
    this.#unendedTasks.clear()
    this.#subagents.endSession()
    this.#syncBackgroundState()
    if (lost.length) this.emit('backgroundTasksLost', lost)
  }
}

function mcpStartupKey(threadId: string | undefined, server: string): string {
  return `${threadId ?? ''}\0${server}`
}

function mcpLoginKey(threadId: string, server: string): string {
  return `${threadId}\0${server}`
}

/** The release in Codex's initialize `userAgent` ("codex_cli_rs/0.166.0 (...)"), as numbers. */
export function codexVersionOf(initialized: unknown): readonly number[] | undefined {
  const agent = (initialized as { userAgent?: unknown } | undefined)?.userAgent
  const match = typeof agent === 'string' ? /\/(\d+)\.(\d+)\.(\d+)/.exec(agent) : null
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined
}

/**
 * Codex 0.166 has a reasoning setting `persistent` beside `ultra` (its ReasoningEffort enum
 * reads none, minimal, low, medium, high, xhigh, max, ultra, persistent): "persistent mode",
 * in which the agent keeps doing useful follow-up work until nothing is left. Its bundled
 * model catalog lists `ultra` as a level but not `persistent`, so a model that offers `ultra`
 * gets `persistent` after it on 0.166 or later. Run once against the service (19 Dec, Codex
 * 0.166.0, `model_reasoning_effort="persistent"`, the default model gpt-6.3-astra): accepted,
 * the header read "reasoning effort: persistent" and the turn answered.
 */
export function withPersistent(
  efforts: string[],
  version: readonly number[] | undefined,
): string[] {
  if (!version || !efforts.includes('ultra') || efforts.includes('persistent')) return efforts
  const [major = 0, minor = 0] = version
  return major > 0 || minor >= 166 ? [...efforts, 'persistent'] : efforts
}
