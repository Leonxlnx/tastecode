import { z } from 'zod'
import { ApprovalModeSchema } from './domain.js'
import { AccountIdSchema, ProviderIdSchema } from './ids.js'

/**
 * Scheduled chats: a prompt the server sends on its own at a set time, each
 * run in a new chat of the schedule's project. Times are wall-clock times in
 * the time zone of the computer the server runs on, so "every day at 09:00"
 * stays at 09:00 across a daylight-saving change.
 */

/** `HH:MM`, 24-hour, in the server computer's time zone. */
export const ScheduleTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected a time as HH:MM')

/** `YYYY-MM-DD`, a calendar date in the server computer's time zone. */
export const ScheduleDateSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'expected a date as YYYY-MM-DD')

/** 0 is Sunday through 6 Saturday, as `Date.getDay()` counts them. */
export const ScheduleWeekdaySchema = z.number().int().min(0).max(6)

export const ScheduleRuleSchema = z.discriminatedUnion('kind', [
  /** Once, at a date and time. */
  z.object({ kind: z.literal('once'), date: ScheduleDateSchema, time: ScheduleTimeSchema }),
  /** Every day at a time. */
  z.object({ kind: z.literal('daily'), time: ScheduleTimeSchema }),
  /** On the chosen weekdays at a time. */
  z.object({
    kind: z.literal('weekdays'),
    days: z
      .array(ScheduleWeekdaySchema)
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, 'weekdays repeat'),
    time: ScheduleTimeSchema,
  }),
  /**
   * Whenever another program calls the schedule's own address on this computer
   * (`schedules.webhook`). What it sends goes to the run as data.
   */
  z.object({ kind: z.literal('webhook') }),
])
export type ScheduleRule = z.infer<typeof ScheduleRuleSchema>

/** Steps after the first prompt; with it, a run has at most ten. */
export const SCHEDULE_STEPS_MAX = 9

/**
 * What a run does after the step before it ended well. Without a `provider` it
 * is the next message of the run's chat. With one it runs in a new chat on that
 * agent, which gets what the steps before it answered.
 */
export const ScheduleStepSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(1).max(20_000),
    /** The run stops before this step until the person says to go on. */
    ask: z.literal(true).optional(),
    provider: ProviderIdSchema.optional(),
    agent: z.string().min(1).max(200).optional(),
    connectionId: z.string().min(1).max(200).optional(),
    model: z.string().min(1).max(200).optional(),
    effort: z.string().min(1).max(80).optional(),
  })
  .superRefine((step, context) => {
    if ((step.provider === 'api') !== Boolean(step.connectionId)) {
      context.addIssue({
        code: 'custom',
        path: ['connectionId'],
        message: 'connectionId is required only for api steps',
      })
    }
    if (step.provider === undefined && (step.agent || step.model || step.effort)) {
      context.addIssue({
        code: 'custom',
        path: ['provider'],
        message: 'an agent, model or effort of its own needs a provider',
      })
    }
  })
export type ScheduleStep = z.infer<typeof ScheduleStepSchema>

const ScheduleSetupFields = z.object({
  /** The project the runs start in: a path `projects.list` names. */
  projectPath: z.string().min(1).max(4096),
  /** Names the schedule in the list and, with the date, each run's chat. */
  name: z.string().trim().min(1).max(120),
  /** Sent as the first message of every run's chat. */
  prompt: z.string().trim().min(1).max(20_000),
  provider: ProviderIdSchema,
  /** Which ACP agent or custom harness, when the provider runs several. */
  agent: z.string().min(1).max(200).optional(),
  /** The server-owned model connection, required only when `provider` is `api`. */
  connectionId: z.string().min(1).max(200).optional(),
  /** The provider account the runs use. Absent means the provider's active account. */
  accountId: AccountIdSchema.optional(),
  model: z.string().min(1).max(200).optional(),
  effort: z.string().min(1).max(80).optional(),
  serviceTier: z.string().min(1).max(80).optional(),
  /** The access level every run starts with. Nobody is there to widen it. */
  approval: ApprovalModeSchema,
  rule: ScheduleRuleSchema,
  /** What the run does after `prompt`, in order; absent for a run of one prompt. */
  steps: z.array(ScheduleStepSchema).min(1).max(SCHEDULE_STEPS_MAX).optional(),
})

