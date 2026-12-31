import type {
  DomainEvent,
  Item,
  Subagent,
  SubagentState,
  UserInputQuestion,
} from '@harness/contracts'
import { z } from 'zod'
import { GROK_COMPACTION } from './compactions.js'
import { asRecord, nonEmptyString } from './errors.js'
import type { SessionUpdate } from './protocol.js'

/**
 * Decoders and state helpers for Grok Build's `_x.ai/*` ACP extensions,
 * verified against captured frames from `grok agent stdio` 1.0.106.
 */

export const PLAN_HANDED_OVER =
  'The user reads this plan and answers in their next message, to build it or to ask for changes. Stay in plan mode and end your turn now in one short sentence, without repeating the plan.'

const WAKE_PROMPT_ID = /^(?:task|bash|monitor|subagent)-completed-/
const MIN_PROGRESS_UPDATE_MS = 1_000
const SUMMARY_LIMIT = 1_000

const optStr = z.string().nullable().optional()
const optId = z.string().optional()
const optInt = z.number().int().nonnegative().optional()
const optNum = z.number().nonnegative().optional()

const XaiTaskSnapshotSchema = z.object({
  task_id: z.string(),
  command: optStr,
  description: optStr,
  kind: optStr,
})
/** The snapshot of a task that ended: its code and all it printed. */
const XaiEndedTaskSchema = XaiTaskSnapshotSchema.extend({
  status: optStr,
  exit_code: z.number().int().nullable().optional().catch(undefined),
  output: optStr.catch(undefined),
})
export type XaiEndedTask = z.infer<typeof XaiEndedTaskSchema>
export type XaiTaskSnapshot = z.infer<typeof XaiTaskSnapshotSchema>

export function isWakePromptId(promptId: string | undefined): boolean {
  return promptId !== undefined && WAKE_PROMPT_ID.test(promptId)
}

export const ExitPlanModeExtRequestSchema = z.object({
  sessionId: optId,
  toolCallId: optId,
  planContent: optStr,
})

