import { z } from 'zod'
import { AccountIdSchema, DEFAULT_ACCOUNT_ID, ProviderIdSchema } from './ids.js'
import { RememberedSchema } from './memories.js'
import { PRODUCT_NAME } from './product.js'

/**
 * The provider-agnostic model every adapter translates into.
 *
 * Thread -> Turn -> Item, borrowed from Codex's app-server because it is the
 * best-designed of the available models and maps straight onto the UI. Nothing
 * engine-specific may leak past an adapter.
 */

export {
  AccountIdSchema,
  DEFAULT_ACCOUNT_ID,
  ProviderIdSchema,
  type AccountId,
  type ProviderId,
} from './ids.js'

/**
 * Every distinct thing an agent produces inside a turn. The UI renders each of
 * these differently — that is the whole point of not collapsing them to text.
 */
export const ItemTypeSchema = z.enum([
  'message',
  'reasoning',
  'command',
  'file_change',
  'tool_call',
  'plan',
  'error',
  /** An event an adapter did not recognise. Rendered as raw text, never dropped. */
  'unknown',
  /**
   * A line TasteCode adds to the conversation between turns, such as the chat
   * moving to another provider. Adapters never produce it; it belongs to no turn.
   */
  'notice',
])
export type ItemType = z.infer<typeof ItemTypeSchema>

export const ItemStatusSchema = z.enum(['started', 'completed', 'failed'])
export type ItemStatus = z.infer<typeof ItemStatusSchema>

export const AssistantPhaseSchema = z.enum(['commentary', 'final_answer'])
export type AssistantPhase = z.infer<typeof AssistantPhaseSchema>

export const SubagentStateSchema = z.enum(['running', 'completed', 'failed', 'interrupted'])
export type SubagentState = z.infer<typeof SubagentStateSchema>

/** How one agent of a workflow stands. `queued`: it waits for room, or for the ones before it. */
export const WorkflowAgentStateSchema = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
  'interrupted',
])
export type WorkflowAgentState = z.infer<typeof WorkflowAgentStateSchema>

/** The most agents of a workflow a snapshot names; the counts of `Workflow` go on past it. */
export const WORKFLOW_AGENTS_MAX = 200
/** The most of a workflow agent's task and result a snapshot carries, in characters. */
export const WORKFLOW_AGENT_TEXT_MAX = 600

/** One agent of a workflow, as far as its engine tells of it. Absent is what nobody said. */
export const WorkflowAgentSchema = z.object({
  /** Its identity in the workflow, stable across updates. */
  id: z.string().min(1).max(200),
  /** What the workflow calls it. */
  label: z.string().min(1).max(200).optional(),
  /** Its phase: the place in `Workflow.phases`, from 0. */
  phase: z.number().int().nonnegative().optional(),
  state: WorkflowAgentStateSchema,
  /** The sort of agent it is, in its engine's words ("Explore"). */
  type: z.string().min(1).max(200).optional(),
  /** The model it runs on, as the provider names it. */
  model: z.string().min(1).max(200).optional(),
  effort: z.string().min(1).max(60).optional(),
  startedAt: z.number().nonnegative().optional(),
  /** How long it worked, once it is over. */
  durationMs: z.number().nonnegative().optional(),
  toolUses: z.number().int().nonnegative().optional(),
  tokens: z.number().int().nonnegative().optional(),
  /** What it does now, else the last tool it called. */
  doing: z.string().min(1).max(300).optional(),
  /** What it was asked, or the start of it. */
  task: z.string().max(WORKFLOW_AGENT_TEXT_MAX).optional(),
  /** What it found, or why it failed; or the start of that. */
  summary: z.string().max(WORKFLOW_AGENT_TEXT_MAX).optional(),
  /** Its saved conversation (`thread.subagentTranscript` with `agentId`). */
  transcriptId: z.string().min(1).max(200).optional(),
})
export type WorkflowAgent = z.infer<typeof WorkflowAgentSchema>

/** A script that starts agents of its own, in phases. */
export const WorkflowSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  phases: z.array(z.string().max(200)).max(60).optional(),
  /** Its agents, in the order it named them. */
  agents: z.array(WorkflowAgentSchema).max(WORKFLOW_AGENTS_MAX).optional(),
  /** How many it started so far, how many of them are over, and how many of those failed. */
  total: z.number().int().nonnegative().optional(),
  ended: z.number().int().nonnegative().optional(),
  failed: z.number().int().nonnegative().optional(),
})
export type Workflow = z.infer<typeof WorkflowSchema>

/**
 * A helper agent the main agent started for part of the turn. Its own steps
 * stay out of the transcript; adapters fold them into these counters and send
 * the whole snapshot again on the spawning `tool_call` item when it changes.
 */
