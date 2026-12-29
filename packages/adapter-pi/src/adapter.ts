import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  COMPACTING,
  compactedLine,
  notCompactedLine,
  type ApprovalDecision,
  type ApprovalMode,
  type Capabilities,
  type DomainEvent,
  type Item,
  type McpServerConfig,
  type Model,
  type Thread,
} from '@harness/contracts'
import {
  JsonRpcValueSchema,
  killTree,
  ProtocolFrameError,
  readNdjson,
  spawnCli,
  type JsonRpcValue,
} from '@harness/proc'
import { patience, type Patience } from '@harness/proc/patience'
import { z } from 'zod'
import { PI_CAPABILITIES } from './capabilities.js'
import { preparePiMcpExtension } from './mcp-extension.js'

export { PI_CAPABILITIES } from './capabilities.js'

type Spawn = typeof spawnCli
type Events = { event: [DomainEvent]; log: [string]; providerSessionId: [string] }

export type PiAdapterOptions = {
  command: string
  args?: string[]
  displayName?: string
  spawn?: Spawn
  workspacePath?: string
  mcpServers?: McpServerConfig[] | undefined
  mcpCredentials?: Record<string, string> | undefined
}

type PiStartOptions = {
  model?: string | undefined
  effort?: string | undefined
  approval?: ApprovalMode | undefined
  instructions?: string | undefined
  mcpServers?: McpServerConfig[] | undefined
  mcpCredentials?: Record<string, string> | undefined
}

type PiTurnOptions = Pick<PiStartOptions, 'model' | 'effort'>

const PiResponseSchema = z.object({
  id: z.string().optional(),
  type: z.literal('response'),
  command: z.string(),
  success: z.boolean(),
  data: JsonRpcValueSchema.optional(),
  error: z.string().optional(),
})

const PiModelSchema = z.object({
  provider: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  contextWindow: z.number().optional(),
  reasoning: z.boolean().optional(),
})

const PiMessageSchema = z.object({
  role: z.string().optional(),
  stopReason: z.string().optional(),
  errorMessage: z.string().optional(),
  usage: z
    .object({
      input: z.number().optional(),
      output: z.number().optional(),
      cacheRead: z.number().optional(),
      reasoning: z.number().optional(),
      totalTokens: z.number().optional(),
      cost: z.object({ total: z.number().optional() }).optional(),
    })
    .optional(),
})

const PiEventSchema = z.object({
  type: z.string().optional(),
  willRetry: z.boolean().optional(),
  assistantMessageEvent: z
    .object({ type: z.string().optional(), delta: z.string().optional() })
    .optional(),
  message: PiMessageSchema.optional(),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
  args: JsonRpcValueSchema.optional(),
  result: JsonRpcValueSchema.optional(),
  partialResult: JsonRpcValueSchema.optional(),
  isError: z.boolean().optional(),
  /** Of a compaction's end. */
  aborted: z.boolean().optional(),
  errorMessage: z.string().optional(),
})

const ExtensionUiRequestSchema = z.object({
  type: z.literal('extension_ui_request'),
  id: z.string().optional(),
})

const PiStateSchema = z.object({
  sessionId: z.string().optional(),
  model: PiModelSchema.optional(),
  thinkingLevel: z.string().optional(),
  isStreaming: z.boolean().optional(),
  isCompacting: z.boolean().optional(),
})
const PiAvailableModelsSchema = z.object({ models: z.array(PiModelSchema).optional() })
const PiThinkingLevelsSchema = z.object({ levels: z.array(z.string()).optional() })
const ToolResultSchema = z.object({
  content: z.array(z.object({ text: z.string().optional() })).optional(),
})

/** How many bytes of output a tool update's text ends, once Pi cut its start. */
const PartialTruncationSchema = z.object({
  details: z.object({ truncation: z.object({ totalBytes: z.number() }).nullish() }).nullish(),
})

