import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import type {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRequest,
  Capabilities,
  DomainEvent,
  McpServer,
  McpServerConfig,
  Model,
  ProviderCommand,
  Skill,
  Thread,
  UserInputQuestion,
  UserInputRequest,
} from '@harness/contracts'
import { createOpencodeClient, type Event, type OpencodeClient } from '@opencode-ai/sdk'
import {
  insideWorkspace,
  JsonRpcValueSchema,
  killTree,
  nativeShimTarget,
  readSseData,
  spawnCli,
  type JsonRpcValue,
} from '@harness/proc'
import { patience } from '@harness/proc/patience'
import { PRODUCT_NAME, isVoiceMessage } from '@harness/contracts'
import { mapOpenCodeCommands, mapOpenCodeMcpServers, mapOpenCodeSkills } from './inventory.js'
import { z } from 'zod'
import {
  OpenCodeEventMapper,
  OpenCodeV2EventSchema,
  toolKind,
  type OpenCodeV2Event,
  type OpenCodeWireEvent,
} from './events.js'
import {
  FormCreatedSchema,
  FormOwnerSchema,
  FormSettledSchema,
  GLOBAL_FORM_SESSION,
  OpenCodeForm,
  type FormAnswer,
} from './forms.js'
import { openCodePromptParts, openCodeV2Files } from './attachments.js'
import { openCodeModels, type OpenCodeCatalogEntry } from './models.js'
import { OPENCODE_CAPABILITIES } from './capabilities.js'

export { OPENCODE_CAPABILITIES } from './capabilities.js'

type Events = { event: [DomainEvent]; log: [string]; disconnected: [] }
/** `/mcp` waits for the directory's servers to connect; a stuck one must not hold a read. */
const INVENTORY_TIMEOUT_MS = 20_000
type OpenCodeProtocol = 'v1' | 'v2'
type Spawn = typeof spawnCli

export type OpenCodeStartOptions = {
  model?: string | undefined
  effort?: string | undefined
  approval?: ApprovalMode | undefined
  instructions?: string | undefined
}

export type OpenCodeTurnOptions = Pick<OpenCodeStartOptions, 'model' | 'effort'>

const OPENCODE_DEFAULT_VARIANT = 'default'
/**
 * `opencode serve` took 9-36 s to print its URL on a loaded PC. The old 7 s limit
 * failed three of four such starts, each of which then had to be killed. One that ends
 * instead is noticed at once, so this only has to end one that hangs.
 */
export const OPENCODE_SERVER_START_TIMEOUT_MS = 180_000
/**
 * `opencode serve` answers v1's `/session/status` only once its first instance
 * has loaded: 3.1 and 5.7 s after it printed its URL with the CPU at 100%
 * (1.18.13), while v2's health check answered within 0.1 s. The old 1.5 s
 * limit then chose v2, which that version refuses for every prompt.
 */
const OPENCODE_PROTOCOL_PROBE_TIMEOUT_MS = 120_000
/**
 * How long the v2 catalog may take to settle. A configured provider arrives
 * with its own package, which is resolved after the bundled ones, so the list
 * keeps growing for a while; 2.4.0 measured at well over 30 s on a cold start.
 */
const OPENCODE_CATALOG_SETTLE_TIMEOUT_MS = 90_000
/** How often the settled read is polled; two equal answers mean it is done. */
const OPENCODE_CATALOG_POLL_MS = 1_500
/** How long to wait before the server is asked again whose session it is that asks something. */
const OWNER_LOOKUP_PAUSES_MS = [250, 1_000, 2_000]
const OWNER_LOOKUP_TIMEOUT_MS = 5_000
/** What the agent reads when a form ends without an answer. */
const FORM_UNANSWERED = 'The user did not answer.'
const FORM_UNREADABLE = 'This app cannot show this question. Ask it in your reply instead.'

function applyOpenCodeTurnOptions(
  current: OpenCodeTurnOptions,
  next: OpenCodeTurnOptions,
): OpenCodeTurnOptions {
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

const VariantSchema = z.object({ id: z.string(), disabled: z.boolean().optional() })
const VariantMapSchema = z.record(z.string(), z.object({ disabled: z.boolean().optional() }))
const VariantsSchema = z.union([z.array(VariantSchema), VariantMapSchema])
const ReasoningModelSchema = z.object({
  variants: VariantsSchema.optional(),
  options: z.object({ variants: VariantsSchema.optional() }).optional(),
})

/** OpenCode owns variant names and can add custom ones in project config.
 *  Accept both catalog shapes it uses for variants so the result remains
 *  model-specific instead of guessing from the underlying provider name. */
export function openCodeReasoningEfforts(model: unknown): string[] {
  const parsed = ReasoningModelSchema.safeParse(model)
  if (!parsed.success) return []
  const value = parsed.data.variants ?? parsed.data.options?.variants
  const variants = Array.isArray(value)
    ? value.filter((entry) => entry.disabled !== true).map((entry) => entry.id)
    : Object.entries(value ?? {})
        .filter(([, entry]) => entry.disabled !== true)
        .map(([id]) => id)
  if (variants.length === 0) return []
  return [
    OPENCODE_DEFAULT_VARIANT,
    ...new Set(variants.filter((id) => id !== OPENCODE_DEFAULT_VARIANT)),
  ]
}

/**
 * TasteCode MCP config as the `mcp` block of an opencode config. Credential
 * references resolve here — the reference, never the secret, is what crossed
 * the protocol. Verified against opencode 1.x: `OPENCODE_CONFIG_CONTENT`
 * accepts `{ mcp: { name: { type: 'local'|'remote', ... } } }`.
 */
export function openCodeMcpConfig(servers: McpServerConfig[], credentials: Record<string, string>) {
  const resolve = (
    value: { source: 'literal'; value: string } | { source: 'credential'; credentialRef: string },
  ) => (value.source === 'literal' ? value.value : (credentials[value.credentialRef] ?? ''))
  const mcp: Record<string, JsonRpcValue> = {}
  for (const server of servers) {
    if (!server.enabled) {
      mcp[server.id] = { type: 'local', command: ['true'], enabled: false }
      continue
    }
    if (server.transport.type === 'stdio') {
      mcp[server.id] = {
        type: 'local',
        command: [server.transport.command, ...(server.transport.args ?? [])],
        ...(server.transport.environment
          ? {
              environment: Object.fromEntries(
                Object.entries(server.transport.environment).map(([key, value]) => [
                  key,
                  resolve(value),
                ]),
              ),
            }
          : {}),
        enabled: true,
      }
    } else {
      mcp[server.id] = {
        type: 'remote',
        url: server.transport.url,
        ...(server.transport.headers
          ? {
              headers: Object.fromEntries(
                Object.entries(server.transport.headers).map(([key, value]) => [
                  key,
                  resolve(value),
                ]),
              ),
            }
          : {}),
        enabled: true,
      }
    }
  }
  return mcp
}

/**
 * OpenCode runs edits and commands without asking unless its config says to
 * ask, so under "Ask first" an OpenCode chat created a file without a request
 * (QA, 2026-12-09). The chat's access level is applied per request in the
 * permission handler (ask surfaces every request, auto approves edits of project
 * files, full approves all), and it can change during the chat while this config is fixed
 * for the server's life, so OpenCode is always told to ask for both.
 *
 * Captured from opencode 1.18.13 (`GET /config`): the inline config is merged
 * into the user's own key by key and wins. `{ '*': 'ask' }` rather than `'ask'`
 * replaces only a user's catch-all and keeps their specific patterns.
 */
export const OPENCODE_ASK_PERMISSIONS = {
  edit: { '*': 'ask' },
  bash: { '*': 'ask' },
} satisfies Record<string, JsonRpcValue>

/**
 * For a session that only looks. A plain word takes the place of all the user has for the tool,
 * their own patterns included, so nothing they allow runs unasked and no file is edited.
 */
export const OPENCODE_READ_ONLY_PERMISSIONS = {
  edit: 'deny',
  bash: 'ask',
} satisfies Record<string, JsonRpcValue>

const OpenCodeV2SessionSchema = z.object({
  id: z.string(),
  parentID: z.string().optional(),
  title: z.string().optional(),
  time: z.object({ created: z.number().optional() }).optional(),
})
const SessionEnvelopeSchema = z.object({ data: OpenCodeV2SessionSchema })
const OpenCodeV2CatalogModelSchema = z.object({
  id: z.string(),
  providerID: z.string(),
  variants: JsonRpcValueSchema.optional(),
})
const ModelEnvelopeSchema = z.object({ data: z.array(OpenCodeV2CatalogModelSchema) })
/**
 * `GET /config/providers`, captured from 1.18.13: only the providers OpenCode
 * can reach (a stored credential, a provider key in the environment, a config
 * entry, or OpenCode's own free tier), each with the models it can run, which
 * leaves out deprecated ones. It is the set `opencode models` prints. Both
 * protocols serve it; v2's `/api/provider` and `/api/model` instead return
 * the whole models.dev catalog while they warm up.
 *
 * opencode 2.4.0 dropped this route: it answers with the web UI's HTML, so the
 * v2 reader below is what serves models there.
 */
/** OpenCode reports `limit.context: 0` for image/speech/video and unconfigured local models. */
const PositiveContextSchema = z
  .number()
  .transform((value) => (Number.isFinite(value) && value > 0 ? value : undefined))
  .optional()
  .catch(undefined)
const ModelLimitSchema = z.object({ context: PositiveContextSchema }).optional().catch(undefined)

const ConnectedModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  family: z.string().optional(),
  capabilities: z
    .object({
      toolcall: z.boolean().optional(),
      input: z.object({ image: z.boolean().optional(), audio: z.boolean().optional() }).optional(),
      output: z.object({ text: z.boolean().optional() }).optional(),
    })
    .optional(),
  /** The package OpenCode calls the model with. */
  api: z.object({ npm: z.string().optional() }).optional().catch(undefined),
  status: z.string().optional(),
  release_date: z.string().optional(),
  variants: JsonRpcValueSchema.optional(),
  /** opencode 1.18.31 names it for nearly every model; 1.18.13's capture had none. */
  limit: ModelLimitSchema,
})
const ConnectedModelsRecordSchema = z.record(z.string(), z.unknown()).transform((raw) => {
  const models: Record<string, z.infer<typeof ConnectedModelSchema>> = {}
  for (const [key, entry] of Object.entries(raw)) {
    const parsed = ConnectedModelSchema.safeParse(entry)
    if (parsed.success) models[key] = parsed.data
  }
  return models
})
const ConnectedProvidersSchema = z.object({
  providers: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      models: ConnectedModelsRecordSchema,
    }),
  ),
  default: z.record(z.string(), z.string()).optional(),
})
const OpenCodeV2AgentSchema = z.object({
  id: z.string(),
  mode: z.string().optional(),
  model: z
    .object({ id: z.string(), providerID: z.string(), variant: z.string().optional() })
    .optional(),
})
const AgentEnvelopeSchema = z.object({ data: z.array(OpenCodeV2AgentSchema) })
/**
 * `GET /api/model`, captured from opencode 2.4.0: every model a connected
 * provider can run, with the variant ids a session accepts. It replaces
 * `/config/providers` for models, which 2.4.0 no longer serves as JSON.
 */
