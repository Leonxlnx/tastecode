import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  ApprovalMode,
  AssistantPhase,
  Capabilities,
  DomainEvent,
  Item,
  Model,
  ProviderContextSettings,
  Thread,
} from '@harness/contracts'
import {
  JsonRpcValueSchema,
  killTree,
  locateCommandSync,
  ProtocolFrameError,
  spawnOwned,
  readNdjson,
  type JsonRpcValue,
} from '@harness/proc'
import { captureCli, commandOverride, spawnCli } from '@harness/proc/cli'
import { startsWithAcpCommand } from '@harness/adapter-acp/commands'
import { GrokCompactions, isGrokCompaction } from '@harness/adapter-acp/compactions'
import { z } from 'zod'
import { PRODUCT_NAME } from '@harness/contracts'
import { withInstructions } from './prompt-instructions.js'
import { grokAccountEnvironment } from './account-home.js'
import { GROK_PRINT_CAPABILITIES } from './capabilities.js'
import { GrokSubagents } from './subagents.js'

export { GROK_CAPABILITIES, GROK_PRINT_CAPABILITIES } from './capabilities.js'

/**
 * Tier 3 adapter: drives xAI's Grok Build CLI (`grok`) in headless
 * streaming-json mode — one `--prompt-file` invocation per turn.
 *
 * Grok starts a fresh native session unless `--session-id` (create) or
 * `--resume` (continue) is passed. The end frame also carries `sessionId`,
 * but that arrives only after a clean stop. An interrupted first turn never
 * emits it, so follow-ups used to look like `/new` with empty context.
 * TasteCode therefore chooses a UUID at thread start, creates with
 * `--session-id`, and resumes with `--resume` even if the previous child
 * was stopped.
 *
 * Frames captured against grok 0.1.219 on Windows through real non-TTY
 * pipes (see fixtures/stream.jsonl), still valid on grok 1.0.5:
 *
 *   {"type":"thought","data":"..."}                             reasoning delta
 *   {"type":"text","data":"..."}                                answer delta
 *   {"type":"tool_call","toolCallId":"...","toolName":"write",
 *    "title":"write","status":"pending","rawInput":{...}}       tool started
 *   {"type":"tool_call_update","toolCallId":"...",
 *    "status":"completed","content":[...],"rawOutput":{...}}    tool finished
 *   {"type":"usage","usage":{...}}                              usage snapshot
 *   {"type":"end","stopReason":"end_turn","sessionId":"...",
 *    "usage":{...},"total_cost_usd":...}                        terminal frame
 *   {"type":"available_commands",...}                           roster noise
 *
 * A version banner may precede the JSON on stdout; readNdjson routes
 * unparsable lines to the log callback, so it is tolerated by construction.
 *
 * `grok.exe` is a real executable, not a .cmd shim, so it is spawned
 * directly rather than through `spawnCli`'s cmd.exe route. Prompts still do
 * not belong on argv: CreateProcess rejects long command lines even without
 * cmd.exe. Grok's `--prompt-file` keeps the exact UTF-8 text off argv.
 *
 * This never reads a credential. `grok models` reports "You are not
 * authenticated." on its own, which is the entire auth probe.
 */

const SUPPORTED = '0.1'

