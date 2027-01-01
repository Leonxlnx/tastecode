import { EventEmitter } from 'node:events'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  CanUseTool,
  ModelInfo,
  Options as ClaudeQueryOptions,
  PermissionResult,
  PermissionUpdate,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRequest,
  Capabilities,
  DomainEvent,
  Item,
  McpServer,
  McpServerConfig,
  Model,
  ProviderCommand,
  ProviderContextSettings,
  SubagentState,
  Thread,
  UserInputQuestion,
  UserInputRequest,
} from '@harness/contracts'
import { JsonRpcValueSchema, killTree, locateCommandSync, spawnCli } from '@harness/proc'
import { z } from 'zod'
import { PRODUCT_NAME } from '@harness/contracts'
import { CLAUDE_ACCOUNT_HOME, withClaudeAccount } from './account-home.js'
import { readableApiError, signedOutError } from './api-error.js'
import { withAttachedFilePaths } from '@harness/proc/attached-files'
import { patience, type Patience } from '@harness/proc/patience'
import { CLAUDE_CAPABILITIES, type ClaudeRuntime } from './capabilities.js'
import { createClaudeCliQuery } from './cli-runtime.js'
import { mapClaudeCommands, mapClaudeMcpServers } from './inventory.js'
import { ClaudeMcpRedactor, prepareClaudeMcpServers } from './mcp.js'
import {
  activateClaudeMcpServers,
  ClaudeMcpServersFailed,
  createClaudeMcpBootstrap,
} from './mcp-bootstrap.js'
import { startClaudeMcpSignIn, type ClaudeMcpOAuthResult } from './mcp-auth.js'
import {
  ClaudeEventSchema,
  contextTokens,
  contextUsage,
  modelContextWindow,
  asPlanFile,
  isModelOnlyCall,
  PLAN_TOOL,
  toDomainEvents,
  PING_TOOL,
  toolUseItemFields,
  toUsage,
  type ClaudeEvent,
  newFileDiff,
  writesNewFile,
} from './events.js'
import { scanClaudeSessionRecords } from './history.js'
import type { SavedRecord } from './history-items.js'
import { PartialPath } from './partial-path.js'
import { carryClaudeSession } from './session-copy.js'
import { taskEnd, taskOutput, type ClaudeTaskEnd } from './task-end.js'
import { childCalls, TaskCalls, type TaskFacts } from './task-kind.js'
import {
  claudeSdkSpawner,
  createClaudeQuery,
  waitForAbort,
  type ClaudeQueryFactory,
  type ClaudeQueryRuntime,
  type ClaudeSpawn,
} from './sdk-runtime.js'
import { mapClaudeRateLimitEvent, type ProviderLimit } from './limits.js'
import { asksIn, PERMISSION_MODE } from './permission-mode.js'
import { readOnlyOptions } from './read-only.js'
import { ClaudeSubagents, SYNTHETIC_MODEL } from './subagents.js'
import { ClaudeWaits } from './waits.js'
import { nextCronFire, parseCron, type CronMatch } from './cron.js'

export { CLAUDE_CAPABILITIES } from './capabilities.js'

/**
 * Claude Code is hosted through Anthropic's Agent SDK, or through `claude -p`
 * with TasteCode speaking the same stream-json protocol itself (cli-runtime.ts).
 * Either way one streaming session stays alive, and the runtime calls TasteCode
 * back for permissions and structured questions. Claude's own executable still
 * owns authentication; TasteCode never reads a credential file.
 */

const SUPPORTED = '2.1'
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])
const BROAD_RULE_TOOLS = new Set([...SHELL_TOOLS, ...EDIT_TOOLS, 'WebFetch'])
const WILDCARD_ONLY_RULE = /^\*+(?::\*+)*$/
/** The error code the server reads on a resume whose saved session the provider cannot find. */
const PROVIDER_SESSION_MISSING = 'provider_session_missing'
/**
 * Captured from claude 2.1.296, which advertises `msg_lifecycle_v1` on system/init. The SDK's
 * message union does not declare it: each uuid-stamped prompt is reported queued, started and
 * then completed or cancelled, and a `result` can arrive before the terminal state.
 */
const CommandLifecycleSchema = z.object({
  type: z.literal('command_lifecycle'),
  command_uuid: z.string(),
  state: z.string(),
})
const ToolLocationSchema = z.object({ cwd: z.string().optional() })
const ToolInputSchema = z.record(z.string(), JsonRpcValueSchema)
const ClaudeEffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'])
/** Only the `applied` block is read; the rest of the answer carries the user's own settings. */
const ClaudeAppliedSettingsSchema = z.object({
  applied: z
    .object({
      ultracode: z.boolean().optional(),
      ultracodeAvailable: z.boolean().optional(),
    })
    .optional(),
})
const TodoInputSchema = z.object({
  todos: z.array(
    z.object({
      content: z.coerce.string(),
      status: z.coerce.string().optional(),
    }),
  ),
})
const TaskUpdateInputSchema = z.object({
  subject: z.string().optional(),
  status: z.string().optional(),
})
const TaskCreateResultSchema = z.object({
  task: z.object({
    id: z.string(),
    subject: z.string(),
  }),
})
const TaskUpdateResultSchema = z.object({
  success: z.boolean().optional(),
  taskId: z.string(),
  updatedFields: z.array(z.string()).optional(),
  statusChange: z
    .object({
      to: z.string(),
    })
    .optional(),
})

/** A wake-up the agent scheduled holds its process when due within this, never longer. */
const WAKE_HOLD_MS = 60 * 60_000
/** A wake-up past its time is waited for this long, then taken as gone. */
const WAKE_GRACE_MS = 2 * 60_000
const DAY_MS = 24 * 60 * 60_000
const PingInputSchema = z.object({ message: z.string() })
const WAKE_TOOLS = new Set(['ScheduleWakeup', 'CronCreate', 'CronDelete'])
const ScheduleWakeupResultSchema = z.object({
  scheduledFor: z.number().optional(),
  stopped: z.boolean().optional(),
})
const CronCreateInputSchema = z.object({
  cron: z.string(),
  recurring: z.boolean().optional(),
})
const CronCreateResultSchema = z.object({
  id: z.string().min(1),
  recurring: z.boolean().optional(),
  nextFireAt: z.number().optional(),
})
/** A recurring task fires "until deleted or auto-expired after 7 days" (CronCreateInput). */
const CRON_EXPIRY_MS = 7 * DAY_MS

/** A recurring task's expression, the CLI's offset past each match, and when it expires. */
type CronRepeat = { matches: CronMatch; offset: number; until: number }
type WakeChange = { key: string; at: number | undefined; repeat?: CronRepeat }
const CronDeleteResultSchema = z.object({
  id: z.string().optional(),
  endedLoopWakeup: z.boolean().optional(),
})
const CronDeleteInputSchema = z.object({ id: z.string() })

/**
 * What a call did to the session's wake-ups, read from its result: `ScheduleWakeup` sets the
 * dynamic loop's next one (`scheduledFor`) or ends the loop (`stopped`); `CronCreate` adds a
 * scheduled task, due at the `nextFireAt` newer CLIs report (SDK 0.3.325 types it, 0.3.296
 * does not) or else at the next match of its cron expression, and again at each later match
 * while a recurring one lives; `CronDelete` drops one, and the loop's with it when it says so.
 * A time of `undefined` is a wake-up gone.
 */
function claudeWakeChanges(
  name: string,
  input: unknown,
  result: unknown,
  now: number,
): WakeChange[] {
  const time = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined
  if (name === 'ScheduleWakeup') {
    const parsed = ScheduleWakeupResultSchema.safeParse(result)
    if (!parsed.success) return []
    if (parsed.data.stopped === true) return [{ key: 'loop', at: undefined }]
    const at = time(parsed.data.scheduledFor)
    return at === undefined ? [] : [{ key: 'loop', at }]
  }
  if (name === 'CronCreate') {
    const parsed = CronCreateResultSchema.safeParse(result)
    if (!parsed.success) return []
    const key = `cron:${parsed.data.id}`
    const reported = time(parsed.data.nextFireAt)
    const cron = CronCreateInputSchema.safeParse(input)
    const matches = cron.success ? parseCron(cron.data.cron) : undefined
    // An expression this cannot read leaves only the time the CLI reported, as before.
    if (!cron.success || !matches) return [{ key, at: reported }]
    const until = now + CRON_EXPIRY_MS
    const computed = nextCronFire(matches, now, until)
    // A reported time includes "the scheduler's per-job offset"; later fires keep it.
    const offset =
      reported !== undefined &&
      computed !== undefined &&
      reported >= computed &&
      reported - computed < WAKE_HOLD_MS
        ? reported - computed
        : 0
    const at = reported ?? computed
    const recurring = parsed.data.recurring ?? cron.data.recurring ?? true
    return [{ key, at, ...(recurring ? { repeat: { matches, offset, until } } : {}) }]
  }
  if (name === 'CronDelete') {
    const parsed = CronDeleteResultSchema.safeParse(result)
    const id =
      (parsed.success ? parsed.data.id : undefined) ||
      CronDeleteInputSchema.safeParse(input).data?.id
    if (!id) return []
    return parsed.success && parsed.data.endedLoopWakeup === true
      ? [
          { key: `cron:${id}`, at: undefined },
          { key: 'loop', at: undefined },
        ]
      : [{ key: `cron:${id}`, at: undefined }]
  }
  return []
}

type ClaudeTask = {
  id: string
  subject: string
  status: string
}

type PendingTaskTool = { kind: 'create' } | { kind: 'update'; subject?: string; status?: string }

function claudePlanStatus(status: string): 'done' | 'running' | 'pending' {
  if (status === 'completed') return 'done'
  if (status === 'in_progress') return 'running'
  return 'pending'
}

function claudePlanSteps(tasks: readonly ClaudeTask[]) {
  return tasks.flatMap((task) => {
    const text = task.subject.trim()
    if (!text) return []
    return [{ text, status: claudePlanStatus(task.status) }]
  })
}

function insertClaudeTask(
  tasks: readonly ClaudeTask[],
  id: string,
  subject: string,
): ClaudeTask[] | undefined {
  const taskId = id.trim()
  const text = subject.trim()
  if (!taskId || !text) return undefined
  const index = tasks.findIndex((task) => task.id === taskId)
  if (index === -1) return [...tasks, { id: taskId, subject: text, status: 'pending' }]
  const current = tasks[index]
  if (!current || current.subject === text) return undefined
  const next = tasks.slice()
  next[index] = { ...current, subject: text }
  return next
}

function changeClaudeTask(
  tasks: readonly ClaudeTask[],
  id: string,
  change: { subject?: string; status?: string },
): ClaudeTask[] | undefined {
  const index = tasks.findIndex((task) => task.id === id)
  if (index === -1) return undefined
  if (change.status === 'deleted') return tasks.filter((task) => task.id !== id)
  const current = tasks[index]
  if (!current) return undefined
  const text = change.subject?.trim()
  const subject = text ? text : current.subject
  const status = change.status ?? current.status
  if (subject === current.subject && status === current.status) return undefined
  const next = tasks.slice()
  next[index] = { id: current.id, subject, status }
  return next
}

function createdClaudeTask(tasks: readonly ClaudeTask[], raw: unknown): ClaudeTask[] | undefined {
  const parsed = TaskCreateResultSchema.safeParse(raw)
  if (!parsed.success) return undefined
  return insertClaudeTask(tasks, parsed.data.task.id, parsed.data.task.subject)
}

function updatedClaudeTask(
  tasks: readonly ClaudeTask[],
  pending: Extract<PendingTaskTool, { kind: 'update' }>,
  raw: unknown,
): ClaudeTask[] | undefined {
  const parsed = TaskUpdateResultSchema.safeParse(raw)
  if (!parsed.success || parsed.data.success === false) return undefined
  const fields = parsed.data.updatedFields
  const mentioned = (field: string) => fields === undefined || fields.includes(field)
  const status = parsed.data.statusChange?.to ?? (mentioned('status') ? pending.status : undefined)
  const subject = mentioned('subject') ? pending.subject : undefined
  return changeClaudeTask(tasks, parsed.data.taskId.trim(), {
    ...(status !== undefined ? { status } : {}),
    ...(subject !== undefined ? { subject } : {}),
  })
}

function noteClaudeTaskTools(pending: Map<string, PendingTaskTool>, event: ClaudeEvent): void {
  for (const block of event.message?.content ?? []) {
    if (block.type !== 'tool_use' || !block.id) continue
    if (block.name === 'TaskCreate') {
      pending.set(block.id, { kind: 'create' })
      continue
    }
    if (block.name !== 'TaskUpdate') continue
    const parsed = TaskUpdateInputSchema.safeParse(block.input ?? {})
    const input = parsed.success ? parsed.data : {}
    pending.set(block.id, {
      kind: 'update',
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    })
  }
}

function applyClaudeTaskResult(
  tasks: readonly ClaudeTask[],
  pending: Map<string, PendingTaskTool>,
  event: ClaudeEvent,
): ClaudeTask[] | undefined {
  const results = (event.message?.content ?? []).filter((block) => block.type === 'tool_result')
  const block = results.length === 1 ? results[0] : undefined
  const toolUseId = block?.tool_use_id
  if (!block || !toolUseId) return undefined
  const noted = pending.get(toolUseId)
  if (!noted) return undefined
  pending.delete(toolUseId)
  if (block.is_error) return undefined
  return noted.kind === 'create'
    ? createdClaudeTask(tasks, event.tool_use_result)
    : updatedClaudeTask(tasks, noted, event.tool_use_result)
}

/**
 * The live stream marks a subagent row with parent_tool_use_id. The session file marks
 * that same row with isSidechain, and stores the tool payload on toolUseResult.
 */
function claudeTranscriptEvent(row: SavedRecord): ClaudeEvent | undefined {
  if (row.isSidechain === true) return undefined
  if (row.type !== 'assistant' && row.type !== 'user') return undefined
  const parsed = ClaudeEventSchema.safeParse({
    type: row.type,
    message: row.message,
    tool_use_result: row.toolUseResult,
  })
  return parsed.success ? parsed.data : undefined
}

const QUOTE = 0x22
const TASK = Buffer.from('Task', 'latin1')
const TASK_TOOL_TAILS = ['Create"', 'Update"'].map((tail) => Buffer.from(tail, 'latin1'))
/** An id every JSON writer saves as these same characters between quotes. */
const PLAIN_ID = /^[\w-]+$/
/** Each call still waiting for its result costs a search of every later row. */
const MAX_AWAITED_TASK_CALLS = 4

/**
 * Whether a saved row holds `"TaskCreate"` or `"TaskUpdate"`. `Task` is searched for and the
 * bytes around a hit are compared: one pass, several times faster than a search for either
 * whole name, because a row is full of `"`, the byte both start with.
 */
function namesTaskTool(line: Buffer): boolean {
  for (let at = line.indexOf(TASK); at !== -1; at = line.indexOf(TASK, at + 1)) {
    if (line[at - 1] !== QUOTE) continue
    const from = at + TASK.length
    for (const tail of TASK_TOOL_TAILS)
      if (
        from + tail.length <= line.length &&
        line.compare(tail, 0, tail.length, from, from + tail.length) === 0
      )
        return true
  }
  return false
}

/**
 * The task list a saved session ended with. A transcript reaches hundreds of megabytes, and
 * parsing all of it held every row in memory and kept a resumed chat's first prompt waiting.
 * A row changes the list only when it calls a task tool or answers such a call, so it holds
 * the tool's name or the call's id as quoted text; only those rows are parsed. Every row is
 * parsed, as before, while an id may be saved escaped or too many calls wait for a result.
 */
async function tasksFromClaudeTranscript(
  sessionId: string,
  configDir: string,
): Promise<ClaudeTask[]> {
  const pending = new Map<string, PendingTaskTool>()
  let tasks: ClaudeTask[] = []
  let everyRow = false
  let awaited: Buffer[] = []
  const read = await scanClaudeSessionRecords(
    sessionId,
    { configDir },
    (line) => everyRow || namesTaskTool(line) || awaited.some((id) => line.includes(id)),
    (row) => {
      const event = claudeTranscriptEvent(row)
      if (!event) return
      const waiting = pending.size
      if (event.type === 'assistant') noteClaudeTaskTools(pending, event)
      else {
        const next = applyClaudeTaskResult(tasks, pending, event)
        if (next) tasks = next
      }
      // A row adds calls or answers one, never both, so the ids changed only when their count did.
      if (pending.size === waiting) return
      const ids = [...pending.keys()]
      everyRow = ids.length > MAX_AWAITED_TASK_CALLS || !ids.every((id) => PLAIN_ID.test(id))
      awaited = everyRow ? [] : ids.map((id) => Buffer.from(`"${id}"`, 'latin1'))
    },
  )
  return read ? tasks : []
}

/** claude 2.1.302 omits TaskCreate and TaskUpdate unless this is set. */
function withClaudeTodoTools(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (environment['CLAUDE_CODE_ENABLE_TODO_TOOLS'] !== undefined) return environment
  return { ...environment, CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' }
}

/**
 * claude 2.1.332 sends MCP HTTP requests through HTTPS_PROXY or HTTP_PROXY,
 * loopback included, unless NO_PROXY names the host, so a proxy answered for
 * the MCP servers TasteCode serves on 127.0.0.1 and they could not start.
 * Also set without a proxy here: Claude Code's own settings can add one.
 */
function withLoopbackOutsideProxy(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Windows has one variable whatever its case; macOS and Linux may have both.
  const keys = Object.keys(environment).filter((key) => key.toLowerCase() === 'no_proxy')
  const hosts = keys.flatMap((key) => (environment[key] ?? '').toLowerCase().split(/[,\s]+/))
  if (hosts.includes('*') || hosts.includes('127.0.0.1')) return environment
  const key = keys[0] ?? 'NO_PROXY'
  const current = environment[key]
  return { ...environment, [key]: current ? `${current},127.0.0.1` : '127.0.0.1' }
}

const UserInputSchema = z.object({
  questions: z.array(
    z.object({
      question: z.coerce.string(),
      header: z.coerce.string().optional(),
      multiSelect: z.boolean().optional(),
      options: z
        .array(
          z.object({
            label: z.coerce.string(),
            description: z.coerce.string().optional(),
          }),
        )
        .optional(),
    }),
  ),
})

type ToolInput = z.infer<typeof ToolInputSchema>

/**
 * Claude Code's versioned catalog. The SDK model control intentionally returns
 * the short interactive-picker list, including a synthetic `default` row, so
 * live discovery is merged with this catalog instead of replacing it.
 *
 * The current lineup comes first in tier order (Fable, Opus, Sonnet, Haiku).
 * Older generations follow, newest generation first and in tier order within
 * one generation.
 */
const FULL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
/** Declared before the catalog below, which reads it while the module loads. */
const CLAUDE_VERSIONED_ID = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:-(\d+))?$/
const CURRENT_CLAUDE_MODELS: Model[] = [
  claudeModel('claude-fable-5-1', 'Fable 5.1', 'Long-horizon reasoning and coding', FULL_EFFORTS),
  claudeModel('claude-opus-5-5', 'Opus 5.5', 'Deep reasoning', FULL_EFFORTS, true),
  claudeModel('claude-sonnet-5-5', 'Sonnet 5.5', 'Balanced speed and capability', FULL_EFFORTS),
  claudeModel('claude-haiku-5-5', 'Haiku 5.5', 'Fastest and cheapest', FULL_EFFORTS),
]
const OLDER_CLAUDE_MODELS: Model[] = [
  claudeModel('claude-fable-5', 'Fable 5', 'Previous Fable generation', FULL_EFFORTS),
  claudeModel('claude-opus-5', 'Opus 5', 'Previous Opus generation', FULL_EFFORTS),
  claudeModel('claude-sonnet-5', 'Sonnet 5', 'Previous Sonnet generation', FULL_EFFORTS),
  claudeModel('claude-opus-4-8', 'Opus 4.8', 'Older Opus generation', FULL_EFFORTS),
  claudeModel('claude-opus-4-7', 'Opus 4.7', 'Older Opus generation', FULL_EFFORTS, false, 'xhigh'),
  claudeModel('claude-opus-4-6', 'Opus 4.6', 'Older Opus generation', [
    'low',
    'medium',
    'high',
    'max',
  ]),
  claudeModel('claude-sonnet-4-6', 'Sonnet 4.6', 'Older Sonnet generation', [
    'low',
    'medium',
    'high',
    'max',
  ]),
  claudeModel('claude-opus-4-5', 'Opus 4.5', 'Older Opus generation', ['low', 'medium', 'high']),
  claudeModel('claude-haiku-4-5', 'Haiku 4.5', 'Previous Haiku generation', []),
]
export const CLAUDE_MODELS: Model[] = [...CURRENT_CLAUDE_MODELS, ...OLDER_CLAUDE_MODELS]

