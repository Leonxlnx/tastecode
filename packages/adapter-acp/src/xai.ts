import type {
  DomainEvent,
  Item,
  Subagent,
  SubagentState,
  UserInputQuestion,
} from '@harness/contracts'
import { z } from 'zod'
import type { SessionUpdate } from './protocol.js'

/**
 * Decoders and state helpers for Grok Build's `_x.ai/*` ACP extensions,
 * verified against captured frames from `grok agent stdio` 1.0.106.
 */

export const PLAN_HANDED_OVER =
  'The user reads this plan and answers in their next message, to build it or to ask for changes. Stay in plan mode and end your turn now in one short sentence, without repeating the plan.'

const WAKE_PROMPT_ID = /^(?:task|bash|monitor|subagent)-completed-/

export function isWakePromptId(promptId: string | undefined): boolean {
  return promptId !== undefined && WAKE_PROMPT_ID.test(promptId)
}

export const ExitPlanModeExtRequestSchema = z.object({
  sessionId: z.string().optional(),
  toolCallId: z.string().optional(),
  planContent: z.string().nullable().optional(),
})
export type ExitPlanModeExtRequest = z.infer<typeof ExitPlanModeExtRequestSchema>

const AskUserOptionSchema = z.object({
  label: z.string(),
  description: z.string().nullable().optional(),
  preview: z.string().nullable().optional(),
})

const AskUserQuestionItemSchema = z.object({
  question: z.string(),
  header: z.string().nullable().optional(),
  options: z.array(AskUserOptionSchema).nullable().optional(),
  multiSelect: z.boolean().optional(),
})

export const AskUserQuestionExtRequestSchema = z.object({
  sessionId: z.string().optional(),
  toolCallId: z.string().optional(),
  questions: z.array(AskUserQuestionItemSchema),
  mode: z.string().optional(),
})
export type AskUserQuestionExtRequest = z.infer<typeof AskUserQuestionExtRequestSchema>

export type MappedXaiQuestion = {
  question: UserInputQuestion
  /** Exact key Grok expects in `AskUserQuestionExtResponse::Accepted.answers`. */
  wireKey: string
  multiSelect: boolean
}

export function mapXaiQuestions(request: AskUserQuestionExtRequest): MappedXaiQuestion[] {
  const usedIds = new Set<string>()
  const mapped: MappedXaiQuestion[] = []
  for (const [index, raw] of request.questions.entries()) {
    const text = raw.question.trim()
    if (!text) continue
    let id = text
    if (usedIds.has(id)) id = `${text} (${index + 1})`
    usedIds.add(id)
    const options = (raw.options ?? []).flatMap((opt) => {
      const label = opt.label.trim()
      if (!label) return []
      return [{ label, description: opt.description?.trim() || `Choose ${label}` }]
    })
    const multiSelect = raw.multiSelect === true
    mapped.push({
      wireKey: raw.question,
      multiSelect,
      question: {
        id,
        header: raw.header?.trim() || `Question ${index + 1}`,
        question: text,
        allowOther: true,
        secret: false,
        ...(multiSelect ? { multiSelect: true } : {}),
        options: options.length > 0 ? options : null,
      },
    })
  }
  return mapped
}

/**
 * Builds Grok's `AskUserQuestionExtResponse` (`#[serde(tag = "outcome", rename_all = "snake_case")]`).
 * Empty answers map to `{ outcome: 'cancelled' }` so dismissing or declining a question card
 * cancels the tool call cleanly rather than sending an empty acceptance.
 */
export function buildXaiQuestionResponse(
  mapped: readonly MappedXaiQuestion[],
  answers: Record<string, string[]>,
):
  | { outcome: 'cancelled' }
  | {
      outcome: 'accepted'
      answers: Record<string, string | string[]>
      annotations: Record<string, never>
    } {
  const wireAnswers: Record<string, string | string[]> = {}
  let answered = 0
  for (const entry of mapped) {
    const rawValues = answers[entry.question.id] ?? answers[entry.wireKey] ?? []
    const cleaned = rawValues.map((value) => value.trim()).filter(Boolean)
    if (cleaned.length === 0) continue
    answered += 1
    wireAnswers[entry.wireKey] = entry.multiSelect
      ? cleaned
      : cleaned.length === 1
        ? cleaned[0]!
        : cleaned.join(', ')
  }
  if (answered === 0) return { outcome: 'cancelled' }
  return { outcome: 'accepted', answers: wireAnswers, annotations: {} }
}

