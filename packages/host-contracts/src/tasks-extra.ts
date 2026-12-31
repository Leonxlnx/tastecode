/**
 * Background tasks: work a chat's agent started that still runs after its turn, such as a
 * local server (TasteCode's server: `backgroundTasks.list`, `backgroundTasks.changed`,
 * `backgroundTasks.stop`). The Background tasks tool lists them and stops one.
 */

export type BackgroundTaskRow = {
  /** The chat's id, as the window knows it. */
  threadId: string
  /** The agent's own id for the task. */
  id: string
  /** What it runs, in the agent's words (often the command). */
  description: string
  /** The chat it belongs to, by its title. */
  chat: string
  startedAt: number
  /** What it is, where its agent said. */
  kind?: 'command' | 'monitor' | 'workflow' | 'agent' | 'tool'
  /** The command line, where `description` is the agent's words for it. */
  command?: string
  /** The chat's row that started it. */
  item?: string
}

/** A task that ended, with what its agent told of the end: what is absent, nobody said. */
export type EndedTaskRow = {
  threadId: string
  id: string
  endedAt: number
  how?: 'done' | 'failed' | 'stopped'
  /** The exit code. */
  code?: number
  /** Why it failed, in one line of what it printed. */
  why?: string
  /** The last lines it printed. */
  output?: string
}

export type TasksClientMessage =
  /** Hear `tasks.list` now and after every change. */
  | { type: 'tasks.watch' }
  /** End one task; `tasks.list` follows, or `tasks.stopFailed`. */
  | { type: 'tasks.stop'; threadId: string; taskId: string }

export type TasksHostMessage =
  /** Every task that still runs, oldest first. `ended`: all that is known now of the end of
      those that ended with this, or lately, or of whose end there is more to say. */
  | { type: 'tasks.list'; tasks: BackgroundTaskRow[]; ended?: EndedTaskRow[] }
  /** A stop the agent refused or could not do, in its words. */
  | { type: 'tasks.stopFailed'; threadId: string; taskId: string; error: string }
