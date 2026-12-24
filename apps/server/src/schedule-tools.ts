import {
  PRODUCT_NAME,
  ScheduleSetupSchema,
  type ApprovalMode,
  type ProviderId,
  type Schedule,
  type ScheduleRule,
  type ScheduleSetup,
  type ThreadSettings,
} from '@harness/contracts'
import {
  AgentToolError,
  type AgentToolsCaller,
  type SaveScheduleArgs,
  type ScheduleIdArgs,
  type ScheduleToolsBroker,
} from './agent-tools-mcp.js'
import type { AppAsk } from './app-asks.js'
import type { ScheduleBook } from './schedules.js'
import { shorten } from './subagent-runs.js'

/** How long one tool call waits for the user before it tells the agent to go on without. */
const ASK_WAIT_MS = 45_000
/** Of a prompt, as the question quotes it. */
const PROMPT_IN_QUESTION = 1_500

/** What the tools need of the server; a test gives fakes. */
export interface ScheduleToolsHost {
  book: Pick<ScheduleBook, 'list' | 'save' | 'remove'>
  /** The calling chat; undefined when it is closed. */
  chat(threadId: string):
    | {
        projectPath: string
        provider: ProviderId
        agent?: string | undefined
        connectionId?: string | undefined
        accountId?: string | undefined
        settings: ThreadSettings
        approval: ApprovalMode
        planning: boolean
      }
    | undefined
  sameProject(a: string, b: string): boolean
  /** A provider's or its agent's name, as the app shows it. */
  sourceName(provider: ProviderId, agent: string | undefined): string
  ask(threadId: string, reason: string): AppAsk
  log(line: string): void
}

/**
 * The schedule tools of a chat's agent. A schedule starts agents with nobody there, so nothing
 * here is saved or removed on an agent's word: each change is a question in the chat, which only
 * the app's own window may allow (`AppAsks`). It stays when the turn ends, and the change is made
 * when the answer comes.
 */
export class ScheduleTools implements ScheduleToolsBroker {
  #host: ScheduleToolsHost
  #askWaitMs: number
  /** Chats with an open question about a schedule. */
  #asking = new Set<string>()

  constructor(host: ScheduleToolsHost, options: { askWaitMs?: number } = {}) {
    this.#host = host
    this.#askWaitMs = options.askWaitMs ?? ASK_WAIT_MS
  }

  async list(caller: AgentToolsCaller): Promise<unknown> {
    const { projectPath } = this.#chat(caller)
    return {
      schedules: this.#ofProject(projectPath).map((schedule) => this.#view(schedule)),
      note: `Their webhook addresses are secrets: the user finds them in ${PRODUCT_NAME} under Settings > Schedules.`,
    }
  }