/** How long Pi may take to answer a command. A process that ends is noticed at once. */
const REQUEST_TIMEOUT_MS = 60_000
/** The first one also waits for the program itself to start, which takes far longer than usual
    once the processor is full. */
const FIRST_REQUEST_TIMEOUT_MS = 180_000

type PiResponse = z.infer<typeof PiResponseSchema>
type PiMessage = z.infer<typeof PiMessageSchema>
type PiEvent = z.infer<typeof PiEventSchema>

/** The open item of a compaction. */
const COMPACTION = 'compaction'

/** A tool's `text` is its row as Pi last sent it, and `total` the UTF-8 bytes its output ends. */
type OpenItem = { item: Item; text: string; total?: number }

/**
 * Pi's documented RPC mode: strict JSONL commands on stdin and responses plus
 * streaming session events on stdout. Custom forks can extend that protocol,
 * but this adapter deliberately consumes only the stable common subset.
 */
export class PiAdapter extends EventEmitter<Events> {
  #sessionId: string | undefined
  #processStop: Promise<void> = Promise.resolve()
  readonly #command: string
  readonly #args: string[]
  readonly #displayName: string
  readonly #spawn: Spawn
  readonly #defaultWorkspacePath: string | undefined
  readonly #defaultMcpServers: McpServerConfig[]
  readonly #defaultMcpCredentials: Record<string, string>
  #mcpServers: McpServerConfig[] = []
  #mcpCredentials: Record<string, string> = {}
  #child: ChildProcessWithoutNullStreams | undefined
  #workspacePath = ''
  #threadId: string | undefined
  #activeTurnId: string | undefined
  #turnCounter = 0
  #itemCounter = 0
  #requestCounter = 0
  /** Whether the process that runs has answered anything yet. */
  #answered = false
  #pending = new Map<
    string,
    {
      resolve: (value: JsonRpcValue | undefined) => void
      reject: (error: Error) => void
      limit: Patience
    }
  >()
  #items = new Map<string, OpenItem>()
  #turnFailed = false
  #pendingError: string | undefined
  #interrupting = false
  #sendsAgentSettled = false
  #compacting = false
  /** One Pi went on after without a word of how it went. */
  #leftCompaction: OpenItem | undefined
  /** The agent stopped, and has not started again since. */
  #agentEnded = false
  /** Pi's agent has begun on the prompt of this turn. */
  #agentRan = false
  /** The turn was stopped before that; an agent that begins all the same is stopped as well. */
  #stoppedBeforeRun = false
  #agentRunSeq = 0
  #instructions: string | undefined
  #instructionsPending = false
  #model: string | undefined
  #effort: string | undefined
  #intentionalStop = false
  readonly #contextWindows = new Map<string, number | undefined>()

  constructor(options: PiAdapterOptions) {
    super()
    this.#command = options.command
    this.#args = options.args ?? []
    this.#displayName = options.displayName ?? 'Pi'
    this.#spawn = options.spawn ?? spawnCli
    this.#defaultWorkspacePath = options.workspacePath
    this.#defaultMcpServers = options.mcpServers ?? []
    this.#defaultMcpCredentials = options.mcpCredentials ?? {}
  }

  get capabilities(): Capabilities {
    return PI_CAPABILITIES
  }