export const SubagentSchema = z.object({
  /** The provider's identity for this run, stable across updates. */
  id: z.string().min(1),
  /** The agent type or nickname the provider reports, such as "Explore". */
  name: z.string().min(1).optional(),
  /**
   * The sort of agent it was started as, in its engine's words ("Explore", "code-reviewer").
   * `name` can be the same, or a name given to this one agent.
   */
  type: z.string().min(1).optional(),
  /** What the main agent asked it to do, in the main agent's words. */
  description: z.string().optional(),
  /** Can still be `running` after the spawning call completed, for a background agent. */
  state: SubagentStateSchema,
  /** The main agent continued without waiting for the result. */
  background: z.boolean().optional(),
  /** Tool calls the subagent has made so far. */
  toolUses: z.number().int().nonnegative().optional(),
  /** Tokens the subagent has used so far, as the provider counts them. */
  tokens: z.number().int().nonnegative().optional(),
  /** How long it worked: without the time it rested before it was given more to do. */
  durationMs: z.number().nonnegative().optional(),
  /** When it ended, where that is known; absent while it runs. */
  endedAt: z.number().nonnegative().optional(),
  /** Name of the newest tool the subagent called. */
  lastTool: z.string().min(1).optional(),
  /** The provider's short account of progress or of the result. */
  summary: z.string().optional(),
  /** Provider-owned reference for reading a native sub-agent's saved conversation. */
  transcriptId: z.string().min(1).optional(),
  /**
   * The hidden TasteCode chat this sub-agent runs in, when TasteCode started it
   * on a provider of its own choosing. Its transcript is read with
   * `thread.history` and followed on `subagent.event`. Absent for a sub-agent
   * the engine runs itself; an optional transcriptId names its provider-owned history.
   */
  threadId: z.string().min(1).optional(),
  /** Where a TasteCode sub-agent runs, when that differs from its parent. */
  provider: ProviderIdSchema.optional(),
  /** The ACP agent or custom harness, when the provider runs several. */
  agent: z.string().min(1).optional(),
  /** The model it runs on, as the provider names it. */
  model: z.string().min(1).optional(),
  /** How hard that model thinks for it, as the provider names it. */
  effort: z.string().min(1).optional(),
  /** It is a workflow: one row for all the agents its script starts. */
  workflow: WorkflowSchema.optional(),
  /**
   * The provider account a TasteCode sub-agent runs as, which can differ from
   * its parent's (see `SubagentSettings.accounts`). Absent means the default
   * account, and on snapshots from servers that did not record it.
   */
  accountId: AccountIdSchema.optional(),
  /** It waits for the user: an approval, or an answer to a question. */
  attention: z.enum(['approval', 'input']).optional(),
  /**
   * Set beside `attention` when it does not ask itself, but a sub-agent it started, however far
   * below: the hidden TasteCode chat that asks. The user answers there, not in `threadId`.
   */
  askingThreadId: z.string().min(1).optional(),
  /**
   * The user, not the chat's agent, started it to look over the changes of the finished
   * turn its row names (`thread.checkTurn`). It is held to reading, and the chat's agent
   * hears of it only when the user sends its result on.
   */
  check: z.literal(true).optional(),
  /**
   * The files a finished check changed all the same, as its engine reports them. Not every
   * engine can be kept from what the user's own rules allow it unasked.
   */
  changedFiles: z.array(z.string().min(1)).optional(),
  /** Its start waits: other sub-agents take the room, or its account was rate-limited. */
  queued: z.literal(true).optional(),
  /**
   * The branch its work is on, for a sub-agent TasteCode started in a checkout of its own.
   * Absent for one that works in its chat's checkout.
   */
  branch: z.string().min(1).optional(),
})
export type Subagent = z.infer<typeof SubagentSchema>

/**
 * Which of a provider's accounts a sub-agent TasteCode starts runs as, when
 * the provider has several. `same`: the chat's own account, or on another
 * provider that provider's active account. `spread`: the server picks. It
 * keeps the chat's account unless that account is close to a limit or several
 * sub-agents run at once, never picks an account that is at or nearly at a
 * limit or signed out, and keeps a sub-agent that needs a project MCP sign-in
 * on the chat's account. Moving work between accounts by itself can go against
 * a provider's terms, so `spread` holds only once the user chose it. A
 * sub-agent the engine runs itself always runs where its chat runs.
 */
export const SubagentAccountsSchema = z.enum(['same', 'spread'])
export type SubagentAccounts = z.infer<typeof SubagentAccountsSchema>

/**
 * Where a chat's agent may start sub-agents. `otherProviders`: on providers
 * other than the chat's own, on until the user switches it off; once off, only a
 * sub-agent on another provider that the user's own prompt asks for may start.
 * The server always says it, also while the user has not chosen (then `true`).
 * Absent means the answer of an older server without a choice, where it was
 * off. `accounts`: see
 * `SubagentAccountsSchema`; absent counts as `same`. `continueAfterRestart`:
 * sub-agents that worked when the app closed go on at its next start; absent
 * counts as on.
 */
export const SubagentSettingsSchema = z.object({
  otherProviders: z.boolean().optional(),
  accounts: SubagentAccountsSchema.optional(),
  continueAfterRestart: z.boolean().optional(),
})
export type SubagentSettings = z.infer<typeof SubagentSettingsSchema>

/**
 * The notes the app adds to what a chat's agent is told when its session
 * starts. `replyFirst`: the agent first answers in a sentence or two what it
 * understood and what it will do, then works; on unless the user turned it off.
 * A change applies to sessions that start after it.
 */
export const AgentNoteSettingsSchema = z.object({
  replyFirst: z.boolean(),
})
export type AgentNoteSettings = z.infer<typeof AgentNoteSettingsSchema>

