/**
 * What the desktop shell is told about the chats, as the classic client told it
 * (apps/web/src/chat-notifications.ts, app-update-install.ts and bridge.ts):
 *
 * - the chats that aren't at rest (working, waiting on an approval or a question, failed),
 *   from which the shell keeps the badge on the Dock or taskbar icon while the window is
 *   away (apps/desktop/src/chat-attention.ts). The system notifications stay the page's own
 *   (chat/store.ts), so the shell is told to show none;
 * - how many chats run a turn: a quit that begins while any does installs no update;
 * - how many chats have an agent at work: the computer stays awake meanwhile. Sent when it
 *   changes and repeated every few minutes while above zero, because the shell lets go of a
 *   count nobody has renewed for hours (a page that hung) and must not do so in a long turn.
 *
 * It reads the chat list the sidebar draws (`chat.list`), which changes on status changes,
 * never on streamed text: nothing here is on the per-delta path. Several lists in one task
 * make one report, and a report that says what the last one said isn't sent again.
 *
 * Every agent and API connection counts the same: only the chat's activity is read.
 */
import type { ChatActivity, ChatSummary } from '@yolren/contracts'
import { isMuted } from './features/sidebar/muted'
import type {
  ChatAttentionReport,
  ChatNotificationMode,
  ReportedChat,
  ReportedChatState,
  ShellBridge,
} from './shell'

/** How often a page with working chats repeats their count to the shell. */
export const WORKING_REPEAT_MS = 5 * 60_000

/** What a chat is doing: its activity, or for one the window made and the server hasn't
    listed yet, its state. */
function activityOf(chat: ChatSummary): ChatActivity | undefined {
  if (chat.activity) return chat.activity
  if (chat.state === 'running') return 'starting'
  if (chat.state === 'waiting') return 'approval'
  if (chat.state === 'failed') return 'failed'
  return undefined
}

/** What the shell's notifications care about; undefined is at rest. */
export function reportedState(chat: ChatSummary): ReportedChatState | undefined {
  switch (activityOf(chat)) {
    case 'starting':
    case 'working':
    case 'queued':
      return 'working'
    case 'approval':
      return 'approval'
    case 'input':
      return 'input'
    case 'failed':
      return 'failed'
    default:
      return undefined
  }
}

/** Inside a turn, also while it waits on you; not prompts that only wait for one. */
const RUNNING = new Set<ChatActivity | undefined>(['starting', 'working', 'approval', 'input'])
/** An agent at work: not one waiting on you, nothing computes until you answer. */
const WORKING = new Set<ChatActivity | undefined>(['starting', 'working'])

/** Chats with a turn under way, side chats and the editor's included. */
export function runningCount(chats: readonly ChatSummary[]): number {
  let count = 0
  for (const chat of chats) if (RUNNING.has(activityOf(chat))) count += 1
  return count
}

/** Chats whose agent works, side chats and the editor's included. */
export function workingCount(chats: readonly ChatSummary[]): number {
  let count = 0
  for (const chat of chats) if (WORKING.has(activityOf(chat))) count += 1
  return count
}

/**
 * The chats that aren't at rest. Only the sidebar's: a side chat or the editor's agent is
 * watched where it was asked, as the page's own notifications do (chat/store.ts).
 */
export function attentionReport(
  chats: readonly ChatSummary[],
  mode: ChatNotificationMode,
): ChatAttentionReport {
  const reported: ReportedChat[] = []
  const seen = new Set<string>()
  for (const chat of chats) {
    if (chat.kind || seen.has(chat.id)) continue
    const state = reportedState(chat)
    if (!state) continue
    seen.add(chat.id)
    reported.push({
      id: chat.id,
      title: chat.title,
      state,
      ...(isMuted(chat.id) ? { muted: true } : {}),
    })
  }
  return { mode, chats: reported }
}

/** Equal reports say the same thing, so the second need not be sent. */
export function sameReport(left: ChatAttentionReport | undefined, right: ChatAttentionReport) {
  if (!left || left.mode !== right.mode || left.chats.length !== right.chats.length) return false
  for (let at = 0; at < right.chats.length; at += 1) {
    const a = left.chats[at]!
    const b = right.chats[at]!
    if (a.id !== b.id || a.state !== b.state || a.title !== b.title) return false
  }
  return true
}

/**
 * The page's notification level (Settings › General) in the shell's words. The page shows its
 * own notifications (chat/store.ts), so the shell only badges the icon; Off is off for both.
 */
export function modeOf(level: 'all' | 'needs-you' | 'off'): ChatNotificationMode {
  return level === 'off' ? 'off' : 'badge-only'
}

export type ChatSignals = {
  /** The chat list as the sidebar has it now (`chat.list`). */
  list(chats: readonly ChatSummary[]): void
  /** Stops repeating the working count. */
  dispose(): void
}

/**
 * Reports to the shell from the lists it's given. Nothing is reported before the first
 * list: an empty first report would read as every running chat finishing.
 */
export function createChatSignals(deps: {
  bridge: Pick<ShellBridge, 'reportChatAttention' | 'reportRunningAgents' | 'reportWorkingAgents'>
  /** The notification mode, read at each report. */
  mode: () => ChatNotificationMode
  /** The running count, for the update that waits for running chats (updates.ts). */
  onRunning?: (count: number) => void
  setIntervalFn?: typeof setInterval
  clearIntervalFn?: typeof clearInterval
}): ChatSignals {
  const { bridge } = deps
  const every = deps.setIntervalFn ?? setInterval
  const stopEvery = deps.clearIntervalFn ?? clearInterval
  let latest: readonly ChatSummary[] | null = null
  let owed = false
  let sent: ChatAttentionReport | undefined
  let running: number | undefined
  let working: number | undefined
  let repeat: ReturnType<typeof setInterval> | undefined
  let disposed = false

  function report() {
    owed = false
    const chats = latest
    if (!chats || disposed) return
    const attention = attentionReport(chats, deps.mode())
    if (!sameReport(sent, attention)) {
      sent = attention
      bridge.reportChatAttention?.(attention)
    }
    const nowRunning = runningCount(chats)
    if (nowRunning !== running) {
      running = nowRunning
      bridge.reportRunningAgents?.(nowRunning)
      deps.onRunning?.(nowRunning)
    }
    const nowWorking = workingCount(chats)
    if (nowWorking !== working) {
      working = nowWorking
      const tell = bridge.reportWorkingAgents
      if (tell) {
        tell(nowWorking)
        stopEvery(repeat)
        repeat = nowWorking > 0 ? every(() => tell(nowWorking), WORKING_REPEAT_MS) : undefined
      }
    }
  }

  return {
    list(chats) {
      latest = chats
      if (owed) return
      owed = true
      queueMicrotask(report)
    },
    dispose() {
      disposed = true
      stopEvery(repeat)
      repeat = undefined
    },
  }
}