  /**
   * Pi's own session id, so the server knows the session Pi saves as this chat's.
   * It is known once the session starts, before a listener may exist, so a late
   * listener hears it at once.
   */
  onProviderSessionId(listener: (sessionId: string) => void): void {
    this.on('providerSessionId', listener)
    if (this.#sessionId) listener(this.#sessionId)
  }

  async startThread(workspacePath: string, options: PiStartOptions = {}): Promise<Thread> {
    if (options.approval === 'auto-review') {
      throw new Error('Pi RPC does not support automatic approval review')
    }
    this.#workspacePath = workspacePath
    this.#instructions = options.instructions
    this.#instructionsPending = Boolean(options.instructions)
    this.#model = options.model
    this.#effort = options.effort
    this.#mcpServers = options.mcpServers ?? this.#defaultMcpServers
    this.#mcpCredentials = options.mcpCredentials ?? this.#defaultMcpCredentials
    await this.#startProcess(workspacePath)
    const state = await this.#requestParsed('get_state', {}, PiStateSchema)
    await this.#applyModelOptions()
    const sessionId = state.sessionId || crypto.randomUUID()
    this.#threadId = `pi-${sessionId}`
    if (state.sessionId) {
      this.#sessionId = state.sessionId
      this.emit('providerSessionId', state.sessionId)
    }
    return {
      id: this.#threadId,
      provider: 'pi',
      workspacePath,
      createdAt: Date.now(),
    }
  }

  async sendTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    options: PiTurnOptions = {},
  ): Promise<string> {
    if (!this.#child || threadId !== this.#threadId) throw new Error('Pi session has not started')
    if (this.#activeTurnId) throw new Error('a Pi turn is already running')
    if (attachments.length > 0) throw new Error('Pi RPC file attachments are not supported yet')
    if ('model' in options) this.#model = options.model
    if ('effort' in options) this.#effort = options.effort
    await this.#applyModelOptions()

    const turnId = `${threadId}-turn-${++this.#turnCounter}`
    this.#activeTurnId = turnId
    this.#turnFailed = false
    this.#pendingError = undefined
    this.#interrupting = false
    this.#compacting = false
    this.#agentEnded = false
    this.#agentRan = false
    this.#stoppedBeforeRun = false
    this.#agentRunSeq += 1
    this.#itemCounter = 0
    this.#items.clear()
    this.emit('event', {
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
    })
    const prompt =
      this.#instructionsPending && this.#instructions
        ? `<system-instructions>\n${this.#instructions}\n</system-instructions>\n\n${text}`
        : text
    this.#instructionsPending = false
    try {
      await this.#request('prompt', { message: prompt })
    } catch (error) {
      this.#failTurn(error instanceof Error ? error.message : String(error))
      throw error
    }
    return turnId
  }

  async steer(threadId: string, text: string, attachments: string[] = []): Promise<void> {
    if (threadId !== this.#threadId || !this.#activeTurnId) {
      throw new Error('Pi has no active turn to steer')
    }
    if (attachments.length > 0) throw new Error('Pi RPC file attachments are not supported yet')
    await this.#request('steer', { message: text })
  }

  async interrupt(): Promise<void> {
    if (!this.#activeTurnId) return
    const turnId = this.#activeTurnId
    this.#interrupting = true
    this.#stoppedBeforeRun = !this.#agentRan
    try {
      await this.#request('abort')
    } catch (cause) {
      this.#failTurn(cause instanceof Error ? cause.message : String(cause))
      return
    }
    // Pi waits for its agent before it answers; with none left to stop, no event ends the turn.
    if (this.#activeTurnId === turnId) this.#finishWhenIdle(turnId)
  }

  respondToApproval(_approvalId: string, _decision: ApprovalDecision): void {}

  /**
   * How many tokens a model's context holds, as Pi lists it; without a model,
   * the one the session runs now. A listed model is read once.
   */
  async modelContextWindow(model = this.#model): Promise<number | undefined> {
    if (!this.#child) return undefined
    if (!model)
      return (await this.#requestParsed('get_state', {}, PiStateSchema)).model?.contextWindow
    if (!this.#contextWindows.has(model)) {
      const { models = [] } = await this.#requestParsed(
        'get_available_models',
        {},
        PiAvailableModelsSchema,
      )
      for (const listed of models) {
        if (listed.provider && listed.id) {
          this.#contextWindows.set(`${listed.provider}/${listed.id}`, listed.contextWindow)
        }
      }
      if (!this.#contextWindows.has(model)) this.#contextWindows.set(model, undefined)
    }
    return this.#contextWindows.get(model)
  }

  /** Fast readiness check: counts available models without probing thinking levels. */
  async availableModelCount(): Promise<number> {
    await this.#startProcess(
      this.#workspacePath || this.#defaultWorkspacePath || process.cwd(),
      true,
    )
    const available = await this.#requestParsed('get_available_models', {}, PiAvailableModelsSchema)
    return (available.models ?? []).filter((model) => Boolean(model.provider && model.id)).length
  }

  async listModels(): Promise<Model[]> {
    // Discovery should not create an empty Pi session file every time the
    // renderer refreshes its catalog.
    await this.#startProcess(
      this.#workspacePath || this.#defaultWorkspacePath || process.cwd(),
      true,
    )
    const [available, state] = await Promise.all([
      this.#requestParsed('get_available_models', {}, PiAvailableModelsSchema),
      this.#requestParsed('get_state', {}, PiStateSchema),
    ])
    const selected = state.model
    const models: Model[] = []
    try {
      for (const model of available.models ?? []) {
        if (!model.provider || !model.id) continue
        let reasoningEfforts: string[] = []
        if (model.reasoning) {
          try {
            await this.#request('set_model', { provider: model.provider, modelId: model.id })
            const thinking = await this.#requestParsed(
              'get_available_thinking_levels',
              {},
              PiThinkingLevelsSchema,
            )
            reasoningEfforts = thinking.levels ?? []
          } catch (error) {
            this.emit(
              'log',
              `${this.#displayName} could not inspect reasoning levels for ${model.provider}/${model.id}: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        }
        models.push({
          id: `${model.provider}/${model.id}`,
          displayName: model.name || model.id,
          description: model.provider,
          isDefault: selected?.provider === model.provider && selected.id === model.id,
          reasoningEfforts,
          ...(selected?.provider === model.provider &&
          selected.id === model.id &&
          state.thinkingLevel &&
          reasoningEfforts.includes(state.thinkingLevel)
            ? { defaultReasoningEffort: state.thinkingLevel }
            : {}),
          serviceTiers: [],
        })
      }
    } finally {
      if (selected?.provider && selected.id) {
        await this.#request('set_model', {
          provider: selected.provider,
          modelId: selected.id,
        }).catch(() => {})
      }
      if (state.thinkingLevel) {
        await this.#request('set_thinking_level', { level: state.thinkingLevel }).catch(() => {})
      }
    }
    return models
  }

  dispose(): Promise<void> {
    this.#intentionalStop = true
    const stopped = this.#child ? killTree(this.#child) : this.#processStop
    this.#child = undefined
    this.#rejectPending(new Error(`${this.#displayName} stopped`))
    this.#activeTurnId = undefined
    this.#threadId = undefined
    this.#sendsAgentSettled = false
    this.#compacting = false
    this.#agentRunSeq += 1
    this.#items.clear()
    this.#processStop = stopped
    return stopped
  }

  async #startProcess(cwd: string, ephemeral = false): Promise<void> {
    if (this.#child) return
    this.#answered = false
    this.#intentionalStop = false
    const mcpExtension = ephemeral
      ? undefined
      : preparePiMcpExtension(this.#mcpServers, this.#mcpCredentials)
    const child = this.#spawn(
      this.#command,
      [
        ...this.#args,
        ...(ephemeral ? ['--no-session'] : []),
        ...(mcpExtension ? ['-e', mcpExtension.file] : []),
        '--mode',
        'rpc',
      ],
      { cwd, ...(mcpExtension ? { env: mcpExtension.env } : {}) },
    )
    this.#child = child
    readNdjson(
      child.stdout,
      (value) => this.#onValue(value),
      (line) => this.emit('log', `${this.#displayName} non-JSON output: ${line.slice(0, 200)}`),
      {
        onError: (error) => {
          // A throwing event listener leaves the stream intact; keep reading it.
          if (!(error instanceof ProtocolFrameError)) {
            this.emit('log', `${this.#displayName} event handling failed: ${error.message}`)
            return
          }
          this.#processFailed(error.message)
          void killTree(child)
        },
      },
    )
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => this.emit('log', chunk.trimEnd()))
    child.stdin.on('error', (error) => {
      if (this.#child === child) this.#processFailed(error.message)
    })
    child.on('error', (error) => {
      if (this.#child === child) this.#processFailed(error.message)
    })
    child.on('close', (code) => {
      if (this.#child !== child) return
      this.#child = undefined
      if (!this.#intentionalStop) {
        this.#processFailed(`${this.#displayName} exited with code ${code ?? 'unknown'}`)
      }
    })
  }

  #request(
    type: string,
    fields: Record<string, JsonRpcValue> = {},
  ): Promise<JsonRpcValue | undefined> {
    const child = this.#child
    if (!child) return Promise.reject(new Error(`${this.#displayName} is not running`))
    const id = `harness-${++this.#requestCounter}`
    return new Promise((resolve, reject) => {
      const ms = this.#answered ? REQUEST_TIMEOUT_MS : FIRST_REQUEST_TIMEOUT_MS
      const limit = patience(ms, () => {
        this.#pending.delete(id)
        reject(new Error(`${this.#displayName} did not answer ${type}`))
      })
      this.#pending.set(id, { resolve, reject, limit })
      child.stdin.write(`${JSON.stringify({ id, type, ...fields })}\n`, (error) => {
        if (!error) return
        const pending = this.#pending.get(id)
        if (!pending) return
        this.#pending.delete(id)
        pending.limit.end()
        pending.reject(error)
      })
    })
  }

  #requestParsed<Result>(
    type: string,
    fields: Record<string, JsonRpcValue>,
    result: z.ZodType<Result>,
  ): Promise<Result> {
    return this.#request(type, fields).then((value) => result.parse(value))
  }

  #onValue(value: JsonRpcValue): void {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return
    if (value['type'] === 'response') {
      const response = PiResponseSchema.safeParse(value)
      if (response.success) this.#onResponse(response.data)
      return
    }
    if (value['type'] === 'extension_ui_request') {
      const request = ExtensionUiRequestSchema.safeParse(value)
      if (!request.success) return
      this.emit(
        'log',
        `${this.#displayName} requested extension UI that this custom integration cannot answer`,
      )
      if (request.data.id && this.#child) {
        this.#child.stdin.write(
          `${JSON.stringify({
            type: 'extension_ui_response',
            id: request.data.id,
            cancelled: true,
          })}\n`,
        )
      }
      return
    }
    const event = PiEventSchema.safeParse(value)
    if (event.success) this.#onEvent(event.data)
  }

  #onResponse(response: PiResponse): void {
    if (!response.id) return
    const pending = this.#pending.get(response.id)
    if (!pending) return
    this.#pending.delete(response.id)
    this.#answered = true
    pending.limit.end()
    if (response.success) pending.resolve(response.data)
    else pending.reject(new Error(response.error || `${response.command} failed`))
  }

  #onEvent(event: PiEvent): void {
    const turnId = this.#activeTurnId
    if (event.type === 'agent_start' && this.#stoppedBeforeRun)
      this.#request('abort').catch(() => undefined)
    if (!turnId) return
    if (event.type === 'agent_start') {
      this.#agentRan = true
      this.#agentEnded = false
      this.#agentRunSeq += 1
      return
    }
    if (event.type === 'compaction_start' || event.type === 'auto_compaction_start') {
      // Pi 0.84 runs auto-compaction after agent_end and closes the whole run with agent_settled.
      // Before 0.80.4 nothing follows its end, so this alone promises no agent_settled.
      this.#compacting = true
      this.#agentRunSeq += 1
      this.#startCompaction(turnId)
      return
    }
    if (event.type === 'compaction_end' || event.type === 'auto_compaction_end') {
      this.#compacting = false
      this.#endCompaction(event)
      if (event.willRetry === true) {
        this.#pendingError = undefined
        this.#agentRunSeq += 1
      } else if (this.#agentEnded && !this.#sendsAgentSettled) {
        // An older Pi also compacts before it starts on a prompt; that ends no turn.
        this.#finishWhenIdle(turnId)
      }
      return
    }
    if (event.type === 'message_update') {
      this.#agentRunSeq += 1
      const update = event.assistantMessageEvent
      if (update?.delta) this.#endCompaction()
      if (update?.type === 'text_delta' && update.delta) {
        this.#deltaItem('message', 'assistant', update.delta)
      } else if (update?.type === 'thinking_delta' && update.delta) {
        this.#deltaItem('reasoning', undefined, update.delta)
      }
      return
    }
    if (event.type === 'message_end') {
      this.#completeItem('message')
      this.#completeItem('reasoning')
      this.#emitUsage(event.message)
      if (event.message?.stopReason === 'error') {
        this.#pendingError = event.message.errorMessage ?? 'Pi stopped with an error'
      }
      return
    }
    if (event.type === 'tool_execution_start' && event.toolCallId) {
      this.#agentRunSeq += 1
      this.#endCompaction()
      this.#startTool(event.toolCallId, event.toolName ?? 'tool', event.args)
      return
    }
    if (event.type === 'tool_execution_update' && event.toolCallId) {
      this.#updateTool(event.toolCallId, event.partialResult)
      return
    }
    if (event.type === 'tool_execution_end' && event.toolCallId) {
      this.#completeTool(event.toolCallId, event.result, event.isError === true)
      return
    }
    if (event.type === 'agent_end' && event.willRetry === true) {
      // Pi's auto-retry emits an error message_end before starting the next
      // attempt. It is not the turn result unless the agent finally settles.
      this.#pendingError = undefined
      this.#agentRunSeq += 1
      return
    }
    if (event.type === 'agent_end') {
      // Pi 0.84 runs post-agent compaction and overflow recovery between
      // `agent_end` and `agent_settled` while `isStreaming` stays true. Only
      // finish on `agent_end` when Pi reports it is no longer streaming or
      // compacting (older Pi that never emits `agent_settled`).
      this.#agentEnded = true
      if (this.#sendsAgentSettled || this.#compacting) return
      this.#finishWhenIdle(turnId)
      return
    }
    if (event.type === 'agent_settled') {
      this.#sendsAgentSettled = true
      this.#compacting = false
      this.#finishTurn()
    }
  }

  /** Ends the turn unless Pi says that it still works on it, or went on by the time it answers. */
  #finishWhenIdle(turnId: string): void {
    const seq = this.#agentRunSeq
    const settled = () =>
      this.#activeTurnId === turnId && this.#agentRunSeq === seq && !this.#compacting
    void this.#requestParsed('get_state', {}, PiStateSchema)
      .then((state) => {
        if (!settled()) return
        if (state.isStreaming === true) {
          // Streaming after its agent ended: the Pi that closes the run with agent_settled.
          if (this.#agentEnded) this.#sendsAgentSettled = true
          return
        }
        if (state.isCompacting !== true) this.#finishTurn()
      })
      .catch(() => {
        if (settled()) this.#finishTurn()
      })
  }

  #deltaItem(type: 'message' | 'reasoning', role: 'assistant' | undefined, delta: string): void {
    const turnId = this.#activeTurnId!
    let open = this.#items.get(type)
    if (!open) {
      const item: Item = {
        id: `${turnId}-${type}-${++this.#itemCounter}`,
        turnId,
        type,
        status: 'started',
        ...(role ? { role } : {}),
        text: '',
        createdAt: Date.now(),
      }
      open = { item, text: '' }
      this.#items.set(type, open)
      this.emit('event', { type: 'item.started', item })
    }
    open.text += delta
    this.emit('event', { type: 'item.delta', turnId, itemId: open.item.id, textDelta: delta })
  }

  #completeItem(key: string): void {
    const open = this.#items.get(key)
    if (!open) return
    this.#items.delete(key)
    this.emit('event', {
      type: 'item.completed',
      item: { ...open.item, status: 'completed', text: open.text },
    })
  }

  /** A line of the chat, as every agent's compaction is one. */
  #startCompaction(turnId: string): void {
    if (this.#items.has(COMPACTION)) return
    const item: Item = {
      id: `${turnId}-compaction-${++this.#itemCounter}`,
      turnId,
      type: 'notice',
      status: 'started',
      text: COMPACTING,
      createdAt: Date.now(),
    }
    this.#items.set(COMPACTION, { item, text: COMPACTING })
    this.#leftCompaction = undefined
    this.emit('event', { type: 'item.started', item })
  }

  /** Without a word of how it went (`event`) Pi went on, or the turn ended in it: no line. Pi can
      still say it after it went on. */
  #endCompaction(event?: PiEvent): void {
    const open = this.#items.get(COMPACTION) ?? (event && this.#leftCompaction)
    if (!open) return
    this.#items.delete(COMPACTION)
    this.#leftCompaction = event ? undefined : open
    const why = event?.errorMessage?.trim().split('\n', 1)[0]
    const item: Item =
      !event || event.aborted
        ? { ...open.item, status: 'failed' }
        : { ...open.item, status: 'completed', text: why ? notCompactedLine(why) : compactedLine() }
    this.emit('event', { type: 'item.completed', item })
  }

  #startTool(toolCallId: string, name: string, args: JsonRpcValue | undefined): void {
    const turnId = this.#activeTurnId!
    const details =
      typeof args === 'object' && args !== null && !Array.isArray(args) ? args : undefined
    const commandText = typeof details?.['command'] === 'string' ? details['command'] : undefined
    const filePath = typeof details?.['path'] === 'string' ? details['path'] : undefined
    const itemType =
      name === 'bash'
        ? 'command'
        : name === 'write' || name === 'edit'
          ? 'file_change'
          : 'tool_call'
    const item: Item = {
      id: `${turnId}-tool-${toolCallId}`,
      turnId,
      type: itemType,
      status: 'started',
      ...(itemType === 'command' ? { command: commandText ?? name } : {}),
      // Its input as a line after the name, as every adapter writes a call and history.ts reads one.
      ...(itemType === 'tool_call'
        ? { text: details ? `${name}\n${JSON.stringify(details)}` : name }
        : {}),
      ...(itemType === 'file_change' && filePath
        ? {
            path: filePath,
          }
        : {}),
      createdAt: Date.now(),
    }
    this.#items.set(`tool:${toolCallId}`, { item, text: item.text ?? '' })
    this.emit('event', { type: 'item.started', item })
  }

  /**
   * Pi sends a tool's whole output so far with every update ("the accumulated output so far
   * (not just the delta)", its RPC docs), bash about every 100 ms, so only what the row has
   * not had yet is a delta. Bash keeps the tail of a long output (its last 2,000 lines or
   * 50 KB); once the start is cut, the update's `totalBytes`, the UTF-8 bytes of all output so
   * far, says how much of its end is new. Output that changed any other way is not streamed:
   * the completed row brings it.
   */
  #updateTool(toolCallId: string, partial: JsonRpcValue | undefined): void {
    const open = this.#items.get(`tool:${toolCallId}`)
    if (!open) return
    const output = resultText(partial)
    if (!output) return
    const text = toolText(open.item, output)
    const total = PartialTruncationSchema.safeParse(partial).data?.details?.truncation?.totalBytes
    let delta = ''
    if (text.startsWith(open.text)) delta = text.slice(open.text.length)
    else if (total !== undefined && open.total !== undefined && total > open.total) {
      const bytes = Buffer.from(output, 'utf8')
      delta = bytes.subarray(Math.max(0, bytes.length - (total - open.total))).toString('utf8')
    }
    open.text = text
    open.total = total ?? Buffer.byteLength(output, 'utf8')
    if (!delta) return
    this.emit('event', {
      type: 'item.delta',
      turnId: open.item.turnId,
      itemId: open.item.id,
      textDelta: delta,
    })
  }

  #completeTool(toolCallId: string, result: JsonRpcValue | undefined, failed: boolean): void {
    const key = `tool:${toolCallId}`
    const open = this.#items.get(key)
    if (!open) return
    this.#items.delete(key)
    const output = resultText(result)
    const text = output ? toolText(open.item, output) : open.text
    this.emit('event', {
      type: 'item.completed',
      item: {
        ...open.item,
        status: failed ? 'failed' : 'completed',
        ...(text ? { text } : {}),
      },
    })
  }

  #emitUsage(message: PiMessage | undefined): void {
    const usage = message?.usage
    if (!usage) return
    const input = number(usage.input)
    const cached = number(usage.cacheRead)
    const output = number(usage.output)
    const cost = usage.cost?.total
    this.emit('event', {
      type: 'usage.updated',
      usage: {
        inputTokens: input,
        cachedInputTokens: cached,
        outputTokens: output,
        reasoningTokens: number(usage.reasoning),
        totalTokens: number(usage.totalTokens) || input + cached + output,
        inputIncludesCached: false,
        ...(cost !== undefined && cost >= 0 ? { costUsd: cost } : {}),
      },
    })
  }