/**
 * The chat moved to another provider, agent or account; the turns after it run
 * there. The conversation before it went along as context.
 */
export const ProviderNoticeSchema = z.object({
  kind: z.literal('provider'),
  provider: ProviderIdSchema,
  /** The ACP agent or custom harness, when the provider runs several. */
  agent: z.string().min(1).optional(),
  /** The account the chat now runs as. Absent means the default account. */
  accountId: z.string().min(1).optional(),
  /** The model chosen for the first turn there, as the provider names it. */
  model: z.string().min(1).optional(),
  /**
   * Why the chat changed session without the user moving it. `session_missing`: the provider
   * could not reopen its saved conversation (another account's folder, a moved or deleted
   * file), so the chat continues in a new session of the same provider, with the conversation
   * so far as context.
   */
  reason: z.literal('session_missing').optional(),
  /** The chat kept its agent and changed only the account it runs as. */
  accountOnly: z.literal(true).optional(),
})
export type ProviderNotice = z.infer<typeof ProviderNoticeSchema>

export const NoticeSchema = z.discriminatedUnion('kind', [ProviderNoticeSchema])
export type Notice = z.infer<typeof NoticeSchema>

export const ItemSchema = z.object({
  /**
   * Stable identity for exactly one started -> deltas -> completed lifecycle.
   * Producers must not reuse it; per-event validation cannot enforce uniqueness across a log.
   */
  id: z.string(),
  turnId: z.string(),
  type: ItemTypeSchema,
  status: ItemStatusSchema,
  /** Present on `message`. */
  role: z.enum(['user', 'assistant']).optional(),
  /** Present when a provider reliably classifies an assistant message; absent means unknown. */
  phase: AssistantPhaseSchema.optional(),
  /** Accumulated text. Deltas append here. */
  text: z.string().optional(),
  /** Absolute paths attached to a user message. The renderer only previews images. */
  attachments: z.array(z.string()).optional(),
  /** Present on `command`: the command line and its exit code once finished. */
  command: z.string().optional(),
  exitCode: z.number().optional(),
  /** Present on `command`: the absolute folder it ran in, where the engine says it. */
  cwd: z.string().optional(),
  /** How long a command ran. Shown because a slow step is worth noticing. */
  durationMs: z.number().optional(),
  /** The time a command gets before its agent gives up on it, where the agent sets one. */
  timeoutMs: z.number().positive().optional(),
  /**
   * Present on `command`: the agent went on without waiting for its end. It runs beside the
   * agent's shell, so a `cd` in it does not move that one.
   */
  background: z.boolean().optional(),
  /** Present on `command`: what the agent runs it for, in its own few words, where it says so. */
  purpose: z.string().optional(),
  /** Present on `file_change`. */
  path: z.string().optional(),
  linesAdded: z.number().optional(),
  linesRemoved: z.number().optional(),
  /**
   * Present on a `tool_call` that started a subagent. Absent on engines that
   * only report subagents as plain tool calls.
   */
  subagent: SubagentSchema.optional(),
  /** Present on `notice`: what happened, for the renderer to word and mark. */
  notice: NoticeSchema.optional(),
  /** Present on a `notice` that says what was kept in memory: with it, that can be undone there. */
  memory: RememberedSchema.optional(),
  /**
   * Set on a step that `thread.history` sends shortened: the named fields hold their first
   * and last part, and these are their whole lengths in characters. `thread.item` reads the
   * step whole. Never stored, and never set on a live event.
   */
  shortened: z
    .object({
      text: z.number().int().positive().optional(),
      command: z.number().int().positive().optional(),
      /** Of `subagent.description` and `subagent.summary`. */
      description: z.number().int().positive().optional(),
      summary: z.number().int().positive().optional(),
    })
    .optional(),
  createdAt: z.number(),
})
export type Item = z.infer<typeof ItemSchema>

/** One file of a change, with how many lines went in and out. */
export const ChangedFileSchema = z.object({
  path: z.string(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  created: z.literal(true).optional(),
})
export type ChangedFile = z.infer<typeof ChangedFileSchema>

/**
 * How an engine runs a turn that plans before anything is built. `native`: the engine's own
 * plan mode keeps the agent from changing files, and the agent hands its plan back as such
 * (a `plan` item). `instructed`: the engine has no plan mode; the turn runs read-only and the
 * agent is told to only plan, so its plan is its last message, not marked by the engine.
 */
export const PlanModeSchema = z.enum(['native', 'instructed'])
export type PlanMode = z.infer<typeof PlanModeSchema>

export const TurnSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  status: z.enum(['running', 'completed', 'interrupted', 'failed']),
  createdAt: z.number(),
  /**
   * The turn only planned (`thread.sendTurn` with `plan`), and how its engine ran it. Set by
   * the server, not by adapters. Absent: an ordinary turn.
   */
  plan: PlanModeSchema.optional(),
})
export type Turn = z.infer<typeof TurnSchema>

