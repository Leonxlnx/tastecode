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
import { askedFor, optionFor, type PermissionOption } from './approvals.js'
import { ACP_CAPABILITIES } from './capabilities.js'
import { mapAcpCommands, skillMentionAsCommand, startsWithAcpCommand } from './commands.js'
import { Streamer } from './events.js'
import type { AcpMcpServer } from './mcp.js'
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
  SessionNotificationSchema,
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

/** ACP's `auth_required` error code. */
const ACP_AUTH_REQUIRED = -32000

/** ACP's `auth_required` error, or an older agent that only says so in words. */
function isAuthRequired(cause: unknown): boolean {
  if (cause instanceof JsonRpcError && cause.code === ACP_AUTH_REQUIRED) return true
  return /auth/i.test(cause instanceof Error ? cause.message : String(cause))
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
  #sessionId: string | undefined
  #workspacePath = ''
  #model: string | undefined
  #effort: string | undefined
  /** The session's config selects, read from the session itself where it names them. */
  #modelConfigId: string | undefined
  #effortConfigId: string | undefined
  #modeConfigId: string | undefined
  #modeValues: string[] = []
  #streamer: Streamer | undefined
  #activeTurn: { threadId: string; turnId: string } | undefined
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
  /** The agent's last advertised commands; it sends them right after session/new. */
  #commands: ProviderCommand[] = []
  #commandsKey = '[]'

  constructor(agentId: string, launch?: AcpLaunchOptions, managedMcp?: AcpManagedMcp) {
    super()
    this.#managedMcp = managedMcp?.servers ?? []
    this.#spawn = launch?.spawn ?? spawnCli
    this.#provider = launch?.provider ?? 'acp'
    this.#mcpServers = launch?.mcpServers ?? []
    this.#assumeHttpMcp = launch?.assumeHttpMcp ?? false
    this.#modeForApproval = launch?.modeForApproval
    this.#env = launch?.env
    this.#plan = launch?.plan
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
    return {
      ...ACP_CAPABILITIES,
      images: this.#images,
      imageFiles: true,
      ...(this.#plan ? { plan: this.#plan } : {}),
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
      // Agents report an expired or missing login as a bare protocol error.
      // Passing that through gives the user two words and no way forward, so
      // it becomes the one instruction that actually fixes it.
      if (isAuthRequired(cause)) throw new Error(this.#notSignedIn())
      throw cause
    })
    if (!session.sessionId) throw new Error(`${this.#spec.name} started no session`)
    this.#sessionId = session.sessionId
    this.#recordConfigOptions(session)
    await this.#answered(this.#selectStartSettings(options), SESSION_QUIET_MS)

    return {
      id: `acp-${this.#spec.id}-${session.sessionId}`,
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
    const loaded = await this.#answered(
      rpc.request('session/load', {
        sessionId,
        cwd: workspacePath,
        mcpServers: this.#sessionMcpServers(),
      }),
      SESSION_QUIET_MS,
    )
    this.#sessionId = sessionId
    const reloaded = NewSessionResultSchema.safeParse(loaded ?? {})
    this.#recordConfigOptions(reloaded.success ? reloaded.data : undefined)
    await this.#answered(this.#selectStartSettings(options), SESSION_QUIET_MS)
    return {
      id: `acp-${this.#spec.id}-${sessionId}`,
      provider: this.#provider,
      workspacePath,
      createdAt: Date.now(),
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
          // the turn), so the prompt's auth_required gets the same words.
          message:
            cause instanceof JsonRpcError && cause.code === ACP_AUTH_REQUIRED
              ? this.#notSignedIn()
              : cause instanceof Error
                ? cause.message
                : String(cause),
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
    // An agent blocked on a permission request cannot resolve that prompt, so
    // the spec has the client answer each one `cancelled` after the cancel.
    this.#cancelPendingApprovals()
  }

  respondToApproval(approvalId: string, decision: ApprovalDecision): void {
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
    for (const [id, respond] of [...this.#pendingApprovals]) {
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
    const stopped = this.#rpc ? Promise.resolve(this.#rpc.dispose()) : this.#processStop
    this.#rpc = undefined
    this.#initialize = undefined
    this.#sessionId = undefined
    this.#model = undefined
    this.#effort = undefined
    this.#modelConfigId = undefined
    this.#effortConfigId = undefined
    this.#modeConfigId = undefined
    this.#modeValues = []
    this.#loadSession = false
    this.#pendingApprovals.clear()
    this.#callsById.clear()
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
    try {
      await previous?.dispose()
      this.#settings = next
      const rpc = await this.#connect(this.#workspacePath, next.model, generation)
      if (!this.#loadSession)
        throw new Error(`${this.#spec.name} no longer supports session resume`)
      await this.#answered(
        rpc.request('session/load', {
          sessionId,
          cwd: this.#workspacePath,
          mcpServers: this.#sessionMcpServers(),
        }),
        SESSION_QUIET_MS,
      )
      this.#sessionId = sessionId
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
    this.#modelConfigId =
      (data ? modelConfigOption(data)?.id : undefined) ?? this.#spec.modelConfigId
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
    await this.#rpc.request('session/set_config_option', {
      sessionId: this.#sessionId,
      configId: this.#modelConfigId,
      value: model,
    })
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
    if (method !== 'session/update') return
    const notification = SessionNotificationSchema.safeParse(params)
    if (!notification.success) return
    const update = notification.data.update
    if (!update) return

    if (update.sessionUpdate === 'usage_update') {
      const usage = acpSessionUsage(update, this.#model)
      if (usage) this.emit('event', { type: 'usage.updated', usage })
      return
    }

    // Agents advertise commands right after session/new, before any turn and
    // before that request even answers, so this runs without a streamer. The
    // older draft name is still accepted.
    if (
      update.sessionUpdate === 'available_commands_update' ||
      update.sessionUpdate === 'available_commands'
    ) {
      const sessionId = notification.data.sessionId
      if (sessionId && this.#sessionId && sessionId !== this.#sessionId) return
      this.#setCommands(mapAcpCommands(update.availableCommands ?? []))
      return
    }

    if (!this.#streamer) return

    if (update.sessionUpdate === 'current_mode_update') return

    for (const event of this.#streamer.translate(update)) {
      this.emit('event', event)
    }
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
    if (method !== 'session/request_permission') {
      // We declared no filesystem capability, so fs/* should never arrive. If
      // one does, refusing is better than silently reading a file.
      this.emit('log', `unhandled request from ${this.#spec.name}: ${method}`)
      respond(null)
      return
    }

    const parsed = RequestPermissionParamsSchema.safeParse(params)
    if (!parsed.success) {
      this.emit('log', `invalid permission request from ${this.#spec.name}`)
      respond(null)
      return
    }
    const request = parsed.data
    if (!this.#streamer) {
      respond({ outcome: { outcome: 'cancelled' } })
      return
    }
    let call = request.toolCall ?? {}
    // Never replace a pending responder: two requests sharing a tool call id,
    // or arriving without one in the same millisecond, left the first one
    // unanswered and the agent blocked on it.
    const id =
      call.toolCallId && !this.#pendingApprovals.has(call.toolCallId)
        ? call.toolCallId
        : `approval-${crypto.randomUUID()}`
    const options = request.options ?? []

    // This is the only place a permissioned call is described. Its completion
    // update carries neither kind nor title, so record them now or the finished
    // command shows up as an anonymous "tool". A proposed edit is kept too: its
    // completion often no longer says what it changed.
    if (call.toolCallId) {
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
    const asked = askedFor(call)
    this.emit('event', {
      type: 'approval.requested',
      request: {
        id,
        ...(call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move'
          ? { kind: 'file_change' as const, path: asked }
          : { kind: 'command' as const, command: asked }),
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
    // A plan turn runs read-only whatever the access level: looking goes through, a change to
    // a file is refused, and a command (which may change anything) is the user's to allow.
    if (this.#planTurn) {
      const kind = call.kind
      if (kind === 'read' || kind === 'search' || kind === 'think') return 'allow_once'
      if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'reject_once'
      return undefined
    }
    if (this.#approval === 'full') return 'allow_once'
    if (this.#approval !== 'auto') return undefined
    const kind = call.kind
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
    for (const event of owned?.finish(toolStatus) ?? []) this.emit('event', event)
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
  }
}

export function parseAcpThreadId(threadId: string, agentId: string): string {
  const prefix = `acp-${agentId}-`
  if (!threadId.startsWith(prefix) || threadId.length === prefix.length) {
    throw new Error(`thread does not belong to ACP agent "${agentId}"`)
  }
  return threadId.slice(prefix.length)
}