  async #applyModelOptions(): Promise<void> {
    if (this.#model) {
      const slash = this.#model.indexOf('/')
      if (slash < 1 || slash === this.#model.length - 1) {
        throw new Error('Pi models use provider/model')
      }
      await this.#request('set_model', {
        provider: this.#model.slice(0, slash),
        modelId: this.#model.slice(slash + 1),
      })
    }
    if (this.#effort) await this.#request('set_thinking_level', { level: this.#effort })
  }

  #finishTurn(): void {
    const turnId = this.#activeTurnId
    if (!turnId) return
    this.#endCompaction()
    this.#leftCompaction = undefined
    for (const key of this.#items.keys()) this.#completeItem(key)
    if (this.#pendingError) {
      this.#turnFailed = true
      this.emit('event', {
        type: 'thread.error',
        threadId: this.#threadId!,
        message: this.#pendingError,
      })
      this.#pendingError = undefined
    }
    const status = this.#interrupting ? 'interrupted' : this.#turnFailed ? 'failed' : 'completed'
    this.#activeTurnId = undefined
    this.#pendingError = undefined
    this.#items.clear()
    this.emit('event', { type: 'turn.completed', turnId, status })
  }

  #failTurn(message: string): void {
    const turnId = this.#activeTurnId
    if (!turnId) return
    this.emit('event', { type: 'thread.error', threadId: this.#threadId!, message })
    this.#activeTurnId = undefined
    this.#leftCompaction = undefined
    this.#items.clear()
    this.emit('event', { type: 'turn.completed', turnId, status: 'failed' })
  }

  #processFailed(message: string): void {
    this.#rejectPending(new Error(message))
    this.#failTurn(message)
  }

  #rejectPending(error: Error): void {
    for (const pending of this.#pending.values()) {
      pending.limit.end()
      pending.reject(error)
    }
    this.#pending.clear()
  }
}

/** A call's row: what it printed, under its name and input when the row has no other place for them. */
function toolText(item: Item, output: string): string {
  return item.text ? `${item.text}\n${output}` : output
}

function resultText(value: JsonRpcValue | undefined): string {
  if (typeof value === 'string') return value
  const result = ToolResultSchema.safeParse(value)
  return (result.success ? (result.data.content ?? []) : [])
    .map((entry) => entry.text ?? '')
    .filter(Boolean)
    .join('\n')
}

function number(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? value : 0
}