/**
 * The last live answer per Claude config directory, for this process. Live rows
 * use the runtime's alias ids (`opus`, `claude-fable-5-1[1m]`) where the catalog
 * uses versioned ids, so answering a slow discovery with the catalog would change
 * the ids behind the user's selection and visibility choices.
 */
const lastDiscoveredClaudeModels = new Map<string, Model[]>()

/**
 * The latest running total (`total_cost_usd`) per Claude session, for this process. A query
 * that resumes or forks a session "continues from the total its transcript saved, so the
 * first result already carries the earlier turns" (sdk.d.ts, SDKResultSuccess). The adapter
 * goes with its query whenever an idle chat's Claude process is released, so the total a
 * resumed query counts from lives here.
 */
const lastClaudeSessionCosts = new Map<string, number>()
const CLAUDE_SESSION_COSTS_KEPT = 1_000

function rememberClaudeSessionCost(sessionId: string, total: number): void {
  lastClaudeSessionCosts.delete(sessionId)
  lastClaudeSessionCosts.set(sessionId, total)
  for (const oldest of lastClaudeSessionCosts.keys()) {
    if (lastClaudeSessionCosts.size <= CLAUDE_SESSION_COSTS_KEPT) break
    lastClaudeSessionCosts.delete(oldest)
  }
}

function claudeModel(
  id: string,
  displayName: string,
  description: string,
  reasoningEfforts: string[],
  isDefault = false,
  defaultReasoningEffort = 'high',
): Model {
  return {
    id,
    displayName,
    description,
    isDefault,
    reasoningEfforts,
    serviceTiers: [],
    ...(reasoningEfforts.length > 0 ? { defaultReasoningEffort } : {}),
    ...claudeLineage(id),
  }
}

/**
 * Ultracode is not an effort level. claude 2.1.332 reads it as the session-scoped
 * `ultracode` flag setting, "standing dynamic-workflow orchestration at any effort
 * level" (its settings schema), switched with `/effort ultracode on|off` beside the
 * level. So it is offered as a switch of its own, the model's `ultracode` tier,
 * and a turn on it sends the chosen effort with `settings: { ultracode: true }`.
 * An effort of `ultracode`, as chats saved before the switch carry, still means
 * the pair its own `--effort ultracode` alias resolves to: xhigh with ultracode on.
 */
export const CLAUDE_ULTRACODE_EFFORT = 'ultracode'
export const CLAUDE_ULTRACODE_TIER = {
  id: 'ultracode',
  name: 'Ultracode',
  description: 'Dynamic workflows on every task, at any effort',
}

export function claudeEffortOptions(
  effort: string | undefined,
  serviceTier?: string | undefined,
): Pick<ClaudeQueryOptions, 'effort' | 'settings'> {
  const level = effort === undefined ? undefined : ClaudeEffortSchema.parse(effort)
  const ultracode = level === CLAUDE_ULTRACODE_EFFORT || serviceTier === CLAUDE_ULTRACODE_TIER.id
  const sent = level === CLAUDE_ULTRACODE_EFFORT ? 'xhigh' : level
  return {
    ...(sent ? { effort: sent } : {}),
    ...(ultracode ? { settings: { ultracode: true } } : {}),
  }
}

export type ClaudeLiveFlagSettings = {
  effortLevel?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null
  ultracode?: boolean
}

/**
 * The flag-settings patch to move a live Claude query from `previous` to `next` effort/tier
 * without restarting its process. Per SDK `applyFlagSettings`, `effortLevel: null` resets to
 * the model's default effort, `ultracode: true|false` toggles Ultracode alone, and changing
 * `effortLevel` without `ultracode` turns Ultracode off so both keys travel when Ultracode
 * stays on. Returns `undefined` when the effective settings are unchanged.
 */
export function claudeLiveEffortSettings(
  previous: Pick<ClaudeStartOptions, 'effort' | 'serviceTier'>,
  next: Pick<ClaudeStartOptions, 'effort' | 'serviceTier'>,
): ClaudeLiveFlagSettings | undefined {
  const before = claudeEffortOptions(previous.effort, previous.serviceTier)
  const after = claudeEffortOptions(next.effort, next.serviceTier)
  const beforeUltracode = before.settings !== undefined
  const afterUltracode = after.settings !== undefined
  const effortChanged = before.effort !== after.effort
  const ultracodeChanged = beforeUltracode !== afterUltracode
  if (!effortChanged && !ultracodeChanged) return undefined
  return {
    ...(effortChanged ? { effortLevel: after.effort ?? null } : {}),
    ...(ultracodeChanged || (effortChanged && afterUltracode) ? { ultracode: afterUltracode } : {}),
  }
}

/**
 * Keeps only allow-rules scoped to `toolName` and rewrites every destination to `'session'`.
 * Drops mode promotions (`setMode`), directory grants (`addDirectories`/`removeDirectories`),
 * rule replacements/removals, cross-tool rules, and unscoped or wildcard-only rules for broad
 * tools so "Always this session" never escalates access or persists to project settings.
 */
export function sessionPermissionUpdates(
  toolName: string,
  suggestions: readonly PermissionUpdate[],
): PermissionUpdate[] {
  const scoped: PermissionUpdate[] = []
  for (const update of suggestions) {
    if (update.type !== 'addRules' || update.behavior !== 'allow') continue
    const rules = update.rules.filter((rule) => {
      if (rule.toolName !== toolName) return false
      const content = rule.ruleContent?.trim()
      if (content !== undefined && (!content || WILDCARD_ONLY_RULE.test(content))) return false
      if (BROAD_RULE_TOOLS.has(toolName) && !content) return false
      return true
    })
    if (rules.length === 0) continue
    scoped.push({
      type: 'addRules',
      rules,
      behavior: 'allow',
      destination: 'session',
    })
  }
  return scoped
}

/**
 * Claude Code offers Ultracode only while dynamic workflows are enabled and the
 * model supports xhigh effort. Discovery learns the first half from the
 * runtime's `applied.ultracodeAvailable`; each model's effort list gives the second.
 */
function withUltracode(model: Model, ultracodeAvailable: boolean): Model {
  if (!ultracodeAvailable || !model.reasoningEfforts.includes('xhigh')) return model
  if (model.serviceTiers.some((tier) => tier.id === CLAUDE_ULTRACODE_TIER.id)) return model
  return { ...model, serviceTiers: [...model.serviceTiers, CLAUDE_ULTRACODE_TIER] }
}

async function readClaudeAppliedSettings(
  query: ClaudeQueryRuntime,
): Promise<z.infer<typeof ClaudeAppliedSettingsSchema>['applied']> {
  if (typeof query.getSettings !== 'function') return undefined
  const parsed = ClaudeAppliedSettingsSchema.safeParse(await query.getSettings())
  return parsed.success ? parsed.data.applied : undefined
}

export type ClaudeAdapterEvents = {
  event: [DomainEvent]
  log: [string]
  /** Plan-limit windows a rate_limit_event reported, by stable row id. */
  limitsUpdated: [ProviderLimit[]]
  disconnected: []
  /** The session's MCP servers finished starting; a new read shows their final state. */
  mcpChanged: []
  /** A sign-in to an MCP server this session started ended. */
  mcpOAuth: [ClaudeMcpOAuthResult]
  /** The session reported a new command list or what its skills are. */
  commandsChanged: []
  /** Whether work the session started still runs in the background changed. */
  backgroundWorkChanged: []
  /** The process ended before its last reported tasks delivered their results. */
  backgroundTasksLost: [readonly string[]]
  /** How one of `backgroundTaskList` ended: at once, and what it printed a moment later. */
  backgroundTaskEnded: [ClaudeTaskEnd]
  /** The background work that still runs changed (`backgroundTaskList`, `backgroundAgentList`). */
  backgroundTasksChanged: []
  /** A run was refused because the account is signed out or its sign-in ran out. */
  signedOut: []
  /** Claude Code moved the session to another model by itself, and stays on it. */
  modelSwitched: [SwitchedClaudeModel]
  /** The agent called its person with Claude Code's own tool for it (`PushNotification`), which
      shows nothing outside Claude Code's own apps. Its words. */
  ping: [string]
}

/** A model by Claude Code's own id, with the lineage a model list row has (`claudeLineage`). */
export type SwitchedClaudeModel = { id: string } & Pick<Model, 'family' | 'generation'>

const CLAUDE_MCP_CONTROL_UNSUPPORTED = `This Claude Code version cannot manage MCP servers from ${PRODUCT_NAME}. Update Claude Code.`
/** The bounds of a background task in the contract (BackgroundTaskSchema: id 200, description 2000). */
const BACKGROUND_TASK_ID_MAX = 200
const BACKGROUND_TASK_DESCRIPTION_MAX = 2000

type BackgroundRow = { id: string; description: string } & TaskFacts

const sameRows = (a: readonly BackgroundRow[], b: readonly BackgroundRow[]): boolean =>
  a.length === b.length &&
  a.every(
    (row, i) =>
      row.id === b[i]!.id &&
      row.description === b[i]!.description &&
      row.kind === b[i]!.kind &&
      row.command === b[i]!.command &&
      row.itemId === b[i]!.itemId,
  )

/**
 * A task's description within the contract's bound. Claude Code reports a shell task by its
 * command, which has no bound of its own, and one row past the contract's makes a client
 * refuse the whole list: a longer one is cut on a character boundary and ends in an ellipsis.
 */
export function boundedTaskDescription(text: string): string {
  return cutText(text, BACKGROUND_TASK_DESCRIPTION_MAX)
}

function cutText(text: string, max: number): string {
  if (text.length <= max) return text
  let end = max - 1
  // Never half of a surrogate pair.
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return `${text.slice(0, end)}…`
}
/** The longest line of Claude Code's own the chat shows. */
const NOTICE_MAX = 1000
/** Claude starts MCP servers in the background; this long is a server still worth waiting for. */
const MCP_SETTLE_MS = 30_000
/** How long a started session waits for the MCP servers it was given before it takes turns
    without them; they keep connecting meanwhile. */
export const MCP_ACTIVATE_MS = 30_000
const MCP_SETTLE_POLL_MS = 1_000
/** How long a start that goes on without some servers may ask which ones. */
const MCP_STATUS_MS = 2_000
type McpSettling = { timer?: ReturnType<typeof setTimeout> | undefined }

export type ClaudeStartOptions = {
  instructions?: string | undefined
  model?: string | undefined
  effort?: string | undefined
  /** A tier the model declares; `ultracode` turns Ultracode on beside the effort. */
  serviceTier?: string | undefined
  approval?: ApprovalMode | undefined
  ephemeral?: boolean | undefined
  mcpServers?: McpServerConfig[] | undefined
  mcpCredentials?: Record<string, string> | undefined
  context?: ProviderContextSettings | undefined
  /** Local plugin folders the session loads, as `--plugin-dir` does; never written to the config folder. */
  plugins?: readonly string[] | undefined
  /** The session looks and never changes anything, whatever the user's settings allow (read-only.ts). */
  readOnly?: boolean | undefined
  /**
   * A writing job that must not use tools: the session starts without Claude Code's
   * built-in tools and without MCP servers other than `mcpServers`, so their
   * definitions are not in every request.
   */
  toolless?: boolean | undefined
}

/**
 * Claude Code reads both settings from its environment: the window as a token
 * budget it clamps to the model's own, the compaction point as a percent that
 * can only bring compaction earlier. `DISABLE_AUTO_COMPACT` keeps a manual
 * /compact working, unlike `DISABLE_COMPACT`.
 */
export function claudeContextEnvironment(context: ProviderContextSettings | undefined) {
  if (!context) return {}
  return {
    ...(context.window !== undefined
      ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(context.window) }
      : {}),
    ...(context.compactAt === 'off'
      ? { DISABLE_AUTO_COMPACT: '1' }
      : context.compactAt !== undefined
        ? { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(context.compactAt) }
        : {}),
  }
}

export type ClaudeTurnOptions = Pick<ClaudeStartOptions, 'model' | 'effort' | 'serviceTier'> & {
  /** The turn only plans, in Claude Code's plan permission mode. Absent: plan mode ends. */
  plan?: boolean | undefined
}

/**
 * The answer to the plan's ExitPlanMode call in a plan turn. Plan mode stays on and the turn
 * ends: the user reads the plan and builds it or asks for changes with their next prompt.
 */
export const PLAN_HANDED_OVER =
  'The user reads this plan and answers in their next message, to build it or to ask for changes. Stay in plan mode and end your turn now in one short sentence, without repeating the plan.'

function applyClaudeTurnOptions(
  current: ClaudeStartOptions,
  next: ClaudeTurnOptions,
): ClaudeStartOptions {
  if (Object.keys(next).length === 0) return current
  const merged = { ...current }
  for (const field of ['model', 'effort', 'serviceTier'] as const) {
    if (!(field in next)) continue
    const value = next[field]
    if (value === undefined) delete merged[field]
    else merged[field] = value
  }
  return merged
}

/** claude 2.1.296 fails `--resume` of an id it has no transcript for with this result. */
function isMissingClaudeConversation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (/No conversation found with session ID/i.test(message)) return true
  if (typeof error === 'object' && error !== null && 'startExitDetail' in error) {
    const detail = (error as { startExitDetail?: unknown }).startExitDetail
    if (typeof detail === 'string' && /No conversation found with session ID/i.test(detail))
      return true
  }
  return false
}

/**
 * Claude Code fails `--resume` of a session started in its experimental Code
 * Mode while that mode is off, and names `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`
 * in the env block of `--settings` as the way to resume it (#2656).
 */
function isClaudeCodeModeSession(error: unknown): boolean {
  return /started in Code Mode.*off in this run/i.test(
    error instanceof Error ? error.message : String(error),
  )
}

/**
 * A Claude CLI that does not know a flag fails at once with a usage error: commander
 * prints "error: unknown option '--x'". No real CLI may run where this was written,
 * so any such refusal of a toolless start counts, not one exact text. The process writes it to
 * stderr, which this adapter reads itself: the error then has it as `startExitDetail`.
 */
const REFUSED_OPTION =
  /unknown option|unrecognized option|unknown argument|invalid option|too many arguments/i

function isRefusedOption(error: unknown): boolean {
  if (REFUSED_OPTION.test(error instanceof Error ? error.message : String(error))) return true
  const detail = (error as { startExitDetail?: unknown } | null)?.startExitDetail
  return typeof detail === 'string' && REFUSED_OPTION.test(detail)
}

/**
 * Claude CLIs, by file and its size and time (a new version is a new file), that refused a
 * toolless start. Their writing jobs start with every tool, as before, without paying the
 * failed start again.
 */
const toollessRefusedBy = new Set<string>()

/** The Claude CLI this environment starts, as a file and its size and time. */
function claudeCliIdentity(environment: NodeJS.ProcessEnv): string | undefined {
  const file = locateCommandSync('claude', environment)
  if (!file) return undefined
  try {
    const stats = statSync(file)
    return `${file}\u0000${stats.size}\u0000${stats.mtimeMs}`
  } catch {
    return file
  }
}

type ClaudeSettings = Exclude<ClaudeQueryOptions['settings'], string | undefined>

function withClaudeCodeMode(settings: ClaudeSettings | undefined): ClaudeSettings {
  return { ...settings, env: { ...settings?.env, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } }
}

function sameNames(
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined,
): boolean {
  if (!left || !right) return left === right
  return left.size === right.size && [...left].every((name) => right.has(name))
}

type ImageMediaType = 'image/gif' | 'image/jpeg' | 'image/png' | 'image/webp'

const IMAGE_MIME_TYPES = new Map<string, ImageMediaType>([
  ['.gif', 'image/gif'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
])

/** Build one SDK user message; prompts and file contents never travel on argv. */
export async function claudeUserMessage(
  text: string,
  attachments: string[] = [],
  sessionId?: string,
): Promise<SDKUserMessage> {
  const files = attachments.filter(
    (file) => !IMAGE_MIME_TYPES.has(path.extname(file).toLowerCase()),
  )
  const prompt = withAttachedFilePaths(text, files)

  // Claude Code only recognizes slash commands and skills when the last content block is text;
  // images go first in attachment order, followed by the text block.
  const content: Exclude<SDKUserMessage['message']['content'], string> = []
  for (const file of attachments) {
    const mediaType = IMAGE_MIME_TYPES.get(path.extname(file).toLowerCase())
    if (mediaType)
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: mediaType, data: await readFile(file, 'base64') },
      })
  }
  content.push({ type: 'text', text: prompt })
  return {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    uuid: crypto.randomUUID(),
    ...(sessionId ? { session_id: sessionId } : {}),
  }
}

class PromptQueue implements AsyncIterable<SDKUserMessage> {
  readonly #values: SDKUserMessage[] = []
  readonly #waiters: Array<(result: IteratorResult<SDKUserMessage>) => void> = []
  #closed = false

  push(value: SDKUserMessage): void {
    if (this.#closed) throw new Error('Claude Code prompt stream is closed')
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value, done: false })
    else this.#values.push(value)
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const value = this.#values.shift()
        if (value) return Promise.resolve({ value, done: false })
        if (this.#closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
      return: () => {
        this.close()
        return Promise.resolve({ value: undefined, done: true })
      },
    }
  }
}

type PendingApproval = {
  /** `mode`: the access mode that answered it rather than the person. */
  finish(result: PermissionResult, mode?: ApprovalMode): void
  toolName: string
  input: ToolInput
  suggestions: NonNullable<Parameters<CanUseTool>[2]['suggestions']>
  toolUseId: string
  request: ApprovalRequest
  /** The project file it edits, which "for this session" covers from then on. */
  editedFile: string | undefined
  /** The sub-agent that asks (`CanUseTool` `agentID`); absent for the main agent. */
  agentId: string | undefined
}

type PendingUserInput = {
  finish(result: PermissionResult): void
  input: ToolInput
  toolUseId: string
  request: UserInputRequest
  agentId: string | undefined
}

type StreamBlock = {
  id: string
  turnId: string
  type: 'message' | 'reasoning'
  text: string
  createdAt: number
}