export const XaiQueueChangedSchema = z.object({
  sessionId: z.string().optional(),
  runningPromptId: z.string().nullable().optional(),
  runningKind: z.string().nullable().optional(),
})

export const XaiBackgroundTaskEntrySchema = z.object({
  task_id: z.string(),
  command: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  kind: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
})

export const XaiSessionNotificationSchema = z.object({
  sessionId: z.string().optional(),
  update: z.record(z.string(), z.unknown()).optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
})

export const XaiTaskBackgroundedUpdateSchema = z.object({
  sessionUpdate: z.literal('task_backgrounded'),
  task_id: z.string(),
  tool_call_id: z.string().optional(),
  command: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  kind: z.string().nullable().optional(),
})

export const XaiTaskCompletedUpdateSchema = z.object({
  sessionUpdate: z.literal('task_completed'),
  task_snapshot: z
    .object({
      task_id: z.string(),
      command: z.string().nullable().optional(),
      description: z.string().nullable().optional(),
      kind: z.string().nullable().optional(),
    })
    .optional(),
  will_wake: z.boolean().optional(),
})

export const XaiBackgroundTasksUpdateSchema = z.object({
  sessionUpdate: z.literal('background_tasks'),
  tasks: z.array(XaiBackgroundTaskEntrySchema),
})

export const XaiSubagentSpawnedUpdateSchema = z.object({
  sessionUpdate: z.literal('subagent_spawned'),
  subagent_id: z.string().optional(),
  child_session_id: z.string().optional(),
  parent_session_id: z.string().optional(),
  subagent_type: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
})

export const XaiSubagentFinishedUpdateSchema = z.object({
  sessionUpdate: z.literal('subagent_finished'),
  subagent_id: z.string().optional(),
  child_session_id: z.string().optional(),
  status: z.string().optional(),
  tool_calls: z.number().int().nonnegative().optional(),
  duration_ms: z.number().nonnegative().optional(),
  output: z.string().nullable().optional(),
  will_wake: z.boolean().optional(),
})

export const XaiTurnCompletedUpdateSchema = z.object({
  sessionUpdate: z.literal('turn_completed'),
  prompt_id: z.string().optional(),
  stop_reason: z.string().optional(),
  agent_result: z.string().nullable().optional(),
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
      data: z.unknown().optional(),
    })
    .nullable()
    .optional(),
  usage: z.unknown().optional(),
})

const SubagentCompletedOutputSchema = z.object({
  type: z.literal('SubagentCompleted'),
  output: z.string().optional(),
  subagent_id: z.string().optional(),
  subagent_type: z.string().optional(),
  tool_calls: z.number().int().nonnegative().optional(),
  duration_ms: z.number().nonnegative().optional(),
})

const SubagentStartedTextSchema = z.object({
  type: z.literal('Text'),
  text: z.string(),
})

const TaskResultSchema = z.object({
  task_id: z.string(),
  command: z.string().optional(),
  status: z.string().optional(),
  duration_secs: z.number().nonnegative().optional(),
  output: z.string().optional(),
})

const TaskOutputSchema = z.object({
  type: z.literal('TaskOutput'),
  Result: z.union([TaskResultSchema, z.array(TaskResultSchema)]),
})

const MIN_PROGRESS_UPDATE_MS = 1_000
const SUMMARY_LIMIT = 1_000

export type SpawnedSubagentInfo = {
  childSessionId?: string
  description?: string
  background?: boolean
}

type SubagentRun = {
  toolCallId: string
  childSessionId: string | undefined
  subagent: Subagent
  item: Item | undefined
  sentAt: number
  timer: ReturnType<typeof setTimeout> | undefined
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function shortSummary(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= SUMMARY_LIMIT) return trimmed
  return `${trimmed.slice(0, SUMMARY_LIMIT - 1)}…`
}

function mapSubagentState(status: string | undefined): SubagentState | undefined {
  switch (status) {
    case 'completed':
      return 'completed'
    case 'failed':
    case 'error':
      return 'failed'
    case 'cancelled':
    case 'canceled':
    case 'interrupted':
      return 'interrupted'
    default:
      return undefined
  }
}

