import type { ApprovalDecision, ApprovalMode } from '@harness/contracts'

/**
 * What the native screens render, already worded. The phone's logic builds
 * these; SwiftUI (and a later Compose layer) only lays them out, so both
 * platforms say the same thing. Every field is JSON: absent values are null.
 */

export type LinkPhase = 'idle' | 'connecting' | 'open' | 'waiting' | 'refused'

export type LinkView = {
  computers?: { key: string; name: string }[]
  since?: number | null
  quality?: string | null
  path?: string | null
  /** A computer is paired and has answered at least once. */
  paired: boolean
  /** A pairing code was read and its first handshake is still under way. */
  pairing: boolean
  /** The name the person chose for the computer, or its own. */
  computerName: string | null
  /** The computer's own name, shown again when the chosen one is cleared. */
  defaultName: string | null
  phase: LinkPhase
  host: string | null
  hosts: string[]
  port: number | null
  issue: import('../link/errors').LinkIssue | null
  error: string | null
  /** When the next attempt starts on its own (epoch ms), while waiting. */
  retryAt: number | null
  /** Groups of four characters, for comparing keys aloud. */
  computerKey: string | null
  /** The computer removed this phone: nothing of it may stay here. */
  revoked?: boolean
  cacheOwner?: string | null
  phoneKey: string
}

export type ChatState = 'idle' | 'starting' | 'working' | 'queued' | 'approval' | 'input' | 'failed'

export type ChatView = {
  id: string
  title: string
  projectPath: string
  projectName: string
  state: ChatState
  unread: boolean
  pinned: boolean
  archived: boolean
  /** The computer set it aside after days without activity; it still counts as an open chat. */
  quiet: boolean
  wakeAt: number | null
  requestPreview: string | null
  /** Last activity, epoch milliseconds. */
  at: number
  /** The private checkout's branch, when the chat has one. */
  branch: string | null
  /** The agent the chat runs on, as the model picker names it. */
  sourceName: string
  /** Which provider logo the row shows, as the desktop names its marks. */
  mark: string
  /** The model of the chat's setup, or its agent's default; null when neither is known. */
  modelName: string | null
}

export type ProjectView = { path: string; name: string; pinned: boolean; chats: number }

export type ChatsView = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  projects: ProjectView[]
  /** Needs-you first, then by last activity. */
  chats: ChatView[]
}

export type EffortView = { id: string; label: string }

export type ModelView = {
  id: string
  name: string
  /** Listed under "Older Models" rather than with the source's curated set. */
  more: boolean
  efforts: EffortView[]
  /** Faster routings the provider offers for this model, such as Fast. */
  tiers: TierView[]
}

export type TierView = { id: string; name: string }

export type AccessView = { mode: ApprovalMode; title: string; detail: string }

export type SourceView = {
  key: string
  name: string
  status: 'loading' | 'ready' | 'error'
  images: boolean
  models: ModelView[]
  access: AccessView[]
}

export type CatalogView = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  sources: SourceView[]
}

/** Where the next prompt goes and with what: a chat's current setup, or a new chat's. */
export type SetupView = {
  sourceKey: string | null
  sourceName: string | null
  /** The logo the desktop draws for the source. */
  mark: string
  model: string | null
  modelName: string | null
  effort: string | null
  effortLabel: string | null
  /** The faster routing chosen; null is the standard one. */
  tier: string | null
  tierName: string | null
  access: ApprovalMode
  accessTitle: string
  images: boolean
  /** Other sources can be chosen only while nothing runs. */
  switchable: boolean
}

/** Which mark a step's row carries: what kind of tool it was, a thought, or the agent's own words. */
export type StepIcon =
  'read' | 'edit' | 'run' | 'search' | 'web' | 'agent' | 'other' | 'thinking' | 'note'

