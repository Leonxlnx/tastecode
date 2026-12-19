import { z } from 'zod'
import { ApprovalModeSchema } from './domain.js'
import { AccountIdSchema, ProviderIdSchema } from './ids.js'

/**
 * Most runs one group holds. Every run is an agent process and a git
 * worktree of its own, which is what a laptop runs out of first.
 */
export const RUN_GROUP_MAX_RUNS = 8
/** Longest prompt a group gives its runs. */
export const RUN_GROUP_PROMPT_MAX = 100_000
/** Most changed file paths one run's result lists; `changedFileCount` says how many there are. */
export const RUN_GROUP_CHANGED_FILES_MAX = 500

/**
 * Where one run of a group stands, derived from its chat whenever it is read:
 * `starting` until its chat has taken the prompt, `working` while a turn runs
 * or waits in its queue, `needs_you` while an approval or a question waits for
 * the person, `done` once the turn ended, `failed` when the turn failed or the
 * run never got a chat, `stopped` once the person stopped it and it has not
 * been given a new turn since.
 */
export const RunGroupRunStateSchema = z.enum([
  'starting',
  'working',
  'needs_you',
  'done',
  'failed',
  'stopped',
])
export type RunGroupRunState = z.infer<typeof RunGroupRunStateSchema>

const RunSetup = z.object({
  provider: ProviderIdSchema,
  /** Which ACP agent or custom harness, when the provider runs several. */
  agent: z.string().min(1).optional(),
  /** Server-owned model connection, required only when `provider` is `api`. */
  connectionId: z.string().min(1).optional(),
  /** Absent means the provider's active account. */
  accountId: AccountIdSchema.optional(),
  model: z.string().min(1).optional(),
  effort: z.string().min(1).optional(),
  serviceTier: z.string().min(1).optional(),
})

/** The agent, account and model one run is asked to use. */
export const RunGroupRunSetupSchema = RunSetup.superRefine((run, context) => {
  if ((run.provider === 'api') !== Boolean(run.connectionId)) {
    context.addIssue({
      code: 'custom',
      path: ['connectionId'],
      message: 'connectionId is required only for api runs',
    })
  }
})
export type RunGroupRunSetup = z.infer<typeof RunGroupRunSetupSchema>

/** What one run left behind, read from git against the commit its checkout started from. */
export const RunGroupRunResultSchema = z.object({
  /** Commits on the run's branch since its start commit. */
  commits: z.number().int().nonnegative(),
  /** Files changed since the start commit: committed, uncommitted and untracked. */
  changedFiles: z.array(z.string()).max(RUN_GROUP_CHANGED_FILES_MAX),
  changedFileCount: z.number().int().nonnegative(),
  /** Whether its checkout holds work nobody committed. False once the checkout is gone. */
  uncommitted: z.boolean(),
})
export type RunGroupRunResult = z.infer<typeof RunGroupRunResultSchema>

export const RunGroupRunSchema = RunSetup.extend({
  /** Its place in the group, from 0, in the order the runs were asked for. */
  position: z.number().int().nonnegative(),
  /** The run's chat; absent when it never started. */
  threadId: z.string().min(1).optional(),
  state: RunGroupRunStateSchema,
  /** Why it could not start, or why its turn failed, in words to show. */
  error: z.string().min(1).optional(),
  /** The branch its private checkout works on. It outlives the checkout. */
  branch: z.string().min(1).optional(),
  /** The commit its checkout started from. */
  baseCommit: z
    .string()
    .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, 'expected a commit hash')
    .optional(),
  /** Its private checkout's folder, while it exists. */
  checkout: z.string().min(1).optional(),
  /**
   * True once its checkout was removed on request. The branch stays; the chat is
   * closed, as when any chat's checkout is discarded (its transcript is kept).
   */
  checkoutRemoved: z.boolean(),
  /** Absent when git could not be read or the run never started. */
  result: RunGroupRunResultSchema.optional(),
})
export type RunGroupRun = z.infer<typeof RunGroupRunSchema>

/** One prompt given to several runs at once, each in its own checkout on its own branch. */
export const RunGroupSchema = z.object({
  id: z.string().min(1),
  projectPath: z.string().min(1),
  /** The local branch every run started from; absent means where the project was. */
  baseRef: z.string().min(1).optional(),
  prompt: z.string().min(1),
  approval: ApprovalModeSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  /** The chat the prompt was typed in; a kept run's changes go to its folder. */
  sourceThreadId: z.string().min(1).optional(),
  /** The run the person kept, once they kept one. */
  keptThreadId: z.string().min(1).optional(),
  keptAt: z.number().int().nonnegative().optional(),
  runs: z.array(RunGroupRunSchema),
})
export type RunGroup = z.infer<typeof RunGroupSchema>