function isSpawnUpdate(update: SessionUpdate): boolean {
  if (update.title === 'spawn_subagent') return true
  const rawInput = asRecord(update.rawInput)
  if (rawInput['variant'] === 'Task') return true
  const meta = asRecord(update._meta)
  const tool = asRecord(meta['x.ai/tool'])
  return tool['name'] === 'spawn_subagent'
}

/**
 * Tracks Grok ACP subagents across parent tool calls, `_x.ai/session_notification`
 * lifecycle frames (`subagent_spawned` / `subagent_finished`), and child session
 * tool updates, keeping child transcript items out of the parent chat while
 * updating each spawn row's `subagent` progress snapshot.
 */
export class AcpSubagentTracker {
  readonly #emit: (event: DomainEvent) => void
  readonly #byToolCallId = new Map<string, SubagentRun>()
  readonly #byChildSession = new Map<string, SubagentRun>()
  /** Child session ids observed before a parent spawn call matched them. */
  readonly #orphanChildProgress = new Map<string, { toolUses: number; lastTool?: string }>()

  constructor(emit: (event: DomainEvent) => void) {
    this.#emit = emit
  }

  /** Notes a parent `tool_call` / `tool_call_update` before or alongside emitting its item. */
  noteParentUpdate(update: SessionUpdate): void {
    const toolCallId = update.toolCallId
    if (!toolCallId) return

    let run = this.#byToolCallId.get(toolCallId)
    if (run && update.sessionUpdate === 'tool_call' && run.subagent.state !== 'running') {
      run = undefined
    }
    if (!run && isSpawnUpdate(update)) {
      const input = asRecord(update.rawInput)
      const name =
        typeof input['subagent_type'] === 'string' && input['subagent_type'].trim()
          ? input['subagent_type'].trim()
          : undefined
      const description =
        typeof input['description'] === 'string' && input['description'].trim()
          ? input['description'].trim()
          : undefined
      const background =
        input['background'] === true ||
        input['run_in_background'] === true ||
        (input['background'] === undefined && input['run_in_background'] === undefined)
      const subagent: Subagent = {
        id: toolCallId,
        ...(name ? { name } : {}),
        ...(description ? { description } : {}),
        state: 'running',
        ...(background ? { background: true } : {}),
      }
      run = {
        toolCallId,
        childSessionId: undefined,
        subagent,
        item: undefined,
        sentAt: 0,
        timer: undefined,
      }
      this.#byToolCallId.set(toolCallId, run)
    }

    if (run) {
      const input = asRecord(update.rawInput)
      const name =
        typeof input['subagent_type'] === 'string' && input['subagent_type'].trim()
          ? input['subagent_type'].trim()
          : undefined
      const description =
        typeof input['description'] === 'string' && input['description'].trim()
          ? input['description'].trim()
          : undefined
      if (
        (name && !run.subagent.name) ||
        (description && !run.subagent.description) ||
        input['run_in_background'] === false ||
        input['background'] === false
      ) {
        const next: Subagent = {
          ...run.subagent,
          ...(name && !run.subagent.name ? { name } : {}),
          ...(description && !run.subagent.description ? { description } : {}),
        }
        if (input['run_in_background'] === false || input['background'] === false) {
          delete next.background
        }
        run.subagent = next
      }

      if (update.status === 'failed') {
        const reason = textFromContent(update.content)
        run.subagent = {
          ...run.subagent,
          state: 'failed',
          ...(reason ? { summary: shortSummary(reason) } : {}),
        }
        this.#cancelTimer(run)
      } else if (update.status === 'completed') {
        const completed = SubagentCompletedOutputSchema.safeParse(update.rawOutput)
        if (completed.success) {
          const data = completed.data
          if (data.subagent_id) this.#bindChild(run, data.subagent_id)
          run.subagent = {
            ...run.subagent,
            ...(!run.subagent.name && data.subagent_type ? { name: data.subagent_type } : {}),
            state: 'completed',
            ...(data.tool_calls !== undefined ? { toolUses: data.tool_calls } : {}),
            ...(data.duration_ms !== undefined ? { durationMs: data.duration_ms } : {}),
            ...(data.output?.trim() ? { summary: shortSummary(data.output) } : {}),
          }
          this.#cancelTimer(run)
        } else {
          const started = SubagentStartedTextSchema.safeParse(update.rawOutput)
          const match = started.success
            ? /^subagent_id:\s*(\S+)\s*$/m.exec(started.data.text)
            : null
          if (match?.[1]) {
            this.#bindChild(run, match[1])
            run.subagent = { ...run.subagent, background: true }
          }
        }
      }
      return
    }

    // Check `get_command_or_subagent_output` results for background subagents.
    if (update.status === 'completed' && update.rawOutput !== undefined) {
      this.#noteTaskOutput(update.rawOutput)
    }
  }