/** One line of the agent's work: a verb and what it is on, as the desktop's step rows. */
export type StepView = {
  id: string
  helperId?: string
  icon: StepIcon
  /** The verb: "Read", "Edit", "Run". A note's whole text. */
  title: string
  /** What it is on: a file's name, a command's first words. */
  detail: string | null
  /** Whether `detail` is code. */
  mono: boolean
  added: number | null
  removed: number | null
  /** How it went, in a word: "Failed", "Passed", "Not allowed". */
  note: string | null
  /** How long it took, from two seconds on. */
  time: string | null
  /** Since when it runs (epoch ms). */
  since: number | null
  running: boolean
  failed: boolean
  /** There is more to read in it (`thread.step`). */
  opens: boolean
  hasBody?: boolean
}

/** What an opened step shows under its line. */
export type StepBody = {
  /** The whole command, path or query, when its line had to cut it. */
  whole: string | null
  abbreviated?: boolean
  mono: boolean
  /** Anything else it was given, one field per line. */
  more: string | null
  /** A file as it was read, its line numbers apart. */
  lines: { n: string; text: string }[] | null
  output: string | null
  /** `output` or `lines` is only a part. */
  cut: boolean
  patch:
    | {
        n: string
        kind: 'added' | 'removed' | 'same' | 'gap'
        text: string
        marks?: readonly (readonly [number, number])[]
      }[]
    | null
  /** What the agent thought, as Markdown. */
  thought: string | null
  exit: number | null
}

/** Steps the agent took between two of its own notes, or one such note alone. */
export type StepRunView = { id: string; steps: StepView[] }

export type FileView = {
  opens: boolean
  path: string
  name: string
  folder: string
  added: number
  removed: number
  created: boolean
}

export type RowView = { createdAt?: number; stepStartedAt?: number } & (
  | { key: string; kind: 'user'; text: string; attachments: string[] }
  | { key: string; kind: 'assistant'; text: string; streaming: boolean; check?: CheckView }
  | {
      key: string
      kind: 'steps'
      live: boolean
      waiting: boolean
      /** A settled turn's whole work, folded above its answer as "Worked for …". */
      settled: boolean
      summary: string
      failed: boolean
      runs: StepRunView[]
    }
  | { key: string; kind: 'files'; files: FileView[]; turnId: string }
  | { key: string; kind: 'notice'; text: string }
  | { key: string; kind: 'error'; text: string }
)

export type CheckView = {
  title: string
  action?: 'Stop' | 'Check again' | 'Send to the agent' | 'Show full report'
  turnId: string
  choice?: string
  name: string
}

export type ApprovalView = {
  kind?: 'command' | 'file_change' | 'permissions'
  folder?: string | null
  path?: string | null
  id: string
  title: string
  subject: string | null
  preview?: string | null
  reason: string | null
  where: string | null
}

/** What an approval allows, as read by the person who answers it. */
export type ApprovalSeen = Pick<ApprovalView, 'subject' | 'path' | 'folder' | 'reason' | 'preview'>

export type OptionView = { label: string; detail: string }

export type QuestionView = {
  id: string
  header: string
  question: string
  options: OptionView[]
  multiple: boolean
  other: boolean
  secret: boolean
}

export type QuestionsView = { id: string; questions: QuestionView[] }

export type QueuedView = {
  paths?: string[]
  held?: boolean
  id: string
  text: string
  /** Pictures sent with it. */
  images: number
  /** Shown before the computer confirmed it; it cannot be moved or sent yet. */
  pending: boolean
}

export type PlanView = { text: string; status: 'pending' | 'running' | 'done' }

export type ChangesView = { files: number; added: number; removed: number }

export type ThreadMetaView = {
  turnAction: { turnId: string; undone: boolean; putBack: boolean; busy: boolean } | null
  now: {
    words: string
    since: number
    steps: number
    countText: string
    after: string | null
  } | null
  id: string
  title: string
  projectName: string | null
  projectPath: string | null
  pinned: boolean
  archived: boolean
  status: 'loading' | 'ready' | 'error'
  error: string | null
  running: boolean
  /**
   * The app the running turn runs in, outside Syntax (the provider's CLI or own
   * app); only it can stop the turn. Null when Syntax runs it, or nothing runs.
   */
  elsewhere: string | null
  /** The agent works but nothing streams yet: show that it is busy. */
  waiting: boolean
  hasOlder: boolean
  loadingOlder: boolean
  setup: SetupView
  approval: ApprovalView | null
  questions: QuestionsView | null
  queue: QueuedView[]
  canSteer: boolean
  plan: PlanView[]
  changes: ChangesView | null
}

