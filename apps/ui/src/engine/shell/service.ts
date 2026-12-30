/**
 * The `shell.*` messages: what the window's update and the desktop shell's signals need from
 * TasteCode's server, as the classic client asked it (apps/web/src/app-update-install.ts and
 * its About settings).
 *
 * - How many chats are at work, read afresh: the sidebar's count can be a moment behind, as a
 *   queued prompt starts the next turn just after the last one ended, so the server has the
 *   last word before an update installs. With it, whether chats go on by themselves after the
 *   update: then none is stopped for it, since a stopped chat stays stopped.
 * - Stopping the running turns before an update installs, each as its own Stop would, and
 *   only those: queued prompts are saved and come back after the restart. A chat that also
 *   holds queued prompts is left to the restart, because a stopped turn sends the next one.
 * - Comparing a checkout with GitHub, for a build that has no app updater.
 *
 * Nothing here looks at a provider: every agent and API connection counts the same.
 */
import type { ChatActivity, ShellClientMessage } from '@yolren/contracts'
import type { ResultOf } from '../core/dev'
import type { Connection, Emit, ServerProject } from '../core/types'
import { holds } from './background'

/** As long as the server's own Stop gives an agent; after that the restart ends its turn. */
export const STOP_TURNS_TIMEOUT_MS = 5_000

/**
 * Inside a turn (also while it waits on an approval or a question: its agent is live and a
 * restart would lose the turn), or starting one. Not `queued`: the server says that only
 * while no turn runs or starts.
 */
const RUNNING = new Set<ChatActivity>(['starting', 'working', 'approval', 'input'])

/**
 * Chats at work in the server's own list: a turn under way (`running` is its turn flag), or work
 * that goes on after it and would end with a restart (background.ts says which counts).
 */
export function serverRunningCount(projects: readonly ServerProject[], now = Date.now()): number {
  const ids = new Set<string>()
  for (const project of projects)
    for (const session of project.sessions)
      if (
        session.running ||
        (session.status && RUNNING.has(session.status as ChatActivity)) ||
        holds(session.background, now)
      )
        ids.add(session.id)
  return ids.size
}

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

export function createShellService(deps: {
  connection: Pick<Connection, 'request'>
  emit: Emit
  setTimeoutFn?: typeof setTimeout
}) {
  const { connection, emit } = deps
  const later = deps.setTimeoutFn ?? setTimeout

  async function running(): Promise<number | undefined> {
    try {
      return serverRunningCount((await connection.request('projects.list', {})).projects)
    } catch {
      return undefined
    }
  }

  /** Whether chats go on after an update; no when the server can't say. */
  async function goesOn(): Promise<boolean> {
    try {
      const settings = await connection.request('subagents.settings', {})
      return settings.continueAfterRestart !== false
    } catch {
      return false
    }
  }

  async function stopTurns(): Promise<void> {
    const { projects } = await connection.request('projects.list', {})
    const threads = new Set<string>()
    for (const project of projects)
      for (const session of project.sessions) if (session.running) threads.add(session.id)
    await Promise.allSettled(
      [...threads].map(async (threadId) => {
        const { items } = await connection.request('thread.queue', { threadId })
        if (items.length === 0) await connection.request('thread.interrupt', { threadId })
      }),
    )
  }

  /** Every turn asked to stop, or the time an agent is given is up. Never fails. */
  function stop(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stopped = stopTurns()
      .catch(() => {
        // Quitting ends those turns too; the user asked for the install now.
      })
      .finally(() => clearTimeout(timer))
    const late = new Promise<void>((resolve) => {
      timer = later(resolve, STOP_TURNS_TIMEOUT_MS)
    })
    return Promise.race([stopped, late])
  }

  async function source(): Promise<ResultOf<'system.updateCheck'>> {
    try {
      return await connection.request('system.updateCheck', {})
    } catch (cause) {
      return { error: message(cause) }
    }
  }

  return {
    handle(ask: ShellClientMessage): void {
      const { id } = ask
      if (ask.type === 'shell.running')
        void Promise.all([running(), goesOn()]).then(([count, goOn]) =>
          emit({
            type: 'shell.runningCount',
            id,
            ...(count === undefined ? {} : { count }),
            ...(goOn ? { goOn } : {}),
          }),
        )
      else if (ask.type === 'shell.stop')
        void stop().then(() => emit({ type: 'shell.stopped', id }))
      else void source().then((check) => emit({ type: 'shell.sourceChecked', id, check }))
    },
  }
}