export const ThreadSchema = z
  .object({
    id: z.string(),
    provider: ProviderIdSchema,
    /** Selects a server-owned model connection for the Harness API runtime. */
    connectionId: z.string().min(1).optional(),
    /**
     * The provider account this chat is pinned to; its sessions live in that
     * account's folder. Absent means the default account.
     */
    accountId: AccountIdSchema.optional(),
    /** Absolute path to the workspace this thread operates on. */
    workspacePath: z.string(),
    title: z.string().optional(),
    createdAt: z.number(),
  })
  .superRefine((thread, context) => {
    if ((thread.provider === 'api') !== Boolean(thread.connectionId)) {
      context.addIssue({
        code: 'custom',
        path: ['connectionId'],
        message: 'connectionId is required only for api threads',
      })
    }
  })
export type Thread = z.infer<typeof ThreadSchema>

/**
 * The agent asking permission before it does something.
 *
 * This is the highest-privilege moment in the app: answering yes authorises
 * arbitrary execution or a write to disk. Everything about how it is shown and
 * answered is deliberate.
 */
export const ApprovalRequestSchema = z.object({
  id: z.string(),
  kind: z.enum(['command', 'file_change', 'permissions']),
  /** Why the agent says it needs this. Shown verbatim; it is their words. */
  reason: z.string().optional(),
  /** Present on `command`. */
  command: z.string().optional(),
  cwd: z.string().optional(),
  /** Present on `file_change` and `permissions`. */
  path: z.string().optional(),
  createdAt: z.number(),
})
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>

export const ApprovalDecisionSchema = z.enum(['approve', 'approve-session', 'deny', 'abort'])
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>

export const ApprovalReviewSchema = z.object({
  id: z.string(),
  turnId: z.string(),
  status: z.enum(['in_progress', 'approved', 'denied', 'timed_out', 'aborted']),
  /** A provider-neutral description of the access being reviewed. */
  description: z.string(),
  rationale: z.string().optional(),
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  startedAt: z.number(),
  completedAt: z.number().optional(),
})
export type ApprovalReview = z.infer<typeof ApprovalReviewSchema>

export const UserInputOptionSchema = z.object({
  label: z.string().min(1),
  description: z.string().min(1),
})
export type UserInputOption = z.infer<typeof UserInputOptionSchema>

export const UserInputQuestionSchema = z.object({
  id: z.string().min(1),
  header: z.string().min(1),
  question: z.string().min(1),
  allowOther: z.boolean(),
  secret: z.boolean(),
  options: z.array(UserInputOptionSchema).nullable(),
  /** The user may pick more than one option. Absent means a single choice. */
  multiSelect: z.boolean().optional(),
})
export type UserInputQuestion = z.infer<typeof UserInputQuestionSchema>

/** A provider-neutral question set that blocks the current agent turn. */
export const UserInputRequestSchema = z.object({
  id: z.string().min(1),
  turnId: z.string().min(1),
  questions: z.array(UserInputQuestionSchema).min(1),
  autoResolutionMs: z.number().int().min(60_000).max(240_000).nullable(),
  createdAt: z.number(),
})
export type UserInputRequest = z.infer<typeof UserInputRequestSchema>

/** A step in the agent's own plan for the current turn. */
export const PlanStepSchema = z.object({
  text: z.string(),
  status: z.enum(['pending', 'running', 'done']),
})
export type PlanStep = z.infer<typeof PlanStepSchema>

export const UsageSchema = z.object({
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  outputTokens: z.number(),
  reasoningTokens: z.number(),
  totalTokens: z.number(),
  /** Model that produced this usage, when the runtime can identify it. */
  model: z.string().min(1).optional(),
  /** True when the counters cover the whole session rather than one response. */
  cumulative: z.boolean().optional(),
  /** Whether cached input is already included in `inputTokens`. */
  inputIncludesCached: z.boolean().optional(),
  /** Actual cost reported by the provider. Absent when it would be an estimate. */
  costUsd: z.number().nonnegative().optional(),
  contextWindow: z.number().optional(),
})
export type Usage = z.infer<typeof UsageSchema>

/**
 * What an adapter emits. The server persists these to the event log and pushes
 * them to clients; adapters never talk to the UI directly.
 */