const IMAGE_MIME_TYPES = new Map<string, string>([
  ['.gif', 'image/gif'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
])

export function grokPromptJson(text: string, attachments: string[]): string {
  return JSON.stringify([
    { type: 'text', text },
    ...attachments.map((file) => {
      const mimeType = IMAGE_MIME_TYPES.get(path.extname(file).toLowerCase())
      return mimeType
        ? {
            type: 'image',
            data: readFileSync(file).toString('base64'),
            mimeType,
            uri: pathToFileURL(file).href,
          }
        : {
            type: 'resource_link',
            name: path.basename(file),
            uri: pathToFileURL(file).href,
          }
    }),
  ])
}

/** Model-specific reasoning levels published for Grok 4.5. The CLI's global
 *  `--reasoning-effort` help lists every level understood by any model, so it
 *  cannot be the capability set for each row returned by `grok models`. */
export const GROK_EFFORTS = ['low', 'medium', 'high']
const GROK_4_6_PLUS_EFFORTS = [...GROK_EFFORTS, 'xhigh']

type GrokModelDetails = {
  reasoningEfforts: readonly string[]
  defaultReasoningEffort: string
}

const GROK_MODEL_DETAILS = new Map<string, GrokModelDetails>([
  [
    'grok-4.7',
    {
      reasoningEfforts: GROK_4_6_PLUS_EFFORTS,
      defaultReasoningEffort: 'high',
    },
  ],
  [
    'grok-4.6',
    {
      reasoningEfforts: GROK_4_6_PLUS_EFFORTS,
      defaultReasoningEffort: 'high',
    },
  ],
  [
    'grok-4.5',
    {
      reasoningEfforts: GROK_EFFORTS,
      defaultReasoningEffort: 'high',
    },
  ],
])

const GROK_BACKGROUND_MODEL = 'grok-4.6'
const GROK_BACKGROUND_EFFORT = 'low'

/**
 * A model service that refused a sign-in. Grok prints the refusal as its ACP error, message
 * then data, which TasteCode showed as a JSON blob: `Internal error: { "message": "Unauthorized
 * (401) from <url>: <the service's words>\n\n  Model: …\n  Available: …\n\n<Grok's own
 * sentence>", "http_status": 401 }` (1.0.98, #2682). The service may be one the user added to
 * Grok (api.kilo.ai there), whose sign-in Grok cannot renew, and Grok's sentence tells apart
 * a sign-in to renew ("Run `grok login` …") from one that recovers by itself.
 */
const SIGN_IN_REFUSED = /"http_status"\s*:\s*401\b/
const SignInRefusalSchema = z
  .object({ message: z.string(), http_status: z.number().optional() })
  .passthrough()
export const GROK_SIGN_IN_AGAIN =
  'Sign in to Grok again under Settings › Providers, or run `grok login` in a terminal.'

/**
 * Formats a structured Grok 401 sign-in refusal (`{ message, http_status: 401 }`) into the
 * refusing service's line and Grok's own sentence, without the indented diagnostics block.
 * Undefined when `http_status` is not 401 or `message` has no usable text.
 */
export function grokSignInRefusalFromData(data: unknown): string | undefined {
  const parsed = SignInRefusalSchema.safeParse(data)
  if (!parsed.success || parsed.data.http_status !== 401) return undefined
  const text = parsed.data.message
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
  const service = paragraphs[0]
  if (!service) return undefined
  // Between the two sits Grok's indented diagnostics block (model, auth, version, models).
  const last = paragraphs.at(-1)
  const grok = paragraphs.length > 1 && last && !/^Model:/m.test(last) ? last : undefined
  const host = serviceHost(/\bfrom (https?:\/\/\S+?):\s/.exec(service)?.[1])
  const xai = host === 'x.ai' || host.endsWith('.x.ai')
  const signInAgain =
    /Run `grok login`/i.test(text) || (xai && !/will recover automatically/i.test(text))
  return [service, grok, signInAgain ? GROK_SIGN_IN_AGAIN : undefined]
    .filter((part) => part !== undefined)
    .join(' ')
}

/**
 * The refusing service's line and Grok's own sentence, without the JSON and the model list;
 * TasteCode's sign-in path only when Grok asks for a login, or when xAI refused and Grok does
 * not expect it to recover. Undefined for any other frame.
 */
export function grokSignInRefusal(frameMessage: string): string | undefined {
  const start = frameMessage.indexOf('{')
  if (!SIGN_IN_REFUSED.test(frameMessage) || start < 0) return undefined
  let data: unknown
  try {
    data = JSON.parse(frameMessage.slice(start))
  } catch {
    return undefined
  }
  return grokSignInRefusalFromData(data)
}

function serviceHost(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

export type GrokStartOptions = {
  instructions?: string | undefined
  model?: string | undefined
  effort?: string | undefined
  approval?: ApprovalMode | undefined
  /** Product-owned one-shot writing. Keep it on grok-4.6 low without tool loops. */
  ephemeral?: boolean | undefined
  context?: ProviderContextSettings | undefined
}

/**
 * Grok reads its compaction point from the environment, as a percent of the
 * window; it has no switch for the window itself outside its own TUI.
 */
export function grokContextEnvironment(
  context: ProviderContextSettings | undefined,
): Record<string, string> | undefined {
  return typeof context?.compactAt === 'number'
    ? { GROK_AUTO_COMPACT_THRESHOLD_PERCENT: String(context.compactAt) }
    : undefined
}

export type GrokTurnOptions = Pick<GrokStartOptions, 'model' | 'effort'> & {
  /** The turn only plans, in Grok's own plan permission mode. */
  plan?: boolean | undefined
}

function applyGrokTurnOptions(current: GrokStartOptions, next: GrokTurnOptions): GrokStartOptions {
  if (Object.keys(next).length === 0) return current
  const merged = { ...current }
  for (const field of ['model', 'effort'] as const) {
    if (!(field in next)) continue
    const value = next[field]
    if (value === undefined) delete merged[field]
    else merged[field] = value
  }
  return merged
}

/** How this turn should bind to Grok's native session on disk. */
export type GrokNativeSession = {
  id: string
  mode: 'create' | 'resume'
}

function applyGrokBackgroundDefaults(options: GrokStartOptions): GrokStartOptions {
  if (!options.ephemeral) return options
  return {
    ...options,
    model: options.model ?? GROK_BACKGROUND_MODEL,
    effort: options.effort ?? GROK_BACKGROUND_EFFORT,
  }
}

/** The per-turn argv. Only a prompt file path travels through CreateProcess. */
export function grokTurnArgs(
  promptFile: string,
  options: GrokStartOptions,
  session: GrokNativeSession | undefined,
  plan = false,
): string[] {
  return [
    '--prompt-file',
    promptFile,
    '--output-format',
    'streaming-json',
    ...(options.model ? ['--model', options.model] : []),
    ...(options.effort ? ['--reasoning-effort', options.effort] : []),
    // One model reply, no tool loop: background titles must not wait on a TTY
    // permission prompt in an empty temp workspace.
    ...(options.ephemeral ? ['--max-turns', '1'] : []),
    // A plan turn runs in Grok's plan mode whatever the access level: it may write only its
    // plan file (1.0.106). Otherwise ask -> the CLI's default permission behavior; auto ->
    // accept edits but not commands; full -> the CLI's own skip-everything mode.
    ...(plan ? ['--permission-mode', 'plan'] : []),
    ...(!plan && options.approval === 'auto' ? ['--permission-mode', 'acceptEdits'] : []),
    ...(!plan && options.approval === 'full' ? ['--permission-mode', 'bypassPermissions'] : []),
    // Long flags: `-r` takes an optional value, so a bare `-r` can swallow the
    // next switch or resume the wrong session. `--session-id` creates; it
    // cannot resume an existing UUID.
    ...(session
      ? session.mode === 'create'
        ? ['--session-id', session.id]
        : ['--resume', session.id]
      : []),
  ]
}

/**
 * Resolve the binary: the first one on the desktop PATH, the same search
 * provider detection and the version check use, so turns run the CLI those
 * report. The installer's fixed home is the fallback because a parent shell's
 * stale PATH otherwise hides it. On Windows only the native executable
 * counts: spawnOwned cannot start a .cmd shim.
 */
export function grokCommand(): string {
  const selected = commandOverride('grok')
  if (selected) return selected
  const executable = process.platform === 'win32' ? 'grok.exe' : 'grok'
  const onPath = locateCommandSync(executable)
  if (onPath) return onPath
  const installed = path.join(homedir(), '.grok', 'bin', executable)
  return existsSync(installed) ? installed : 'grok'
}

const GrokFrameSchema = z.object({
  type: z.string().optional(),
  data: z.string().optional(),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
  title: z.string().optional(),
  status: z.string().nullable().optional(),
  // Passthrough: the keys below drive labels, but a generic tool's whole input
  // is what the transcript shows as its arguments.
  rawInput: z
    .object({
      file_path: z.string().optional(),
      path: z.string().optional(),
      target_file: z.string().optional(),
      command: z.string().optional(),
      pattern: z.string().optional(),
      query: z.string().optional(),
      regex: z.string().optional(),
    })
    .passthrough()
    .optional(),
  content: JsonRpcValueSchema.optional(),
  rawOutput: JsonRpcValueSchema.optional(),
  stopReason: z.string().optional(),
  /** An `error` frame's reason, e.g. a model the CLI no longer lists. */
  message: z.string().optional(),
  /** Why a compaction failed. */
  error: z.unknown().optional(),
  sessionId: z.string().optional(),
  total_cost_usd: z.number().optional(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      reasoning_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
    })
    .optional(),
})

type GrokFrame = z.infer<typeof GrokFrameSchema>

/**
 * What GrokFrameSchema returns for the frame a streamed answer is made of: a
 * `text` or `thought` holding its `data` and nothing else. The schema walks
 * fourteen keys to say so, hundreds of times a second. Every other frame is
 * declined and left to the schema.
 */
function grokDelta(value: JsonRpcValue): GrokFrame | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const { type, data } = value
  if ((type !== 'text' && type !== 'thought') || typeof data !== 'string') return undefined
  for (const key in value) if (key !== 'type' && key !== 'data') return undefined
  return { type, data }
}