function connectionMatchesProvider(
  setup: { provider: string; connectionId?: string | undefined },
  context: z.RefinementCtx,
): void {
  if ((setup.provider === 'api') !== Boolean(setup.connectionId)) {
    context.addIssue({
      code: 'custom',
      path: ['connectionId'],
      message: 'connectionId is required only for api schedules',
    })
  }
}

/** What a person chooses when making or changing a schedule. */
export const ScheduleSetupSchema = ScheduleSetupFields.superRefine(connectionMatchesProvider)
export type ScheduleSetup = z.infer<typeof ScheduleSetupSchema>

/**
 * Why a due run did not start a chat. `late`: it was due while the app was
 * closed and is now too late to run. `limit`: the account is at a plan limit.
 * `folderMissing`: the project's folder is gone. `running`: the previous run's
 * chat still has a turn going. `error`: the chat could not start.
 */
export const ScheduleSkipReasonSchema = z.enum([
  'late',
  'limit',
  'folderMissing',
  'running',
  'error',
])
export type ScheduleSkipReason = z.infer<typeof ScheduleSkipReasonSchema>

/** What happened the last time a schedule was due or was run by hand. */
export const ScheduleRunSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('started'),
    /** When it was due (or when it was run by hand), Unix milliseconds. */
    dueAt: z.number().int().nonnegative(),
    /** When the server started it, Unix milliseconds. */
    at: z.number().int().nonnegative(),
    threadId: z.string().min(1),
    manual: z.literal(true).optional(),
    /**
     * What it started has ended: anything its chat does since is not the schedule's. Absent
     * while it goes on, and from servers that predate it.
     */
    over: z.literal(true).optional(),
  }),
  z.object({
    outcome: z.literal('skipped'),
    dueAt: z.number().int().nonnegative(),
    at: z.number().int().nonnegative(),
    reason: ScheduleSkipReasonSchema,
    /** A short, user-readable detail, such as the error that stopped it. */
    detail: z.string().min(1).max(300).optional(),
    manual: z.literal(true).optional(),
  }),
])
export type ScheduleRun = z.infer<typeof ScheduleRunSchema>

/**
 * Where a run with steps stands, while it is not over. `running`: the step's
 * chat works. `asking`: the step waits for the person's go-ahead. `stopped`: the
 * step did not end well, or the app closed during it; `detail` says which.
 */
export const ScheduleProgressSchema = z.object({
  /** The step it is at, from 1; 1 is the schedule's own prompt. */
  step: z.number().int().min(1),
  /** How many steps the run has. */
  of: z.number().int().min(2),
  state: z.enum(['running', 'asking', 'stopped']),
  /** The chat of the step, or of the one before it while the step has not started. */
  threadId: z.string().min(1),
  detail: z.string().min(1).max(300).optional(),
})
export type ScheduleProgress = z.infer<typeof ScheduleProgressSchema>

export const ScheduleSchema = ScheduleSetupFields.extend({
  id: z.string().min(1).max(64),
  paused: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  /**
   * When it next runs, Unix milliseconds. Absent while paused, for a one-time
   * schedule that has had its turn, and for one a webhook starts.
   */
  nextRunAt: z.number().int().nonnegative().optional(),
  lastRun: ScheduleRunSchema.optional(),
  /** The run with steps that is not over yet. */
  progress: ScheduleProgressSchema.optional(),
}).superRefine(connectionMatchesProvider)
export type Schedule = z.infer<typeof ScheduleSchema>