  /** Attaches the current subagent snapshot to an outgoing parent item event, if any. */
  decorateEvent(event: DomainEvent): DomainEvent {
    if (event.type !== 'item.started' && event.type !== 'item.completed') return event
    const direct = this.#byToolCallId.get(event.item.id)
    const baseId = event.item.id.replace(/#\d+$/, '')
    const reused = !direct && baseId !== event.item.id ? this.#byToolCallId.get(baseId) : undefined
    const run =
      direct ?? (reused && (!reused.item || reused.item.id === event.item.id) ? reused : undefined)
    if (!run) return event
    const { subagent: _previous, ...plain } = event.item
    run.item = plain
    run.sentAt = Date.now()
    this.#cancelTimer(run)
    return { ...event, item: { ...plain, subagent: run.subagent } }
  }

  /** Handles `_x.ai/session_notification` `subagent_spawned`. */
  onSpawned(data: z.infer<typeof XaiSubagentSpawnedUpdateSchema>): SpawnedSubagentInfo {
    const childId = data.child_session_id ?? data.subagent_id
    if (!childId) return {}
    let run = this.#byChildSession.get(childId)
    if (!run) {
      const description = data.description?.trim()
      const name = data.subagent_type?.trim()
      const candidates = [...this.#byToolCallId.values()].filter(
        (entry) => entry.childSessionId === undefined && entry.subagent.state === 'running',
      )
      run =
        (description
          ? candidates.find(
              (entry) =>
                entry.subagent.description === description &&
                (!name || !entry.subagent.name || entry.subagent.name === name),
            )
          : undefined) ??
        (description
          ? candidates.find((entry) => entry.subagent.description === description)
          : undefined) ??
        candidates[0]
    }
    if (run) {
      this.#bindChild(run, childId)
      const name = data.subagent_type?.trim()
      const description = data.description?.trim()
      if ((name && !run.subagent.name) || (description && !run.subagent.description)) {
        run.subagent = {
          ...run.subagent,
          ...(name && !run.subagent.name ? { name } : {}),
          ...(description && !run.subagent.description ? { description } : {}),
        }
        if (run.item) this.#emitRun(run)
      }
      return {
        childSessionId: childId,
        description: run.subagent.description ?? description ?? run.subagent.name ?? childId,
        background: run.subagent.background === true,
      }
    }
    return {
      childSessionId: childId,
      description: data.description?.trim() || data.subagent_type?.trim() || childId,
      background: false,
    }
  }

  /** Handles `_x.ai/session_notification` `subagent_finished`. */
  onFinished(data: z.infer<typeof XaiSubagentFinishedUpdateSchema>): string | undefined {
    const childId = data.child_session_id ?? data.subagent_id
    if (!childId) return undefined
    this.#orphanChildProgress.delete(childId)
    const run = this.#byChildSession.get(childId)
    if (!run) return childId
    const state = mapSubagentState(data.status) ?? 'completed'
    run.subagent = {
      ...run.subagent,
      state,
      ...(data.tool_calls !== undefined ? { toolUses: data.tool_calls } : {}),
      ...(data.duration_ms !== undefined ? { durationMs: data.duration_ms } : {}),
      ...(data.output?.trim() ? { summary: shortSummary(data.output) } : {}),
    }
    this.#cancelTimer(run)
    if (run.item) this.#emitRun(run)
    return childId
  }

  /** Routes a child session's `session/update` to progress counters without leaking into the parent stream. */
  onChildUpdate(childSessionId: string, update: SessionUpdate): void {
    if (update.sessionUpdate !== 'tool_call') return
    const meta = asRecord(update._meta)
    const tool = asRecord(meta['x.ai/tool'])
    const lastTool =
      (typeof tool['name'] === 'string' && tool['name'].trim()) ||
      (typeof update.title === 'string' && update.title.trim()) ||
      undefined
    const run = this.#byChildSession.get(childSessionId)
    if (!run) {
      const prior = this.#orphanChildProgress.get(childSessionId)
      this.#orphanChildProgress.set(childSessionId, {
        toolUses: (prior?.toolUses ?? 0) + 1,
        ...(lastTool ? { lastTool } : prior?.lastTool ? { lastTool: prior.lastTool } : {}),
      })
      return
    }
    if (run.subagent.state !== 'running') return
    run.subagent = {
      ...run.subagent,
      toolUses: (run.subagent.toolUses ?? 0) + 1,
      ...(lastTool ? { lastTool } : {}),
    }
    this.#schedule(run)
  }

  /** Whether `sessionId` belongs to a tracked subagent of this session. */
  hasChild(sessionId: string | undefined): boolean {
    return sessionId !== undefined && this.#byChildSession.has(sessionId)
  }

  /** Returns currently running background subagent rows (those whose spawn call finished in background). */
  runningBackgroundAgents(): Array<{ id: string; description: string }> {
    const rows: Array<{ id: string; description: string }> = []
    for (const run of this.#byToolCallId.values()) {
      if (run.subagent.state !== 'running' || !run.subagent.background || !run.childSessionId) {
        continue
      }
      rows.push({
        id: run.childSessionId,
        description: run.subagent.description ?? run.subagent.name ?? run.childSessionId,
      })
    }
    return rows
  }

  /** Called when the session process ends or is disposed; cancels pending progress timers. */
  dispose(): void {
    for (const run of this.#byToolCallId.values()) {
      this.#cancelTimer(run)
    }
    this.#byToolCallId.clear()
    this.#byChildSession.clear()
    this.#orphanChildProgress.clear()
  }

  #bindChild(run: SubagentRun, childSessionId: string): void {
    if (run.childSessionId === childSessionId) return
    run.childSessionId = childSessionId
    this.#byChildSession.set(childSessionId, run)
    const orphan = this.#orphanChildProgress.get(childSessionId)
    if (orphan) {
      this.#orphanChildProgress.delete(childSessionId)
      run.subagent = {
        ...run.subagent,
        toolUses: (run.subagent.toolUses ?? 0) + orphan.toolUses,
        ...(orphan.lastTool ? { lastTool: orphan.lastTool } : {}),
      }
    }
  }

  #noteTaskOutput(rawOutput: unknown): void {
    const parsed = TaskOutputSchema.safeParse(rawOutput)
    if (!parsed.success) return
    const results = Array.isArray(parsed.data.Result) ? parsed.data.Result : [parsed.data.Result]
    for (const result of results) {
      const run = this.#byChildSession.get(result.task_id)
      const state = mapSubagentState(result.status)
      if (!run || !state) continue
      run.subagent = {
        ...run.subagent,
        state,
        ...(result.duration_secs !== undefined
          ? { durationMs: Math.round(result.duration_secs * 1000) }
          : {}),
        ...(result.output?.trim() ? { summary: shortSummary(result.output) } : {}),
      }
      this.#cancelTimer(run)
      if (run.item) this.#emitRun(run)
    }
  }

  #schedule(run: SubagentRun): void {
    if (run.timer || !run.item) return
    const wait = run.sentAt + MIN_PROGRESS_UPDATE_MS - Date.now()
    if (wait <= 0) {
      this.#emitRun(run)
      return
    }
    run.timer = setTimeout(() => {
      run.timer = undefined
      this.#emitRun(run)
    }, wait)
    run.timer.unref?.()
  }

  #cancelTimer(run: SubagentRun): void {
    if (run.timer) clearTimeout(run.timer)
    run.timer = undefined
  }

  #emitRun(run: SubagentRun): void {
    if (!run.item) return
    run.sentAt = Date.now()
    this.#emit({
      type: run.item.status === 'started' ? 'item.started' : 'item.completed',
      item: { ...run.item, subagent: run.subagent },
    })
  }
}

function textFromContent(content: SessionUpdate['content']): string | undefined {
  if (!Array.isArray(content)) return undefined
  const text = content
    .map((part) => (part.type === 'content' ? (part.content?.text ?? '') : ''))
    .join('')
    .trim()
  return text || undefined
}