const OpenCodeV2ModelRowSchema = z.object({
  id: z.string(),
  providerID: z.string(),
  name: z.string(),
  family: z.string().optional(),
  status: z.string().optional(),
  enabled: z.boolean().optional(),
  variants: JsonRpcValueSchema.optional(),
  capabilities: z
    .object({
      tools: z.boolean().optional(),
      input: z.array(z.string()).optional(),
      output: z.array(z.string()).optional(),
    })
    .optional(),
  time: z.object({ released: z.number().optional() }).optional(),
  limit: ModelLimitSchema,
})
const OpenCodeV2ModelsSchema = z.object({
  data: z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const parsed = OpenCodeV2ModelRowSchema.safeParse(row)
      return parsed.success ? [parsed.data] : []
    }),
  ),
})
/** `GET /api/provider`: which providers are connected, so an id can be named. */
const OpenCodeV2ProvidersSchema = z.object({
  data: z.array(z.object({ id: z.string(), name: z.string() })),
})

const HealthSchema = z.object({ healthy: z.boolean() })

/**
 * Whether a response carries JSON, which is what separates a real API answer
 * from a web UI's HTML page served at the same path.
 */
function isJsonResponse(response: Response): boolean {
  const type = response.headers.get('content-type')?.toLowerCase() ?? ''
  return type.includes('application/json')
}
/** A refused v2 request's body, as 1.18.13 sends it (fixtures/). */
const V2RefusalSchema = z.object({ message: z.string() })

/** A v2 request OpenCode refused, with its own reason when it gave one. */
class OpenCodeV2RequestError extends Error {
  readonly status: number
  readonly reason: string | undefined

  constructor(status: number, reason: string | undefined) {
    super(`OpenCode v2 request failed (${status})${reason ? `: ${reason}` : ''}`)
    this.status = status
    this.reason = reason
  }
}

/** Whether OpenCode refused an answer because nothing waits for it any more. */
function isSettled(error: unknown): boolean {
  if (error instanceof OpenCodeV2RequestError) return error.status === 404 || error.status === 409
  // The v1 client throws the refusal's body.
  return NotFoundSchema.safeParse(error).success
}
const NotFoundSchema = z.object({ name: z.literal('NotFoundError') })

async function v2RequestError(response: Response): Promise<OpenCodeV2RequestError> {
  const refusal = V2RefusalSchema.safeParse(await response.json().catch(() => undefined))
  // "Missing key\n  at [\"prompt\"]" reads as one line in a chat error.
  const reason = refusal.success ? refusal.data.message.replace(/\s+/g, ' ').trim() : undefined
  return new OpenCodeV2RequestError(response.status, reason || undefined)
}
const PermissionAskedDataSchema = z.object({
  id: z.string(),
  action: z.string().optional(),
  resources: z.array(z.string()).optional(),
})
const PermissionRepliedDataSchema = z.object({ requestID: z.string() })
/** opencode 1.18.31's v1 stream: the tool's permission name and the patterns it covers. */
const V1PermissionAskedSchema = z.object({
  id: z.string(),
  permission: z.string(),
  patterns: z.array(z.string()).optional(),
  metadata: z.record(z.string(), JsonRpcValueSchema).optional(),
})
/** The files a patch changes, as 1.18.31's `apply_patch` lists them in its request. */
const PatchedFilesSchema = z.array(
  z.object({ filePath: z.string().optional(), movePath: z.string().optional() }),
)
/** One permission request, read alike from each of OpenCode's wire shapes. */
type AskedPermission = {
  id: string
  /** OpenCode's own name for it: `bash`, `edit`, `external_directory`, a tool's name. */
  permission: string
  /** What it covers: the command, or the files, folders or addresses, as patterns. */
  covers: string[]
  /** What the card shows, where the request says it better than its patterns do. */
  shown?: string
  /** The files it names outright. A pattern counts from the repository's root, which can lie
      above the chat's folder, so a pattern alone does not say which file it is. */
  files?: string[]
  /** The session that asks: the chat's own, or that of a sub-agent it started. */
  sessionId: string
  createdAt: number
}
/** 1.18.31 names the request and its reply; the SDK's older shape names the permission. */
const V1PermissionRepliedSchema = z.union([
  z.object({ requestID: z.string() }),
  z.object({ permissionID: z.string() }),
])
/** opencode 1.18.31's `question` tool: one or more questions the turn waits on. */
const QuestionAskedSchema = z.object({
  id: z.string(),
  questions: z
    .array(
      z.object({
        question: z.string(),
        header: z.string().optional(),
        options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
        multiple: z.boolean().optional(),
        custom: z.boolean().optional(),
      }),
    )
    .min(1),
})
const QuestionSettledSchema = z.object({ requestID: z.string() })
/** A question the user has not answered yet. */
type PendingQuestion = {
  request: UserInputRequest
  /** The session that asks: the chat's own, or that of a sub-agent it started. */
  sessionId: string
  /** OpenCode's id for it. A form asked in steps has a request of its own for each. */
  asked: string
  /** Hands the user's answer on. */
  answer: (answers: Record<string, string[]>) => Promise<void>
  /** What to ask instead when OpenCode refused that answer for a reason. */
  refused?: (reason: string) => UserInputQuestion[]
}
const SessionErrorSchema = z.object({
  error: z
    .object({
      name: z.string().optional(),
      data: z.object({ message: z.string().optional() }).optional(),
    })
    .optional(),
})
const SessionDataSchema = z.object({
  sessionID: z.string().optional(),
  /** `form.created` alone names it inside. */
  form: z.object({ sessionID: z.string().optional() }).optional().catch(undefined),
})
/** What a session's own events say of it: a sub-agent's names the session that started it. */
const SessionInfoSchema = z.object({
  info: z.object({ id: z.string(), parentID: z.string().optional() }),
})
/** 2.x says so in `session.created` alone, beside the session's id. */
const V2SessionCreatedSchema = z.object({
  sessionID: z.string(),
  parentID: z.string().optional(),
})
/** How 2.x says that a session's work ended, whatever ended it. */
const V2_EXECUTION_ENDS = new Set([
  'session.execution.succeeded',
  'session.execution.interrupted',
  'session.execution.failed',
])
const LegacySessionPropertiesSchema = z.object({
  sessionID: z.string().optional(),
  part: z.object({ sessionID: z.string().optional() }).optional(),
  info: z.object({ sessionID: z.string().optional() }).optional(),
})

type OpenCodeV2Session = z.infer<typeof OpenCodeV2SessionSchema>
type OpenCodeV2CatalogModel = z.infer<typeof OpenCodeV2CatalogModelSchema>
type ConnectedProviders = z.infer<typeof ConnectedProvidersSchema>
type ConnectedModel = z.infer<typeof ConnectedModelSchema>

/**
 * Whether a recording reaches this model as sound. The catalog's word is not enough: opencode
 * 1.18.31 lists audio for OpenAI's GPT 6.3 Astra, and the package it calls OpenAI with then ends
 * the turn ("'file part media type audio/wav' functionality not supported").
 */
function hearsAudio(model: ConnectedModel): boolean {
  return model.capabilities?.input?.audio === true && model.api?.npm !== '@ai-sdk/openai'
}

export class OpenCodeAdapter extends EventEmitter<Events> {
  #processStop: Promise<void> = Promise.resolve()
  readonly #spawn: Spawn
  /** Only the default launch looks for the executable behind npm's shim. */
  readonly #customSpawn: boolean
  readonly #readOnly: boolean
  readonly #configuredBaseUrl: string | undefined
  readonly #mcpServers: McpServerConfig[]
  readonly #mcpCredentials: Record<string, string>
  #baseUrl: string | undefined
  /** Context sizes read for this server, by `provider/model`. */
  readonly #contextWindows = new Map<string, number | undefined>()
  /** Whether a model hears a recording, read once per model. */
  readonly #hearing = new Map<string, boolean>()
  #server: { close(): Promise<void> } | undefined
  #starting: Promise<void> | undefined
  /** Stops a serve that has not printed its URL yet; #server cannot reach it. */
  #launchAbort: AbortController | undefined
  #generation = 0
  #protocol: OpenCodeProtocol | undefined
  #authorization: string | undefined
  #client: OpencodeClient | undefined
  #workspacePath = ''
  #sessionId: string | undefined
  #threadId: string | undefined
  #turnId: string | undefined
  /** The turn a question belongs to that a sub-agent asks after its turn has ended. */
  #lastTurnId: string | undefined
  /** Whether the server showed any session activity since the turn started. */
  #turnSawActivity = false
  /** Message ids belonging to the live turn, retired once the turn ends. */
  #turnMessages = new Set<string>()
  /** Message ids from finished/interrupted turns, so late events never leak into the next turn. */
  #retiredMessages = new Set<string>()
  /** In-flight prompt submission for the live turn, so a cold Stop cancels or awaits it first. */
  #turnStart:
    { turnId: string; aborted: boolean; sent: boolean; promise: Promise<void> } | undefined
  /** Local interrupts whose HTTP reply finished the turn before the server's abort event arrived. */
  #suppressedAbortCount = 0
  /** The assistant message the session wrote last. */
  #lastReply: string | undefined
  /**
   * Why the provider refused the turn's last request as too long, while OpenCode shortens
   * the chat and asks again. It ends the turn only when no further reply follows.
   */
  #overflow: { reply: string | undefined; reason: string | undefined } | undefined
  #mapper: OpenCodeEventMapper | undefined
  #eventController: AbortController | undefined
  #streamFailure: Error | undefined
  #disconnected = false
  #approval: ApprovalMode = 'ask'
  #pendingApprovals = new Map<
    string,
    { request: ApprovalRequest; surfaced: boolean; sessionId: string }
  >()
  /** The sessions of the sub-agents this chat's session started, and of theirs. */
  #childSessions = new Set<string>()
  /** The sessions a 2.x server was asked about that are none of this chat's. */
  #otherSessions = new Set<string>()
  /** The sessions it did not say anything about: the user answers what they ask. */
  #unprovenSessions = new Set<string>()
  /** What a session asks while the server is asked whose it is, in order. */
  #heldRequests = new Map<string, OpenCodeV2Event[]>()
  #replyingApprovals = new Map<string, Promise<void>>()
  /** Questions OpenCode waits on, by the id of the request shown for each. */
  #pendingQuestions = new Map<string, PendingQuestion>()
  #model: string | undefined
  #effort: string | undefined
  #instructions: string | undefined
  #instructionsPending = false

