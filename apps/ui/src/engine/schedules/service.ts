/**
 * The window's `schedules.*` messages: chats that start by themselves at a set time. Kept and
 * run by TasteCode's server (`schedules.*` there), kept live by its `schedules.changed` push
 * and told to the window whole (`schedules.state`) on every change.
 *
 * A schedule's agent and model are the window's setup, as a new chat's are: the chat service
 * says what the server starts a chat with for it (`serverSetup`), and the server's source is
 * named back by the window's agent id. A server that predates schedules answers the first
 * read with an unknown method: Settings then says there's nowhere to keep them.
 */
import type { ClientMessage, ScheduledChat, ScheduleDraft, SchedulesState } from '@yolren/contracts'
import type { Schedule } from '../core/dev'
import { sourceId } from '../core/sources'
import type { Connection, Emit } from '../core/types'
import { chatModeOf, type ServerChatSetup } from '../chat/service'

export type SchedulesClientMessage = Extract<ClientMessage, { type: `schedules.${string}` }>

/** Said when the window's setup names no agent the server can run. */
export const NO_AGENT = 'No agent is set up to run this schedule.'

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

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
  let busy: SchedulesState['busy']
  let failed: SchedulesState['failed']
  let started: SchedulesState['started']
  let watching = false
  let queued = false

  const stateOf = (): SchedulesState => ({
    known: list !== undefined || !available,
    available,
    list: (list ?? []).map(scheduleView),
    ...(busy ? { busy } : {}),
    ...(failed ? { failed } : {}),
    ...(started ? { started } : {}),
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
    say()
  }

  const read = () => {
    connection.request('schedules.list', {}).then(
      ({ schedules }) => {
        available = true
        if (failed?.action === 'read') failed = undefined
        accept(schedules)
      },
      (error: unknown) => {
        // An older server doesn't know the method: it keeps no schedules.
        if (/unknown method|method not found/i.test(message(error))) available = false
        else if (!list) failed = { action: 'read', error: message(error) }
        say()
      },
    )
  }

  /** Runs one ask: what's under way while it runs, why it didn't happen if it fails. */
  const act = (doing: NonNullable<SchedulesState['busy']>, run: () => Promise<void>) => {
    busy = doing
    failed = undefined
    started = undefined
    say()
    run().then(
      () => {
        if (busy === doing) busy = undefined
        say()
      },
      (error: unknown) => {
        if (busy === doing) busy = undefined
        failed = { ...doing, error: message(error) }
        say()
        read()
      },
    )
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
          if (watching) return say()
          watching = true
          say()
          read()
          return
        case 'schedules.save': {
          const { draft } = message
          return act({ action: 'save', ...(draft.id ? { id: draft.id } : {}) }, async () => {
            const setup = deps.serverSetup(draft.setup)
            if (!setup) throw new Error(NO_AGENT)
            replace(
              await connection.request('schedules.save', {
                ...(draft.id ? { id: draft.id } : {}),
                setup: {
                  ...setup,
                  projectPath: draft.cwd,
                  name: draft.name,
                  prompt: draft.prompt,
                  rule: draft.when,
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
      }
    },
  }
}