/**
 * One update to an open chat. `rows` holds only rows that changed since the
 * last update; `order` is present when rows were added, removed or moved.
 */
export type ThreadPatch = {
  meta: ThreadMetaView
  rows: RowView[]
  order: string[] | null
  /** True when this update replaces everything shown (a fresh read). */
  reset: boolean
}

export type NewChatView = {
  projectPath: string | null
  projectName: string | null
  isolate: boolean
  setup: SetupView
}

/** What the native screens ask for. Requests carry an id and expect `resolve`. */
export type Action =
  | { type: 'alerts.pause' | 'alerts.resume' | 'alerts.refresh' }
  | {
      type: 'commands.list'
      sourceKey: string
      projectPath: string
      threadId?: string
      before: string
    }
  | { type: 'search'; query: string; projectPath?: string; more: boolean }
  | { type: 'pair'; link: string; confirmed?: boolean; name?: string }
  | { type: 'computer.switch'; key: string }
  | { type: 'pair.cancel' }
  | { type: 'forget'; owner: string }
  | { type: 'reconnect' }
  | { type: 'attachment.read'; threadId: string; path: string }
  | { type: 'computer.rename'; name: string }
  | { type: 'refresh' }
  | { type: 'thread.open' | 'thread.resend' | 'thread.close'; threadId: string; opening: string }
  | { type: 'thread.loadOlder'; threadId: string }
  | { type: 'thread.sendCheck'; threadId: string; row: string; owner: string }
  /** A step or a run of steps in a row was opened (`step:<id>`, or the run's id). */
  | { type: 'thread.step'; threadId: string; row: string; part: string }
  | {
      type: 'thread.send'
      threadId: string
      text: string
      attachments: string[]
      submissionId?: string
      owner?: string
    }
  | { type: 'delivery.check'; threadId: string; submissionId: string; owner: string }
  | { type: 'newChat.prepare'; projectPath: string; owner: string }
  | { type: 'thread.stop'; threadId: string; requestId?: string }
  /** `seen` is what the panel showed; an engine may ask something else under the same id. */
  | {
      type: 'thread.decide'
      threadId: string
      approvalId: string
      seen: ApprovalSeen
      decision: ApprovalDecision
    }
  | {
      type: 'thread.answer'
      threadId: string
      requestId: string
      answers: Record<string, string[]>
    }
  | { type: 'thread.steer'; threadId: string; queuedId: string }
  | { type: 'thread.unqueue'; threadId: string; queuedId: string }
  | { type: 'thread.setAccess'; threadId: string; access: ApprovalMode }
  | { type: 'thread.setModel'; threadId: string; sourceKey: string; model: string }
  | { type: 'thread.setEffort'; threadId: string; effort: string }
  | { type: 'thread.setTier'; threadId: string; tier: string | null }
  | { type: 'thread.reorderQueued'; threadId: string; queuedId: string; index: number }
  | { type: 'thread.editQueued'; threadId: string; queuedId: string }
  | { type: 'thread.pin'; threadId: string; pinned: boolean }
  | { type: 'thread.archive'; threadId: string }
  | { type: 'thread.restore'; threadId: string }
  | { type: 'thread.rename'; threadId: string; title: string }
  | { type: 'thread.diff'; threadId: string }
  | { type: 'newChat.open'; projectPath: string | null }
  | {
      type: 'newChat.set'
      projectPath?: string
      isolate?: boolean
      sourceKey?: string
      model?: string
      effort?: string
      tier?: string | null
      access?: ApprovalMode
    }
  | {
      type: 'newChat.start'
      text: string
      attachments: string[]
      owner?: string
      prepared?: { projectPath: string; threadId: string; submissionId: string }
    }
  | { type: 'project.browse'; path: string | null }
  | { type: 'project.add'; path: string }
  | { type: 'attach'; mimeType: string; data: string }
