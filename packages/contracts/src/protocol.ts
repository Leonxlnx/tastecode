import { z } from 'zod'
import { AppCommandSchema, AppResultSchema } from './app-control.js'
import { FleetActionSchema, FleetAnswerSchema, FleetStateSchema } from './fleet.js'
import { ChatImportJobSchema, ChatImportScanSchema } from './chat-import.js'
import { ComputerUseStatusSchema } from './computer.js'
import { OwnBrowserStatusSchema } from './own-browser.js'
import {
  ModelConnectionListSchema,
  ModelConnectionModelsSchema,
  ModelConnectionSchema,
} from './connections.js'
import {
  AccountIdSchema,
  AccountSchema,
  AgentNoteSettingsSchema,
  ApprovalDecisionSchema,
  ApprovalModeSchema,
  BackgroundModelPreferenceSchema,
  BackgroundModelSettingsSchema,
  CustomHarnessSchema,
  CustomHarnessVerificationSchema,
  DetectedAccountHomeSchema,
  DomainEventSchema,
  ItemSchema,
  ModelSchema,
  ProviderAccountHomeSchema,
  ProviderAccountSchema,
  ProviderContextSettingsSchema,
  ProviderIdSchema,
  ProviderSetupSchema,
  ProviderStatusSchema,
  ProviderUpdateSchema,
  SubagentAccountsSchema,
  SubagentSchema,
  SubagentSettingsSchema,
  UsageSchema,
} from './domain.js'
import {
  PhonePushSchema,
  PhoneAccessStatusSchema,
  PhonePairingSchema,
  ProjectBrowseResultSchema,
} from './phone.js'
import { MemoriesSchema, MemorySchema } from './memories.js'
import { SavedPromptSchema } from './saved-prompts.js'
import { ScheduleSchema, ScheduleSetupSchema } from './schedules.js'
import {
  CheckoutPullRequestResultSchema,
  GitHubRepositoryNameSchema,
  PullRequestActionResultSchema,
  PullRequestActionSchema,
  PullRequestCreateResultSchema,
  PullRequestCreateSchema,
  PullRequestDetailSchema,
  PullRequestFilesResultSchema,
  PullRequestImageSchema,
  PullRequestImageUrlSchema,
  PullRequestListResultSchema,
  PullRequestMetadataOptionsSchema,
} from './pull-requests.js'
import {
  RUN_GROUP_MAX_RUNS,
  RUN_GROUP_PROMPT_MAX,
  RunGroupFolderSchema,
  RunGroupRunSetupSchema,
  RunGroupSchema,
} from './run-groups.js'
import {
  SimulatorActionInputSchema,
  SimulatorDetailSchema,
  SimulatorDeviceIdSchema,
  SimulatorDeviceSchema,
  SimulatorHubAccessSchema,
  SimulatorNewOptionsSchema,
  SimulatorOpenedEventSchema,
  SimulatorPlatformSchema,
  SimulatorSessionSchema,
  SimulatorStateSchema,
} from './simulator.js'
import { themeChannels, themeMethods } from './themes.js'

/**
 * The wire protocol between the desktop renderer, web client, and local core
 * server.
 *
 * Two shapes only:
 *   request/response — client asks, server answers
 *   push             — server tells, unprompted
 *
 * Every payload is validated at the transport boundary in both directions. That
 * validation is what keeps three client surfaces from silently drifting apart.
 */

export const PROTOCOL_VERSION = 2

/** Bumped whenever a client and server can no longer understand each other. */
export const ErrorCode = {
  BAD_REQUEST: 'bad_request',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
  STALE_SNAPSHOT: 'stale_snapshot',
  INTERNAL: 'internal',
} as const
export const ErrorCodeSchema = z.enum([
  ErrorCode.BAD_REQUEST,
  ErrorCode.FORBIDDEN,
  ErrorCode.NOT_FOUND,
  ErrorCode.PROVIDER_UNAVAILABLE,
  ErrorCode.STALE_SNAPSHOT,
  ErrorCode.INTERNAL,
])
export type ErrorCode = z.infer<typeof ErrorCodeSchema>

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export const RequestSchema = z.object({
  id: z.string(),
  method: z.string(),
  params: z.unknown(),
  /**
   * Names what is asked for across connections: a client whose line went before the answer came
   * sends the request again with the same words here, and the server does it once and answers
   * both. Absent: every request is one of its own.
   */
  once: z.string().min(1).max(256).optional(),
})
export type Request = z.infer<typeof RequestSchema>

export const QueuedTurnSchema = z.object({
  id: z.string(),
  text: z.string(),
  attachments: z.array(z.string()),
  createdAt: z.number(),
  /** It goes as a plan turn (`thread.sendTurn` with `plan`). Absent: an ordinary one. */
  plan: z.boolean().optional(),
})
export type QueuedTurn = z.infer<typeof QueuedTurnSchema>

/**
 * What a background task is: a shell command, a watch that wakes the agent, a workflow (a script
 * that starts agents), an agent of its own, or a tool call that went to the background.
 */
export const BackgroundTaskKindSchema = z.enum(['command', 'monitor', 'workflow', 'agent', 'tool'])
export type BackgroundTaskKind = z.infer<typeof BackgroundTaskKindSchema>

/**
 * Work a chat's agent started in the background that still runs after its turn: a shell
 * command such as a local server, a monitor. A background helper (sub-agent) is not one: it
 * shows as the helper of its call. `id` is the agent's own id for the task.
 */
export const BackgroundTaskSchema = z.object({
  threadId: z.string().min(1),
  id: z.string().min(1).max(200),
  description: z.string().max(2000),
  /** When the server first heard of it. */
  startedAt: z.number(),
  /** What it is, where its agent said. Absent: nobody did, and a client says no more than that. */
  kind: BackgroundTaskKindSchema.optional(),
  /** The command line it runs, where `description` is the agent's own words for it. */
  command: z.string().min(1).max(2000).optional(),
  /** The chat's item that started it; for a workflow, the one that carries its snapshot. */
  itemId: z.string().min(1).max(300).optional(),
})
export type BackgroundTask = z.infer<typeof BackgroundTaskSchema>

/** How a background task ended: by itself and well, on an error, or because it was stopped. */
export const BackgroundTaskOutcomeSchema = z.enum(['done', 'failed', 'stopped'])
export type BackgroundTaskOutcome = z.infer<typeof BackgroundTaskOutcomeSchema>

/** The most an ended task carries of what it printed, in characters. */
export const BACKGROUND_TASK_OUTPUT_MAX = 2000

/**
 * A background task that ended, with what its agent told of the end. `how`, `exitCode` and
 * `output` are absent where nobody said: the task ended, and a client says no more than that.
 */
export const EndedBackgroundTaskSchema = BackgroundTaskSchema.extend({
  endedAt: z.number(),
  how: BackgroundTaskOutcomeSchema.optional(),
  exitCode: z.number().int().optional(),
  /** The last lines it printed. */
  output: z.string().max(BACKGROUND_TASK_OUTPUT_MAX).optional(),
})
export type EndedBackgroundTask = z.infer<typeof EndedBackgroundTaskSchema>

/** The longest a chat may be told to wait for an answer before its agent goes on. */
export const QUESTION_WAIT_MAX_MINUTES = 60

/** What becomes of the questions a chat's agent asks the person. */
export const QuestionSettingsSchema = z.object({
  /** Off: the agent is told to decide for itself, and the person never sees the question. */
  ask: z.boolean(),
  /**
   * How long a question may stand unanswered before the server tells the agent to decide for
   * itself and go on. Null: it waits for as long as it takes. Only questions: a request for
   * permission always waits for the person.
   */
  waitMinutes: z.number().int().min(1).max(QUESTION_WAIT_MAX_MINUTES).nullable(),
})
export type QuestionSettings = z.infer<typeof QuestionSettingsSchema>

/**
 * A chat's setup: what its next turn runs with. The server keeps it so every
 * client shows the same choice, and pushes `thread.settings` when one client
 * changes it. Absent fields mean the source's default.
 */
export const ThreadSettingsSchema = z.object({
  model: z.string().optional(),
  effort: z.string().min(1).optional(),
  serviceTier: z.string().min(1).optional(),
  approval: ApprovalModeSchema.optional(),
  /** Absent: the agent asks, and a question waits for as long as it takes. */
  questions: QuestionSettingsSchema.optional(),
  /**
   * Another account of its agent the user picked while a turn ran: the chat moves there once
   * that turn has ended, before its next message (`thread.changeProvider` with `when`).
   */
  nextAccountId: AccountIdSchema.optional(),
})
export type ThreadSettings = z.infer<typeof ThreadSettingsSchema>

export const PanicStopSessionResultSchema = z.discriminatedUnion('status', [
  z.object({ threadId: z.string(), status: z.literal('interrupted') }),
  z.object({ threadId: z.string(), status: z.literal('failed'), error: z.string().min(1) }),
])
export type PanicStopSessionResult = z.infer<typeof PanicStopSessionResultSchema>

export const PanicStopResultSchema = z.object({
  sessions: z.array(PanicStopSessionResultSchema),
})
export type PanicStopResult = z.infer<typeof PanicStopResultSchema>

export const TerminalIdSchema = z.string().min(1)
export type TerminalId = z.infer<typeof TerminalIdSchema>

export const TerminalSizeSchema = z.object({
  columns: z.number().int().min(1).max(1_000),
  rows: z.number().int().min(1).max(1_000),
})
export type TerminalSize = z.infer<typeof TerminalSizeSchema>

const TerminalScopeSchema = z.object({
  projectPath: z.string().min(1),
  threadId: z.string().min(1).optional(),
})
const TerminalStatusSchema = z.object({
  status: z.enum(['running', 'exited', 'unknown']),
  output: z.string(),
  outputOffset: z.number().int().nonnegative(),
  exitCode: z.number().int().nullable(),
})

export const ResponseSchema = z.union([
  z.object({ id: z.string(), result: z.unknown() }),
  z.object({
    id: z.string(),
    error: z.object({
      code: ErrorCodeSchema,
      message: z.string(),
      /** Shown to the user verbatim when present, so keep it human-readable. */
      detail: z.string().optional(),
    }),
  }),
])
export type Response = z.infer<typeof ResponseSchema>

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
)

const HttpUrlSchema = z
  .url()
  .refine((value) => /^https?:\/\//i.test(value), 'expected an HTTP or HTTPS URL')

/** Scheme, host and port and nothing else: a path or a query can carry a key. */
const HttpOriginSchema = HttpUrlSchema.refine(
  (value) => URL.canParse(value) && new URL(value).origin === value,
  'expected only scheme, host and port',
)

const LoopbackPreviewUrlSchema = z.url().refine((value) => {
  const url = new URL(value)
  return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== ''
}, 'expected an HTTP URL on 127.0.0.1 with an explicit port')

export const PreviewViewportSchema = z.object({
  width: z.number().int().min(320).max(3_840),
  height: z.number().int().min(240).max(2_160),
})
export type PreviewViewport = z.infer<typeof PreviewViewportSchema>

export const PreviewInteractiveTargetViolationSchema = z
  .object({
    selector: z.string().min(1).max(512),
    label: z.string().max(200),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
    /** An ancestor's overflow hides part of the target. */
    partiallyClipped: z.boolean().optional(),
  })
  .refine(({ width, height }) => width < 44 || height < 44, {
    message: 'interactive target violations must be smaller than 44 CSS px',
  })
export type PreviewInteractiveTargetViolation = z.infer<
  typeof PreviewInteractiveTargetViolationSchema
>

export const PreviewDomAuditSchema = z.object({
  h1Count: z.number().int().nonnegative().max(10_000),
  interactiveTargetViolations: z.array(PreviewInteractiveTargetViolationSchema).max(200),
  /**
   * `partial` when the bounded DOM walk stopped early or content may sit in closed
   * shadow roots; counts are then lower bounds.
   */
  coverage: z.enum(['complete', 'partial']).optional(),
})
export type PreviewDomAudit = z.infer<typeof PreviewDomAuditSchema>

export const PreviewScreenshotSchema = PreviewViewportSchema.extend({
  path: z.string().min(1),
  domAudit: PreviewDomAuditSchema.optional(),
  /** Full document height; larger than `capturedHeight` when the bitmap cap cut the page. */
  documentHeight: z.number().int().positive().optional(),
  capturedHeight: z.number().int().positive().optional(),
})
export type PreviewScreenshot = z.infer<typeof PreviewScreenshotSchema>

export const PreviewCaptureRequestSchema = z.object({
  requestId: z.string().uuid(),
  url: LoopbackPreviewUrlSchema,
  viewports: z.array(PreviewViewportSchema).min(1).max(4),
  /** The chat whose Design run asked for it; a window shows the preview with that chat only. */
  threadId: z.string().min(1).optional(),
})
export type PreviewCaptureRequest = z.infer<typeof PreviewCaptureRequestSchema>

export const PreviewCaptureResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('completed'),
    requestId: z.string().uuid(),
    screenshots: z.array(PreviewScreenshotSchema).min(1).max(4),
  }),
  z.object({
    status: z.literal('failed'),
    requestId: z.string().uuid(),
    error: z.string().min(1),
  }),
])
export type PreviewCaptureResult = z.infer<typeof PreviewCaptureResultSchema>

/** A page the agent may load: http or https only (loopback dev servers included). */
const BrowserUrlSchema = HttpUrlSchema.max(2_048)

/** Caps that keep one command's answer to a size an agent can read and a frame can carry. */
export const BROWSER_TEXT_MAX = 100_000
/** A PNG of at most 1600 px width, as base64. */
export const BROWSER_PNG_MAX = 4_000_000
export const BROWSER_CONSOLE_MAX = 200

/**
 * What an agent asks the chat's own in-app browser tab to do, through TasteCode's agent tools.
 * The client that shows the chat runs it and answers with `browser.result`.
 */
const BrowserCommandBaseSchema = z.object({
  threadId: z.string().min(1),
  commandId: z.string().uuid(),
})
export const BrowserCommandSchema = z.discriminatedUnion('action', [
  BrowserCommandBaseSchema.extend({ action: z.literal('open'), url: BrowserUrlSchema }),
  BrowserCommandBaseSchema.extend({ action: z.literal('navigate'), url: BrowserUrlSchema }),
  BrowserCommandBaseSchema.extend({ action: z.literal('screenshot') }),
  BrowserCommandBaseSchema.extend({
    action: z.literal('click'),
    /** A CSS selector, or a point in CSS pixels of the visible page. */
    selector: z.string().min(1).max(512).optional(),
    x: z.number().int().min(0).max(10_000).optional(),
    y: z.number().int().min(0).max(10_000).optional(),
  }).refine(
    (command) =>
      command.selector !== undefined
        ? command.x === undefined && command.y === undefined
        : command.x !== undefined && command.y !== undefined,
    'click needs a selector or both x and y',
  ),
  BrowserCommandBaseSchema.extend({
    action: z.literal('type'),
    selector: z.string().min(1).max(512),
    text: z.string().max(10_000),
  }),
  BrowserCommandBaseSchema.extend({
    action: z.literal('scroll'),
    dx: z.number().int().min(-20_000).max(20_000),
    dy: z.number().int().min(-20_000).max(20_000),
  }),
  BrowserCommandBaseSchema.extend({
    action: z.literal('read_text'),
    selector: z.string().min(1).max(512).optional(),
  }),
  BrowserCommandBaseSchema.extend({
    action: z.literal('console'),
    /** Only messages at or after this time (ms since the epoch). */
    since: z.number().nonnegative().optional(),
  }),
])
export type BrowserCommand = z.infer<typeof BrowserCommandSchema>
export type BrowserCommandAction = BrowserCommand['action']

export const BrowserConsoleEntrySchema = z.object({
  level: z.enum(['log', 'info', 'warn', 'error', 'debug']),
  text: z.string().max(2_000),
  at: z.number().nonnegative(),
})
export type BrowserConsoleEntry = z.infer<typeof BrowserConsoleEntrySchema>

/** The client's answer to one `browser.command`. A refusal or failure is `ok: false`. */
export const BrowserResultSchema = z.discriminatedUnion('ok', [
  z.object({
    commandId: z.string().uuid(),
    ok: z.literal(true),
    /** The page the tab shows afterwards. */
    url: z.string().max(2_048).optional(),
    title: z.string().max(512).optional(),
    text: z.string().max(BROWSER_TEXT_MAX).optional(),
    png: z.string().max(BROWSER_PNG_MAX).optional(),
    console: z.array(BrowserConsoleEntrySchema).max(BROWSER_CONSOLE_MAX).optional(),
  }),
  z.object({
    commandId: z.string().uuid(),
    ok: z.literal(false),
    error: z.string().min(1).max(2_000),
  }),
])
export type BrowserResult = z.infer<typeof BrowserResultSchema>

export const McpConfigValueSchema = z.discriminatedUnion('source', [
  /** Non-secret config only. Credentials must use the reference shape below. */
  z.object({ source: z.literal('literal'), value: z.string() }),
  z.object({ source: z.literal('credential'), credentialRef: z.string().min(1) }),
])
export type McpConfigValue = z.infer<typeof McpConfigValueSchema>

export const McpTransportSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    cwd: z.string().min(1).optional(),
    environment: z.record(z.string().min(1), McpConfigValueSchema).optional(),
  }),
  z.object({
    type: z.literal('http'),
    url: HttpUrlSchema,
    headers: z.record(z.string().min(1), McpConfigValueSchema).optional(),
  }),
])
export type McpTransport = z.infer<typeof McpTransportSchema>

export const McpServerScopeSchema = z.enum(['project', 'global'])
export type McpServerScope = z.infer<typeof McpServerScopeSchema>

/**
 * Where the provider loads an inherited (`global`) server from: its user
 * settings, for every project (`user`); a file in the project that everyone
 * who opens it shares, such as `.mcp.json` (`project`); the user's own
 * settings for this project only (`local`); a plugin (`plugin`); a hosted
 * connector of the user's account (`connector`); or settings an organization
 * manages (`managed`).
 */
export const McpServerOriginSchema = z.enum([
  'user',
  'project',
  'local',
  'plugin',
  'connector',
  'managed',
])
export type McpServerOrigin = z.infer<typeof McpServerOriginSchema>

export const McpAuthSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unsupported') }),
  z.object({ status: z.literal('not_required') }),
  z.object({ status: z.literal('sign_in_required'), method: z.enum(['oauth', 'bearer']) }),
  z.object({ status: z.literal('authenticated'), method: z.enum(['oauth', 'bearer']) }),
])
export type McpAuth = z.infer<typeof McpAuthSchema>

export const McpStartupStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('stopped') }),
  z.object({ state: z.literal('starting') }),
  z.object({ state: z.literal('ready') }),
  z.object({ state: z.literal('failed'), message: z.string().min(1) }),
])
export type McpStartupStatus = z.infer<typeof McpStartupStatusSchema>