type OpenTool = {
  /** Grok's id for the call; a subagent's snapshot is keyed by it. */
  toolCallId: string
  toolName: string
  itemId: string
  itemType: 'command' | 'file_change' | 'tool_call'
  label: string
  /** The tool's input as one JSON line, the transcript's argument convention. */
  argumentLine?: string
  command?: string
  path?: string
  output?: string
  diff?: GrokDiff
}

export type GrokAdapterEvents = {
  event: [DomainEvent]
  log: [string]
  /** Grok's opaque resume identity. It is not the TasteCode thread id. */
  providerSessionId: [string]
}

const spawnGrok: SpawnFn = (command, args, options) =>
  commandOverride('grok') ? spawnCli(command, args, options) : spawnOwned(command, args, options)

type SpawnFn = (
  command: string,
  args: string[],
  options: {
    cwd?: string
    env?: NodeJS.ProcessEnv
    stdio: ['pipe', 'pipe', 'pipe']
    windowsHide: boolean
  },
) => ChildProcessWithoutNullStreams

export class GrokAdapter extends EventEmitter<GrokAdapterEvents> {
  #processStop: Promise<void> = Promise.resolve()
  readonly #spawn: SpawnFn
  #workspacePath = ''
  #options: GrokStartOptions = {}
  /** Stable TasteCode identity, kept separate from Grok's opaque resume id. */
  #threadId: string | undefined
  /** Grok's own session id, so follow-up turns resume rather than restart. */
  #providerSessionId: string | undefined
  /**
   * True once a child has been spawned against `#providerSessionId`. The first
   * spawn creates with `--session-id`; every later spawn resumes with
   * `--resume`, including after Stop.
   */
  #nativeSessionCreated = false
  /** Last native id emitted to the server; used to skip duplicate announces. */
  #announcedProviderSessionId: string | undefined
  #child: ChildProcessWithoutNullStreams | undefined
  /** Why we killed a child: only an explicit Stop completes the turn. */
  #killReasons = new WeakMap<ChildProcessWithoutNullStreams, 'interrupt' | 'silent'>()
  #promptDirectories = new WeakMap<ChildProcessWithoutNullStreams, string>()
  /** Session instructions ride in front of the first prompt: the CLI's
   *  --system-prompt-override would REPLACE the agent's own prompt, which is
   *  more than session instructions should do. */
  #instructionsPending = false
  /** Set by dispose. A turn waiting on the previous child must not launch after it. */
  #disposed = false

  /** The account's GROK_HOME, absent for the default account. */
  readonly #accountHome: string | undefined

  constructor(options: { spawn?: SpawnFn; accountHome?: string | undefined } = {}) {
    super()
    this.#spawn = options.spawn ?? spawnGrok
    this.#accountHome = options.accountHome
  }

  get capabilities(): Capabilities {
    return GROK_PRINT_CAPABILITIES
  }

  /** Grok's opaque resume identity. It is not the TasteCode thread id. */
  get providerSessionId(): string | undefined {
    return this.#providerSessionId
  }

  async startThread(workspacePath: string, options: GrokStartOptions = {}): Promise<Thread> {
    if (options.approval === 'auto-review') {
      throw new Error('Grok does not support automatic approval review')
    }
    this.#workspacePath = workspacePath
    this.#options = applyGrokBackgroundDefaults(options)
    const threadId = `grok-${crypto.randomUUID()}`
    this.#threadId = threadId
    // Chosen here, not from the end frame: Stop can kill the first child
    // before Grok emits `sessionId`, and `--session-id` must be a UUID the
    // CLI has not already created.
    this.#providerSessionId = crypto.randomUUID()
    this.#nativeSessionCreated = false
    this.#announcedProviderSessionId = undefined
    this.#instructionsPending = Boolean(options.instructions)
    return {
      id: threadId,
      provider: 'grok',
      workspacePath,
      createdAt: Date.now(),
    }
  }

  /**
   * Reattach a persisted TasteCode thread to Grok's separate native session.
   * The two ids are deliberately explicit here: passing the TasteCode id to
   * `grok --resume` would start from an identity the CLI has never heard of.
   */
  async resumeThread(
    threadId: string,
    providerSessionId: string,
    workspacePath: string,
    options: GrokStartOptions = {},
  ): Promise<Thread> {
    if (options.approval === 'auto-review') {
      throw new Error('Grok does not support automatic approval review')
    }
    if (!threadId) throw new Error(`${PRODUCT_NAME} thread id is required to resume Grok`)
    if (!providerSessionId) throw new Error('Grok native session id is required to resume')
    this.#workspacePath = workspacePath
    this.#options = applyGrokBackgroundDefaults(options)
    this.#threadId = threadId
    this.#providerSessionId = providerSessionId
    this.#nativeSessionCreated = true
    this.#announcedProviderSessionId = undefined
    // The provider session already received its initial instructions. Adding
    // them to the next user message would duplicate and expose them as text.
    this.#instructionsPending = false
    return {
      id: threadId,
      provider: 'grok',
      workspacePath,
      createdAt: Date.now(),
    }
  }