  constructor(
    options: {
      baseUrl?: string
      mcpServers?: McpServerConfig[]
      mcpCredentials?: Record<string, string>
      spawn?: Spawn
      /** Its session looks and never changes anything, whatever the user's config allows. */
      readOnly?: boolean
    } = {},
  ) {
    super()
    this.#readOnly = options.readOnly === true
    this.#spawn = options.spawn ?? spawnCli
    this.#customSpawn = options.spawn !== undefined
    this.#configuredBaseUrl = options.baseUrl
    this.#mcpServers = options.mcpServers ?? []
    this.#mcpCredentials = options.mcpCredentials ?? {}
  }

  get capabilities(): Capabilities {
    return OPENCODE_CAPABILITIES
  }

  /**
   * Model listing and thread start can race on a fresh instance. They share one
   * launch so the losing call cannot orphan a second `opencode serve` process.
   */
  async start(): Promise<void> {
    if (this.#baseUrl && this.#protocol) return
    if (!this.#starting) {
      const starting = this.#launch().finally(() => {
        if (this.#starting === starting) this.#starting = undefined
      })
      this.#starting = starting
    }
    return this.#starting
  }

  async #launch(): Promise<void> {
    if (this.#configuredBaseUrl) {
      this.#baseUrl = this.#configuredBaseUrl
      this.#protocol = await this.#detectProtocol()
      return
    }
    const generation = this.#generation
    const abort = new AbortController()
    this.#launchAbort = abort
    let server: Awaited<ReturnType<typeof launchOpenCodeServer>>
    try {
      const config = {
        permission: this.#readOnly ? OPENCODE_READ_ONLY_PERMISSIONS : OPENCODE_ASK_PERMISSIONS,
        ...(this.#mcpServers.length > 0
          ? { mcp: openCodeMcpConfig(this.#mcpServers, this.#mcpCredentials) }
          : {}),
      }
      server = await launchOpenCodeServer(
        config,
        this.#spawn,
        this.#customSpawn ? 'opencode' : ((await nativeShimTarget('opencode')) ?? 'opencode'),
        abort.signal,
      )
    } catch {
      if (generation !== this.#generation)
        throw new Error('OpenCode stopped while it was starting.')
      throw new Error('OpenCode is unavailable. Install it and run `opencode` once to sign in.')
    } finally {
      if (this.#launchAbort === abort) this.#launchAbort = undefined
    }
    // dispose() cannot reach a server that was still launching.
    if (generation !== this.#generation) {
      await server.close()
      throw new Error('OpenCode stopped while it was starting.')
    }
    this.#server = server
    this.#baseUrl = server.url
    this.#authorization = server.authorization
    const protocol = await this.#detectProtocol()
    if (generation !== this.#generation) throw new Error('OpenCode stopped while it was starting.')
    this.#protocol = protocol
  }

  async startThread(workspacePath: string, options: OpenCodeStartOptions = {}): Promise<Thread> {
    this.#validateApproval(options.approval)
    await this.start()
    this.#workspacePath = workspacePath
    this.#approval = options.approval ?? 'ask'
    this.#model = options.model
    this.#effort = options.effort
    this.#instructions = options.instructions
    this.#instructionsPending = Boolean(options.instructions)
    if (this.#protocol === 'v2') {
      const model = openCodeV2Model(this.#model, this.#effort)
      const result = await this.#v2RequestParsed(
        '/api/session',
        {
          method: 'POST',
          body: JSON.stringify({
            title: PRODUCT_NAME,
            location: { directory: workspacePath },
            ...(model ? { model } : {}),
          }),
        },
        SessionEnvelopeSchema,
      )
      const session = result.data
      this.#sessionId = session.id
      this.#threadId = `opencode-${session.id}`
      await this.#subscribe()
      if (this.#streamFailure) throw this.#streamFailure
      return openCodeThread(session, workspacePath)
    }
    this.#client = this.#newClient(workspacePath)
    await this.#subscribe()
    const { data: session } = await this.#client.session.create({
      body: { title: PRODUCT_NAME },
      throwOnError: true,
    })
    if (this.#streamFailure) throw this.#streamFailure
    this.#sessionId = session.id
    this.#threadId = `opencode-${session.id}`
    return {
      id: this.#threadId,
      provider: 'opencode',
      workspacePath,
      title: session.title,
      createdAt: session.time.created,
    }
  }

  async resumeThread(
    threadId: string,
    workspacePath: string,
    options: OpenCodeStartOptions = {},
  ): Promise<Thread> {
    this.#validateApproval(options.approval)
    await this.start()
    this.#workspacePath = workspacePath
    this.#approval = options.approval ?? 'ask'
    this.#model = options.model
    this.#effort = options.effort
    this.#instructions = options.instructions
    this.#instructionsPending = false
    const sessionId = threadId.startsWith('opencode-') ? threadId.slice(9) : threadId
    if (this.#protocol === 'v2') {
      const result = await this.#v2RequestParsed(
        `/api/session/${encodeURIComponent(sessionId)}`,
        {},
        SessionEnvelopeSchema,
      )
      const session = result.data
      this.#sessionId = session.id
      this.#threadId = `opencode-${session.id}`
      await this.#subscribe()
      if (this.#streamFailure) throw this.#streamFailure
      return openCodeThread(session, workspacePath)
    }
    this.#client = this.#newClient(workspacePath)
    await this.#subscribe()
    const { data: session } = await this.#client.session.get({
      path: { id: sessionId },
      throwOnError: true,
    })
    if (this.#streamFailure) throw this.#streamFailure
    this.#sessionId = session.id
    this.#threadId = `opencode-${session.id}`
    // A turn without a model runs on the user's global OpenCode default, not
    // on the model this chat used; keep the chat's own.
    this.#model ??= await this.#lastV1Model(session.id)
    return {
      id: this.#threadId,
      provider: 'opencode',
      workspacePath,
      title: session.title,
      createdAt: session.time.created,
    }
  }

  async sendTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    options: OpenCodeTurnOptions = {},
  ): Promise<string> {
    if (
      (this.#protocol === 'v1' && !this.#client) ||
      !this.#sessionId ||
      threadId !== this.#threadId
    ) {
      throw new Error('OpenCode session has not started')
    }
    if (this.#streamFailure) throw this.#streamFailure
    if (this.#turnId) throw new Error('a turn is already running')
    const selection = applyOpenCodeTurnOptions(
      { model: this.#model, effort: this.#effort },
      options,
    )
    // v1 parses the model synchronously. Do it before the turn opens: a throw
    // after turn.started left #turnId set and refused every later turn.
    const model = this.#protocol === 'v1' ? parseModel(selection.model) : undefined
    this.#model = selection.model
    this.#effort = selection.effort
    const turnId = `${threadId}-turn-${randomUUID()}`
    this.#turnId = turnId
    this.#lastTurnId = turnId
    this.#turnSawActivity = false
    this.#overflow = undefined
    this.#mapper = new OpenCodeEventMapper(turnId, this.#model)
    this.emit('event', {
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
    })
    if (this.#protocol === 'v2') {
      const startState = {
        turnId,
        aborted: false,
        sent: false,
        promise: Promise.resolve(),
      }
      this.#turnStart = startState
      startState.promise = this.#sendV2Turn(text, turnId, attachments, startState)
        .catch((error: unknown) => {
          if (startState.aborted) return
          this.#failTurn(turnId, error instanceof OpenCodeV2RequestError ? error.reason : undefined)
        })
        .finally(() => {
          if (this.#turnStart === startState) this.#turnStart = undefined
        })
      return turnId
    }
    const variant =
      this.#effort && this.#effort !== OPENCODE_DEFAULT_VARIANT ? this.#effort : undefined
    const sessionId = this.#sessionId
    const client = this.#client!
    const startState = {
      turnId,
      aborted: false,
      sent: false,
      promise: Promise.resolve(),
    }
    this.#turnStart = startState
    startState.promise = (async () => {
      const command = await this.#listedCommand(text)
      // Stopped while the list was read.
      if (startState.aborted || this.#turnId !== turnId) return
      if (command) {
        // OpenCode expands a command only on its command route; sent as a
        // prompt, "/name" reaches the model as plain text. The route takes the
        // model as "provider/model" and has no variant or system field.
        // The route answers only when the command has finished, so a long
        // command can outlive the HTTP client's timeout. Once the session
        // streams activity the event stream owns the turn's outcome.
        startState.sent = true
        if (this.#turnStart === startState) this.#turnStart = undefined
        await client.session
          .command({
            path: { id: sessionId },
            body: {
              command: command.name,
              // It takes no files either, so the words name them.
              arguments: [
                command.arguments,
                attachments.length > 0
                  ? `Attached files:\n${attachments.map((file) => `- ${file}`).join('\n')}`
                  : '',
              ]
                .filter(Boolean)
                .join('\n\n'),
              ...(selection.model ? { model: selection.model } : {}),
            },
            throwOnError: true,
          })
          .catch((error: unknown) => {
            if (!this.#turnSawActivity && !startState.aborted) throw error
          })
        return
      }
      const hears = attachments.some(isVoiceMessage) && (await this.#hears(selection.model))
      if (startState.aborted || this.#turnId !== turnId) return
      startState.sent = true
      await client.session.promptAsync({
        path: { id: sessionId },
        body: {
          parts: openCodePromptParts(text, attachments, hears),
          ...(model ? { model } : {}),
          ...(variant ? { variant } : {}),
          ...(this.#instructions ? { system: this.#instructions } : {}),
        },
        throwOnError: true,
      })
    })()
      .catch(() => {
        if (!startState.aborted) this.#failTurn(turnId)
      })
      .finally(() => {
        if (this.#turnStart === startState) this.#turnStart = undefined
      })
    return turnId
  }

  /** A leading `/name` that this project's OpenCode lists as a command, with its arguments. */
  async #listedCommand(text: string): Promise<{ name: string; arguments: string } | undefined> {
    const match = /^\/([^\s/][^\s]*)(?:\s+([\s\S]*))?$/.exec(text.trim())
    if (!match) return undefined
    const name = match[1]!
    // A failed list sends the text as typed, as before commands ran here.
    const listed = await this.commands(this.#workspacePath).catch(() => [])
    if (!listed.some((command) => command.name === name)) return undefined
    return { name, arguments: (match[2] ?? '').trim() }
  }

  async interrupt(threadId: string): Promise<void> {
    if (!this.#sessionId || threadId !== this.#threadId) return
    const turnId = this.#turnId
    const pendingStart =
      turnId !== undefined && this.#turnStart?.turnId === turnId ? this.#turnStart : undefined
    if (pendingStart) {
      pendingStart.aborted = true
      await pendingStart.promise.catch(() => {})
      if (!pendingStart.sent) {
        this.#finishTurn('interrupted', turnId)
        return
      }
    }
    if (this.#protocol === 'v2') {
      await this.#v2Request(`/api/session/${encodeURIComponent(this.#sessionId)}/interrupt`, {
        method: 'POST',
      })
      if (this.#finishTurn('interrupted', turnId)) this.#suppressedAbortCount += 1
      return
    }
    if (!this.#client) return
    await this.#client.session.abort({
      path: { id: this.#sessionId },
      throwOnError: true,
    })
    if (this.#finishTurn('interrupted', turnId)) this.#suppressedAbortCount += 1
  }

  respondToApproval(approvalId: string, decision: ApprovalDecision): void {
    const pending = this.#pendingApprovals.get(approvalId)
    if (
      !this.#sessionId ||
      !pending ||
      this.#replyingApprovals.has(approvalId) ||
      (this.#protocol !== 'v2' && !this.#client)
    )
      return
    const response =
      decision === 'approve-session' ? 'always' : decision === 'approve' ? 'once' : 'reject'
    const reply = (
      this.#protocol === 'v2'
        ? this.#v2Request(
            `/api/session/${encodeURIComponent(pending.sessionId)}/permission/${encodeURIComponent(approvalId)}/reply`,
            {
              method: 'POST',
              // 2.0.5 renamed `reply` to `decision` and refuses a body without it; a server
              // ignores the name it does not know.
              body: JSON.stringify({ decision: response, reply: response }),
            },
          )
        : this.#client!.postSessionIdPermissionsPermissionId({
            path: { id: pending.sessionId, permissionID: approvalId },
            body: { response },
            throwOnError: true,
          })
    ).then(() => undefined)
    this.#replyingApprovals.set(approvalId, reply)
    void reply
      .then(() => {
        if (
          this.#replyingApprovals.get(approvalId) === reply &&
          this.#pendingApprovals.get(approvalId) === pending &&
          this.#pendingApprovals.delete(approvalId)
        )
          this.emit('event', { type: 'approval.resolved', id: approvalId })
      })
      .catch((error: unknown) => {
        if (this.#replyingApprovals.get(approvalId) !== reply) return
        this.#replyingApprovals.delete(approvalId)
        this.emit('log', 'OpenCode permission response failed')
        if (this.#pendingApprovals.get(approvalId) !== pending) return
        // Clients show it as answered, and OpenCode still waits: it is asked again, unless
        // nothing waits any more.
        const settled = isSettled(error)
        if (settled) this.#pendingApprovals.delete(approvalId)
        if (settled || pending.surfaced)
          this.emit('event', { type: 'approval.resolved', id: approvalId })
        if (settled) return
        pending.surfaced = true
        this.emit('event', { type: 'approval.requested', request: pending.request })
      })
      .finally(() => {
        if (this.#replyingApprovals.get(approvalId) === reply)
          this.#replyingApprovals.delete(approvalId)
      })
    if (decision === 'abort') {
      // The abort call can reject (server down, restarting); without a catch
      // that rejection escapes respondToApproval and kills the process.
      void this.interrupt(this.#threadId!).catch(() => this.emit('log', 'OpenCode abort failed'))
    }
  }

  /** Answers an OpenCode question; each question gets the labels or text chosen for it. */
  respondToUserInput(requestId: string, answers: Record<string, string[]>): void {
    const pending = this.#pendingQuestions.get(requestId)
    if (!pending || !this.#baseUrl) return
    void pending.answer(answers).then(
      () => this.#settleQuestion(requestId),
      (error: unknown) => {
        // Settled meanwhile, by another OpenCode client or a Stop.
        if (this.#pendingQuestions.get(requestId) !== pending) return
        if (isSettled(error)) {
          this.#settleQuestion(requestId)
          return
        }
        this.emit('log', 'OpenCode question answer failed')
        // The client shows it as answered, and OpenCode still waits: it is asked again.
        const reason = error instanceof OpenCodeV2RequestError ? error.reason : undefined
        if (reason && pending.refused) {
          pending.request = { ...pending.request, questions: pending.refused(reason) }
        }
        this.emit('event', { type: 'user_input.resolved', id: requestId })
        this.emit('event', { type: 'user_input.requested', request: pending.request })
      },
    )
  }

  #askQuestion(
    id: string,
    questions: UserInputQuestion[],
    pending: Omit<PendingQuestion, 'request'>,
  ) {
    const request: UserInputRequest = {
      id,
      // A sub-agent can ask between turns, and one continued after a restart before any.
      turnId: this.#turnId ?? this.#lastTurnId ?? `${this.#threadId!}-turn-${randomUUID()}`,
      questions,
      autoResolutionMs: null,
      createdAt: Date.now(),
    }
    this.#pendingQuestions.set(id, { ...pending, request })
    this.emit('event', { type: 'user_input.requested', request })
  }

  #settleQuestion(requestId: string): void {
    if (this.#pendingQuestions.delete(requestId)) {
      this.emit('event', { type: 'user_input.resolved', id: requestId })
    }
  }

  /** The same, by OpenCode's own id for what was asked. */
  #settleAsked(id: string): void {
    for (const [requestId, { asked }] of this.#pendingQuestions) {
      if (asked === id) this.#settleQuestion(requestId)
    }
  }

  /** Live access-level change; read again for every permission request. */
  setApproval(approval: ApprovalMode): void {
    this.#validateApproval(approval)
    this.#approval = approval
  }

  onDisconnected(listener: () => void): () => void {
    this.on('disconnected', listener)
    // The stream may end between opening the session and its owner attaching.
    if (this.#disconnected) listener()
    return () => this.off('disconnected', listener)
  }

  /**
   * How many tokens a model's context holds, as OpenCode lists it for the
   * session's folder; undefined when it does not say. Read once per model.
   */
  async modelContextWindow(model = this.#model): Promise<number | undefined> {
    const slash = model?.indexOf('/') ?? -1
    if (!model || slash <= 0) return undefined
    if (this.#contextWindows.has(model)) return this.#contextWindows.get(model)
    await this.start()
    const connected = await this.#readConnectedProviders(this.#workspacePath || process.cwd())
    const context = connected.providers.find((provider) => provider.id === model.slice(0, slash))
      ?.models[model.slice(slash + 1)]?.limit?.context
    this.#contextWindows.set(model, context)
    return context
  }

  /** Whether a voice message goes to `model` as sound; one OpenCode can't describe gets the file. */
  async #hears(model: string | undefined): Promise<boolean> {
    const slash = model?.indexOf('/') ?? -1
    if (!model || slash <= 0) return false
    const known = this.#hearing.get(model)
    if (known !== undefined) return known
    const connected = await this.#readConnectedProviders(
      this.#workspacePath || process.cwd(),
    ).catch(() => undefined)
    if (!connected) return false
    const listed = connected.providers.find((provider) => provider.id === model.slice(0, slash))
      ?.models[model.slice(slash + 1)]
    const hears = listed !== undefined && hearsAudio(listed)
    this.#hearing.set(model, hears)
    return hears
  }

  /**
   * The models of the providers OpenCode reports as connected, newest first.
   * A model of a provider without a credential cannot run, so it is never
   * offered, however large the models.dev catalog behind it is.
   */
  async listModels(): Promise<Model[]> {
    await this.start()
    const directory = this.#workspacePath || process.cwd()
    const [connected, v2] = await Promise.all([
      this.#readConnectedProviders(directory),
      this.#protocol === 'v2' ? this.#readV2ModelDetails(directory) : undefined,
    ])
    return openCodeModels(
      connected.providers.flatMap((provider) =>
        Object.values(provider.models)
          .filter((model) => model.status !== 'deprecated')
          .map((model): OpenCodeCatalogEntry => {
            const id = `${provider.id}/${model.id}`
            // A v2 session takes a variant from v2's own catalog row, so v2 offers
            // only those; 1.18.13 lists none there and the effort stays OpenCode's.
            const reasoningEfforts = openCodeReasoningEfforts(v2 ? v2.catalog.get(id) : model)
            return {
              providerID: provider.id,
              providerName: provider.name,
              modelID: model.id,
              name: model.name,
              family: model.family,
              status: model.status,
              releaseDate: model.release_date,
              toolCall: model.capabilities?.toolcall,
              textOutput: model.capabilities?.output?.text,
              imageInput: model.capabilities?.input?.image,
              audioInput: hearsAudio(model),
              isDefault: v2
                ? v2.defaultModel === id
                : connected.default?.[provider.id] === model.id,
              reasoningEfforts,
              ...(reasoningEfforts.length > 0
                ? { defaultReasoningEffort: OPENCODE_DEFAULT_VARIANT }
                : {}),
            }
          }),
      ),
    )
  }

  dispose(): Promise<void> {
    this.#eventController?.abort()
    // A serve still starting can take 30 s to print its URL. Stop it now and wait
    // for it: a host that exits after dispose would otherwise orphan it.
    this.#launchAbort?.abort()
    const launching = this.#starting?.then(
      () => undefined,
      () => undefined,
    )
    const closing = this.#server?.close() ?? this.#processStop
    const stopped = launching ? Promise.all([closing, launching]).then(() => undefined) : closing
    this.#generation += 1
    this.#starting = undefined
    this.#eventController = undefined
    this.#disconnected = false
    this.#server = undefined
    // Without this a disposed instance stays pointed at the closed port and a
    // later start() early-returns into connection errors instead of respawning.
    this.#baseUrl = this.#configuredBaseUrl
    this.#protocol = undefined
    this.#authorization = undefined
    this.#client = undefined
    this.#sessionId = undefined
    this.#threadId = undefined
    this.#turnId = undefined
    this.#lastTurnId = undefined
    this.#model = undefined
    this.#effort = undefined
    this.#instructionsPending = false
    this.#turnMessages.clear()
    this.#retiredMessages.clear()
    this.#turnStart = undefined
    this.#suppressedAbortCount = 0
    this.#pendingApprovals.clear()
    this.#replyingApprovals.clear()
    this.#pendingQuestions.clear()
    this.#childSessions.clear()
    this.#otherSessions.clear()
    this.#unprovenSessions.clear()
    this.#heldRequests.clear()
    // A new server has its own catalog; a cached read would outlive it.
    this.#v2CatalogReads.clear()
    this.#processStop = stopped
    return stopped
  }

  /** Commands and skills a message starting with `/name` runs through OpenCode's command route. */
  async listCommands(_threadId?: string): Promise<ProviderCommand[]> {
    return this.commands(this.#workspacePath)
  }

  /** The MCP servers this chat's server loaded, with their state. */
  async listMcpServers(_threadId?: string): Promise<McpServer[]> {
    return this.mcpServers(this.#workspacePath)
  }

  async commands(directory: string): Promise<ProviderCommand[]> {
    return mapOpenCodeCommands(await this.#inventory('/command', directory))
  }

  async skills(directory: string): Promise<Skill[]> {
    return mapOpenCodeSkills(await this.#inventory('/skill', directory), directory)
  }

  /** OpenCode connects a directory's servers on the first read, which can take seconds. */
  async mcpServers(directory: string): Promise<McpServer[]> {
    return mapOpenCodeMcpServers(await this.#inventory('/mcp', directory))
  }

  #inventory(route: '/command' | '/skill' | '/mcp', directory: string): Promise<unknown> {
    if (!this.#baseUrl || !directory) return Promise.reject(new Error('OpenCode is not running'))
    return this.#v2Request(`${route}?directory=${encodeURIComponent(directory)}`, {
      signal: AbortSignal.timeout(INVENTORY_TIMEOUT_MS),
    })
  }

  #newClient(directory?: string): OpencodeClient {
    return createOpencodeClient({
      baseUrl: this.#baseUrl!,
      ...(directory ? { directory } : {}),
      ...(this.#authorization
        ? {
            headers: { authorization: this.#authorization },
          }
        : {}),
    })
  }

  async #subscribe(): Promise<void> {
    this.#streamFailure = undefined
    this.#disconnected = false
    this.#eventController?.abort()
    const controller = new AbortController()
    this.#eventController = controller
    const protocol = this.#protocol!
    const url = new URL(protocol === 'v2' ? '/api/event' : '/event', this.#baseUrl)
    if (protocol === 'v1') url.searchParams.set('directory', this.#workspacePath)
    const response = await fetch(url, {
      headers: this.#authorization ? { authorization: this.#authorization } : {},
      signal: controller.signal,
    })
    if (!response.ok || !response.body) throw new Error('OpenCode event stream failed')
    void readOpenCodeSse(
      response.body,
      (event) => this.#onEvent(event),
      controller.signal,
      protocol,
    )
      .catch(() => undefined)
      .finally(() => {
        if (controller.signal.aborted || controller !== this.#eventController) return
        this.#streamFailure = new Error('OpenCode event stream disconnected')
        this.emit('log', this.#streamFailure.message)
        this.#failTurn()
        // A terminal listener may already have disposed or replaced this stream.
        if (controller.signal.aborted || controller !== this.#eventController) return
        // What a sub-agent asked after the turn ended; no answer reaches it any more.
        for (const event of this.#settleRequests()) this.emit('event', event)
        this.#disconnected = true
        this.emit('disconnected')
      })
  }

  /** The newest model a v1 session ran on; a failed read leaves the model unset. */
  async #lastV1Model(sessionId: string): Promise<string | undefined> {
    try {
      const { data } = await this.#client!.session.messages({
        path: { id: sessionId },
        query: { limit: 20 },
        throwOnError: true,
      })
      if (!Array.isArray(data)) return undefined
      for (const { info } of [...data].reverse()) {
        if (info.role === 'user') return `${info.model.providerID}/${info.model.modelID}`
        if (info.role === 'assistant') return `${info.providerID}/${info.modelID}`
      }
    } catch {
      // The turn still names its own model when the user picks one.
    }
    return undefined
  }

  /**
   * v1 whenever the server still answers it: that is what OpenCode's own
   * clients drive. opencode 1.18.31 also answers v2's health check, but its v2
   * session engine admits a prompt without ever running it ("Session wait is
   * not available yet") and its v2 catalog lists no models, so v2 is only for
   * a server that has dropped v1: one that answers v1's probe with a refusal.
   *
   * A probe only counts as an answer when it is JSON. opencode 2.4.0 serves
   * its web UI at `/session/status` with `200 text/html`, so a bare status code
   * said "v1" for a server that has no v1 left, and the v1 client then parsed
   * the UI's HTML as a providers payload.
   */
  async #detectProtocol(): Promise<OpenCodeProtocol> {
    const headers = this.#authorization ? { authorization: this.#authorization } : {}
    try {
      const v1 = await fetch(new URL('/session/status', this.#baseUrl), {
        headers,
        signal: AbortSignal.timeout(OPENCODE_PROTOCOL_PROBE_TIMEOUT_MS),
      })
      const json = isJsonResponse(v1)
      await v1.body?.cancel()
      if (v1.ok && json) return 'v1'
    } catch {
      // No answer says nothing about v1: a server still loading answers v2's
      // health check long before it, so that check cannot decide here.
      return 'v1'
    }
    try {
      // `/api/health` is 2.x's own probe. opencode 2.4.0 dropped it while keeping
      // the rest of v2, so a readable v2 route is the evidence there: `/api/model`
      // waits for the model catalog to load, which on a cold start outlasts a
      // short probe, so it gets the same budget as the v1 one.
      const health = await fetch(new URL('/api/health', this.#baseUrl), {
        headers,
        signal: AbortSignal.timeout(1500),
      })
      if (health.ok && isJsonResponse(health)) {
        const parsed = HealthSchema.safeParse(await health.json())
        if (parsed.success && parsed.data.healthy) return 'v2'
      } else {
        await health.body?.cancel()
      }
    } catch {
      // Fall through to the route 2.4.0 answers instead.
    }
    try {
      const catalog = await fetch(new URL('/api/model', this.#baseUrl), {
        headers,
        signal: AbortSignal.timeout(OPENCODE_PROTOCOL_PROBE_TIMEOUT_MS),
      })
      const json = isJsonResponse(catalog)
      await catalog.body?.cancel()
      return catalog.ok && json ? 'v2' : 'v1'
    } catch {
      return 'v1'
    }
  }

  async #v2Request(path: string, init: RequestInit = {}): Promise<unknown> {
    const headers = new Headers(init.headers)
    if (this.#authorization) headers.set('authorization', this.#authorization)
    if (init.body !== undefined) headers.set('content-type', 'application/json')
    const response = await fetch(new URL(path, this.#baseUrl), { ...init, headers })
    if (!response.ok) throw await v2RequestError(response)
    if (response.status === 204) return undefined
    return response.json()
  }

  #v2RequestParsed<Result>(
    path: string,
    init: RequestInit,
    result: z.ZodType<Result>,
  ): Promise<Result> {
    return this.#v2Request(path, init).then((value) => result.parse(value))
  }

  async #sendV2Turn(
    text: string,
    turnId: string,
    attachments: string[],
    startState: { aborted: boolean; sent: boolean },
  ): Promise<void> {
    const sessionId = this.#sessionId!
    const model = openCodeV2Model(this.#model, this.#effort)
    if (model) {
      await this.#v2Request(`/api/session/${encodeURIComponent(sessionId)}/model`, {
        method: 'POST',
        body: JSON.stringify({ model }),
      })
    }
    if (startState.aborted || this.#turnId !== turnId) return
    const prompt =
      this.#instructionsPending && this.#instructions
        ? `<system-instructions>\n${this.#instructions}\n</system-instructions>\n\n${text}`
        : text
    startState.sent = true
    await this.#v2Request(`/api/session/${encodeURIComponent(sessionId)}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ text: prompt, ...openCodeV2Files(attachments) }),
    })
    this.#instructionsPending = false
  }

  async #readConnectedProviders(directory: string): Promise<ConnectedProviders> {
    if (this.#protocol === 'v2') {
      // `/config/providers` predates v2 and answers on 2.x servers that still
      // ship it; opencode 2.4.0 replaced it with `/api/provider` and
      // `/api/model`, where the HTML page it now serves would fail the parse.
      return (await this.#readV2ConfigProviders(directory)) ?? this.#readV2Providers(directory)
    }
    const { data } = await this.#newClient(directory).config.providers({ throwOnError: true })
    return ConnectedProvidersSchema.parse(data)
  }

  /**
   * `/config/providers` on a v2 server, or undefined when the server has no
   * such route: 2.4.0 answers it with the web UI's HTML page. Any other
   * failure rejects, because where the route exists, `/api/provider` and
   * `/api/model` return the whole models.dev catalog while they warm up, and
   * falling back on a passing error would offer models no credential reaches.
   */
  async #readV2ConfigProviders(directory: string): Promise<ConnectedProviders | undefined> {
    const headers = this.#authorization ? { authorization: this.#authorization } : {}
    const response = await fetch(
      new URL(`/config/providers?directory=${encodeURIComponent(directory)}`, this.#baseUrl),
      { headers },
    )
    if (response.status === 404 || (response.ok && !isJsonResponse(response))) {
      await response.body?.cancel()
      return undefined
    }
    if (!response.ok) throw await v2RequestError(response)
    return ConnectedProvidersSchema.parse(await response.json())
  }

  /**
   * The same shape `/config/providers` gave, built from v2's own routes: the
   * providers a credential reaches, each with the models it can run. A model
   * OpenCode marks deprecated or disabled is left out, as the older route did.
   *
   * `/api/provider` lists only the providers a credential reaches, while
   * `/api/model` also carries OpenCode's own free tier, which runs without
   * one. A model row is therefore kept even when its provider is not on that
   * list, and the provider's id names it when its display name is unknown.
   */
  /**
   * The v2 catalog, read once per directory and shared by the model list and
   * the variant details: both need the same rows, and polling it twice at once
   * doubled the wait on a cold server.
   *
   * Only a read still running is shared. A settled one is forgotten, so a
   * failed read is tried again and a provider connected later shows on the
   * next listing; a read past its settle budget is not joined either, since a
   * request that never answers would otherwise hold every later listing.
   */
  #v2CatalogReads = new Map<
    string,
    { read: Promise<z.infer<typeof OpenCodeV2ModelsSchema>>; startedAt: number }
  >()

  #readV2ModelRowsOnce(
    directory: string,
    location: string,
  ): Promise<z.infer<typeof OpenCodeV2ModelsSchema>> {
    const existing = this.#v2CatalogReads.get(directory)
    if (existing && Date.now() - existing.startedAt < OPENCODE_CATALOG_SETTLE_TIMEOUT_MS) {
      return existing.read
    }
    const entry = { read: this.#readV2ModelRows(location), startedAt: Date.now() }
    this.#v2CatalogReads.set(directory, entry)
    const forget = () => {
      if (this.#v2CatalogReads.get(directory) === entry) this.#v2CatalogReads.delete(directory)
    }
    entry.read.then(forget, forget)
    return entry.read
  }

  /**
   * `/api/model` fills in stages: bundled providers answer almost at once,
   * while a configured provider such as `commandcode` arrives only after its
   * own package is resolved. Waiting for the first non-empty answer therefore
   * returned a partial catalog, which looked like missing models.
   *
   * So the read keeps polling until the row count stops changing.
   */
  async #readV2ModelRows(location: string): Promise<z.infer<typeof OpenCodeV2ModelsSchema>> {
    const deadline = Date.now() + OPENCODE_CATALOG_SETTLE_TIMEOUT_MS
    let rows = await this.#v2RequestParsed(`/api/model${location}`, {}, OpenCodeV2ModelsSchema)
    let stableFor = 0
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, OPENCODE_CATALOG_POLL_MS))
      const next = await this.#v2RequestParsed(`/api/model${location}`, {}, OpenCodeV2ModelsSchema)
      if (next.data.length === rows.data.length) {
        stableFor += 1
        // Two identical answers in a row mean the catalog has settled.
        if (stableFor >= 2) return next
      } else {
        stableFor = 0
      }
      rows = next
    }
    return rows
  }

  async #readV2Providers(directory: string): Promise<ConnectedProviders> {
    const location = `?location%5Bdirectory%5D=${encodeURIComponent(directory)}`
    const [providers, models] = await Promise.all([
      this.#v2RequestParsed(`/api/provider${location}`, {}, OpenCodeV2ProvidersSchema),
      // The catalog loads after the server starts listening, so a cold server
      // answers with no row at all. Retrying is what the older route did
      // internally by waiting for the same catalog.
      this.#readV2ModelRowsOnce(directory, location),
    ])
    const names = new Map(providers.data.map((provider) => [provider.id, provider.name]))
    const byProvider = new Map<string, Record<string, ConnectedModel>>()
    for (const row of models.data) {
      if (row.status === 'deprecated' || row.enabled === false) continue
      const runnable = byProvider.get(row.providerID) ?? {}
      byProvider.set(row.providerID, runnable)
      const input = row.capabilities?.input
      runnable[row.id] = {
        id: row.id,
        name: row.name,
        ...(row.family === undefined ? {} : { family: row.family }),
        ...(row.status === undefined ? {} : { status: row.status }),
        ...(row.time?.released === undefined
          ? {}
          : { release_date: new Date(row.time.released).toISOString().slice(0, 10) }),
        ...(row.variants === undefined ? {} : { variants: row.variants }),
        ...(row.limit?.context === undefined ? {} : { limit: { context: row.limit.context } }),
        capabilities: {
          ...(row.capabilities?.tools === undefined ? {} : { toolcall: row.capabilities.tools }),
          ...(input === undefined ? {} : { input: { image: input.includes('image') } }),
          ...(row.capabilities?.output === undefined
            ? {}
            : { output: { text: row.capabilities.output.includes('text') } }),
        },
      }
    }
    const connected = [...byProvider.entries()].map(([id, models]) => ({
      id,
      name: names.get(id) ?? id,
      models,
    }))
    return { providers: connected }
  }

  /**
   * The build agent's model and v2's catalog rows, which carry the variants a
   * v2 session accepts. Either may be missing on a cold start; neither decides
   * which models are offered.
   */
  async #readV2ModelDetails(directory: string): Promise<{
    defaultModel: string | undefined
    catalog: Map<string, OpenCodeV2CatalogModel>
  }> {
    const location = `?location%5Bdirectory%5D=${encodeURIComponent(directory)}`
    const [agents, catalog] = await Promise.all([
      this.#v2RequestParsed(`/api/agent${location}`, {}, AgentEnvelopeSchema).catch(() => ({
        data: [],
      })),
      // The same catalog `/api/model` serves for the model list, read here for
      // the variants it carries. It fills in stages, so it needs the same wait;
      // asked once it came back empty and every reasoning effort disappeared.
      this.#readV2ModelRowsOnce(directory, location).catch(() => ({ data: [] })),
    ])
    const agentModel =
      agents.data.find((agent) => agent.id === 'build')?.model ??
      agents.data.find((agent) => agent.mode === 'primary')?.model
    const rows = OpenCodeV2ModelsSchema.safeParse(catalog)
    return {
      defaultModel: agentModel ? `${agentModel.providerID}/${agentModel.id}` : undefined,
      catalog: new Map(
        (rows.success ? rows.data.data : []).map((model) => [
          `${model.providerID}/${model.id}`,
          { id: model.id, providerID: model.providerID, variants: model.variants },
        ]),
      ),
    }
  }

  #onV2Event(event: OpenCodeV2Event, session: string | undefined): void {
    const data = event.data
    if (event.type === 'permission.asked') {
      const permission = PermissionAskedDataSchema.safeParse(data)
      if (!permission.success) return
      this.#onPermission({
        id: permission.data.id,
        permission: permission.data.action ?? '',
        covers: permission.data.resources ?? [],
        sessionId: session ?? this.#sessionId!,
        createdAt: event.created ?? Date.now(),
      })
      return
    }
    if (event.type === 'permission.replied') {
      const permission = PermissionRepliedDataSchema.safeParse(data)
      if (permission.success && this.#pendingApprovals.delete(permission.data.requestID)) {
        const approvalId = permission.data.requestID
        this.emit('event', { type: 'approval.resolved', id: approvalId })
      }
      return
    }
    if (event.type === 'form.created') {
      this.#onForm(event)
      return
    }
    if (event.type === 'form.replied' || event.type === 'form.cancelled') {
      const settled = FormSettledSchema.safeParse(data)
      // Answered here or by another OpenCode client, or its asker was stopped.
      if (settled.success) this.#settleAsked(settled.data.id)
      return
    }
    if (event.type === 'session.execution.interrupted') {
      if (!this.#turnId || (!this.#turnSawActivity && this.#suppressedAbortCount > 0)) {
        if (this.#suppressedAbortCount > 0) this.#suppressedAbortCount -= 1
        return
      }
      this.#finishTurn('interrupted')
      return
    }
    if (
      session === this.#sessionId &&
      event.type !== 'session.execution.succeeded' &&
      event.type !== 'session.execution.failed' &&
      event.type !== 'session.step.failed'
    ) {
      this.#turnSawActivity = true
      this.#suppressedAbortCount = 0
    }
    if (this.#mapper) {
      for (const domainEvent of this.#mapper.translate(event)) this.emit('event', domainEvent)
    }
    if (event.type === 'session.execution.succeeded') this.#finishTurn('completed')
    else if (event.type === 'session.execution.failed' || event.type === 'session.step.failed') {
      this.#failTurn()
    }
  }

  /** Puts a form's questions to the user, and answers OpenCode once there are no more. */
  #onForm(event: OpenCodeV2Event): void {
    const owner = FormOwnerSchema.safeParse(event.data)
    if (!owner.success) return
    const { id, sessionID } = owner.data.form
    const close = (answer: FormAnswer | undefined, reason = FORM_UNANSWERED) =>
      this.#closeForm(id, sessionID, event.location?.directory, answer, reason)
    const created = FormCreatedSchema.safeParse(event.data)
    if (!created.success) {
      void close(undefined, FORM_UNREADABLE).catch(() =>
        this.emit('log', 'OpenCode form could not be declined'),
      )
      return
    }
    let step = 0
    const ask = (form: OpenCodeForm): void => {
      step += 1
      let open = form
      this.#askQuestion(step === 1 ? id : `${id}:${step}`, open.questions(), {
        sessionId: sessionID,
        asked: id,
        answer: async (answers) => {
          const next = open.after(answers)
          if (next.questions().length > 0) ask(next)
          else await close(next.answer())
        },
        refused: (reason) => {
          open = new OpenCodeForm(created.data.form)
          return open.questions(reason)
        },
      })
    }
    ask(new OpenCodeForm(created.data.form))
  }

  /** Sends a form's answer, or cancels it with a reason that its asker reads. */
  async #closeForm(
    id: string,
    session: string,
    directory: string | undefined,
    answer: FormAnswer | undefined,
    reason: string,
  ): Promise<void> {
    const path = `/api/session/${encodeURIComponent(session)}/form/${encodeURIComponent(id)}`
    // A form without a session is found through its folder.
    const headers =
      session === GLOBAL_FORM_SESSION
        ? { 'x-opencode-directory': encodeURIComponent(directory ?? this.#workspacePath) }
        : {}
    await (answer
      ? this.#v2Request(`${path}/reply`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ answer }),
        })
      : this.#v2Request(`${path}?message=${encodeURIComponent(reason)}`, {
          method: 'DELETE',
          headers,
        }))
  }

  /** Answers a permission request by the chat's access level, or puts it to the user. */
  #onPermission(asked: AskedPermission): void {
    const request = permissionRequest(asked)
    const allowed =
      !this.#unprovenSessions.has(asked.sessionId) &&
      (this.#approval === 'full' || (this.#approval === 'auto' && this.#staysInProject(asked)))
    this.#pendingApprovals.set(asked.id, {
      request,
      surfaced: !allowed,
      sessionId: asked.sessionId,
    })
    // A persistent engine grant would bypass a later switch back to Ask.
    if (allowed) this.respondToApproval(asked.id, 'approve')
    else this.emit('event', { type: 'approval.requested', request })
  }

