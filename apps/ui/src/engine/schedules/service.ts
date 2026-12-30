/**
 * The window's `schedules.*` messages: chats that start by themselves at a set time. Kept and
 * run by TasteCode's server (`schedules.*` there), kept live by its `schedules.changed` push
 * and told to the window whole (`schedules.state`) on every change.
 *
 * A schedule's agent and model are the window's setup, as a new chat's are: the chat service
 * says what the server starts a chat with for it (`serverSetup`), and the server's source is
 * named back by the window's agent id. A schedule saved again on the model it had keeps what
 * the window doesn't show of it: its effort, its tier and its account. A server that predates
 * schedules answers the first read with an unknown method: Settings then says there's nowhere
 * to keep them.
 */
import type {
  ClientMessage,
  ScheduledChat,
  ScheduleDraft,
  ScheduleStep,
  SchedulesState,
} from '@yolren/contracts'
import type { Schedule } from '../core/dev'
import { sourceId } from '../core/sources'
import type { Connection, Emit } from '../core/types'
import { approvalOf, chatModeOf, type ServerChatSetup } from '../chat/service'

export type SchedulesClientMessage = Extract<ClientMessage, { type: `schedules.${string}` }>

/** Said when the window's setup names no agent the server can run. */
export const NO_AGENT = 'No agent is set up to run this schedule.'

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

type ServerStep = NonNullable<Schedule['steps']>[number]

/** A step as the window shows it: its agent under the window's id. */
function stepView(step: ServerStep): ScheduleStep {
  return {
    name: step.name,
    prompt: step.prompt,
    ...(step.ask ? { ask: true } : {}),
    ...(step.provider
      ? {
          agent: sourceId({
            provider: step.provider,
            ...(step.agent ? { agent: step.agent } : {}),
            ...(step.connectionId ? { connectionId: step.connectionId } : {}),
          }),
          model: step.model ?? '',
        }
      : {}),
  }
}

/** A schedule as the window shows it. */
export function scheduleView(schedule: Schedule): ScheduledChat {
  const last = schedule.lastRun
  return {
    id: schedule.id,
    name: schedule.name,
    prompt: schedule.prompt,
    cwd: schedule.projectPath,
    agent: sourceId({
      provider: schedule.provider,
      ...(schedule.agent ? { agent: schedule.agent } : {}),
      ...(schedule.connectionId ? { connectionId: schedule.connectionId } : {}),
    }),
    model: schedule.model ?? '',
    mode: chatModeOf(schedule.approval),
    when: schedule.rule,
    paused: schedule.paused,
    created: schedule.createdAt,
    ...(schedule.nextRunAt !== undefined ? { next: schedule.nextRunAt } : {}),
    ...(schedule.steps ? { steps: schedule.steps.map(stepView) } : {}),
    ...(schedule.progress
      ? {
          progress: {
            step: schedule.progress.step,
            of: schedule.progress.of,
            state: schedule.progress.state,
            chat: schedule.progress.threadId,
            ...(schedule.progress.detail ? { detail: schedule.progress.detail } : {}),
          },
        }
      : {}),
    ...(last
      ? {
          last:
            last.outcome === 'started'
              ? {
                  outcome: 'started' as const,
                  due: last.dueAt,
                  at: last.at,
                  chat: last.threadId,
                  ...(last.manual ? { manual: true } : {}),
                  ...(last.over ? { over: true as const } : {}),
                }
              : {
                  outcome: 'skipped' as const,
                  due: last.dueAt,
                  at: last.at,
                  reason: last.reason,
                  ...(last.detail ? { detail: last.detail } : {}),
                  ...(last.manual ? { manual: true } : {}),
                },
        }
      : {}),
  }
}

