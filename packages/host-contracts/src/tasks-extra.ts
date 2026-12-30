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
}

export type TasksClientMessage =
  /** Hear `tasks.list` now and after every change. */
  | { type: 'tasks.watch' }
  /** End one task; `tasks.list` follows, or `tasks.stopFailed`. */
  | { type: 'tasks.stop'; threadId: string; taskId: string }

export type TasksHostMessage =
  /** Every task that still runs, oldest first. */
  | { type: 'tasks.list'; tasks: BackgroundTaskRow[] }
  /** A stop the agent refused or could not do, in its words. */
  | { type: 'tasks.stopFailed'; threadId: string; taskId: string; error: string }