  /**
   * Auto-approve promises edits of project files without a question. An edit or a read passes
   * only when every file it names lies in the chat's folder. The rest is asked: a command, a
   * folder outside the project, the git directory (a hook in it runs a command later), and
   * whatever else the user's own OpenCode config asks for.
   */
  #staysInProject({ permission, covers, files = [] }: AskedPermission): boolean {
    if (toolKind(permission) !== 'file_change' && permission !== 'read') return false
    const named = [...files, ...covers]
    return named.length > 0 && named.every((file) => insideWorkspace(file, this.#workspacePath))
  }

  /** Notes the session of a sub-agent when OpenCode says that one of this chat started it. */
  #noteChildSession(event: OpenCodeWireEvent): void {
    if (event.type !== 'session.created' && event.type !== 'session.updated') return
    if ('data' in event) {
      const created = V2SessionCreatedSchema.safeParse(event.data)
      if (created.success) this.#noteChild(created.data.sessionID, created.data.parentID)
      return
    }
    const updated = SessionInfoSchema.safeParse(event.properties)
    if (updated.success) this.#noteChild(updated.data.info.id, updated.data.info.parentID)
  }

  #noteChild(id: string, parentID: string | undefined): void {
    if (parentID !== undefined && this.#isOwnSession(parentID)) this.#childSessions.add(id)
  }