export const AskUserQuestionExtRequestSchema = z.object({
  sessionId: optId,
  toolCallId: optId,
  mode: optId,
  questions: z.array(
    z.object({
      question: z.string(),
      header: optStr,
      options: z
        .array(z.object({ label: z.string(), description: optStr, preview: optStr }))
        .nullable()
        .optional(),
      multiSelect: z.boolean().optional(),
    }),
  ),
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
    const id = usedIds.has(text) ? `${text} (${index + 1})` : text
    usedIds.add(id)
    const options = (raw.options ?? []).flatMap((opt) => {
      const label = opt.label.trim()
      return label ? [{ label, description: opt.description?.trim() || `Choose ${label}` }] : []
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
 * Empty answers map to `{ outcome: 'cancelled' }` rather than an empty acceptance.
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
  for (const entry of mapped) {
    const cleaned = (answers[entry.question.id] ?? answers[entry.wireKey] ?? [])
      .map((value) => value.trim())
      .filter(Boolean)
    if (cleaned.length === 0) continue
    wireAnswers[entry.wireKey] = entry.multiSelect
      ? cleaned
      : cleaned.length === 1
        ? cleaned[0]!
        : cleaned.join(', ')
  }
  return Object.keys(wireAnswers).length === 0
    ? { outcome: 'cancelled' }
    : { outcome: 'accepted', answers: wireAnswers, annotations: {} }
}

export const XaiQueueChangedSchema = z.object({
  sessionId: optId,
  runningPromptId: optStr,
  runningKind: optStr,
})

export const XaiSessionNotificationSchema = z.object({
  sessionId: optId,
  update: z.record(z.string(), z.unknown()).optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
})

export const XaiSessionUpdateSchema = z.discriminatedUnion('sessionUpdate', [
  XaiTaskSnapshotSchema.extend({
    sessionUpdate: z.literal('task_backgrounded'),
    tool_call_id: optId,
  }),
  z.object({
    sessionUpdate: z.literal('task_completed'),
    task_snapshot: XaiEndedTaskSchema.optional(),
    will_wake: z.boolean().optional(),
  }),
  z.object({
    sessionUpdate: z.literal('background_tasks'),
    tasks: z.array(XaiEndedTaskSchema),
  }),
  z.object({
    sessionUpdate: z.literal('subagent_spawned'),
    subagent_id: optId,
    child_session_id: optId,
    parent_session_id: optId,
    subagent_type: optStr,
    description: optStr,
  }),
  z.object({
    sessionUpdate: z.literal('subagent_finished'),
    subagent_id: optId,
    child_session_id: optId,
    status: optId,
    tool_calls: optInt,
    duration_ms: optNum,
    output: optStr,
    will_wake: z.boolean().optional(),
  }),
  z.object({
    sessionUpdate: z.enum(GROK_COMPACTION),
    error: z.unknown().optional(),
  }),
  z.object({
    sessionUpdate: z.literal('turn_completed'),
    prompt_id: optId,
    stop_reason: optId,
    agent_result: optStr,
    usage: z.unknown().optional(),
    error: z
      .object({ code: z.number().optional(), message: optId, data: z.unknown().optional() })
      .nullable()
      .optional(),
  }),
])
export type XaiSessionUpdate = z.infer<typeof XaiSessionUpdateSchema>

type XaiSubagentSpawned = Extract<XaiSessionUpdate, { sessionUpdate: 'subagent_spawned' }>
type XaiSubagentFinished = Extract<XaiSessionUpdate, { sessionUpdate: 'subagent_finished' }>

const SubagentCompletedOutputSchema = z.object({
  type: z.literal('SubagentCompleted'),
  output: optId,
  subagent_id: optId,
  subagent_type: optId,
  tool_calls: optInt,
  duration_ms: optNum,
})

const TaskResultSchema = z.object({
  task_id: z.string(),
  command: optId,
  status: optId,
  duration_secs: optNum,
  output: optId,
})

const TaskOutputSchema = z.object({
  type: z.literal('TaskOutput'),
  Result: z.union([TaskResultSchema, z.array(TaskResultSchema)]),
})

/** The turn that started a sub-agent; `plan`: that turn was only to plan. */
export type SpawningTurn = { turnId: string; plan: boolean }

type SubagentRun = {
  toolCallId: string
  spawnedIn: SpawningTurn
  childSessionId: string | undefined
  subagent: Subagent
  item: Item | undefined
  sentAt: number
  timer: ReturnType<typeof setTimeout> | undefined
}

const SUBAGENT_STATES = new Map<string, SubagentState>([
  ['completed', 'completed'],
  ['failed', 'failed'],
  ['error', 'failed'],
  ['cancelled', 'interrupted'],
  ['canceled', 'interrupted'],
  ['interrupted', 'interrupted'],
])

function shortSummary(text: string): string {
  const trimmed = text.trim()
  return trimmed.length <= SUMMARY_LIMIT ? trimmed : `${trimmed.slice(0, SUMMARY_LIMIT - 1)}…`
}

function isSpawnUpdate(update: SessionUpdate): boolean {
  return (
    update.title === 'spawn_subagent' ||
    asRecord(update.rawInput)?.['variant'] === 'Task' ||
    asRecord(asRecord(update._meta)?.['x.ai/tool'])?.['name'] === 'spawn_subagent'
  )
}

function textFromContent(content: SessionUpdate['content']): string | undefined {
  if (!Array.isArray(content)) return undefined
  return nonEmptyString(
    content.map((part) => (part.type === 'content' ? (part.content?.text ?? '') : '')).join(''),
  )
}

/**
 * Tracks Grok ACP subagents across parent tool calls, `_x.ai/session_notification`
 * lifecycle frames, and child session tool updates, keeping child transcript items
 * out of the parent chat while updating each spawn row's `subagent` progress snapshot.
 */
export class AcpSubagentTracker {
  readonly #emit: (event: DomainEvent) => void
  readonly #ended: (childSessionId: string) => void
  readonly #byToolCallId = new Map<string, SubagentRun>()
  readonly #byChildSession = new Map<string, SubagentRun>()
  /** Child session ids observed before a parent spawn call matched them. */
  readonly #orphanChildProgress = new Map<string, { toolUses: number; lastTool?: string }>()

  constructor(
    emit: (event: DomainEvent) => void,
    ended: (childSessionId: string) => void = () => {},
  ) {
    this.#emit = emit
    this.#ended = ended
  }

  /** Notes a parent `tool_call` / `tool_call_update` before or alongside emitting its item. */
  noteParentUpdate(update: SessionUpdate, turn: SpawningTurn): void {
    const toolCallId = update.toolCallId
    if (!toolCallId) return

    let run = this.#byToolCallId.get(toolCallId)
    if (run && update.sessionUpdate === 'tool_call' && run.subagent.state !== 'running') {
      run = undefined
    }
    const input = asRecord(update.rawInput)
    if (!run && isSpawnUpdate(update)) {
      const bg =
        input?.['background'] === true ||
        input?.['run_in_background'] === true ||
        (input?.['background'] === undefined && input?.['run_in_background'] === undefined)
      run = {
        toolCallId,
        spawnedIn: turn,
        childSessionId: undefined,
        subagent: { id: toolCallId, state: 'running', ...(bg ? { background: true } : {}) },
        item: undefined,
        sentAt: 0,
        timer: undefined,
      }
      this.#byToolCallId.set(toolCallId, run)
    }

    if (!run) {
      // Check `get_command_or_subagent_output` results for background subagents.
      if (update.status === 'completed' && update.rawOutput !== undefined) {
        this.#noteTaskOutput(update.rawOutput)
      }
      return
    }

    this.#fillMeta(
      run,
      nonEmptyString(input?.['subagent_type']),
      nonEmptyString(input?.['description']),
      input?.['run_in_background'] === false || input?.['background'] === false,
    )

    if (update.status === 'failed') {
      this.#finishRun(run, { state: 'failed', summary: textFromContent(update.content) }, false)
    } else if (update.status === 'completed') {
      const completed = SubagentCompletedOutputSchema.safeParse(update.rawOutput)
      if (completed.success) {
        const data = completed.data
        if (data.subagent_id) this.#bindChild(run, data.subagent_id)
        this.#finishRun(
          run,
          {
            state: 'completed',
            name: data.subagent_type,
            toolUses: data.tool_calls,
            durationMs: data.duration_ms,
            summary: data.output,
          },
          false,
        )
      } else {
        const raw = asRecord(update.rawOutput)
        const childId =
          raw?.['type'] === 'Text' && typeof raw['text'] === 'string'
            ? /^subagent_id:\s*(\S+)\s*$/m.exec(raw['text'])?.[1]
            : undefined
        if (childId) {
          this.#bindChild(run, childId)
          run.subagent = { ...run.subagent, background: true }
        }
      }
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
  onSpawned(data: XaiSubagentSpawned): { id: string; description: string } | undefined {
    const childId = data.child_session_id ?? data.subagent_id
    if (!childId) return
    const description = nonEmptyString(data.description)
    const name = nonEmptyString(data.subagent_type)
    let run = this.#byChildSession.get(childId)
    if (!run) {
      const candidates = [...this.#byToolCallId.values()].filter(
        (entry) => entry.childSessionId === undefined && entry.subagent.state === 'running',
      )
      run =
        (description &&
          (candidates.find(
            (entry) =>
              entry.subagent.description === description &&
              (!name || !entry.subagent.name || entry.subagent.name === name),
          ) ??
            candidates.find((entry) => entry.subagent.description === description))) ||
        candidates[0]
    }
    if (!run) return
    this.#bindChild(run, childId)
    if (this.#fillMeta(run, name, description) && run.item) this.#emitRun(run)
    if (!run.subagent.background) return
    return { id: childId, description: run.subagent.description ?? run.subagent.name ?? childId }
  }

  /** Handles `_x.ai/session_notification` `subagent_finished`. */
  onFinished(data: XaiSubagentFinished): string | undefined {
    const childId = data.child_session_id ?? data.subagent_id
    if (!childId) return undefined
    this.#orphanChildProgress.delete(childId)
    const run = this.#byChildSession.get(childId)
    if (!run) return childId
    this.#finishRun(
      run,
      {
        state: (data.status ? SUBAGENT_STATES.get(data.status) : undefined) ?? 'completed',
        toolUses: data.tool_calls,
        durationMs: data.duration_ms,
        summary: data.output,
      },
      true,
    )
    return childId
  }

  /** Routes a child session's `session/update` to progress counters without leaking into the parent stream. */
  onChildUpdate(childSessionId: string, update: SessionUpdate): void {
    if (update.sessionUpdate !== 'tool_call') return
    const lastTool =
      nonEmptyString(asRecord(asRecord(update._meta)?.['x.ai/tool'])?.['name']) ??
      nonEmptyString(update.title)
    const run = this.#byChildSession.get(childSessionId)
    if (!run) {
      const prior = this.#orphanChildProgress.get(childSessionId)
      const nextTool = lastTool ?? prior?.lastTool
      this.#orphanChildProgress.set(childSessionId, {
        toolUses: (prior?.toolUses ?? 0) + 1,
        ...(nextTool ? { lastTool: nextTool } : {}),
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

  /** The turn that started a sub-agent still running in the background. */
  runningChild(sessionId: string | undefined): SpawningTurn | undefined {
    const run = sessionId === undefined ? undefined : this.#byChildSession.get(sessionId)
    return run?.subagent.state === 'running' && run.subagent.background ? run.spawnedIn : undefined
  }

  /** The turns whose sub-agents still run. */
  turnsWithRunningChildren(): string[] {
    return [...this.#byToolCallId.values()].flatMap((run) =>
      run.subagent.state === 'running' ? [run.spawnedIn.turnId] : [],
    )
  }

  /** Returns currently running background subagent rows. */
  runningBackgroundAgents(): Array<{ id: string; description: string }> {
    return [...this.#byToolCallId.values()].flatMap((run) =>
      run.subagent.state === 'running' && run.subagent.background && run.childSessionId
        ? [
            {
              id: run.childSessionId,
              description: run.subagent.description ?? run.subagent.name ?? run.childSessionId,
            },
          ]
        : [],
    )
  }

  /** The process they work in goes while the chat goes on: each row says that it ended. */
  endAll(): void {
    for (const run of this.#byToolCallId.values())
      if (run.subagent.state === 'running') this.#finishRun(run, { state: 'interrupted' }, true)
  }

  /** Cancels pending progress timers and clears state when the session ends or is disposed. */
  dispose(): void {
    for (const run of this.#byToolCallId.values()) this.#cancelTimer(run)
    this.#byToolCallId.clear()
    this.#byChildSession.clear()
    this.#orphanChildProgress.clear()
  }

  #fillMeta(
    run: SubagentRun,
    name: string | undefined,
    description: string | undefined,
    clearBackground = false,
  ): boolean {
    // Grok names a helper by the sort of agent it is, and has no other name for it.
    if (name) run.subagent = { ...run.subagent, type: name }
    const addName = Boolean(name && !run.subagent.name)
    const addDesc = Boolean(description && !run.subagent.description)
    const dropBg = clearBackground && run.subagent.background !== undefined
    if (!addName && !addDesc && !dropBg) return false
    const next: Subagent = {
      ...run.subagent,
      ...(addName ? { name } : {}),
      ...(addDesc ? { description } : {}),
    }
    if (dropBg) delete next.background
    run.subagent = next
    return true
  }

  #finishRun(
    run: SubagentRun,
    patch: {
      state: SubagentState
      name?: string | undefined
      toolUses?: number | undefined
      durationMs?: number | undefined
      summary?: string | null | undefined
    },
    emitNow: boolean,
  ): void {
    const summary = patch.summary?.trim()
    run.subagent = {
      ...run.subagent,
      ...(!run.subagent.name && patch.name ? { name: patch.name } : {}),
      state: patch.state,
      ...(patch.toolUses !== undefined ? { toolUses: patch.toolUses } : {}),
      ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
      ...(summary ? { summary: shortSummary(summary) } : {}),
    }
    this.#cancelTimer(run)
    if (emitNow && run.item) this.#emitRun(run)
    if (run.childSessionId) this.#ended(run.childSessionId)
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
      const state = result.status ? SUBAGENT_STATES.get(result.status) : undefined
      if (!run || !state) continue
      this.#finishRun(
        run,
        {
          state,
          durationMs:
            result.duration_secs !== undefined
              ? Math.round(result.duration_secs * 1000)
              : undefined,
          summary: result.output,
        },
        true,
      )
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
