import { EventEmitter } from 'node:events'
import { mkdirSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  ApprovalDecision,
  ApprovalMode,
  BackgroundTaskKind,
  BackgroundTaskOutcome,
  Capabilities,
  DomainEvent,
  Model,
  ProviderCommand,
  ProviderId,
  Thread,
} from '@harness/contracts'
import { isVoiceMessage, VOICE_MESSAGE_MIME } from '@harness/contracts/voice-message'
import {
  JsonRpcError,
  spawnCli,
  StdioJsonRpc,
  type JsonRpcRequestOptions,
  type JsonRpcValue,
  type ParsedJsonRpcRequestOptions,
  type ServerRequestHandler,
} from '@harness/proc'
import { createHttpMcpBridgeLaunch } from '@harness/proc/mcp-stdio-bridge'
import { patience, type Patience } from '@harness/proc/patience'
import { discoverAgentModels, findAgentSpec, type AcpAgentSpec } from './agents.js'
import {
  askedFor,
  effectiveToolKind,
  grantOf,
  optionFor,
  type PermissionOption,
} from './approvals.js'
import { ACP_CAPABILITIES } from './capabilities.js'
import { LeftRunningCommands } from './left-running.js'
import { mapAcpCommands, skillMentionAsCommand, startsWithAcpCommand } from './commands.js'
import {
  asRecord,
  EXIT_STDERR_CHARS,
  explainExit,
  formatAcpErrorMessage,
  isAuthRequired,
  JSONRPC_INVALID_PARAMS,
  JSONRPC_METHOD_NOT_FOUND,
  missingSession,
  toAcpError,
  toSessionLoadError,
} from './errors.js'
import { Streamer } from './events.js'
import { formAnswer, formQuestions, FormRequestSchema } from './forms.js'
import type { AcpMcpServer } from './mcp.js'
import {
  AcpSubagentTracker,
  AskUserQuestionExtRequestSchema,
  buildXaiQuestionResponse,
  ExitPlanModeExtRequestSchema,
  isWakePromptId,
  mapXaiQuestions,
  PLAN_HANDED_OVER,
  XaiQueueChangedSchema,
  XaiSessionNotificationSchema,
  XaiSessionUpdateSchema,
  type MappedXaiQuestion,
  type XaiSessionUpdate,
  type XaiEndedTask,
  type XaiTaskSnapshot,
} from './xai.js'
import {
  configOptionValues,
  effortConfigOption,
  modeConfigOption,
  modelConfigOption,
  sessionModels,
} from './session-models.js'
import { acpSessionUsage, acpTurnUsage } from './usage.js'
import { touchesOnlyWorkspace } from './workspace-paths.js'
import {
  PROTOCOL_VERSION,
  AuthStatusSchema,
  InitializeResultSchema,
  NewSessionResultSchema,
  SetConfigOptionResultSchema,
  PromptResultSchema,
  RequestPermissionParamsSchema,
  decodeSessionNotification,
  type InitializeResult,
  type NewSessionResult,
  type PermissionOptionKind,
  type PromptResult,
  type SessionConfigOption,
  type ContentBlock,
  type ToolCallFields,
} from './protocol.js'

/**
 * Client for the Agent Client Protocol.
 *
 * The registered agents and Grok's MCP mode share this client. Agent-specific
 * launch commands and model discovery stay in the registry in agents.ts.
 *
 * Verified against gemini-cli in `--experimental-acp` mode; the fixtures in
 * the tests are those captured frames.
 *
 * As with every adapter here, we spawn the vendor's binary and let it
 * authenticate itself. See rules/security.md.
 */

export type AcpAdapterEvents = {
  event: [DomainEvent]
  log: [string]
  disconnected: []
  /** The agent advertised a different command list; read it with `listCommands()`. */
  commandsChanged: []
  /** Whether background work or a follow-up wake turn is still pending changed. */
  backgroundWorkChanged: []
  /** The list of running background tasks or background subagents changed. */
  backgroundTasksChanged: []
  /** How one of the background tasks ended, where the agent says. */
  backgroundTaskEnded: [
    { id: string; how?: BackgroundTaskOutcome; exitCode?: number; output?: string },
  ]
  /** Final task descriptions from a process that ended while background tasks were running. */
  backgroundTasksLost: [readonly string[]]
}

export type AcpStartOptions = {
  instructions?: string | undefined
  approval?: ApprovalMode | undefined
  model?: string | undefined
  effort?: string | undefined
}

export type AcpTurnSettings = {
  model?: string | undefined
  effort?: string | undefined
  /** The turn only plans: it runs read-only (see `AcpLaunchOptions.plan`). */
  plan?: boolean | undefined
}

export type AcpLaunchOptions = {
  name: string
  command: string
  args?: string[]
  /**
   * Launch arguments for a model and effort the agent accepts only at startup.
   * When set, a turn that asks for other settings restarts the agent and
   * reloads its session first.
   */
  argsFor?: (settings: AcpTurnSettings) => string[]
  /** The settings `argsFor` launches with first. */
  settings?: AcpTurnSettings
  spawn?: typeof spawnCli
  provider?: ProviderId
  mcpServers?: AcpMcpServer[]
  /**
   * Pass HTTP MCP servers straight through even when `initialize` omits
   * `mcpCapabilities.http` (verified on `agy acp` 1.5.14).
   */
  assumeHttpMcp?: boolean
  /** Map TasteCode's approval mode onto one of the agent's `mode` config values. */
  modeForApproval?: (approval: ApprovalMode, available: readonly string[]) => string | undefined
  /** Added to the inherited environment, for engines tuned through it. */
  env?: Record<string, string> | undefined
  /**
   * The agent can run a plan turn the instructed way: it has no plan mode of its own, but it
   * asks before every write, so the adapter can keep the turn read-only (edits refused,
   * commands left to the user whatever the access level). Only for an agent known to ask for
   * each one: an agent whose own mode accepts edits silently would write anyway.
   */
  plan?: 'instructed'
  /** Declared subagent progress support when the agent exposes child lifecycle updates. */
  subagents?: Capabilities['subagents']
}

/**
 * TasteCode-managed MCP servers for an agent that advertises its transports.
 * Stdio servers always go; http servers only when the agent's initialize
 * answer says it accepts them, as ACP requires.
 */
export type AcpManagedMcp = { servers: AcpMcpServer[] }

export interface AcpRpc {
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

type AcpLaunchSpec = Pick<
  AcpAgentSpec,
  | 'id'
  | 'name'
  | 'command'
  | 'args'
  | 'env'
  | 'supportedVersion'
  | 'modelConfigId'
  | 'loginArgs'
  | 'loginCommand'
  | 'sessionModels'
>

/** What a session started without a prompt says about the agent. */
export type AcpSessionProbe = { signedIn: boolean; models: Model[] }

/**
 * How long a starting agent may say nothing before it counts as stuck. The first answer is only
 * the program's own start, which took 36 s on a busy PC; opening a chat also starts its tools.
 * One that ends instead is noticed at once.
 */
const START_QUIET_MS = 180_000

/** The agent only tidies up: nothing waits longer than this for it. */
const TIDY_MS = 5_000

/**
 * Where an agent goes from its own plan mode when nobody saw which one it had before. A mode that
 * isn't among them can be one that asks for nothing, which is never chosen for the person. `ask` is
 * the last: some mean by it that they only answer questions and change nothing (Kilo).
 */
const MODES_AFTER_PLAN = ['default', 'normal', 'agent', 'code', 'build', 'act', 'ask']

/** Longest wait for an agent to start and open a probe session. */
const PROBE_TIMEOUT_MS = 120_000
/**
 * How long a signed-in probe answers the next sign-in check or model list,
 * which the app asks for together. A signed-out answer is never reused, so a
 * sign-in just finished in the agent's terminal shows at the next check.
 */
const PROBE_REUSE_MS = 30_000
const probes = new Map<
  string,
  { running: Promise<AcpSessionProbe> } | { at: number; value: AcpSessionProbe }
>()

/**
 * Start a session without a prompt and close the agent again: the session
 * names the models, and an agent that is not signed in refuses it. Runs in a
 * folder of its own, so no project collects these sessions.
 */
export function probeAgentSession(agentId: string): Promise<AcpSessionProbe> {
  const known = probes.get(agentId)
  if (known && 'running' in known) return known.running
  if (known && Date.now() - known.at < PROBE_REUSE_MS) return Promise.resolve(known.value)
  const running = new AcpAdapter(agentId).probeSession()
  const entry = { running }
  probes.set(agentId, entry)
  void running.then(
    (value) => {
      if (probes.get(agentId) !== entry) return
      if (value.signedIn) probes.set(agentId, { at: Date.now(), value })
      else probes.delete(agentId)
    },
    () => {
      if (probes.get(agentId) === entry) probes.delete(agentId)
    },
  )
  return running
}

const COMPLETED_PROMPT_HISTORY_LIMIT = 200
const FINISHED_TASK_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'canceled',
  'killed',
  'stopped',
])
/** How a task ended, by its last snapshot: its status where it was stopped, else its code. */
function endOf(task: XaiEndedTask): AcpAdapterEvents['backgroundTaskEnded'][0] {
  const { task_id: id, exit_code: exitCode, output } = task
  const status = task.status?.toLowerCase()
  const how =
    status === 'killed' || status === 'stopped' || status?.startsWith('cancel')
      ? 'stopped'
      : typeof exitCode === 'number'
        ? exitCode === 0
          ? 'done'
          : 'failed'
        : status === 'completed'
          ? 'done'
          : status === 'failed'
            ? status
            : undefined
  return {
    id,
    ...(how ? { how } : {}),
    ...(typeof exitCode === 'number' ? { exitCode } : {}),
    ...(output ? { output } : {}),
  }
}

const TURN_CONTENT_UPDATES = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
])

type BackgroundRow = {
  id: string
  description: string
  kind?: BackgroundTaskKind
  command?: string
}

type ListedModel = { current: string | undefined; name: string | undefined }

type PendingPermission = {
  respond: (result: JsonRpcValue) => void
  /** The agent's own number for its request, by which it takes it back. */
  rpcId: string | number | undefined
  options: PermissionOption[]
  call: ToolCallFields
  request: Extract<DomainEvent, { type: 'approval.requested' }>['request']
  /** The sub-agent that asks; its request outlives the turn that started it. */
  childId?: string
  /** Asked for a sub-agent that a plan turn started. */
  plan: boolean
}