export class ClaudeCodeAdapter extends EventEmitter<ClaudeAdapterEvents> {
  readonly #createQuery: ClaudeQueryFactory
  readonly #spawn: ClaudeSpawn
  readonly #cliIdentity: () => string | undefined
  readonly #environment: NodeJS.ProcessEnv
  /** The config folder the CLI runs in, where its sessions are saved. */
  readonly #configDir: string
  readonly #startupTimeoutMs: number
  readonly #mcpActivateMs: number
  /** `refused`: Claude Code said that one of them cannot connect; otherwise they are slow. */
  #mcpStartIssue: { servers: string[]; why: string; refused?: true } | undefined
  /** Whether the chat was told which servers it started without (once, at the next turn). */
  #mcpIssueTold = true
  /** The servers handed over again before each turn while some are missing. */
  #mcpRetry:
    | { query: ClaudeQueryRuntime; servers: Parameters<typeof activateClaudeMcpServers>[2] }
    | undefined
  /** The names the person knows the session's MCP servers by, by id. */
  #mcpNames = new Map<string, string>()
  readonly #stopLimits: ClaudeStopLimits
  #workspacePath = ''
  /** The first command of this process: its shell starts in the project, wherever the last one stood. */
  #firstCommand: string | undefined
  #threadId = ''
  /** See `savedThrough`. */
  #savedThrough: string | undefined
  readonly #saveWaitMs: number | undefined
  #options: ClaudeStartOptions = {}
  #reportedModel: string | undefined
  #sessionId: string | undefined
  #resumeOnRestart = false
  /** Resumed only with Code Mode on, which new sessions never get. */
  #codeModeSession = false
  #query: ClaudeQueryRuntime | undefined
  #queryAbort: AbortController | undefined
  #bootstrapReady: ReturnType<typeof createClaudeMcpBootstrap> | undefined
  #redactor = new ClaudeMcpRedactor()
  #promptQueue: PromptQueue | undefined
  #steerPreparation: Promise<void> = Promise.resolve()
  #interruptCount = 0
  /** Sign-ins to MCP servers under way, by login: each asks Claude again and again until it ends. */
  #mcpSignIns = new Map<string, () => void>()
  #queryGeneration = 0
  #sessionGeneration = 0
  #configuration: Promise<void> = Promise.resolve()
  #starting: Promise<void> | undefined
  readonly #processes = new Set<ReturnType<ClaudeSpawn>>()
  #activeTurnId: string | undefined
  #lastPromptTurnId: string | undefined
  /** The latest turn, running or not: a question asked between turns belongs to it. */
  #lastTurnId: string | undefined
  /** The turn showed an answer or a line of Claude Code's own, so its result says nothing new. */
  #turnSpoke = false
  /** What Claude Code said about a refused request, until the run it ended is over. */
  #refusal: { id: string; text: string } | undefined
  /** The errors the turn has had, as the chat shows them. */
  #turnErrors: string[] = []
  /** The live query runs in plan mode: set by a plan turn, until a turn without it. */
  #planMode = false
  #interruptRequested = false
  /**
   * The events of an API error message (see #onMessage), held until the turn shows whether
   * it ended on that error or went on from it.
   */
  #heldApiError: DomainEvent[] | undefined
  #heldApiErrorKind: string | undefined
  /**
   * Steers sent during the current turn, by uuid, and whether the CLI reported that their run
   * started, so a stop receipt or a result can tell which of them still run.
   */
  readonly #turnSteers = new Map<string, boolean>()
  /** The CLI reports each prompt's lifecycle (`msg_lifecycle_v1`). */
  #messageLifecycle = false
  /**
   * The turn's prompt while no message shows that the CLI took it up. A run Claude starts by
   * itself, such as its report on a finished background task, can still come before it.
   * `queued`: the CLI said that it holds the prompt back.
   */
  #waitingPrompt: { uuid: string; queued: boolean } | undefined
  /** This CLI names the prompt a message answers, so one it leaves out is not answered yet. */
  #namesPrompts = false
  /** A run ended while the turn's prompt or a steer waited to start; that run's status. */
  #heldTurnStatus: 'completed' | 'failed' | 'interrupted' | undefined
  /** A stop left steers queued: the SDK runs them next, still inside the turn they steered. */
  #steersOutliveRun = false
  /** Settles once a stop receipt is read; the stopped run's result may overtake it. */
  #stopReceipt: Promise<void> | undefined
  /** A Stop waiting for the stopped run's result, and the deadline that ends it without one. */
  #stopDeadline:
    | {
        query: ClaudeQueryRuntime
        turnId: string
        timer: ReturnType<typeof setTimeout>
        ended: Promise<void>
        end: () => void
        /** Stop requests for this run still waiting for Claude's answer. */
        asking: number
        /** Claude accepted a Stop of this run, so the run's end is that Stop's outcome. */
        accepted?: boolean
      }
    | undefined
  /**
   * The SDK's `total_cost_usd` is a running total for the current query. Undefined: a resumed
   * query whose earlier total is not known, so its first total carries an unknown past.
   */
  #queryCostUsd: number | undefined = 0
  /** What the main chain's latest request held in context, or 0 before the first one. */
  #contextTokens = 0
  #disposed = false
  readonly #pendingApprovals = new Map<string, PendingApproval>()
  /** Files the user allowed edits of for the session. Each card named exactly one. */
  readonly #sessionFiles = new Set<string>()
  readonly #pendingUserInputs = new Map<string, PendingUserInput>()
  #streamMessageId: string | undefined
  readonly #streamBlocks = new Map<number, StreamBlock>()
  /** Edit calls whose input still streams, by block index: their path is read early. */
  readonly #streamPaths = new Map<number, { itemId: string; tool: string; path: PartialPath }>()
  readonly #streamItems = new Map<string, Item>()
  /** Tool calls awaiting their result, by tool_use id, so the result lands on the call. */
  readonly #toolCalls = new Map<string, Item>()
  readonly #streamedMessageIds = new Set<string>()
  /** system/init `skills` and `terminal_slash_commands`; they arrive with the first prompt. */
  #skillNames: ReadonlySet<string> | undefined
  #terminalCommands: ReadonlySet<string> | undefined
  /** Polls MCP startup after a query starts, until nothing is pending. */
  #mcpSettling: McpSettling | undefined
  /** The latest status list still had a server starting. */
  #mcpPending = false
  readonly #subagents = new ClaudeSubagents((event) => this.emit('event', event))
  /** A compaction or a try again under way, as lines of the chat. */
  readonly #waits = new ClaudeWaits((event) => this.emit('event', event))
  /** The process still runs background work that reports by starting a turn of its own. */
  #backgroundTasks: Array<string | undefined> = []
  /** The live background tasks a user can see and stop: no helper, nothing ambient. */
  #stoppableTasks: BackgroundRow[] = []
  /** What the calls that start tasks run, and which call started which task (task-kind.ts). */
  readonly #taskCalls = new TaskCalls()
  /** Every task that was in that list and whose last report has not come, and its kind. */
  readonly #listedTasks = new Map<string, unknown>()
  /** The live background helpers and workflows. */
  #backgroundAgents: BackgroundRow[] = []
  /** Those a Stop at rest ended: Claude starts no turn about them. */
  #stoppedAgents: ReadonlySet<string> = new Set()
  /**
   * A background helper finished outside an active turn and Claude's follow-up turn has not
   * emitted its opening frame yet. Bounded by a timer so a silent finish never stalls callers.
   */
  #pendingAgentFollowUp = false
  #pendingAgentFollowUpTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * Wake-ups the agent scheduled in this process (`loop`, `cron:<id>`), by epoch ms. Claude
   * Code keeps them in the process: an in-memory cron "dies when this Claude session ends".
   */
  readonly #wakes = new Map<string, number>()
  /** The recurring ones among them, which are due again after each fire. */
  readonly #cronRepeats = new Map<string, CronRepeat>()
  /** A wake-up is due within the hour, so the process holds work. */
  #wakeHeld = false
  #wakeTimer: ReturnType<typeof setTimeout> | undefined
  /** ScheduleWakeup, CronCreate and CronDelete calls awaiting their result, by tool_use id. */
  readonly #pendingWakeTools = new Map<string, { name: string; input: unknown }>()
  /** PushNotification calls awaiting their result, by tool_use id: what each says. */
  readonly #pendingPings = new Map<string, string>()
  #tasks: ClaudeTask[] = []
  readonly #pendingTaskTools = new Map<string, PendingTaskTool>()