  async save(caller: AgentToolsCaller, args: SaveScheduleArgs, signal: AbortSignal) {
    const chat = this.#chat(caller)
    if (chat.planning)
      throw new AgentToolError(
        'This turn only plans, so no schedule is changed. Put it in the plan.',
      )
    const earlier = args.schedule_id
      ? this.#ofProject(chat.projectPath).find((one) => one.id === args.schedule_id)
      : undefined
    if (args.schedule_id && !earlier)
      throw new AgentToolError('No schedule of this project has that id. Call list_schedules.')
    const setup = this.#setup(chat, args, earlier)
    const question = [
      `${earlier ? `Change the schedule "${earlier.name}"` : 'Save a schedule'}: "${setup.name}", ${whenText(setup.rule)}, with ${this.#host.sourceName(setup.provider, setup.agent)}${setup.model ? ` (${setup.model})` : ''}, ${ACCESS_TEXT[setup.approval]}.`,
      `It sends: ${shorten(setup.prompt, PROMPT_IN_QUESTION)}`,
      ...(setup.steps ?? []).map(
        (step, index) =>
          `Then step ${index + 2}, "${step.name}"${step.provider ? ` with ${this.#host.sourceName(step.provider, step.agent)}` : ''}${step.ask ? ', after asking you' : ''}: ${shorten(step.prompt, 400)}`,
      ),
    ].join('\n\n')
    return this.#afterAnswer(caller.threadId, question, signal, () => {
      const saved = this.#host.book.save({
        ...(earlier ? { id: earlier.id } : {}),
        setup,
        // The question said that nobody watches such a run.
        ...(setup.approval === 'full' ? { confirmFullAccess: true } : {}),
      })
      return { status: 'saved', schedule: this.#view(saved) }
    })
  }

  async remove(caller: AgentToolsCaller, args: ScheduleIdArgs, signal: AbortSignal) {
    const chat = this.#chat(caller)
    if (chat.planning) throw new AgentToolError('This turn only plans, so no schedule is removed.')
    const schedule = this.#ofProject(chat.projectPath).find((one) => one.id === args.schedule_id)
    if (!schedule)
      throw new AgentToolError('No schedule of this project has that id. Call list_schedules.')
    return this.#afterAnswer(
      caller.threadId,
      `Remove the schedule "${schedule.name}" (${whenText(schedule.rule)})? The chats it started stay.`,
      signal,
      () => {
        this.#host.book.remove(schedule.id)
        return { status: 'removed' }
      },
    )
  }

  #setup(
    chat: NonNullable<ReturnType<ScheduleToolsHost['chat']>>,
    args: SaveScheduleArgs,
    earlier: Schedule | undefined,
  ): ScheduleSetup {
    // A changed schedule stays on the agent and the access the user knows it with.
    const source = earlier ?? {
      provider: chat.provider,
      agent: chat.agent,
      connectionId: chat.connectionId,
      accountId: chat.accountId,
      model: chat.settings.model,
      effort: chat.settings.effort,
      serviceTier: chat.settings.serviceTier,
      approval: chat.approval,
    }
    const parsed = ScheduleSetupSchema.safeParse({
      projectPath: earlier?.projectPath ?? chat.projectPath,
      name: args.name,
      prompt: args.prompt,
      provider: source.provider,
      ...(source.agent ? { agent: source.agent } : {}),
      ...(source.connectionId ? { connectionId: source.connectionId } : {}),
      ...(source.accountId ? { accountId: source.accountId } : {}),
      ...(source.model ? { model: source.model } : {}),
      ...(source.effort ? { effort: source.effort } : {}),
      ...(source.serviceTier ? { serviceTier: source.serviceTier } : {}),
      approval: source.approval,
      rule: args.when,
      ...(args.steps
        ? {
            steps: args.steps.map(({ ask_first, ...step }) => ({
              ...step,
              ...(ask_first ? { ask: true as const } : {}),
            })),
          }
        : {}),
    })
    if (parsed.success) return parsed.data
    throw new AgentToolError(
      `Invalid schedule: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
    )
  }

  /**
   * Asks, and makes the change once the user allows it. The call answers after a while either
   * way: engines end one that takes longer, and the question does not need the turn.
   */
  async #afterAnswer(
    threadId: string,
    question: string,
    signal: AbortSignal,
    change: () => unknown,
  ): Promise<unknown> {
    if (this.#asking.has(threadId))
      throw new AgentToolError('The user has not answered your last question about a schedule yet.')
    this.#asking.add(threadId)
    const ask = this.#host.ask(threadId, question)
    let told = false
    const done = ask.answered
      .then((allowed): unknown =>
        allowed
          ? change()
          : { status: 'declined', note: 'The user did not allow it. Do not ask again.' },
      )
      .finally(() => this.#asking.delete(threadId))
    done.catch((error: unknown) => {
      if (told) this.#host.log(`[schedules] an agent's change failed: ${String(error)}`)
    })
    let timer: NodeJS.Timeout | undefined
    let abort = () => {}
    const waited = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), this.#askWaitMs)
      abort = () => resolve(undefined)
      signal.addEventListener('abort', abort, { once: true })
    })
    try {
      const result = await Promise.race([done, waited])
      if (result !== undefined) return result
      told = true
      return {
        status: 'waiting_for_user',
        note: 'The question stays in the chat, and the change is made as soon as the user allows it. Do not ask again; tell the user it waits for them.',
      }
    } catch (error) {
      throw new AgentToolError(error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }

  #chat(caller: AgentToolsCaller) {
    const chat = this.#host.chat(caller.threadId)
    if (!chat) throw new AgentToolError('This chat is closed.')
    return chat
  }

  #ofProject(projectPath: string): Schedule[] {
    return this.#host.book
      .list()
      .filter((schedule) => this.#host.sameProject(schedule.projectPath, projectPath))
  }

  /** A schedule as an agent reads it: no account, no address, no path. */
  #view(schedule: Schedule) {
    const { lastRun, progress } = schedule
    return {
      schedule_id: schedule.id,
      name: schedule.name,
      prompt: schedule.prompt,
      when: schedule.rule,
      agent: this.#host.sourceName(schedule.provider, schedule.agent),
      ...(schedule.model ? { model: schedule.model } : {}),
      access: schedule.approval,
      ...(schedule.steps
        ? {
            steps: schedule.steps.map(({ ask, connectionId: _connectionId, ...step }) => ({
              ...step,
              ...(ask ? { ask_first: true } : {}),
            })),
          }
        : {}),
      ...(schedule.paused ? { paused: true } : {}),
      ...(schedule.nextRunAt === undefined
        ? {}
        : { next_run: new Date(schedule.nextRunAt).toISOString() }),
      ...(lastRun
        ? {
            last_run: {
              at: new Date(lastRun.at).toISOString(),
              outcome: lastRun.outcome,
              ...(lastRun.outcome === 'skipped'
                ? { reason: lastRun.detail ?? lastRun.reason }
                : {}),
            },
          }
        : {}),
      ...(progress
        ? {
            run: {
              step: progress.step,
              of: progress.of,
              state: progress.state,
              ...(progress.detail ? { detail: progress.detail } : {}),
            },
          }
        : {}),
    }
  }
}

const ACCESS_TEXT = {
  ask: 'asking before each step',
  auto: 'with automatic access',
  'auto-review': 'with automatic access and review',
  full: 'with full access and nobody watching',
} satisfies Record<ApprovalMode, string>

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** When a schedule runs, for the question the user reads. */
export function whenText(rule: ScheduleRule): string {
  switch (rule.kind) {
    case 'once':
      return `once on ${rule.date} at ${rule.time}`
    case 'daily':
      return `every day at ${rule.time}`
    case 'weekdays':
      return `every ${[...rule.days]
        .sort((a, b) => a - b)
        .map((day) => DAYS[day])
        .join(', ')} at ${rule.time}`
    case 'webhook':
      return 'whenever its webhook is called'
  }
}