export const DomainEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('thread.started'), thread: ThreadSchema }),
  z.object({ type: z.literal('turn.started'), turn: TurnSchema }),
  z.object({ type: z.literal('item.started'), item: ItemSchema }),
  z.object({
    type: z.literal('item.delta'),
    turnId: z.string(),
    itemId: z.string(),
    textDelta: z.string(),
  }),
  z.object({ type: z.literal('item.completed'), item: ItemSchema }),
  z.object({
    type: z.literal('turn.completed'),
    turnId: z.string(),
    status: z.enum(['completed', 'interrupted', 'failed']),
    /** Server receipt time. Optional so histories written before this field still replay. */
    completedAt: z.number().optional(),
    /**
     * An interrupted turn the server ended because the user pressed Stop. Every step that
     * failed before it failed on its own: the server records nothing the agent sends after
     * the Stop. Absent on any other end, and in histories written before this field.
     */
    stoppedByUser: z.literal(true).optional(),
  }),
  z.object({ type: z.literal('thread.error'), threadId: z.string(), message: z.string() }),
  /** The agent's plan for this turn, replaced wholesale each time it changes. */
  z.object({
    type: z.literal('plan.updated'),
    turnId: z.string(),
    steps: z.array(PlanStepSchema),
  }),
  /** Token spend so far. Surfaced live rather than at the end of a turn. */
  z.object({ type: z.literal('usage.updated'), usage: UsageSchema }),
  /**
   * Everything this turn changed, as one unified diff. Kept separate from the
   * per-file items because "what did it do to my repo" is a different question
   * from "what did it do next", and the answer must not be assembled by hand.
   */
  z.object({
    type: z.literal('diff.updated'),
    turnId: z.string(),
    diff: z.string(),
    /**
     * Set when `thread.history` sends the diff shortened to its first and last part: the
     * whole length in characters, and every file of the whole diff. `thread.turnDiff` reads
     * it whole. Never stored, and never set on a live event.
     */
    shortened: z
      .object({ diff: z.number().int().positive(), files: z.array(ChangedFileSchema) })
      .optional(),
  }),
  z.object({ type: z.literal('approval.requested'), request: ApprovalRequestSchema }),
  /** Resolved — by the user, or because the turn ended without an answer. */
  z.object({
    type: z.literal('approval.resolved'),
    id: z.string(),
    /**
     * Server receipt time: what was asked about runs from here on, not from when it was asked.
     * Optional so histories written before this field still replay.
     */
    resolvedAt: z.number().optional(),
    /**
     * Set when nobody answered the card: the person moved the chat to an access mode that
     * would not have asked, and the app allowed the waiting request for them. Absent for
     * every other way a request ends.
     */
    by: z.literal('mode').optional(),
    /**
     * With `by`: the access mode that answered, so the card can name it (ApprovalMode's
     * values; ApprovalModeSchema is declared further down this file).
     */
    mode: z.enum(['ask', 'auto', 'auto-review', 'full']).optional(),
  }),
  z.object({ type: z.literal('user_input.requested'), request: UserInputRequestSchema }),
  z.object({
    type: z.literal('user_input.resolved'),
    id: z.string(),
    /**
     * Set when the app told the agent to decide for itself: `wait`, nobody had answered in the
     * time the chat gives a question; `off`, the person turned the chat's questions off while it
     * was open. Absent for every other way a question ends.
     */
    by: z.enum(['wait', 'off']).optional(),
    /** With `wait`: how many minutes it had stood unanswered. */
    waitedMinutes: z.number().int().positive().optional(),
  }),
  z.object({ type: z.literal('approval.review.started'), review: ApprovalReviewSchema }),
  z.object({ type: z.literal('approval.review.completed'), review: ApprovalReviewSchema }),
])
export type DomainEvent = z.infer<typeof DomainEventSchema>

/**
 * How much of the session context the user may shape before a session starts.
 * Engines expose this very differently — a token budget, a percentage, a model
 * variant — so each adapter declares what it can honour and translates the
 * shared settings itself.
 */
export const ContextControlSchema = z.object({
  /** Window sizes in tokens the engine accepts. The first is its own default. */
  windows: z.array(z.number().int().positive()).min(1),
  /** The point where the engine compacts on its own can be moved. */
  compaction: z.boolean(),
  /** Automatic compaction can be switched off entirely. */
  compactionOff: z.boolean(),
  /** Where the engine compacts when left alone, as a percent of its default window. */
  defaultCompactAt: z.number().int().min(1).max(100).optional(),
  /** The latest compaction point the engine honours. A later one would have no effect. */
  latestCompactAt: z.number().int().min(10).max(99).optional(),
})
export type ContextControl = z.infer<typeof ContextControlSchema>

/**
 * One way TasteCode can run an engine, such as through its vendor's SDK or
 * straight through its own CLI. An engine declares these only when each one
 * offers everything its capabilities say, so a choice changes how the engine
 * is started and never what a chat can do.
 */
export const ProviderRuntimeOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
})
export type ProviderRuntimeOption = z.infer<typeof ProviderRuntimeOptionSchema>

/**
 * What an engine can actually do. The UI reads this and hides what is
 * unavailable rather than showing a button that fails — capability negotiation
 * is the difference between a wrapper that feels solid and one that lies.
 */
