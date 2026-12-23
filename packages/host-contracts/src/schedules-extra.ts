/**
 * Scheduled chats: a prompt that starts a new chat in a project by itself at a set time
 * (once, every day, or on chosen weekdays), with the agent, model and access level chosen
 * when it was made. TasteCode's server keeps and runs them, also while no window is open;
 * the window lists, makes, changes, pauses, removes and runs them now. Answered by the engine
 * from the server (`schedules.*` there).
 */
import type { AgentId, ChatEffort, ChatMode, ChatSetup } from './index'

/** When a schedule runs, in this computer's own time zone. `time` is `HH:MM` (24-hour),
    `date` is `YYYY-MM-DD`; `days` count 0 for Sunday to 6 for Saturday. */
export type ScheduleWhen =
  | { kind: 'once'; date: string; time: string }
  | { kind: 'daily'; time: string }
  | { kind: 'weekdays'; days: number[]; time: string }

/** Why a run started no chat. `late`: it was due while the app was closed and too long ago.
    `limit`: its account was at a plan limit. `folderMissing`: the project's folder is gone.
    `running`: the run before it was still working. `error`: the chat couldn't start. */
export type ScheduleSkip = 'late' | 'limit' | 'folderMissing' | 'running' | 'error'

/** What happened the last time it ran (or was run by hand, `manual`). */
export type ScheduleLastRun =
  | { outcome: 'started'; due: number; at: number; chat: string; manual?: boolean }
  | {
      outcome: 'skipped'
      due: number
      at: number
      reason: ScheduleSkip
      detail?: string
      manual?: boolean
    }

/** One schedule as the window shows it. */
export type ScheduledChat = {
  id: string
  name: string
  prompt: string
  /** The project's folder. */
  cwd: string
  agent: AgentId
  /** The agent's own model id; empty: its default. */
  model: string
  /** What else its runs start with, where it says so: the effort, the tier and the account. */
  effort?: ChatEffort
  tier?: string
  account?: string
  mode: ChatMode
  when: ScheduleWhen
  paused: boolean
  created: number
  /** When it runs next; none while paused, or once a one-time schedule has run. */
  next?: number
  last?: ScheduleLastRun
}

/** What the form sends: a new schedule, or new words for the one `id` names. */
export type ScheduleDraft = {
  id?: string
  name: string
  prompt: string
  cwd: string
  /** The agent, model, effort, tier, account and access level every run starts with. */
  setup: ChatSetup
  when: ScheduleWhen
  /** The person confirmed that runs may work with full access, with nobody watching. */
  confirmFull?: boolean
}

/** What's asked of schedules, for what's under way (`busy`) and what didn't happen
    (`failed`). `read`: asking the server for them. */
export type ScheduleAction = 'read' | 'save' | 'pause' | 'remove' | 'run'

/** The schedules as they stand, told whole on every change (`schedules.state`). */
export type SchedulesState = {
  /** False until the server has listed them. */
  known: boolean
  /** This window's server keeps schedules. False: there's nowhere to keep them. */
  available: boolean
  list: ScheduledChat[]
  busy?: { action: ScheduleAction; id?: string }
  /** The last thing asked that didn't happen, and why (the server's words). Cleared by the
      next thing asked. */
  failed?: { action: ScheduleAction; id?: string; error: string }
  /** The chat the last "Run now" started, by the window's id. */
  started?: { id: string; chat: string }
}

/** Window → engine. */
export type SchedulesClientMessage =
  /** Start hearing about schedules: answered with `schedules.state` at once and on every
      change, until the window goes. */
  | { type: 'schedules.watch' }
  | { type: 'schedules.save'; draft: ScheduleDraft }
  | { type: 'schedules.pause'; id: string; paused: boolean }
  | { type: 'schedules.remove'; id: string }
  /** Run it now, paused or not; its next time stays. */
  | { type: 'schedules.run'; id: string }

/** Engine → window. */
export type SchedulesHostMessage = { type: 'schedules.state'; schedules: SchedulesState }