  constructor(
    options: {
      createQuery?: ClaudeQueryFactory
      /** How the session runs: through the Agent SDK (the default) or `claude -p`. */
      runtime?: ClaudeRuntime | undefined
      spawn?: ClaudeSpawn
      environment?: NodeJS.ProcessEnv
      startupTimeoutMs?: number
      /** How long a started session waits for its MCP servers (MCP_ACTIVATE_MS). */
      mcpActivateMs?: number
      /** How long a Stop may wait for the stopped run's result before the turn ends without it. */
      stopTimeoutMs?: number | ClaudeStopLimits
      /** How long `forkThread` waits for the end of the conversation to be saved. */
      saveWaitMs?: number
      /**
       * The config folder of the account this adapter runs as. Its sessions,
       * models and plan are that account's. Absent: the default one.
       */
      accountHome?: string | undefined
      /** Names the Claude CLI that starts, to remember one that refused a toolless start. */
      cliIdentity?: () => string | undefined
    } = {},
  ) {
    super()
    this.#cliIdentity = options.cliIdentity ?? (() => claudeCliIdentity(this.#environment))
    this.#createQuery =
      options.createQuery ?? (options.runtime === 'cli' ? createClaudeCliQuery : createClaudeQuery)
    this.#spawn = options.spawn ?? spawnCli
    this.#environment = withClaudeAccount(options.environment ?? process.env, options.accountHome)
    this.#configDir = CLAUDE_ACCOUNT_HOME.defaultHome(this.#environment)
    this.#startupTimeoutMs = options.startupTimeoutMs ?? CLAUDE_STARTUP_TIMEOUT_MS
    this.#mcpActivateMs = options.mcpActivateMs ?? MCP_ACTIVATE_MS
    if (!Number.isFinite(this.#startupTimeoutMs) || this.#startupTimeoutMs <= 0)
      throw new Error('Claude startup timeout must be a positive number')
    const stop = options.stopTimeoutMs ?? CLAUDE_STOP_LIMITS
    this.#stopLimits =
      typeof stop === 'number' ? { unanswered: stop, ending: stop, background: stop } : stop
    if (Object.values(this.#stopLimits).some((ms) => !Number.isFinite(ms) || ms <= 0))
      throw new Error('Claude stop timeout must be a positive number')
    this.#saveWaitMs = options.saveWaitMs
  }

  get capabilities(): Capabilities {
    return CLAUDE_CAPABILITIES
  }

  onDisconnected(listener: () => void): () => void {
    this.on('disconnected', listener)
    return () => this.off('disconnected', listener)
  }

  async startThread(workspacePath: string, options: ClaudeStartOptions = {}): Promise<Thread> {
    const sessionId = crypto.randomUUID()
    const threadId = `claude-${sessionId}`
    await this.#openSession(threadId, sessionId, workspacePath, options, false)
    return {
      id: threadId,
      provider: 'claude-code',
      workspacePath,
      createdAt: Date.now(),
    }
  }

  async resumeThread(
    threadId: string,
    workspacePath: string,
    options: ClaudeStartOptions = {},
  ): Promise<Thread> {
    const sessionId = threadId.startsWith('claude-') ? threadId.slice('claude-'.length) : threadId
    await this.#openSession(threadId, sessionId, workspacePath, options, true)
    return {
      id: threadId,
      provider: 'claude-code',
      workspacePath,
      createdAt: Date.now(),
    }
  }

  /**
   * The newest message of the main conversation, by the id its record in the session's
   * transcript has too (Agent SDK 0.3.296: `resumeSessionAt` takes `SDKAssistantMessage.uuid`).
   * Claude Code writes the transcript a little after it streams a message, so a copy of the
   * session is whole only once it holds this one. Kept when the session ends; undefined while
   * this process added nothing to the conversation.
   */
  savedThrough(): string | undefined {
    return this.#savedThrough
  }

  /**
   * Starts a new session that already holds the conversation of a saved one.
   * The saved session may belong to another account: `from.accountHome` is
   * that account's config folder, absent for the default one. It stays as it
   * was; the new session is a copy of it in this account's folder. It rejects
   * when the saved session does not come to hold `from.through`, what the
   * session it was saved by named last (`savedThrough`).
   */
  async forkThread(
    workspacePath: string,
    from: {
      threadId: string
      accountHome?: string | undefined
      through?: string | undefined
    },
    options: ClaudeStartOptions = {},
  ): Promise<Thread> {
    const sessionId = crypto.randomUUID()
    const threadId = `claude-${sessionId}`
    const source = from.threadId.startsWith('claude-')
      ? from.threadId.slice('claude-'.length)
      : from.threadId
    const copy = await carryClaudeSession(
      source,
      from.accountHome ?? CLAUDE_ACCOUNT_HOME.defaultHome(),
      { configDir: this.#configDir, sessionId, cwd: workspacePath },
      { through: from.through, waitMs: this.#saveWaitMs },
    )
    if (!copy) throw new Error('Claude Code has no saved conversation to carry on.')
    // The copy carries the source's total on, as a resumed session does.
    const carried = lastClaudeSessionCosts.get(source)
    if (carried !== undefined) rememberClaudeSessionCost(sessionId, carried)
    try {
      await this.#openSession(threadId, sessionId, workspacePath, options, 'fork')
    } catch (error) {
      await copy.remove()
      throw error
    }
    return {
      id: threadId,
      provider: 'claude-code',
      workspacePath,
      createdAt: Date.now(),
    }
  }

  /** Let the owner collect losses from an effort restart before it composes this prompt. */
  prepareTurn(threadId: string, options: ClaudeTurnOptions): Promise<void> | undefined {
    const effortSame = !('effort' in options) || options.effort === this.#options.effort
    const tierSame =
      !('serviceTier' in options) || options.serviceTier === this.#options.serviceTier
    if (effortSame && tierSame) return
    return this.#configure(() => this.#applyTurnOptions(threadId, options))
  }

  async sendTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    options: ClaudeTurnOptions = {},
  ): Promise<string> {
    const interruptCount = this.#interruptCount
    this.#retryMcp()
    return this.#configure(async () =>
      this.#sendTurn(threadId, text, attachments, options, interruptCount),
    )
  }

  async #sendTurn(
    threadId: string,
    text: string,
    attachments: string[],
    options: ClaudeTurnOptions,
    interruptCount: number,
  ): Promise<string> {
    await this.#applyTurnOptions(threadId, options)
    const queue = this.#requirePromptQueue()
    const message = await claudeUserMessage(text, attachments, this.#sessionId)
    this.#assertThread(threadId)
    if (queue !== this.#promptQueue || interruptCount !== this.#interruptCount)
      throw new Error('Claude prompt preparation was interrupted')
    // An unsolicited reply may have arrived while reading the attachments.
    if (this.#activeTurnId) throw new Error('Claude already has a running turn')
    queue.push(message)
    this.#savedThrough = message.uuid
    const turnId = this.#startTurn(true)
    if (message.uuid) this.#waitingPrompt = { uuid: message.uuid, queued: false }
    return turnId
  }

  async #applyTurnOptions(threadId: string, options: ClaudeTurnOptions): Promise<void> {
    this.#assertThread(threadId)
    if (this.#activeTurnId) throw new Error('Claude already has a running turn')

    const previous = this.#options
    const next = applyClaudeTurnOptions(previous, options)
    const flagSettings = claudeLiveEffortSettings(previous, next)
    if (flagSettings) {
      const query = this.#requireQuery()
      if (typeof query.applyFlagSettings === 'function') {
        if (previous.model !== next.model) {
          await query.setModel(next.model)
          if (query !== this.#query)
            throw new Error('Claude session changed during model selection')
          this.#options = { ...this.#options, model: next.model }
        }
        let applied = false
        try {
          await query.applyFlagSettings(flagSettings)
          applied = true
        } catch (error) {
          if (query !== this.#query || this.#disposed)
            throw new Error('Claude session changed during effort selection')
          this.#log(
            `Claude live effort update failed: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        if (applied) {
          if (query !== this.#query)
            throw new Error('Claude session changed during effort selection')
          if (flagSettings.ultracode === true) this.#confirmUltracode(query)
        } else {
          await this.#restartSession(next)
        }
      } else {
        await this.#restartSession(next)
      }
    } else if (previous.model !== next.model) {
      const query = this.#requireQuery()
      await query.setModel(next.model)
      if (query !== this.#query) throw new Error('Claude session changed during model selection')
    }
    this.#assertThread(threadId)
    this.#options = next
    // Plan mode is a permission mode of its own: a plan turn enters it, the next turn without
    // `plan` goes back to the chat's access level.
    const plan = options.plan === true
    if (plan !== this.#planMode) {
      const query = this.#requireQuery()
      await query.setPermissionMode(plan ? 'plan' : PERMISSION_MODE[next.approval ?? 'ask'])
      if (query !== this.#query)
        throw new Error('Claude session changed during plan mode selection')
      this.#assertThread(threadId)
      this.#planMode = plan
    }
  }

  /** Called as a turn starts, before the send promise settles. */
  isPromptTurn(id: string): boolean {
    return this.#lastPromptTurnId === id
  }

  #startTurn(prompted = false): string {
    this.#clearPendingAgentFollowUp()
    const turnId = `${this.#threadId}-turn-${crypto.randomUUID()}`
    if (prompted) this.#lastPromptTurnId = turnId
    this.#activeTurnId = turnId
    this.#steerPreparation = Promise.resolve()
    this.#lastTurnId = turnId
    this.#turnSpoke = false
    this.#refusal = undefined
    this.#turnErrors = []
    this.#interruptRequested = false
    this.#turnSteers.clear()
    this.#waitingPrompt = undefined
    this.#steersOutliveRun = false
    this.#heldTurnStatus = undefined
    this.emit('event', {
      type: 'turn.started',
      turn: { id: turnId, threadId: this.#threadId, status: 'running', createdAt: Date.now() },
    })
    this.#tellMcpIssue(turnId)
    return turnId
  }

  /** One calm line in the chat, once, naming the servers the session started without. */
  #tellMcpIssue(turnId: string): void {
    const issue = this.#mcpStartIssue
    if (!issue || this.#mcpIssueTold) return
    this.#mcpIssueTold = true
    const names = issue.servers.map((id) => this.#mcpNames.get(id) ?? id)
    this.#emitNotice(`${turnId}-mcp-missing`, turnId, startedWithoutText(names, issue.refused))
  }

  #emitNotice(id: string, turnId: string, text: string): void {
    this.emit('event', {
      type: 'item.completed',
      item: { id, turnId, type: 'notice', status: 'completed', text, createdAt: Date.now() },
    })
  }

  /** Shows a line Claude Code wrote for the user itself, in the turn it belongs to. */
  #showNotice(id: string, text: string): void {
    const turnId = this.#activeTurnId ?? this.#lastTurnId
    // A hook's reason repeats the whole prompt after it, which stands right above.
    const own = text.replace(/\n+Original prompt:[\s\S]*$/, '').trim()
    const shown = cutText(this.#redactor.redact(own), NOTICE_MAX)
    if (!turnId || !shown) return
    this.#turnSpoke = true
    this.#emitNotice(`${id}-notice`, turnId, shown)
  }

  /** Shows why a request was refused, unless an error of the turn already says it. */
  #tellRefusal(): void {
    const refusal = this.#refusal
    this.#refusal = undefined
    if (!refusal || this.#turnErrors.some((error) => error.includes(refusal.text))) return
    this.#showNotice(refusal.id, refusal.text)
  }

  /** Before a turn: servers still missing are tried again; connected ones are done. */
  #retryMcp(): void {
    const retry = this.#mcpRetry
    if (!retry || retry.query !== this.#query || !this.#mcpStartIssue) return
    void this.#retryMissingMcp(retry.query, retry.servers).catch((error: unknown) => {
      this.#log(`Claude MCP retry failed: ${this.#redactor.redact(String(error))}`)
    })
  }

  async #retryMissingMcp(
    query: ClaudeQueryRuntime,
    servers: Parameters<typeof activateClaudeMcpServers>[2],
  ): Promise<void> {
    const statuses = await query.mcpServerStatus()
    const issue = this.#mcpStartIssue
    if (query !== this.#query || !issue) return
    const statusOf = (id: string) => statuses.find((status) => status.name === id)?.status
    const missing = issue.servers.filter((id) => statusOf(id) !== 'connected')
    if (missing.length === 0) {
      this.#mcpStartIssue = undefined
      this.#mcpRetry = undefined
      return
    }
    this.#mcpStartIssue = { ...issue, servers: missing }
    // One that failed connects again by itself. Handing servers over replaces the whole set,
    // so it takes all of them, and only one Claude Code does not know yet needs it.
    const failed = missing.filter((id) => ![undefined, 'pending'].includes(statusOf(id)))
    if (failed.length < missing.length || !query.reconnectMcpServer) {
      await query.setMcpServers(servers)
      return
    }
    const errors: string[] = []
    for (const id of failed) {
      try {
        await query.reconnectMcpServer(id)
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    if (query === this.#query) this.emit('mcpChanged')
    if (errors.length > 0) throw new Error(errors.join('; '))
  }

  async steer(threadId: string, text: string, attachments: string[] = []): Promise<void> {
    this.#assertThread(threadId)
    if (!this.#activeTurnId) throw new Error('there is no running Claude turn to steer')
    const queue = this.#requirePromptQueue()
    const turnId = this.#activeTurnId
    const interruptCount = this.#interruptCount
    const prepare = this.#steerPreparation.then(async () => {
      const current = () =>
        queue === this.#promptQueue &&
        turnId === this.#activeTurnId &&
        interruptCount === this.#interruptCount
      if (!current()) throw new Error('there is no running Claude turn to steer')
      const message = await claudeUserMessage(text, attachments, this.#sessionId)
      if (!current()) throw new Error('there is no running Claude turn to steer')
      queue.push({ ...message, priority: 'now' })
      this.#turnSteers.set(message.uuid!, false)
    })
    this.#steerPreparation = prepare.catch(() => {})
    return prepare
  }

  async interrupt(): Promise<void> {
    this.#interruptCount++
    const turnId = this.#activeTurnId
    const query = this.#query
    if (!query) return
    if (!turnId) return this.#stopBackgroundAgents(query)
    const redactor = this.#redactor
    this.#interruptRequested = true
    const abandoned = this.#awaitStoppedRun(query, turnId)
    const deadline = this.#stopDeadline
    if (deadline) deadline.asking += 1
    // The SDK keeps queued async messages through an interrupt and lists them in its receipt.
    const stopping = query.interrupt().then((receipt) => {
      if (deadline) deadline.accepted = true
      if (
        this.#query === query &&
        this.#activeTurnId === turnId &&
        receipt?.still_queued.some((uuid) => this.#turnSteers.has(uuid))
      )
        this.#steersOutliveRun = true
    })
    const receipt =
      this.#turnSteers.size > 0
        ? stopping.then(
            () => undefined,
            () => undefined,
          )
        : undefined
    if (receipt) this.#stopReceipt = receipt
    try {
      // A request the CLI never answers must not hold Stop open: the deadline ends both.
      await Promise.race([stopping, abandoned])
    } catch (error) {
      // The turn keeps running, so a later error result is real and must still surface.
      // Not when another Stop of the same run was accepted or is still being asked: a
      // repeat Stop can fail because the run is already ending, and that leaves the other
      // Stop standing, its error result still the expected end of a Stop.
      const otherStop =
        deadline !== undefined &&
        this.#stopDeadline === deadline &&
        (deadline.accepted === true || deadline.asking > 1)
      if (this.#query === query && !otherStop) {
        this.#interruptRequested = false
        this.#clearStopDeadline(false)
      }
      throw new Error(redactor.redact(error instanceof Error ? error.message : String(error)))
    } finally {
      if (deadline) deadline.asking -= 1
      if (receipt && this.#stopReceipt === receipt) this.#stopReceipt = undefined
    }
  }

  /**
   * A Stop at rest: background helpers work on after the turn that started them. An interrupt
   * ends them too, with the requests they wait on, and leaves the shell commands beside them
   * running; its answer comes once the last one is reported, and neither a result nor a turn
   * about them follows (claude 2.1.354). That is so for a client that does not declare
   * `perTaskStopAffordance`: with it an interrupt would spare them.
   */
  async #stopBackgroundAgents(query: ClaudeQueryRuntime): Promise<void> {
    if (this.#backgroundAgents.length === 0) return
    this.#stoppedAgents = new Set(this.#backgroundAgents.map((agent) => agent.id))
    const limit = this.#stopLimits.unanswered
    let timer: ReturnType<typeof setTimeout> | undefined
    const silent = new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), limit)
      timer.unref?.()
    })
    try {
      const unanswered = await Promise.race([query.interrupt().then(() => false), silent])
      if (unanswered) this.#abandonStoppedTurn(query, undefined, limit)
    } catch (error) {
      this.#stoppedAgents = new Set()
      throw new Error(this.#redactor.redact(error instanceof Error ? error.message : String(error)))
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Starts the wait for the stopped run's result. The returned promise settles once the
   * stop is over: the run reported, the turn ended, or the deadline ended it. A second Stop
   * keeps the first deadline.
   */
  #awaitStoppedRun(query: ClaudeQueryRuntime, turnId: string): Promise<void> {
    const current = this.#stopDeadline
    if (current?.query === query && current.turnId === turnId) return current.ended
    this.#clearStopDeadline()
    let end!: () => void
    const ended = new Promise<void>((resolve) => {
      end = resolve
    })
    const since = Date.now()
    const wait = (ms: number, lastRead: boolean) => {
      const timer = setTimeout(() => {
        const deadline = this.#stopDeadline
        if (deadline?.timer !== timer) return
        const limit = this.#stopLimit(deadline.accepted === true)
        const left = since + limit - Date.now()
        // On a busy machine this can run late, before what Claude said meanwhile was read.
        if (left > 0 || !lastRead) {
          deadline.timer = left > 0 ? wait(left, false) : wait(Math.min(limit, 250), true)
          return
        }
        this.#stopDeadline = undefined
        this.#abandonStoppedTurn(query, turnId, limit)
        end()
      }, ms)
      timer.unref?.()
      return timer
    }
    const timer = wait(this.#stopLimit(false), false)
    this.#stopDeadline = { query, turnId, timer, ended, end, asking: 0 }
    return ended
  }

  #stopLimit(accepted: boolean): number {
    if (this.hasBackgroundWork()) return this.#stopLimits.background
    return accepted ? this.#stopLimits.ending : this.#stopLimits.unanswered
  }

  /**
   * `over`: the stopped run reported or the turn ended, so a Stop still waiting for Claude's
   * answer is done. Otherwise only the deadline goes, and that answer still decides.
   */
  #clearStopDeadline(over = true): void {
    const deadline = this.#stopDeadline
    if (!deadline) return
    this.#stopDeadline = undefined
    clearTimeout(deadline.timer)
    if (over) deadline.end()
  }

  /**
   * Claude neither ended the stopped run nor, possibly, answered the Stop: the CLI hung or
   * lost the request, and the turn would run on behind a chat that says it is stopping.
   * End the turn as stopped and the process with it. The owner starts a new process for
   * the next prompt, which resumes the session.
   */
  #abandonStoppedTurn(query: ClaudeQueryRuntime, turnId: string | undefined, limit: number): void {
    if (this.#disposed || this.#query !== query || this.#activeTurnId !== turnId) return
    this.#log(
      `Claude did not end the stopped ${turnId ? 'turn' : 'helpers'} within ${describeDuration(limit)}; ending its process`,
    )
    this.#settleHeldApiError(false)
    this.#completeStreamingItems('failed', 'interrupted')
    // Before the disconnect: the owner detaches this session then and drops its events.
    if (turnId) this.emit('event', { type: 'turn.completed', turnId, status: 'interrupted' })
    this.#activeTurnId = undefined
    this.#interruptRequested = false
    this.#turnSteers.clear()
    this.#heldTurnStatus = undefined
    this.#steersOutliveRun = false
    this.#stopReceipt = undefined
    this.#clearStreamingState()
    // A new generation keeps the closed query's late messages and its end from reporting.
    this.#queryGeneration += 1
    this.#stopMcpSettle()
    this.#queryAbort?.abort()
    this.#promptQueue?.close()
    this.#queryAbort = undefined
    this.#promptQueue = undefined
    this.#query = undefined
    try {
      query.close()
    } catch (error) {
      this.#log(`Could not close Claude: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.#subagents.endSession()
    this.#endBackgroundWork()
    this.#settlePending('Claude turn was stopped.')
    this.emit('disconnected')
  }

  async setApproval(approval: ApprovalMode): Promise<void> {
    return this.#configure(async () => {
      this.#assertThread(this.#threadId)
      const query = this.#requireQuery()
      // In plan mode the access level waits: it applies once a turn leaves plan mode.
      if (!this.#planMode) {
        await query.setPermissionMode(PERMISSION_MODE[approval])
        if (query !== this.#query)
          throw new Error('Claude session changed during permission selection')
      }
      this.#assertThread(this.#threadId)
      this.#options = { ...this.#options, approval }
      this.#sessionFiles.clear()
      this.#allowWhatNoLongerAsks(approval)
    })
  }

  /**
   * Requests that already wait and that the new mode would not have asked about are allowed
   * now, as that mode would have allowed them; the rest keep waiting for the person. A
   * question to the person is not an approval and is never answered here.
   */
  #allowWhatNoLongerAsks(approval: ApprovalMode): void {
    // A plan turn stays read-only: its access level waits until a turn leaves plan mode.
    if (this.#planMode || asksIn(approval)) return
    for (const pending of [...this.#pendingApprovals.values()]) {
      pending.finish(
        {
          behavior: 'allow',
          updatedInput: pending.input,
          toolUseID: pending.toolUseId,
          decisionClassification: 'user_temporary',
        },
        approval,
      )
    }
  }

  #configure<T>(operation: () => Promise<T>): Promise<T> {
    const generation = this.#sessionGeneration
    const redactor = this.#redactor
    const result = this.#configuration
      .then(async () => {
        if (generation !== this.#sessionGeneration) throw new Error('Claude session is closed')
        await this.#starting
        if (generation !== this.#sessionGeneration) throw new Error('Claude session is closed')
        return operation()
      })
      .catch((error: unknown) => {
        throw claudeStartError(
          redactor.redact(error instanceof Error ? error.message : String(error)),
          error,
        )
      })
    // A rejected transition must not prevent a retry or a later control call.
    this.#configuration = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  respondToApproval(approvalId: string, decision: ApprovalDecision): void {
    const pending = this.#pendingApprovals.get(approvalId)
    if (!pending) return
    if (decision === 'approve' || decision === 'approve-session') {
      if (decision === 'approve-session' && pending.editedFile !== undefined)
        this.#sessionFiles.add(pending.editedFile)
      const updatedPermissions =
        decision === 'approve-session'
          ? sessionPermissionUpdates(pending.toolName, pending.suggestions)
          : []
      pending.finish({
        behavior: 'allow',
        updatedInput: pending.input,
        ...(updatedPermissions.length > 0 ? { updatedPermissions } : {}),
        toolUseID: pending.toolUseId,
        decisionClassification:
          updatedPermissions.length > 0 ? ('user_permanent' as const) : ('user_temporary' as const),
      })
      return
    }
    pending.finish({
      behavior: 'deny',
      message:
        decision === 'abort' ? 'User cancelled tool execution.' : 'User declined tool execution.',
      ...(decision === 'abort' ? { interrupt: true } : {}),
      toolUseID: pending.toolUseId,
      decisionClassification: 'user_reject' as const,
    })
    if (decision === 'abort') {
      void this.interrupt().catch((error: unknown) => {
        this.#log(
          `Could not stop Claude: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
    }
  }

  respondToUserInput(requestId: string, answers: Record<string, string[]>): void {
    const pending = this.#pendingUserInputs.get(requestId)
    if (!pending) return
    const sdkAnswers = Object.fromEntries(
      Object.entries(answers).map(([question, values]) => [question, values.join(', ')]),
    )
    pending.finish({
      behavior: 'allow',
      updatedInput: { ...pending.input, answers: sdkAnswers },
      toolUseID: pending.toolUseId,
      decisionClassification: 'user_temporary',
    })
  }

  /**
   * Ask the installed Claude runtime for its live model inventory without
   * sending a prompt. With `refresh`, the caller already holds a list it keeps
   * when this fails, so a discovery that cannot answer rejects instead of
   * answering with the catalog. `notLive` hears of an answer that is not the
   * runtime's own, so the caller asks again soon.
   */
  async listModels(
    options: { refresh?: boolean; notLive?: (() => void) | undefined } = {},
  ): Promise<Model[]> {
    const abort = new AbortController()
    const query = this.#createQuery({
      prompt: waitForAbort(abort.signal),
      options: this.#queryOptions({
        cwd: process.cwd(),
        abortController: abort,
        persistSession: false,
        allowedTools: [],
        mcpServers: {},
        strictMcpConfig: true,
      }),
    })
    const discoveryKey = this.#environment.CLAUDE_CONFIG_DIR ?? ''
    const fallback = (reason: string): Model[] => {
      const previous = lastDiscoveredClaudeModels.get(discoveryKey)
      if (previous) {
        this.#log(`Claude model discovery kept the last live list: ${reason}`)
        options.notLive?.()
        return previous
      }
      // The caller's list may come from an earlier launch with the live alias
      // ids, which the catalog's versioned ids would replace.
      if (options.refresh) throw new Error(`Claude model discovery did not answer: ${reason}`)
      this.#log(`Claude model discovery fell back to known values: ${reason}`)
      options.notLive?.()
      return CLAUDE_MODELS
    }
    // Settled outside the try, so a refresh that rejects is not caught as a
    // discovery failure of its own.
    let failure: string
    try {
      const models = await withTimeout(
        query.supportedModels(),
        30_000,
        'Claude model discovery timed out',
      )
      if (models.length > 0) {
        const ultracodeAvailable = await withTimeout(
          readClaudeAppliedSettings(query),
          10_000,
          'Claude settings discovery timed out',
        ).then(
          (applied) => applied?.ultracodeAvailable === true,
          (error: unknown) => {
            this.#log(`Claude Ultracode discovery failed; not offering it: ${String(error)}`)
            return false
          },
        )
        const discovered = mergeClaudeModels(models).map((model) =>
          withUltracode(model, ultracodeAvailable),
        )
        lastDiscoveredClaudeModels.set(discoveryKey, discovered)
        return discovered
      }
      failure = 'the runtime listed no models'
    } catch (error) {
      failure = String(error)
    } finally {
      abort.abort()
      query.close()
    }
    return fallback(failure)
  }

  /** The MCP servers this session loaded, from Claude's own status list. */
  async listMcpServers(threadId?: string): Promise<McpServer[]> {
    const { query, redactor } = await this.#liveQuery(threadId)
    try {
      const statuses = await query.mcpServerStatus()
      if (query === this.#query)
        this.#mcpPending = statuses.some((status) => status.status === 'pending')
      return mapClaudeMcpServers(statuses, (text) => redactor.redact(text))
    } catch (error) {
      throw new Error(redactor.redact(error instanceof Error ? error.message : String(error)))
    }
  }

  /**
   * Signs in to one of this session's MCP servers the way Claude's own `/mcp`
   * does. This process waits for the browser's redirect, and `mcpOAuth`
   * reports the end; the session then holds the new connection.
   */
  async startMcpOAuth(
    serverId: string,
    threadId: string,
  ): Promise<{ loginId: string; authUrl: string }> {
    const { query, redactor } = await this.#liveQuery(threadId)
    const generation = this.#queryGeneration
    const signIn = await startClaudeMcpSignIn(query, serverId, {
      redact: (text) => redactor.redact(text),
      isLive: () =>
        !this.#disposed && this.#query === query && generation === this.#queryGeneration,
      onComplete: (result) => {
        this.#mcpSignIns.delete(result.loginId)
        this.emit('mcpOAuth', result)
        this.emit('mcpChanged')
      },
    })
    this.#mcpSignIns.set(signIn.loginId, signIn.stop)
    return { loginId: signIn.loginId, authUrl: signIn.authUrl }
  }

  /** Stops asking Claude how a sign-in goes; `mcpOAuth` never reports it. */
  cancelMcpOAuth(loginId: string): void {
    this.#mcpSignIns.get(loginId)?.()
    this.#mcpSignIns.delete(loginId)
  }

  /** Clears the server's stored sign-in; Claude drops this session's connection to it too. */
  async signOutMcpServer(serverId: string, threadId: string): Promise<void> {
    const { query, redactor } = await this.#liveQuery(threadId)
    if (!query.mcpClearAuth) throw new Error(CLAUDE_MCP_CONTROL_UNSUPPORTED)
    try {
      await query.mcpClearAuth(serverId)
    } catch (error) {
      throw new Error(redactor.redact(error instanceof Error ? error.message : String(error)))
    }
    this.emit('mcpChanged')
  }

  /**
   * Connects to the server again, with whatever sign-in is stored now. Claude
   * refuses a server that waits for a sign-in ("Server status: needs-auth",
   * claude 2.1.336) and its status list already says so, so that is no error.
   */
  async reconnectMcpServer(serverId: string, threadId: string): Promise<void> {
    const { query, redactor } = await this.#liveQuery(threadId)
    if (!query.reconnectMcpServer) throw new Error(CLAUDE_MCP_CONTROL_UNSUPPORTED)
    try {
      await query.reconnectMcpServer(serverId)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/^Server status: needs-auth\b/.test(message)) throw new Error(redactor.redact(message))
    }
    this.emit('mcpChanged')
  }

  /** Some servers were still starting at the last read, and `mcpChanged` follows. */
  isMcpLoading(): boolean {
    return this.#mcpPending && this.#mcpSettling !== undefined
  }

  /**
   * Work a turn started in the background (a shell command, an agent, a monitor) still runs
   * in this process. Claude starts a turn of its own when it ends, so ending the process
   * now would lose both; `backgroundWorkChanged` follows each change.
   */
  hasBackgroundWork(): boolean {
    return this.#backgroundTasks.length > 0 || this.#wakeHeld
  }

  /**
   * The background shell commands and monitors of this process that still run, as Claude
   * last reported them. A background helper is not listed: it shows as its call's helper.
   */
  backgroundTaskList(): ReadonlyArray<BackgroundRow> {
    return this.#stoppableTasks
  }

  /** Ends one of `backgroundTaskList` (Claude's stop_task); one that already ended is no error. */
  async stopBackgroundTask(taskId: string): Promise<void> {
    if (!this.#stoppableTasks.some((task) => task.id === taskId)) return
    const query = this.#requireQuery()
    if (!query.stopTask) throw new Error('This Claude Code cannot stop a single background task.')
    await query.stopTask(taskId)
  }

  /** Ends one subagent (Claude's stop_task) while the chat's turn goes on; one that already
      ended is no error. */
  async stopSubagent(id: string): Promise<void> {
    const taskId = this.#subagents.runningTask(id)
    if (!taskId) return
    const query = this.#requireQuery()
    if (!query.stopTask) throw new Error('This Claude Code cannot stop a single subagent.')
    await query.stopTask(taskId)
  }

  /**
   * The background helpers and workflows of this process that still work, as Claude last
   * reported them. A workflow is one of `backgroundTaskList` too, where a user can stop it.
   */
  backgroundAgentList(): ReadonlyArray<{ id: string; description: string }> {
    return this.#backgroundAgents
  }

  /** A background helper finished outside an active turn and its follow-up turn has not started yet. */
  hasPendingBackgroundAgentReport(): boolean {
    return this.#pendingAgentFollowUp
  }

  #markPendingAgentFollowUp(): void {
    if (this.#disposed || this.#activeTurnId) return
    this.#pendingAgentFollowUp = true
    clearTimeout(this.#pendingAgentFollowUpTimer)
    this.#pendingAgentFollowUpTimer = setTimeout(() => {
      this.#pendingAgentFollowUpTimer = undefined
      this.#pendingAgentFollowUp = false
      // What waited for that report, such as a move to another account, goes on without it.
      this.emit('backgroundTasksChanged')
    }, 30_000)
    this.#pendingAgentFollowUpTimer.unref?.()
  }

  #clearPendingAgentFollowUp(): void {
    this.#pendingAgentFollowUp = false
    clearTimeout(this.#pendingAgentFollowUpTimer)
    this.#pendingAgentFollowUpTimer = undefined
  }

  /** What is known of a task by the call that started it. */
  #taskFacts(id: string, type?: unknown): TaskFacts {
    const { command, ...facts } = this.#taskCalls.facts(id, type ?? this.#listedTasks.get(id))
    return {
      ...facts,
      ...(command ? { command: boundedTaskDescription(this.#redactor.redact(command)) } : {}),
    }
  }

  #setBackgroundLists(tasks: BackgroundRow[], agents: BackgroundRow[]): void {
    if (sameRows(tasks, this.#stoppableTasks) && sameRows(agents, this.#backgroundAgents)) return
    const nextIds = new Set(agents.map((row) => row.id))
    const helperFinished = this.#backgroundAgents.some(
      (row) => !nextIds.has(row.id) && !this.#stoppedAgents.has(row.id),
    )
    this.#stoppableTasks = tasks
    this.#backgroundAgents = agents
    if (helperFinished && !this.#activeTurnId && !this.#disposed) {
      this.#markPendingAgentFollowUp()
    }
    this.emit('backgroundTasksChanged')
  }

  /** Tells how a listed task ended: Claude says so before the list loses it, or right after. */
  #onTaskEnd(message: unknown): void {
    const told = taskEnd(message)
    if (!told || !this.#listedTasks.has(told.end.id)) return
    const { id } = told.end
    // What a workflow writes is no output but its own notes.
    const prints = this.#listedTasks.get(id) !== 'local_workflow'
    if (told.last) this.#listedTasks.delete(id)
    this.emit('backgroundTaskEnded', told.end)
    if (!told.file || !prints) return
    void taskOutput(id, told.file).then((output) => {
      if (output) this.emit('backgroundTaskEnded', { id, output: this.#redactor.redact(output) })
    })
  }

  /** The process ended, and with it its background work and the wake-ups it scheduled. */
  #endBackgroundWork(): void {
    const lost = this.#backgroundTasks.filter((label) => label !== undefined)
    this.#setBackgroundLists([], [])
    this.#listedTasks.clear()
    this.#taskCalls.clear()
    this.#clearPendingAgentFollowUp()
    this.#changeBackgroundWork(() => {
      this.#backgroundTasks = []
      this.#wakes.clear()
      this.#cronRepeats.clear()
      clearTimeout(this.#wakeTimer)
      this.#wakeTimer = undefined
      this.#wakeHeld = false
    })
    if (lost.length) this.emit('backgroundTasksLost', lost)
  }

  #changeBackgroundWork(change: () => void): void {
    const before = this.hasBackgroundWork()
    change()
    if (this.hasBackgroundWork() !== before) this.emit('backgroundWorkChanged')
  }

  /**
   * A wake-up due within the hour holds the process, as Sable does: ending it would end the
   * loop without a word. One timer moves the hold: it starts once the next wake-up is that
   * near and ends WAKE_GRACE_MS past its time, unless the run it started scheduled another.
   */
  #holdForWakes(): void {
    clearTimeout(this.#wakeTimer)
    this.#wakeTimer = undefined
    const now = Date.now()
    let next: number | undefined
    for (const [key, at] of this.#wakes) {
      let due: number | undefined = at
      if (at + WAKE_GRACE_MS <= now) {
        // Past: a recurring task is due again at its next match, until it expires.
        const repeat = this.#cronRepeats.get(key)
        due = repeat
          ? nextCronFire(
              repeat.matches,
              Math.max(at, now - WAKE_GRACE_MS),
              repeat.until,
              repeat.offset,
            )
          : undefined
        if (due === undefined) {
          this.#wakes.delete(key)
          this.#cronRepeats.delete(key)
          continue
        }
        this.#wakes.set(key, due)
      }
      next = Math.min(next ?? due, due)
    }
    const held = next !== undefined && next - now <= WAKE_HOLD_MS
    if (next !== undefined) {
      const changeAt = held ? next + WAKE_GRACE_MS : next - WAKE_HOLD_MS
      // A one-shot task can be months away, past what a timer can wait: look again daily.
      this.#wakeTimer = setTimeout(() => this.#holdForWakes(), Math.min(changeAt - now, DAY_MS))
      this.#wakeTimer.unref?.()
    }
    this.#changeBackgroundWork(() => {
      this.#wakeHeld = held
    })
  }

  #applyWakeResult(event: ClaudeEvent): void {
    if (this.#pendingWakeTools.size === 0) return
    const results = (event.message?.content ?? []).filter((block) => block.type === 'tool_result')
    const block = results.length === 1 ? results[0] : undefined
    const call = block?.tool_use_id ? this.#pendingWakeTools.get(block.tool_use_id) : undefined
    if (!block?.tool_use_id || !call) return
    this.#pendingWakeTools.delete(block.tool_use_id)
    if (block.is_error) return
    const changes = claudeWakeChanges(call.name, call.input, event.tool_use_result, Date.now())
    if (changes.length === 0) return
    for (const { key, at, repeat } of changes) {
      this.#wakes.delete(key)
      this.#cronRepeats.delete(key)
      if (at === undefined) continue
      this.#wakes.set(key, at)
      if (repeat) this.#cronRepeats.set(key, repeat)
    }
    // A chat that schedules many keeps the newest few.
    for (const key of this.#wakes.keys()) {
      if (this.#wakes.size <= 32) break
      this.#wakes.delete(key)
      this.#cronRepeats.delete(key)
    }
    this.#holdForWakes()
  }

  /** A ping goes out once its call ran: one that was refused calls nobody. */
  #pingOnResult(event: ClaudeEvent): void {
    if (this.#pendingPings.size === 0) return
    for (const block of event.message?.content ?? []) {
      const id = block.type === 'tool_result' ? block.tool_use_id : undefined
      const message = id === undefined ? undefined : this.#pendingPings.get(id)
      if (id === undefined || message === undefined) continue
      this.#pendingPings.delete(id)
      if (!block.is_error) this.emit('ping', message)
    }
  }

  /** Commands and skills this session runs when a message starts with `/name`. */
  async listCommands(threadId?: string): Promise<ProviderCommand[]> {
    const { query, redactor } = await this.#liveQuery(threadId)
    try {
      // The SDK answers from the list it keeps current; this is not a CLI round trip.
      return mapClaudeCommands(await query.supportedCommands(), {
        skills: this.#skillNames,
        terminal: this.#terminalCommands,
      })
    } catch (error) {
      throw new Error(redactor.redact(error instanceof Error ? error.message : String(error)))
    }
  }

  async #liveQuery(threadId?: string) {
    if (threadId !== undefined) this.#assertThread(threadId)
    // A start or an effort restart replaces the query; wait for it rather than report none.
    await this.#configuration
    await this.#starting?.catch(() => undefined)
    if (threadId !== undefined) this.#assertThread(threadId)
    return { query: this.#requireQuery(), redactor: this.#redactor }
  }

  dispose(): Promise<void> {
    const cleanup = () =>
      Promise.all([
        ...[...this.#processes].map((child) => killTree(child)),
        this.#bootstrapReady?.then(
          (bootstrap) => bootstrap.close(),
          () => undefined,
        ),
      ]).then(() => undefined)
    if (this.#disposed) return cleanup()
    this.#disposed = true
    this.#sessionGeneration += 1
    this.#queryGeneration += 1
    this.#stopMcpSettle()
    this.#clearStopDeadline(false)
    this.#settlePending('Claude session closed.')
    this.#queryAbort?.abort()
    this.#promptQueue?.close()
    let closeError: Error | undefined
    try {
      this.#query?.close()
    } catch (error) {
      closeError = new Error(
        this.#redactor.redact(error instanceof Error ? error.message : String(error)),
      )
    }
    this.#queryAbort = undefined
    this.#promptQueue = undefined
    this.#query = undefined
    this.#settleHeldApiError(false)
    this.#completeStreamingItems('failed', 'interrupted')
    this.#subagents.endSession()
    this.#endBackgroundWork()
    this.#activeTurnId = undefined
    this.#clearStreamingState()
    this.#options = {}
    this.#skillNames = undefined
    this.#terminalCommands = undefined
    this.#redactor = new ClaudeMcpRedactor()
    this.removeAllListeners()
    return cleanup().then(() => {
      if (closeError) throw closeError
    })
  }

  async #openSession(
    threadId: string,
    sessionId: string,
    workspacePath: string,
    options: ClaudeStartOptions,
    /** `fork`: a copy just made, whose conversation a new empty session must not replace. */
    resume: boolean | 'fork',
  ): Promise<void> {
    if (this.#query || this.#promptQueue || this.#starting)
      throw new Error('Claude adapter already has a session')
    const generation = this.#sessionGeneration
    const tasks = resume ? await tasksFromClaudeTranscript(sessionId, this.#configDir) : []
    // Stopped while a long transcript was read: nothing would end a process started now.
    if (generation !== this.#sessionGeneration) throw new Error('Claude session is closed')
    this.#tasks = tasks
    this.#pendingTaskTools.clear()
    this.#disposed = false
    this.#sessionGeneration += 1
    this.#sessionFiles.clear()
    this.#threadId = threadId
    this.#savedThrough = undefined
    this.#lastTurnId = undefined
    this.#sessionId = sessionId
    this.#resumeOnRestart = resume !== false
    this.#codeModeSession = false
    this.#workspacePath = workspacePath
    if (options.toolless) {
      const cli = this.#cliIdentity()
      if (cli !== undefined && toollessRefusedBy.has(cli))
        options = { ...options, toolless: undefined }
    }
    this.#options = options
    this.#reportedModel = options.model
    const starting = this.#startQuery(resume ? sessionId : undefined)
      .catch(async (error: unknown) => {
        if (!this.#options.toolless || this.#disposed || !isRefusedOption(error)) throw error
        // An older CLI that lacks a flag of the toolless start: the job runs as before.
        const cli = this.#cliIdentity()
        if (cli !== undefined) toollessRefusedBy.add(cli)
        this.#log('This Claude CLI refused a start without tools; starting with every tool')
        // A new generation keeps the failed query's late end from reporting a disconnect.
        this.#queryGeneration += 1
        this.#promptQueue?.close()
        this.#query?.close()
        this.#promptQueue = undefined
        this.#query = undefined
        this.#options = { ...this.#options, toolless: undefined }
        await this.#startQuery(resume ? sessionId : undefined)
      })
      .catch(async (error: unknown) => {
        if (resume === false || this.#disposed || !isClaudeCodeModeSession(error)) throw error
        this.#log(
          `Claude session ${sessionId} was started in Code Mode; resuming it with Code Mode on`,
        )
        // A new generation keeps the failed query's late end from reporting a disconnect.
        this.#queryGeneration += 1
        this.#promptQueue?.close()
        this.#query?.close()
        this.#promptQueue = undefined
        this.#query = undefined
        this.#codeModeSession = true
        await this.#startQuery(sessionId)
      })
      .catch(async (error: unknown) => {
        const message = this.#redactor.redact(
          error instanceof Error ? error.message : String(error),
        )
        // Only the server knows whether this chat had completed turns (handover + notice) or
        // never reached the CLI (silent fresh start). Signal the missing session and let it decide.
        const missing = resume === true && !this.#disposed && isMissingClaudeConversation(error)
        await this.dispose()
        const startError = claudeStartError(message, error)
        if (missing) throw Object.assign(startError, { code: PROVIDER_SESSION_MISSING })
        throw startError
      })
    this.#starting = starting
    try {
      await starting
    } finally {
      if (this.#starting === starting) this.#starting = undefined
    }
  }

  async #startQuery(resume?: string, options = this.#options): Promise<void> {
    this.#firstCommand = undefined
    const mcp = prepareClaudeMcpServers(options.mcpServers ?? [], options.mcpCredentials ?? {})
    this.#mcpNames = new Map(
      (options.mcpServers ?? []).map((server) => [
        server.id,
        (server.enabled ? server.displayName : undefined) || server.id,
      ]),
    )
    this.#mcpStartIssue = undefined
    const redactor = new ClaudeMcpRedactor(mcp.secrets)
    this.#redactor = redactor
    const promptQueue = new PromptQueue()
    const abort = new AbortController()
    this.#queryAbort = abort
    const effortOptions = claudeEffortOptions(options.effort, options.serviceTier)
    const codeModeOptions =
      this.#codeModeSession && typeof effortOptions.settings !== 'string'
        ? { settings: withClaudeCodeMode(effortOptions.settings) }
        : {}
    let bootstrap: Awaited<ReturnType<typeof createClaudeMcpBootstrap>> | undefined
    let bootstrapReady: ReturnType<typeof createClaudeMcpBootstrap> | undefined
    // The budget covers Claude Code's own start. Its MCP servers get one of their own after it
    // (#activateMcp) and never fail the start: a slow tool server on a busy machine refused the
    // person's message although Claude Code had started.
    // What the process writes to stderr (redacted), for a start it ends by exiting.
    const stderr = new StderrTail()
    try {
      const query = await withTimeout(
        (async () => {
          if (Object.keys(mcp.servers).length) {
            bootstrapReady = createClaudeMcpBootstrap(Object.keys(mcp.servers), abort.signal)
            this.#bootstrapReady = bootstrapReady
            bootstrap = await bootstrapReady
          }
          const readOnly = options.readOnly
            ? await readOnlyOptions(this.#configDir, this.#workspacePath)
            : {}
          abort.signal.throwIfAborted()
          const query = this.#createQuery({
            prompt: promptQueue,
            options: this.#queryOptions(
              {
                cwd: this.#workspacePath,
                abortController: abort,
                env: { ...this.#environment, ...claudeContextEnvironment(options.context) },
                ...(bootstrap ? { mcpServers: bootstrap.servers } : {}),
                ...(options.model ? { model: options.model } : {}),
                ...effortOptions,
                ...codeModeOptions,
                ...readOnly,
                systemPrompt: {
                  type: 'preset',
                  preset: 'claude_code',
                  ...(options.instructions
                    ? {
                        append: options.instructions,
                      }
                    : {}),
                },
                settingSources: ['user', 'project', 'local'],
                ...(options.toolless ? { tools: [], strictMcpConfig: true } : {}),
                ...(options.plugins?.length
                  ? {
                      plugins: options.plugins.map((plugin) => ({
                        type: 'local' as const,
                        path: plugin,
                      })),
                    }
                  : {}),
                persistSession: !options.ephemeral,
                permissionMode: PERMISSION_MODE[options.approval ?? 'ask'],
                allowDangerouslySkipPermissions: true,
                includePartialMessages: true,
                canUseTool: this.#canUseTool,
                additionalDirectories: [this.#workspacePath],
                ...(resume ? { resume } : this.#sessionId ? { sessionId: this.#sessionId } : {}),
              },
              redactor,
              stderr,
            ),
          })
          const generation = ++this.#queryGeneration
          this.#promptQueue = promptQueue
          this.#query = query
          // A new process starts in the access level's mode; a plan turn enters plan mode again.
          this.#planMode = false
          this.#queryCostUsd = resume ? lastClaudeSessionCosts.get(resume) : 0
          void this.#consume(query, generation)
          await query.initializationResult()
          this.#askForThoughts(query)
          return query
        })(),
        this.#startupTimeoutMs,
        () => claudeStartupTimeoutMessage(this.#startupTimeoutMs),
        abort.signal,
      )
      if (bootstrap) await this.#activateMcp(query, bootstrap.servers, mcp.servers, abort.signal)
      if (this.#query !== query || abort.signal.aborted) throw new Error('Claude session is closed')
      if (claudeEffortOptions(options.effort, options.serviceTier).settings)
        this.#confirmUltracode(query)
      this.#settleMcp(query, this.#queryGeneration)
    } catch (error) {
      abort.abort()
      const message = redactor.redact(error instanceof Error ? error.message : String(error))
      // The process may still be handing over what it wrote; a moment at most.
      if (CLAUDE_PROCESS_EXIT.test(message)) await stderr.settled(STDERR_SETTLE_MS)
      throw claudeStartError(message, error, true, stderr.reason())
    } finally {
      try {
        await bootstrapReady?.then(
          (value) => value.close(),
          () => undefined,
        )
      } finally {
        if (this.#bootstrapReady === bootstrapReady) this.#bootstrapReady = undefined
      }
    }
  }

  #queryOptions(
    overrides: ClaudeQueryOptions,
    redactor = new ClaudeMcpRedactor(),
    stderr?: StderrTail,
  ): ClaudeQueryOptions {
    const log = (chunk: string) => {
      stderr?.add(chunk)
      const line = chunk.trimEnd()
      if (line) this.emit('log', line)
    }
    const options: ClaudeQueryOptions = {
      pathToClaudeCodeExecutable: 'claude',
      env: { ...this.#environment },
      spawnClaudeCodeProcess: claudeSdkSpawner(
        this.#spawn,
        (chunk) => log(redactor.push(chunk)),
        undefined,
        (child) => {
          this.#processes.add(child)
          child.once('exit', () => {
            void killTree(child).then(
              () => this.#processes.delete(child),
              () => undefined,
            )
          })
        },
        () => {
          log(redactor.finish())
          stderr?.end()
        },
      ),
      ...overrides,
    }
    options.env = withClaudeTodoTools(withLoopbackOutsideProxy(options.env ?? {}))
    return options
  }

  /**
   * Asks for a summary of what Claude thinks: without it, newer models stream a think's start
   * and end and no words. Only what is shown changes, never whether or how long Claude thinks:
   * `null` is the session's own budget, and thinking stays off for someone who turned it off
   * (the SDK's `thinking` option would turn it on). Not waited for, and a Claude Code that
   * doesn't know the request goes on as before.
   */
  #askForThoughts(query: ClaudeQueryRuntime): void {
    void query
      .setMaxThinkingTokens?.(null, 'summarized')
      .catch((error: unknown) =>
        this.#log(
          `Claude Code does not summarize its thinking: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
  }

  /** The runtime can still decline Ultracode, for example after dynamic workflows were turned off. */
  #confirmUltracode(query: ClaudeQueryRuntime): void {
    void readClaudeAppliedSettings(query).then(
      (applied) => {
        if (applied && applied.ultracode !== true) {
          this.#log('Claude Code did not turn Ultracode on for this session')
        }
      },
      () => undefined,
    )
  }

  /**
   * Claude starts plugin, connector and settings servers after init without
   * telling the stream, so the first status list shows them pending. Poll
   * until none is (at most 30 s), then announce one change. The first check
   * waits a poll interval, so the owner has subscribed by then.
   */
  /**
   * Hands the session its MCP servers (the app's own tools, the person's) and waits for them, at
   * most MCP_ACTIVATE_MS. One that is slow or fails does not fail the start: the chat goes on
   * without it, the servers are handed over anyway so a slow one can still connect, and the log
   * names those that are missing. Only a session that closed meanwhile, or a server id that something else took
   * (the reservation check), still ends the start.
   */
  async #activateMcp(
    query: ClaudeQueryRuntime,
    bootstrap: Parameters<typeof activateClaudeMcpServers>[1],
    servers: Parameters<typeof activateClaudeMcpServers>[2],
    signal: AbortSignal,
  ): Promise<void> {
    const waiting = new AbortController()
    let late = false
    try {
      await withTimeout(
        activateClaudeMcpServers(query, bootstrap, servers, waiting.signal),
        this.#mcpActivateMs,
        () => {
          late = true
          return 'late'
        },
        signal,
      )
    } catch (error) {
      if (signal.aborted) throw error
      const message = error instanceof Error ? error.message : String(error)
      if (MCP_RESERVATION_FAILURE.test(message)) throw error
      const missing = await this.#missingMcp(query, bootstrap, Object.keys(servers))
      signal.throwIfAborted()
      if (missing.length === 0) return
      const why = late
        ? `not connected after ${describeDuration(this.#mcpActivateMs)}`
        : this.#redactor.redact(message)
      this.#mcpStartIssue = { servers: missing, why, ...(late ? {} : { refused: true }) }
      this.#mcpIssueTold = false
      this.#mcpRetry = { query, servers }
      this.#log(`Claude MCP servers ${missing.join(', ')}: ${why}; the chat starts without waiting`)
      if (error instanceof ClaudeMcpServersFailed) return
      // Handed over anyway: a slow server still connects when it can.
      void query.setMcpServers(servers).catch((handover: unknown) => {
        this.#log(`Claude MCP handover failed: ${this.#redactor.redact(String(handover))}`)
      })
    } finally {
      waiting.abort()
    }
  }

  /**
   * Which of the servers are not connected, or all of them when Claude Code does not say. One
   * that still points at the bootstrap was never handed over, whatever its status.
   */
  async #missingMcp(
    query: ClaudeQueryRuntime,
    bootstrap: Parameters<typeof activateClaudeMcpServers>[1],
    ids: string[],
  ): Promise<string[]> {
    try {
      const statuses = await withTimeout(
        query.mcpServerStatus(),
        Math.min(this.#mcpActivateMs, MCP_STATUS_MS),
        'late',
      )
      return ids.filter((id) => {
        const placeholder = bootstrap[id]
        return !statuses.some(
          ({ name, status, config }) =>
            name === id &&
            status === 'connected' &&
            !(
              config?.type === 'http' &&
              placeholder?.type === 'http' &&
              config.url === placeholder.url
            ),
        )
      })
    } catch {
      return ids
    }
  }

  /** The MCP servers this session started without, and why; undefined when all connected. */
  get mcpStartIssue(): { servers: string[]; why: string } | undefined {
    return this.#mcpStartIssue
  }

  #settleMcp(query: ClaudeQueryRuntime, generation: number): void {
    this.#stopMcpSettle()
    const settling: McpSettling = {}
    this.#mcpSettling = settling
    const deadline = Date.now() + MCP_SETTLE_MS
    const live = () =>
      this.#mcpSettling === settling &&
      this.#query === query &&
      generation === this.#queryGeneration &&
      !this.#disposed
    const check = async () => {
      settling.timer = undefined
      if (!live()) return
      let pending: boolean
      try {
        pending = (await query.mcpServerStatus()).some((status) => status.status === 'pending')
      } catch {
        // A query that cannot answer has nothing left to settle.
        pending = false
      }
      if (!live()) return
      this.#mcpPending = pending
      if (pending && Date.now() < deadline) {
        settling.timer = setTimeout(() => void check(), MCP_SETTLE_POLL_MS)
        return
      }
      this.#mcpSettling = undefined
      this.emit('mcpChanged')
    }
    settling.timer = setTimeout(() => void check(), MCP_SETTLE_POLL_MS)
  }

  #stopMcpSettle(): void {
    if (this.#mcpSettling?.timer) clearTimeout(this.#mcpSettling.timer)
    this.#mcpSettling = undefined
    this.#mcpPending = false
  }

  async #restartSession(options: ClaudeStartOptions): Promise<void> {
    if (this.#activeTurnId) throw new Error('Claude effort cannot change during a running turn')
    if (
      this.hasBackgroundWork() ||
      this.#subagents.hasRunning() ||
      this.#pendingAgentFollowUp ||
      this.#pendingApprovals.size ||
      this.#pendingUserInputs.size
    ) {
      throw new Error(
        'This version of Claude Code needs a restart to change effort. Keep the current effort or wait for background work to finish.',
      )
    }
    const generation = ++this.#queryGeneration
    this.#queryAbort?.abort()
    this.#promptQueue?.close()
    this.#query?.close()
    this.#promptQueue = undefined
    this.#query = undefined
    // A background agent's open requests end with the closed process.
    this.#settlePending('Claude session disconnected.')
    this.#clearStreamingState()
    // Background agents and scheduled wake-ups run inside the closed process.
    this.#subagents.endSession()
    this.#endBackgroundWork()
    try {
      // An unused session has no transcript yet, so it must keep --session-id.
      await this.#startQuery(this.#resumeOnRestart ? this.#sessionId : undefined, options)
    } catch (error) {
      const message = this.#redactor.redact(error instanceof Error ? error.message : String(error))
      // dispose() drops every listener, so the owner must learn the session is gone first.
      // #consume already announced it when the failed query ended on its own.
      if (!this.#disposed && (this.#query || this.#queryGeneration === generation)) {
        this.#settlePending('Claude session disconnected.')
        this.emit('disconnected')
      }
      await this.dispose()
      throw claudeStartError(message, error)
    }
  }

  #log(message: string): void {
    this.emit('log', this.#redactor.redact(message))
  }

  async #consume(query: ClaudeQueryRuntime, generation: number): Promise<void> {
    try {
      for await (const message of query) {
        if (generation !== this.#queryGeneration || this.#disposed) return
        if (message.type === 'result' && this.#stopReceipt) {
          await this.#stopReceipt
          if (generation !== this.#queryGeneration || this.#disposed) return
        }
        this.#onMessage(message)
      }
      if (generation === this.#queryGeneration && !this.#disposed && this.#activeTurnId) {
        this.#failActiveTurn('Claude Code session ended before the turn completed.')
      }
    } catch (error) {
      if (generation !== this.#queryGeneration || this.#disposed) return
      this.#failActiveTurn(error instanceof Error ? error.message : String(error))
    } finally {
      if (generation === this.#queryGeneration && this.#query === query) {
        this.#clearStopDeadline()
        this.#query = undefined
        this.#promptQueue?.close()
        this.#promptQueue = undefined
        this.#subagents.endSession()
        this.#endBackgroundWork()
        this.#settlePending('Claude session disconnected.')
        if (!this.#disposed) this.emit('disconnected')
      }
    }
  }

  #onMessage(message: SDKMessage): void {
    const sessionId = 'session_id' in message ? message.session_id : undefined
    if (sessionId) this.#sessionId = sessionId
    if (this.#waitingPrompt && this.#answersPrompt(message, this.#waitingPrompt.uuid))
      this.#promptStarted()

    if ((message as { type: string }).type === 'command_lifecycle') {
      this.#onCommandLifecycle(message)
      return
    }

    if (message.type === 'stream_event') {
      this.#onStreamEvent(message)
      return
    }

    if (message.type === 'assistant') {
      // Subagent (Task) snapshots belong to the sidechain. Saved history leaves them out, so
      // the live transcript must too, and they must not touch the main plan or model label.
      if (message.parent_tool_use_id) {
        this.#subagents.onChildMessage(message)
        // What a subagent leaves running is listed as any other, by what its own call runs.
        for (const call of childCalls(message))
          this.#taskCalls.called(call.id, call.name, call.input, true)
        return
      }
      this.#savedThrough = message.uuid
      if (message.error) this.#log(`Claude assistant error: ${message.error}`)
      const parsed = ClaudeEventSchema.safeParse(message)
      if (!parsed.success) {
        this.#log(`ignored malformed Claude assistant event: ${parsed.error.message}`)
        return
      }
      // Output that no turn waits for, such as a steer that outlived its turn, gets its own.
      const turnId = this.#activeTurnId ?? this.#startTurn()
      this.#turnSpoke = true
      const event = parsed.data
      for (const block of event.message?.content ?? []) {
        if (block.type === 'tool_use' && block.id && block.name)
          this.#subagents.spawn(block.id, block.name, block.input ?? {})
        if (block.type === 'tool_use' && block.id && block.name)
          this.#taskCalls.called(block.id, block.name, block.input ?? {})
      }
      if (event.message?.model !== SYNTHETIC_MODEL) this.#reportedModel = event.message?.model
      const used = contextTokens(event.message?.usage)
      if (used > 0) this.#contextTokens = used
      const streamed = event.message?.id && this.#streamedMessageIds.has(event.message.id)
      const filtered: ClaudeEvent =
        streamed && event.message?.content
          ? {
              ...event,
              message: {
                ...event.message,
                content: event.message.content.filter(
                  (block) => block.type !== 'text' && block.type !== 'thinking',
                ),
              },
            }
          : event
      const events = toDomainEvents(filtered, turnId, this.#toolCalls)
      if (message.error)
        for (const block of event.message?.content ?? [])
          if (block.type === 'text' && block.text)
            this.#turnErrors.push(readableApiError(block.text, message.error))
      // Claude Code puts a request the API refused into a made-up assistant message that
      // names the error (claude 2.1.332: `isApiErrorMessage`, `error`, model `<synthetic>`).
      // Its run then ends on it, and the `success` result says is_error, which the CLI sets
      // only when the run's last assistant message is such an error. Saved history shows
      // that text as an error. Until the turn ends, it may still go on: a steer's run, or a
      // result that says the run succeeded after all. Text that a Stop caused is not held.
      if (message.error && !this.#interruptRequested) {
        this.#heldApiError = [...(this.#heldApiError ?? []), ...events]
        this.#heldApiErrorKind = message.error
      } else {
        this.#waits.answers()
        this.#settleHeldApiError(false)
        this.#emitDomainEvents(events)
      }
      noteClaudeTaskTools(this.#pendingTaskTools, event)
      for (const block of event.message?.content ?? []) {
        if (block.type === 'tool_use' && block.id && block.name && WAKE_TOOLS.has(block.name))
          this.#pendingWakeTools.set(block.id, { name: block.name, input: block.input })
        if (block.type === 'tool_use' && block.id && block.name === PING_TOOL) {
          const ping = PingInputSchema.safeParse(block.input)
          if (ping.success) this.#pendingPings.set(block.id, ping.data.message)
        }
      }
      this.#emitTodoPlan(event)
      return
    }

    if (message.type === 'user') {
      if (message.parent_tool_use_id) {
        this.#subagents.onChildMessage(message)
        return
      }
      this.#savedThrough = message.uuid ?? this.#savedThrough
      if (!this.#activeTurnId) return
      const parsed = ClaudeEventSchema.safeParse(message)
      if (!parsed.success) {
        this.#log(`ignored malformed Claude user event: ${parsed.error.message}`)
        return
      }
      this.#emitDomainEvents(toDomainEvents(parsed.data, this.#activeTurnId, this.#toolCalls))
      this.#applyTaskResult(parsed.data)
      this.#applyWakeResult(parsed.data)
      this.#pingOnResult(parsed.data)
      return
    }

    if (message.type === 'result') {
      // A stopped run ended: Claude handled the Stop, even when steers run on in the turn.
      this.#clearStopDeadline()
      const turnId = this.#activeTurnId
      if (!turnId) return
      this.#resumeOnRestart = true
      // Usage tokens are per turn, but the cost is the query's running total: report only
      // this turn's share so the store can sum turns. A drop means the SDK started over.
      // A zeroed total (a crash or startup error) says nothing about the running total.
      // Where this turn's share is unknown, the cost is left out rather than reported as $0.
      const total = message.total_cost_usd
      const base = this.#queryCostUsd
      const costUsd =
        !(total > 0) || base === undefined ? undefined : total < base ? total : total - base
      if (total > 0) {
        this.#queryCostUsd = total
        if (this.#sessionId) rememberClaudeSessionCost(this.#sessionId, total)
      }
      const usage = toUsage(message.usage, costUsd)
      if (usage) {
        this.emit('event', {
          type: 'usage.updated',
          usage: {
            ...usage,
            ...(this.#reportedModel ? { model: this.#reportedModel } : {}),
          },
        })
      }
      // Last, so the latest usage a client replays is the context reading.
      const contextWindow = modelContextWindow(message.modelUsage, this.#reportedModel)
      if (contextWindow && this.#contextTokens > 0) {
        this.emit('event', {
          type: 'usage.updated',
          usage: contextUsage(this.#contextTokens, contextWindow, this.#reportedModel),
        })
      }
      // Claude Code puts an "[ede_diagnostic]" line first in the errors of a run that ended
      // without an answer (claude 2.1.333): Stop, a run cut short, or a reply that never
      // came. It is its own telemetry, which its own clients never show.
      const errors = ('errors' in message ? message.errors : undefined) ?? []
      // A run Claude started by itself came before the prompt's: the turn waits for its own.
      const promptWaits = this.#waitingPrompt !== undefined && this.#isOwnRun(message)
      const shown = errors.filter(
        (error) => typeof error !== 'string' || !error.startsWith('[ede_diagnostic]'),
      )
      const cutShort =
        message.is_error &&
        errors.length > 0 &&
        shown.length === 0 &&
        (message.terminal_reason === 'aborted_streaming' ||
          message.terminal_reason === 'aborted_tools')
      if (message.is_error && errors.length > 0) {
        const text = this.#redactor.redact(errors.join('\n'))
        if (this.#interruptRequested) this.#log(`Claude stopped turn: ${text}`)
        else if (shown.length === 0) {
          this.#log(`Claude ended the turn (${message.terminal_reason ?? 'no reason'}): ${text}`)
          if (!cutShort && !promptWaits)
            this.emit('event', {
              type: 'thread.error',
              threadId: this.#threadId,
              message: 'Claude Code ended the turn without an answer.',
            })
        } else {
          // The error ended a run of Claude's own; as the chat's error it would end the turn.
          if (promptWaits) this.#log(`Claude's own run failed: ${text}`)
          else {
            this.#turnErrors.push(shown.join('\n'))
            this.emit('event', {
              type: 'thread.error',
              threadId: this.#threadId,
              message: this.#redactor.redact(shown.join('\n')),
            })
          }
          if (shown.some((error) => typeof error === 'string' && signedOutError(error)))
            this.emit('signedOut')
        }
      }
      this.#tellRefusal()
      // A prompt that never reached the model, such as one a hook blocked, has only its result.
      if (
        message.subtype === 'success' &&
        !message.is_error &&
        message.num_turns === 0 &&
        !promptWaits &&
        !this.#turnSpoke
      )
        this.#showNotice(message.uuid, message.result ?? '')
      const status =
        this.#interruptRequested || cutShort
          ? 'interrupted'
          : message.is_error
            ? 'failed'
            : 'completed'
      this.#completeStreamingItems(status === 'completed' ? 'completed' : 'failed', status)
      // A steer cuts the run it steers short, and the CLI starts it as a run of its own, Stop
      // or not. Until every steer has started, a result ends only one run of the turn.
      const steerWaits =
        this.#messageLifecycle && [...this.#turnSteers.values()].some((started) => !started)
      // A held API error is the turn's error once a run failed on it and nothing carries the
      // turn on; a steer's run may still, and a run that did not fail went on from it.
      const goesOn = promptWaits || steerWaits || this.#steersOutliveRun
      if (!goesOn || status !== 'failed') this.#settleHeldApiError(status === 'failed')
      // Only the stopped run ended. The steers it left queued run next, and their answer
      // and result belong to the turn they steered, not to whichever prompt comes after.
      if (goesOn) {
        // Without lifecycle reports the next result is the steers' own.
        if (promptWaits || steerWaits) this.#heldTurnStatus = status
        else this.#turnSteers.clear()
        this.#steersOutliveRun = false
      } else {
        this.emit('event', {
          type: 'turn.completed',
          turnId,
          status,
        })
        this.#activeTurnId = undefined
      }
      // A Stop holds for the prompt that comes next (see #promptStarted), and so does its limit.
      if (promptWaits && this.#interruptRequested && this.#query)
        void this.#awaitStoppedRun(this.#query, turnId)
      else this.#interruptRequested = false
      if (!promptWaits) this.#waitingPrompt = undefined
      // A background agent runs on after the turn that started it, and so do its requests.
      this.#settlePending('Claude turn ended before the request was answered.', 'main')
      this.#reannounceAgentRequests(status)
      this.#clearStreamingState()
      return
    }

    if (message.type === 'rate_limit_event') {
      if ((message.rate_limit_info.utilization ?? 0) > 0.9) {
        this.emit(
          'log',
          `rate limit at ${Math.round((message.rate_limit_info.utilization ?? 0) * 100)}%`,
        )
      }
      // The event carries the windows' values, so nothing has to be read again.
      const rows = mapClaudeRateLimitEvent(message.rate_limit_info)
      if (rows.length) this.emit('limitsUpdated', rows)
      return
    }

    if (message.type === 'auth_status' && message.error) {
      this.#log(`Claude authentication: ${message.error}`)
      return
    }

    if (message.type === 'system' && message.subtype === 'commands_changed') {
      // The SDK keeps supportedCommands() current with this push.
      this.emit('commandsChanged')
      return
    }

    if (message.type === 'system' && message.subtype === 'informational') {
      // Hook feedback above all, such as why a prompt was blocked. 'info' is for transcripts,
      // and the tag marks a hint about Claude Code's own settings files.
      if (message.level === 'info' || message.tag === 'settings_not_in_effect') return
      if (typeof message.content === 'string')
        this.#showNotice(message.tool_use_id ?? message.uuid, message.content)
      return
    }

    if (message.type === 'system' && message.subtype === 'model_refusal_fallback') {
      // 'local': one answer of a helper or side question; the session's model is unchanged.
      if (message.scope === 'local' || typeof message.fallback_model !== 'string') return
      const model = message.fallback_model
      this.#showNotice(
        message.uuid,
        message.content || `Claude goes on with ${versionedClaudeModelName(model) ?? model}.`,
      )
      // The session runs on this model from now on, so asking for the earlier one is a change.
      this.#options = { ...this.#options, model }
      this.emit('modelSwitched', { id: model, ...claudeLineage(model) })
      return
    }

    if (message.type === 'system' && message.subtype === 'model_refusal_no_fallback') {
      // No other model takes over, so the run ends on an API error. Its message and this one
      // come in either order and may say the same: the end of the run tells what is missing.
      this.#tellRefusal()
      const text = [message.content, message.api_refusal_explanation]
        .map((words) => (typeof words === 'string' ? words.trim() : ''))
        .find(Boolean)
      if (text) this.#refusal = { id: message.uuid, text }
      if (!this.#activeTurnId) this.#tellRefusal()
      return
    }

    if (message.type === 'system') {
      this.#onTaskEnd(message)
      // The list of tasks can come before it is told which call started one.
      if (this.#taskCalls.started(message))
        this.#setBackgroundLists(
          this.#stoppableTasks.map((row) => ({ ...row, ...this.#taskFacts(row.id) })),
          this.#backgroundAgents,
        )
    }
    if (message.type === 'system' && this.#subagents.onTaskMessage(message)) {
      if (
        message.subtype === 'task_notification' &&
        !this.#activeTurnId &&
        !this.#stoppedAgents.has(message.task_id)
      )
        this.#markPendingAgentFollowUp()
      return
    }

    if (message.type === 'system') {
      // A helper compacts a conversation of its own.
      const own = !('parent_tool_use_id' in message && message.parent_tool_use_id)
      if (own && message.subtype === 'compact_boundary') {
        this.#savedThrough = message.uuid
        // What the context holds from here on: the turn's end tells it.
        const left = message.compact_metadata?.post_tokens
        if (left) this.#contextTokens = left
      }
      // Claude Code also compacts a chat that rests.
      const rested = own && !this.#activeTurnId ? this.#waits.atRest(message) : undefined
      if (rested !== undefined) this.#showNotice(message.uuid, rested)
      const turnId = this.#interruptRequested ? undefined : this.#activeTurnId
      if (own && turnId && this.#waits.onSystem(message, turnId)) {
        // The result of a /compact can say the same once more. Where no line says how it went,
        // the result alone does.
        if (this.#waits.toldIn(turnId)) this.#turnSpoke = true
        return
      }
    }

    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      // Every live background task after a start, end or kill, with replace semantics, and
      // nothing when a process starts (SDKBackgroundTasksChangedMessage, sent by claude
      // 2.1.296). When one ends, the CLI reports it in a turn of its own, prompted by a
      // <task-notification>. Ambient tasks are housekeeping and never activity.
      this.#changeBackgroundWork(() => {
        this.#backgroundTasks = Array.isArray(message.tasks)
          ? message.tasks
              .filter((task) => task && typeof task === 'object' && task.ambient !== true)
              .map((task) => {
                const description =
                  typeof task.description === 'string' ? task.description : undefined
                const id = typeof task.task_id === 'string' ? task.task_id : undefined
                // An unnamed task still holds the runtime, but gives the next agent no label.
                if (description === undefined && id === undefined) return undefined
                return this.#redactor.redact(
                  description?.trim() || id?.trim() || 'a background task',
                )
              })
          : []
      })
      const rows = (Array.isArray(message.tasks) ? message.tasks : []).flatMap((task) =>
        task &&
        typeof task === 'object' &&
        task.ambient !== true &&
        typeof task.task_id === 'string' &&
        task.task_id.trim() &&
        // An id past the contract's bound cannot be named in a Stop: it is not listed.
        task.task_id.length <= BACKGROUND_TASK_ID_MAX
          ? [
              {
                type: task.task_type,
                row: {
                  id: task.task_id,
                  description: boundedTaskDescription(
                    this.#redactor.redact(
                      (typeof task.description === 'string' && task.description.trim()) ||
                        task.task_id,
                    ),
                  ),
                },
              },
            ]
          : [],
      )
      for (const { type, row } of rows)
        if (type !== 'local_agent') this.#listedTasks.set(row.id, type)
      this.#setBackgroundLists(
        // What a user can see and stop: a shell command, a monitor, a workflow. A helper
        // (local_agent) already shows as its call's helper.
        rows
          .filter((one) => one.type !== 'local_agent')
          .map(({ row, type }) => ({ ...row, ...this.#taskFacts(row.id, type) })),
        // What works like a helper, however long it takes: a workflow runs helpers of its own.
        rows
          .filter((one) => one.type === 'local_agent' || one.type === 'local_workflow')
          .map((one) => one.row),
      )
      return
    }

    if (message.type === 'system' && message.subtype === 'init') {
      this.#reportedModel = message.model
      this.#messageLifecycle = message.capabilities?.includes('msg_lifecycle_v1') ?? false
      this.#onCommandHints(message.skills, message.terminal_slash_commands)
      if (message.claude_code_version && !message.claude_code_version.startsWith(SUPPORTED)) {
        this.emit(
          'log',
          `claude-code ${message.claude_code_version} is newer than the ${SUPPORTED}.x compatibility baseline`,
        )
      }
    }
  }

  /** system/init says which commands are skills and which only work in a terminal. */
  #onCommandHints(skills: unknown, terminal: unknown): void {
    const names = (value: unknown) =>
      Array.isArray(value)
        ? new Set(value.filter((entry): entry is string => typeof entry === 'string'))
        : undefined
    const nextSkills = names(skills)
    const nextTerminal = names(terminal)
    if (
      sameNames(nextSkills, this.#skillNames) &&
      sameNames(nextTerminal ?? this.#terminalCommands, this.#terminalCommands)
    )
      return
    this.#skillNames = nextSkills
    // Claude leaves the field out when no command carries the tag and on older
    // CLIs; the list known so far (the captured one at first) then stays.
    if (nextTerminal) this.#terminalCommands = nextTerminal
    this.emit('commandsChanged')
  }

  #onCommandLifecycle(message: unknown): void {
    const parsed = CommandLifecycleSchema.safeParse(message)
    const turnId = this.#activeTurnId
    if (!parsed.success || !turnId) return
    const { command_uuid: uuid, state } = parsed.data
    const prompt = this.#waitingPrompt?.uuid === uuid ? this.#waitingPrompt : undefined
    if (!prompt && !this.#turnSteers.has(uuid)) return
    if (state === 'queued' && prompt) prompt.queued = true
    if (state === 'started') {
      if (prompt) this.#promptStarted()
      else this.#turnSteers.set(uuid, true)
      this.#heldTurnStatus = undefined
      return
    }
    if (state !== 'completed' && state !== 'cancelled') return
    if (prompt) this.#waitingPrompt = undefined
    else this.#turnSteers.delete(uuid)
    // A held turn is between runs. A prompt or steer that ends without a run of its own,
    // cancelled or folded into a run that already reported, may leave it nothing more to wait for.
    if (!this.#heldTurnStatus || this.#waitingPrompt) return
    if ([...this.#turnSteers.values()].some((started) => !started)) return
    const status = prompt && state === 'cancelled' ? 'interrupted' : this.#heldTurnStatus
    this.#heldTurnStatus = undefined
    this.#interruptRequested = false
    this.#clearStopDeadline()
    this.#settleHeldApiError(status === 'failed')
    this.emit('event', { type: 'turn.completed', turnId, status })
    this.#activeTurnId = undefined
    this.#reannounceAgentRequests(status)
  }

  /**
   * Whether a message says that the CLI took a prompt up: the first messages of a run and its
   * result name every prompt the run answers, also one it took in midway.
   */
  #answersPrompt(message: SDKMessage, uuid: string): boolean {
    // SAFETY: both fields are optional on the messages that carry them and checked here.
    const named = message as { user_message_uuid?: unknown; user_message_uuids?: unknown }
    if (named.user_message_uuid === undefined && named.user_message_uuids === undefined)
      return false
    this.#namesPrompts = true
    return (
      named.user_message_uuid === uuid ||
      (Array.isArray(named.user_message_uuids) && named.user_message_uuids.includes(uuid))
    )
  }

  /**
   * Whether a result that came while the prompt waits belongs to a run Claude started by
   * itself. Only where this CLI says which prompt a run answers: an older one may have
   * answered the prompt within that run, and no other result would follow.
   */
  #isOwnRun(result: Extract<SDKMessage, { type: 'result' }>): boolean {
    if (this.#waitingPrompt?.queued) return true
    const origin = result.origin?.kind
    return (
      (this.#messageLifecycle || this.#namesPrompts) && origin !== undefined && origin !== 'human'
    )
  }

  /** The CLI took up the turn's prompt: what follows is its answer. */
  #promptStarted(): void {
    // A Stop ended the run before this one, and it meant the turn: it holds for the prompt too.
    const stopped = this.#interruptRequested && this.#heldTurnStatus !== undefined
    this.#waitingPrompt = undefined
    this.#heldTurnStatus = undefined
    if (stopped)
      this.interrupt().catch((error: unknown) => this.#log(`Claude Stop failed: ${String(error)}`))
  }

  #onStreamEvent(message: Extract<SDKMessage, { type: 'stream_event' }>): void {
    if (message.parent_tool_use_id) return
    const event = message.event
    const type = event.type
    const turnId =
      this.#activeTurnId ??
      (type === 'message_start' || type === 'content_block_start' ? this.#startTurn() : undefined)
    if (!turnId) return
    if (type === 'message_start') {
      this.#streamMessageId = event.message.id
      this.#waits.answers()
      // The turn goes on after an API error: it shows before the answer that follows it.
      this.#settleHeldApiError(false)
      return
    }

    if (type === 'content_block_start') {
      const index = event.index
      const raw = event.content_block
      if (raw.type === 'tool_use') {
        const parsedInput = ToolInputSchema.safeParse(raw.input)
        const input = parsedInput.success ? parsedInput.data : {}
        const id = `${raw.id}-call`
        const item: Item = {
          id,
          turnId,
          status: 'started',
          ...toolUseItemFields(raw.name, input),
          createdAt: Date.now(),
        }
        this.#subagents.spawn(raw.id, raw.name, input)
        this.#streamItems.set(id, item)
        if (item.type === 'file_change' && !item.path)
          this.#streamPaths.set(index, { itemId: id, tool: raw.name, path: new PartialPath() })
        this.#emitItem('item.started', item)
        return
      }
      if (raw.type !== 'text' && raw.type !== 'thinking') return
      const messageId = this.#streamMessageId ?? message.uuid
      const text = raw.type === 'text' ? raw.text : raw.thinking
      const block: StreamBlock = {
        id: `${messageId}-${raw.type}-${index}`,
        turnId,
        type: raw.type === 'text' ? 'message' : 'reasoning',
        text,
        createdAt: Date.now(),
      }
      this.#streamBlocks.set(index, block)
      this.#streamedMessageIds.add(messageId)
      const item: Item = {
        id: block.id,
        turnId,
        type: block.type,
        status: 'started',
        ...(block.type === 'message' ? { role: 'assistant' as const } : {}),
        text: '',
        createdAt: block.createdAt,
      }
      this.#streamItems.set(item.id, item)
      this.emit('event', { type: 'item.started', item })
      if (text)
        this.emit('event', { type: 'item.delta', turnId, itemId: block.id, textDelta: text })
      return
    }

    if (type === 'content_block_delta') {
      const index = event.index
      const delta = event.delta
      const text =
        delta?.type === 'text_delta'
          ? delta.text
          : delta?.type === 'thinking_delta'
            ? delta.thinking
            : ''
      if (delta?.type === 'input_json_delta') {
        const pending = this.#streamPaths.get(index)
        const path = pending?.path.add(delta.partial_json)
        if (!pending || path === undefined) return
        this.#streamPaths.delete(index)
        const item = this.#streamItems.get(pending.itemId)
        if (!item || item.status !== 'started' || item.path) return
        // The row names its file while the rest of the input (a whole file, for a Write)
        // still streams; the full call replaces this when it arrives.
        // A Write names a new file (Write) unless that file is there already (an edit).
        const named: Item =
          pending.tool === 'Write'
            ? writesNewFile(path, this.#workspacePath)
              ? { ...item, path, text: newFileDiff(path), linesAdded: 0, linesRemoved: 0 }
              : withoutDiff({ ...item, path })
            : { ...item, path }
        this.#streamItems.set(named.id, named)
        this.#emitItem('item.started', named)
        return
      }
      const block = this.#streamBlocks.get(index)
      if (!block || !text) return
      block.text += text
      this.emit('event', { type: 'item.delta', turnId, itemId: block.id, textDelta: text })
      return
    }

    if (type === 'content_block_stop') {
      const index = event.index
      this.#streamPaths.delete(index)
      const block = this.#streamBlocks.get(index)
      if (!block) return
      this.#streamBlocks.delete(index)
      this.#streamItems.delete(block.id)
      this.emit('event', {
        type: 'item.completed',
        item: {
          id: block.id,
          turnId: block.turnId,
          type: block.type,
          status: 'completed',
          ...(block.type === 'message' ? { role: 'assistant' as const } : {}),
          text: block.text,
          createdAt: block.createdAt,
          // How long it thought, for a chat read back later.
          ...(block.type === 'reasoning' ? { durationMs: Date.now() - block.createdAt } : {}),
        },
      })
    }
  }

  #applyTaskResult(event: ClaudeEvent): void {
    const turnId = this.#activeTurnId
    if (!turnId) return
    const next = applyClaudeTaskResult(this.#tasks, this.#pendingTaskTools, event)
    if (!next) return
    this.#tasks = next
    this.emit('event', { type: 'plan.updated', turnId, steps: claudePlanSteps(this.#tasks) })
  }

  #emitTodoPlan(event: ClaudeEvent): void {
    const content = event.message?.content ?? []
    for (const block of content) {
      if (block.type !== 'tool_use') continue
      if (block.name !== 'TodoWrite') continue
      const parsed = TodoInputSchema.safeParse(block.input)
      if (!parsed.success) continue
      const steps = parsed.data.todos.flatMap((todo) => {
        const text = todo.content.trim()
        if (!text) return []
        return [{ text, status: claudePlanStatus(todo.status ?? 'pending') }]
      })
      if (steps.length > 0 && this.#activeTurnId) {
        this.emit('event', { type: 'plan.updated', turnId: this.#activeTurnId, steps })
      }
    }
  }

  /**
   * Shows a held API error message: as the turn's error when the turn ended on it and
   * failed, as saved history reads it, else as a message. Either way in a sentence
   * (readableApiError); the API's own words go to the log.
   */
  #settleHeldApiError(endedOnIt: boolean): void {
    const held = this.#heldApiError
    const errorKind = this.#heldApiErrorKind
    if (!held) return
    this.#heldApiError = undefined
    this.#heldApiErrorKind = undefined
    let signedOut = false
    this.#emitDomainEvents(
      held.map((event) => {
        if (event.type !== 'item.completed' || event.item.type !== 'message') return event
        if (event.item.text) this.#log(`Claude API error: ${event.item.text}`)
        if (endedOnIt && event.item.text && signedOutError(event.item.text, errorKind)) {
          signedOut = true
        }
        return {
          ...event,
          item: {
            ...event.item,
            ...(endedOnIt ? { type: 'error' as const } : {}),
            ...(event.item.text ? { text: readableApiError(event.item.text, errorKind) } : {}),
          },
        }
      }),
    )
    if (signedOut) this.emit('signedOut')
  }

  /** Takes the text of a held API error message, leaving anything else it held to settle. */
  #takeHeldApiErrorText(): string | undefined {
    const texts: string[] = []
    const rest: DomainEvent[] = []
    for (const event of this.#heldApiError ?? []) {
      if (event.type === 'item.completed' && event.item.type === 'message' && event.item.text)
        texts.push(event.item.text)
      else rest.push(event)
    }
    if (texts.length === 0) return undefined
    this.#heldApiError = rest.length > 0 ? rest : undefined
    return texts.join('\n')
  }

  /**
   * A step of the turn as the chat gets it: Claude Code's steps meant only for the model are
   * left out, and its own plan file is told as that, not as a change to the project.
   */
  #emitItem(type: 'item.started' | 'item.completed', item: Item): void {
    if (isModelOnlyCall(item)) return
    const shown = asPlanFile(item, path.join(this.#configDir, 'plans'))
    if (shown.type === 'command') this.#firstCommand ??= shown.id
    const placed = shown.id === this.#firstCommand ? { ...shown, cwd: this.#workspacePath } : shown
    this.emit('event', { type, item: this.#subagents.withSnapshot(placed) })
  }

  #emitDomainEvents(events: DomainEvent[]): void {
    for (const event of events) {
      if (event.type === 'item.completed') this.#streamItems.delete(event.item.id)
      if (event.type === 'usage.updated' && this.#reportedModel) {
        this.emit('event', { ...event, usage: { ...event.usage, model: this.#reportedModel } })
      } else if (event.type === 'item.started' || event.type === 'item.completed') {
        this.#emitItem(event.type, event.item)
      } else {
        this.emit('event', event)
      }
    }
  }

  #canUseTool: CanUseTool = async (toolName, input, options) => {
    const parsedInput = ToolInputSchema.parse(input)
    if (toolName === 'AskUserQuestion') return this.#requestUserInput(parsedInput, options)
    // It changes nothing, and would call the person to ask whether they may be called.
    if (toolName === PING_TOOL && options.agentID === undefined)
      return { behavior: 'allow', updatedInput: parsedInput, toolUseID: options.toolUseID }
    // A plan turn hands its plan over here, and the call already shows it (a `plan` item).
    // Allowing it would leave plan mode and build at once; the user decides that.
    if (toolName === PLAN_TOOL && this.#planMode && options.agentID === undefined) {
      this.#handPlanOver(options.toolUseID, parsedInput['plan'])
      return { behavior: 'deny', message: PLAN_HANDED_OVER, toolUseID: options.toolUseID }
    }
    // A plan turn asks whatever the access level; it applies again once a turn leaves plan mode.
    if (!this.#planMode && !asksIn(this.#options.approval)) {
      return { behavior: 'allow', updatedInput: parsedInput, toolUseID: options.toolUseID }
    }
    const editedFile = editedProjectFile(toolName, parsedInput, options)
    if (!this.#planMode && editedFile !== undefined && this.#sessionFiles.has(editedFile)) {
      return { behavior: 'allow', updatedInput: parsedInput, toolUseID: options.toolUseID }
    }
    // No turn needs to run: a background agent asks after the turn that started it ended.
    const id = crypto.randomUUID()
    const request = approvalRequest(id, toolName, parsedInput, options)
    return new Promise<PermissionResult>((resolve) => {
      let finished = false
      const finish = (result: PermissionResult, mode?: ApprovalMode) => {
        if (finished) return
        finished = true
        this.#pendingApprovals.delete(id)
        options.signal.removeEventListener('abort', onAbort)
        this.emit('event', { type: 'approval.resolved', id, ...(mode ? { by: 'mode', mode } : {}) })
        resolve(result)
      }
      const onAbort = () =>
        finish({
          behavior: 'deny',
          message: 'Tool request was cancelled.',
          toolUseID: options.toolUseID,
          decisionClassification: 'user_reject',
        })
      this.#pendingApprovals.set(id, {
        finish,
        toolName,
        input: parsedInput,
        suggestions: options.suggestions ?? [],
        toolUseId: options.toolUseID,
        request,
        editedFile,
        agentId: options.agentID,
      })
      options.signal.addEventListener('abort', onAbort, { once: true })
      this.emit('event', { type: 'approval.requested', request })
    })
  }

  /**
   * The plan as ExitPlanMode's permission request carries it. The call's own input in the
   * stream can come without it (claude 2.1.332 through the SDK sent `{}` there, and the
   * request `{ plan, planFilePath }`), so the plan item takes its words from here, and so
   * does its result, which keeps what the call carried.
   */
  #handPlanOver(toolUseId: string, plan: unknown): void {
    if (typeof plan !== 'string' || !plan.trim()) return
    const call = this.#toolCalls.get(toolUseId)
    const turnId = call?.turnId ?? this.#activeTurnId
    if (!turnId) return
    const item: Item = {
      ...(call ?? { id: `${toolUseId}-call`, turnId, createdAt: Date.now() }),
      type: 'plan',
      status: 'started',
      text: plan,
    }
    if (call) this.#toolCalls.set(toolUseId, item)
    this.emit('event', { type: 'item.completed', item })
  }

  #requestUserInput(
    input: ToolInput,
    options: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    // Asked between turns, by a background agent, it belongs to the turn that started the agent.
    const turnId = this.#activeTurnId ?? this.#lastTurnId
    if (!turnId) {
      return Promise.resolve({
        behavior: 'deny',
        message: 'Claude turn is no longer active.',
        toolUseID: options.toolUseID,
      })
    }
    const questions = parseUserInputQuestions(input)
    if (questions.length === 0) {
      return Promise.resolve({
        behavior: 'deny',
        message: 'Claude asked an invalid empty question.',
        toolUseID: options.toolUseID,
      })
    }
    const id = crypto.randomUUID()
    const request: UserInputRequest = {
      id,
      turnId,
      questions,
      autoResolutionMs: null,
      createdAt: Date.now(),
    }
    return new Promise<PermissionResult>((resolve) => {
      let finished = false
      const finish = (result: PermissionResult) => {
        if (finished) return
        finished = true
        this.#pendingUserInputs.delete(id)
        options.signal.removeEventListener('abort', onAbort)
        this.emit('event', { type: 'user_input.resolved', id })
        resolve(result)
      }
      const onAbort = () =>
        finish({
          behavior: 'deny',
          message: 'User question was cancelled.',
          toolUseID: options.toolUseID,
          decisionClassification: 'user_reject',
        })
      this.#pendingUserInputs.set(id, {
        finish,
        input,
        toolUseId: options.toolUseID,
        request,
        agentId: options.agentID,
      })
      options.signal.addEventListener('abort', onAbort, { once: true })
      this.emit('event', { type: 'user_input.requested', request })
    })
  }

  /** `main`: only the main agent's requests; a sub-agent's outlive the turn that started it. */
  #settlePending(message: string, scope: 'all' | 'main' = 'all'): void {
    for (const pending of this.#pendingApprovals.values()) {
      if (scope === 'main' && pending.agentId !== undefined) continue
      pending.finish({
        behavior: 'deny',
        message,
        toolUseID: pending.toolUseId,
        decisionClassification: 'user_reject',
      })
    }
    for (const pending of this.#pendingUserInputs.values()) {
      if (scope === 'main' && pending.agentId !== undefined) continue
      pending.finish({
        behavior: 'deny',
        message,
        toolUseID: pending.toolUseId,
        decisionClassification: 'user_reject',
      })
    }
  }

  /**
   * Clients drop a chat's open requests when a turn ends (approvals) or fails (both), and a
   * Stop settles them for the user; a sub-agent's request stays open, so it is closed and
   * asked again under the same id. A pair, because a client appends a repeated request.
   * Questions survive a completed turn in every client, and asking again would rebuild the
   * card and lose what the user picked or typed, so they are sent again only after a failed
   * or stopped one.
   */
  #reannounceAgentRequests(status: 'completed' | 'failed' | 'interrupted'): void {
    for (const [id, pending] of this.#pendingApprovals) {
      if (pending.agentId === undefined) continue
      this.emit('event', { type: 'approval.resolved', id })
      this.emit('event', { type: 'approval.requested', request: pending.request })
    }
    if (status === 'completed') return
    for (const [id, pending] of this.#pendingUserInputs) {
      if (pending.agentId === undefined) continue
      this.emit('event', { type: 'user_input.resolved', id })
      this.emit('event', { type: 'user_input.requested', request: pending.request })
    }
  }

  #failActiveTurn(message: string): void {
    message = this.#redactor.redact(message)
    this.#clearStopDeadline()
    const turnId = this.#activeTurnId
    if (!turnId) {
      this.emit('log', message)
      return
    }
    this.#tellRefusal()
    // The run ended on a held API error and the process went before its result: that error
    // is the turn's one error, as saved history shows it, not the session's end after it.
    const apiErrorKind = this.#heldApiErrorKind
    const apiError = this.#interruptRequested ? undefined : this.#takeHeldApiErrorText()
    this.#settleHeldApiError(false)
    if (apiError)
      this.#log(`Claude Code session ended after an API error: ${message}; the error: ${apiError}`)
    this.emit('event', {
      type: 'thread.error',
      threadId: this.#threadId,
      message: apiError ? this.#redactor.redact(readableApiError(apiError, apiErrorKind)) : message,
    })
    this.#completeStreamingItems('failed', this.#interruptRequested ? 'interrupted' : 'failed')
    this.emit('event', {
      type: 'turn.completed',
      turnId,
      status: this.#interruptRequested ? 'interrupted' : 'failed',
    })
    this.#activeTurnId = undefined
    this.#interruptRequested = false
    this.#settlePending(message)
    this.#clearStreamingState()
    if (apiError && signedOutError(apiError, apiErrorKind)) this.emit('signedOut')
  }

  #clearStreamingState(): void {
    this.#streamMessageId = undefined
    this.#streamBlocks.clear()
    this.#streamItems.clear()
    this.#toolCalls.clear()
    this.#streamedMessageIds.clear()
    this.#pendingTaskTools.clear()
    this.#pendingWakeTools.clear()
    this.#pendingPings.clear()
  }

  #completeStreamingItems(status: 'completed' | 'failed', ended: SubagentState = status): void {
    // The turn waited on its foreground agents; whatever still runs ends with it.
    this.#subagents.endTurn(ended)
    this.#waits.end()
    for (const item of this.#streamItems.values()) {
      const { text: _streamedText, ...started } = item
      this.#emitItem('item.completed', { ...started, status })
    }
    // A call whose result never came back ends with the turn, not as "running".
    for (const call of this.#toolCalls.values())
      this.#emitItem('item.completed', { ...call, status })
    this.#streamItems.clear()
    this.#toolCalls.clear()
    this.#streamBlocks.clear()
    this.#streamPaths.clear()
  }

  #assertThread(threadId: string): void {
    if (!this.#threadId || threadId !== this.#threadId) throw new Error('unknown Claude thread')
    if (this.#disposed) throw new Error('Claude session is closed')
  }

  #requireQuery(): ClaudeQueryRuntime {
    if (!this.#query) throw new Error('Claude Code session is not running')
    return this.#query
  }

  #requirePromptQueue(): PromptQueue {
    if (!this.#promptQueue) throw new Error('Claude Code prompt stream is not running')
    return this.#promptQueue
  }
}

/** An edit with nothing to show yet: its provisional diff and counts dropped. */
function withoutDiff(item: Item): Item {
  const { text: _text, linesAdded: _added, linesRemoved: _removed, ...rest } = item
  return rest
}

/**
 * The file an edit changes, when "for this session" may cover it: Claude offers to accept edits
 * without asking only for an ordinary file of the project, and the card names this one alone.
 */
function editedProjectFile(
  toolName: string,
  input: ToolInput,
  { blockedPath, suggestions = [] }: Parameters<CanUseTool>[2],
): string | undefined {
  const file = input['file_path']
  if (toolName !== 'Edit' && toolName !== 'Write') return undefined
  if (typeof file !== 'string' || !path.isAbsolute(file)) return undefined
  if (blockedPath !== undefined && blockedPath !== file) return undefined
  if (suggestions.some((update) => update.type === 'addDirectories')) return undefined
  if (!suggestions.some((update) => update.type === 'setMode' && update.mode === 'acceptEdits'))
    return undefined
  const resolved = path.resolve(file)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function approvalRequest(
  id: string,
  toolName: string,
  input: ToolInput,
  options: Parameters<CanUseTool>[2],
): ApprovalRequest {
  const location = ToolLocationSchema.safeParse(input)
  const cwd = location.success ? location.data.cwd : undefined
  const kind = SHELL_TOOLS.has(toolName)
    ? ('command' as const)
    : EDIT_TOOLS.has(toolName)
      ? ('file_change' as const)
      : ('permissions' as const)
  const pathValue = options.blockedPath ?? input['file_path'] ?? input['path']
  const explanation = options.title ?? options.description ?? options.decisionReason
  // The input whole, as a command is: what is cut here is allowed without having been seen.
  const reason =
    kind === 'permissions'
      ? [toolName, explanation, JSON.stringify(input)].filter(Boolean).join('\n')
      : explanation
  return {
    id,
    kind,
    ...(reason ? { reason } : {}),
    ...(kind === 'command'
      ? {
          command: String(input['command'] ?? toolName),
        }
      : {}),
    ...(cwd ? { cwd } : {}),
    ...(pathValue ? { path: String(pathValue) } : {}),
    createdAt: Date.now(),
  }
}

function parseUserInputQuestions(input: ToolInput): UserInputQuestion[] {
  const parsed = UserInputSchema.safeParse(input)
  if (!parsed.success) return []
  return parsed.data.questions.flatMap((raw, index) => {
    const question = raw.question.trim()
    if (!question) return []
    const options = (raw.options ?? []).flatMap((option) => {
      const label = option.label.trim()
      if (!label) return []
      return [
        {
          label,
          description: option.description?.trim() || `Choose ${label}`,
        },
      ]
    })
    return [
      {
        // Claude Code uses the full question text as the answer-map key.
        id: question,
        header: raw.header?.trim() || `Question ${index + 1}`,
        question,
        allowOther: true,
        ...(raw.multiSelect ? { multiSelect: true } : {}),
        secret: false,
        options: options.length > 0 ? options : null,
      },
    ]
  })
}

type DiscoveredClaudeModel = {
  model: Model
  resolvedId: string
}

function mergeClaudeModels(models: ModelInfo[]): Model[] {
  const defaultEntry = models.find((model) => model.value === 'default')
  const defaultResolvedId = defaultEntry ? resolvedSdkModelId(defaultEntry) : undefined
  const discovered = models
    .filter((model) => model.value !== 'default')
    .map((model) => mapSdkModel(model))
    .filter(
      (entry, index, entries) =>
        entries.findIndex((candidate) => candidate.resolvedId === entry.resolvedId) === index,
    )

  if (
    defaultEntry &&
    defaultResolvedId &&
    !discovered.some((entry) => entry.resolvedId === defaultResolvedId)
  ) {
    discovered.unshift(mapSdkModel(defaultEntry, defaultResolvedId))
  }

  // One row per model: an alias such as `sonnet` and its `[1m]` variant both
  // resolve to the same family, and the standard-context row represents it.
  const used = new Set<DiscoveredClaudeModel>()
  const takeFamily = (family: string): DiscoveredClaudeModel | undefined => {
    const matches = discovered.filter(
      (entry) => !used.has(entry) && claudeModelFamily(entry.resolvedId) === family,
    )
    for (const entry of matches) used.add(entry)
    return matches.find((entry) => !entry.resolvedId.endsWith('[1m]')) ?? matches[0]
  }
  // A live row keeps its catalog row's default flag, so an answer without a
  // `default` row still selects the catalog default, not whichever row is first.
  const rows: DiscoveredClaudeModel[] = CLAUDE_MODELS.map((catalogModel) => {
    const selected = takeFamily(claudeModelFamily(catalogModel.id))
    return selected
      ? { ...selected, model: { ...selected.model, isDefault: catalogModel.isDefault } }
      : { model: catalogModel, resolvedId: catalogModel.id }
  })
  for (const entry of discovered) {
    if (used.has(entry)) continue
    const selected = takeFamily(claudeModelFamily(entry.resolvedId))
    if (selected) rows.push(selected)
  }
  // A release the catalog does not know yet takes its tier's lead by version
  // alone, and the row it replaces moves down to the older generations.
  const merged = orderClaudeModels(rows)

  let defaultIndex = defaultResolvedId
    ? merged.findIndex(
        (model) =>
          model.id === defaultResolvedId ||
          discovered.some(
            (entry) => entry.model.id === model.id && entry.resolvedId === defaultResolvedId,
          ),
      )
    : -1
  if (defaultIndex < 0) defaultIndex = merged.findIndex((model) => model.isDefault)
  const selectedDefault = defaultIndex >= 0 ? defaultIndex : 0
  return merged.map((model, index) => ({ ...model, isDefault: index === selectedDefault }))
}

function mapSdkModel(model: ModelInfo, id = model.value): DiscoveredClaudeModel {
  const reasoningEfforts = model.supportedEffortLevels
    ? [...model.supportedEffortLevels]
    : model.supportsEffort
      ? [...FULL_EFFORTS]
      : []
  const resolvedId = resolvedSdkModelId(model)
  return {
    resolvedId,
    model: {
      id,
      displayName: versionedClaudeModelName(resolvedId) ?? model.displayName,
      description: model.description,
      isDefault: false,
      reasoningEfforts,
      ...(reasoningEfforts.length > 0 ? { defaultReasoningEffort: 'high' } : {}),
      serviceTiers: [],
      ...claudeLineage(resolvedId),
    },
  }
}

function resolvedSdkModelId(model: ModelInfo): string {
  const resolved = model.resolvedModel?.trim() || model.value
  return model.value.endsWith('[1m]') && !resolved.endsWith('[1m]') ? `${resolved}[1m]` : resolved
}

function claudeModelFamily(id: string): string {
  return id.replace(/\[1m\]$/, '').replace(/-\d{8}$/, '')
}

const CLAUDE_TIERS = ['fable', 'opus', 'sonnet', 'haiku']

type ClaudeRelease = { tier: number; major: number; minor: number }

function compareGenerations(left: ClaudeRelease, right: ClaudeRelease): number {
  return right.major - left.major || right.minor - left.minor
}

/**
 * The newest generation of each tier comes first, in tier order (Fable, Opus,
 * Sonnet, Haiku). Older generations follow, newest first and in tier order
 * within one generation. Ids without a recognizable version keep their order
 * after the versioned ones.
 */
function orderClaudeModels(rows: readonly DiscoveredClaudeModel[]): Model[] {
  const releases = new Map(rows.map((row) => [row, claudeRelease(row.resolvedId)]))
  const newest = new Map<number, ClaudeRelease>()
  for (const release of releases.values()) {
    if (!release) continue
    const current = newest.get(release.tier)
    if (!current || compareGenerations(release, current) < 0) newest.set(release.tier, release)
  }
  const group = (release: ClaudeRelease | undefined) => {
    if (!release) return 2
    return compareGenerations(release, newest.get(release.tier)!) === 0 ? 0 : 1
  }
  // Array sort is stable, so rows that compare equal keep their order.
  return [...rows]
    .sort((left, right) => {
      const leftRelease = releases.get(left)
      const rightRelease = releases.get(right)
      const leftGroup = group(leftRelease)
      const rightGroup = group(rightRelease)
      if (leftGroup !== rightGroup) return leftGroup - rightGroup
      if (!leftRelease || !rightRelease) return 0
      if (leftGroup === 0) return leftRelease.tier - rightRelease.tier
      return compareGenerations(leftRelease, rightRelease) || leftRelease.tier - rightRelease.tier
    })
    .map((row) => row.model)
}

function claudeRelease(id: string): ClaudeRelease | undefined {
  const match = claudeModelFamily(id).match(CLAUDE_VERSIONED_ID)
  if (!match) return undefined
  return {
    tier: CLAUDE_TIERS.indexOf(match[1]!),
    major: Number(match[2]),
    minor: Number(match[3] ?? 0),
  }
}

/**
 * The tier a versioned Claude id belongs to and its generation there, such as
 * `claude-opus` and "5.5" for `claude-opus-5-5`, so a client can tell the
 * newest generation of each tier from the ones it replaced. An alias the
 * runtime did not resolve to a versioned id declares none.
 */
function claudeLineage(id: string): Pick<Model, 'family' | 'generation'> {
  const match = claudeModelFamily(id).match(CLAUDE_VERSIONED_ID)
  if (!match) return {}
  return {
    family: `claude-${match[1]!}`,
    generation: match[3] ? `${match[2]!}.${match[3]}` : match[2]!,
  }
}

function versionedClaudeModelName(id: string): string | undefined {
  const match = claudeModelFamily(id).match(CLAUDE_VERSIONED_ID)
  if (!match) return undefined
  const family = `${match[1]![0]!.toUpperCase()}${match[1]!.slice(1)}`
  const version = `${match[2]}${match[3] ? `.${match[3]}` : ''}`
  return `${family} ${version}`
}

/**
 * A session start measured 5-44 s on a busy Windows machine: the native
 * binary is large and loads settings and plugins before it answers. 15 s
 * failed sessions that would have started, and so did a minute while the
 * machine rendered a video: the message came back twice in a row. A program
 * that ends without starting is told at once, whatever this says.
 */
const CLAUDE_STARTUP_TIMEOUT_MS = 180_000
/** A server id something other than this app holds: a guard, so it still ends the start. */
const MCP_RESERVATION_FAILURE = /could not reserve MCP server|duplicate MCP server/

/** How long a Stop may take before the turn ends without Claude, and its process with it. */
export interface ClaudeStopLimits {
  /** Claude has not even answered the Stop, which it does at once: it hangs. */
  unanswered: number
  /** It has, and normally reports the run's end within a second or two. This leaves room for
      a busy machine and for the commands the run must end first. */
  ending: number
  /** Work the user did not stop runs in the same process, and would end with it. */
  background: number
}
const CLAUDE_STOP_LIMITS: ClaudeStopLimits = {
  unanswered: 5_000,
  ending: 10_000,
  background: 15_000,
}

/**
 * The SDK's and the CLI runtime's words for a process that ended with an exit code. The SDK
 * adds the tail of what the process wrote to stderr (". stderr: …"), which the log already
 * holds line by line.
 */
const CLAUDE_PROCESS_EXIT =
  /^Claude Code process exited with code (-?\d+)(?:\. stderr: ([\s\S]*))?$/

/** How long a start that ended by exiting waits for the rest of the process's stderr. */
const STDERR_SETTLE_MS = 500
/** How much of the end of stderr a start keeps. */
const STDERR_TAIL_CHARS = 4096

/**
 * The end of what one process wrote to stderr, as the log got it (redacted). The SDK's own
 * exit message carries no tail when the adapter's spawner reads stderr itself.
 */
class StderrTail {
  #text = ''
  #ended = false
  #waiters: Array<() => void> = []

  add(chunk: string): void {
    this.#text = (this.#text + chunk).slice(-STDERR_TAIL_CHARS)
  }

  end(): void {
    this.#ended = true
    for (const wake of this.#waiters.splice(0)) wake()
  }

  /** Until stderr has ended, `ms` at most. */
  settled(ms: number): Promise<void> {
    if (this.#ended) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      timer.unref?.()
      this.#waiters.push(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  /** Why the process ended: the line that refuses a flag (a hint can follow it), else the last. */
  reason(): string | undefined {
    const refused = this.#text.split(/\r?\n/).find((line) => REFUSED_OPTION.test(line))
    return refused?.trim() ?? lastLine(this.#text)
  }
}

/** The last line with something on it, if any. */
const lastLine = (text: string | undefined) =>
  text
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .findLast(Boolean)

/**
 * `message` (already redacted) as a new error. A start whose process ended before it answered
 * carries its exit code as `startExitCode` and the last line it wrote to stderr, if it wrote
 * one, as `startExitDetail`: the server names the chat's agent, what it said and where to
 * check it. Passed through every later rethrow, which keeps only the message.
 */
function claudeStartError(
  message: string,
  cause: unknown,
  starting = false,
  /** What the process wrote to stderr as the adapter read it, when the message has none. */
  written?: string,
): Error {
  const error = new Error(message)
  const code =
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    typeof (cause as { code?: unknown }).code === 'string'
      ? (cause as { code: string }).code
      : undefined
  const causeDetail =
    typeof cause === 'object' &&
    cause !== null &&
    'startExitDetail' in cause &&
    typeof (cause as { startExitDetail?: unknown }).startExitDetail === 'string'
      ? (cause as { startExitDetail: string }).startExitDetail
      : undefined
  const exit = starting ? CLAUDE_PROCESS_EXIT.exec(message) : null
  if (exit) {
    const detail = lastLine(exit[2]) ?? written ?? causeDetail
    return Object.assign(error, {
      startExitCode: Number(exit[1]),
      ...(detail ? { startExitDetail: detail } : {}),
      ...(code ? { code } : {}),
    })
  }
  const extra: Record<string, unknown> = {}
  if (code) extra.code = code
  if (typeof cause === 'object' && cause !== null && 'startExitCode' in cause) {
    const { startExitCode, startExitDetail } = cause as {
      startExitCode?: unknown
      startExitDetail?: unknown
    }
    if (typeof startExitCode === 'number') {
      extra.startExitCode = startExitCode
      if (typeof startExitDetail === 'string') extra.startExitDetail = startExitDetail
    }
  }
  return Object.keys(extra).length > 0 ? Object.assign(error, extra) : error
}

/** The line a chat shows when its session started without some of its MCP servers. */
export function startedWithoutText(names: string[], refused = false): string {
  const list =
    names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`
  const why = refused ? 'could not connect' : 'did not answer in time'
  return names.length === 1
    ? `Started without ${list}: it ${why}. It is tried again with your next message.`
    : `Started without ${list}: they ${why}. They are tried again with your next message.`
}

function claudeStartupTimeoutMessage(timeoutMs: number): string {
  return `Claude Code did not start within ${describeDuration(timeoutMs)}. It may be updating, or the computer is busy. Try again.`
}

function describeDuration(ms: number): string {
  if (ms === 60_000) return 'a minute'
  if (ms > 60_000 && ms % 60_000 === 0) return `${ms / 60_000} minutes`
  const seconds = Math.max(1, Math.round(ms / 1_000))
  return seconds === 1 ? '1 second' : `${seconds} seconds`
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string | (() => string),
  signal?: AbortSignal,
): Promise<T> {
  let limit: Patience | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        limit = patience(timeoutMs, () =>
          reject(new Error(typeof message === 'function' ? message() : message)),
        )
        if (signal) {
          onAbort = () => reject(new Error('Claude session is closed'))
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      }),
    ])
  } finally {
    limit?.end()
    if (onAbort) signal?.removeEventListener('abort', onAbort)
  }
}