type PendingQuestion = {
  rpcId?: string | number | undefined
  answer: (answers: Record<string, string[]>) => void
  cancel: () => void
}

function sameBackgroundRows(a: readonly BackgroundRow[], b: readonly BackgroundRow[]): boolean {
  return (
    a.length === b.length &&
    a.every((row, index) => row.id === b[index]!.id && row.description === b[index]!.description)
  )
}

const IMAGE_MIME_TYPES = new Map([
  ['.gif', 'image/gif'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
])

/** A prompt block: ACP's resource link also carries a name and size. */
export type AcpPromptBlock = ContentBlock & { name?: string; size?: number }

/**
 * Builds a session/prompt body. Images go as pixels when the agent negotiated
 * image prompts, and voice messages as sound when it negotiated audio;
 * otherwise, and for every other file, as resource links,
 * which ACP requires every agent to accept ("Baseline agent functionality
 * requires support for ContentBlock::Text and ContentBlock::ResourceLink").
 */
export async function acpPromptContent(
  text: string,
  attachments: string[] = [],
  images = false,
  signal?: AbortSignal,
  audio = false,
): Promise<AcpPromptBlock[]> {
  const blocks: AcpPromptBlock[] = [{ type: 'text', text }]
  for (const file of attachments) {
    signal?.throwIfAborted()
    const mimeType = IMAGE_MIME_TYPES.get(path.extname(file).toLowerCase())
    const uri = pathToFileURL(file).href
    if (audio && isVoiceMessage(file)) {
      blocks.push({
        type: 'audio',
        data: await readFile(file, { encoding: 'base64', signal }),
        mimeType: VOICE_MESSAGE_MIME,
      })
    } else if (images && mimeType) {
      blocks.push({
        type: 'image',
        data: await readFile(file, { encoding: 'base64', signal }),
        mimeType,
        uri,
      })
    } else {
      const { size } = await stat(file)
      blocks.push({
        type: 'resource_link',
        name: path.basename(file),
        uri,
        size,
        ...(mimeType ? { mimeType } : {}),
      })
    }
  }
  return blocks
}

export class AcpAdapter extends EventEmitter<AcpAdapterEvents> {
  #processStop: Promise<void> = Promise.resolve()
  #spec: AcpLaunchSpec
  readonly #spawn: typeof spawnCli
  readonly #provider: ProviderId
  readonly #mcpServers: AcpMcpServer[]
  readonly #managedMcp: AcpMcpServer[]
  readonly #assumeHttpMcp: boolean
  readonly #modeForApproval:
    ((approval: ApprovalMode, available: readonly string[]) => string | undefined) | undefined
  readonly #env: Record<string, string> | undefined
  readonly #plan: 'instructed' | undefined
  readonly #subagentsCapability: Capabilities['subagents'] | undefined
  readonly #argsFor: ((settings: AcpTurnSettings) => string[]) | undefined
  #settings: AcpTurnSettings
  #relaunching = false
  /** Goes up with every dispose, so a launch that was still waiting sees that it was given up. */
  #generation = 0
  /** Called for everything the agent sends while a start waits for its answer (`#answered`). */
  #heard: (() => void) | undefined
  #preparing: AbortController | undefined
  #rpc: AcpRpc | undefined
  #initialize: InitializeResult | undefined
  #hasXaiExtensions = false
  #sessionId: string | undefined
  #threadId: string | undefined
  #loadingSessionId: string | undefined
  #workspacePath = ''
  #model: string | undefined
  #effort: string | undefined
  /** The session's config selects, read from the session itself where it names them. */
  #modelConfigId: string | undefined
  #modelConfigFromFallback = false
  /** What an agent that lists its models the older way, without such a select, runs on now. */
  #listedModel: ListedModel | undefined
  #effortConfigId: string | undefined
  #effortValues: string[] = []
  #modeConfigId: string | undefined
  #modeValues: string[] = []
  /** The agent's current session mode (`plan`, `default`, …) from mode updates or session open. */
  #agentModeId: string | undefined
  /** The last mode it was in that wasn't its plan mode: where it goes back to. */
  #modeBeforePlan: string | undefined
  /** The modes the session named the older way, without a config select. */
  #agentModes: string[] = []
  #streamer: Streamer | undefined
  #activeTurn:
    | { threadId: string; turnId: string; providerInitiated?: boolean; wakePromptId?: string }
    | undefined
  #turnCounter = 0
  #instructions: string | undefined
  #instructionsPending = false
  #approval: ApprovalMode = 'ask'
  /** The turn under way, or the last one, only plans: every write is held (#autoDecision). */
  #planTurn = false
  #images = false
  #audio = false
  /** How the agent opens a saved session again; `resume` doesn't replay it. */
  #reopen: 'session/load' | 'session/resume' | undefined
  /**
   * Permission requests waiting on the user.
   *
   * The agent blocks on the JSON-RPC id until we reply, so the responder is
   * held here rather than answered eagerly — replying early would be answering
   * on the user's behalf, which is the one thing an approval must never do.
   */
  #pendingApprovals = new Map<string, PendingPermission>()
  /** Turns the user stopped: what they and their sub-agents still ask for is refused. */
  #stoppedTurns = new Set<string>()
  /** `_x.ai/exit_plan_mode` requests waiting on the user to approve or revise the plan. */
  #pendingPlanExits = new Map<string, (result: JsonRpcValue) => void>()
  /** What was allowed for the session where the agent itself keeps no such answer (`grantOf`). */
  readonly #grants = new Set<string>()
  /** Questions of the agent (`_x.ai/ask_user_question`, `elicitation/create`) not answered yet. */
  #pendingUserInputs = new Map<string, PendingQuestion>()
  /** Subagent spawn calls and child session progress for the active process. */
  #subagents: AcpSubagentTracker
  /** Running stoppable background commands/monitors reported by the agent. */
  #backgroundTaskMap = new Map<string, BackgroundRow>()
  /** What an agent that reports no such task left running (a dev server). */
  readonly #leftRunning = new LeftRunningCommands({
    pid: () => this.#pid,
    changed: (ended) => {
      for (const id of ended) this.emit('backgroundTaskEnded', { id })
      this.#emitBackgroundState()
    },
  })
  /** The agent's process. */
  #pid: number | undefined
  /** Running background subagents reported via `background_tasks` (`kind: 'subagent'`). */
  #reportedBackgroundAgents = new Map<string, BackgroundRow>()
  // A spawn stays active until its matching finish, even if a task list arrives in between.
  #spawnedBackgroundAgents = new Map<string, BackgroundRow>()
  #lastBackgroundTasks: BackgroundRow[] = []
  /** Every task that was in that map and whose end the agent has not told yet. */
  readonly #listedTasks = new Set<string>()
  #lastBackgroundAgents: BackgroundRow[] = []
  #lastHasBackgroundWork = false
  /** Background task/subagent completions that promised an agent-initiated wake turn. */
  #pendingWakes = 0
  /** The promises already open when the user's running turn started. */
  #wakesBeforeTurn = 0
  /** Prompt id advertised by `_x.ai/queue/changed` for an incoming wake turn. */
  #queuedWakePromptId: string | undefined
  /** Prompt ids already reported finished, so late frames never reopen a closed turn. */
  #completedPromptIds = new Set<string>()
  /** The agent's last advertised commands; it sends them right after session/new. */
  #commands: ProviderCommand[] = []
  #commandsKey = '[]'

  constructor(agentId: string, launch?: AcpLaunchOptions, managedMcp?: AcpManagedMcp) {
    super()
    this.#subagents = new AcpSubagentTracker(
      (event) => this.emit('event', event),
      (childId) => this.#cancelApprovals((pending) => pending.childId === childId),
    )
    this.#managedMcp = managedMcp?.servers ?? []
    this.#spawn = launch?.spawn ?? spawnCli
    this.#provider = launch?.provider ?? 'acp'
    this.#mcpServers = launch?.mcpServers ?? []
    this.#assumeHttpMcp = launch?.assumeHttpMcp ?? false
    this.#modeForApproval = launch?.modeForApproval
    this.#env = launch?.env
    this.#plan = launch?.plan
    this.#subagentsCapability = launch?.subagents
    this.#argsFor = launch?.argsFor
    this.#settings = { ...launch?.settings }
    if (launch) {
      this.#spec = {
        id: agentId,
        name: launch.name,
        command: launch.command,
        args: launch.args ?? [],
      }
      return
    }
    const spec = findAgentSpec(agentId)
    if (!spec) throw new Error(`unknown ACP agent "${agentId}"`)
    this.#spec = spec
  }

  /** Whether the connected agent can reload this session after its process ends. */
  get resumable(): boolean {
    return this.#reopen !== undefined
  }

  get capabilities(): Capabilities {
    const subagents =
      this.#subagentsCapability ??
      (this.#provider === 'grok' || this.#hasXaiExtensions ? 'progress' : undefined)
    return {
      ...ACP_CAPABILITIES,
      images: this.#images,
      imageFiles: true,
      ...(this.#plan ? { plan: this.#plan } : {}),
      ...(subagents ? { subagents } : {}),
    }
  }

  async startThread(workspacePath: string, options: AcpStartOptions = {}): Promise<Thread> {
    this.#prepareSession(options, Boolean(options.instructions))
    const rpc = await this.#connect(workspacePath)

    const session = await this.#answered(
      rpc.request(
        'session/new',
        { cwd: workspacePath, mcpServers: this.#sessionMcpServers() },
        { result: NewSessionResultSchema },
      ),
      START_QUIET_MS,
    ).catch((cause) => {
      // Agents report an expired or missing login as a bare protocol error,
      // and Grok packs API/auth reasons inside JsonRpcError.data while leaving
      // the top-level message as "Internal error".
      if (isAuthRequired(cause)) throw new Error(this.#notSignedIn())
      throw toAcpError(cause, () => this.#notSignedIn())
    })
    if (!session.sessionId) throw new Error(`${this.#spec.name} started no session`)
    this.#sessionId = session.sessionId
    return this.#finishSessionOpen(session.sessionId, workspacePath, session, options)
  }

  async resumeThread(
    threadId: string,
    workspacePath: string,
    options: AcpStartOptions = {},
  ): Promise<Thread> {
    this.#prepareSession(options, false)
    const sessionId = parseAcpThreadId(threadId, this.#spec.id)
    const rpc = await this.#connect(workspacePath)
    if (!this.#reopen) {
      await this.dispose()
      // To the chat this is a session that is gone: a new one takes the conversation over.
      throw missingSession(`${this.#spec.name} cannot open a saved session again`)
    }
    const reloaded = await this.#loadAcpSession(rpc, sessionId, workspacePath)
    return this.#finishSessionOpen(sessionId, workspacePath, reloaded, options)
  }

  #prepareSession(options: AcpStartOptions, instructionsPending: boolean): void {
    this.#preparing?.abort()
    this.#setApproval(options.approval)
    this.#instructions = options.instructions
    this.#instructionsPending = instructionsPending
    this.#model = options.model
    this.#effort = options.effort
  }

  async #finishSessionOpen(
    sessionId: string,
    workspacePath: string,
    session: NewSessionResult | undefined,
    options: AcpStartOptions,
  ): Promise<Thread> {
    this.#threadId = `acp-${this.#spec.id}-${sessionId}`
    this.#recordConfigOptions(session)
    await this.#answered(this.#selectStartSettings(options), START_QUIET_MS)
    return { id: this.#threadId, provider: this.#provider, workspacePath, createdAt: Date.now() }
  }

  async #loadAcpSession(
    rpc: AcpRpc,
    sessionId: string,
    workspacePath: string,
  ): Promise<NewSessionResult | undefined> {
    this.#agentModeId = undefined
    this.#loadingSessionId = sessionId
    try {
      const loaded = await this.#answered(
        rpc.request(this.#reopen ?? 'session/load', {
          sessionId,
          cwd: workspacePath,
          mcpServers: this.#sessionMcpServers(),
        }),
        START_QUIET_MS,
      )
      this.#sessionId = sessionId
      const parsed = NewSessionResultSchema.safeParse(loaded ?? {})
      if (parsed.success) this.#recordModes(parsed.data)
      return parsed.success ? parsed.data : undefined
    } catch (cause) {
      throw toSessionLoadError(cause, workspacePath, () => this.#notSignedIn())
    } finally {
      this.#loadingSessionId = undefined
    }
  }

  async sendTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    settings: AcpTurnSettings = {},
  ): Promise<string> {
    if (!this.#rpc || !this.#sessionId) throw new Error('session not started')
    if (this.#activeTurn || this.#relaunching || this.#preparing)
      throw new Error('ACP already has a running turn')
    const reservation = new AbortController()
    this.#preparing = reservation
    try {
      return await this.#sendPreparedTurn(threadId, text, attachments, settings, reservation)
    } finally {
      if (this.#preparing === reservation) this.#preparing = undefined
    }
  }

  /**
   * Restarts the agent for a changed model or effort before the turn is put together, so
   * what the restart ended is told with this message and not with the one after it.
   */
  prepareTurn(_threadId: string, settings: AcpTurnSettings = {}): Promise<void> | undefined {
    if (!this.#rpc || !this.#sessionId || !this.#relaunchesFor(settings)) return undefined
    if (this.#activeTurn || this.#relaunching || this.#preparing)
      throw new Error('ACP already has a running turn')
    return this.#applySettings(settings)
  }

  #relaunchesFor(settings: AcpTurnSettings): boolean {
    return (
      this.#argsFor !== undefined &&
      ((settings.model ?? this.#settings.model) !== this.#settings.model ||
        (settings.effort ?? this.#settings.effort) !== this.#settings.effort)
    )
  }

  async #sendPreparedTurn(
    threadId: string,
    text: string,
    attachments: string[],
    settings: AcpTurnSettings,
    reservation: AbortController,
  ): Promise<string> {
    await this.#applySettings(settings)
    const plan = settings.plan === true
    if (plan && !this.#plan) throw new Error(`${this.#spec.name} has no plan mode here`)
    if (plan !== this.#planTurn) {
      // An agent whose mode answers writes itself asks again for the plan turn.
      await this.#selectSessionMode(plan ? 'ask' : this.#approval)
      this.#planTurn = plan
    }
    const rpc = this.#rpc
    if (!rpc || !this.#sessionId) throw new Error('session not started')
    // If the session is stuck in the agent's own plan mode (for example from an
    // earlier plan turn or a resumed session saved in plan mode), switch it back
    // to default mode before starting an ordinary build turn.
    if (!plan && this.#agentModeId === 'plan') await this.#leaveAgentPlanMode(rpc)

    // A skill picked as `$name` runs as the agent's own `/name` command.
    const message = skillMentionAsCommand(text, this.#commands)
    // An agent runs a slash command only when the prompt starts with it, so a
    // command goes alone and the instructions wait for the next prompt.
    const withInstructions = Boolean(
      this.#instructionsPending && this.#instructions && !startsWithAcpCommand(message),
    )
    const prompt = withInstructions
      ? `<system-instructions>\n${this.#instructions}\n</system-instructions>\n\n${message}`
      : message
    // Read and validate attachments before opening the turn. A preparation
    // error must reject sendTurn without leaving a started turn orphaned.
    const sessionId = this.#sessionId
    const promptContent = await acpPromptContent(
      prompt,
      attachments,
      this.#images,
      reservation.signal,
      this.#audio,
    )
    if (
      reservation.signal.aborted ||
      this.#preparing !== reservation ||
      rpc !== this.#rpc ||
      sessionId !== this.#sessionId
    )
      throw new Error('ACP prompt preparation was interrupted')

    const { turnId, streamer } = this.#openTurn(threadId)

    // Deliberately not awaited inline: updates stream in while this is pending,
    // and the caller needs the turn id now to route them.
    if (withInstructions) this.#instructionsPending = false
    void rpc
      .request(
        'session/prompt',
        {
          sessionId,
          prompt: promptContent,
        },
        { result: PromptResultSchema },
      )
      .then((result) => this.#finishTurn(threadId, turnId, result, streamer))
      .catch((cause) => {
        if (this.#streamer !== streamer) return
        // An agent may accept the session and refuse only the prompt (Kimi
        // checks one sign-in for session/new and its model provider's own on
        // the turn), and Grok carries the real error text in JsonRpcError.data.
        this.#completeTurn(
          threadId,
          turnId,
          'error',
          formatAcpErrorMessage(cause, () => this.#notSignedIn()),
        )
      })

    return turnId
  }

  async #leaveAgentPlanMode(rpc: AcpRpc): Promise<void> {
    const bySelect = this.#modeConfigId !== undefined && this.#modeValues.includes('plan')
    const modes = bySelect ? this.#modeValues : this.#agentModes
    const before = this.#modeBeforePlan
    // One that named no modes knows `default`, as the first agents of the protocol did.
    const mode =
      modes.length === 0
        ? 'default'
        : before && modes.includes(before)
          ? before
          : MODES_AFTER_PLAN.find((one) => modes.includes(one))
    if (!mode) return
    try {
      if (bySelect) await this.#setConfigOption(this.#modeConfigId, mode)
      else await rpc.request('session/set_mode', { sessionId: this.#sessionId, modeId: mode })
    } catch {
      // It goes on in the mode it has and says so itself.
    }
    this.#agentModeId = mode
  }

  /** What the user can do when the agent says it has no login. */
  #notSignedIn(): string {
    const { name, command, loginCommand = command, loginArgs = [] } = this.#spec
    // One the user added by its command signs in however it does: nothing here knows how.
    if (this.#provider === 'acp' && !findAgentSpec(this.#spec.id))
      return `${name} is not signed in. Sign in with it in a terminal, then try again.`
    const login = [loginCommand, ...loginArgs].join(' ')
    return `${name} is not signed in. Sign in under Settings › Accounts, or run \`${login}\` in a terminal.`
  }

  async interrupt(): Promise<void> {
    this.#preparing?.abort()
    if (!this.#rpc || !this.#sessionId) return
    // A notification, not a request: the agent acknowledges by resolving the
    // in-flight prompt with `cancelled`, not by replying to this.
    this.#rpc.notify('session/cancel', { sessionId: this.#sessionId })
    for (const turnId of this.#activeTurn
      ? [this.#activeTurn.turnId]
      : this.#subagents.turnsWithRunningChildren()) {
      this.#stoppedTurns.add(turnId)
    }
    // An agent blocked on a permission request or question cannot resolve that
    // prompt, so the client cancels each waiting request after session/cancel.
    this.#cancelPendingRequests()
  }

  respondToApproval(approvalId: string, decision: ApprovalDecision): void {
    const respondPlan = this.#pendingPlanExits.get(approvalId)
    if (respondPlan) {
      this.#pendingPlanExits.delete(approvalId)
      const outcome =
        decision === 'approve' || decision === 'approve-session'
          ? 'approved'
          : decision === 'abort'
            ? 'abandoned'
            : 'revise'
      if (outcome !== 'revise') this.#agentModeId = 'default'
      respondPlan({ outcome, feedback: null })
      this.emit('event', { type: 'approval.resolved', id: approvalId })
      if (decision === 'abort') void this.interrupt()
      return
    }

    const pending = this.#pendingApprovals.get(approvalId)
    if (!pending) return
    this.#pendingApprovals.delete(approvalId)

    if (
      decision === 'approve-session' &&
      !pending.options.some((option) => option.kind === 'allow_always' && option.optionId)
    ) {
      const grant = grantOf(pending.call)
      if (grant) this.#grants.add(grant)
    }
    const optionId = optionFor(pending.options, decision)
    pending.respond(
      optionId
        ? { outcome: { outcome: 'selected', optionId } }
        : // No matching option means we cannot express the answer. Cancelling is
          // the safe reading: it does not proceed.
          { outcome: { outcome: 'cancelled' } },
    )
    this.emit('event', { type: 'approval.resolved', id: approvalId })

    if (decision === 'abort') void this.interrupt()
  }

  /** Answers a question of the agent that waits. */
  respondToUserInput(requestId: string, answers: Record<string, string[]>): void {
    const pending = this.#pendingUserInputs.get(requestId)
    if (!pending) return
    this.#pendingUserInputs.delete(requestId)
    pending.answer(answers)
    this.emit('event', { type: 'user_input.resolved', id: requestId })
  }

  /** Live access-level change; read again for every permission request. */
  setApproval(approval: ApprovalMode | undefined): void | Promise<void> {
    this.#setApproval(approval)
    // A plan turn keeps the mode that asks; the new level applies once a turn leaves plan mode.
    if (this.#modeConfigId && this.#rpc && this.#sessionId && !this.#planTurn) {
      return this.#selectSessionMode(this.#approval).then(() => this.#allowWhatNoLongerAsks())
    }
    this.#allowWhatNoLongerAsks()
  }

  /**
   * Requests that already wait and that the new mode would not have shown (`#autoDecision`
   * allows them now) are allowed as it would have allowed them; the rest keep waiting. Only
   * ever an allow: nothing waiting is refused for the person.
   */
  #allowWhatNoLongerAsks(): void {
    if (!this.#planTurn && this.#approval === 'full') {
      for (const [id, respondPlan] of this.#pendingPlanExits) {
        this.#pendingPlanExits.delete(id)
        this.#agentModeId = 'default'
        respondPlan({ outcome: 'approved', feedback: null })
        this.emit('event', { type: 'approval.resolved', id, by: 'mode', mode: this.#approval })
      }
    }
    for (const [id, pending] of this.#pendingApprovals) {
      if (this.#autoDecision(pending.call, pending.plan) !== 'allow_once') continue
      const optionId = pending.options.find((option) => option.kind === 'allow_once')?.optionId
      if (!optionId) continue
      this.#pendingApprovals.delete(id)
      pending.respond({ outcome: { outcome: 'selected', optionId } })
      this.emit('event', { type: 'approval.resolved', id, by: 'mode', mode: this.#approval })
    }
  }

  /**
   * Whether the agent still has background tasks, background subagents, or a
   * pending/running wake turn after the user's turn ended.
   */
  hasBackgroundWork(): boolean {
    return this.#leftRunning.rows().length > 0 || this.reportsBackgroundWork()
  }

  /** A command the app itself found running is news to the agent: no turn follows its end. */
  reportsBackgroundWork(): boolean {
    return (
      this.#backgroundTaskMap.size > 0 ||
      this.#allBackgroundAgents().length > 0 ||
      this.#pendingWakes > 0 ||
      this.#activeTurn?.providerInitiated === true
    )
  }

  onBackgroundWorkChanged(listener: () => void): () => void {
    this.on('backgroundWorkChanged', listener)
    return () => this.off('backgroundWorkChanged', listener)
  }

  /** Running background shell commands/monitors the user can inspect and stop. */
  backgroundTasks(): ReadonlyArray<{ id: string; description: string }> {
    return this.#allBackgroundTasks()
  }

  /** Running background subagents in this agent process. */
  backgroundAgents(): ReadonlyArray<{ id: string; description: string }> {
    return this.#allBackgroundAgents()
  }

  onBackgroundTasksChanged(listener: () => void): () => void {
    this.on('backgroundTasksChanged', listener)
    return () => this.off('backgroundTasksChanged', listener)
  }

  onBackgroundTaskEnded(listener: (...end: AcpAdapterEvents['backgroundTaskEnded']) => void): void {
    this.on('backgroundTaskEnded', listener)
  }

  onBackgroundTasksLost(listener: (tasks: readonly string[]) => void): () => void {
    this.on('backgroundTasksLost', listener)
    return () => this.off('backgroundTasksLost', listener)
  }

  /** Stops one running background task (`_x.ai/task/kill`); already ended is a no-op. */
  async stopBackgroundTask(taskId: string): Promise<void> {
    if (this.#leftRunning.has(taskId)) return this.#leftRunning.stop(taskId)
    if (!this.#backgroundTaskMap.has(taskId) || !this.#rpc || !this.#sessionId) return
    await this.#rpc.request('_x.ai/task/kill', {
      sessionId: this.#sessionId,
      taskId,
      source: 'user',
    })
    if (this.#backgroundTaskMap.delete(taskId)) this.#emitBackgroundState()
  }

  onDisconnected(listener: () => void): () => void {
    this.on('disconnected', listener)
    return () => this.off('disconnected', listener)
  }

  async listModels(): Promise<Model[]> {
    if (!this.#spec.sessionModels) return discoverAgentModels(this.#spec.id)
    // Not signed in: no models yet. Signing in invalidates the list.
    return (await probeAgentSession(this.#spec.id)).models
  }

  /** One session without a prompt, then the agent is closed; see `probeAgentSession`. */
  async probeSession(): Promise<AcpSessionProbe> {
    const folder = path.join(tmpdir(), 'tastecode-acp-probe')
    mkdirSync(folder, { recursive: true })
    let limit: Patience | undefined
    const deadline = new Promise<never>((_, reject) => {
      limit = patience(PROBE_TIMEOUT_MS, () =>
        reject(new Error(`${this.#spec.name} did not open a session in time`)),
      )
    })
    const probe = async (): Promise<AcpSessionProbe> => {
      const rpc = await this.#connect(folder)
      try {
        // One that can say so without a session is asked first.
        if (this.#initialize?.agentCapabilities?.auth?.status) {
          const { state } = await rpc
            .request('auth/status', {}, { result: AuthStatusSchema })
            .catch(() => ({ state: undefined }))
          if (state === 'unauthenticated') return { signedIn: false, models: [] }
        }
        const session = await rpc.request(
          'session/new',
          { cwd: folder, mcpServers: [] },
          { result: NewSessionResultSchema },
        )
        await this.#dropSession(rpc, session.sessionId)
        const models = sessionModels(session)
        // ACP names no model that hears: the agent answers for all of its own.
        return {
          signedIn: true,
          models: this.#audio ? models.map((model) => ({ ...model, audio: true })) : models,
        }
      } catch (cause) {
        if (isAuthRequired(cause)) return { signedIn: false, models: [] }
        throw cause
      }
    }
    try {
      return await Promise.race([probe(), deadline])
    } finally {
      limit?.end()
      await this.dispose()
    }
  }

  /**
   * A session nobody asked for is taken out of the agent's own history again, where the agent
   * can do that, so its list of chats doesn't fill with empty ones.
   */
  async #dropSession(rpc: AcpRpc, sessionId: string | undefined): Promise<void> {
    const can = this.#initialize?.agentCapabilities?.sessionCapabilities
    const method = can?.delete ? 'session/delete' : can?.close ? 'session/close' : undefined
    if (!method || !sessionId) return
    await rpc.request(method, { sessionId }, { timeoutMs: TIDY_MS }).catch((cause: unknown) => {
      this.emit('log', `${this.#spec.name} kept an empty session: ${String(cause)}`)
    })
  }

  /** Commands and skills the agent runs itself when a message starts with `/name`. */
  async listCommands(_threadId?: string): Promise<ProviderCommand[]> {
    return [...this.#commands]
  }

  onCommandsChanged(listener: () => void): () => void {
    this.on('commandsChanged', listener)
    return () => this.off('commandsChanged', listener)
  }

  /** `main`: a running sub-agent's requests stay open; it goes on after the turn. */
  #clearTurn(
    toolStatus: 'completed' | 'failed' = 'failed',
    requests: 'all' | 'main' = 'all',
  ): void {
    this.#finishStreamer(toolStatus)
    this.#activeTurn = undefined
    this.#cancelPendingRequests(requests)
    this.#emitBackgroundState()
  }

  /** Complete the ACP initialize handshake without creating a paid session. */
  async verifyCompatibility(workspacePath: string): Promise<{
    protocolVersion?: number
    agentName?: string
    agentVersion?: string
  }> {
    await this.#connect(workspacePath)
    const initialize = this.#initialize
    const protocolVersion = initialize?.protocolVersion
    const agentName = initialize?.agentInfo?.name
    const agentVersion = initialize?.agentInfo?.version
    return {
      ...(protocolVersion !== null && protocolVersion !== undefined ? { protocolVersion } : {}),
      ...(agentName ? { agentName } : {}),
      ...(agentVersion ? { agentVersion } : {}),
    }
  }

  dispose(): Promise<void> {
    this.#generation += 1
    this.#preparing?.abort()
    this.#preparing = undefined
    this.#clearTurn()
    this.#endBackgroundWork()
    const stopped = this.#rpc ? Promise.resolve(this.#rpc.dispose()) : this.#processStop
    this.#rpc = undefined
    this.#initialize = undefined
    this.#hasXaiExtensions = false
    this.#sessionId = undefined
    this.#threadId = undefined
    this.#loadingSessionId = undefined
    this.#model = undefined
    this.#effort = undefined
    this.#modelConfigId = undefined
    this.#listedModel = undefined
    this.#recordEffort(undefined)
    this.#modeConfigId = undefined
    this.#modeValues = []
    this.#agentModeId = undefined
    this.#modeBeforePlan = undefined
    this.#agentModes = []
    this.#reopen = undefined
    this.#completedPromptIds.clear()
    this.#stoppedTurns.clear()
    this.#commands = []
    this.#commandsKey = '[]'
    this.#processStop = stopped
    return stopped
  }

  /** Restart with launch-only settings, opening the same session again. */
  async #applySettings(settings: AcpTurnSettings): Promise<void> {
    if (!this.#argsFor) {
      // An agent that selects its model or effort in-session (Kimi, Antigravity)
      // switches without a relaunch; skipping this silently kept the start settings.
      if (
        settings.model &&
        settings.model !== this.#model &&
        (this.#modelConfigId || this.#listedModel)
      ) {
        await this.#selectSessionModel(settings.model)
        this.#model = settings.model
        // Another model starts with an effort of its own.
        this.#effort = undefined
      }
      if (settings.effort && settings.effort !== this.#effort && this.#effortConfigId) {
        await this.#selectEffort(settings.effort)
        this.#effort = settings.effort
      }
      return
    }
    const next = {
      model: settings.model ?? this.#settings.model,
      effort: settings.effort ?? this.#settings.effort,
    }
    if (!this.#relaunchesFor(settings)) return
    if (!this.#reopen) {
      throw new Error(
        `${this.#spec.name} cannot reload this chat, so it keeps the model and effort it started with. Start a new chat to change them.`,
      )
    }
    const sessionId = this.#sessionId!
    const previous = this.#rpc
    const generation = this.#generation
    this.#relaunching = true
    this.#cancelPendingRequests()
    this.#rpc = undefined
    this.#sessionId = undefined
    this.#endBackgroundWork(true)
    try {
      await previous?.dispose()
      this.#settings = next
      const rpc = await this.#connect(this.#workspacePath, generation)
      if (!this.#reopen) throw new Error(`${this.#spec.name} no longer supports session resume`)
      await this.#loadAcpSession(rpc, sessionId, this.#workspacePath)
      this.#model = next.model
    } catch (error) {
      // The old process is gone. Report the session lost so it is resumed afresh.
      await this.dispose()
      this.emit('disconnected')
      throw error
    } finally {
      this.#relaunching = false
    }
  }

  async #connect(workspacePath: string, generation = this.#generation): Promise<AcpRpc> {
    this.#workspacePath = workspacePath
    const args = this.#argsFor ? this.#argsFor(this.#settings) : this.#spec.args
    // A second connect (retry after a failed resume, say) must not orphan the
    // agent process the first one spawned.
    await this.#rpc?.dispose()
    // Ending the process before can take seconds. After a dispose nothing would end this one.
    if (generation !== this.#generation) {
      throw new Error(`${this.#spec.name} stopped while it was starting.`)
    }
    let stderr = ''
    const child = this.#spawn(this.#spec.command, args, {
      cwd: workspacePath,
      ...(this.#spec.env || this.#env ? { env: { ...this.#spec.env, ...this.#env } } : {}),
    })
    this.#pid = child.pid
    const rpc = new StdioJsonRpc(child, this.#spec.name, {
      onFailure: (error) => {
        explainExit(error, stderr, {
          starting: this.#rpc !== rpc || !this.#sessionId,
          secrets: [...this.#mcpServers, ...this.#managedMcp].flatMap((server) =>
            ('env' in server ? server.env : server.headers).map(({ value }) => value),
          ),
        })
        if (this.#rpc !== rpc) return
        this.#rpc = undefined
        this.#sessionId = undefined
        const turn = this.#activeTurn
        this.#clearTurn()
        this.#endBackgroundWork()
        if (turn) {
          this.emit('event', {
            type: 'thread.error',
            threadId: turn.threadId,
            message: error.message,
          })
          this.emit('event', { type: 'turn.completed', turnId: turn.turnId, status: 'failed' })
        }
        this.#processStop = Promise.resolve(rpc.dispose())
        this.emit('disconnected')
      },
    })
    this.#rpc = rpc
    rpc.onStderr((text) => {
      stderr = (stderr + text).slice(-EXIT_STDERR_CHARS)
      this.emit('log', text.trimEnd())
    })
    rpc.onNotification((method, params) => {
      this.#heard?.()
      this.#onNotification(method, params)
    })
    rpc.onServerRequest((method, params, respond, requestId) => {
      this.#heard?.()
      this.#onRequest(method, params, respond, requestId)
    })
    const init = await this.#answered(
      rpc.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            // Its questions come as forms. An address to open is not taken: nothing here
            // could show what stands behind it before the person says yes.
            elicitation: { form: {} },
          },
          clientInfo: { name: 'tastecode', version: '0.0.0' },
        },
        { result: InitializeResultSchema },
      ),
      START_QUIET_MS,
    )
    this.#initialize = init
    this.#leftRunning.ready()
    if (init.protocolVersion !== undefined && init.protocolVersion !== PROTOCOL_VERSION) {
      this.emit(
        'log',
        `${this.#spec.name} speaks ACP ${init.protocolVersion}, this adapter was written for ${PROTOCOL_VERSION}`,
      )
    }
    const version = init.agentInfo?.version
    if (
      version &&
      this.#spec.supportedVersion &&
      !version.startsWith(this.#spec.supportedVersion)
    ) {
      this.emit(
        'log',
        `${this.#spec.name} ${version} is outside verified ${this.#spec.supportedVersion}.x`,
      )
    }
    this.#images = init.agentCapabilities?.promptCapabilities?.image ?? false
    this.#audio = init.agentCapabilities?.promptCapabilities?.audio ?? false
    this.#reopen = init.agentCapabilities?.loadSession
      ? 'session/load'
      : init.agentCapabilities?.sessionCapabilities?.resume
        ? 'session/resume'
        : undefined
    const capMeta = init.agentCapabilities?._meta
    this.#hasXaiExtensions =
      capMeta !== undefined && Object.keys(capMeta).some((key) => key.startsWith('x.ai/'))
    return rpc
  }

  /**
   * What a start waits for. An agent that said nothing at all for `quietMs` is not going to
   * answer any more: its process ends and the chat says so, where it would otherwise connect
   * for ever and keep every later prompt waiting. Whatever the agent sends meanwhile, such as
   * a long chat it replays, gives it the full time again.
   */
  async #answered<T>(answer: Promise<T>, quietMs: number): Promise<T> {
    let silence: Patience | undefined
    let stuck = false
    const quiet = new Promise<never>((_, reject) => {
      silence = patience(quietMs, () => {
        stuck = true
        reject(new Error(`${this.#spec.name} did not answer in time. Try again.`))
      })
    })
    this.#heard = () => silence?.refresh()
    try {
      return await Promise.race([answer, quiet])
    } finally {
      silence?.end()
      this.#heard = undefined
      if (stuck) await this.dispose()
    }
  }

  /**
   * The launch's servers plus managed servers. When the agent does not accept
   * HTTP MCP servers natively, HTTP entries are bridged over stdio so engines
   * that speak only stdio still reach TasteCode's agent tools.
   */
  #sessionMcpServers(): AcpMcpServer[] {
    const all = [...this.#mcpServers, ...this.#managedMcp]
    if (all.length === 0) return all
    const acceptsHttp =
      this.#assumeHttpMcp || this.#initialize?.agentCapabilities?.mcpCapabilities?.http === true
    if (acceptsHttp) return all
    return all.map((server) => {
      if (!('type' in server)) return server
      const headers = Object.fromEntries(server.headers.map((entry) => [entry.name, entry.value]))
      const bridge = createHttpMcpBridgeLaunch({ url: server.url, headers })
      return {
        name: server.name,
        command: bridge.command,
        args: bridge.args,
        env: Object.entries(bridge.env).map(([name, value]) => ({ name, value })),
      }
    })
  }

  #recordConfigOptions(data: NewSessionResult | undefined): void {
    const discovered = data ? modelConfigOption(data)?.id : undefined
    const listed = discovered ? undefined : data?.models
    const current = listed?.currentModelId
    this.#listedModel = listed?.availableModels?.length
      ? {
          current,
          name: listed.availableModels.find((model) => model.modelId === current)?.name ?? current,
        }
      : undefined
    this.#modelConfigId = discovered ?? (this.#listedModel ? undefined : this.#spec.modelConfigId)
    this.#modelConfigFromFallback = !discovered && Boolean(this.#modelConfigId)
    this.#recordEffort(data)
    if (data) this.#recordModes(data)
  }

  #recordModes({ modes, configOptions }: NewSessionResult): void {
    const select = modeConfigOption({ configOptions })
    this.#modeConfigId = select?.id
    this.#modeValues = configOptionValues(select)
    this.#agentModes = (modes?.availableModes ?? []).flatMap(({ id }) => id ?? [])
    const current = modes?.currentModeId ?? select?.currentValue
    if (typeof current === 'string') this.#noteAgentMode(current)
  }

  #noteAgentMode(mode: string): void {
    this.#agentModeId = mode
    if (mode !== 'plan') this.#modeBeforePlan = mode
  }

  /**
   * The agent changed its options by itself (`config_option_update`): another model with other
   * efforts, a mode it went into. The next message sets again what the chat was given.
   */
  #onConfigOptions(configOptions: SessionConfigOption[]): void {
    const now = { configOptions }
    const model = modelConfigOption(now)
    if (model?.id) {
      this.#modelConfigId = model.id
      this.#modelConfigFromFallback = false
      this.#listedModel = undefined
      if (this.#model && typeof model.currentValue === 'string') this.#model = model.currentValue
    }
    this.#recordEffort(now)
    const effort = effortConfigOption(now)?.currentValue
    if (this.#effort && typeof effort === 'string') this.#effort = effort
    const mode = modeConfigOption(now)
    if (!mode) return
    this.#modeConfigId = mode.id
    this.#modeValues = configOptionValues(mode)
    if (typeof mode.currentValue === 'string') this.#noteAgentMode(mode.currentValue)
  }

  #recordEffort(data: Pick<NewSessionResult, 'configOptions'> | undefined): void {
    const option = data ? effortConfigOption(data) : undefined
    this.#effortConfigId = option?.id
    this.#effortValues = configOptionValues(option)
  }

  async #selectEffort(effort: string | undefined): Promise<void> {
    // Kept from another model of the chat, the one it runs on now may not have it.
    if (effort && this.#effortValues.length > 0 && !this.#effortValues.includes(effort)) return
    await this.#setConfigOption(this.#effortConfigId, effort)
  }

  async #selectStartSettings(options: AcpStartOptions): Promise<void> {
    // One that takes its model at launch runs on it already, whatever it lists.
    const launched = this.#listedModel && this.#argsFor
    if (!launched) await this.#selectSessionModel(options.model)
    await this.#selectEffort(options.effort)
    await this.#selectSessionMode(this.#approval)
  }

  async #setConfigOption(configId: string | undefined, value: string | undefined): Promise<void> {
    if (!configId || !value || !this.#rpc || !this.#sessionId) return
    const answer = await this.#rpc.request('session/set_config_option', {
      sessionId: this.#sessionId,
      configId,
      value,
    })
    // It answers with every option as it stands now: another model can have other efforts.
    const now = SetConfigOptionResultSchema.safeParse(answer).data
    if (now?.configOptions) this.#recordEffort(now)
  }

  /** `session/set_model`, which agents took before config options and some still do. */
  async #selectListedModel(listed: ListedModel, model: string): Promise<void> {
    if (listed.current === model || !this.#rpc || !this.#sessionId) return
    try {
      await this.#rpc.request('session/set_model', { sessionId: this.#sessionId, modelId: model })
    } catch (error) {
      const unknown = error instanceof JsonRpcError && error.code === JSONRPC_METHOD_NOT_FOUND
      if (!unknown) throw error
      // Going on would leave the chosen name in the box over a chat that runs on another model.
      if (listed.name)
        throw new Error(
          `${this.#spec.name} cannot change its model here. It runs on ${listed.name}: choose that one, or change it in ${this.#spec.name} itself.`,
          { cause: error },
        )
      this.emit('log', `${this.#spec.name} does not support session/set_model`)
      return
    }
    this.#listedModel = { current: model, name: model }
  }

  async #selectSessionModel(model: string | undefined): Promise<void> {
    if (this.#listedModel && model) return this.#selectListedModel(this.#listedModel, model)
    try {
      await this.#setConfigOption(this.#modelConfigId, model)
    } catch (error) {
      // Kimi 1.5 advertises no config options and returns -32601 Method not found
      // for session/set_config_option; ignore only when using the fallback id.
      if (this.#modelConfigFromFallback && error instanceof JsonRpcError && error.code === -32601) {
        this.emit('log', `${this.#spec.name} does not support session/set_config_option for model`)
        return
      }
      throw error
    }
  }

  async #selectSessionMode(approval: ApprovalMode): Promise<void> {
    if (!this.#modeForApproval) return
    await this.#setConfigOption(
      this.#modeConfigId,
      this.#modeForApproval(approval, this.#modeValues),
    )
  }

  #setApproval(approval: ApprovalMode | undefined): void {
    if (approval === 'auto-review') {
      throw new Error('ACP agents do not support automatic approval review')
    }
    this.#approval = approval ?? 'ask'
    this.#grants.clear()
  }

  #onNotification(method: string, params: JsonRpcValue | undefined): void {
    if (method === '_x.ai/queue/changed') {
      this.#onXaiQueueChanged(params)
      return
    }
    if (
      method === '_x.ai/session_notification' ||
      method === '_x.ai/task_backgrounded' ||
      method === '_x.ai/task_completed'
    ) {
      this.#onXaiNotification(params)
      return
    }
    if (method === '$/cancel_request') {
      this.#onRequestTakenBack(asRecord(params)?.['requestId'])
      return
    }
    if (method !== 'session/update') return
    const notification = decodeSessionNotification(params)
    if (!notification) return
    const update = notification.update
    if (!update) return

    const sessionId = notification.sessionId
    const expectedSessionId = this.#loadingSessionId ?? this.#sessionId
    if (sessionId && expectedSessionId && sessionId !== expectedSessionId) {
      if (!this.#loadingSessionId) this.#subagents.onChildUpdate(sessionId, update)
      return
    }

    if (update.sessionUpdate === 'current_mode_update') {
      if (update.currentModeId) this.#noteAgentMode(update.currentModeId)
      return
    }
    if (update.sessionUpdate === 'config_option_update') {
      if (update.configOptions && !this.#loadingSessionId)
        this.#onConfigOptions(update.configOptions)
      return
    }

    // Agents advertise commands right after session/new, before any turn and
    // before that request even answers, so this runs without a streamer. The
    // older draft name is still accepted.
    if (
      update.sessionUpdate === 'available_commands_update' ||
      update.sessionUpdate === 'available_commands'
    ) {
      this.#setCommands(mapAcpCommands(update.availableCommands ?? []))
      return
    }

    if (this.#loadingSessionId || notification._meta?.['isReplay'] === true) return

    if (update.sessionUpdate === 'usage_update') {
      const usage = acpSessionUsage(update, this.#model)
      if (usage) this.emit('event', { type: 'usage.updated', usage })
      return
    }

    const promptId =
      typeof notification._meta?.['promptId'] === 'string'
        ? notification._meta['promptId']
        : undefined
    if (!this.#streamer) {
      if (!update.sessionUpdate || !TURN_CONTENT_UPDATES.has(update.sessionUpdate)) return
      if (!this.#maybeStartWakeTurn(promptId)) return
    }
    const streamer = this.#streamer
    if (!streamer) return

    const isTool =
      update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update'
    if (isTool && this.#activeTurn) {
      this.#subagents.noteParentUpdate(update, {
        turnId: this.#activeTurn.turnId,
        plan: this.#planTurn,
      })
    }
    for (const event of streamer.translate(update)) {
      this.emit('event', this.#subagents.decorateEvent(event))
      if ('item' in event && !this.#hasXaiExtensions) this.#leftRunning.note(event.item)
    }
    if (isTool) this.#emitBackgroundState()
  }

  #isOtherSession(sessionId: string | undefined): boolean {
    return Boolean(sessionId && this.#sessionId && sessionId !== this.#sessionId)
  }

  #onXaiQueueChanged(params: JsonRpcValue | undefined): void {
    if (this.#loadingSessionId) return
    const parsed = XaiQueueChangedSchema.safeParse(params)
    if (!parsed.success || this.#isOtherSession(parsed.data.sessionId)) return
    this.#hasXaiExtensions = true
    const { runningPromptId } = parsed.data
    if (
      runningPromptId &&
      isWakePromptId(runningPromptId) &&
      !this.#completedPromptIds.has(runningPromptId)
    ) {
      this.#queuedWakePromptId = runningPromptId
    }
  }

  #onXaiNotification(params: JsonRpcValue | undefined): void {
    if (this.#loadingSessionId) return
    const envelope = XaiSessionNotificationSchema.safeParse(params)
    if (!envelope.success || this.#isOtherSession(envelope.data.sessionId)) return
    const { update } = envelope.data
    if (!update) return
    this.#hasXaiExtensions = true

    const parsed = XaiSessionUpdateSchema.safeParse(update)
    if (!parsed.success) return
    const data = parsed.data
    switch (data.sessionUpdate) {
      case 'subagent_spawned': {
        const spawned = this.#subagents.onSpawned(data)
        if (!spawned) return
        this.#spawnedBackgroundAgents.set(spawned.id, spawned)
        break
      }
      case 'subagent_finished': {
        const childId = this.#subagents.onFinished(data)
        if (childId) {
          this.#spawnedBackgroundAgents.delete(childId)
          this.#reportedBackgroundAgents.delete(childId)
        }
        if (data.will_wake === true) this.#pendingWakes += 1
        break
      }
      case 'task_backgrounded':
        this.#recordBackgroundTask(data)
        break
      case 'task_completed': {
        const taskId = data.task_snapshot?.task_id
        if (taskId) {
          // Also a moment after a Stop, or a whole list without it, took it off.
          if (this.#listedTasks.delete(taskId))
            this.emit('backgroundTaskEnded', endOf(data.task_snapshot!))
          this.#backgroundTaskMap.delete(taskId)
          this.#reportedBackgroundAgents.delete(taskId)
        }
        if (data.will_wake === true) this.#pendingWakes += 1
        break
      }
      case 'background_tasks':
        this.#backgroundTaskMap.clear()
        this.#reportedBackgroundAgents.clear()
        for (const task of data.tasks) {
          const status = task.status?.toLowerCase()
          if (!status || !FINISHED_TASK_STATUSES.has(status)) this.#recordBackgroundTask(task)
          else if (this.#listedTasks.has(task.task_id))
            this.emit('backgroundTaskEnded', endOf(task))
        }
        break
      case 'turn_completed':
        this.#onXaiTurnCompleted(data)
        return
      default:
        for (const event of this.#streamer?.compaction(data.sessionUpdate, data.error) ?? [])
          this.emit('event', event)
        return
    }
    this.#emitBackgroundState()
  }

  #recordBackgroundTask(task: XaiTaskSnapshot): void {
    const command = task.command?.trim()
    const kind = task.kind === 'monitor' ? 'monitor' : command ? 'command' : undefined
    const row: BackgroundRow = {
      id: task.task_id,
      description: task.description?.trim() || command || task.task_id,
      ...(kind ? { kind } : {}),
      ...(command ? { command } : {}),
    }
    const tasks =
      task.kind === 'subagent' ? this.#reportedBackgroundAgents : this.#backgroundTaskMap
    tasks.set(row.id, row)
    if (tasks === this.#backgroundTaskMap) this.#listedTasks.add(row.id)
  }

  #onXaiTurnCompleted(data: Extract<XaiSessionUpdate, { sessionUpdate: 'turn_completed' }>): void {
    const promptId = data.prompt_id
    const turn = this.#activeTurn
    if (promptId) {
      // A follow-up that ran inside the user's own turn opened none of its own, where it
      // would have been counted. Counted once: Grok can report the same prompt again.
      const counted =
        this.#completedPromptIds.has(promptId) ||
        (turn?.providerInitiated === true &&
          (turn.wakePromptId === undefined || turn.wakePromptId === promptId))
      this.#recordCompletedPrompt(promptId)
      if (this.#queuedWakePromptId === promptId) this.#queuedWakePromptId = undefined
      if (!counted && isWakePromptId(promptId) && this.#pendingWakes > 0) {
        this.#pendingWakes -= 1
        this.#wakesBeforeTurn = Math.max(0, this.#wakesBeforeTurn - 1)
        this.#emitBackgroundState()
      }
    }
    if (!turn?.providerInitiated) return
    if (turn.wakePromptId && promptId && turn.wakePromptId !== promptId) return

    let errorMessage: string | undefined
    if (data.stop_reason === 'error') {
      const err = data.error
      const cause = err
        ? new JsonRpcError(
            err.code ?? -32603,
            err.message ?? 'Internal error',
            err.data as JsonRpcValue | undefined,
          )
        : new Error(data.agent_result?.trim() || 'The background follow-up turn failed.')
      errorMessage = formatAcpErrorMessage(cause, () => this.#notSignedIn())
    }
    this.#completeTurn(turn.threadId, turn.turnId, data.stop_reason, errorMessage)
  }

  #recordCompletedPrompt(promptId: string): void {
    this.#completedPromptIds.add(promptId)
    if (this.#completedPromptIds.size > COMPLETED_PROMPT_HISTORY_LIMIT) {
      const oldest = this.#completedPromptIds.values().next().value
      if (oldest !== undefined) this.#completedPromptIds.delete(oldest)
    }
  }

  #openTurn(threadId: string, extra?: { providerInitiated?: true; wakePromptId?: string }) {
    // The random suffix keeps turn ids from a resumed process distinct from
    // the persisted turns of the process it replaced — a bare counter reset
    // to zero on every construction and merged two different turns' items.
    const turnId = `${threadId}-turn-${++this.#turnCounter}-${crypto.randomUUID().slice(0, 8)}`
    const streamer = new Streamer(turnId)
    this.#streamer = streamer
    this.#activeTurn = { threadId, turnId, ...extra }
    this.#leftRunning.turnStarted()
    this.#wakesBeforeTurn = extra?.providerInitiated ? 0 : this.#pendingWakes
    if (extra?.providerInitiated) this.#emitBackgroundState()
    this.emit('event', {
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
    })
    return { turnId, streamer }
  }

  /**
   * Opens a provider-initiated turn when Grok wakes up after a background task
   * or subagent finishes while no client turn is active.
   */
  #maybeStartWakeTurn(promptId?: string): boolean {
    if (
      this.#loadingSessionId ||
      this.#activeTurn ||
      this.#preparing ||
      this.#relaunching ||
      !this.#threadId ||
      !this.#sessionId
    ) {
      return false
    }
    if (promptId && this.#completedPromptIds.has(promptId)) return false
    const matchesQueued =
      this.#queuedWakePromptId !== undefined && (!promptId || promptId === this.#queuedWakePromptId)
    if (!isWakePromptId(promptId) && this.#pendingWakes <= 0 && !matchesQueued) return false
    const wakePromptId = promptId ?? this.#queuedWakePromptId
    if (wakePromptId && this.#queuedWakePromptId === wakePromptId) {
      this.#queuedWakePromptId = undefined
    }
    if (this.#pendingWakes > 0) this.#pendingWakes -= 1
    this.#openTurn(this.#threadId, {
      providerInitiated: true,
      ...(wakePromptId ? { wakePromptId } : {}),
    })
    return true
  }

  #allBackgroundTasks(): BackgroundRow[] {
    return [...this.#backgroundTaskMap.values(), ...this.#leftRunning.rows()]
  }

  #allBackgroundAgents(): BackgroundRow[] {
    const merged = new Map(this.#reportedBackgroundAgents)
    for (const [id, row] of this.#spawnedBackgroundAgents) merged.set(id, row)
    for (const row of this.#subagents.runningBackgroundAgents()) merged.set(row.id, row)
    return [...merged.values()]
  }

  #emitBackgroundState(): void {
    const tasks = this.#allBackgroundTasks()
    const agents = this.#allBackgroundAgents()
    if (
      !sameBackgroundRows(tasks, this.#lastBackgroundTasks) ||
      !sameBackgroundRows(agents, this.#lastBackgroundAgents)
    ) {
      this.#lastBackgroundTasks = tasks
      this.#lastBackgroundAgents = agents
      this.emit('backgroundTasksChanged')
    }
    const hasWork = this.hasBackgroundWork()
    if (hasWork !== this.#lastHasBackgroundWork) {
      this.#lastHasBackgroundWork = hasWork
      this.emit('backgroundWorkChanged')
    }
  }

  /** Process ended or relaunched: clear running background work and report lost descriptions. */
  #endBackgroundWork(relaunched = false): void {
    const seen = new Map(this.#allBackgroundTasks().map((row) => [row.id, row]))
    this.#leftRunning.clear()
    for (const row of this.#allBackgroundAgents()) {
      if (!seen.has(row.id)) seen.set(row.id, row)
    }
    const lost = [...seen.values()].map((row) => row.description).filter(Boolean)
    this.#backgroundTaskMap.clear()
    this.#listedTasks.clear()
    this.#reportedBackgroundAgents.clear()
    this.#spawnedBackgroundAgents.clear()
    this.#pendingWakes = 0
    this.#wakesBeforeTurn = 0
    this.#queuedWakePromptId = undefined
    this.#emitBackgroundState()
    if (lost.length > 0) this.emit('backgroundTasksLost', lost)
    // Where the session itself ends, its owner ends their rows.
    if (relaunched) this.#subagents.endAll()
    this.#subagents.dispose()
  }

  /** Grok repeats an identical list within milliseconds; only a change is announced. */
  #setCommands(commands: ProviderCommand[]): void {
    const key = JSON.stringify(commands)
    if (key === this.#commandsKey) return
    this.#commands = commands
    this.#commandsKey = key
    this.emit('commandsChanged')
  }

  #onRequest(
    method: string,
    params: JsonRpcValue | undefined,
    respond: (result: JsonRpcValue) => void,
    rpcId?: string | number,
  ): void {
    if (method === '_x.ai/exit_plan_mode') {
      this.#onExitPlanModeRequest(params, respond)
      return
    }
    if (method === '_x.ai/ask_user_question') {
      this.#onAskUserQuestionRequest(params, respond)
      return
    }
    if (method === 'elicitation/create') {
      this.#onFormRequest(params, respond, rpcId)
      return
    }
    if (method !== 'session/request_permission') {
      // We declared no filesystem capability, so fs/* should never arrive.
      // Return a JSON-RPC method-not-found error rather than null so agents do
      // not mistake a refusal for a valid typed response.
      this.emit('log', `unhandled request from ${this.#spec.name}: ${method}`)
      throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, `Method not found: ${method}`)
    }

    const request = this.#parseRequest(RequestPermissionParamsSchema, params, 'permission', method)
    let call = request.toolCall ?? {}
    const isOwnSession = !this.#isOtherSession(request.sessionId)
    const metaSession = asRecord(call._meta)?.['x.ai/requestingSessionId']
    const askingSession = typeof metaSession === 'string' ? metaSession : request.sessionId
    const isChildRequest = this.#isOtherSession(askingSession)
    if (!isOwnSession && !this.#subagents.hasChild(request.sessionId)) {
      respond({ outcome: { outcome: 'cancelled' } })
      return
    }
    if (!this.#streamer && !isChildRequest) this.#maybeStartWakeTurn()
    // A sub-agent goes on after the turn that started it, unless the user stopped that turn.
    const child = isChildRequest ? this.#subagents.runningChild(askingSession) : undefined
    if (child ? this.#stoppedTurns.has(child.turnId) : !this.#streamer || this.#turnStopped()) {
      this.emit('log', `${this.#spec.name} asked for permission outside a turn; refused`)
      respond({ outcome: { outcome: 'cancelled' } })
      return
    }
    // Never replace a pending responder: two requests sharing a tool call id,
    // or arriving without one in the same millisecond, left the first one
    // unanswered and the agent blocked on it.
    const id = this.#approvalId(call.toolCallId, 'approval')
    const options = request.options ?? []

    // This is the only place a permissioned call is described. Its completion
    // update carries neither kind nor title, so record them now or the finished
    // command shows up as an anonymous "tool". A proposed edit is kept too: its
    // completion often no longer says what it changed. Child subagent calls are
    // not noted on the parent streamer so they do not pollute parent tool state.
    if (!isChildRequest && call.toolCallId && this.#streamer) {
      // The request may name only what changed since the call started, so what an
      // earlier frame said of the call says what is asked here too.
      call = { ...call, ...this.#streamer.note(call.toolCallId, call) }
    }

    const plan = child?.plan === true
    const auto = this.#autoDecision(call, plan) ?? (this.#granted(call, plan) ? 'allow_once' : null)
    if (auto) {
      const optionId = options.find((option) => option.kind === auto)?.optionId
      if (optionId) {
        respond({ outcome: { outcome: 'selected', optionId } })
        return
      }
      // Fall through and ask, rather than guess at an option the agent did not
      // offer.
    }

    // Deletes and moves are file work, not commands. Everything else (a fetch, an MCP
    // tool, a read) is asked as a command, and a card reads that kind's text from
    // `command` alone: in `path` it stayed empty and nobody saw what they allowed.
    const kind = effectiveToolKind(call)
    const asked = askedFor(call)
    const approval = {
      id,
      ...(kind === 'edit' || kind === 'delete' || kind === 'move'
        ? { kind: 'file_change' as const, path: asked }
        : { kind: 'command' as const, command: asked }),
      createdAt: Date.now(),
    }
    this.#pendingApprovals.set(id, {
      respond,
      rpcId,
      options,
      call,
      request: approval,
      ...(child && askingSession ? { childId: askingSession } : {}),
      plan,
    })
    this.emit('event', { type: 'approval.requested', request: approval })
  }

  /**
   * Whether the turn under way was stopped. A question that crosses the Stop on its way here
   * has to be answered like the ones that waited: the agent stays blocked on it otherwise.
   */
  #turnStopped(): boolean {
    return this.#activeTurn !== undefined && this.#stoppedTurns.has(this.#activeTurn.turnId)
  }

  #parseRequest<T>(
    schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
    params: JsonRpcValue | undefined,
    label: string,
    method: string,
  ): T {
    const parsed = schema.safeParse(params)
    if (!parsed.success) {
      this.emit('log', `invalid ${label} request from ${this.#spec.name}`)
      throw new JsonRpcError(JSONRPC_INVALID_PARAMS, `Invalid params for ${method}`)
    }
    return parsed.data
  }

  #approvalId(toolCallId: string | undefined, prefix: string): string {
    return toolCallId &&
      !this.#pendingApprovals.has(toolCallId) &&
      !this.#pendingPlanExits.has(toolCallId)
      ? toolCallId
      : `${prefix}-${crypto.randomUUID()}`
  }

  #onExitPlanModeRequest(
    params: JsonRpcValue | undefined,
    respond: (result: JsonRpcValue) => void,
  ): void {
    const request = this.#parseRequest(
      ExitPlanModeExtRequestSchema,
      params,
      'exit_plan_mode',
      '_x.ai/exit_plan_mode',
    )
    this.#hasXaiExtensions = true
    if (this.#isOtherSession(request.sessionId)) {
      respond({ outcome: 'revise', feedback: null })
      return
    }
    if (this.#turnStopped()) {
      respond({ outcome: 'revise', feedback: null })
      return
    }
    if (!this.#streamer) this.#maybeStartWakeTurn()

    const planText = request.planContent?.trim()
    if (planText && this.#activeTurn) {
      this.emit('event', {
        type: 'item.completed',
        item: {
          id: `${request.toolCallId ?? `plan-${crypto.randomUUID()}`}-plan`,
          turnId: this.#activeTurn.turnId,
          type: 'plan',
          status: 'completed',
          text: planText,
          createdAt: Date.now(),
        },
      })
    }

    // Syntax's own plan turn stays read-only whatever the access level: hand the
    // plan back to the user and let their next message decide whether to build.
    if (this.#planTurn) {
      respond({ outcome: 'revise', feedback: PLAN_HANDED_OVER })
      return
    }
    if (!this.#streamer) {
      respond({ outcome: 'revise', feedback: null })
      return
    }
    if (this.#approval === 'full') {
      this.#agentModeId = 'default'
      respond({ outcome: 'approved', feedback: null })
      return
    }

    const id = this.#approvalId(request.toolCallId, 'plan-exit')
    this.#pendingPlanExits.set(id, respond)
    this.emit('event', {
      type: 'approval.requested',
      request: {
        id,
        kind: 'permissions',
        path: 'Exit plan mode',
        reason: planText || 'Exit plan mode and start making changes.',
        createdAt: Date.now(),
      },
    })
  }

  #onAskUserQuestionRequest(
    params: JsonRpcValue | undefined,
    respond: (result: JsonRpcValue) => void,
  ): void {
    const request = this.#parseRequest(
      AskUserQuestionExtRequestSchema,
      params,
      'ask_user_question',
      '_x.ai/ask_user_question',
    )
    this.#hasXaiExtensions = true
    const mapped = this.#isOtherSession(request.sessionId) ? [] : mapXaiQuestions(request)
    if (mapped.length > 0 && !this.#activeTurn) this.#maybeStartWakeTurn()
    if (mapped.length === 0 || !this.#activeTurn || this.#turnStopped()) {
      respond({ outcome: 'cancelled' })
      return
    }
    this.#askUser(request.toolCallId, this.#activeTurn.turnId, mapped, {
      answer: (answers) => respond(buildXaiQuestionResponse(mapped, answers)),
      cancel: () => respond({ outcome: 'cancelled' }),
    })
  }

  /** A question the agent, or an MCP server behind it, asks as a form. */
  #onFormRequest(
    params: JsonRpcValue | undefined,
    respond: (result: JsonRpcValue) => void,
    rpcId?: string | number,
  ): void {
    const request = this.#parseRequest(
      FormRequestSchema,
      params,
      'elicitation',
      'elicitation/create',
    )
    const cancel = () => respond({ action: 'cancel' })
    const child = this.#isOtherSession(request.sessionId ?? undefined)
    if (child && !this.#subagents.hasChild(request.sessionId ?? undefined)) return cancel()
    const questions = formQuestions(request)
    if (questions.length > 0 && !this.#activeTurn) this.#maybeStartWakeTurn()
    // Outside a turn there is no chat to ask it in.
    if (questions.length === 0 || !this.#activeTurn || this.#turnStopped()) return cancel()
    this.#askUser(request.toolCallId ?? undefined, this.#activeTurn.turnId, questions, {
      rpcId,
      answer: (answers) => respond(formAnswer(questions, answers)),
      cancel,
    })
  }

  #askUser(
    toolCallId: string | undefined,
    turnId: string,
    questions: readonly Pick<MappedXaiQuestion, 'question'>[],
    pending: PendingQuestion,
  ): void {
    const id =
      toolCallId && !this.#pendingUserInputs.has(toolCallId)
        ? toolCallId
        : `question-${crypto.randomUUID()}`
    this.#pendingUserInputs.set(id, pending)
    this.emit('event', {
      type: 'user_input.requested',
      request: {
        id,
        turnId,
        questions: questions.map((entry) => entry.question),
        autoResolutionMs: null,
        createdAt: Date.now(),
      },
    })
  }

  /** The agent no longer needs an answer it asked for (`$/cancel_request`): its card goes. */
  #onRequestTakenBack(rpcId: unknown): void {
    if (typeof rpcId !== 'string' && typeof rpcId !== 'number') return
    this.#cancelApprovals((pending) => pending.rpcId === rpcId)
    for (const [id, pending] of this.#pendingUserInputs) {
      if (pending.rpcId !== rpcId) continue
      this.#pendingUserInputs.delete(id)
      pending.cancel()
      this.emit('event', { type: 'user_input.resolved', id })
    }
  }

  /** Allowed for this session before, by an agent that has no answer for that. */
  #granted(call: ToolCallFields, plan: boolean): boolean {
    if (this.#grants.size === 0 || this.#planTurn || plan) return false
    const grant = grantOf(call)
    return grant !== undefined && this.#grants.has(grant)
  }

  /**
   * ACP always asks. Our approval modes decide which of those questions the
   * user actually sees — `full` answers all of them, `auto` answers the ones
   * that do not run a command or leave the project, and `ask` answers none.
   */
  #autoDecision(call: ToolCallFields, plan = false): PermissionOptionKind | undefined {
    const kind = effectiveToolKind(call)
    // A plan turn runs read-only whatever the access level: looking goes through, a change to
    // a file is refused, and a command (which may change anything) is the user's to allow.
    if (this.#planTurn || plan) {
      if (kind === 'read' || kind === 'search' || kind === 'think') return 'allow_once'
      if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'reject_once'
      return undefined
    }
    if (this.#approval === 'full') return 'allow_once'
    if (this.#approval !== 'auto') return undefined
    if (kind === 'read' || kind === 'search' || kind === 'think') return 'allow_once'
    // Auto-approve promises edits of project files without a question. ACP has
    // no sandbox to hold an edit to the project, so the request itself must
    // name its files and every one of them must lie inside the workspace.
    // Deletes, moves, fetches and edits that name no file stay questions.
    if (kind === 'edit' && touchesOnlyWorkspace(call, this.#workspacePath)) return 'allow_once'
    return undefined
  }

  #finishTurn(threadId: string, turnId: string, result: PromptResult, streamer?: Streamer): void {
    // Finish the streamer this turn owns, never whichever one is current —
    // a late completion must not close the next turn's open items.
    if ((streamer ?? this.#streamer) !== this.#streamer) return
    this.#completeTurn(
      threadId,
      turnId,
      result.stopReason,
      undefined,
      acpTurnUsage(result.usage, this.#model),
    )
  }

  #completeTurn(
    threadId: string,
    turnId: string,
    stopReason: string | undefined,
    errorMessage?: string,
    usage?: ReturnType<typeof acpTurnUsage>,
  ): void {
    const status =
      stopReason === 'cancelled'
        ? 'interrupted'
        : stopReason === 'error' || stopReason === 'refusal'
          ? 'failed'
          : 'completed'
    // A follow-up promised before the user's message and not begun by the end of its answer
    // was taken into that answer. One that still comes opens its turn by its own prompt id.
    if (status === 'completed') {
      this.#pendingWakes = Math.max(0, this.#pendingWakes - this.#wakesBeforeTurn)
    }
    this.#wakesBeforeTurn = 0
    this.#clearTurn(
      status === 'completed' ? 'completed' : 'failed',
      status === 'interrupted' ? 'all' : 'main',
    )
    this.#leftRunning.turnEnded()
    if (usage) this.emit('event', { type: 'usage.updated', usage })
    // A refused or truncated turn must not look identical to a successful
    // one — the stop reason goes to the user, not into a log nobody reads.
    const message =
      errorMessage ??
      (stopReason === 'refusal' ? 'The agent refused to continue this turn.' : undefined)
    // Cut short is not failed: the answer stands, with what ended it under it.
    const limit =
      stopReason === 'max_tokens'
        ? 'the length an answer can have'
        : stopReason === 'max_turn_requests'
          ? 'the steps it can take for one message'
          : undefined
    if (message) this.emit('event', { type: 'thread.error', threadId, message })
    else if (limit)
      this.emit('event', {
        type: 'item.completed',
        item: {
          id: `${turnId}-limit`,
          turnId,
          type: 'notice',
          status: 'completed',
          text: `${this.#spec.name} reached ${limit} and stopped here. Send a message to go on.`,
          createdAt: Date.now(),
        },
      })
    else if (stopReason && stopReason !== 'end_turn' && stopReason !== 'cancelled') {
      this.emit('log', `turn ended: ${stopReason}`)
    }
    this.emit('event', { type: 'turn.completed', turnId, status })
    // Clients drop a chat's open approvals when a turn ends, so what a sub-agent still waits
    // for is asked again under the same id. A pair, because a client appends a repeated one.
    for (const [id, pending] of this.#pendingApprovals) {
      this.emit('event', { type: 'approval.resolved', id })
      this.emit('event', { type: 'approval.requested', request: pending.request })
    }
  }

  #finishStreamer(toolStatus: 'completed' | 'failed', streamer?: Streamer): void {
    // Finish the streamer this turn owns, never whichever one is current —
    // a late completion must not close the next turn's open items.
    const owned = streamer ?? this.#streamer
    if (owned === this.#streamer) this.#streamer = undefined
    for (const event of owned?.finish(toolStatus) ?? []) {
      this.emit('event', this.#subagents.decorateEvent(event))
    }
  }

  #cancelApprovals(which: (pending: PendingPermission) => boolean): void {
    for (const [id, pending] of this.#pendingApprovals) {
      if (!which(pending)) continue
      this.#pendingApprovals.delete(id)
      pending.respond({ outcome: { outcome: 'cancelled' } })
      this.emit('event', { type: 'approval.resolved', id })
    }
  }

  #cancelPendingRequests(requests: 'all' | 'main' = 'all'): void {
    // Anything still waiting is now unanswerable — the turn it belonged to is
    // over. The agent is still blocked on its request, so it must hear
    // "cancelled", not silence; the UI must hear "resolved".
    this.#cancelApprovals(({ childId }) => requests === 'all' || childId === undefined)
    for (const [id, respondPlan] of this.#pendingPlanExits) {
      respondPlan({ outcome: 'revise', feedback: null })
      this.emit('event', { type: 'approval.resolved', id })
    }
    this.#pendingPlanExits.clear()
    for (const [id, pending] of this.#pendingUserInputs) {
      pending.cancel()
      this.emit('event', { type: 'user_input.resolved', id })
    }
    this.#pendingUserInputs.clear()
  }
}

export function parseAcpThreadId(threadId: string, agentId: string): string {
  const prefix = `acp-${agentId}-`
  if (!threadId.startsWith(prefix) || threadId.length === prefix.length) {
    throw new Error(`thread does not belong to ACP agent "${agentId}"`)
  }
  return threadId.slice(prefix.length)
}