export const CapabilitiesSchema = z.object({
  steer: z.boolean(),
  fork: z.boolean(),
  interrupt: z.boolean(),
  reasoningItems: z.boolean(),
  approvals: z.boolean(),
  /**
   * False when Ask first cannot run: the engine has no way to ask before an
   * action and fails instead. Absent means Ask first works.
   */
  askFirst: z.boolean().optional(),
  /**
   * The engine's own CLI has a limit-reset dialog, opened by running it with
   * these arguments (Claude Code's `/limit-reset`). The app only opens that
   * dialog for the person, in a terminal; the person reads and confirms there,
   * and the app types nothing into it. Absent: the engine offers none.
   */
  limitResetCommand: z
    .object({ args: z.array(z.string().min(1).max(40)).min(1).max(4) })
    .optional(),
  /** Can pause a turn for structured questions and resume it with the user's answers. */
  userInput: z.boolean().optional(),
  /** Can route elevated approval requests through an automatic risk reviewer. */
  autoReview: z.boolean().optional(),
  /** The model receives attached images as pixels in the prompt itself. */
  images: z.boolean(),
  /**
   * Attached images can be handed to the agent as saved files it opens with
   * its own tools. Unlike `images`, nothing guarantees the model sees the
   * pixels, so features that depend on vision read `images` only.
   */
  imageFiles: z.boolean().optional(),
  /** Absent when the engine decides its context on its own. */
  context: ContextControlSchema.optional(),
  /**
   * How the engine reports subagents on their spawning tool call. `summary`:
   * identity and the final state only. `progress`: also live counters while
   * one runs. Absent: subagents appear only as plain tool calls.
   */
  subagents: z.enum(['summary', 'progress']).optional(),
  /** Can read a native sub-agent's saved conversation without starting a session. */
  subagentTranscript: z.boolean().optional(),
  /** Can end one of its own sub-agents while its chat goes on (`thread.stopSubagent`). */
  subagentStop: z.boolean().optional(),
  /**
   * The engine runs signed in as any of several accounts, each with its own
   * config folder, so a user can add accounts beyond the default one.
   */
  multipleAccounts: z.boolean().optional(),
  /** The ways the engine can be run, its default first. Absent: one way, nothing to choose. */
  runtimes: z.array(ProviderRuntimeOptionSchema).min(1).optional(),
  /**
   * Can run a turn that explores and writes a plan but changes no files (`thread.sendTurn`
   * with `plan`), and how (see `PlanModeSchema`). Absent: it cannot.
   */
  plan: PlanModeSchema.optional(),
})
export type Capabilities = z.infer<typeof CapabilitiesSchema>

/**
 * A model the user can pick, as reported by the provider itself. We never keep
 * a hardcoded list — vendors ship new models constantly and a stale dropdown is
 * worse than no dropdown.
 */
export const ModelSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean(),
  /** e.g. low / medium / high. Empty when the model has no effort setting. */
  reasoningEfforts: z.array(z.string()),
  defaultReasoningEffort: z.string().optional(),
  /** Provider-advertised routing tiers, such as Codex's priority/Fast tier. */
  serviceTiers: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string(),
      }),
    )
    .default([]),
  defaultServiceTier: z.string().nullable().optional(),
  /**
   * Whether this model, or the agent serving it, receives attached images as
   * pixels. Absent: the engine's `images` capability decides.
   */
  images: z.boolean().optional(),
  /**
   * Whether this model hears a voice message (voice-message.ts): the adapter hands it the
   * recording itself. Absent or false: a recording reaches it only as a file.
   */
  audio: z.boolean().optional(),
  /**
   * Display name of the model's creator, such as "DeepSeek" or "Anthropic".
   * Groups rows inside one source; a routing provider is not a lab.
   */
  lab: z.string().min(1).max(80).optional(),
  /**
   * Lineage key, unique within one source, such as "gpt-terra" or
   * "deepseek-flash". Generations of one family replace each other.
   */
  family: z.string().min(1).max(120).optional(),
  /** Dotted numeric version inside the family, compared part by part ("6.1" > "6"). */
  generation: z
    .string()
    .max(32)
    .regex(/^\d+(?:\.\d+)*$/, 'expected a dotted numeric version')
    .optional(),
  /** Release date as an ISO calendar date (YYYY-MM-DD). */
  released: z.iso.date().optional(),
  /**
   * The maker's public API list price in USD per million tokens, filled in by the server where it
   * knows one. For telling models apart: a chat on a plan is not billed by it.
   */
  price: z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() }).optional(),
  /** Part of the source's curated set that is visible before the user picks. */
  recommended: z.boolean().optional(),
  /** Still listed by the source but superseded or retiring; starts hidden. */
  deprecated: z.boolean().optional(),
})
export type Model = z.infer<typeof ModelSchema>

/**
 * The small model TasteCode uses for short product-owned writing such as thread
 * titles and commit-message drafts. Source identity stays explicit because
 * model ids are not globally unique and API connections have their own bill.
 */
export const BackgroundModelTargetSchema = z
  .object({
    provider: ProviderIdSchema,
    connectionId: z.string().min(1).optional(),
    agent: z.string().min(1).optional(),
    model: z.string().min(1),
    effort: z.string().min(1).optional(),
    serviceTier: z.string().min(1).optional(),
  })
  .superRefine((target, context) => {
    if ((target.provider === 'api') !== Boolean(target.connectionId)) {
      context.addIssue({
        code: 'custom',
        path: ['connectionId'],
        message: 'connectionId is required only for api background models',
      })
    }
    if (target.provider === 'api' && target.agent) {
      context.addIssue({
        code: 'custom',
        path: ['agent'],
        message: 'api background models cannot select an agent',
      })
    }
  })
export type BackgroundModelTarget = z.infer<typeof BackgroundModelTargetSchema>

export const BackgroundModelPreferenceSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('automatic') }),
  z.object({ mode: z.literal('manual'), target: BackgroundModelTargetSchema }),
])
export type BackgroundModelPreference = z.infer<typeof BackgroundModelPreferenceSchema>

export const BackgroundModelSourceSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  provider: ProviderIdSchema,
  connectionId: z.string().min(1).optional(),
  agent: z.string().min(1).optional(),
  models: z.array(ModelSchema),
})
export type BackgroundModelSource = z.infer<typeof BackgroundModelSourceSchema>