  async sendTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    options: GrokTurnOptions = {},
  ): Promise<string> {
    if (this.#disposed) throw new Error('Grok session is closed')
    if (threadId !== this.#threadId) {
      throw new Error(`Grok adapter is attached to a different ${PRODUCT_NAME} thread`)
    }
    this.#options = applyGrokTurnOptions(this.#options, options)
    // A process restart resets in-memory counters. Random ids cannot collide
    // with turns already persisted for this thread before the restart.
    const turnId = `${threadId}-turn-${crypto.randomUUID()}`
    // Print mode hands the prompt to the agent's session, which runs a slash
    // command only when the prompt starts with it (grok.exe 1.0.x,
    // xai-grok-shell slash_exec.rs: "GoalSet is intercepted in handle_prompt").
    // A command goes alone; the instructions wait for the next prompt.
    const carriesInstructions = Boolean(
      this.#instructionsPending && this.#options.instructions && !startsWithAcpCommand(text),
    )
    const prompt = carriesInstructions ? withInstructions(text, this.#options.instructions!) : text
    const promptDirectory = mkdtempSync(path.join(tmpdir(), 'harness-grok-'))
    const promptFile = path.join(promptDirectory, attachments.length ? 'prompt.json' : 'prompt.md')
    try {
      writeFileSync(
        promptFile,
        attachments.length ? grokPromptJson(prompt, attachments) : prompt,
        'utf8',
      )
    } catch (error) {
      rmSync(promptDirectory, { recursive: true, force: true })
      throw error
    }
    const session = this.#providerSessionId
      ? {
          id: this.#providerSessionId,
          mode: this.#nativeSessionCreated ? ('resume' as const) : ('create' as const),
        }
      : undefined
    const plan = options.plan === true
    const args = grokTurnArgs(promptFile, this.#options, session, plan)
    const environment = {
      ...grokAccountEnvironment(this.#accountHome),
      ...grokContextEnvironment(this.#options.context),
    }

    // A turn already in flight would be orphaned by the reassignment below.
    if (this.#child) {
      try {
        await this.#stop(this.#child)
      } catch (error) {
        // The folder holds the prompt and the session instructions.
        rmSync(promptDirectory, { recursive: true, force: true })
        throw error
      }
    }
    // dispose() can run during that wait. A child launched after it would be
    // an agent turn nobody owns, still editing the workspace.
    if (this.#disposed) {
      rmSync(promptDirectory, { recursive: true, force: true })
      throw new Error('Grok session is closed')
    }
    let child: ChildProcessWithoutNullStreams
    try {
      child = this.#spawn(grokCommand(), args, {
        cwd: this.#workspacePath,
        ...(Object.keys(environment).length > 0 ? { env: { ...process.env, ...environment } } : {}),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      rmSync(promptDirectory, { recursive: true, force: true })
      throw error
    }
    this.#promptDirectories.set(child, promptDirectory)
    this.#child = child
    if (this.#nativeSessionCreated) this.#announceProviderSessionId(this.#providerSessionId)
    // spawn() can return a child that later reports ENOENT. Only a successful
    // launch may switch subsequent attempts from creation to resume.
    child.once('spawn', () => {
      if (this.#child !== child) return
      this.#nativeSessionCreated = true
      this.#announceProviderSessionId(this.#providerSessionId)
    })

    this.emit('event', {
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
    })

    let terminal = false
    /** Grok prints an `error` frame and exits without `end`; its reason is the useful one. */
    let reportedError: string | undefined
    let messageCounter = 1
    let message = new StreamedItem(`${turnId}-message-${messageCounter}`)
    let reasoningCounter = 1
    let reasoning = new StreamedItem(`${turnId}-reasoning-${reasoningCounter}`)
    let toolCounter = 0
    /**
     * A plan turn's exit_plan_mode call carries no plan: its result tells Grok to "reply with
     * the full plan and stop" (1.0.106), so the text after it is the plan. The call itself
     * says nothing the plan does not, and stays out of the transcript.
     */
    let planFollows = false
    const exitPlanCalls = new Set<string>()
    const textType = () => (planFollows ? ('plan' as const) : ('message' as const))
    const closeReasoning = (status: 'completed' | 'failed' = 'completed') => {
      reasoning.complete(turnId, 'reasoning', this, status)
      reasoning = new StreamedItem(`${turnId}-reasoning-${++reasoningCounter}`)
    }
    /** toolCallId -> the open item it maps to. */
    const tools = new Map<string, OpenTool>()
    const subagents = new GrokSubagents((event) => this.emit('event', event))
    const compactions = new GrokCompactions(turnId)
    const completeTool = (
      entry: OpenTool,
      status: 'completed' | 'failed',
      output?: string,
      diff?: GrokDiff,
      exitCode?: number,
    ) => {
      const finalOutput = output ?? entry.output
      const finalDiff = diff ?? entry.diff
      const finalStatus =
        status === 'failed' ||
        (entry.itemType === 'command' && exitCode !== undefined && exitCode !== 0)
          ? 'failed'
          : 'completed'
      const item: Item = {
        id: entry.itemId,
        turnId,
        type: entry.itemType,
        status: finalStatus,
        ...(entry.itemType === 'command'
          ? {
              command: entry.command ?? entry.label,
              ...(finalOutput ? { text: finalOutput } : {}),
              ...(exitCode !== undefined ? { exitCode } : {}),
            }
          : {}),
        ...(entry.itemType === 'file_change' && entry.path ? { path: entry.path } : {}),
        ...(entry.itemType === 'file_change' && (finalDiff || finalOutput)
          ? {
              text: finalDiff?.text ?? finalOutput,
              ...(finalDiff
                ? { linesAdded: finalDiff.linesAdded, linesRemoved: finalDiff.linesRemoved }
                : {}),
            }
          : {}),
        ...(entry.itemType === 'tool_call'
          ? { text: [entry.label, entry.argumentLine, finalOutput].filter(Boolean).join('\n') }
          : {}),
        createdAt: Date.now(),
      }
      const subagent = subagents.sent(item, entry.toolCallId)
      this.emit('event', { type: 'item.completed', item: subagent ? { ...item, subagent } : item })
    }
    const finishItems = (status: 'completed' | 'failed', messagePhase?: AssistantPhase) => {
      subagents.endTurn()
      reasoning.complete(turnId, 'reasoning', this, status)
      message.complete(turnId, 'message', this, status, messagePhase)
      for (const entry of tools.values()) completeTool(entry, status)
      tools.clear()
      for (const event of compactions.end()) this.emit('event', event)
    }

    readNdjson(
      child.stdout,
      (value) => {
        if (terminal) return
        const frame = grokDelta(value) ?? GrokFrameSchema.safeParse(value).data
        if (!frame) {
          this.emit('log', `unrecognized Grok frame: ${JSON.stringify(value).slice(0, 200)}`)
          return
        }
        if (
          this.#child === child &&
          (frame.type === 'thought' ||
            frame.type === 'text' ||
            frame.type === 'tool_call' ||
            (frame.type === 'end' && frame.stopReason === 'end_turn'))
        ) {
          this.#nativeSessionCreated = true
          if (carriesInstructions) this.#instructionsPending = false
          this.#announceProviderSessionId(this.#providerSessionId)
        }
        if (frame.type === 'error' && frame.message) {
          const refusal = grokSignInRefusal(frame.message)
          if (refusal) this.emit('log', `Grok error: ${frame.message}`)
          reportedError = refusal ?? frame.message
          return
        }
        // A subagent's own steps stay out of the transcript; its row counts them.
        if (subagents.isChildFrame(frame, tools.keys())) return
        const written = (frame.type === 'thought' || frame.type === 'text') && frame.data
        if (written || frame.type === 'tool_call')
          for (const event of compactions.goesOn()) this.emit('event', event)
        if (frame.type === 'thought' && frame.data !== undefined) {
          message.complete(turnId, 'message', this, 'completed', 'commentary')
          message = new StreamedItem(`${turnId}-message-${++messageCounter}`)
          if (reasoning.push(frame.data, turnId, 'reasoning', this)) return
          return
        }
        if (frame.type === 'text' && frame.data !== undefined) {
          closeReasoning()
          message.push(frame.data, turnId, textType(), this)
          return
        }
        if (frame.type === 'tool_call' && frame.toolCallId) {
          closeReasoning()
          message.complete(turnId, 'message', this, 'completed', 'commentary')
          message = new StreamedItem(`${turnId}-message-${++messageCounter}`)
          const name = frame.toolName ?? frame.title ?? 'tool'
          if (plan && name === GROK_PLAN_TOOL) {
            planFollows = true
            exitPlanCalls.add(frame.toolCallId)
            return
          }
          const itemType =
            name === 'write' || name === 'search_replace'
              ? 'file_change'
              : name === 'run_terminal_command'
                ? 'command'
                : 'tool_call'
          const itemId = `${turnId}-tool-${++toolCounter}`
          const path = grokToolPath(frame.rawInput)
          const argumentLine =
            itemType === 'tool_call' && frame.rawInput && Object.keys(frame.rawInput).length > 0
              ? JSON.stringify(frame.rawInput)
              : undefined
          const entry = {
            toolCallId: frame.toolCallId,
            toolName: name,
            itemId,
            itemType,
            label: grokToolLabel(name, frame.title, frame.rawInput),
            ...(argumentLine ? { argumentLine } : {}),
            ...(frame.rawInput?.command
              ? {
                  command: frame.rawInput.command,
                }
              : {}),
            ...(path
              ? {
                  path,
                }
              : {}),
          } satisfies OpenTool
          tools.set(frame.toolCallId, entry)
          subagents.spawn(frame.toolCallId, name, frame.rawInput)
          const item: Item = {
            id: itemId,
            turnId,
            type: itemType,
            status: 'started',
            ...(itemType === 'command'
              ? {
                  command: frame.rawInput?.command ?? entry.label,
                }
              : {}),
            ...(itemType === 'file_change' && entry.path
              ? {
                  path: entry.path,
                }
              : {}),
            ...(itemType === 'tool_call'
              ? { text: [entry.label, argumentLine].filter(Boolean).join('\n') }
              : {}),
            createdAt: Date.now(),
          }
          const subagent = subagents.sent(item, frame.toolCallId)
          this.emit('event', {
            type: 'item.started',
            item: subagent ? { ...item, subagent } : item,
          })
          return
        }
        if (frame.type === 'tool_call_update' && frame.toolCallId) {
          if (exitPlanCalls.has(frame.toolCallId)) return
          const entry = tools.get(frame.toolCallId)
          if (!entry) return
          const output = grokToolOutput(frame)
          const diff = entry.itemType === 'file_change' ? grokDiff(frame.content) : undefined
          if (diff) entry.diff = diff
          if (output) {
            const previous = entry.output ?? ''
            let delta = ''
            if (!previous) {
              entry.output = output
              delta = output
            } else if (output.startsWith(previous)) {
              delta = output.slice(previous.length)
              entry.output = output
            } else if (!previous.includes(output)) {
              delta = `\n${output}`
              entry.output = `${previous}\n${output}`
            }
            if (delta && entry.itemType === 'command') {
              this.emit('event', {
                type: 'item.delta',
                turnId,
                itemId: entry.itemId,
                textDelta: delta,
              })
            }
          }
          const terminalStatus =
            frame.status === 'completed' || frame.status === 'failed' ? frame.status : undefined
          if (!terminalStatus) return
          subagents.answered(frame.toolCallId, entry.toolName, frame)
          completeTool(
            entry,
            terminalStatus,
            entry.output,
            entry.diff,
            grokToolExitCode(frame.rawOutput),
          )
          tools.delete(frame.toolCallId)
          return
        }
        if (isGrokCompaction(frame.type)) {
          closeReasoning()
          message.complete(turnId, 'message', this, 'completed', 'commentary')
          message = new StreamedItem(`${turnId}-message-${++messageCounter}`)
          for (const event of compactions.on(frame.type, frame.error)) this.emit('event', event)
          return
        }
        if (frame.type === 'end') {
          if (terminal) return
          terminal = true
          // A stop sends SIGTERM first on macOS and Linux, and Grok can still answer it
          // with an end frame ("cancelled"): that is the Stop, not a failure.
          const killReason = this.#killReasons.get(child)
          const status =
            frame.stopReason === 'end_turn'
              ? 'completed'
              : killReason === 'interrupt'
                ? 'interrupted'
                : 'failed'
          // Disposed or replaced: settled without a word, as finishProcess does.
          const silent = killReason === 'silent' && status !== 'completed'
          // close skips a turn whose end frame was seen, so a throwing listener
          // must not keep turn.completed from going out.
          try {
            if (this.#child === child) this.#announceProviderSessionId(frame.sessionId)
            finishItems(
              status === 'completed' ? 'completed' : 'failed',
              status === 'completed' ? 'final_answer' : undefined,
            )
            const usage = frame.usage
            if (usage) {
              const reasoningTokens = usage.reasoning_tokens ?? 0
              this.emit('event', {
                type: 'usage.updated',
                usage: {
                  ...(this.#options.model
                    ? {
                        model: this.#options.model,
                      }
                    : {}),
                  inputTokens: usage.input_tokens ?? 0,
                  cachedInputTokens: usage.cache_read_input_tokens ?? 0,
                  outputTokens: (usage.output_tokens ?? 0) + reasoningTokens,
                  reasoningTokens,
                  totalTokens: usage.total_tokens ?? 0,
                  inputIncludesCached: false,
                  ...(frame.total_cost_usd !== undefined
                    ? {
                        costUsd: frame.total_cost_usd,
                      }
                    : {}),
                },
              })
            }
            if (status === 'failed' && !silent) {
              this.emit('event', {
                type: 'thread.error',
                threadId,
                message: `Grok finished with stop reason ${frame.stopReason ?? 'unknown'}`,
              })
            }
          } finally {
            if (!silent) this.emit('event', { type: 'turn.completed', turnId, status })
          }
        }
        // usage snapshots and available_commands are noise between turns.
      },
      (line) => this.emit('log', `unparsable stdout: ${line.slice(0, 200)}`),
      {
        onError: (error) => {
          // A throwing event listener leaves the stream intact; keep reading it.
          if (!(error instanceof ProtocolFrameError)) {
            this.emit('log', `Grok event handling failed: ${error.message}`)
            return
          }
          finishProcess(error.message)
          void killTree(child)
        },
      },
    )

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => this.emit('log', chunk.trimEnd()))

    const finishProcess = (errorMessage: string) => {
      this.#cleanupPrompt(child)
      if (this.#child === child) this.#child = undefined
      if (terminal) return
      terminal = true
      const killReason = this.#killReasons.get(child)
      if (!killReason) {
        this.emit('event', { type: 'thread.error', threadId, message: errorMessage })
      }
      finishItems('failed')
      if (killReason !== 'silent') {
        this.emit('event', {
          type: 'turn.completed',
          turnId,
          status: killReason === 'interrupt' ? 'interrupted' : 'failed',
        })
      }
    }

    // An exit without an end frame would otherwise look like a hang.
    child.on('close', (code) =>
      finishProcess(
        reportedError ?? `grok exited with code ${code ?? 'unknown'} before reporting a result`,
      ),
    )

    // A spawn failure emits 'error' on the child; without a listener that
    // throws out of the event loop and takes the whole server down.
    child.on('error', (error) => finishProcess(String(error)))

    child.stdin.end()
    return turnId
  }

  async interrupt(): Promise<void> {
    if (this.#child) await this.#stop(this.#child, 'interrupt')
  }

  /** Print mode starts a new process per turn; an active child keeps its policy. */
  setApproval(approval: ApprovalMode): void {
    if (approval === 'auto-review') {
      throw new Error('Grok does not support automatic approval review')
    }
    this.#options = { ...this.#options, approval }
  }

  /**
   * `grok models` prints a default line plus an "Available models:" list.
   *
   * Signed out, Grok lists only the models anyone may use (no Grok 4.7), not the
   * account's. `refresh`: the caller keeps an earlier list when this read fails,
   * so a signed-out answer fails instead of replacing that list; a sign-in the
   * app sees drops the kept list anyway (`onAuthChanged`).
   */
  async listModels(read: { refresh?: boolean } = {}): Promise<Model[]> {
    // A custom harness launches its own binary, so only the built-in CLI shares a read.
    const shared =
      this.#spawn === spawnGrok ? await sharedSignInModels(this.#accountHome) : undefined
    const output = shared ?? (await this.#capture(['models']))
    if (read.refresh && !parseGrokAccount(output).signedIn) {
      throw new Error('Grok is not signed in, so it lists only the models anyone may use.')
    }
    return parseGrokModels(output)
  }

  dispose(): Promise<void> {
    this.#disposed = true
    const stopped = this.#child ? this.#stop(this.#child) : this.#processStop
    this.#child = undefined
    this.#processStop = stopped
    return stopped
  }

  #announceProviderSessionId(id: string | undefined): void {
    if (!id || id === this.#announcedProviderSessionId) return
    this.#providerSessionId = id
    this.#announcedProviderSessionId = id
    this.emit('providerSessionId', id)
  }

  #stop(
    child: ChildProcessWithoutNullStreams,
    reason: 'interrupt' | 'silent' = 'silent',
  ): Promise<void> {
    if (reason === 'interrupt' || !this.#killReasons.has(child))
      this.#killReasons.set(child, reason)
    this.#processStop = killTree(child)
    return this.#processStop
  }

  #cleanupPrompt(child: ChildProcessWithoutNullStreams): void {
    const directory = this.#promptDirectories.get(child)
    if (!directory) return
    this.#promptDirectories.delete(child)
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch (error) {
      this.emit('log', `temporary prompt cleanup failed: ${String(error)}`)
    }
  }

  #capture(args: string[], timeoutMs = 15000): Promise<string> {
    return captureGrok(this.#spawn, args, timeoutMs, this.#accountHome)
  }
}

async function captureGrok(
  spawnFn: SpawnFn,
  args: string[],
  timeoutMs = 15000,
  accountHome?: string,
): Promise<string> {
  const child = spawnFn(grokCommand(), args, {
    ...(accountHome === undefined
      ? {}
      : { env: { ...process.env, ...grokAccountEnvironment(accountHome) } }),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const captured = captureCli(child, timeoutMs)
  child.stdin.on('error', () => undefined)
  child.stdin.end()
  const result = await captured
  if (result.code !== 0) throw new Error(`grok exited with code ${result.code ?? 'unknown'}`)
  return result.stdout
}

export function grokToolLabel(
  name: string,
  title: string | undefined,
  input: GrokFrame['rawInput'],
): string {
  const path = grokToolPath(input)
  const pattern = firstString(input, ['pattern', 'query', 'regex'])
  switch (name) {
    case 'read_file':
    case 'read':
      return path ? `Read ${path}` : 'Read file'
    case 'grep':
    case 'search':
    case 'codebase_search':
      return pattern ? `Searched ${pattern}` : 'Searched'
    case 'list_dir':
    case 'list_files':
      return path ? `Listed ${path}` : 'Listed files'
    default:
      return title ?? name
  }
}

export function grokToolExitCode(rawOutput: unknown): number | undefined {
  if (typeof rawOutput === 'string') {
    const trimmed = rawOutput.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        return grokToolExitCode(JSON.parse(trimmed) as unknown)
      } catch {
        return undefined
      }
    }
    return undefined
  }
  if (typeof rawOutput !== 'object' || rawOutput === null || Array.isArray(rawOutput)) {
    return undefined
  }
  const record = rawOutput as Record<string, unknown>
  const code = record['exit_code'] ?? record['exitCode']
  return typeof code === 'number' && Number.isInteger(code) ? code : undefined
}

export function grokToolOutput(frame: {
  content?: unknown
  rawOutput?: unknown
}): string | undefined {
  const parts = [readableGrokValue(frame.content), readableGrokValue(frame.rawOutput)].filter(
    (value): value is string => value !== undefined,
  )
  const unique = [...new Set(parts)]
  return unique.length ? unique.join('\n') : undefined
}

interface GrokDiff {
  text: string
  linesAdded: number
  linesRemoved: number
}

/**
 * Grok reports an edit as `{ type: 'diff', path, oldText, newText }` content
 * parts. The transcript renders file changes as unified diffs, so build one.
 * The line counts come from the texts: in the rendered diff a removed
 * `-- comment` line reads like a `---` header.
 */
export function grokDiff(content: unknown): GrokDiff | undefined {
  if (!Array.isArray(content)) return undefined
  let linesAdded = 0
  let linesRemoved = 0
  const files = content.flatMap((part) => {
    if (typeof part !== 'object' || part === null) return []
    const record = part as Record<string, unknown>
    if (record.type !== 'diff') return []
    const path = typeof record.path === 'string' ? record.path : 'file'
    const lines = (value: unknown) =>
      typeof value === 'string' && value !== '' ? value.replace(/\n$/, '').split('\n') : []
    const removed = lines(record.oldText)
    const added = lines(record.newText)
    if (removed.length === 0 && added.length === 0) return []
    linesAdded += added.length
    linesRemoved += removed.length
    return [
      [
        `diff --git a/${path} b/${path}`,
        removed.length ? `--- a/${path}` : '--- /dev/null',
        `+++ b/${path}`,
        `@@ -${removed.length ? `1,${removed.length}` : '0,0'} +${added.length ? `1,${added.length}` : '0,0'} @@`,
        ...removed.map((line) => `-${line}`),
        ...added.map((line) => `+${line}`),
      ].join('\n'),
    ]
  })
  return files.length ? { text: files.join('\n'), linesAdded, linesRemoved } : undefined
}

function grokToolPath(input: GrokFrame['rawInput']): string | undefined {
  return firstString(input, ['file_path', 'path', 'target_file'])
}

function firstString(
  input: GrokFrame['rawInput'],
  keys: Array<keyof NonNullable<GrokFrame['rawInput']>>,
): string | undefined {
  if (!input) return undefined
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

function readableGrokValue(value: unknown, depth = 0): string | undefined {
  if (depth > 8 || value === null || value === undefined || value === '') return undefined
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return readableGrokValue(JSON.parse(trimmed) as unknown, depth + 1) ?? value
      } catch {
        return value
      }
    }
    return value
  }
  if (typeof value !== 'object') return undefined
  if (Array.isArray(value)) {
    if (value.every((entry) => typeof entry === 'number')) return undefined
    const parts = value
      .map((entry) => readableGrokValue(entry, depth + 1))
      .filter((entry): entry is string => entry !== undefined)
    const unique = [...new Set(parts)]
    return unique.length ? unique.join('\n') : undefined
  }
  const record = value as Record<string, unknown>
  if (typeof record.newText === 'string' || typeof record.oldText === 'string') {
    const path = typeof record.path === 'string' ? record.path : undefined
    const next = typeof record.newText === 'string' ? record.newText : undefined
    const parts = [path, next].filter((entry): entry is string => Boolean(entry))
    return parts.length ? parts.join('\n') : undefined
  }
  for (const key of ['text', 'stdout', 'output', 'result', 'message', 'content']) {
    if (key in record) {
      const extracted = readableGrokValue(record[key], depth + 1)
      if (extracted) return extracted
    }
  }
  return undefined
}

/** Auth as the CLI reports it on `grok models` — nothing else is read. */
export type GrokSignIn = { signedIn: boolean }

/**
 * How long a signed-in `grok models` answer also serves as the model list. It
 * spans the account's subscription read (two bounded ACP requests) that runs
 * between the sign-in check and the model read that usually follows it.
 */
const SIGN_IN_MODELS_SHARE_MS = 30_000

/**
 * Each account's newest sign-in check's `grok models` read, keyed by its GROK_HOME
 * (`""` for the default account); infinite expiry while in flight.
 */
const signInModels = new Map<string, { output: Promise<string>; expiresAt: number }>()

/** Which account a Grok call runs as; absent, the default account. */
export type GrokAccountTarget = { accountHome?: string | undefined }

export async function grokSignIn(target: GrokAccountTarget = {}): Promise<GrokSignIn> {
  const key = target.accountHome ?? ''
  // The sign-in state itself is always read fresh; only its model list is shared.
  const read = {
    output: captureGrok(spawnGrok, ['models'], undefined, target.accountHome),
    expiresAt: Number.POSITIVE_INFINITY,
  }
  signInModels.set(key, read)
  try {
    const signIn = parseGrokAccount(await read.output)
    if (signInModels.get(key) === read) {
      if (signIn.signedIn) read.expiresAt = Date.now() + SIGN_IN_MODELS_SHARE_MS
      else signInModels.delete(key)
    }
    return signIn
  } catch (error) {
    if (signInModels.get(key) === read) signInModels.delete(key)
    throw error
  }
}

/** A sign-in check's output for this account that is still in flight, or signed in and recent. */
async function sharedSignInModels(accountHome: string | undefined): Promise<string | undefined> {
  const read = signInModels.get(accountHome ?? '')
  if (!read || read.expiresAt <= Date.now()) return undefined
  return read.output.catch(() => undefined)
}

/** `grok logout` clears the account's own cached credentials, in its GROK_HOME. */
export async function signOutGrok(target: GrokAccountTarget = {}): Promise<void> {
  const key = target.accountHome ?? ''
  signInModels.delete(key)
  try {
    await captureGrok(spawnGrok, ['logout'], undefined, target.accountHome)
  } finally {
    signInModels.delete(key)
  }
}

/** One streamed text item (message or reasoning): started lazily on the
 *  first delta, completed once, with the accumulated text. */
/** The call a plan turn makes when its plan is ready (grok 1.0.106). */
const GROK_PLAN_TOOL = 'exit_plan_mode'

/** What a stream of Grok text becomes: the plan, after a plan turn left plan mode. */
type StreamedType = 'message' | 'reasoning' | 'plan'

class StreamedItem {
  readonly #id: string
  #text = ''
  #started = false
  /** Set by the first piece: the item keeps it to the end. */
  #type: StreamedType | undefined
  #completed = false
  #startedAt = 0

  constructor(id: string) {
    this.#id = id
  }

  push(
    delta: string,
    turnId: string,
    type: StreamedType,
    emitter: EventEmitter<GrokAdapterEvents>,
  ): boolean {
    if (!delta) return false
    if (!this.#started) {
      this.#started = true
      this.#type = type
      this.#startedAt = Date.now()
      emitter.emit('event', {
        type: 'item.started',
        item: {
          id: this.#id,
          turnId,
          type,
          ...(type === 'message' ? { role: 'assistant' as const } : {}),
          status: 'started',
          text: '',
          createdAt: this.#startedAt,
        },
      })
    }
    this.#text += delta
    emitter.emit('event', { type: 'item.delta', turnId, itemId: this.#id, textDelta: delta })
    return true
  }

  complete(
    turnId: string,
    asked: StreamedType,
    emitter: EventEmitter<GrokAdapterEvents>,
    status: 'completed' | 'failed' = 'completed',
    phase?: AssistantPhase,
  ): void {
    if (!this.#started || this.#completed) return
    this.#completed = true
    const type = this.#type ?? asked
    const createdAt = this.#startedAt || Date.now()
    emitter.emit('event', {
      type: 'item.completed',
      item: {
        id: this.#id,
        turnId,
        type,
        ...(type === 'message' ? { role: 'assistant' as const } : {}),
        ...(type === 'message' && phase ? { phase } : {}),
        status,
        text: this.#text.trimEnd(),
        createdAt,
        ...(type === 'reasoning' ? { durationMs: Math.max(0, Date.now() - createdAt) } : {}),
      },
    })
  }
}

/**
 * Parse `grok models`. Grok 1.0 marks the default with `*` and the remaining
 * available models with `-`; 0.1 used `*` for every row.
 *
 *   You are not authenticated.
 *
 *   Default model: grok-4.5
 *
 *   Available models:
 *     * grok-4.5 (default)
 */
export function parseGrokModels(output: string): Model[] {
  const models: Model[] = []
  let reading = false
  let foundModel = false
  for (const rawLine of output.split(/\r\n|\n|\r/)) {
    const line = rawLine.trim()
    if (/^Available models:/i.test(line)) {
      reading = true
      continue
    }
    if (!reading) continue
    if (!line) {
      if (foundModel) break
      continue
    }
    const match = line.match(/^[*-]\s*(\S+)(\s+\(default\))?/)
    if (!match) {
      if (foundModel) break
      continue
    }
    foundModel = true
    const id = match[1]!
    const details = GROK_MODEL_DETAILS.get(id)
    models.push({
      id,
      displayName: grokDisplayName(id),
      isDefault: Boolean(match[2]),
      reasoningEfforts: details ? [...details.reasoningEfforts] : [],
      ...(details
        ? {
            defaultReasoningEffort: details.defaultReasoningEffort,
          }
        : {}),
      serviceTiers: [],
      ...grokLineage(id),
    })
  }
  return models
}

/**
 * The line a Grok id belongs to and its generation there, so a client can
 * tell the newest generation of each line from the ones it replaced: the
 * first dotted number is the generation and the other words name the line
 * (`grok-4.6` is "4.6" of `grok`, `grok-4.7-build-fast` is "4.7" of
 * `grok-build-fast`). An id without such a number declares none.
 */
export function grokLineage(id: string): Pick<Model, 'family' | 'generation'> {
  const words = id.split('-').filter(Boolean)
  // Four or more digits in a row is a date or a size, never a generation.
  const at = words.findIndex((word) => /^\d{1,3}(?:\.\d+)*$/.test(word))
  if (at < 0) return {}
  const family = words.filter((_, index) => index !== at).join('-')
  return /[a-z]/i.test(family) ? { family, generation: words[at]! } : {}
}

/** `grok-4.5` -> "Grok 4.5" while keeping future catalog ids readable. */
export function grokDisplayName(id: string): string {
  return id
    .split('-')
    .filter(Boolean)
    .map((token) => {
      if (token.toLowerCase() === 'grok') return 'Grok'
      if (/^\d+(?:\.\d+)*$/.test(token)) return token
      return token.charAt(0).toUpperCase() + token.slice(1)
    })
    .join(' ')
}

/** The CLI announces its own auth state on `grok models`. */
export function parseGrokAccount(output: string): GrokSignIn {
  return { signedIn: !/You are not authenticated/i.test(output) }
}

export { SUPPORTED as GROK_SUPPORTED_VERSION }
