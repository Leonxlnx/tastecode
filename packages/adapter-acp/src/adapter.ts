import { EventEmitter } from 'node:events'
import { mkdirSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  ApprovalDecision,
  ApprovalMode,
  Capabilities,
  DomainEvent,
  Model,
  ProviderCommand,
  ProviderId,
  Thread,
} from '@harness/contracts'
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
import { discoverAgentModels, findAgentSpec, type AcpAgentSpec } from './agents.js'
import { askedFor, effectiveToolKind, optionFor, type PermissionOption } from './approvals.js'
import { ACP_CAPABILITIES } from './capabilities.js'
import { mapAcpCommands, skillMentionAsCommand, startsWithAcpCommand } from './commands.js'
import {
  formatAcpErrorMessage,
  isAuthRequired,
  JSONRPC_INVALID_PARAMS,
  JSONRPC_METHOD_NOT_FOUND,
  toSessionLoadError,
} from './errors.js'
import { Streamer } from './events.js'
import type { AcpMcpServer } from './mcp.js'
import {
  AcpSubagentTracker,
  AskUserQuestionExtRequestSchema,
  buildXaiQuestionResponse,
  ExitPlanModeExtRequestSchema,
  isWakePromptId,
  mapXaiQuestions,
  PLAN_HANDED_OVER,
  XaiBackgroundTasksUpdateSchema,
  XaiQueueChangedSchema,
  XaiSessionNotificationSchema,
  XaiSubagentFinishedUpdateSchema,
  XaiSubagentSpawnedUpdateSchema,
  XaiTaskBackgroundedUpdateSchema,
  XaiTaskCompletedUpdateSchema,
  XaiTurnCompletedUpdateSchema,
  type MappedXaiQuestion,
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
  InitializeResultSchema,
  NewSessionResultSchema,
  PromptResultSchema,
  RequestPermissionParamsSchema,
  decodeSessionNotification,
  type InitializeResult,
  type PermissionOptionKind,
  type PromptResult,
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
  | 'supportedVersion'
  | 'modelArg'
  | 'modelConfigId'
  | 'loginArgs'
  | 'sessionModels'
>

/** What a session started without a prompt says about the agent. */
export type AcpSessionProbe = { signedIn: boolean; models: Model[] }

/**
 * How long a starting agent may say nothing before it counts as stuck. The first answer is only
 * the program's own start, which took 36 s on a busy PC; opening a chat also starts its tools.
 */
const INITIALIZE_QUIET_MS = 60_000
const SESSION_QUIET_MS = 120_000

/** Longest wait for an agent to start and open a probe session. */
const PROBE_TIMEOUT_MS = 30_000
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

type BackgroundRow = { id: string; description: string }

function sameBackgroundRows(a: readonly BackgroundRow[], b: readonly BackgroundRow[]): boolean {
  return (
    a.length === b.length &&
    a.every((row, index) => row.id === b[index]!.id && row.description === b[index]!.description)
  )
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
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
 * image prompts; otherwise, and for every other file, as resource links,
 * which ACP requires every agent to accept ("Baseline agent functionality
 * requires support for ContentBlock::Text and ContentBlock::ResourceLink").
 */
export async function acpPromptContent(
  text: string,
  attachments: string[] = [],
  images = false,
  signal?: AbortSignal,
): Promise<AcpPromptBlock[]> {
  const blocks: AcpPromptBlock[] = [{ type: 'text', text }]
  for (const file of attachments) {
    signal?.throwIfAborted()
    const mimeType = IMAGE_MIME_TYPES.get(path.extname(file).toLowerCase())
    const uri = pathToFileURL(file).href
    if (images && mimeType) {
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
  #loadingSession = false
  #loadingSessionId: string | undefined
  #workspacePath = ''
  #model: string | undefined
  #effort: string | undefined
  /** The session's config selects, read from the session itself where it names them. */
  #modelConfigId: string | undefined
  #modelConfigFromFallback = false
  #effortConfigId: string | undefined
  #modeConfigId: string | undefined
  #modeValues: string[] = []
  /** The agent's current session mode (`plan`, `default`, …) from mode updates or session open. */
  #agentModeId: string | undefined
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
  #loadSession = false
  /**
   * Permission requests waiting on the user.
   *
   * The agent blocks on the JSON-RPC id until we reply, so the responder is
   * held here rather than answered eagerly — replying early would be answering
   * on the user's behalf, which is the one thing an approval must never do.
   */
  #pendingApprovals = new Map<string, (result: JsonRpcValue) => void>()
  /** The options the agent offered, kept until the user answers. */
  #optionsById = new Map<string, PermissionOption[]>()
  /** The tool call each waiting request is about, to judge it again when the mode changes. */
  #callsById = new Map<string, ToolCallFields>()
  /** `_x.ai/exit_plan_mode` requests waiting on the user to approve or revise the plan. */
  #pendingPlanExits = new Map<string, (result: JsonRpcValue) => void>()
  /** `_x.ai/ask_user_question` requests waiting on the user's answers. */
  #pendingUserInputs = new Map<
    string,
    { respond: (result: JsonRpcValue) => void; mapped: MappedXaiQuestion[] }
  >()
  /** Subagent spawn calls and child session progress for the active process. */
  #subagents: AcpSubagentTracker
  /** Running stoppable background commands/monitors reported by the agent. */
  #backgroundTaskMap = new Map<string, BackgroundRow>()
  /** Running background subagents reported via `background_tasks` (`kind: 'subagent'`). */
  #reportedBackgroundAgents = new Map<string, BackgroundRow>()
  /** Running background subagents observed via `subagent_spawned` / `subagent_finished`. */
  #spawnedBackgroundAgents = new Map<string, BackgroundRow>()
  #lastBackgroundTasks: BackgroundRow[] = []
  #lastBackgroundAgents: BackgroundRow[] = []
  #lastHasBackgroundWork = false
  /** Background task/subagent completions that promised an agent-initiated wake turn. */
  #pendingWakes = 0
  /** Prompt id advertised by `_x.ai/queue/changed` for an incoming wake turn. */
  #queuedWakePromptId: string | undefined
  /** Prompt ids already reported finished, so late frames never reopen a closed turn. */
  #completedPromptIds = new Set<string>()
  /** The agent's last advertised commands; it sends them right after session/new. */
  #commands: ProviderCommand[] = []
  #commandsKey = '[]'

  constructor(agentId: string, launch?: AcpLaunchOptions, managedMcp?: AcpManagedMcp) {
    super()
    this.#subagents = new AcpSubagentTracker((event) => this.emit('event', event))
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
    return this.#loadSession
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
    this.#preparing?.abort()
    this.#setApproval(options.approval)
    this.#instructions = options.instructions
    this.#instructionsPending = Boolean(options.instructions)
    this.#model = options.model
    this.#effort = options.effort
    const rpc = await this.#connect(workspacePath, options.model)

    const session = await this.#answered(
      rpc.request(
        'session/new',
        {
          cwd: workspacePath,
          mcpServers: this.#sessionMcpServers(),
        },
        { result: NewSessionResultSchema },
      ),
      SESSION_QUIET_MS,
    ).catch((cause) => {
      // Agents report an expired or missing login as a bare protocol error,
      // and Grok packs API/auth reasons inside JsonRpcError.data while leaving
      // the top-level message as "Internal error".
      if (isAuthRequired(cause)) throw new Error(this.#notSignedIn())
      const message = formatAcpErrorMessage(cause, () => this.#notSignedIn())
      if (cause instanceof Error && cause.message === message) throw cause
      throw new Error(message, { cause })
    })
    if (!session.sessionId) throw new Error(`${this.#spec.name} started no session`)
    this.#sessionId = session.sessionId
    this.#threadId = `acp-${this.#spec.id}-${session.sessionId}`
    if (session.modes?.currentModeId) this.#agentModeId = session.modes.currentModeId
    this.#recordConfigOptions(session)
    await this.#answered(this.#selectStartSettings(options), SESSION_QUIET_MS)

    return {
      id: this.#threadId,
      provider: this.#provider,
      workspacePath,
      createdAt: Date.now(),
    }
  }

  async resumeThread(
    threadId: string,
    workspacePath: string,
    options: AcpStartOptions = {},
  ): Promise<Thread> {
    this.#preparing?.abort()
    this.#setApproval(options.approval)
    this.#instructions = options.instructions
    this.#instructionsPending = false
    this.#model = options.model
    this.#effort = options.effort
    const sessionId = parseAcpThreadId(threadId, this.#spec.id)
    const rpc = await this.#connect(workspacePath, options.model)
    if (!this.#loadSession) {
      await this.dispose()
      throw new Error(`${this.#spec.name} does not support session resume`)
    }
    this.#agentModeId = undefined
    const loaded = await this.#loadAcpSession(rpc, sessionId, workspacePath)
    this.#sessionId = sessionId
    this.#threadId = `acp-${this.#spec.id}-${sessionId}`
    const reloaded = NewSessionResultSchema.safeParse(loaded ?? {})
    if (reloaded.success && reloaded.data.modes?.currentModeId) {
      this.#agentModeId = reloaded.data.modes.currentModeId
    }
    this.#recordConfigOptions(reloaded.success ? reloaded.data : undefined)
    await this.#answered(this.#selectStartSettings(options), SESSION_QUIET_MS)
    return {
      id: this.#threadId,
      provider: this.#provider,
      workspacePath,
      createdAt: Date.now(),
    }
  }

  async #loadAcpSession(
    rpc: AcpRpc,
    sessionId: string,
    workspacePath: string,
  ): Promise<JsonRpcValue | undefined> {
    this.#loadingSession = true
    this.#loadingSessionId = sessionId
    try {
      return await this.#answered(
        rpc.request('session/load', {
          sessionId,
          cwd: workspacePath,
          mcpServers: this.#sessionMcpServers(),
        }),
        SESSION_QUIET_MS,
      )
    } catch (cause) {
      throw toSessionLoadError(cause, workspacePath, () => this.#notSignedIn())
    } finally {
      this.#loadingSession = false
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
    if (!plan && this.#agentModeId === 'plan') {
      await rpc
        .request('session/set_mode', { sessionId: this.#sessionId, modeId: 'default' })
        .catch(() => undefined)
      this.#agentModeId = 'default'
    }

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
    )
    if (
      reservation.signal.aborted ||
      this.#preparing !== reservation ||
      rpc !== this.#rpc ||
      sessionId !== this.#sessionId
    )
      throw new Error('ACP prompt preparation was interrupted')

    // The random suffix keeps turn ids from a resumed process distinct from
    // the persisted turns of the process it replaced — a bare counter reset
    // to zero on every construction and merged two different turns' items.
    const turnId = `${threadId}-turn-${++this.#turnCounter}-${crypto.randomUUID().slice(0, 8)}`
    const streamer = new Streamer(turnId)
    this.#streamer = streamer
    this.#activeTurn = { threadId, turnId }

    this.emit('event', {
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
    })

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
        this.#clearTurn('failed')
        this.emit('event', {
          type: 'thread.error',
          threadId,
          // An agent may accept the session and refuse only the prompt (Kimi
          // checks one sign-in for session/new and its model provider's own on
          // the turn), and Grok carries the real error text in JsonRpcError.data.
          message: formatAcpErrorMessage(cause, () => this.#notSignedIn()),
        })
        this.emit('event', { type: 'turn.completed', turnId, status: 'failed' })
      })

    return turnId
  }

  /** What the user can do when the agent says it has no login. */
  #notSignedIn(): string {
    const login = [this.#spec.command, ...(this.#spec.loginArgs ?? [])].join(' ')
    return (
      `${this.#spec.name} is not signed in. Sign in under Settings › Providers, or run ` +
      `\`${login}\` in a terminal — we deliberately never handle its credentials.`
    )
  }

  async interrupt(): Promise<void> {
    this.#preparing?.abort()
    if (!this.#rpc || !this.#sessionId) return
    // A notification, not a request: the agent acknowledges by resolving the
    // in-flight prompt with `cancelled`, not by replying to this.
    this.#rpc.notify('session/cancel', { sessionId: this.#sessionId })
    // An agent blocked on a permission request or question cannot resolve that
    // prompt, so the client cancels each waiting request after session/cancel.
    this.#cancelPendingApprovals()
    this.#cancelPendingUserInputs()
  }

  respondToApproval(approvalId: string, decision: ApprovalDecision): void {
    const respondPlan = this.#pendingPlanExits.get(approvalId)
    if (respondPlan) {
      this.#pendingPlanExits.delete(approvalId)
      if (decision === 'approve' || decision === 'approve-session') {
        this.#agentModeId = 'default'
        respondPlan({ outcome: 'approved', feedback: null })
      } else if (decision === 'abort') {
        this.#agentModeId = 'default'
        respondPlan({ outcome: 'abandoned', feedback: null })
      } else {
        respondPlan({ outcome: 'revise', feedback: null })
      }
      this.emit('event', { type: 'approval.resolved', id: approvalId })
      if (decision === 'abort') void this.interrupt()
      return
    }

    const respond = this.#pendingApprovals.get(approvalId)
    if (!respond) return
    this.#pendingApprovals.delete(approvalId)

    const optionId = optionFor(this.#optionsById.get(approvalId) ?? [], decision)
    this.#optionsById.delete(approvalId)
    this.#callsById.delete(approvalId)
    respond(
      optionId
        ? { outcome: { outcome: 'selected', optionId } }
        : // No matching option means we cannot express the answer. Cancelling is
          // the safe reading: it does not proceed.
          { outcome: { outcome: 'cancelled' } },
    )
    this.emit('event', { type: 'approval.resolved', id: approvalId })

    if (decision === 'abort') void this.interrupt()
  }

  /** Answers a pending `_x.ai/ask_user_question` prompt from the agent. */
  respondToUserInput(requestId: string, answers: Record<string, string[]>): void {
    const pending = this.#pendingUserInputs.get(requestId)
    if (!pending) return
    this.#pendingUserInputs.delete(requestId)
    pending.respond(buildXaiQuestionResponse(pending.mapped, answers))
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
    for (const [id, respond] of this.#pendingApprovals) {
      const call = this.#callsById.get(id)
      if (!call || this.#autoDecision(call) !== 'allow_once') continue
      const optionId = this.#optionsById
        .get(id)
        ?.find((option) => option.kind === 'allow_once')?.optionId
      if (!optionId) continue
      this.#pendingApprovals.delete(id)
      this.#optionsById.delete(id)
      this.#callsById.delete(id)
      respond({ outcome: { outcome: 'selected', optionId } })
      this.emit('event', { type: 'approval.resolved', id, by: 'mode', mode: this.#approval })
    }
  }

  /**
   * Whether the agent still has background tasks, background subagents, or a
   * pending/running wake turn after the user's turn ended.
   */
  hasBackgroundWork(): boolean {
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
    return [...this.#backgroundTaskMap.values()]
  }

  /** Running background subagents in this agent process. */
  backgroundAgents(): ReadonlyArray<{ id: string; description: string }> {
    return this.#allBackgroundAgents()
  }

  onBackgroundTasksChanged(listener: () => void): () => void {
    this.on('backgroundTasksChanged', listener)
    return () => this.off('backgroundTasksChanged', listener)
  }

  onBackgroundTasksLost(listener: (tasks: readonly string[]) => void): () => void {
    this.on('backgroundTasksLost', listener)
    return () => this.off('backgroundTasksLost', listener)
  }

  /** Stops one running background task (`_x.ai/task/kill`); already ended is a no-op. */
  async stopBackgroundTask(taskId: string): Promise<void> {
    if (!this.#backgroundTaskMap.has(taskId)) return
    if (!this.#rpc || !this.#sessionId) return
    await this.#rpc.request('_x.ai/task/kill', {
      sessionId: this.#sessionId,
      taskId,
      source: 'user',
    })
    if (this.#backgroundTaskMap.delete(taskId)) {
      this.#emitBackgroundState()
    }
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
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${this.#spec.name} did not open a session in time`)),
        PROBE_TIMEOUT_MS,
      )
    })
    const probe = async (): Promise<AcpSessionProbe> => {
      const rpc = await this.#connect(folder, undefined)
      try {
        const session = await rpc.request(
          'session/new',
          { cwd: folder, mcpServers: [] },
          { result: NewSessionResultSchema },
        )
        return { signedIn: true, models: sessionModels(session) }
      } catch (cause) {
        if (isAuthRequired(cause)) return { signedIn: false, models: [] }
        throw cause
      }
    }
    try {
      return await Promise.race([probe(), deadline])
    } finally {
      clearTimeout(timer)
      await this.dispose()
    }
  }

  /** Commands and skills the agent runs itself when a message starts with `/name`. */
  async listCommands(_threadId?: string): Promise<ProviderCommand[]> {
    return [...this.#commands]
  }

  onCommandsChanged(listener: () => void): () => void {
    this.on('commandsChanged', listener)
    return () => this.off('commandsChanged', listener)
  }

  #clearTurn(toolStatus: 'completed' | 'failed' = 'failed'): void {
    this.#finishStreamer(toolStatus)
    this.#activeTurn = undefined
    this.#cancelPendingApprovals()
    this.#cancelPendingUserInputs()
    this.#emitBackgroundState()
  }

  /** Complete the ACP initialize handshake without creating a paid session. */
  async verifyCompatibility(workspacePath: string): Promise<{
    protocolVersion?: number
    agentName?: string
    agentVersion?: string
  }> {
    await this.#connect(workspacePath, undefined)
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
    this.#subagents.dispose()
    const stopped = this.#rpc ? Promise.resolve(this.#rpc.dispose()) : this.#processStop
    this.#rpc = undefined
    this.#initialize = undefined
    this.#hasXaiExtensions = false
    this.#sessionId = undefined
    this.#threadId = undefined
    this.#loadingSession = false
    this.#loadingSessionId = undefined
    this.#model = undefined
    this.#effort = undefined
    this.#modelConfigId = undefined
    this.#effortConfigId = undefined
    this.#modeConfigId = undefined
    this.#modeValues = []
    this.#agentModeId = undefined
    this.#loadSession = false
    this.#pendingApprovals.clear()
    this.#pendingPlanExits.clear()
    this.#pendingUserInputs.clear()
    this.#callsById.clear()
    this.#queuedWakePromptId = undefined
    this.#completedPromptIds.clear()
    this.#commands = []
    this.#commandsKey = '[]'
    this.#processStop = stopped
    return stopped
  }

  /** Restart with launch-only settings, keeping the session through `session/load`. */
  async #applySettings(settings: AcpTurnSettings): Promise<void> {
    if (!this.#argsFor) {
      // An agent that selects its model or effort in-session (Kimi, Antigravity)
      // switches without a relaunch; skipping this silently kept the start settings.
      if (settings.model && settings.model !== this.#model && this.#modelConfigId) {
        await this.#selectSessionModel(settings.model)
        this.#model = settings.model
      }
      if (settings.effort && settings.effort !== this.#effort && this.#effortConfigId) {
        await this.#selectSessionEffort(settings.effort)
        this.#effort = settings.effort
      }
      return
    }
    const next = {
      model: settings.model ?? this.#settings.model,
      effort: settings.effort ?? this.#settings.effort,
    }
    if (next.model === this.#settings.model && next.effort === this.#settings.effort) return
    if (!this.#loadSession) {
      throw new Error(
        `${this.#spec.name} cannot reload this chat, so it keeps the model and effort it started with. Start a new chat to change them.`,
      )
    }
    const sessionId = this.#sessionId!
    const previous = this.#rpc
    const generation = this.#generation
    this.#relaunching = true
    this.#rpc = undefined
    this.#sessionId = undefined
    this.#endBackgroundWork()
    this.#subagents.dispose()
    try {
      await previous?.dispose()
      this.#settings = next
      const rpc = await this.#connect(this.#workspacePath, next.model, generation)
      if (!this.#loadSession)
        throw new Error(`${this.#spec.name} no longer supports session resume`)
      this.#agentModeId = undefined
      const loaded = await this.#loadAcpSession(rpc, sessionId, this.#workspacePath)
      this.#sessionId = sessionId
      const reloaded = NewSessionResultSchema.safeParse(loaded ?? {})
      if (reloaded.success && reloaded.data.modes?.currentModeId) {
        this.#agentModeId = reloaded.data.modes.currentModeId
      }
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

  async #connect(
    workspacePath: string,
    model: string | undefined,
    generation = this.#generation,
  ): Promise<AcpRpc> {
    this.#workspacePath = workspacePath
    const args = this.#argsFor
      ? this.#argsFor(this.#settings)
      : model && this.#spec.modelArg
        ? [...this.#spec.args, this.#spec.modelArg, model]
        : this.#spec.args
    // A second connect (retry after a failed resume, say) must not orphan the
    // agent process the first one spawned.
    await this.#rpc?.dispose()
    // Ending the process before can take seconds. After a dispose nothing would end this one.
    if (generation !== this.#generation) {
      throw new Error(`${this.#spec.name} stopped while it was starting.`)
    }
    const rpc = new StdioJsonRpc(
      this.#spawn(this.#spec.command, args, {
        cwd: workspacePath,
        ...(this.#env ? { env: this.#env } : {}),
      }),
      this.#spec.name,
      {
        onFailure: (error) => {
          if (this.#rpc !== rpc) return
          this.#rpc = undefined
          this.#sessionId = undefined
          const turn = this.#activeTurn
          this.#clearTurn()
          this.#endBackgroundWork()
          this.#subagents.dispose()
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
      },
    )
    this.#rpc = rpc
    rpc.onStderr((text) => this.emit('log', text.trimEnd()))
    rpc.onNotification((method, params) => {
      this.#heard?.()
      this.#onNotification(method, params)
    })
    rpc.onServerRequest((method, params, respond) => {
      this.#heard?.()
      this.#onRequest(method, params, respond)
    })
    const init = await this.#answered(
      rpc.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
          clientInfo: { name: 'tastecode', version: '0.0.0' },
        },
        { result: InitializeResultSchema },
      ),
      INITIALIZE_QUIET_MS,
    )
    this.#initialize = init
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
    this.#loadSession = init.agentCapabilities?.loadSession ?? false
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
    let timer: ReturnType<typeof setTimeout> | undefined
    let stuck = false
    const quiet = new Promise<never>((_, reject) => {
      this.#heard = () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          stuck = true
          reject(new Error(`${this.#spec.name} did not answer in time. Try again.`))
        }, quietMs)
      }
    })
    this.#heard?.()
    try {
      return await Promise.race([answer, quiet])
    } finally {
      clearTimeout(timer)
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

  #recordConfigOptions(session: { configOptions?: unknown } | undefined): void {
    const parsed = session ? NewSessionResultSchema.safeParse(session) : undefined
    const data = parsed?.success ? parsed.data : undefined
    const discovered = data ? modelConfigOption(data)?.id : undefined
    this.#modelConfigId = discovered ?? this.#spec.modelConfigId
    this.#modelConfigFromFallback = !discovered && Boolean(this.#spec.modelConfigId)
    this.#effortConfigId = data ? effortConfigOption(data)?.id : undefined
    const modeOption = data ? modeConfigOption(data) : undefined
    this.#modeConfigId = modeOption?.id
    this.#modeValues = configOptionValues(modeOption)
  }

  async #selectStartSettings(options: AcpStartOptions): Promise<void> {
    await this.#selectSessionModel(options.model)
    await this.#selectSessionEffort(options.effort)
    await this.#selectSessionMode(this.#approval)
  }

  async #selectSessionModel(model: string | undefined): Promise<void> {
    if (!model || !this.#modelConfigId || !this.#rpc || !this.#sessionId) return
    try {
      await this.#rpc.request('session/set_config_option', {
        sessionId: this.#sessionId,
        configId: this.#modelConfigId,
        value: model,
      })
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

  async #selectSessionEffort(effort: string | undefined): Promise<void> {
    if (!effort || !this.#effortConfigId || !this.#rpc || !this.#sessionId) return
    await this.#rpc.request('session/set_config_option', {
      sessionId: this.#sessionId,
      configId: this.#effortConfigId,
      value: effort,
    })
  }

  async #selectSessionMode(approval: ApprovalMode): Promise<void> {
    if (!this.#modeForApproval || !this.#modeConfigId || !this.#rpc || !this.#sessionId) return
    const value = this.#modeForApproval(approval, this.#modeValues)
    if (!value) return
    await this.#rpc.request('session/set_config_option', {
      sessionId: this.#sessionId,
      configId: this.#modeConfigId,
      value,
    })
  }

  #setApproval(approval: ApprovalMode | undefined): void {
    if (approval === 'auto-review') {
      throw new Error('ACP agents do not support automatic approval review')
    }
    this.#approval = approval ?? 'ask'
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
    if (method !== 'session/update') return
    const notification = decodeSessionNotification(params)
    if (!notification) return
    const update = notification.update
    if (!update) return

    const sessionId = notification.sessionId
    const expectedSessionId = this.#loadingSession ? this.#loadingSessionId : this.#sessionId
    const isOtherSession = Boolean(
      sessionId && expectedSessionId && sessionId !== expectedSessionId,
    )
    if (isOtherSession) {
      if (!this.#loadingSession && sessionId) {
        this.#subagents.onChildUpdate(sessionId, update)
      }
      return
    }

    if (update.sessionUpdate === 'current_mode_update') {
      if (update.currentModeId) this.#agentModeId = update.currentModeId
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

    if (this.#loadingSession || notification._meta?.['isReplay'] === true) return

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
      if (!isTurnContentUpdate(update.sessionUpdate)) return
      if (!this.#maybeStartWakeTurn(promptId)) return
    }
    const streamer = this.#streamer
    if (!streamer) return

    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      this.#subagents.noteParentUpdate(update)
    }

    for (const event of streamer.translate(update)) {
      this.emit('event', this.#subagents.decorateEvent(event))
    }

    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      this.#emitBackgroundState()
    }
  }

  #onXaiQueueChanged(params: JsonRpcValue | undefined): void {
    if (this.#loadingSession) return
    const parsed = XaiQueueChangedSchema.safeParse(params)
    if (!parsed.success) return
    const { sessionId, runningPromptId } = parsed.data
    if (sessionId && this.#sessionId && sessionId !== this.#sessionId) return
    this.#hasXaiExtensions = true
    if (
      runningPromptId &&
      isWakePromptId(runningPromptId) &&
      !this.#completedPromptIds.has(runningPromptId)
    ) {
      this.#queuedWakePromptId = runningPromptId
    }
  }

  #onXaiNotification(params: JsonRpcValue | undefined): void {
    if (this.#loadingSession) return
    const envelope = XaiSessionNotificationSchema.safeParse(params)
    if (!envelope.success) return
    const { sessionId, update } = envelope.data
    if (sessionId && this.#sessionId && sessionId !== this.#sessionId) return
    if (!update) return
    this.#hasXaiExtensions = true

    const kind = update['sessionUpdate']
    if (kind === 'subagent_spawned') {
      const parsed = XaiSubagentSpawnedUpdateSchema.safeParse(update)
      if (!parsed.success) return
      const spawned = this.#subagents.onSpawned(parsed.data)
      if (spawned.childSessionId && spawned.background) {
        this.#spawnedBackgroundAgents.set(spawned.childSessionId, {
          id: spawned.childSessionId,
          description: spawned.description ?? spawned.childSessionId,
        })
        this.#emitBackgroundState()
      }
      return
    }

    if (kind === 'subagent_finished') {
      const parsed = XaiSubagentFinishedUpdateSchema.safeParse(update)
      if (!parsed.success) return
      const childId = this.#subagents.onFinished(parsed.data)
      if (childId) {
        this.#spawnedBackgroundAgents.delete(childId)
        this.#reportedBackgroundAgents.delete(childId)
      }
      if (parsed.data.will_wake === true) {
        this.#pendingWakes += 1
      }
      this.#emitBackgroundState()
      return
    }

    if (kind === 'task_backgrounded') {
      const parsed = XaiTaskBackgroundedUpdateSchema.safeParse(update)
      if (!parsed.success) return
      const description =
        parsed.data.description?.trim() || parsed.data.command?.trim() || parsed.data.task_id
      if (parsed.data.kind === 'subagent') {
        this.#reportedBackgroundAgents.set(parsed.data.task_id, {
          id: parsed.data.task_id,
          description,
        })
      } else {
        this.#backgroundTaskMap.set(parsed.data.task_id, {
          id: parsed.data.task_id,
          description,
        })
      }
      this.#emitBackgroundState()
      return
    }

    if (kind === 'task_completed') {
      const parsed = XaiTaskCompletedUpdateSchema.safeParse(update)
      if (!parsed.success) return
      const taskId = parsed.data.task_snapshot?.task_id
      if (taskId) {
        this.#backgroundTaskMap.delete(taskId)
        this.#reportedBackgroundAgents.delete(taskId)
      }
      if (parsed.data.will_wake === true) {
        this.#pendingWakes += 1
      }
      this.#emitBackgroundState()
      return
    }

    if (kind === 'background_tasks') {
      const parsed = XaiBackgroundTasksUpdateSchema.safeParse(update)
      if (!parsed.success) return
      this.#backgroundTaskMap.clear()
      this.#reportedBackgroundAgents.clear()
      for (const task of parsed.data.tasks) {
        const status = task.status?.toLowerCase()
        if (status && FINISHED_TASK_STATUSES.has(status)) continue
        const description = task.description?.trim() || task.command?.trim() || task.task_id
        if (task.kind === 'subagent') {
          this.#reportedBackgroundAgents.set(task.task_id, { id: task.task_id, description })
        } else {
          this.#backgroundTaskMap.set(task.task_id, { id: task.task_id, description })
        }
      }
      this.#emitBackgroundState()
      return
    }

    if (kind === 'turn_completed') {
      const parsed = XaiTurnCompletedUpdateSchema.safeParse(update)
      if (!parsed.success) return
      const promptId = parsed.data.prompt_id
      if (promptId) {
        this.#recordCompletedPrompt(promptId)
        if (this.#queuedWakePromptId === promptId) this.#queuedWakePromptId = undefined
      }
      const turn = this.#activeTurn
      if (!turn?.providerInitiated) {
        if (!turn && promptId && isWakePromptId(promptId) && this.#pendingWakes > 0) {
          this.#pendingWakes -= 1
          this.#emitBackgroundState()
        }
        return
      }
      if (turn.wakePromptId && promptId && turn.wakePromptId !== promptId) return

      const stopReason = parsed.data.stop_reason
      const status =
        stopReason === 'cancelled'
          ? 'interrupted'
          : stopReason === 'error' || stopReason === 'refusal'
            ? 'failed'
            : 'completed'
      const { threadId, turnId } = turn
      this.#clearTurn(status === 'completed' ? 'completed' : 'failed')
      if (stopReason === 'error') {
        const errorObj = parsed.data.error
        const cause = errorObj
          ? new JsonRpcError(
              errorObj.code ?? -32603,
              errorObj.message ?? 'Internal error',
              errorObj.data as JsonRpcValue | undefined,
            )
          : new Error(parsed.data.agent_result?.trim() || 'The background follow-up turn failed.')
        this.emit('event', {
          type: 'thread.error',
          threadId,
          message: formatAcpErrorMessage(cause, () => this.#notSignedIn()),
        })
      } else if (stopReason === 'refusal') {
        this.emit('event', {
          type: 'thread.error',
          threadId,
          message: 'The agent refused to continue this turn.',
        })
      }
      this.emit('event', { type: 'turn.completed', turnId, status })
    }
  }

  #recordCompletedPrompt(promptId: string): void {
    this.#completedPromptIds.add(promptId)
    if (this.#completedPromptIds.size > COMPLETED_PROMPT_HISTORY_LIMIT) {
      const oldest = this.#completedPromptIds.values().next().value
      if (oldest !== undefined) this.#completedPromptIds.delete(oldest)
    }
  }

  /**
   * Opens a provider-initiated turn when Grok wakes up after a background task
   * or subagent finishes while no client turn is active.
   */
  #maybeStartWakeTurn(promptId?: string): boolean {
    if (
      this.#loadingSession ||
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
    if (!isWakePromptId(promptId) && this.#pendingWakes <= 0 && !matchesQueued) {
      return false
    }
    const wakePromptId = promptId ?? this.#queuedWakePromptId
    if (wakePromptId && this.#queuedWakePromptId === wakePromptId) {
      this.#queuedWakePromptId = undefined
    }
    if (this.#pendingWakes > 0) this.#pendingWakes -= 1
    const turnId = `${this.#threadId}-turn-${++this.#turnCounter}-${crypto.randomUUID().slice(0, 8)}`
    const streamer = new Streamer(turnId)
    this.#streamer = streamer
    this.#activeTurn = {
      threadId: this.#threadId,
      turnId,
      providerInitiated: true,
      ...(wakePromptId ? { wakePromptId } : {}),
    }
    this.#emitBackgroundState()
    this.emit('event', {
      type: 'turn.started',
      turn: { id: turnId, threadId: this.#threadId, status: 'running', createdAt: Date.now() },
    })
    return true
  }

  #allBackgroundAgents(): BackgroundRow[] {
    const merged = new Map<string, BackgroundRow>()
    for (const row of this.#reportedBackgroundAgents.values()) merged.set(row.id, row)
    for (const row of this.#spawnedBackgroundAgents.values()) merged.set(row.id, row)
    for (const row of this.#subagents.runningBackgroundAgents()) merged.set(row.id, row)
    return [...merged.values()]
  }

  #emitBackgroundState(): void {
    const tasks = [...this.#backgroundTaskMap.values()]
    const agents = this.#allBackgroundAgents()
    const listsChanged =
      !sameBackgroundRows(tasks, this.#lastBackgroundTasks) ||
      !sameBackgroundRows(agents, this.#lastBackgroundAgents)
    if (listsChanged) {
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
  #endBackgroundWork(): void {
    const lost: string[] = []
    const seen = new Set<string>()
    for (const row of [...this.#backgroundTaskMap.values(), ...this.#allBackgroundAgents()]) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      if (row.description) lost.push(row.description)
    }
    this.#backgroundTaskMap.clear()
    this.#reportedBackgroundAgents.clear()
    this.#spawnedBackgroundAgents.clear()
    this.#pendingWakes = 0
    this.#queuedWakePromptId = undefined
    this.#emitBackgroundState()
    if (lost.length > 0) this.emit('backgroundTasksLost', lost)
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
  ): void {
    if (method === '_x.ai/exit_plan_mode') {
      this.#onExitPlanModeRequest(params, respond)
      return
    }
    if (method === '_x.ai/ask_user_question') {
      this.#onAskUserQuestionRequest(params, respond)
      return
    }
    if (method !== 'session/request_permission') {
      // We declared no filesystem capability, so fs/* should never arrive.
      // Return a JSON-RPC method-not-found error rather than null so agents do
      // not mistake a refusal for a valid typed response.
      this.emit('log', `unhandled request from ${this.#spec.name}: ${method}`)
      throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, `Method not found: ${method}`)
    }

    const parsed = RequestPermissionParamsSchema.safeParse(params)
    if (!parsed.success) {
      this.emit('log', `invalid permission request from ${this.#spec.name}`)
      throw new JsonRpcError(JSONRPC_INVALID_PARAMS, `Invalid params for ${method}`)
    }
    const request = parsed.data
    let call = request.toolCall ?? {}
    const isOwnSession =
      !request.sessionId || !this.#sessionId || request.sessionId === this.#sessionId
    const requestingSession =
      typeof asRecord(call._meta)?.['x.ai/requestingSessionId'] === 'string'
        ? (asRecord(call._meta)?.['x.ai/requestingSessionId'] as string)
        : request.sessionId
    const isChildRequest = Boolean(
      requestingSession && this.#sessionId && requestingSession !== this.#sessionId,
    )
    if (!isOwnSession && !this.#subagents.hasChild(request.sessionId)) {
      respond({ outcome: { outcome: 'cancelled' } })
      return
    }
    if (!this.#streamer && isOwnSession) {
      this.#maybeStartWakeTurn()
    }
    if (!this.#streamer) {
      respond({ outcome: { outcome: 'cancelled' } })
      return
    }
    // Never replace a pending responder: two requests sharing a tool call id,
    // or arriving without one in the same millisecond, left the first one
    // unanswered and the agent blocked on it.
    const id =
      call.toolCallId &&
      !this.#pendingApprovals.has(call.toolCallId) &&
      !this.#pendingPlanExits.has(call.toolCallId)
        ? call.toolCallId
        : `approval-${crypto.randomUUID()}`
    const options = request.options ?? []

    // This is the only place a permissioned call is described. Its completion
    // update carries neither kind nor title, so record them now or the finished
    // command shows up as an anonymous "tool". A proposed edit is kept too: its
    // completion often no longer says what it changed. Child subagent calls are
    // not noted on the parent streamer so they do not pollute parent tool state.
    if (!isChildRequest && call.toolCallId) {
      // The request may name only what changed since the call started, so what an
      // earlier frame said of the call says what is asked here too.
      call = { ...call, ...this.#streamer.note(call.toolCallId, call) }
    }

    const auto = this.#autoDecision(call)
    if (auto) {
      const optionId = options.find((option) => option.kind === auto)?.optionId
      if (optionId) {
        respond({ outcome: { outcome: 'selected', optionId } })
        return
      }
      // Fall through and ask, rather than guess at an option the agent did not
      // offer.
    }

    this.#pendingApprovals.set(id, respond)
    this.#optionsById.set(id, options)
    this.#callsById.set(id, call)

    // Deletes and moves are file work, not commands. Everything else (a fetch, an MCP
    // tool, a read) is asked as a command, and a card reads that kind's text from
    // `command` alone: in `path` it stayed empty and nobody saw what they allowed.
    const kind = effectiveToolKind(call)
    const asked = askedFor(call)
    this.emit('event', {
      type: 'approval.requested',
      request: {
        id,
        ...(kind === 'edit' || kind === 'delete' || kind === 'move'
          ? { kind: 'file_change' as const, path: asked }
          : { kind: 'command' as const, command: asked }),
        createdAt: Date.now(),
      },
    })
  }

  #onExitPlanModeRequest(
    params: JsonRpcValue | undefined,
    respond: (result: JsonRpcValue) => void,
  ): void {
    const parsed = ExitPlanModeExtRequestSchema.safeParse(params)
    if (!parsed.success) {
      this.emit('log', `invalid exit_plan_mode request from ${this.#spec.name}`)
      throw new JsonRpcError(JSONRPC_INVALID_PARAMS, 'Invalid params for _x.ai/exit_plan_mode')
    }
    this.#hasXaiExtensions = true
    const request = parsed.data
    if (request.sessionId && this.#sessionId && request.sessionId !== this.#sessionId) {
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

    const id =
      request.toolCallId &&
      !this.#pendingApprovals.has(request.toolCallId) &&
      !this.#pendingPlanExits.has(request.toolCallId)
        ? request.toolCallId
        : `plan-exit-${crypto.randomUUID()}`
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
    const parsed = AskUserQuestionExtRequestSchema.safeParse(params)
    if (!parsed.success) {
      this.emit('log', `invalid ask_user_question request from ${this.#spec.name}`)
      throw new JsonRpcError(JSONRPC_INVALID_PARAMS, 'Invalid params for _x.ai/ask_user_question')
    }
    this.#hasXaiExtensions = true
    const request = parsed.data
    if (request.sessionId && this.#sessionId && request.sessionId !== this.#sessionId) {
      respond({ outcome: 'cancelled' })
      return
    }
    const mapped = mapXaiQuestions(request)
    if (mapped.length === 0) {
      respond({ outcome: 'cancelled' })
      return
    }
    if (!this.#activeTurn) this.#maybeStartWakeTurn()
    if (!this.#activeTurn) {
      respond({ outcome: 'cancelled' })
      return
    }
    const id =
      request.toolCallId && !this.#pendingUserInputs.has(request.toolCallId)
        ? request.toolCallId
        : `question-${crypto.randomUUID()}`
    this.#pendingUserInputs.set(id, { respond, mapped })
    this.emit('event', {
      type: 'user_input.requested',
      request: {
        id,
        turnId: this.#activeTurn.turnId,
        questions: mapped.map((entry) => entry.question),
        autoResolutionMs: null,
        createdAt: Date.now(),
      },
    })
  }

  /**
   * ACP always asks. Our approval modes decide which of those questions the
   * user actually sees — `full` answers all of them, `auto` answers the ones
   * that do not run a command or leave the project, and `ask` answers none.
   */
  #autoDecision(call: ToolCallFields): PermissionOptionKind | undefined {
    const kind = effectiveToolKind(call)
    // A plan turn runs read-only whatever the access level: looking goes through, a change to
    // a file is refused, and a command (which may change anything) is the user's to allow.
    if (this.#planTurn) {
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
    const stopReason = result.stopReason
    const status =
      stopReason === 'cancelled' ? 'interrupted' : stopReason === 'refusal' ? 'failed' : 'completed'
    // Finish the streamer this turn owns, never whichever one is current —
    // a late completion must not close the next turn's open items.
    const owned = streamer ?? this.#streamer
    if (owned !== this.#streamer) return
    this.#clearTurn(status === 'completed' ? 'completed' : 'failed')
    const usage = acpTurnUsage(result.usage, this.#model)
    if (usage) this.emit('event', { type: 'usage.updated', usage })

    // A refused or truncated turn must not look identical to a successful
    // one — the stop reason goes to the user, not into a log nobody reads.
    if (stopReason === 'refusal') {
      this.emit('event', {
        type: 'thread.error',
        threadId,
        message: 'The agent refused to continue this turn.',
      })
    } else if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests') {
      this.emit('event', {
        type: 'thread.error',
        threadId,
        message: `The turn stopped early (${stopReason.replace(/_/g, ' ')}).`,
      })
    } else if (stopReason && stopReason !== 'end_turn' && stopReason !== 'cancelled') {
      this.emit('log', `turn ended: ${stopReason}`)
    }

    this.emit('event', { type: 'turn.completed', turnId, status })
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

  #cancelPendingApprovals(): void {
    // Anything still waiting is now unanswerable — the turn it belonged to is
    // over. The agent is still blocked on its request, so it must hear
    // "cancelled", not silence; the UI must hear "resolved".
    for (const [id, respond] of this.#pendingApprovals) {
      respond({ outcome: { outcome: 'cancelled' } })
      this.emit('event', { type: 'approval.resolved', id })
    }
    this.#pendingApprovals.clear()
    this.#optionsById.clear()
    this.#callsById.clear()
    for (const [id, respondPlan] of this.#pendingPlanExits) {
      respondPlan({ outcome: 'revise', feedback: null })
      this.emit('event', { type: 'approval.resolved', id })
    }
    this.#pendingPlanExits.clear()
  }

  #cancelPendingUserInputs(): void {
    for (const [id, pending] of this.#pendingUserInputs) {
      pending.respond({ outcome: 'cancelled' })
      this.emit('event', { type: 'user_input.resolved', id })
    }
    this.#pendingUserInputs.clear()
  }
}

function isTurnContentUpdate(sessionUpdate: string | undefined): boolean {
  return (
    sessionUpdate === 'agent_message_chunk' ||
    sessionUpdate === 'agent_thought_chunk' ||
    sessionUpdate === 'tool_call' ||
    sessionUpdate === 'tool_call_update' ||
    sessionUpdate === 'plan'
  )
}

export function parseAcpThreadId(threadId: string, agentId: string): string {
  const prefix = `acp-${agentId}-`
  if (!threadId.startsWith(prefix) || threadId.length === prefix.length) {
    throw new Error(`thread does not belong to ACP agent "${agentId}"`)
  }
  return threadId.slice(prefix.length)
}