export const McpToolSchema = z.object({
  name: z.string().min(1),
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), JsonValueSchema),
  outputSchema: z.record(z.string(), JsonValueSchema).optional(),
})
export type McpTool = z.infer<typeof McpToolSchema>

export const McpResourceSchema = z.object({
  uri: z.string().min(1),
  name: z.string().min(1),
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  mimeType: z.string().min(1).optional(),
  size: z.number().int().nonnegative().optional(),
})
export type McpResource = z.infer<typeof McpResourceSchema>

export const McpResourceTemplateSchema = z.object({
  uriTemplate: z.string().min(1),
  name: z.string().min(1),
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  mimeType: z.string().min(1).optional(),
})
export type McpResourceTemplate = z.infer<typeof McpResourceTemplateSchema>

/** A project entry either hides an inherited server or defines its replacement. */
export const McpServerConfigSchema = z.discriminatedUnion('enabled', [
  z.object({
    id: z.string().min(1),
    enabled: z.literal(false),
    /** One added in TasteCode that is switched off keeps what it runs, to be switched on again.
        Absent: one of the provider's own, hidden in this project. */
    displayName: z.string().min(1).optional(),
    transport: McpTransportSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    enabled: z.literal(true),
    displayName: z.string().min(1).optional(),
    transport: McpTransportSchema,
  }),
])
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>

export const McpServerSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1).optional(),
  description: z.string().optional(),
  version: z.string().min(1).optional(),
  scope: McpServerScopeSchema,
  /**
   * Where the provider loads an inherited server from. Absent: the provider
   * does not say, or the server is TasteCode's own (`project` scope).
   */
  origin: McpServerOriginSchema.optional(),
  enabled: z.boolean(),
  /** Added in TasteCode, which keeps what it runs: `mcp.update` switches it off and on. */
  added: z.boolean().optional(),
  /**
   * Added for every project (`mcp.saveShared`), which also switches it off and on. `scope` is
   * `project` and `added` is true, as for one added in the project, so an older client shows it
   * as such. Its key is missing on this computer when `auth` says `sign_in_required` by `bearer`.
   */
  shared: z.boolean().optional(),
  /**
   * Where the server answers, without path or query: those can carry a key, which is why the
   * transport of a provider's own server is not told. For telling which service it is.
   */
  address: HttpOriginSchema.optional(),
  /** The page where the person connects or manages it, for one `mcp.startOAuth` cannot sign in to. */
  connectUrl: HttpUrlSchema.optional(),
  /** A phone can replace HTTP settings without receiving the original address or secrets. */
  httpEditable: z.boolean().optional(),
  configuredHeaders: z.number().int().nonnegative().optional(),
  /** Vendor-global inventory may not expose its underlying transport. */
  transport: McpTransportSchema.optional(),
  /** Older live provider adapters may not report authentication state yet. */
  auth: McpAuthSchema.optional(),
  /** Older live provider adapters may not report startup state yet. */
  startup: McpStartupStatusSchema.optional(),
  /**
   * True: the provider signs in to this server with OAuth, so signing in again
   * or out applies even when `auth` cannot say whether a sign-in is stored.
   * False: the sign-in happens somewhere `mcp.startOAuth` cannot start, such
   * as a claude.ai connector, which is connected on claude.ai.
   */
  oauth: z.boolean().optional(),
  /**
   * False when the provider cannot remove this inherited server from its own
   * configuration (a plugin's, an organization's, a connector's). Absent: the
   * provider's `removeInherited` capability decides.
   */
  removable: z.boolean().optional(),
  tools: z.array(McpToolSchema),
  resources: z.array(McpResourceSchema),
  resourceTemplates: z.array(McpResourceTemplateSchema),
})
export type McpServer = z.infer<typeof McpServerSchema>

/**
 * A service the provider can bring from the person's account with its maker, and that is not
 * among the servers it listed.
 */
export const McpOfferSchema = z.object({
  name: z.string().min(1).max(200),
  address: HttpOriginSchema.optional(),
  connectUrl: HttpUrlSchema,
  /** The provider cannot say whether it is connected already. Absent: it is not. */
  unsure: z.literal(true).optional(),
  /** What is missing first: nobody is signed in, or the sign-in has no plan that brings services. */
  needs: z.enum(['signIn', 'plan']).optional(),
})
export type McpOffer = z.infer<typeof McpOfferSchema>

/** How the id of a server added for every project begins. No other server may take such an id. */
export const SHARED_MCP_ID_PREFIX = 'syntax-'

/** Whose chats get a server added for every project. */
export const McpAudienceSchema = z.object({
  provider: ProviderIdSchema,
  /** `default` is the provider's own folder. Absent: every account of the provider. */
  accountId: AccountIdSchema.optional(),
})
export type McpAudience = z.infer<typeof McpAudienceSchema>

/** A server added for every project. It carries no header or environment: a key goes beside it. */
export const SharedMcpServerSchema = z.object({
  id: z.string().regex(/^syntax-[a-z0-9-]{1,40}$/, 'expected an id that starts with "syntax-"'),
  displayName: z.string().min(1).max(64).optional(),
  enabled: z.boolean(),
  /**
   * Empty for a server with a sign-in: no chat hears of it until `mcp.startOAuth` ended well, and
   * then the server adds that provider's account itself.
   */
  for: z.array(McpAudienceSchema).max(200),
  transport: z.discriminatedUnion('type', [
    z.object({ type: z.literal('http'), url: HttpUrlSchema }).strict(),
    z
      .object({
        type: z.literal('stdio'),
        command: z.string().min(1),
        args: z.array(z.string()).optional(),
      })
      .strict(),
  ]),
})
export type SharedMcpServer = z.infer<typeof SharedMcpServerSchema>

/** A key for a server, as the header it is sent in. It goes one way: no answer or push has it. */
export const McpKeySchema = z.object({
  header: z.string().regex(/^[A-Za-z0-9-]{1,128}$/, 'expected a header name'),
  /** The whole value of the header, such as `Bearer ...`. */
  value: z.string().min(1).max(1024),
})
export type McpKey = z.infer<typeof McpKeySchema>

export const McpCapabilitiesSchema = z.object({
  inventory: z.boolean(),
  add: z.boolean(),
  update: z.boolean(),
  remove: z.boolean(),
  reload: z.boolean(),
  startOAuth: z.boolean(),
  cancelOAuth: z.boolean(),
  /**
   * Whether a server inherited from the provider's own configuration can be
   * hidden for this project. Absent means the legacy rule: `add && inventory`.
   */
  hideInherited: z.boolean().optional(),
  /** `mcp.signOut` clears a server's stored sign-in. Absent means it cannot. */
  signOut: z.boolean().optional(),
  /** `mcp.reconnect` restarts one server's connection. Absent means it cannot. */
  reconnect: z.boolean().optional(),
  /**
   * `mcp.removeInherited` removes a server from the provider's own
   * configuration, for every project. Absent means it cannot.
   */
  removeInherited: z.boolean().optional(),
  /**
   * A key handed over with a server stays out of reach of the commands the model runs. Absent:
   * not known, so `mcp.saveShared` refuses a key for this provider.
   */
  keepsKeys: z.boolean().optional(),
})
export type McpCapabilities = z.infer<typeof McpCapabilitiesSchema>

/**
 * A slash command or skill the provider itself runs when a message starts with
 * `/name`. Clients insert the text; the provider expands it.
 */
const ProviderCommandNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^/\s]\S*$/, 'expected a command name without a leading slash or spaces')
export const ProviderCommandSchema = z.object({
  /** Name as typed after the slash, such as "context" or "plugin:review". */
  name: ProviderCommandNameSchema,
  description: z.string(),
  /** Short placeholder for the arguments, such as "<file>". */
  argumentHint: z.string().min(1).max(200).optional(),
  /** Other names the provider accepts for the same command. */
  aliases: z.array(ProviderCommandNameSchema).max(20).optional(),
  /** Absent means a plain command. */
  kind: z.enum(['command', 'skill']).optional(),
  /**
   * Who defined it, so a menu can group it: the provider itself, the user or
   * project, a plugin, or an MCP server's prompt. Absent means unknown.
   */
  source: z.enum(['builtin', 'custom', 'plugin', 'mcp']).optional(),
})
export type ProviderCommand = z.infer<typeof ProviderCommandSchema>

export const SkillScopeSchema = z.enum(['project', 'user', 'system', 'admin'])
export type SkillScope = z.infer<typeof SkillScopeSchema>

/** Where the provider discovered the skill without exposing vendor internals. */
export const SkillSourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('folder'), path: z.string().min(1) }),
  z.object({ type: z.literal('provider') }),
])
export type SkillSource = z.infer<typeof SkillSourceSchema>

export const SkillDependencyErrorSchema = z.object({
  dependency: z.string().min(1),
  message: z.string().min(1),
})
export type SkillDependencyError = z.infer<typeof SkillDependencyErrorSchema>

export const SkillSchema = z.object({
  /** Opaque provider-owned identity used by mutations. */
  id: z.string().min(1),
  name: z.string().min(1),
  displayName: z.string().min(1).optional(),
  description: z.string(),
  source: SkillSourceSchema,
  scope: SkillScopeSchema,
  enabled: z.boolean(),
  dependencyErrors: z.array(SkillDependencyErrorSchema),
})
export type Skill = z.infer<typeof SkillSchema>

export const SkillDiscoveryErrorSchema = z.object({
  path: z.string().min(1),
  message: z.string().min(1),
})
export type SkillDiscoveryError = z.infer<typeof SkillDiscoveryErrorSchema>

export const SkillCapabilitiesSchema = z.object({
  inventory: z.boolean(),
  configure: z.boolean(),
  install: z.boolean(),
})
export type SkillCapabilities = z.infer<typeof SkillCapabilitiesSchema>

export const SearchSnippetPartSchema = z.object({
  text: z.string(),
  highlighted: z.boolean(),
})
export type SearchSnippetPart = z.infer<typeof SearchSnippetPartSchema>

export const SessionSearchResultSchema = z.object({
  /**
   * Opaque server-owned identity for the indexed source record. When present,
   * it stays stable across queries, pages, index rebuilds and process restarts,
   * and is unique within that server's search corpus. Clients must not parse it.
   * Optional only for staged compatibility with producers that predate it.
   */
  resultId: z.string().min(1).max(256).optional(),
  projectPath: z.string(),
  projectName: z.string(),
  threadId: z.string(),
  threadTitle: z.string(),
  turnId: z.string(),
  provider: ProviderIdSchema,
  createdAt: z.number(),
  snippet: z.array(SearchSnippetPartSchema).min(1),
})
export type SessionSearchResult = z.infer<typeof SessionSearchResultSchema>

export const ThreadInboxStatusSchema = z.enum([
  'starting',
  'working',
  'queued',
  'approval',
  'input',
  'failed',
  'ready',
  'idle',
])
export type ThreadInboxStatus = z.infer<typeof ThreadInboxStatusSchema>

export const ThreadLifecycleSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('active'),
    keepActive: z.boolean(),
    wokeAt: z.number().int().nonnegative().optional(),
  }),
  z.object({
    state: z.literal('settled'),
    settledAt: z.number().int().nonnegative(),
    reason: z.enum(['manual', 'inactivity', 'change_request']),
  }),
  z.object({
    state: z.literal('snoozed'),
    snoozedAt: z.number().int().nonnegative(),
    wakeAt: z.number().int().nonnegative(),
  }),
])
export type ThreadLifecycle = z.infer<typeof ThreadLifecycleSchema>

export const ProviderContextSettingsMapSchema = z.partialRecord(
  ProviderIdSchema,
  ProviderContextSettingsSchema,
)
export type ProviderContextSettingsMap = z.infer<typeof ProviderContextSettingsMapSchema>

/**
 * The runtime each provider's default account runs through, by id from the
 * provider's declared `runtimes`. A provider without an entry runs through its
 * default.
 */
export const ProviderRuntimeSettingsSchema = z.partialRecord(ProviderIdSchema, z.string().min(1))
export type ProviderRuntimeSettings = z.infer<typeof ProviderRuntimeSettingsSchema>

/**
 * A further provider account's own context settings. An account without an
 * entry, and the default account always, follows its provider's settings.
 */
export const AccountContextSettingsSchema = z.object({
  provider: ProviderIdSchema,
  accountId: AccountIdSchema,
  settings: ProviderContextSettingsSchema,
})
export type AccountContextSettings = z.infer<typeof AccountContextSettingsSchema>

/**
 * A further provider account's own runtime. An account without an entry runs
 * through the provider's default runtime, whatever another account chose.
 */
export const AccountRuntimeSettingSchema = z.object({
  provider: ProviderIdSchema,
  accountId: AccountIdSchema,
  runtime: z.string().min(1),
})
export type AccountRuntimeSetting = z.infer<typeof AccountRuntimeSettingSchema>

export const WorkPreferencesSchema = z
  .object({
    whileWorking: z.enum(['queue', 'now']),
    limitDisplay: z.enum(['used', 'remaining']),
    bullets: z.boolean(),
    thinking: z.boolean(),
    notify: z.enum(['all', 'needs-you', 'off']),
  })
  .strict()
export type WorkPreferences = z.infer<typeof WorkPreferencesSchema>
const GitHubLoginSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/)
const GitHubStepSchema = z.discriminatedUnion('step', [
  z.object({ step: z.literal('starting') }),
  z.object({ step: z.literal('code'), code: z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/) }),
  z.object({ step: z.literal('done') }),
  z.object({ step: z.literal('failed') }),
  z.object({ step: z.literal('idle') }),
])

export const SidebarSettingsSchema = z.object({
  mode: z.enum(['classic', 'inbox']),
  autoSettleDays: z.number().int().min(1).max(90).nullable(),
})
export type SidebarSettings = z.infer<typeof SidebarSettingsSchema>

export const DiffLineSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('context'),
    oldLine: z.number().int().positive(),
    newLine: z.number().int().positive(),
    text: z.string(),
    noNewlineAtEnd: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('addition'),
    newLine: z.number().int().positive(),
    text: z.string(),
    noNewlineAtEnd: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('deletion'),
    oldLine: z.number().int().positive(),
    text: z.string(),
    noNewlineAtEnd: z.boolean().optional(),
  }),
])
export type DiffLine = z.infer<typeof DiffLineSchema>

export const DiffDecisionSchema = z.enum(['accept', 'reject'])
export type DiffDecision = z.infer<typeof DiffDecisionSchema>

export const DiffHunkSchema = z.object({
  id: z.string().min(1),
  header: z.string(),
  oldStart: z.number().int().nonnegative(),
  oldLines: z.number().int().nonnegative(),
  newStart: z.number().int().nonnegative(),
  newLines: z.number().int().nonnegative(),
  lines: z.array(DiffLineSchema),
  decision: DiffDecisionSchema.optional(),
})
export type DiffHunk = z.infer<typeof DiffHunkSchema>

export const DiffFileSchema = z
  .object({
    path: z.string().min(1),
    previousPath: z.string().min(1).optional(),
    status: z.enum(['added', 'modified', 'deleted', 'renamed']),
    binary: z.boolean(),
    hunks: z.array(DiffHunkSchema),
    decision: DiffDecisionSchema.optional(),
  })
  .superRefine((file, context) => {
    if (file.binary && file.hunks.length > 0) {
      context.addIssue({ code: 'custom', path: ['hunks'], message: 'binary files have no hunks' })
    }
    if ((file.status === 'renamed') !== (file.previousPath !== undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['previousPath'],
        message: 'previousPath is required only for renamed files',
      })
    }
  })
export type DiffFile = z.infer<typeof DiffFileSchema>

export const SessionDiffSchema = z.object({
  threadId: z.string(),
  version: z.string().min(1),
  files: z.array(DiffFileSchema),
})
export type SessionDiff = z.infer<typeof SessionDiffSchema>

/**
 * What the user has looked at of one changed file of a chat (paths from the checkout's top,
 * `/` between folders). `id` names the file's content now: git's blob id of its bytes, or a
 * word of its own where there are none to name.
 */
export const SeenChangeSchema = z.object({
  path: z.string().min(1),
  id: z.string().min(1),
  /** `again`: looked at, and changed since. */
  state: z.enum(['new', 'seen', 'again']),
  /** `thread.changesSince` can say what is new since it was looked at. */
  since: z.boolean().optional(),
})
export type SeenChange = z.infer<typeof SeenChangeSchema>

export const UsageHistoryRangeSchema = z.enum(['7d', '30d', '90d', '365d', 'all'])
export type UsageHistoryRange = z.infer<typeof UsageHistoryRangeSchema>

export const UsageHistoryTotalsSchema = z.object({
  uncachedInputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  cacheWriteInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  processedTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  cacheSavingsUsd: z.number().nonnegative(),
  providerReportedCostUsd: z.number().nonnegative(),
  providerReportedTokens: z.number().int().nonnegative(),
  pricedTokens: z.number().int().nonnegative(),
  unpricedTokens: z.number().int().nonnegative(),
})
export type UsageHistoryTotals = z.infer<typeof UsageHistoryTotalsSchema>

export const UsageHistoryProviderSchema = z.object({
  provider: ProviderIdSchema,
  /**
   * Present when the server splits a provider's usage by account: one row
   * per account that has usage. Absent means the provider's usage as a whole.
   */
  accountId: AccountIdSchema.optional(),
  sessionCount: z.number().int().nonnegative(),
  totals: UsageHistoryTotalsSchema,
})
export type UsageHistoryProvider = z.infer<typeof UsageHistoryProviderSchema>

export const UsageHistoryModelSchema = z.object({
  provider: ProviderIdSchema,
  model: z.string().min(1),
  sessionCount: z.number().int().nonnegative(),
  pricing: z.enum(['exact', 'family', 'unpriced']),
  totals: UsageHistoryTotalsSchema,
})
export type UsageHistoryModel = z.infer<typeof UsageHistoryModelSchema>

export const UsageHistoryDaySchema = z.object({
  date: z.string().date(),
  sessionCount: z.number().int().nonnegative(),
  totals: UsageHistoryTotalsSchema,
  providers: z.array(
    z.object({
      provider: ProviderIdSchema,
      tokens: z.number().int().nonnegative(),
      estimatedCostUsd: z.number().nonnegative(),
    }),
  ),
})
export type UsageHistoryDay = z.infer<typeof UsageHistoryDaySchema>

export const UsageHistoryScanSchema = z.object({
  status: z.enum(['idle', 'scanning']),
  filesProcessed: z.number().int().nonnegative(),
  filesTotal: z.number().int().nonnegative(),
})
export type UsageHistoryScan = z.infer<typeof UsageHistoryScanSchema>