export const BackgroundModelSelectionSchema = BackgroundModelTargetSchema.extend({
  sourceName: z.string().min(1),
  automatic: z.boolean(),
})
export type BackgroundModelSelection = z.infer<typeof BackgroundModelSelectionSchema>

export const BackgroundModelSettingsSchema = z.object({
  preference: BackgroundModelPreferenceSchema,
  sources: z.array(BackgroundModelSourceSchema),
  resolved: BackgroundModelSelectionSchema.optional(),
})
export type BackgroundModelSettings = z.infer<typeof BackgroundModelSettingsSchema>

/**
 * How much the agent may do without asking. Mapped per adapter onto whatever
 * the engine calls it — this is the user-facing concept, and it is the single
 * most consequential setting in the app, so it is never hidden in a menu.
 */
export const ApprovalModeSchema = z.enum(['ask', 'auto', 'auto-review', 'full'])
export type ApprovalMode = z.infer<typeof ApprovalModeSchema>

/**
 * Context settings the server applies to every session it launches or resumes
 * with one provider. Absent fields leave the engine's own behaviour alone.
 */
export const ProviderContextSettingsSchema = z.object({
  /** Tokens the session may hold. Must be one of the provider's declared windows. */
  window: z.number().int().positive().optional(),
  /** Percent of the window at which the engine compacts on its own, or never. */
  compactAt: z.union([z.number().int().min(10).max(99), z.literal('off')]).optional(),
})
export type ProviderContextSettings = z.infer<typeof ProviderContextSettingsSchema>

/**
 * Who the user is signed in as with a given provider.
 *
 * We learn this by asking the provider's own binary. We never read its
 * credential files — see rules/security.md.
 */
export const AccountSchema = z.object({
  signedIn: z.boolean(),
  email: z.string().optional(),
  /** Vendor's own plan name: plus, pro, team, business, enterprise, api-key… */
  plan: z.string().optional(),
})
export type Account = z.infer<typeof AccountSchema>

/** An absolute folder path on Windows or POSIX, as the user picked it. */
const AbsoluteFolderSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) => !value.includes('\0') && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value),
    'expected an absolute folder path',
  )

/**
 * One sign-in a provider CLI can run as, kept apart by its own config folder.
 * Chats stay pinned to the account they started on. Nothing secret lives
 * here: the vendor CLI writes its own credentials into `home`, and TasteCode
 * never reads them (rules/security.md).
 */
export const ProviderAccountSchema = z
  .object({
    id: AccountIdSchema,
    provider: ProviderIdSchema,
    label: z.string().trim().min(1).max(80),
    /** The account's config folder. Absent for the default account, which uses the CLI's own. */
    home: AbsoluteFolderSchema.optional(),
    /**
     * TasteCode created `home` under its data folder. False for the default
     * account and for a folder the user brought, which TasteCode never deletes.
     */
    managed: z.boolean(),
    /** Last known identity from this account's own sign-in check. */
    email: z.string().min(1).optional(),
    plan: z.string().min(1).optional(),
    createdAt: z.number().int().nonnegative().optional(),
  })
  .superRefine((account, context) => {
    const isDefault = account.id === DEFAULT_ACCOUNT_ID
    if (isDefault === (account.home !== undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['home'],
        message: 'every account except the default one has its own folder',
      })
    }
    if (isDefault && account.managed) {
      context.addIssue({
        code: 'custom',
        path: ['managed'],
        message: `the default account uses the CLI folder, which ${PRODUCT_NAME} does not manage`,
      })
    }
  })
export type ProviderAccount = z.infer<typeof ProviderAccountSchema>

/** Where a new account keeps its config: a folder TasteCode creates, or one the user has. */
export const ProviderAccountHomeSchema = z.discriminatedUnion('kind', [
  /** A new folder under the TasteCode data folder, seeded with the default account's non-secret settings. */
  z.object({ kind: z.literal('managed') }),
  /**
   * A folder the user picked, such as one that already holds a second login.
   * Used as it is: nothing is copied into it and TasteCode never deletes it.
   */
  z.object({ kind: z.literal('existing'), path: AbsoluteFolderSchema }),
])
export type ProviderAccountHome = z.infer<typeof ProviderAccountHomeSchema>

/**
 * A config folder on this machine that a provider's CLI has used and that is
 * not an account here yet, such as a second `~/.claude_work` or
 * `~/.codex-personal` the user or another tool set up. Found from folder
 * names and dates alone: nothing inside it is read and no CLI runs in it.
 */
export const DetectedAccountHomeSchema = z.object({
  provider: ProviderIdSchema,
  home: AbsoluteFolderSchema,
  /** A name taken from the folder's own, free among the provider's accounts. */
  label: z.string().trim().min(1).max(80),
  /** When the CLI last wrote there, in epoch milliseconds. */
  lastUsed: z.number().int().nonnegative().optional(),
})
export type DetectedAccountHome = z.infer<typeof DetectedAccountHomeSchema>