export function createSchedulesService(deps: {
  connection: Connection
  emit: Emit
  /** What the server starts a chat with for the window's setup. */
  serverSetup: (setup: ScheduleDraft['setup']) => ServerChatSetup | undefined
}): { handle(message: SchedulesClientMessage): void } {
  const { connection, emit } = deps
  let list: Schedule[] | undefined
  let available = true
  type Doing = NonNullable<SchedulesState['busy']>
  type Failed = NonNullable<SchedulesState['failed']>
  /** Every ask under way and every one that didn't happen, by action and schedule: a Run now
      or Pause pressed while a Save is on its way neither ends that save's wait nor wipes its
      reason. The window hears one of each (`busy`, `failed`): a save first while it runs,
      since the form waits for it; the newest failure. */
  const doing = new Map<string, Doing>()
  const failures = new Map<string, Failed>()
  const keyOf = (one: { action: string; id?: string }) => `${one.action} ${one.id ?? ''}`
  const fail = (one: Failed) => {
    const key = keyOf(one)
    failures.delete(key)
    failures.set(key, one)
  }
  const busyNow = (): Doing | undefined => {
    let last: Doing | undefined
    for (const one of doing.values()) {
      if (one.action === 'save') return one
      last = one
    }
    return last
  }
  const failedNow = (): Failed | undefined => [...failures.values()].at(-1)
  let started: SchedulesState['started']
  let webhook: SchedulesState['webhook']
  let watching = false
  let queued = false

  const stateOf = (): SchedulesState => ({
    known: list !== undefined || !available,
    available,
    list: (list ?? []).map(scheduleView),
    ...(doing.size ? { busy: busyNow()! } : {}),
    ...(failures.size ? { failed: failedNow()! } : {}),
    ...(started ? { started } : {}),
    ...(webhook ? { webhook } : {}),
  })

  /** Tells the window, once for however many changes came together. */
  function say() {
    if (!watching || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      emit({ type: 'schedules.state', schedules: stateOf() })
    })
  }

  const accept = (next: Schedule[]) => {
    list = next
    failures.delete(keyOf({ action: 'read' }))
    say()
  }

  const read = () => {
    connection.request('schedules.list', {}).then(
      ({ schedules }) => {
        available = true
        accept(schedules)
      },
      (error: unknown) => {
        // An older server doesn't know the method: it keeps no schedules.
        if (/unknown method|method not found/i.test(message(error))) available = false
        else if (!list) fail({ action: 'read', error: message(error) })
        say()
      },
    )
  }

  /** Runs one ask: what's under way while it runs, why it didn't happen if it fails. */
  const act = (asked: Doing, run: () => Promise<void>) => {
    const key = keyOf(asked)
    doing.set(key, asked)
    // Asking again is what clears a reason; a save clears any save's (one form is open).
    for (const [other, one] of failures)
      if (other === key || (asked.action === 'save' && one.action === 'save'))
        failures.delete(other)
    started = undefined
    say()
    run().then(
      () => {
        if (doing.get(key) === asked) doing.delete(key)
        say()
      },
      (error: unknown) => {
        if (doing.get(key) === asked) doing.delete(key)
        fail({ ...asked, error: message(error) })
        say()
        read()
      },
    )
  }

  /** What a schedule already runs with, while its agent and model aren't changed. */
  const keptSetup = ({ id, setup }: ScheduleDraft): ServerChatSetup | undefined => {
    const before = id ? list?.find((one) => one.id === id) : undefined
    if (!before) return undefined
    const { agent, model } = scheduleView(before)
    if (setup.agent !== agent || setup.model !== model) return undefined
    return {
      provider: before.provider,
      ...(before.agent ? { agent: before.agent } : {}),
      ...(before.connectionId ? { connectionId: before.connectionId } : {}),
      ...(before.accountId ? { accountId: before.accountId } : {}),
      ...(before.model ? { model: before.model } : {}),
      ...(before.effort ? { effort: before.effort } : {}),
      ...(before.serviceTier ? { serviceTier: before.serviceTier } : {}),
      approval: approvalOf(setup.mode),
    }
  }

  /** The draft's steps as the server keeps them. One whose agent isn't changed keeps the effort
      the window doesn't show. */
  const serverSteps = ({ id, steps, setup }: ScheduleDraft): ServerStep[] => {
    const before = (id && list?.find((one) => one.id === id)?.steps) || []
    return (steps ?? []).map((step, index) => {
      const words = {
        name: step.name,
        prompt: step.prompt,
        ...(step.ask ? { ask: true as const } : {}),
      }
      if (!step.agent) return words
      const kept = before[index]
      const same = kept && stepView(kept)
      if (kept && same?.agent === step.agent && same.model === (step.model ?? ''))
        return { ...kept, ...words, ...(step.ask ? {} : { ask: undefined }) }
      const runs = deps.serverSetup({
        ...setup,
        agent: step.agent,
        model: step.model ?? '',
        effort: '',
      })
      if (!runs) throw new Error(NO_AGENT)
      return {
        ...words,
        provider: runs.provider,
        ...(runs.agent ? { agent: runs.agent } : {}),
        ...(runs.connectionId ? { connectionId: runs.connectionId } : {}),
        ...(runs.model ? { model: runs.model } : {}),
      }
    })
  }

  const replace = (schedule: Schedule) => {
    const others = (list ?? []).filter((one) => one.id !== schedule.id)
    accept([...others, schedule].sort((a, b) => a.createdAt - b.createdAt))
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('schedules.changed', ({ schedules }) => accept(schedules))
  connection.onResync(() => {
    if (watching) read()
  })

  return {
    handle(message) {
      switch (message.type) {
        case 'schedules.watch':
          if (watching) {
            // Asked again after a read that failed: "Try again".
            if (!list && failures.delete(keyOf({ action: 'read' }))) read()
            return say()
          }
          watching = true
          say()
          read()
          return
        case 'schedules.save': {
          const { draft } = message
          return act({ action: 'save', ...(draft.id ? { id: draft.id } : {}) }, async () => {
            const setup = keptSetup(draft) ?? deps.serverSetup(draft.setup)
            if (!setup) throw new Error(NO_AGENT)
            const steps = serverSteps(draft)
            replace(
              await connection.request('schedules.save', {
                ...(draft.id ? { id: draft.id } : {}),
                setup: {
                  ...setup,
                  projectPath: draft.cwd,
                  name: draft.name,
                  prompt: draft.prompt,
                  rule: draft.when,
                  ...(steps.length ? { steps } : {}),
                },
                ...(draft.confirmFull ? { confirmFullAccess: true } : {}),
              }),
            )
          })
        }
        case 'schedules.pause':
          return act({ action: 'pause', id: message.id }, async () => {
            replace(
              await connection.request('schedules.setPaused', {
                id: message.id,
                paused: message.paused,
              }),
            )
          })
        case 'schedules.remove':
          return act({ action: 'remove', id: message.id }, async () => {
            await connection.request('schedules.remove', { id: message.id })
            accept((list ?? []).filter((one) => one.id !== message.id))
          })
        case 'schedules.run':
          return act({ action: 'run', id: message.id }, async () => {
            const { threadId } = await connection.request('schedules.runNow', { id: message.id })
            started = { id: message.id, chat: threadId }
          })
        case 'schedules.continueRun':
          return act({ action: 'continue', id: message.id }, async () => {
            replace(await connection.request('schedules.continueRun', { id: message.id }))
          })
        case 'schedules.endRun':
          return act({ action: 'end', id: message.id }, async () => {
            replace(await connection.request('schedules.endRun', { id: message.id }))
          })
        case 'schedules.webhook':
          return act({ action: 'webhook', id: message.id }, async () => {
            const { url } = await connection.request('schedules.webhook', {
              id: message.id,
              ...(message.renew ? { renew: true } : {}),
            })
            webhook = { id: message.id, url }
          })
      }
    },
  }
}