export const UsageHistoryResultSchema = z.object({
  range: UsageHistoryRangeSchema,
  startDate: z.string().date(),
  endDate: z.string().date(),
  generatedAt: z.number().int().nonnegative(),
  sessionCount: z.number().int().nonnegative(),
  activeDays: z.number().int().nonnegative(),
  totals: UsageHistoryTotalsSchema,
  providers: z.array(UsageHistoryProviderSchema),
  models: z.array(UsageHistoryModelSchema),
  daily: z.array(UsageHistoryDaySchema),
  sources: z.array(
    z.object({
      provider: ProviderIdSchema,
      available: z.boolean(),
      sessionCount: z.number().int().nonnegative(),
    }),
  ),
  scan: UsageHistoryScanSchema,
  warnings: z.array(z.string()),
})
export type UsageHistoryResult = z.infer<typeof UsageHistoryResultSchema>

/**
 * Totals over the chats this app's own store holds (not the providers' local
 * histories, which `usage.history` reads): what the profile page shows. Side
 * chats and other hidden threads count towards turns, messages and tokens but
 * not towards `chats`.
 */
export const ProfileStatsSchema = z.object({
  /** Chats a user sees in the sidebar. */
  chats: z.number().int().nonnegative(),
  /** When the oldest of them was started (Unix ms); absent with no chat. */
  firstChatAt: z.number().int().nonnegative().optional(),
  turns: z.number().int().nonnegative(),
  /** Messages the user sent. */
  messages: z.number().int().nonnegative(),
  tokens: z.object({
    /** Input tokens, cached input included. */
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
  }),
  /** Turns started per day in the asked time zone, oldest first, at most 400 days back. */
  days: z.array(z.object({ date: z.string().date(), turns: z.number().int().positive() })),
  /** Per source of chats (provider, ACP agent or API connection) and account. */
  sources: z.array(
    z.object({
      provider: ProviderIdSchema,
      /** The ACP agent, for chats run through one. */
      agent: z.string().min(1).optional(),
      /** The API connection, for chats run through one. */
      connectionId: z.string().min(1).optional(),
      /** Absent means the default account. */
      accountId: AccountIdSchema.optional(),
      chats: z.number().int().nonnegative(),
      turns: z.number().int().nonnegative(),
      tokens: z.number().int().nonnegative(),
    }),
  ),
  /** Tokens per model, where the agent named the model with its usage. */
  models: z.array(
    z.object({
      provider: ProviderIdSchema,
      model: z.string().min(1),
      chats: z.number().int().nonnegative(),
      tokens: z.number().int().nonnegative(),
    }),
  ),
})
export type ProfileStats = z.infer<typeof ProfileStatsSchema>

export const ProviderLimitSchema = z.object({
  /**
   * Stable identity of this window within its provider, such as "five_hour"
   * or "codex:primary". Live updates merge into a snapshot by id; rows
   * without one are replaced only by a full read.
   */
  id: z.string().min(1).max(80).optional(),
  label: z.string().min(1).max(120),
  usedPercent: z.number().min(0).max(100),
  /** Unix time in milliseconds. */
  resetsAt: z.number().int().nonnegative().optional(),
  /** Length of a rolling window, so clients can place an even-pace marker. */
  windowMinutes: z.number().int().positive().optional(),
  /** Non-percent rows (credit balances, reset counts) render this text instead of a bar. */
  valueLabel: z.string().min(1).max(160).optional(),
  /** True for shared account-wide plan windows; false for model-scoped or overage rows. */
  overall: z.boolean().optional(),
  /** Present when this row can be spent as a one-shot quota reset. */
  action: z.literal('consume-reset').optional(),
  /** Available reset details, when reported. Expiry is Unix milliseconds; null means no expiry. */
  resetCredits: z
    .array(
      z.object({
        id: z.string().min(1).optional(),
        expiresAt: z.number().int().nonnegative().nullable(),
      }),
    )
    .optional(),
})
export type ProviderLimit = z.infer<typeof ProviderLimitSchema>

const LimitRefreshErrorSchema = z.string().min(1).max(300)
const UnixMsSchema = z.number().int().nonnegative()

/**
 * One plan-limit window of an account in its provider's pool. `kind` comes from
 * the window's length, never its position: `session` is 5 hours, `weekly` 7 days.
 */
export const PoolWindowSchema = z.object({
  /** The limit row's id, such as "five_hour" or "codex:primary". */
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  kind: z.enum(['session', 'weekly']),
  usedPercent: z.number().min(0).max(100),
  resetsAt: UnixMsSchema.optional(),
})
export type PoolWindow = z.infer<typeof PoolWindowSchema>

/** One account of a provider, as the pool sees it from the limits already held for it. */
export const PoolAccountSchema = z.object({
  accountId: AccountIdSchema,
  label: z.string().min(1).max(80),
  plan: z.string().min(1).max(80).optional(),
  /**
   * The plan's size against the provider's cheapest paid plan, per window kind, from
   * published plan limits. A kind is absent when its size is not known.
   */
  weights: z
    .object({ session: z.number().positive().optional(), weekly: z.number().positive().optional() })
    .optional(),
  /**
   * `ready`: limits were read. `unknown`: none read yet, or the read failed or found
   * no plan. `unavailable`: the account cannot run, such as a missing folder.
   */
  status: z.enum(['ready', 'unknown', 'unavailable']),
  /** The newest read failed, so these are the last known values. */
  stale: z.literal(true).optional(),
  windows: z.array(PoolWindowSchema),
  /** One of its windows is used up and has not reset yet. */
  atLimit: z.boolean(),
})
export type PoolAccount = z.infer<typeof PoolAccountSchema>

/** A window id summed over the pool's accounts that report it and have a known weight for its kind. */
export const PoolWindowTotalSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  kind: z.enum(['session', 'weekly']),
  /** How many accounts the totals count. */
  accounts: z.number().int().nonnegative(),
  /** The sum of their weights. */
  capacity: z.number().nonnegative(),
  /** What of that capacity is still free: each weight times its unused share. */
  remaining: z.number().nonnegative(),
  /** The soonest reset among them. */
  nextResetAt: UnixMsSchema.optional(),
})
export type PoolWindowTotal = z.infer<typeof PoolWindowTotalSchema>