/** Actionable setup information supplied by the provider adapter. */
export const ProviderSetupSchema = z.object({
  installUrl: z.url(),
  installCommand: z.string().optional(),
  /** `installCommand` as its maker's page writes it: to be read by a person, never run. */
  installLine: z.string().optional(),
  /** A program `installCommand` runs through that is not on this computer, by its own name: the
      command can't work until that is there. Absent: nothing is missing, or nobody looked. */
  installNeeds: z.string().optional(),
  /** `app` can authenticate in Harness; `provider` finishes setup in the provider's CLI. */
  login: z.enum(['app', 'provider']),
  /** Whether the provider CLI opens its own OAuth page during terminal sign-in. */
  loginOpensBrowser: z.boolean().optional(),
})
export type ProviderSetup = z.infer<typeof ProviderSetupSchema>

/**
 * A user-owned CLI that speaks one of the protocols Harness already knows.
 * `command` is an executable name on PATH or an absolute executable path;
 * fixed argv entries stay separate so paths and values containing spaces are
 * never re-parsed through a shell.
 */
export const CustomHarnessSchema = z.object({
  id: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(80),
  provider: z.enum([
    'codex',
    'claude-code',
    'grok',
    'cursor',
    'opencode',
    'antigravity',
    'pi',
    'acp',
  ]),
  command: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .refine((value) => !value.includes('\0'), 'command cannot contain a null byte'),
  args: z
    .array(
      z
        .string()
        .max(4096)
        .refine((value) => !value.includes('\0'), 'argument cannot contain a null byte'),
    )
    .max(64),
  /**
   * Optional launcher cwd. The active project remains available to wrappers
   * as HARNESS_WORKSPACE_PATH even when a mod has to boot from its own source
   * directory.
   */
  workingDirectory: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .refine((value) => !value.includes('\0'), 'working directory cannot contain a null byte')
    .optional(),
  /** Non-secret process settings such as an isolated state/config directory. */
  environment: z
    .record(
      z
        .string()
        .trim()
        .min(1)
        .max(128)
        .refine(
          (value) => !value.includes('=') && !value.includes('\0'),
          'invalid environment key',
        ),
      z
        .string()
        .max(8192)
        .refine((value) => !value.includes('\0'), 'environment value cannot contain a null byte'),
    )
    .refine((value) => Object.keys(value).length <= 64, 'too many environment entries')
    .optional(),
})
export type CustomHarness = z.infer<typeof CustomHarnessSchema>

export const CustomHarnessVerificationCheckSchema = z.object({
  label: z.string().min(1),
  status: z.enum(['passed', 'warning', 'failed']),
  detail: z.string().min(1),
})
export type CustomHarnessVerificationCheck = z.infer<typeof CustomHarnessVerificationCheckSchema>

export const CustomHarnessVerificationSchema = z.object({
  status: z.enum(['ready', 'warning', 'error']),
  summary: z.string().min(1),
  checkedAt: z.number().int().nonnegative(),
  resolvedCommand: z.string().min(1).optional(),
  checks: z.array(CustomHarnessVerificationCheckSchema).min(1),
})
export type CustomHarnessVerification = z.infer<typeof CustomHarnessVerificationSchema>

/**
 * What a chat source of this provider must name, so clients read it instead
 * of comparing provider ids.
 */
export const ProviderSourceShapeSchema = z.object({
  /**
   * Whether a source names an `agent`. `none`: never. `optional`: a custom
   * harness may be chosen. `required`: every source names one, such as an ACP
   * agent or a Pi harness.
   */
  agent: z.enum(['none', 'optional', 'required']),
  /** Every source names a server-owned model connection (`connectionId`). */
  connection: z.boolean(),
  /**
   * The provider itself answers `models.list` and `auth.status` without an
   * agent or connection. When false, the agent or connection is what the
   * user talks to, and it names the source.
   */
  direct: z.boolean(),
})
export type ProviderSourceShape = z.infer<typeof ProviderSourceShapeSchema>

export const ProviderStatusSchema = z.object({
  id: ProviderIdSchema,
  displayName: z.string(),
  installed: z.boolean(),
  /** Version string reported by the vendor binary, when we could read one. */
  version: z.string().optional(),
  /**
   * We ask the vendor binary; we never inspect its credential files.
   * `unknown` means the binary could not tell us.
   */
  auth: z.enum(['authenticated', 'unauthenticated', 'unknown']),
  capabilities: CapabilitiesSchema.optional(),
  setup: ProviderSetupSchema.optional(),
  /** Why it is unusable, in language we can show the user directly. */
  problem: z.string().optional(),
  /** Absent on older servers; clients fall back to their own table. */
  source: ProviderSourceShapeSchema.optional(),
})
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>

/** Public release metadata; update commands remain on the server. */
export const ProviderUpdateSchema = z.object({
  provider: ProviderIdSchema,
  displayName: z.string(),
  currentVersion: z.string().optional(),
  latestVersion: z.string().optional(),
  updateAvailable: z.boolean(),
  canUpdate: z.boolean(),
  updateUrl: z.url(),
  /** Where the tool's makers say what is new; absent: they keep no such page. */
  notesUrl: z.url().optional(),
  /**
   * The new version is put beside the one in use, so chats that work go on untouched. Absent: the
   * files a running chat works with are replaced, and the update is better begun once none works.
   */
  besideRunning: z.literal(true).optional(),
  error: z.string().optional(),
})
export type ProviderUpdate = z.infer<typeof ProviderUpdateSchema>