  #isOwnSession(id: string): boolean {
    return id === this.#sessionId || this.#childSessions.has(id)
  }

  /**
   * A sub-agent that is continued after its chat was resumed sends no `session.created`, so
   * the server is asked whose session it is before what it asks for is dropped. When that
   * cannot be learned, the chat shows the request: nobody else can answer it, since the server
   * works for this chat alone.
   */
  #holdRequest(from: string, event: OpenCodeV2Event): void {
    const held = this.#heldRequests.get(from)
    if (held) {
      held.push(event)
      return
    }
    if (!asksSomething(event) || this.#otherSessions.has(from)) return
    const requests = [event]
    this.#heldRequests.set(from, requests)
    const signal = this.#eventController!.signal
    void this.#findOwnerAgain(from, signal).then((own) => {
      if (signal.aborted) return
      // Before they are handled, so that nothing that arrives from here on is held as well.
      this.#heldRequests.delete(from)
      if (own === false) {
        this.#otherSessions.add(from)
        return
      }
      if (own === undefined) {
        this.#unprovenSessions.add(from)
        this.emit('log', 'OpenCode session lookup failed')
      }
      if (this.#streamFailure) return
      for (const request of requests) this.#onSubagentRequest(from, request)
    })
  }

  /** What a sub-agent asks, an answer to it, or the end of its work, which withdraws it. */
  #onSubagentRequest(from: string, event: OpenCodeV2Event): void {
    if (V2_EXECUTION_ENDS.has(event.type)) this.#withdrawRequests(from)
    else this.#onV2Event(event, from)
  }

  /** Whether a session belongs to this chat; undefined when the server never said. */
  async #findOwnerAgain(session: string, signal: AbortSignal): Promise<boolean | undefined> {
    for (const wait of [0, ...OWNER_LOOKUP_PAUSES_MS]) {
      try {
        if (wait > 0) await pause(wait, undefined, { signal })
        return await this.#findOwner(session, signal)
      } catch {
        if (signal.aborted) return undefined
      }
    }
    return undefined
  }

  /** Follows a session to the one that started it, until it is this chat's or has no parent. */
  async #findOwner(session: string, signal: AbortSignal): Promise<boolean> {
    const line: string[] = []
    let id: string | undefined = session
    while (id !== undefined && !line.includes(id)) {
      if (this.#isOwnSession(id)) {
        for (const child of line) this.#childSessions.add(child)
        return true
      }
      line.push(id)
      const { data }: z.infer<typeof SessionEnvelopeSchema> = await this.#v2RequestParsed(
        `/api/session/${encodeURIComponent(id)}`,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(OWNER_LOOKUP_TIMEOUT_MS)]) },
        SessionEnvelopeSchema,
      )
      id = data.parentID
    }
    return false
  }

  #onEvent(event: OpenCodeWireEvent): void {
    this.#noteChildSession(event)
    // Read once: every event passes here, and each read parses the event's fields again.
    const from = sessionId(event)
    // A sub-agent works in a session of its own. What it does stays out of this chat, but what
    // it asks waits for an answer without a limit, and the chat's turn waits for it.
    const asks = /^(?:permission|question|form)\./.test(event.type)
    // OpenCode names no session for what an MCP server asks; the server is this chat's alone.
    if (from !== undefined && from !== this.#sessionId && from !== GLOBAL_FORM_SESSION) {
      const ends = 'data' in event && V2_EXECUTION_ENDS.has(event.type)
      if (!asks && !ends) return
      // The server may know by now what it could not say for an earlier request.
      if ('data' in event && asksSomething(event)) this.#unprovenSessions.delete(from)
      const known = this.#childSessions.has(from) || this.#unprovenSessions.has(from)
      if (!known || this.#heldRequests.has(from)) {
        if ('data' in event) this.#holdRequest(from, event)
        return
      }
      if ('data' in event) {
        this.#onSubagentRequest(from, event)
        return
      }
    }
    if ('data' in event) {
      this.#onV2Event(event, from)
      return
    }
    if (event.type === 'permission.updated') {
      const { id, type, pattern, title, metadata, time, sessionID } = event.properties
      this.#onPermission({
        id,
        sessionId: sessionID,
        permission: type,
        covers: pattern === undefined ? [] : [pattern].flat(),
        shown: title,
        files: filesNamed(metadata),
        createdAt: time.created,
      })
      return
    }
    if (event.type === 'permission.asked') {
      const asked = V1PermissionAskedSchema.safeParse(event.properties)
      if (!asked.success) return
      const { id, permission, patterns = [], metadata = {} } = asked.data
      const files = filesNamed(metadata)
      const command = metadata['command']
      const shown = typeof command === 'string' ? command : files[0]
      this.#onPermission({
        id,
        sessionId: from ?? this.#sessionId!,
        permission,
        covers: patterns,
        ...(shown ? { shown } : {}),
        files,
        createdAt: Date.now(),
      })
      return
    }
    if (event.type === 'permission.replied') {
      const replied = V1PermissionRepliedSchema.safeParse(event.properties)
      if (!replied.success) return
      const id = 'requestID' in replied.data ? replied.data.requestID : replied.data.permissionID
      // Answered here or by another OpenCode client; either way nothing waits any more.
      if (!this.#replyingApprovals.has(id) && this.#pendingApprovals.delete(id))
        this.emit('event', { type: 'approval.resolved', id })
      return
    }
    if (event.type === 'question.asked') {
      const asked = QuestionAskedSchema.safeParse(event.properties)
      if (!asked.success || !this.#turnId) return
      const { id, questions } = asked.data
      this.#askQuestion(
        id,
        questions.map((question, index): UserInputQuestion => ({
          id: String(index),
          header: question.header?.trim() || 'Question',
          question: question.question.trim() || question.header?.trim() || 'Question',
          allowOther: question.custom !== false,
          secret: false,
          options:
            question.options.length > 0
              ? question.options.map((option) => ({
                  label: option.label.trim() || 'Option',
                  description: option.description?.trim() || option.label.trim() || 'Option',
                }))
              : null,
          ...(question.multiple ? { multiSelect: true } : {}),
        })),
        {
          sessionId: from ?? this.#sessionId!,
          asked: id,
          answer: async (answers) => {
            const directory = encodeURIComponent(this.#workspacePath)
            await this.#v2Request(
              `/question/${encodeURIComponent(id)}/reply?directory=${directory}`,
              {
                method: 'POST',
                body: JSON.stringify({
                  answers: questions.map((_, index) => answers[String(index)] ?? []),
                }),
              },
            )
          },
        },
      )
      return
    }
    if (event.type === 'question.replied' || event.type === 'question.rejected') {
      const settled = QuestionSettledSchema.safeParse(event.properties)
      // Answered here or by another OpenCode client; either way nothing waits any more.
      if (settled.success) this.#settleAsked(settled.data.requestID)
      return
    }
    if (event.type === 'session.error') {
      const failure = SessionErrorSchema.safeParse(event.properties)
      const error = failure.success ? failure.data.error : undefined
      // Stopping a turn from another OpenCode client aborts it; it did not fail.
      if (error?.name === 'MessageAbortedError') {
        if (!this.#turnId || (!this.#turnSawActivity && this.#suppressedAbortCount > 0)) {
          if (this.#suppressedAbortCount > 0) this.#suppressedAbortCount -= 1
          return
        }
        this.#finishTurn('interrupted')
      } else if (error?.name === 'ContextOverflowError') {
        this.#turnSawActivity = true
        this.#overflow = { reply: this.#lastReply, reason: error.data?.message }
      } else this.#failTurn(undefined, error?.data?.message)
      return
    }
    if (
      event.type === 'session.idle' ||
      (event.type === 'session.status' && event.properties.status.type === 'idle')
    ) {
      // One completion emits BOTH `session.status idle` and `session.idle`
      // (captured ~1ms apart against the real server). The next turn starts
      // synchronously inside the first one's turn.completed, so the duplicate
      // arrives for a brand-new turn the server has not even seen — finishing
      // it here would report an empty successful turn and stall the caller.
      // Only an idle for a turn with observed session activity may finish it.
      if (!this.#turnSawActivity) return
      if (this.#overflow) this.#failTurn(undefined, this.#overflow.reason)
      else this.#finishTurn('completed')
      return
    }
    if (this.#isRetiredV1Message(event)) return
    if (from === this.#sessionId) {
      this.#turnSawActivity = true
      this.#suppressedAbortCount = 0
    }
    if (event.type === 'message.updated' && event.properties.info.role === 'assistant') {
      this.#lastReply = event.properties.info.id
      // The refused reply is written once more as it is closed; only a new one goes on.
      if (this.#overflow && this.#overflow.reply !== this.#lastReply) this.#overflow = undefined
    }
    if (!this.#mapper) return
    for (const domainEvent of this.#mapper.translate(event)) this.emit('event', domainEvent)
  }

  /**
   * Returns true if a v1 message/part event belongs to a message from a turn
   * that already ended (e.g., an aborted turn whose final updates arrived after
   * a replacement turn opened). Otherwise records the message id on the live turn.
   */
  #isRetiredV1Message(event: Exclude<OpenCodeWireEvent, OpenCodeV2Event>): boolean {
    if (event.type === 'message.updated') {
      const info = event.properties.info
      if (this.#retiredMessages.has(info.id)) return true
      if (info.role === 'assistant' && info.parentID && this.#retiredMessages.has(info.parentID)) {
        this.#retiredMessages.add(info.id)
        return true
      }
      if (this.#turnId) this.#turnMessages.add(info.id)
      return false
    }
    if (event.type === 'message.part.updated') {
      const messageId = event.properties.part.messageID
      if (this.#retiredMessages.has(messageId)) return true
      if (this.#turnId) this.#turnMessages.add(messageId)
      return false
    }
    if (event.type === 'message.part.delta') {
      const messageId = event.properties.messageID
      if (this.#retiredMessages.has(messageId)) return true
      if (this.#turnId) this.#turnMessages.add(messageId)
      return false
    }
    return false
  }

  #retireTurnMessages(): void {
    for (const id of this.#turnMessages) this.#retiredMessages.add(id)
    if (this.#lastReply) this.#retiredMessages.add(this.#lastReply)
    this.#turnMessages.clear()
  }

  /**
   * Closes what a sub-agent still asked when its work ended. A 2.x server forgets the request of
   * a stopped sub-agent without a word, and refuses an answer to it.
   */
  #withdrawRequests(session: string): void {
    for (const [id, { sessionId }] of this.#pendingApprovals) {
      if (sessionId !== session) continue
      this.#pendingApprovals.delete(id)
      this.emit('event', { type: 'approval.resolved', id })
    }
    for (const [id, { sessionId }] of this.#pendingQuestions) {
      if (sessionId === session) this.#settleQuestion(id)
    }
  }

  #finishTurn(status: 'completed' | 'interrupted', expectedTurnId?: string): boolean {
    if (expectedTurnId !== undefined && this.#turnId !== expectedTurnId) return false
    if (!this.#turnId) return false
    const turnId = this.#turnId
    const finishEvents = [
      ...(this.#mapper?.finish('completed', status === 'completed' ? 'completed' : 'failed') ?? []),
      ...this.#settleRequests(),
    ]
    // Live-turn state clears before any emit: the orchestrator reacts to
    // `turn.completed` synchronously inside the emit (the design flow sends
    // the next phase prompt right there), and that sendTurn must not be
    // refused as "a turn is already running" (#373).
    this.#retireTurnMessages()
    this.#turnId = undefined
    this.#mapper = undefined
    for (const event of finishEvents) this.emit('event', event)
    this.emit('event', { type: 'turn.completed', turnId, status })
    this.#reannounceRequests(status)
    return true
  }

  /**
   * Closes what the ending turn still asks. A 2.x sub-agent works in the background, also after
   * a Stop, so what it asks stays open until the sub-agent stops or its server is gone.
   */
  #settleRequests(): DomainEvent[] {
    const settled: DomainEvent[] = []
    const background = this.#protocol === 'v2' && !this.#streamFailure
    for (const [id, { sessionId }] of this.#pendingApprovals) {
      if (background && sessionId !== this.#sessionId) continue
      this.#pendingApprovals.delete(id)
      settled.push({ type: 'approval.resolved', id })
    }
    for (const [id, { sessionId }] of this.#pendingQuestions) {
      if (background && sessionId !== this.#sessionId) continue
      this.#pendingQuestions.delete(id)
      settled.push({ type: 'user_input.resolved', id })
    }
    return settled
  }

  /**
   * Clients drop a chat's open approvals when its turn ends. A sub-agent still waits for its
   * own, so they are closed and asked again under the same id. A pair, because a client
   * appends a repeated request. A question outlives a completed turn in every client, and
   * asking again would lose what the user picked or typed, so it follows the others alone.
   */
  #reannounceRequests(status: 'completed' | 'interrupted' | 'failed'): void {
    for (const [id, pending] of this.#pendingApprovals) {
      if (!pending.surfaced) continue
      this.emit('event', { type: 'approval.resolved', id })
      // Answered just now: asked again only if that answer does not arrive.
      if (this.#replyingApprovals.has(id)) pending.surfaced = false
      else this.emit('event', { type: 'approval.requested', request: pending.request })
    }
    if (status === 'completed') return
    for (const [id, { request }] of this.#pendingQuestions) {
      this.emit('event', { type: 'user_input.resolved', id })
      this.emit('event', { type: 'user_input.requested', request })
    }
  }

  /** When `turnId` is given, no-op unless it is still the live turn — a late
   *  rejection from a finished turn must not fail whatever runs now. */
  #failTurn(turnId?: string, reason?: string): void {
    if (turnId !== undefined && this.#turnId !== turnId) return
    if (!this.#turnId || !this.#threadId) return
    const failedTurnId = this.#turnId
    const threadId = this.#threadId
    const finishEvents = [...(this.#mapper?.finish('failed') ?? []), ...this.#settleRequests()]
    // Same ordering as #finishTurn: listeners may start the next turn inside
    // these emits, so the live-turn state must already be gone.
    this.#retireTurnMessages()
    this.#turnId = undefined
    this.#mapper = undefined
    for (const event of finishEvents) this.emit('event', event)
    this.emit('log', 'OpenCode request failed')
    this.emit('event', {
      type: 'thread.error',
      threadId,
      message: reason ? `The OpenCode request failed: ${reason}` : 'The OpenCode request failed.',
    })
    this.emit('event', { type: 'turn.completed', turnId: failedTurnId, status: 'failed' })
    this.#reannounceRequests('failed')
  }

  #validateApproval(approval: ApprovalMode | undefined): void {
    if (approval === 'auto-review') {
      throw new Error('OpenCode does not support automatic approval review')
    }
  }
}

function parseModel(
  value: string | undefined,
): { providerID: string; modelID: string } | undefined {
  if (!value) return undefined
  const slash = value.indexOf('/')
  if (slash < 1 || slash === value.length - 1) throw new Error('OpenCode models use provider/model')
  return { providerID: value.slice(0, slash), modelID: value.slice(slash + 1) }
}

/** The files a request's details name: the one of an edit, and each one a patch changes. */
function filesNamed(metadata: Record<string, unknown>): string[] {
  const patched = PatchedFilesSchema.safeParse(metadata['files'])
  return [
    metadata['filepath'],
    metadata['filePath'],
    metadata['path'],
    ...(patched.success ? patched.data.flatMap((file) => [file.filePath, file.movePath]) : []),
  ].filter((file): file is string => typeof file === 'string' && file !== '')
}

/**
 * What the card asks. Only an edit reads as a change to a file: a folder outside the project
 * or a page from the web shown as an edited file hid what the user was agreeing to.
 */
function permissionRequest(asked: AskedPermission): ApprovalRequest {
  const { id, permission, createdAt } = asked
  const covers = asked.covers.join(', ')
  const kind = toolKind(permission)
  if (kind === 'command') {
    return { id, kind, command: asked.shown || asked.covers.join(' ') || permission, createdAt }
  }
  if (kind === 'file_change')
    return { id, kind, path: asked.shown || covers || permission, createdAt }
  if (permission === 'external_directory') {
    return { id, kind: 'permissions', path: covers || asked.shown || permission, createdAt }
  }
  const reason =
    permission === 'doom_loop'
      ? `Run the same step again: ${covers || 'the last one'}`
      : permission === 'read'
        ? `Read\n${JSON.stringify({ file_path: covers || asked.shown || '' })}`
        : // A tool's name with its input under it, which the card reads like the call's own row.
          `${permission || 'tool'}\n${JSON.stringify({ query: covers || asked.shown || '' })}`
  return { id, kind: 'permissions', reason, createdAt }
}

function openCodeThread(session: OpenCodeV2Session, workspacePath: string): Thread {
  return {
    id: `opencode-${session.id}`,
    provider: 'opencode',
    workspacePath,
    title: session.title || 'OpenCode session',
    createdAt: session.time?.created ?? Date.now(),
  }
}

function openCodeV2Model(
  value: string | undefined,
  effort: string | undefined,
): { id: string; providerID: string; variant?: string } | undefined {
  const model = parseModel(value)
  if (!model) return undefined
  const variant = effort && effort !== OPENCODE_DEFAULT_VARIANT ? effort : undefined
  return {
    id: model.modelID,
    providerID: model.providerID,
    ...(variant ? { variant: variant } : {}),
  }
}

async function launchOpenCodeServer(
  config: Record<string, JsonRpcValue>,
  spawn: Spawn = spawnCli,
  /** opencode.exe itself where npm installed it, so its pid is the server's and cleanup reaches it. */
  command = 'opencode',
  /** Aborted when the adapter is disposed: the serve is stopped before it prints its URL. */
  signal?: AbortSignal,
): Promise<{
  url: string
  authorization: string
  close(): Promise<void>
}> {
  // OpenCode v2 currently fixes the Basic-auth username to `opencode`; only
  // the password is configurable on the wire.
  const username = 'opencode'
  const password = randomUUID()
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  if (signal?.aborted) throw new Error('OpenCode stopped while it was starting.')
  return new Promise((resolve, reject) => {
    const child = spawn(command, ['serve', '--hostname=127.0.0.1', '--port=0'], {
      env: {
        OPENCODE_SERVER_USERNAME: username,
        OPENCODE_SERVER_PASSWORD: password,
        // opencode 2.4.0 reads only this one: with `OPENCODE_SERVER_PASSWORD`
        // alone every v2 route answered 401, which looked like a wrong password
        // rather than a renamed variable. Both are set so 1.18.x keeps working.
        OPENCODE_PASSWORD: password,
        ...(Object.keys(config).length > 0
          ? {
              OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
            }
          : {}),
      },
    })
    let output = ''
    let settled = false
    const stop = () => finish(new Error('OpenCode stopped while it was starting.'))
    const finish = (error?: Error, url?: string) => {
      if (settled) return
      settled = true
      limit.end()
      signal?.removeEventListener('abort', stop)
      if (error || !url) {
        void killTree(child).then(
          () => reject(error ?? new Error('OpenCode server did not publish a URL')),
          reject,
        )
        return
      }
      resolve({ url, authorization, close: () => killTree(child) })
    }
    const limit = patience(OPENCODE_SERVER_START_TIMEOUT_MS, () =>
      finish(new Error('OpenCode server did not start')),
    )
    signal?.addEventListener('abort', stop, { once: true })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      output = `${output}${chunk}`.slice(-4096)
      const match = output.match(/(?:opencode\s+)?server listening on\s+(https?:\/\/[^\s]+)/i)
      if (match?.[1]) finish(undefined, match[1])
    })
    // Drain stderr without copying it into an exception: startup diagnostics
    // can include auth details, and the actionable error is the safe one above.
    child.stderr.on('data', () => undefined)
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (!settled) finish(new Error(`OpenCode server exited with code ${code ?? 'unknown'}`))
    })
  })
}

const OpenCodeV1EventSchema = z.object({
  type: z.string(),
  properties: z.record(z.string(), JsonRpcValueSchema),
})

async function readOpenCodeSse(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: OpenCodeWireEvent) => void,
  signal: AbortSignal,
  protocol: OpenCodeProtocol,
): Promise<void> {
  for await (const data of readSseData(stream)) {
    if (signal.aborted) return
    if (!data) continue
    try {
      const value: unknown = JSON.parse(data)
      if (protocol === 'v2') {
        const parsed = OpenCodeV2EventSchema.safeParse(value)
        if (parsed.success) onEvent(parsed.data)
      } else {
        const parsed = OpenCodeV1EventSchema.safeParse(value)
        // SAFETY: The SDK also validates only JSON. Check the common envelope
        // first; the mapper consumes the captured event variants, and the
        // surrounding catch discards malformed variant-specific payloads.
        if (parsed.success) onEvent(parsed.data as Event)
      }
    } catch {
      // A malformed event does not invalidate the following durable event.
    }
  }
}

/** Whether a 2.x session waits for an answer to this event. */
function asksSomething(event: OpenCodeV2Event): boolean {
  return event.type === 'permission.asked' || event.type === 'form.created'
}

function sessionId(event: OpenCodeWireEvent): string | undefined {
  if ('data' in event) {
    const data = SessionDataSchema.safeParse(event.data)
    return data.success ? (data.data.sessionID ?? data.data.form?.sessionID) : undefined
  }
  const properties = LegacySessionPropertiesSchema.safeParse(event.properties)
  return properties.success
    ? (properties.data.sessionID ??
        properties.data.part?.sessionID ??
        properties.data.info?.sessionID)
    : undefined
}