export const ProviderLimitSourceSchema = z.discriminatedUnion('status', [
  z
    .object({
      provider: ProviderIdSchema,
      /** The account these limits belong to. Absent means the default account. */
      accountId: AccountIdSchema.optional(),
      status: z.literal('ready'),
      /** A successful source can honestly report no plan limits. */
      limits: z.array(ProviderLimitSchema),
      /** When the newest values were read or observed, in Unix milliseconds. */
      checkedAt: UnixMsSchema.optional(),
      /** `live` values came from a running session; `read` values from a full read. */
      origin: z.enum(['live', 'read']).optional(),
      /** The newest refresh failed, so these are the last known values. */
      stale: z.literal(true).optional(),
      /** Stable, user-readable reason the newest refresh failed. Only with `stale`. */
      refreshError: LimitRefreshErrorSchema.optional(),
      /** When the server tries again on its own, in Unix milliseconds. Only with `stale`. */
      retryAt: UnixMsSchema.optional(),
    })
    .superRefine((source, context) => {
      for (const key of ['refreshError', 'retryAt'] as const) {
        if (source[key] !== undefined && !source.stale)
          context.addIssue({ code: 'custom', path: [key], message: `${key} requires stale` })
      }
    }),
  z
    .object({
      provider: ProviderIdSchema,
      /** The account that was asked. Absent means the default account. */
      accountId: AccountIdSchema.optional(),
      status: z.literal('unavailable'),
      /**
       * `unsupported`: this provider or version reports no limits. `noPlan`:
       * the account has no plan with limits. `failed`: no read has succeeded
       * yet. Absent on older servers.
       */
      reason: z.enum(['unsupported', 'noPlan', 'failed']).optional(),
      /** Stable, user-readable reason for a failed read. Only with `failed`. */
      error: LimitRefreshErrorSchema.optional(),
      /** When the server tries again on its own, in Unix milliseconds. Only with `failed`. */
      retryAt: UnixMsSchema.optional(),
    })
    .superRefine((source, context) => {
      for (const key of ['error', 'retryAt'] as const) {
        if (source[key] !== undefined && source.reason !== 'failed')
          context.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} requires reason failed`,
          })
      }
    }),
])
export type ProviderLimitSource = z.infer<typeof ProviderLimitSourceSchema>

/**
 * Why a client asks for limits, so the server can keep expensive vendor reads
 * to moments someone is looking. `background`: a passive figure; answer from
 * held values. `visible`: the limits view is open; a full read is fine when
 * held values are older than the provider's minimum interval. `refresh`: the
 * view just opened, or the client's periodic read; read now even when held
 * values are recent, but not inside the failure backoff. `retry`: the user
 * asked again; read now, inside the failure backoff too. A refresh or retry of
 * values already read waits for its read. Absent keeps the older behaviour,
 * which servers treat like `visible`.
 */
export const UsageReadIntentSchema = z.enum(['background', 'visible', 'refresh', 'retry'])
export type UsageReadIntent = z.infer<typeof UsageReadIntentSchema>

const UsageSummaryResultSchema = z
  .object({
    session: UsageSchema.omit({
      contextWindow: true,
      model: true,
      cumulative: true,
      inputIncludesCached: true,
    }),
    today: UsageSchema.omit({
      contextWindow: true,
      model: true,
      cumulative: true,
      inputIncludesCached: true,
    }),
    /** Flattened compatibility view for clients predating `limitSource`. */
    limits: z.array(ProviderLimitSchema),
    /**
     * Authoritative provider-neutral source state. Optional for one old-server
     * compatibility window; current servers always send it.
     */
    limitSource: ProviderLimitSourceSchema.optional(),
  })
  .superRefine((summary, context) => {
    if (!summary.limitSource) return
    const expected = summary.limitSource.status === 'ready' ? summary.limitSource.limits : []
    if (JSON.stringify(summary.limits) !== JSON.stringify(expected)) {
      context.addIssue({
        code: 'custom',
        path: ['limits'],
        message: 'limits must exactly mirror the authoritative limitSource',
      })
    }
  })

// ---------------------------------------------------------------------------
// User feedback
// ---------------------------------------------------------------------------

/** The kinds the TasteCode feedback inbox sorts by. */
export const FeedbackKindSchema = z.enum(['bug', 'idea', 'question', 'praise', 'other'])
export type FeedbackKind = z.infer<typeof FeedbackKindSchema>

/** Where the user opened the feedback dialog. Sent only as a short label. */
export const FeedbackSourceSchema = z.enum([
  'account_menu',
  'command_palette',
  'slash_command',
  'error_report',
  'native_menu',
])
export type FeedbackSource = z.infer<typeof FeedbackSourceSchema>

export const FEEDBACK_MESSAGE_MAX = 4000

/**
 * What the dialog shows the user before anything is sent. The server builds
 * the outgoing payload from this draft alone, redacts it and returns it from
 * `feedback.preview`, so the preview is exactly what `feedback.submit` sends.
 * Nothing here is a prompt, transcript or file: `threadId` is used on the
 * server only to strip that chat's workspace path from attached error text.
 */
export const FeedbackDraftSchema = z.object({
  kind: FeedbackKindSchema,
  /** May be empty only when an error is attached and included. */
  message: z.string().max(FEEDBACK_MESSAGE_MAX),
  /** Only what the user typed; never prefilled. */
  email: z.string().max(254).optional(),
  includeError: z.boolean(),
  includeDiagnostics: z.boolean(),
  context: z.object({
    source: FeedbackSourceSchema,
    threadId: z.string().min(1).max(200).optional(),
    provider: ProviderIdSchema.optional(),
    /** A custom harness; its name is never sent. */
    custom: z.boolean().optional(),
    model: z.string().max(200).optional(),
    surface: z.enum(['chat', 'design', 'pull_requests', 'settings']).optional(),
    error: z
      .object({
        kind: z.enum(['turn', 'action', 'provider', 'models']),
        message: z.string().max(FEEDBACK_MESSAGE_MAX),
      })
      .optional(),
  }),
})
export type FeedbackDraft = z.infer<typeof FeedbackDraftSchema>

/**
 * Why a submission was not delivered. The first group is TasteCode's own
 * limits; the rest map the inbox's answers and transport failures.
 */
export const FeedbackFailureCodeSchema = z.enum([
  'not_configured',
  'empty',
  'cooldown',
  'daily_limit',
  'duplicate',
  'busy',
  /** The inbox refused the payload (400, 413, 422). */
  'rejected',
  /** The inbox rate-limited this install or address (429). */
  'rate_limited',
  /** The inbox owner paused feedback (403). */
  'paused',
  /** The inbox is not reachable for this build (401, 5xx, unreadable answers). */
  'unavailable',
  'network',
  'timeout',
])
export type FeedbackFailureCode = z.infer<typeof FeedbackFailureCodeSchema>

export const FeedbackStatusSchema = z.object({
  enabled: z.boolean(),
  reason: z.enum(['not_configured', 'paused', 'unavailable']).optional(),
  /** Milliseconds until the next send is allowed, when a wait is in force. */
  retryAfterMs: z.number().int().nonnegative().optional(),
})
export type FeedbackStatus = z.infer<typeof FeedbackStatusSchema>

export const FeedbackPreviewSchema = z.object({
  /** The exact JSON body that would be sent, pretty-printed. Never holds the key. */
  payload: z.string(),
  /** How many secret- or path-shaped strings were replaced. */
  redactions: z.number().int().nonnegative(),
})
export type FeedbackPreview = z.infer<typeof FeedbackPreviewSchema>

export const FeedbackSubmitResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    code: FeedbackFailureCodeSchema,
    /** A sentence the dialog can show as plain text. */
    message: z.string().max(300),
    retryAfterMs: z.number().int().nonnegative().optional(),
  }),
])
export type FeedbackSubmitResult = z.infer<typeof FeedbackSubmitResultSchema>

/**
 * Method table. Adding a method means adding it here first — this object is the
 * single source of truth that the server routes against and the client calls.
 */
/**
 * How the `clientSubmissionId` of a message starts whose words another agent wrote and the
 * user sends on, such as what a check found. A provider named in it is no wish of the user's.
 */
export const PASSED_ON_PREFIX = 'local:passed-on:'

/**
 * How that id starts for a prompt the app sends by itself while a chat works until a command
 * passes. It holds what the command printed, so nothing in it is a wish of the user's either.
 */
export const UNTIL_PROMPT_PREFIX = 'until-'

/**
 * How the `clientSubmissionId` of a message starts that answers a form an agent drew in the
 * chat: `Label: answer` lines, whose labels are the agent's words and whose answers the user's.
 */
export const FORM_REPLY_PREFIX = 'local:form-reply:'

/** How the line ends that says where the code stands which the editor sends with a request. */
export const EDITOR_PLACE_END = ' (selected in the editor), currently:'

/** What stands before the files a message lists at its end, with the text of those pasted in. */
export const ATTACHED_FILES_HEADING = '\n\nAttached files:\n'

/** How often a chat's agent is sent back to work, when the user does not say. */
export const UNTIL_ROUNDS = 5
/** The most the user can ask for. */
export const UNTIL_MAX_ROUNDS = 20

/** A chat that works until a command passes (`thread.setUntil`), as it stands. */
export const ThreadUntilSchema = z.object({
  command: z.string().min(1).max(2_000),
  /** How often the agent is sent back to work at most, and how often it was. */
  rounds: z.number().int().min(1).max(UNTIL_MAX_ROUNDS),
  round: z.number().int().nonnegative(),
  /**
   * `working`: the command runs once the agent has finished and nothing waits. `checking`: it
   * runs now. `paused`: a turn was stopped, failed or only planned; it goes on after the next
   * one that ends well.
   */
  phase: z.enum(['working', 'checking', 'paused']),
  /** Since when it stands so. */
  since: z.number(),
})
export type ThreadUntil = z.infer<typeof ThreadUntilSchema>

/**
 * A sub-agent of a chat, and the parent's transcript row that shows it: one TasteCode started,
 * or one the chat's engine runs itself, that one only while it works.
 */
export const ThreadSubagentSchema = z.object({
  /** The parent's `tool_call` item carrying the snapshot. */
  itemId: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
  subagent: SubagentSchema,
})
export type ThreadSubagent = z.infer<typeof ThreadSubagentSchema>

/**
 * The desktop's latest new-chat model and permission selection, mirrored to
 * the server so paired phones seed New Chat with the same source, model,
 * reasoning effort, service tier and access level.
 */
const ComposerChoiceSchema = z.object({
  provider: ProviderIdSchema,
  agent: z.string().min(1).max(200).optional(),
  connectionId: z.string().min(1).max(200).optional(),
  accountId: AccountIdSchema.optional(),
  model: z.string().min(1).max(200).optional(),
  effort: z.string().min(1).max(80).optional(),
  serviceTier: z.string().min(1).max(80).optional(),
  approval: ApprovalModeSchema,
})
export const ComposerDefaultsSchema = ComposerChoiceSchema.extend({
  /** Previously selected sources. The outer choice is still the next new chat. */
  perSource: z.array(ComposerChoiceSchema).max(200).optional(),
})
export type ComposerDefaults = z.infer<typeof ComposerDefaultsSchema>

/**
 * What a chat's agent goes on with outside its turn: helpers (sub-agents) and background
 * commands (a shell command, a monitor). Said while a turn runs too, so a client already knows
 * of it when the turn ends.
 */
export const ThreadBackgroundSchema = z.object({
  agents: z.number().int().nonnegative(),
  /** How many of `agents` are workflows. Absent: none, or an older server that does not say. */
  workflows: z.number().int().nonnegative().optional(),
  commands: z.number().int().nonnegative(),
  /** When the oldest of them started, as far as the server heard. */
  since: z.number(),
  /**
   * When the newest command started; absent without one. Nothing says which command is a local
   * server that never ends, so a client lets only a young one hold back a restart or sleep.
   */
  newestCommandAt: z.number().optional(),
})
export type ThreadBackground = z.infer<typeof ThreadBackgroundSchema>

/**
 * Background work of a chat that ended unfinished with its agent's process or the app, and that
 * the agent has not heard of yet: it is told with the chat's next prompt.
 */
export const LostBackgroundSchema = z.object({
  count: z.number().int().positive(),
  /** What the first of them were, in the agent's words, shortened. */
  names: z.array(z.string().max(200)).max(5),
})
export type LostBackground = z.infer<typeof LostBackgroundSchema>

/** One chat in `projects.list`, as listed inside its project. */
export const ProjectSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  provider: ProviderIdSchema,
  agent: z.string().optional(),
  /** Server-owned API connection used when restoring this chat. */
  connectionId: z.string().min(1).optional(),
  /** The provider account this chat is pinned to. Absent means default. */
  accountId: z.string().min(1).optional(),
  /**
   * The earlier chat this one carries on (`thread.start`'s
   * `continueFrom`), so the earlier chat can link to it.
   */
  continuedFrom: z.string().min(1).optional(),
  createdAt: z.number(),
  /** True while the agent is actively working on a turn. */
  running: z.boolean(),
  /**
   * A turn of this chat is running outside TasteCode, in the provider's
   * CLI or its own app. TasteCode shows it but cannot stop or steer it.
   */
  runningElsewhere: z.boolean().optional(),
  /** Pinned chats appear in the rail's shared Pinned section. */
  pinned: z.boolean().optional(),
  /** Original sidebar order until the user arranges these pins locally. */
  pinOrder: z.string().optional(),
  /** Richer server-derived state for the inbox sidebar. */
  status: ThreadInboxStatusSchema.optional(),
  unread: z.boolean().optional(),
  /**
   * Its last turn was cut when the app closed (the server ended it as
   * interrupted as it started again): the chat reads as stopped until
   * another turn ends. Absent from servers that predate it.
   */
  stopped: z.boolean().optional(),
  /** It goes on by itself in a moment with what the app's closing cut off. Absent: it does not. */
  goesOnSoon: z.boolean().optional(),
  /** Work its agent goes on with outside its turn. Absent: none. */
  background: ThreadBackgroundSchema.optional(),
  /** Background work that was lost and that its agent has not heard of. Absent: none. */
  lostBackground: LostBackgroundSchema.optional(),
  /**
   * The other listed chats that change files in the same checkout as this one right now: the
   * turns of all of them run, and each has changed a file. Absent: none.
   */
  writingBeside: z.array(z.string().min(1)).optional(),
  /** Absent until the server supports the inbox lifecycle. */
  lifecycle: ThreadLifecycleSchema.optional(),
  closedAt: z.number().optional(),
  /** The private checkout branch, when this session is isolated. */
  worktreeBranch: z.string().optional(),
  /**
   * The folder the session works in when it is isolated: the project's
   * folder inside its private checkout. Its files, changes, branch and
   * terminals are there, not in the project folder. Absent for a session that
   * works in the project folder, and from servers that predate it.
   */
  worktreePath: z.string().min(1).optional(),
  /**
   * The model of the chat's shared setup (`thread.settings`), so a
   * list can show or filter by it. Absent until a client chose one.
   */
  model: z.string().min(1).optional(),
  /**
   * When the chat last had activity: a prompt, a turn starting or
   * ending, a request for the user. Lets a list order chats by
   * recency. Absent from servers that predate it.
   */
  lastActiveAt: z.number().optional(),
  /**
   * What the chat's agent said last, as one short line of plain text, so a
   * list can say it without reading the chat. Absent until the agent has
   * finished a message, and from servers that predate it.
   */
  lastSaid: z.string().max(200).optional(),
})
export type ProjectSession = z.infer<typeof ProjectSessionSchema>

/**
 * The chats of one project that changed since the list a client holds, in
 * `projects.changed`. Applied in this order: `remove` drops chats by id,
 * `update` replaces chats in place by id, `insert` adds chats at their index
 * in the project's new list (in the order given), and `order`, when present,
 * is every chat id of the project in its new order.
 */
export const ProjectSessionsChangeSchema = z.object({
  path: z.string(),
  remove: z.array(z.string()).optional(),
  update: z.array(ProjectSessionSchema).optional(),
  insert: z
    .array(z.object({ index: z.number().int().nonnegative(), session: ProjectSessionSchema }))
    .optional(),
  order: z.array(z.string()).optional(),
})
export type ProjectSessionsChange = z.infer<typeof ProjectSessionsChangeSchema>

// A confirmation is tied to the checkout the person saw. Older clients omit it.
const expectedCheckout = z
  .object({
    branch: z.string().min(1),
    headOid: z
      .string()
      .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
      .nullable(),
    version: z.string().min(1).optional(),
    targetOid: z
      .string()
      .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
      .optional(),
  })
  .optional()

/** Hunks of changed files that stay out of a commit, by the ids of the folder's diff. */
const leftOutHunks = z
  .array(
    z.object({
      path: z.string().min(1).max(4096),
      hunks: z.array(z.string().min(1).max(200)).min(1).max(10_000),
    }),
  )
  .min(1)
  .max(10_000)

export const methods = {
  'fleet.status': { params: z.strictObject({}), result: FleetStateSchema },
  'fleet.act': { params: FleetActionSchema, result: FleetAnswerSchema },
  'client.capabilities': {
    params: z.object({
      previewCapture: z.boolean(),
      /** The client runs `browser.command` on a chat's own in-app browser tab. */
      browserTools: z.boolean().optional(),
      /**
       * The chats whose own browser tab this client can drive now: the ones it shows. Sent
       * again whenever that changes, so a command for a chat no window shows fails at once.
       */
      browserThreads: z.array(z.string().min(1)).max(16).optional(),
      /** The client answers `app.command`: it reads and changes its look and comfort settings. */
      appTools: z.boolean().optional(),
    }),
    result: z.object({}),
  },
  'app.result': {
    params: AppResultSchema,
    result: z.object({}),
  },
  'preview.captureResult': {
    params: PreviewCaptureResultSchema,
    result: z.object({}),
  },
  'browser.result': {
    params: BrowserResultSchema,
    result: z.object({}),
  },
  'system.info': {
    params: z.object({}),
    result: z.object({
      serverVersion: z.string(),
      protocolVersion: z.number(),
      platform: z.enum(['win32', 'darwin', 'linux']),
      /**
       * For a paired phone only: where it can reach this computer now, as in the pairing code.
       * An address that came after the link opened (Tailscale switched on, another Wi-Fi) is
       * learnt from here instead of at the next connection.
       */
      hosts: z.array(z.string().min(1).max(253)).max(16).optional(),
    }),
  },
  'system.panicStop': {
    params: z.object({}),
    result: PanicStopResultSchema,
  },
  /**
   * Compare the running checkout against the GitHub default branch. The
   * server does the network call — the renderer's CSP deliberately talks to
   * one local server and nothing else. Every field is optional because each
   * half can be unknowable (packaged build without git; offline).
   */
  'system.updateCheck': {
    params: z.object({}),
    result: z.object({
      localCommit: z.string().optional(),
      remote: z
        .object({
          sha: z.string(),
          message: z.string(),
          date: z.string(),
        })
        .optional(),
      upToDate: z.boolean().optional(),
      error: z.string().optional(),
    }),
  },
  /**
   * Whether this build can send feedback. Builds without an inbox key report
   * `enabled: false`, and every entry point stays hidden. A server that
   * predates these methods answers `unknown method`, which means the same.
   */
  'feedback.status': {
    params: z.object({}),
    result: FeedbackStatusSchema,
  },
  /** Builds and redacts the payload without sending anything. */
  'feedback.preview': {
    params: FeedbackDraftSchema,
    result: FeedbackPreviewSchema,
  },
  /**
   * Sends one user-confirmed submission through the local server, which owns
   * the key and the abuse limits. Failures are results, not RPC errors, so
   * the dialog can show the reason and keep the text. A repeated
   * `submissionId` returns the earlier result instead of sending twice.
   */
  'feedback.submit': {
    params: FeedbackDraftSchema.extend({ submissionId: z.string().uuid() }),
    result: FeedbackSubmitResultSchema,
  },
  'providers.list': {
    params: z.object({}),
    result: z.object({
      providers: z.array(
        ProviderStatusSchema.extend({
          /** Whether the adapter accepts a key. No credential is returned. */
          apiKey: z.boolean().optional(),
          signOut: z.boolean().optional(),
        }),
      ),
    }),
  },
  /** Context settings applied when a session launches or resumes. */
  'providers.contextSettings': {
    params: z.object({}),
    result: ProviderContextSettingsMapSchema,
  },
  /** Replaces one provider's settings; sessions already running keep theirs. */
  'providers.updateContextSettings': {
    params: z.object({
      provider: ProviderIdSchema,
      settings: ProviderContextSettingsSchema,
    }),
    result: ProviderContextSettingsMapSchema,
  },
  /** The runtime each provider's default account launches through. */
  'providers.runtimeSettings': {
    params: z.object({}),
    result: ProviderRuntimeSettingsSchema,
  },
  /**
   * Chooses one of the provider's declared runtimes for its default account;
   * null returns it to the default runtime. Sessions already running keep theirs.
   */
  'providers.updateRuntimeSettings': {
    params: z.object({ provider: ProviderIdSchema, runtime: z.string().min(1).nullable() }),
    result: ProviderRuntimeSettingsSchema,
  },
  /** Every further account that has chosen a runtime of its own. */
  'providers.accountRuntimeSettings': {
    params: z.object({}),
    result: z.object({ accounts: z.array(AccountRuntimeSettingSchema) }),
  },
  /**
   * Chooses one of the provider's declared runtimes for a further account; null
   * returns it to the default runtime. Sessions already running keep theirs.
   */
  'providers.updateAccountRuntimeSetting': {
    params: AccountRuntimeSettingSchema.extend({ runtime: z.string().min(1).nullable() }),
    result: z.object({ accounts: z.array(AccountRuntimeSettingSchema) }),
  },
  /** Custom executables for built-in CLI providers, keyed by roster entry. */
  'providers.executablePaths': {
    params: z.object({}),
    result: z.record(z.string(), z.string()),
  },
  /** An empty path restores automatic discovery. Existing processes keep running. */
  'providers.updateExecutablePath': {
    params: z.object({ source: z.string().min(1).max(200), path: z.string().max(4096) }),
    result: z.record(z.string(), z.string()),
  },
  /** Every further account that has context settings of its own. */
  'providers.accountContextSettings': {
    params: z.object({}),
    result: z.object({ accounts: z.array(AccountContextSettingsSchema) }),
  },
  /**
   * Replaces a further account's own settings; empty settings make it follow
   * its provider's again. Sessions already running keep theirs.
   */
  'providers.updateAccountContextSettings': {
    params: AccountContextSettingsSchema,
    result: z.object({ accounts: z.array(AccountContextSettingsSchema) }),
  },
  /** Cached background release checks, separate from startup provider detection. */
  'providers.updates': {
    params: z.object({ refresh: z.boolean().optional() }),
    result: z.object({ updates: z.array(ProviderUpdateSchema) }),
  },
  /** The server selects the updater; the client can only name a supported provider. */
  'providers.update': {
    params: z.object({ provider: ProviderIdSchema, ...TerminalSizeSchema['shape'] }),
    result: z.object({ terminalId: TerminalIdSchema }),
  },
  /** User-owned protocol-compatible CLIs. Secrets never belong in these fields. */
  'harnesses.list': {
    params: z.object({}),
    result: z.object({ harnesses: z.array(CustomHarnessSchema) }),
  },
  'harnesses.upsert': {
    params: CustomHarnessSchema,
    result: z.object({ harness: CustomHarnessSchema }),
  },
  'harnesses.verify': {
    params: z.object({
      harness: CustomHarnessSchema,
      workspacePath: z.string().min(1).optional(),
    }),
    result: z.object({ verification: CustomHarnessVerificationSchema }),
  },
  'harnesses.remove': {
    params: z.object({ harnessId: z.string().min(1) }),
    result: z.object({}),
  },
  /**
   * Install a provider CLI in the background. The client only names the
   * target; the server resolves the install command from its own table, so no
   * command text ever crosses this boundary. The install runs in a real
   * terminal session — output and exit arrive on the usual `terminal.output`
   * and `terminal.exit` channels — so the user can be handed the live session
   * if the installer needs them. Fails when the target has no scriptable
   * install (the setup URL stays the fallback).
   */
  'providers.install': {
    params: z.object({
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      ...TerminalSizeSchema['shape'],
    }),
    result: z.object({ terminalId: TerminalIdSchema }),
  },
  /**
   * Launch a provider's own CLI in an interactive terminal session, for
   * providers whose sign-in lives inside that CLI (`setup.login ===
   * 'provider'`). Same boundary as `providers.install`: the client names the
   * target, the server resolves what to run from its own table, and no command
   * text ever crosses. The session speaks the usual `terminal.output`,
   * `terminal.input` and `terminal.exit` channels; asking again while one is
   * running reattaches instead of launching twice. Fails when the target's
   * sign-in is not provider-CLI-managed or the CLI is not installed.
   */
  'providers.launch': {
    params: z.object({
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      /** Sign in as this account: the CLI runs with its config folder. Absent means default. */
      accountId: AccountIdSchema.optional(),
      ...TerminalSizeSchema['shape'],
    }),
    result: z.object({ terminalId: TerminalIdSchema }),
  },
  'connections.list': {
    params: z.object({}),
    result: ModelConnectionListSchema,
  },
  'connections.upsert': {
    params: ModelConnectionSchema.omit({
      credentialConfigured: true,
      capabilities: true,
      problem: true,
    }),
    result: z.object({ connection: ModelConnectionSchema }),
  },
  'connections.setCredential': {
    params: z.object({ connectionId: z.string().min(1), apiKey: z.string().min(1) }),
    result: z.object({ credentialConfigured: z.literal(true) }),
  },
  'connections.remove': {
    params: z.object({ connectionId: z.string().min(1) }),
    result: z.object({}),
  },
  'connections.models': {
    params: z.object({ connectionId: z.string().min(1) }),
    result: ModelConnectionModelsSchema,
  },
  /**
   * `accountId` on `mcp.list`, `mcp.startOAuth`, `mcp.signOut`, `mcp.reconnect`
   * and `mcp.removeInherited` names one of the provider's accounts; absent
   * means the default account. The servers the provider inherits, their
   * sign-ins and its own configuration are that account's, read and changed in
   * its config folder, and only the project's chats on that account answer or
   * reconnect. TasteCode's own project servers (`mcp.add`, `mcp.update`,
   * `mcp.remove`) reach chats on every account. Their optional account selects
   * the inventory for resolving a phone's opaque ID. Older servers ignore it.
   */
  'mcp.list': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      accountId: AccountIdSchema.optional(),
      /**
       * Ask the provider itself: neither a running chat nor an earlier list answers. `loading`
       * until it did. Older servers ignore it.
       */
      fresh: z.boolean().optional(),
    }),
    result: z.object({
      capabilities: McpCapabilitiesSchema,
      servers: z.array(McpServerSchema),
      offers: z.array(McpOfferSchema).max(1000).optional(),
      /**
       * The provider is still collecting its servers, so an empty or partial
       * list is not final. An `mcp.changed` push follows when it settles.
       */
      loading: z.boolean().optional(),
    }),
  },
  /**
   * Slash commands and skills the provider runs itself. `threadId` lets the
   * server answer from that chat's live session. Older servers answer
   * `unknown method`, which clients treat as no commands.
   */
  'commands.list': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
    }),
    result: z.object({
      commands: z.array(ProviderCommandSchema),
      /** Discovery is still running; a `commands.changed` push follows. */
      loading: z.boolean(),
    }),
  },
  'mcp.add': {
    params: z.object({
      provider: ProviderIdSchema,
      /** Select the inventory used to resolve a phone's opaque id. The change remains project-wide. */
      accountId: AccountIdSchema.optional(),
      projectPath: z.string().min(1),
      server: McpServerConfigSchema,
    }),
    result: z.object({}),
  },
  'mcp.update': {
    params: z.object({
      provider: ProviderIdSchema,
      /** Select the inventory used to resolve a phone's opaque id. The change remains project-wide. */
      accountId: AccountIdSchema.optional(),
      projectPath: z.string().min(1),
      server: McpServerConfigSchema,
    }),
    result: z.object({}),
  },
  'mcp.remove': {
    params: z.object({
      provider: ProviderIdSchema,
      /** Select the inventory used to resolve a phone's opaque id. The change remains project-wide. */
      accountId: AccountIdSchema.optional(),
      projectPath: z.string().min(1),
      serverId: z.string().min(1),
    }),
    result: z.object({}),
  },
  /**
   * Adds a server for every project, or replaces what it runs. Those in `for` get it beside those
   * who have it already: a client that has not read every provider's list must not take it from
   * one. Running chats take it up once they are idle.
   *
   * Refused: a key for a provider without `keepsKeys`, and another address for a server that keeps
   * the key it has.
   */
  'mcp.saveShared': {
    params: z.object({
      server: SharedMcpServerSchema,
      /** Goes to the system's key store. Absent: the one the server has stays. */
      key: McpKeySchema.optional(),
    }),
    result: z.object({}),
  },
  /** Also deletes its key; an error that says so when the key store still has it. */
  'mcp.removeShared': {
    params: z.object({ serverId: z.string().min(1) }),
    result: z.object({}),
  },
  'mcp.reload': {
    params: z.object({ provider: ProviderIdSchema, projectPath: z.string().min(1) }),
    result: z.object({}),
  },
  'mcp.startOAuth': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      serverId: z.string().min(1),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({ loginId: z.string().min(1), authUrl: HttpUrlSchema }),
  },
  'mcp.cancelOAuth': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      serverId: z.string().min(1),
      loginId: z.string().min(1),
    }),
    result: z.object({}),
  },
  /** Clears the server's stored sign-in in the provider. An `mcp.changed` push follows. */
  'mcp.signOut': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      serverId: z.string().min(1),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({}),
  },
  /** Restarts the server's connection in the project's running chats. */
  'mcp.reconnect': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      serverId: z.string().min(1),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({}),
  },
  /**
   * Removes an inherited server from the provider's own configuration, which
   * every project and the provider's own tools share.
   */
  'mcp.removeInherited': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      serverId: z.string().min(1),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({}),
  },
  /**
   * `accountId` on the `skills.*` calls names one of the provider's accounts;
   * absent means the default account. The provider's own skills and their
   * on/off settings are that account's, read and written in its config folder.
   * `skills.installFromFolder` copies into the project, for every account, and
   * finds the new skill in that account's list. Older servers ignore the field
   * and answer for the default account.
   *
   * `projectPath` absent asks for the skills that come with the app and no
   * project's own: a chat with no folder has no project to name.
   */
  'skills.list': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1).optional(),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({
      capabilities: SkillCapabilitiesSchema,
      skills: z.array(SkillSchema),
      errors: z.array(SkillDiscoveryErrorSchema),
    }),
  },
  'skills.setEnabled': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      skillId: z.string().min(1),
      enabled: z.boolean(),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({ enabled: z.boolean() }),
  },
  'skills.installFromFolder': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string().min(1),
      folderPath: z.string().min(1),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({ skill: SkillSchema }),
  },
  'search.sessions': {
    params: z.object({
      query: z.string().trim().min(1),
      projectPath: z.string().min(1).optional(),
      provider: ProviderIdSchema.optional(),
      cursor: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    result: z.object({
      results: z.array(SessionSearchResultSchema),
      nextCursor: z.string().min(1).nullable(),
    }),
  },
  'pullRequests.list': {
    params: z.object({ refresh: z.boolean().optional() }),
    result: PullRequestListResultSchema,
  },
  /**
   * Install or authenticate the local GitHub CLI in an interactive terminal.
   * The renderer names only the fixed setup action; the server owns the
   * platform-specific command so this boundary cannot become a remote shell.
   */
  'pullRequests.setup': {
    params: z.object({
      action: z.enum(['install', 'login']),
      ...TerminalSizeSchema['shape'],
    }),
    result: z.object({ terminalId: TerminalIdSchema }),
  },
  'pullRequests.detail': {
    params: z.object({
      repository: GitHubRepositoryNameSchema,
      number: z.number().int().positive(),
      refresh: z.boolean().optional(),
    }),
    result: PullRequestDetailSchema,
  },
  'pullRequests.files': {
    params: z.object({
      repository: GitHubRepositoryNameSchema,
      number: z.number().int().positive(),
      expectedHeadOid: z.string().min(1),
      expectedBaseOid: z.string().min(1),
      page: z.number().int().min(1).max(100).optional(),
      refresh: z.boolean().optional(),
    }),
    result: PullRequestFilesResultSchema,
  },
  'pullRequests.metadataOptions': {
    params: z.object({
      repository: GitHubRepositoryNameSchema,
      refresh: z.boolean().optional(),
    }),
    result: PullRequestMetadataOptionsSchema,
  },
  'pullRequests.action': {
    params: z.object({
      repository: GitHubRepositoryNameSchema,
      number: z.number().int().positive(),
      action: PullRequestActionSchema,
      expectedRevision: z
        .object({ head: z.string().min(1), base: z.string().min(1), baseName: z.string().min(1) })
        .optional(),
    }),
    result: PullRequestActionResultSchema,
  },
  /**
   * The pull request whose head is a chat's checkout branch: the session's
   * private worktree when it has one, otherwise the project folder. Answers
   * from a short server cache unless `refresh`. Older servers answer
   * `unknown method`, which clients treat as no pull request.
   */
  'pullRequests.forCheckout': {
    params: z.object({
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
      refresh: z.boolean().optional(),
    }),
    result: CheckoutPullRequestResultSchema,
  },
  /**
   * Open a pull request from the checkout's pushed branch. The server owns
   * the gh command line and passes the body on stdin; it refuses the default
   * branch and a branch without an upstream.
   */
  'pullRequests.create': {
    params: PullRequestCreateSchema.extend({
      expectedCheckout,
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
    }),
    result: PullRequestCreateResultSchema,
  },
  /**
   * Put a pull request's branch into a project folder (`gh pr checkout`), from
   * a fork too. Refused while a chat works in that folder. `branch` is the
   * local branch gh made or switched to. Older servers answer `unknown method`.
   */
  'pullRequests.checkout': {
    params: z.object({
      expectedHeadOid: z
        .string()
        .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
        .optional(),
      expectedCheckout,
      path: z.string().min(1),
      repository: GitHubRepositoryNameSchema,
      number: z.number().int().positive(),
    }),
    result: z.object({ branch: z.string().min(1) }),
  },
  /**
   * Load a repository file or upload embedded as an image. The
   * renderer has no GitHub session, so the server fetches the bytes through
   * the authenticated CLI and private repositories render like public ones.
   */
  'pullRequests.image': {
    params: z.object({ url: PullRequestImageUrlSchema }),
    result: PullRequestImageSchema,
  },
  /**
   * Every `auth.*` call may name one of the provider's accounts; absent means
   * the default account. The server runs the vendor CLI with that account's
   * config folder, so signing in or out of one account leaves the others alone.
   */
  'auth.status': {
    params: z.object({
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      accountId: AccountIdSchema.optional(),
    }),
    result: AccountSchema.extend({ pendingLoginId: z.string().optional() }),
  },
  /**
   * Starts the vendor's real OAuth flow and returns the URL to open. The user
   * signs in on the vendor's own site; completion arrives on `auth.event`.
   */
  'auth.startLogin': {
    params: z.object({
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({ loginId: z.string().min(1), authUrl: HttpUrlSchema.optional() }),
  },
  'auth.cancelLogin': {
    params: z.object({
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      accountId: AccountIdSchema.optional(),
      loginId: z.string().min(1),
    }),
    result: z.object({}),
  },
  'auth.useApiKey': {
    params: z.object({
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      accountId: AccountIdSchema.optional(),
      apiKey: z.string().min(1),
    }),
    result: AccountSchema,
  },
  'auth.signOut': {
    params: z.object({
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({}),
  },
  /**
   * The accounts of every provider that declares `multipleAccounts`, or of
   * one provider. Each such provider lists its `default` account first.
   * `active` is the account a new chat starts on; absent means `default`.
   * Older servers answer `unknown method`, which clients treat as default only.
   */
  'accounts.list': {
    params: z.object({ provider: ProviderIdSchema.optional() }),
    result: z.object({
      accounts: z.array(ProviderAccountSchema),
      active: z.partialRecord(ProviderIdSchema, AccountIdSchema),
    }),
  },
  /**
   * Register another account. A `managed` home is a new folder under the
   * TasteCode data folder that starts with copies of the default account's
   * non-secret settings and never its sign-in. Sign in afterwards with
   * `auth.startLogin` and the new `accountId`.
   */
  'accounts.create': {
    params: z.object({
      provider: ProviderIdSchema,
      label: z.string().trim().min(1).max(80),
      home: ProviderAccountHomeSchema,
    }),
    result: z.object({ account: ProviderAccountSchema }),
  },
  'accounts.rename': {
    params: z.object({
      provider: ProviderIdSchema,
      accountId: AccountIdSchema,
      label: z.string().trim().min(1).max(80),
    }),
    result: z.object({ account: ProviderAccountSchema }),
  },
  /**
   * Unregister an account; chats pinned to it can no longer resume. Its folder
   * stays unless `deleteHome`, the user's separate, explicit request, which
   * only a managed folder honours: that signs the account out and erases its
   * local sessions. The default account cannot be removed.
   */
  'accounts.remove': {
    params: z.object({
      provider: ProviderIdSchema,
      accountId: AccountIdSchema,
      deleteHome: z.boolean().optional(),
    }),
    result: z.object({}),
  },
  /**
   * Config folders of providers that keep accounts apart by folder which a
   * CLI has used and which are not accounts yet, to offer as accounts. Add one
   * with `accounts.create` and an `existing` home.
   */
  'accounts.detect': {
    params: z.object({}),
    result: z.object({ found: z.array(DetectedAccountHomeSchema) }),
  },
  /** Choose the account new chats with this provider start on. */
  'accounts.setActive': {
    params: z.object({ provider: ProviderIdSchema, accountId: AccountIdSchema }),
    result: z.object({}),
  },
  /**
   * A provider's accounts as one pool: each account's plan, session and weekly
   * windows and resets, and the pool's combined capacity per window id. Built from
   * the limits the server already holds; it never asks a vendor. `recommended` is
   * the account a new chat would best start on (not at a limit, the soonest weekly
   * reset), for a client to preselect; nothing switches to it on its own.
   */
  'accounts.pool': {
    params: z.object({ provider: ProviderIdSchema }),
    result: z.object({
      provider: ProviderIdSchema,
      accounts: z.array(PoolAccountSchema),
      windows: z.array(PoolWindowTotalSchema),
      recommended: AccountIdSchema.optional(),
    }),
  },
  'workspace.info': {
    params: z.object({ path: z.string() }),
    result: z.object({
      branch: z.string().optional(),
      added: z.number(),
      removed: z.number(),
      dirtyFiles: z.number(),
    }),
  },
  'workspace.branches': {
    params: z.object({ path: z.string() }),
    result: z.object({
      branches: z.array(z.string()),
      tips: z.record(z.string(), z.string()).optional(),
    }),
  },
  'workspace.switchBranch': {
    params: z.object({ expectedCheckout, path: z.string(), branch: z.string().min(1) }),
    result: z.object({
      branch: z.string().optional(),
      added: z.number(),
      removed: z.number(),
      dirtyFiles: z.number(),
    }),
  },
  /** Structured staged, unstaged and untracked changes in the active checkout. */
  'workspace.diff': {
    params: z.object({
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
    }),
    result: SessionDiffSchema,
  },
  /**
   * Commit every tracked change in the active checkout, plus untracked files
   * when asked. The message travels on stdin, never as argv. Fails with a
   * readable detail when there is nothing to commit or a hook refuses.
   */
  'workspace.commit': {
    params: z.object({
      expectedCheckout,
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
      message: z
        .string()
        .min(1)
        .max(10_000)
        .refine((value) => value.trim().length > 0, 'expected a commit message'),
      includeUntracked: z.boolean(),
    }),
    result: z.object({
      /** Full hash of the new commit. */
      commit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, 'expected a commit hash'),
      branch: z.string().min(1).optional(),
    }),
  },
  /**
   * Commit only these files of the active checkout, as they are on disk, new and
   * deleted ones included; everything else stays as it was. The paths are the
   * repository's own, from its top folder, a renamed file by both its names. A
   * method of its own, so that a server from before it refuses and never commits
   * more than was asked. `without` keeps hunks of some of these files out; a hunk
   * that isn't there any more refuses the whole commit.
   */
  'workspace.commitFiles': {
    params: z.object({
      expectedCheckout,
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
      message: z
        .string()
        .min(1)
        .max(10_000)
        .refine((value) => value.trim().length > 0, 'expected a commit message'),
      files: z.array(z.string().min(1).max(4096)).min(1).max(50_000),
      without: leftOutHunks.optional(),
    }),
    result: z.object({
      /** Full hash of the new commit. */
      commit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, 'expected a commit hash'),
      branch: z.string().min(1).optional(),
    }),
  },
  /**
   * Take back the commit made last: its changes are uncommitted again, in place.
   * Refused when `commit` is not the last one any more, is on a remote already,
   * or is a merge.
   */
  'workspace.undoCommit': {
    params: z.object({
      expectedCheckout,
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
      /** Full hash of the commit, as `workspace.commit` gave it. */
      commit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, 'expected a commit hash'),
    }),
    result: z.object({}),
  },
  /**
   * Start a new local branch at the checkout's HEAD and switch to it, keeping
   * every uncommitted change in place (`git switch -c`). Refused when the name
   * is not a valid branch name or a branch of that name already exists.
   */
  'workspace.createBranch': {
    params: z.object({
      expectedCheckout,
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
      branch: z
        .string()
        .min(1)
        .max(200)
        .refine((value) => !value.startsWith('-'), 'expected a branch name'),
    }),
    result: z.object({ branch: z.string().min(1) }),
  },
  /**
   * Push the checkout's branch to its remote, setting the upstream on the
   * first push. Refused on a detached HEAD. Never forces.
   */
  'workspace.push': {
    params: z.object({
      expectedCheckout,
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
    }),
    result: z.object({
      branch: z.string().min(1),
      remote: z.string().min(1),
    }),
  },
  /**
   * Stop the commit or push that runs in the checkout, with every hook it
   * started; that request then fails. `stopped` is false when none runs.
   */
  'workspace.stopWrites': {
    params: z.object({
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
    }),
    result: z.object({ stopped: z.boolean() }),
  },
  /** `accountId` asks as that account, whose plan may offer other models. Absent means default. */
  'models.list': {
    params: z.object({
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({ models: z.array(ModelSchema) }),
  },
  /**
   * The models the user hid from the model picker, as the desktop resolves its
   * visibility settings: choice keys (`<source>:<URI-encoded model id>`, the
   * source being `provider`, `provider:agent`, `api:connection` or
   * `custom:provider`). Other clients offer only the models not listed, so a
   * chat never moves to a model the desktop would refuse to run.
   */
  'models.hidden': {
    params: z.object({}),
    result: z.object({ keys: z.array(z.string()) }),
  },
  'models.setHidden': {
    params: z.object({ keys: z.array(z.string()).max(10_000) }),
    result: z.object({}),
  },
  /**
   * The providers the user added on the desktop, which are the only ones it
   * shows or starts: a direct provider by its id (`codex`), an ACP agent by
   * `acp:<agent>`. API connections and custom models are not part of it.
   * `null` until a desktop saved one; other clients then offer every source.
   */
  'providers.roster': {
    params: z.object({}),
    result: z.object({ keys: z.array(z.string()).nullable() }),
  },
  'providers.setRoster': {
    params: z.object({ keys: z.array(z.string().min(1).max(200)).max(1_000) }),
    result: z.object({}),
  },
  /**
   * The desktop's latest new-chat model and permission selection. `null` until
   * a desktop saved one; paired phones seed New Chat from it.
   */
  'composer.defaults': {
    params: z.object({}),
    result: z.object({ defaults: ComposerDefaultsSchema.nullable() }),
  },
  'composer.setDefaults': {
    params: z.object({ defaults: ComposerDefaultsSchema }),
    result: z.object({}),
  },
  /** Model policy for short product-owned writing tasks. */
  'backgroundModel.settings': {
    params: z.object({}),
    result: BackgroundModelSettingsSchema,
  },
  'backgroundModel.updateSettings': {
    params: BackgroundModelPreferenceSchema,
    result: BackgroundModelSettingsSchema,
  },
  'backgroundModel.generateTitle': {
    params: z.object({
      threadId: z.string().min(1),
      prompt: z.string().trim().min(1).max(40_000),
      expectedTitle: z.string().min(1).max(200),
    }),
    result: z.object({ title: z.string().min(1).max(200), applied: z.boolean() }),
  },
  'backgroundModel.generateCommitMessage': {
    params: z.object({
      projectPath: z.string().min(1),
      threadId: z.string().min(1).optional(),
      /** Only these files' changes, as `workspace.commitFiles` names them; absent: all. */
      files: z.array(z.string().min(1).max(4096)).min(1).max(50_000).optional(),
      without: leftOutHunks.optional(),
    }),
    result: z.object({ message: z.string().min(1).max(2_000) }),
  },
  /**
   * Whether this provider can accept a recorded clip. Availability is account-
   * and binary-specific, so the renderer asks instead of inferring it from a mic API.
   */
  'voice.status': {
    params: z.object({ provider: ProviderIdSchema }),
    result: z.object({
      available: z.boolean(),
      reason: z
        .enum(['provider_unsupported', 'sign_in_required', 'unsupported_auth', 'codex_too_old'])
        .optional(),
    }),
  },
  /** A normalized clip. The server and Codex adapter validate the WAV again. */
  'voice.transcribe': {
    params: z.object({
      requestId: z.string().uuid(),
      provider: z.literal('codex'),
      audioBase64: z
        .string()
        .min(1)
        .max(13_981_016)
        .regex(/^[A-Za-z0-9+/]*={0,2}$/),
      mimeType: z.literal('audio/wav'),
      sampleRateHz: z.literal(24_000),
      durationMs: z.number().int().positive().max(120_000),
    }),
    result: z.object({ text: z.string() }),
  },
  'voice.cancel': {
    params: z.object({ requestId: z.string().uuid() }),
    result: z.object({}),
  },
  /**
   * Agents reachable over ACP, and whether each one is actually on this
   * machine. The list is the server's to answer because only it can look.
   */
  'acp.agents': {
    params: z.object({}),
    result: z.object({
      agents: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          installed: z.boolean(),
          /** True when we captured and read this agent's frames ourselves. */
          verified: z.boolean(),
          install: z.string().optional(),
          setup: ProviderSetupSchema,
          /**
           * Why sign-in or use is impaired right now, in language we can show
           * the user directly — e.g. a vendor discontinuing a login path.
           * Mirrors `ProviderStatus.problem`.
           */
          problem: z.string().optional(),
          /** Who makes the agent, as the vendor names itself. */
          maker: z.string().optional(),
          /** True when `auth.signOut` can sign this agent out; otherwise its CLI does. */
          signOut: z.boolean().optional(),
        }),
      ),
    }),
  },
  /**
   * What other apps saved on this computer. Ask again while a source says
   * `scanning`: a first scan of a large history outlasts any one request.
   */
  'chatImport.scan': {
    params: z.object({}),
    result: ChatImportScanSchema,
  },
  /**
   * Starts importing chats from the last scan and replies at once. Progress
   * arrives on `chatImport.progress`, because a large import outlasts a request.
   */
  'chatImport.start': {
    params: z.union([
      z.object({ chats: z.array(z.string()).min(1).max(20_000) }),
      z.strictObject({ workspace: z.literal('t3-code') }),
    ]),
    result: ChatImportJobSchema,
  },
  /**
   * Stops the import under way after the chat it is on; what it brought in stays. The
   * finished job (with `stopped`) arrives on `chatImport.progress`. No import running: null.
   */
  'chatImport.stop': {
    params: z.object({}),
    result: ChatImportJobSchema.nullable(),
  },
  /**
   * Projects and sessions the server knows about. These replace what the
   * renderer used to keep in localStorage, where a reload could destroy it.
   */
  'projects.list': {
    params: z.object({}),
    result: z.object({
      projects: z.array(
        z.object({
          path: z.string(),
          name: z.string(),
          pinned: z.boolean(),
          createdAt: z.number(),
          /**
           * A folder the server made for a chat started without a project
           * (`projects.createChatFolder`). Clients list its chats on their own
           * rather than as a project of their own.
           */
          chat: z.boolean().optional(),
          /**
           * The project's folder is not there (moved, renamed or deleted) as
           * the server last looked: its chats cannot start or resume until it
           * comes back. The server looks again from time to time and announces
           * `projects.changed` when this flips. Absent while the folder is
           * there, and from servers that predate it.
           */
          missing: z.boolean().optional(),
          sessions: z.array(ProjectSessionSchema),
        }),
      ),
      /**
       * The list's revision: `projects.changed` with the next revision and
       * `sessions` carries what changed since. Absent when the server cannot
       * name one (older servers, or a list newer than its last change).
       */
      revision: z.number().int().nonnegative().optional(),
    }),
  },
  /**
   * List the folders inside one folder on this computer, so a client without
   * a native folder picker (a paired phone) can choose a project. Hidden
   * folders and files are left out. Absent `path` starts at the home folder.
   */
  'projects.browse': {
    params: z.object({ path: z.string().min(1).max(4096).optional() }),
    result: ProjectBrowseResultSchema,
  },
  'projects.add': {
    params: z.object({ path: z.string(), name: z.string().optional() }),
    result: z.object({
      path: z.string(),
      name: z.string(),
      pinned: z.boolean(),
      createdAt: z.number(),
    }),
  },
  /**
   * Make a new, empty folder for a chat that belongs to no project and
   * register it as a project, so the chat can start there. The server names
   * it after the date and two random words, inside its own data folder.
   */
  'projects.createChatFolder': {
    params: z.object({}),
    result: z.object({
      path: z.string(),
      name: z.string(),
      pinned: z.boolean(),
      createdAt: z.number(),
      chat: z.literal(true),
    }),
  },
  'projects.pin': {
    params: z.object({ path: z.string(), pinned: z.boolean() }),
    result: z.object({}),
  },
  'projects.rename': {
    params: z.object({ path: z.string(), name: z.string() }),
    result: z.object({}),
  },
  'projects.remove': {
    params: z.object({ path: z.string() }),
    result: z.object({}),
  },
  /** Open the platform-selected shell in a session checkout or registered project. */
  'terminal.open': {
    params: z.union([
      z
        .object({
          threadId: z.string().min(1),
          terminalKey: z.string().min(1).max(200).optional(),
          ...TerminalSizeSchema['shape'],
        })
        .strict(),
      z
        .object({
          projectPath: z.string().min(1),
          terminalKey: z.string().min(1).max(200).optional(),
          ...TerminalSizeSchema['shape'],
        })
        .strict(),
    ]),
    result: z.object({ terminalId: TerminalIdSchema }),
  },
  /** Subscriptions are per connection. Windows still receive their usual broadcasts. */
  'terminal.watch': {
    params: z.object({ terminalId: TerminalIdSchema }),
    result: TerminalStatusSchema.extend({ ...TerminalSizeSchema.shape }),
  },
  'terminal.unwatch': {
    params: z.object({ terminalId: TerminalIdSchema }),
    result: z.object({}),
  },
  'terminal.list': {
    params: TerminalScopeSchema,
    result: z.object({
      terminals: z.array(
        z.object({
          terminalId: TerminalIdSchema,
          name: z.string(),
          running: z.boolean(),
          foreground: z.string().optional(),
          run: z.string().optional(),
          openedOn: z
            .object({ kind: z.enum(['computer', 'here', 'phone']), name: z.string().optional() })
            .optional(),
        }),
      ),
    }),
  },
  'terminal.run': {
    params: TerminalScopeSchema.extend({ run: z.string().min(1), ...TerminalSizeSchema.shape }),
    result: z.object({ terminalId: TerminalIdSchema }),
  },
  'terminal.scripts': {
    params: TerminalScopeSchema,
    result: z.object({
      scripts: z.array(
        z.object({ name: z.string(), run: z.string(), does: z.string().optional() }),
      ),
    }),
  },
  'terminal.input': {
    params: z.object({ terminalId: TerminalIdSchema, data: z.string().max(65_536) }),
    result: z.object({}),
  },
  'terminal.resize': {
    params: z.object({ terminalId: TerminalIdSchema, ...TerminalSizeSchema['shape'] }),
    result: z.object({}),
  },
  'terminal.close': {
    params: z.object({ terminalId: TerminalIdSchema }),
    result: z.object({}),
  },
  /** Recover a terminal job after output or completion was missed on reconnect. */
  'terminal.status': {
    params: z.object({ terminalId: TerminalIdSchema }),
    result: TerminalStatusSchema,
  },
  /**
   * Renew short provider notification leases while a settings view is visible.
   * `accountId` watches that account's own skills and servers, as `skills.list`
   * and `mcp.list` read them; absent means the default account.
   */
  'providers.watch': {
    params: z.object({
      provider: ProviderIdSchema,
      projectPath: z.string(),
      targets: z.array(z.enum(['skills', 'mcp', 'commands'])).max(3),
      accountId: AccountIdSchema.optional(),
    }),
    result: z.object({ expiresInMs: z.number().int().positive() }),
  },
  /** Materialize a browser clipboard image where the local agents can read it. */
  'attachments.saveImage': {
    params: z.object({
      mimeType: z.string(),
      data: z.string().max(34_952_536),
      piece: z
        .object({
          id: z.string().uuid(),
          offset: z.number().int().min(0).max(34952536),
          last: z.boolean(),
        })
        .optional(),
    }),
    result: z.object({ path: z.string(), next: z.number().int().optional() }),
  },
  /**
   * Keep a voice message where the local agents can read it: mono 16-bit PCM WAV at 24 kHz, at
   * most two minutes. Its path goes among the turn's attachments; the file's name says how long
   * it is (voice-message.ts).
   */
  'attachments.saveVoice': {
    params: z.object({ data: z.string().min(1).max(13_981_016) }),
    result: z.object({ path: z.string() }),
  },
  /**
   * An image or a voice message one of a chat's messages attached, for a client
   * that cannot read this computer's files (a paired phone). Only a path the
   * chat's messages name is readable, and only as one of those two.
   */
  'attachments.read': {
    params: z.object({ threadId: z.string().min(1), path: z.string().min(1).max(4096) }),
    result: z.object({ mimeType: z.string(), data: z.string() }),
  },
  'thread.rename': {
    params: z.object({ threadId: z.string(), title: z.string() }),
    result: z.object({}),
  },
  'thread.pin': {
    params: z.object({ threadId: z.string().min(1), pinned: z.boolean() }),
    result: z.object({}),
  },
  /**
   * The chat's next prompt is being written: brings its agent back now, so the prompt does not
   * wait for that. The agent is asked nothing. Answered at once; what fails is said when the
   * prompt itself is sent.
   */
  'thread.prepare': {
    params: z.object({ threadId: z.string().min(1) }),
    result: z.object({}),
  },
  'thread.settle': {
    params: z.object({ threadId: z.string().min(1) }),
    result: z.object({ lifecycle: ThreadLifecycleSchema }),
  },
  'thread.unsettle': {
    /** `undo`: the archiving is taken back, so the chat keeps the place it had in the list
        instead of counting as just used. Older servers ignore it. */
    params: z.object({ threadId: z.string().min(1), undo: z.boolean().optional() }),
    result: z.object({ lifecycle: ThreadLifecycleSchema }),
  },
  'thread.snooze': {
    params: z.object({
      threadId: z.string().min(1),
      wakeAt: z.number().int().nonnegative(),
    }),
    result: z.object({ lifecycle: ThreadLifecycleSchema }),
  },
  'thread.unsnooze': {
    /** `undo`: as for `thread.unsettle`. */
    params: z.object({ threadId: z.string().min(1), undo: z.boolean().optional() }),
    result: z.object({ lifecycle: ThreadLifecycleSchema }),
  },
  'thread.setKeepActive': {
    params: z.object({ threadId: z.string().min(1), keepActive: z.boolean() }),
    result: z.object({ lifecycle: ThreadLifecycleSchema }),
  },
  'thread.delete': {
    params: z.object({ threadId: z.string() }),
    result: z.object({}),
  },
  /**
   * Everything that has happened in a thread, so reopening it shows the
   * conversation rather than an empty pane. `afterSeq` asks only for the tail,
   * which is what a client that fell behind needs. A tail too long for one answer, or
   * one behind a rewrite, is answered with `reset` and the newest page instead.
   *
   * Pages and tails send long steps shortened (`Item.shortened`, `diff.updated`'s
   * `shortened`); `thread.item` and `thread.turnDiff` read one whole.
   */
  'thread.history': {
    params: z
      .object({
        threadId: z.string(),
        afterSeq: z.number().optional(),
        /**
         * Read without marking the chat read, as a prefetch before the user opens
         * it does. A server that does not know it marks the chat read as before.
         */
        peek: z.boolean().optional(),
        /** Opt in to pages of the newest turns. Omit before for the newest page. */
        page: z
          .object({
            before: z.string().min(1).max(512).optional(),
            turnLimit: z.number().int().min(1).max(100).optional(),
          })
          .optional(),
      })
      .refine((value) => value.page === undefined || value.afterSeq === undefined, {
        message: 'Backward history pages cannot be combined with forward replay',
      }),
    result: z.object({
      events: z.array(z.object({ seq: z.number(), event: DomainEventSchema })),
      running: z.boolean(),
      /** The chat's last turn is running outside TasteCode (see the sidebar's `runningElsewhere`). */
      runningElsewhere: z.boolean().optional(),
      /** Older provider turns were found; replace the partial client history. */
      reset: z.boolean().optional(),
      /** Effective access mode used when this task resumes. */
      approval: ApprovalModeSchema.optional(),
      /** Absent on servers without paging. Cursors are opaque and thread-scoped.
       * Pages end between turns where they can. They are bounded by size as well as by
       * turns, so a turn of many steps spans several pages; a page that begins inside a
       * turn repeats that turn's `turn.started` first. An item whose rows lie on both
       * sides of a cut is on both pages, whole on the newer one. A rewrite invalidates
       * cursors and returns reset instead of silently mixing history revisions.
       */
      page: z
        .object({
          olderCursor: z.string().min(1).max(512).nullable(),
          /** Stable upper bound used to reconcile live events during paging. */
          snapshotSeq: z.number().int().nonnegative(),
          /**
           * Set when the page begins inside a turn: that turn's prompt, if it has one. Its own
           * place is on an older page; until that one is loaded it stands above everything shown.
           */
          opening: z.array(z.object({ seq: z.number(), event: DomainEventSchema })).optional(),
        })
        .optional(),
    }),
  },
  /** One step of a chat whole, as `thread.history` sent it shortened. */
  'thread.item': {
    params: z.object({ threadId: z.string().min(1), itemId: z.string().min(1) }),
    result: z.object({ item: ItemSchema }),
  },
  /** A turn's whole diff, as `thread.history` sent it shortened. */
  'thread.turnDiff': {
    params: z.object({ threadId: z.string().min(1), turnId: z.string().min(1) }),
    result: z.object({ version: z.string().optional(), diff: z.string() }),
  },
  /**
   * The sub-agents TasteCode started for a chat, newest first, including those
   * whose rows sit on transcript pages the client has not loaded. Sub-agents
   * an engine runs itself are not listed; their rows in the transcript are
   * all there is of them.
   */
  'thread.subagents': {
    params: z.object({ threadId: z.string().min(1) }),
    result: z.object({ subagents: z.array(ThreadSubagentSchema) }),
  },
  /**
   * A native sub-agent's read-only saved conversation; empty when unavailable. A long
   * one is cut to its newest items, and `omitted` counts the older ones left out.
   * `agentId`: that of one agent of the workflow the row shows (`WorkflowAgent.transcriptId`).
   */
  'thread.subagentTranscript': {
    params: z.object({
      threadId: z.string().min(1),
      itemId: z.string().min(1),
      agentId: z.string().min(1).max(200).optional(),
    }),
    result: z.object({
      items: z.array(ItemSchema),
      omitted: z.number().int().positive().optional(),
    }),
  },
  /**
   * Ends one sub-agent the chat's engine runs itself (`capabilities.subagentStop`), named by
   * the row that started it; the chat's own turn goes on. One that has ended is left as it is.
   * A sub-agent TasteCode started has a chat of its own, which `thread.interrupt` stops.
   */
  'thread.stopSubagent': {
    params: z.object({ threadId: z.string().min(1), itemId: z.string().min(1) }),
    result: z.object({}),
  },
  /** What a chat works towards, or null when it is on its own. */
  'thread.until': {
    params: z.object({ threadId: z.string().min(1) }),
    result: z.object({ until: ThreadUntilSchema.nullable() }),
  },
  /**
   * Works until a command passes: whenever the chat's agent has finished and nothing waits,
   * the command runs in the chat's folder, and while it fails its output goes to the agent as
   * the next prompt, `rounds` times at most. Takes the place of the one the chat had. It
   * uses the user's plan with nobody there, so only the app's own window may ask for it.
   */
  'thread.setUntil': {
    params: z.object({
      threadId: z.string().min(1),
      command: z.string().trim().min(1).max(2_000),
      rounds: z.number().int().min(1).max(UNTIL_MAX_ROUNDS).optional(),
    }),
    result: z.object({ until: ThreadUntilSchema }),
  },
  /** Ends it, and the command with it; the agent's turn goes on. */
  'thread.stopUntil': {
    params: z.object({ threadId: z.string().min(1) }),
    result: z.object({}),
  },
  /**
   * Has another agent look over what one finished turn changed: a sub-agent held to reading,
   * with the turn's request, answer and changes as its task. Its row carries `subagent.check`
   * and the checked turn's id, and changes as any sub-agent's does; `subagent.changedFiles`
   * names what it changed all the same. It uses the user's plan, so only the app's own window
   * may ask for it.
   */
  'thread.checkTurn': {
    params: z.object({
      threadId: z.string().min(1),
      turnId: z.string().min(1),
      provider: ProviderIdSchema,
      agent: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
      effort: z.string().min(1).optional(),
    }),
    result: z.object({ itemId: z.string().min(1) }),
  },
  /** Stops a running check; one that has ended is left as it is. */
  'thread.stopCheck': {
    params: z.object({ threadId: z.string().min(1), itemId: z.string().min(1) }),
    result: z.object({}),
  },
  'thread.diff': {
    params: z.object({ threadId: z.string() }),
    result: SessionDiffSchema,
  },
  /** Reverse only the exact file patch represented by one completed turn's edit block. */
  'thread.undoTurnChanges': {
    params: z.object({
      expectedVersion: z.string().min(1).optional(),
      threadId: z.string(),
      turnId: z.string(),
      expectedDiff: z
        .string()
        .min(1)
        .max(64 * 1024 * 1024),
    }),
    /** `undo`: what `thread.putBackTurnChanges` takes to put the changes back, while it can. */
    result: z.object({ undo: z.string().min(1).optional() }),
  },
  /**
   * Puts back what `thread.undoTurnChanges` took out, with the `undo` it answered. Good until
   * the chat's next turn starts; refused, with nothing written, when the files changed since so
   * that it no longer applies.
   */
  'thread.putBackTurnChanges': {
    params: z.object({ threadId: z.string(), undo: z.string().min(1) }),
    result: z.object({}),
  },
  'thread.reviewHunk': {
    params: z.object({
      threadId: z.string(),
      version: z.string().min(1),
      path: z.string().min(1),
      hunkId: z.string().min(1),
      decision: DiffDecisionSchema,
    }),
    /** `undo`: after a reject, what `thread.undoReview` takes to put the hunk back. */
    result: z.object({ diff: SessionDiffSchema, undo: z.string().min(1).optional() }),
  },
  'thread.reviewFile': {
    params: z.object({
      threadId: z.string(),
      version: z.string().min(1),
      path: z.string().min(1),
      decision: DiffDecisionSchema,
    }),
    /** `undo`: after a reject, what `thread.undoReview` takes to put the file back. */
    result: z.object({ diff: SessionDiffSchema, undo: z.string().min(1).optional() }),
  },
  /**
   * Puts back what one reject of a hunk or a file took out, with the `undo` it answered.
   * Good until the chat's next turn starts; refused, with nothing written, when the files
   * changed since so that it no longer applies.
   */
  'thread.undoReview': {
    params: z.object({ threadId: z.string(), undo: z.string().min(1) }),
    result: z.object({ diff: SessionDiffSchema }),
  },
  /** What the user has looked at of these changed files, in the chat's checkout as it is now. */
  'thread.seenChanges': {
    params: z.object({ threadId: z.string(), paths: z.array(z.string().min(1)).max(5000) }),
    result: z.object({ files: z.array(SeenChangeSchema) }),
  },
  /**
   * Notes what the user looked at (`seen`: the content by the id it was shown with; one that
   * changed since stays as it was), or that a file is new to them again (`unseen`). With the
   * `undo` a mark answered, what that mark replaced is put back instead; where it isn't kept any
   * more (it is for a short time), `unseen` counts.
   */
  'thread.markChanges': {
    params: z.object({
      threadId: z.string(),
      seen: z.array(z.object({ path: z.string().min(1), id: z.string().min(1) })).max(5000),
      unseen: z.array(z.string().min(1)).max(5000),
      undo: z.string().min(1).optional(),
    }),
    /** The named files as they stand now; `undo` takes the mark back. */
    result: z.object({ files: z.array(SeenChangeSchema), undo: z.string().optional() }),
  },
  /** What is new in one file since it was looked at, as hunks; null when that can't be told. */
  'thread.changesSince': {
    params: z.object({ threadId: z.string(), path: z.string().min(1) }),
    result: z.object({ patch: z.string().nullable() }),
  },
  /** Persistent token totals, with money only when the provider reports it. */
  'usage.summary': {
    params: z.union([
      /** A chat's own account is implied by the chat. */
      z.object({ threadId: z.string(), intent: UsageReadIntentSchema.optional() }),
      z.object({
        provider: ProviderIdSchema,
        /** Absent means the default account. */
        accountId: AccountIdSchema.optional(),
        intent: UsageReadIntentSchema.optional(),
      }),
    ]),
    result: UsageSummaryResultSchema,
  },
  /**
   * Local, model-attributed usage history. Dollar values are API-equivalent
   * estimates, and pricing coverage is returned with the estimate so clients
   * can show when a model could not be priced.
   */
  'usage.history': {
    params: z.object({
      range: UsageHistoryRangeSchema,
      refresh: z.boolean().optional(),
      /** Only this provider account's usage. Absent means every account. */
      account: z.object({ provider: ProviderIdSchema, accountId: AccountIdSchema }).optional(),
    }),
    result: UsageHistoryResultSchema,
  },
  /** Read-only totals over this app's own chats, for the profile page. */
  'profile.stats': {
    params: z.object({
      /** IANA time zone the days are counted in; absent means the server's own. */
      timeZone: z.string().min(1).max(80).optional(),
    }),
    result: ProfileStatsSchema,
  },
  /** Clears the generated local usage index and starts a cold background scan. */
  'usage.resetHistory': {
    params: z.object({}),
    result: z.object({ started: z.literal(true) }),
  },
  /**
   * Open the account's own CLI at its limit-reset dialog (`Capabilities.limitResetCommand`)
   * in a terminal, for the person to read and confirm there. Refused unless a limit window
   * of that account is full, and while one is already open for it. The app spends nothing:
   * it reads the account's limits again when the terminal closes.
   */
  'usage.openLimitReset': {
    params: z.object({
      provider: ProviderIdSchema,
      /** Absent means the default account. */
      accountId: AccountIdSchema.optional(),
      ...TerminalSizeSchema['shape'],
    }),
    result: z.object({ terminalId: TerminalIdSchema }),
  },
  /**
   * Spend one earned rate-limit reset. The provider must have declared a
   * `consume-reset` limit row. Callers generate a UUID and reuse it when
   * retrying the same attempt.
   */
  'usage.consumeReset': {
    params: z.object({
      provider: ProviderIdSchema,
      /** The account whose reset is spent. Absent means the default account. */
      accountId: AccountIdSchema.optional(),
      idempotencyKey: z.string().uuid(),
      creditId: z.string().min(1).optional(),
    }),
    result: z.object({
      outcome: z.enum(['reset', 'nothingToReset', 'noCredit', 'alreadyRedeemed']),
    }),
  },
  /** Start a temporary conversation forked from the current main chat. */
  'sideChat.start': {
    params: z.object({
      parentThreadId: z.string().min(1),
      model: z.string().min(1).optional(),
      serviceTier: z.string().min(1).optional(),
      effort: z.string().min(1).optional(),
      approval: ApprovalModeSchema.optional(),
    }),
    result: z.object({ threadId: z.string().min(1) }),
  },
  /** Dispose the provider session and erase its temporary transcript. */
  'sideChat.close': {
    params: z.object({ threadId: z.string().min(1) }),
    result: z.object({}),
  },
  'thread.start': {
    params: z
      .object({
        firstPrompt: z
          .string()
          .regex(/^local:[0-9a-f-]{36}$/i)
          .optional(),
        provider: ProviderIdSchema,
        /**
         * Which ACP agent to launch, when `provider` is `acp`. ACP is one
         * integration serving many agents, so the provider alone does not say
         * which binary to spawn.
         */
        agent: z.string().optional(),
        /** Server-owned model connection selected when `provider` is `api`. */
        connectionId: z.string().min(1).optional(),
        /**
         * The provider account to pin this chat to, for providers that
         * declare `multipleAccounts`. Absent means the provider's active account.
         */
        accountId: AccountIdSchema.optional(),
        /**
         * An earlier chat this one carries on, such as on another account
         * after a usage limit. The server gives the new session that chat's
         * conversation as context and leaves the earlier chat as it was.
         */
        continueFrom: z.string().min(1).optional(),
        workspacePath: z.string(),
        model: z.string().optional(),
        serviceTier: z.string().optional(),
        effort: z.string().optional(),
        approval: ApprovalModeSchema.optional(),
        questions: QuestionSettingsSchema.optional(),
        /**
         * Give this session a private git worktree instead of the project folder
         * itself. Two agents in one directory overwrite each other, and the
         * second to write wins silently.
         */
        isolate: z.boolean().optional(),
        /** Local branch used atomically for a shared or isolated checkout. */
        baseRef: z.string().min(1).max(1024).optional(),
      })
      .superRefine((request, context) => {
        if ((request.provider === 'api') !== Boolean(request.connectionId)) {
          context.addIssue({
            code: 'custom',
            path: ['connectionId'],
            message: 'connectionId is required only for api sessions',
          })
        }
      }),
    result: z.object({
      threadId: z.string(),
      /**
       * Set when `continueFrom` names a chat with a checkout of its own that
       * held uncommitted changes: they were copied into the new chat's
       * checkout, or could not be and are still in `keptIn`, the earlier
       * chat's checkout. That checkout is left as it was either way.
       */
      earlierChanges: z
        .discriminatedUnion('carried', [
          z.object({ carried: z.literal(true) }),
          z.object({ carried: z.literal(false), keptIn: z.string().min(1) }),
        ])
        .optional(),
    }),
  },
  /**
   * Move an open chat to another provider, agent or account. The chat keeps
   * its id, conversation and checkout; a new session starts there, and only
   * once it is running does the earlier one stop, so a failure leaves the chat
   * as it was. The next prompt carries the conversation so far as context.
   * Refused while a turn runs, prompts are queued, or a Design run is active.
   */
  'thread.changeProvider': {
    params: z.object({
      threadId: z.string(),
      provider: ProviderIdSchema,
      /** Which ACP agent or custom harness, when the provider runs several. */
      agent: z.string().min(1).optional(),
      /** Absent means the account a new chat with the provider starts on. */
      accountId: AccountIdSchema.optional(),
      model: z.string().optional(),
      serviceTier: z.string().optional(),
      effort: z.string().optional(),
      approval: ApprovalModeSchema.optional(),
      /**
       * For another account of the chat's own agent while a turn runs: `afterTurn` keeps the
       * pick and moves the chat when the turn has ended, `stop` stops the turn and then moves
       * it. The account the chat is on takes such a pick back. Absent, a running turn refuses.
       */
      when: z.enum(['afterTurn', 'stop']).optional(),
    }),
    /** `waiting`: the chat moves by itself once its turn has ended. */
    result: z.object({ waiting: z.literal(true).optional() }),
  },
  /**
   * Points this session can be returned to. One is taken before every turn
   * that could write, so going back is possible without having planned for it.
   */
  'thread.checkpoints': {
    params: z.object({ threadId: z.string() }),
    result: z.object({
      checkpoints: z.array(
        z.object({
          id: z.number(),
          seq: z.number(),
          label: z.string(),
          createdAt: z.number(),
        }),
      ),
    }),
  },
  /** What the agent has changed since a checkpoint, so a restore is informed. */
  'thread.changedSince': {
    params: z.object({ threadId: z.string(), checkpointId: z.number() }),
    result: z.object({ version: z.string().optional(), files: z.array(z.string()) }),
  },
  /**
   * Put files and conversation back to a checkpoint. Whatever is replaced is
   * itself saved first, so no restore reaches a state nobody can get back to.
   */
  'thread.restore': {
    params: z.object({
      expectedVersion: z.string().min(1).optional(),
      threadId: z.string(),
      checkpointId: z.number(),
    }),
    result: z.object({ undo: z.string().min(1) }),
  },
  /** Reverse the latest restore using the opaque token it returned. */
  'thread.undoRestore': {
    params: z.object({ threadId: z.string(), undo: z.string().min(1) }),
    result: z.object({}),
  },
  /**
   * Whether a session's private checkout holds work nobody has committed.
   * `unchecked`: git could not say (it took too long, or failed), so `uncommitted`
   * is true for safety, not because something was found.
   */
  'thread.unsavedWork': {
    params: z.object({ threadId: z.string() }),
    result: z.object({
      isolated: z.boolean(),
      uncommitted: z.boolean(),
      unchecked: z.literal(true).optional(),
    }),
  },
  /**
   * Remove a session's private checkout. Fails when it holds uncommitted work
   * unless `force`, which is the user saying to discard it.
   */
  'thread.discardWorktree': {
    params: z.object({ threadId: z.string(), force: z.boolean().optional() }),
    result: z.object({}),
  },
  /**
   * Whether this server runs groups of runs (`runGroups.*`). Off unless the
   * server was started with the feature turned on; a client shows no entry
   * point while it is off. A server that predates these methods answers
   * `unknown method`, which means the same.
   */
  'runGroups.status': {
    params: z.object({}),
    result: z.object({ enabled: z.boolean() }),
  },
  /**
   * Give one prompt to several runs at once. Each run is a chat of its own in
   * a private checkout on its own branch, all made from `baseRef` (or where
   * the project is), on the agent, account and model its setup names. A run
   * that cannot start is kept in the group as failed, with its reason; the
   * others go on. Refused while the feature is off.
   */
  'runGroups.start': {
    params: z.object({
      projectPath: z.string().min(1),
      prompt: z
        .string()
        .min(1)
        .max(RUN_GROUP_PROMPT_MAX)
        .refine((value) => value.trim().length > 0, 'expected a prompt'),
      baseRef: z.string().min(1).max(1024).optional(),
      approval: ApprovalModeSchema.optional(),
      runs: z.array(RunGroupRunSetupSchema).min(1).max(RUN_GROUP_MAX_RUNS),
      /** The chat the prompt was typed in. */
      sourceThreadId: z.string().min(1).optional(),
    }),
    result: z.object({ group: RunGroupSchema }),
  },
  /**
   * The stored groups, newest first, each run with its state and result read now. With
   * `groupIds`, only those and the groups a run of which works now: what a client that
   * knows the rest asks while it waits for the runs.
   */
  'runGroups.list': {
    params: z.object({
      projectPath: z.string().min(1).optional(),
      groupIds: z.array(z.string().min(1)).max(1_000).optional(),
    }),
    result: z.object({ groups: z.array(RunGroupSchema) }),
  },
  /**
   * Remove one run's private checkout, the way any chat's checkout is discarded:
   * its chat is closed (the transcript is kept), its branch stays, and so do the
   * other runs. Its uncommitted and untracked work is first saved as a commit on
   * its branch; when that cannot be done the checkout stays and the call fails.
   * `force` is accepted for older clients and no longer throws work away.
   */
  'runGroups.removeCheckout': {
    params: z.object({
      groupId: z.string().min(1),
      threadId: z.string().min(1),
      force: z.boolean().optional(),
    }),
    result: z.object({ group: RunGroupSchema }),
  },
  /** Stop every run of the group that is still working; finished runs stay as they are. */
  'runGroups.stop': {
    params: z.object({ groupId: z.string().min(1) }),
    result: z.object({ group: RunGroupSchema }),
  },
  /**
   * Keep one run. Every run of the group is stopped first and the server waits for
   * the stops. The kept run's changes since its start commit (committed,
   * uncommitted and untracked) are applied to the folder of the chat the prompt
   * came from (its own checkout, or the project folder) as one byte-exact patch:
   * all of it or none of it, and a failure part-way puts the touched files back.
   * Then every run's uncommitted and untracked work is saved as a commit on its own
   * branch and its checkout is removed without force; a checkout whose work cannot
   * be saved stays, with cleanupError saying why. Refused while another Keep of
   * the group runs, while the source chat's own agent works, when the change
   * touches a submodule, and when the target folder or its branch is not into
   * (the folder and branch the person agreed to) after it changed since the start.
   */
  'runGroups.keep': {
    params: z.object({
      groupId: z.string().min(1),
      threadId: z.string().min(1),
      into: RunGroupFolderSchema.optional(),
    }),
    result: z.object({ group: RunGroupSchema }),
  },
  'thread.sendTurn': {
    params: z.object({
      threadId: z.string(),
      text: z.string(),
      /** Stable renderer identity used to converge optimistic and durable user items. */
      clientSubmissionId: z.string().min(1).max(256).optional(),
      /** Absolute paths the user attached. The agent reads them itself. */
      attachments: z.array(z.string()).optional(),
      model: z.string().optional(),
      effort: z.string().optional(),
      serviceTier: z.string().optional(),
      /**
       * Plan first: the agent explores and writes a plan but changes no files. Only for an
       * engine whose capabilities declare `plan`; the server refuses it for any other. The
       * turn that runs it carries `plan` on its `turn.started`.
       */
      plan: z.boolean().optional(),
      /**
       * It carries on the work that was cut off. Where queued prompts wait for the user (after
       * a Stop, at a plan limit, since a restart), it goes before them, and they follow it in
       * their order. Anywhere else it takes its turn, as any prompt does.
       */
      ahead: z.boolean().optional(),
    }),
    result: z.discriminatedUnion('queued', [
      z.object({ queued: z.literal(false), turnId: z.string() }),
      z.object({ queued: z.literal(true), queuedTurn: QueuedTurnSchema }),
    ]),
  },
  /**
   * Every chat's background work that still runs (`BackgroundTaskSchema`), oldest first.
   * `ended`: the last ones that ended, oldest first, also from before the server started.
   * Absent: an older server, which knows of no end.
   */
  'backgroundTasks.list': {
    params: z.object({}),
    result: z.object({
      tasks: z.array(BackgroundTaskSchema),
      ended: z.array(EndedBackgroundTaskSchema).optional(),
    }),
  },
  /**
   * Ends one background task of a chat's agent. Fails when the agent cannot stop single
   * tasks; a task that already ended is no error. `backgroundTasks.changed` follows.
   */
  'backgroundTasks.stop': {
    params: z.object({ threadId: z.string().min(1), taskId: z.string().min(1).max(200) }),
    result: z.object({}),
  },
  /** Prompts waiting behind the turn currently in progress. */
  'thread.queue': {
    params: z.object({ threadId: z.string(), checkSubmission: z.string().min(1).optional() }),
    result: z.object({
      received: z.boolean().optional(),
      queueUpdates: z.boolean().optional(),
      resetAt: z.number().optional(),
      scheduled: z.boolean().optional(),
      items: z.array(QueuedTurnSchema),
      canSteer: z.boolean(),
      /**
       * A Stop holds these prompts: none goes until the user sends again (or sends one of
       * them). False while they go one per turn. Absent: an older server that does not say.
       */
      held: z.boolean().optional(),
      /**
       * Prompts on their way to an agent that is still starting, by their `clientSubmissionId`:
       * neither in the history nor waiting, and not lost either. Absent: none, or an older server.
       */
      starting: z.array(z.string()).optional(),
    }),
  },
  'thread.deleteQueuedTurn': {
    params: z.object({ threadId: z.string(), queuedTurnId: z.string() }),
    result: z.object({}),
  },
  'thread.moveQueuedTurn': {
    params: z.object({
      threadId: z.string(),
      queuedTurnId: z.string(),
      direction: z.enum(['up', 'down']),
      // Only after thread.queue advertises queueUpdates. Otherwise use one step.
      update: z
        .union([
          z.object({ text: z.string().trim().min(1).max(1000000) }),
          z.object({ index: z.number().int().nonnegative() }),
          z.object({ continueAt: z.number().int().nonnegative() }),
        ])
        .optional(),
    }),
    result: z.object({}),
  },
  'thread.steerQueuedTurn': {
    params: z.object({ threadId: z.string(), queuedTurnId: z.string() }),
    result: z.object({}),
  },
  'thread.respondToApproval': {
    params: z.object({
      threadId: z.string(),
      approvalId: z.string(),
      decision: ApprovalDecisionSchema,
    }),
    result: z.object({ alreadyAnswered: z.boolean().optional() }),
  },
  'thread.respondToUserInput': {
    params: z.object({
      threadId: z.string(),
      requestId: z.string().min(1),
      answers: z.record(z.string().min(1), z.array(z.string().min(1)).min(1)),
    }),
    result: z.object({ alreadyAnswered: z.boolean().optional() }),
  },
  /**
   * How much longer an open question may stand unanswered (`QuestionSettings.waitMinutes`).
   * With `hold` the person is on it (picking, typing), so its time starts over first. `wait` is
   * null for one that waits as long as it takes, or is closed. The time left rather than a time
   * of day: the client's clock may be another computer's.
   */
  'thread.questionWait': {
    params: z.object({
      threadId: z.string(),
      requestId: z.string().min(1),
      hold: z.boolean().optional(),
    }),
    result: z.object({
      wait: z.object({ leftMs: z.number().nonnegative(), ofMs: z.number().positive() }).nullable(),
    }),
  },
  'thread.interrupt': {
    params: z.object({ threadId: z.string() }),
    result: z.object({}),
  },
  /**
   * Change the access level of a live thread. Adapters that keep approval
   * state mutable honour it for pending and future permission requests;
   * engines that map the mode onto launch switches keep the sandbox they
   * started with.
   */
  'thread.setApproval': {
    params: z.object({
      threadId: z.string(),
      approval: ApprovalModeSchema,
    }),
    result: z.object({}),
  },
  /**
   * What becomes of the agent's questions in this chat, from now on: a question that is open
   * is given the new time from this moment, or, with questions turned off, is let go at once.
   */
  'thread.setQuestions': {
    params: z.object({ threadId: z.string(), questions: QuestionSettingsSchema }),
    result: ThreadSettingsSchema,
  },
  /** The chat's setup as the server keeps it. */
  'thread.settings': {
    params: z.object({ threadId: z.string() }),
    result: ThreadSettingsSchema,
  },
  /**
   * Replace the model, reasoning effort and service tier the chat's next turn
   * runs with; absent fields go back to the source's default. The access level
   * stays with `thread.setApproval`, which also reaches the live session.
   */
  'thread.setSettings': {
    params: z.object({
      threadId: z.string(),
      model: z.string().optional(),
      effort: z.string().min(1).optional(),
      serviceTier: z.string().min(1).optional(),
    }),
    result: ThreadSettingsSchema,
  },
  'thread.close': {
    params: z.object({ threadId: z.string() }),
    result: z.object({}),
  },
  'preferences.get': {
    params: z.object({}).strict(),
    result: WorkPreferencesSchema.partial(),
  },
  'preferences.update': {
    params: z
      .object({
        changes: WorkPreferencesSchema.partial().refine((p) => Object.keys(p).length > 0),
        initialize: z.boolean().optional(),
      })
      .strict(),
    result: WorkPreferencesSchema.partial(),
  },
  'github.accounts': {
    params: z.object({}).strict(),
    result: z.object({
      available: z.boolean(),
      accounts: z.array(
        z.object({
          login: GitHubLoginSchema,
          active: z.boolean(),
          ok: z.boolean(),
        }),
      ),
    }),
  },
  'github.login': { params: z.object({}).strict(), result: GitHubStepSchema },
  'github.progress': { params: z.object({}).strict(), result: GitHubStepSchema },
  'github.cancel': { params: z.object({}).strict(), result: z.object({}) },
  'github.switch': {
    params: z.object({ login: GitHubLoginSchema }).strict(),
    result: z.object({}),
  },
  'github.logout': {
    params: z.object({ login: GitHubLoginSchema }).strict(),
    result: z.object({}),
  },
  'sidebar.settings': {
    params: z.object({}),
    result: SidebarSettingsSchema,
  },
  // Only for the calling phone. Older computers have no push methods.
  'alerts.status': {
    params: z.object({ foreground: z.boolean() }).strict(),
    result: z.object({
      relay: z.string().optional(),
      registered: z.boolean(),
      deviceId: z.string(),
    }),
  },
  'alerts.register': { params: PhonePushSchema, result: z.object({}) },
  'alerts.unregister': {
    params: z
      .object({
        proof: z
          .string()
          .regex(/^[A-Za-z0-9_-]{43}$/)
          .optional(),
      })
      .strict(),
    result: z.object({}),
  },
  'alerts.local': {
    params: z
      .object({
        chat: z.string().min(1).max(512),
        kind: z.enum(['approval', 'input', 'failed', 'finished']),
      })
      .strict(),
    result: z.object({}),
  },
  /** Whether phones may connect, where they can reach this computer, and the paired phones. */
  'phone.status': {
    params: z.object({}),
    result: PhoneAccessStatusSchema,
  },
  /** Turning access off closes every phone link; paired phones stay paired. */
  'phone.setEnabled': {
    params: z.object({ enabled: z.boolean() }),
    result: PhoneAccessStatusSchema,
  },
  /**
   * Open a one-time pairing code, turning access on when it is off. A new
   * code replaces an open one; the first phone that pairs closes it.
   */
  'phone.startPairing': {
    params: z.object({}),
    result: z.object({ status: PhoneAccessStatusSchema, pairing: PhonePairingSchema }),
  },
  'phone.cancelPairing': {
    params: z.object({}),
    result: PhoneAccessStatusSchema,
  },
  /** Revoke only the authenticated caller. Never return the desktop's device list. */
  'phone.leave': {
    params: z.object({}).strict(),
    result: z.object({ removed: z.literal(true) }),
  },
  /** Forget a phone and close its links. It has to pair again to reconnect. */
  'phone.removeDevice': {
    params: z.object({ deviceId: z.string().min(1) }),
    result: PhoneAccessStatusSchema,
  },
  /** Whether computer use is available here, turned on, and which chats control the computer. */
  'computerUse.status': {
    params: z.object({}),
    result: ComputerUseStatusSchema,
  },
  /** Turning computer use off also ends every chat's control at once. */
  'computerUse.setEnabled': {
    params: z.object({ enabled: z.boolean() }),
    result: ComputerUseStatusSchema,
  },
  /**
   * End a chat's control of the computer: the action under way is cancelled,
   * the chat's turn stops, and its next action asks the user again. Without
   * `threadId`, every chat's.
   */
  'computerUse.stop': {
    params: z.object({ threadId: z.string().min(1).optional() }),
    result: ComputerUseStatusSchema,
  },
  /** The ways into the user's own browser, looked at again: which are on and whether they work. */
  'ownBrowser.status': {
    params: z.object({}),
    result: OwnBrowserStatusSchema,
  },
  /**
   * Connect or disconnect one way. Connecting starts its server once to see that it answers
   * (`ownBrowser.changed` tells how that went); asked again for one that is on, it tries again.
   */
  'ownBrowser.set': {
    params: z.object({ id: z.string().min(1), on: z.boolean() }),
    result: OwnBrowserStatusSchema,
  },
  'sidebar.updateSettings': {
    params: SidebarSettingsSchema.partial(),
    result: SidebarSettingsSchema,
  },
  /** Where an agent may start sub-agents; the server enforces it on every start. */
  'subagents.settings': {
    params: z.object({}),
    result: SubagentSettingsSchema,
  },
  /**
   * Send the current `otherProviders` with a change of the others; an absent
   * `accounts` or `continueAfterRestart` leaves it as it was.
   */
  'subagents.updateSettings': {
    params: z.object({
      otherProviders: z.boolean(),
      accounts: SubagentAccountsSchema.optional(),
      continueAfterRestart: z.boolean().optional(),
    }),
    result: SubagentSettingsSchema,
  },
  /** What the app adds to the instructions of every chat's agent (see `AgentNoteSettingsSchema`). */
  'agentNotes.settings': {
    params: z.object({}),
    result: AgentNoteSettingsSchema,
  },
  /** An absent field leaves that note as it was. */
  'agentNotes.updateSettings': {
    params: AgentNoteSettingsSchema.partial(),
    result: AgentNoteSettingsSchema,
  },
  /** Current local simulator hub status, platform availability, devices and open sessions. */
  'simulator.state': {
    params: z.object({}),
    result: SimulatorStateSchema,
  },
  /** Enable or disable simulator support, agent control, or complete first-run setup. */
  'simulator.configure': {
    params: z.object({
      enabled: z.boolean().optional(),
      agentAccessEnabled: z.boolean().optional(),
      onboardingCompleted: z.boolean().optional(),
    }),
    result: SimulatorStateSchema,
  },
  /** Ensure the simulator hub is running (when enabled) and refresh the available device list. */
  'simulator.list': {
    params: z.object({}),
    result: SimulatorStateSchema,
  },
  /** Boot (if needed) and attach a simulator/emulator to a thread's Simulator panel. */
  'simulator.open': {
    params: z.object({
      threadId: z.string().min(1),
      deviceId: SimulatorDeviceIdSchema,
      platform: SimulatorPlatformSchema.optional(),
    }),
    result: z.object({
      session: SimulatorSessionSchema,
      device: SimulatorDeviceSchema,
    }),
  },
  /** Stop watching a simulator in a thread (and optionally shut it down). */
  'simulator.close': {
    params: z.object({
      threadId: z.string().min(1),
      deviceId: SimulatorDeviceIdSchema.optional(),
      shutdown: z.boolean().optional(),
    }),
    result: z.object({}),
  },
  /** Power off a simulator/emulator directly and close any thread sessions watching it. */
  'simulator.shutdown': {
    params: z.object({
      deviceId: SimulatorDeviceIdSchema,
    }),
    result: z.object({}),
  },
  /** Mint an authenticated short-lived loopback proxy ticket for simulator video and input streams. */
  'simulator.hubAccess': {
    params: z.object({}),
    result: SimulatorHubAccessSchema,
  },
  /** Read current simulator settings, foreground app and supported host actions. */
  'simulator.detail': {
    params: z.object({
      deviceId: SimulatorDeviceIdSchema,
    }),
    result: SimulatorDetailSchema,
  },
  /** Run a typed simulator host action (`simctl` / `adb`) and return refreshed details. */
  'simulator.action': {
    params: SimulatorActionInputSchema,
    result: SimulatorDetailSchema,
  },
  /** List available runtimes, system images and device profiles for creating new simulators. */
  'simulator.newOptions': {
    params: z.object({}),
    result: SimulatorNewOptionsSchema,
  },
  /** Create a new local iOS Simulator or Android Virtual Device and optionally boot it. */
  'simulator.create': {
    params: z.object({
      platform: SimulatorPlatformSchema,
      name: z.string().trim().min(1).max(128),
      runtime: z.string().trim().min(1).max(256),
      deviceType: z.string().trim().min(1).max(256),
      boot: z.boolean().optional(),
    }),
    result: z.object({
      device: SimulatorDeviceSchema,
      state: SimulatorStateSchema,
    }),
  },
  /** Shut down (if running) and permanently remove a local iOS Simulator or Android Emulator AVD. */
  'simulator.remove': {
    params: z.object({
      platform: SimulatorPlatformSchema,
      deviceId: SimulatorDeviceIdSchema,
      name: z.string().trim().min(1).max(256).optional(),
    }),
    result: SimulatorStateSchema,
  },
  /** Install missing Android SDK tools (`cmdline-tools`, `platform-tools`, `emulator`) and a system image. */
  'simulator.installAndroid': {
    params: z.object({
      systemImage: z.string().trim().min(1).max(256).optional(),
      sdkRoot: z.string().trim().min(1).max(512).optional(),
      createDefaultAvd: z.boolean().optional(),
    }),
    result: SimulatorStateSchema,
  },
  /** Uninstall an installed Android system image (`system-images;...`) to reclaim disk space. */
  'simulator.uninstallAndroidImage': {
    params: z.object({
      packageId: z.string().trim().min(1).max(256),
    }),
    result: SimulatorStateSchema,
  },
  /** The texts the user keeps under a name for the message box, for every provider. */
  'savedPrompts.list': {
    params: z.object({}),
    result: z.object({ prompts: z.array(SavedPromptSchema) }),
  },
  /** Keep a new prompt, or change the one `id` names. */
  'savedPrompts.save': {
    params: SavedPromptSchema.partial({ id: true }),
    result: SavedPromptSchema,
  },
  'savedPrompts.remove': {
    params: z.object({ id: z.string().min(1).max(64) }),
    result: z.object({}),
  },
  /** What the person wants every agent to hold to, of every project, and whether it is on. */
  'memories.list': {
    params: z.object({}),
    result: MemoriesSchema,
  },
  /** Keep a new one, or change the one `id` names: its words, and the project it holds for. */
  'memories.save': {
    params: MemorySchema.pick({ id: true, text: true, projectPath: true }).partial({ id: true }),
    result: MemorySchema,
  },
  'memories.remove': {
    params: MemorySchema.pick({ id: true }),
    result: z.object({}),
  },
  'memories.setOn': {
    params: MemoriesSchema.pick({ on: true }),
    result: z.object({}),
  },
  /** Every scheduled chat, of every project, with its next and last run. */
  'schedules.list': {
    params: z.object({}),
    result: z.object({ schedules: z.array(ScheduleSchema) }),
  },
  /**
   * Make a schedule, or replace the setup of the one `id` names (its last run
   * stays). Refused for the `full` access level unless `confirmFullAccess`:
   * a run starts an agent with nobody there to watch it.
   */
  'schedules.save': {
    params: z.object({
      id: z.string().min(1).max(64).optional(),
      setup: ScheduleSetupSchema,
      confirmFullAccess: z.boolean().optional(),
    }),
    result: ScheduleSchema,
  },
  /** A paused schedule keeps its setup and starts nothing until resumed. */
  'schedules.setPaused': {
    params: z.object({ id: z.string().min(1).max(64), paused: z.boolean() }),
    result: ScheduleSchema,
  },
  /** Chats the schedule already started stay. */
  'schedules.remove': {
    params: z.object({ id: z.string().min(1).max(64) }),
    result: z.object({}),
  },
  /**
   * Start a run now, as if it were due, paused or not. Refused while the
   * previous run's chat still has a turn going.
   */
  'schedules.runNow': {
    params: z.object({ id: z.string().min(1).max(64) }),
    result: z.object({ threadId: z.string().min(1) }),
  },
  /**
   * Take a run with steps on: start the step it asks about, or try the step it
   * stopped at again (see `ScheduleProgressSchema`).
   */
  'schedules.continueRun': {
    params: z.object({ id: z.string().min(1).max(64) }),
    result: ScheduleSchema,
  },
  /** End a run with steps where it is. Its chats stay; a turn still going goes on. */
  'schedules.endRun': {
    params: z.object({ id: z.string().min(1).max(64) }),
    result: ScheduleSchema,
  },
  /**
   * The address that starts a schedule with the `webhook` rule. It holds the
   * schedule's secret, so it is told only when asked for, never in a list or a
   * push. `renew` replaces the secret: the address before stops working.
   */
  'schedules.webhook': {
    params: z.object({ id: z.string().min(1).max(64), renew: z.boolean().optional() }),
    result: z.object({ url: z.string().min(1) }),
  },
  ...themeMethods,
} as const

export type MethodName = keyof typeof methods
export type ParamsOf<M extends MethodName> = z.infer<(typeof methods)[M]['params']>
export type ResultOf<M extends MethodName> = z.infer<(typeof methods)[M]['result']>

// ---------------------------------------------------------------------------
// Pushes
// ---------------------------------------------------------------------------

/**
 * `sequence` is monotonic per connection. A client that sees a gap knows it
 * missed something and can resync, instead of silently diverging from the
 * server — which is the failure mode that is impossible to debug later.
 */
export const PushSchema = z.object({
  channel: z.string(),
  sequence: z.number(),
  data: z.unknown(),
})
export type Push = z.infer<typeof PushSchema>

export const channels = {
  'preview.captureRequested': PreviewCaptureRequestSchema,
  'preview.captureCancelled': z.object({ requestId: z.string().uuid() }),
  'browser.command': BrowserCommandSchema,
  /** The agent's call ended (its time ran out, or its turn stopped) before an answer came. */
  'browser.commandCancelled': z.object({ commandId: z.string().uuid() }),
  'app.command': AppCommandSchema,
  'server.welcome': z.object({
    serverVersion: z.string(),
    protocolVersion: z.number(),
  }),
  'auth.event': z.object({
    provider: ProviderIdSchema,
    agent: z.string().min(1).optional(),
    /** The account that signed in or out. Absent means the default account. */
    accountId: AccountIdSchema.optional(),
    loginId: z.string().nullable(),
    success: z.boolean(),
    error: z.string().nullable(),
  }),
  /** `accountId`: the account the sign-in ran as; absent means the default account. */
  'mcp.oauth': z.object({
    provider: ProviderIdSchema,
    projectPath: z.string().min(1),
    serverId: z.string().min(1),
    loginId: z.string().min(1),
    success: z.boolean(),
    error: z.string().nullable(),
    accountId: AccountIdSchema.optional(),
  }),
  /**
   * `accountId` on `mcp.changed` and `skills.changed` names the one account
   * whose list changed. Absent: the change may concern every account's list
   * for the project (TasteCode's own project servers changed, or an older
   * server sent it), so clients read each of the provider's lists again.
   */
  'mcp.changed': z.object({
    provider: ProviderIdSchema,
    projectPath: z.string().min(1),
    accountId: AccountIdSchema.optional(),
  }),
  'skills.changed': z.object({
    provider: ProviderIdSchema,
    projectPath: z.string().min(1),
    accountId: AccountIdSchema.optional(),
  }),
  'commands.changed': z.object({
    provider: ProviderIdSchema,
    projectPath: z.string().min(1),
  }),
  /**
   * A source's model list changed after `models.list` answered, for example a
   * background refresh found models a CLI update added. Clients call
   * `models.list` again with the same provider and agent; `agent` is absent for
   * the provider's own models. Older clients ignore the push and see the new
   * list on their next request.
   */
  'models.changed': z.object({
    provider: ProviderIdSchema,
    agent: z.string().min(1).optional(),
    /** Absent means the default account. */
    accountId: AccountIdSchema.optional(),
  }),
  /** A provider reported that its subscription usage or limits changed. */
  'usage.changed': z.object({
    provider: ProviderIdSchema,
    /** Absent means the default account. */
    accountId: AccountIdSchema.optional(),
  }),
  /**
   * A provider's accounts, their labels or identities, or its active account
   * changed. Clients call `accounts.list` again; older clients ignore it.
   */
  'accounts.changed': z.object({ provider: ProviderIdSchema }),
  /**
   * The server's newest limits for one provider, sent when a live session or
   * a background read changed them. Clients replace that provider's source
   * without another request; older clients ignore the push.
   */
  'usage.limits': z.object({ source: ProviderLimitSourceSchema }),
  'thread.event': z.object({
    threadId: z.string(),
    event: DomainEventSchema,
    /**
     * Position in the thread's durable log. Lets a client reconcile live
     * pushes against a history fetch that was in flight at the same time —
     * without it, events landing during the round trip are either dropped
     * or applied twice. Optional for one release of compatibility.
     */
    seq: z.number().optional(),
  }),
  /** Provider metadata or saved transcripts changed outside TasteCode. */
  'providerHistory.changed': z.object({ threadIds: z.array(z.string()) }),
  /** An import moved on, or finished. */
  'chatImport.progress': ChatImportJobSchema,
  // Only a proven desktop can request the actual state.
  'fleet.changed': z.object({}),
  /** Events from an ephemeral Side chat stay out of the main conversation stream. */
  'sideChat.event': z.object({
    threadId: z.string(),
    event: DomainEventSchema,
    seq: z.number().optional(),
  }),
  /**
   * Events of a sub-agent's hidden chat. They stay off `thread.event`, so the
   * parent's stream, unread marks and sidebar never see them; a client that
   * shows the sub-agent's work reconciles them by `seq` against
   * `thread.history`, as it does for a Side chat.
   */
  'subagent.event': z.object({
    threadId: z.string(),
    parentThreadId: z.string(),
    event: DomainEventSchema,
    seq: z.number().optional(),
  }),
  'thread.queue': z.object({
    resetAt: z.number().optional(),
    scheduled: z.boolean().optional(),
    threadId: z.string(),
    items: z.array(QueuedTurnSchema),
    canSteer: z.boolean(),
    /**
     * A Stop holds these prompts: none goes until the user sends again (or sends one of
     * them). False while they go one per turn. Absent: an older server that does not say.
     */
    held: z.boolean().optional(),
  }),
  /** What a chat works towards changed (`thread.setUntil`); null once it has ended. */
  'thread.untilChanged': z.object({
    threadId: z.string(),
    until: ThreadUntilSchema.nullable(),
  }),
  /**
   * The background work that still runs changed: the whole list, as `backgroundTasks.list`.
   * `ended`: only those that ended now, or of whose end more is known now. An agent may tell
   * how a task went a moment after it is off the list.
   */
  'backgroundTasks.changed': z.object({
    tasks: z.array(BackgroundTaskSchema),
    ended: z.array(EndedBackgroundTaskSchema).optional(),
  }),
  /**
   * Chats cannot be saved because the server's disk is full. It keeps what they said and saves
   * it once there is space; sent again at most every few minutes. Older clients ignore it.
   */
  'storage.full': z.object({}),
  /** The desktop hid or showed models in its picker. */
  'models.hidden': z.object({ keys: z.array(z.string()) }),
  /** The desktop added or removed a provider. */
  'providers.roster': z.object({ keys: z.array(z.string()) }),
  /** Re-read agent settings. Sign-in details and credentials never travel in this push. */
  'agentSettings.changed': z.object({}),
  /** The desktop's latest new-chat model or permission changed. */
  'composer.defaults': z.object({ defaults: ComposerDefaultsSchema }),
  /** A chat's setup changed on some client, or a turn or provider change moved it. */
  'thread.settings': z.object({ threadId: z.string(), settings: ThreadSettingsSchema }),
  'thread.lifecycle': z.object({
    threadId: z.string().min(1),
    lifecycle: ThreadLifecycleSchema,
    /** The chat's row as the change left it: one that comes back may be unread and first in
        the list. Absent from older servers. */
    unread: z.boolean().optional(),
    lastActiveAt: z.number().int().nonnegative().optional(),
  }),
  'preferences.changed': WorkPreferencesSchema.partial(),
  'github.changed': z.object({}),
  'agentNotes.settings': AgentNoteSettingsSchema,
  'subagents.settings': SubagentSettingsSchema,
  'sidebar.settings': SidebarSettingsSchema,
  /**
   * The project or chat list changed in a way no other push describes: a chat
   * was started, renamed, pinned, moved or deleted, or a project was added,
   * renamed, pinned or removed, possibly by another client. Clients call
   * `projects.list` again; older clients ignore it.
   *
   * `revision` is the list's revision after the change. With `sessions`, the
   * change touched chats only: a client whose list has revision `revision - 1`
   * may apply `sessions` (each project's changed chats; projects not named are
   * unchanged) instead of reading the list. Any other client, and every client
   * when `sessions` is absent, reads `projects.list` again.
   */
  'projects.changed': z.object({
    revision: z.number().int().nonnegative().optional(),
    sessions: z.array(ProjectSessionsChangeSchema).optional(),
  }),
  /** Phone access changed: turned on or off, a phone paired, connected or left. */
  'phone.changed': PhoneAccessStatusSchema,
  /** Computer use was turned on or off, or a chat began or ended controlling the computer. */
  'computerUse.changed': ComputerUseStatusSchema,
  /** A way into the user's own browser was connected or disconnected, or works now or no longer. */
  'ownBrowser.changed': OwnBrowserStatusSchema,
  'terminal.size': z.object({ terminalId: TerminalIdSchema, ...TerminalSizeSchema.shape }),
  'terminal.output': z.object({
    terminalId: TerminalIdSchema,
    data: z.string(),
    outputOffset: z.number().int().nonnegative().optional(),
  }),
  'terminal.exit': z.object({
    terminalId: TerminalIdSchema,
    /** Null when the platform reports termination without a numeric status. */
    exitCode: z.number().int().nullable(),
  }),
  /** Simulator hub status, available devices or open thread sessions changed. */
  'simulator.changed': SimulatorStateSchema,
  /** A simulator was opened for a thread (for example by an agent calling `device_open`). */
  'simulator.opened': SimulatorOpenedEventSchema,
  /** A saved prompt was made, changed or removed: the whole list again. */
  'savedPrompts.changed': z.object({ prompts: z.array(SavedPromptSchema) }),
  /** A memory was made, changed or removed, or all of them switched on or off: the whole list again. */
  'memories.changed': MemoriesSchema,
  /** A schedule was made, changed, removed, or ran or was skipped: the whole list again. */
  'schedules.changed': z.object({ schedules: z.array(ScheduleSchema) }),
  ...themeChannels,
} as const

export type ChannelName = keyof typeof channels
export type DataOf<C extends ChannelName> = z.infer<(typeof channels)[C]>

// ---------------------------------------------------------------------------
// Decode diagnostics
// ---------------------------------------------------------------------------

/**
 * What a failed boundary decode produces. Structured on purpose: "invalid
 * message" in a log tells you nothing at 2am.
 */
export type DecodeDiagnostic = {
  direction: 'inbound' | 'outbound'
  what: string
  reason: string
  path?: string
}
