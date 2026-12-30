/**
 * What the desktop shell is told about the chats, as the classic client told it
 * (apps/web/src/chat-notifications.ts, app-update-install.ts and bridge.ts):
 *
 * - the chats that aren't at rest (working, waiting on an approval or a question, failed),
 *   from which the shell keeps the badge on the Dock or taskbar icon while the window is
 *   away (apps/desktop/src/chat-attention.ts). The system notifications stay the page's own
 *   (chat/store.ts), so the shell is told to show none;
 * - how many chats are at work, in a turn or with what goes on after it: a quit that begins
 *   while any is installs no update;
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
import { helpersAsking } from './chat/background-words'
import { COMMAND_AWAKE_MS, holds } from './engine/shell/background'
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
  const activity = activityOf(chat)
  // One of its helpers waits for you, while its agent works or rests.
  const asks = chat.waiting?.find((one) => one.helper !== undefined)
  if (asks && activity !== 'approval' && activity !== 'input')
    return asks.kind === 'question' ? 'input' : 'approval'
  switch (activity) {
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
      // Its helpers go on, and with them its work; a command left running doesn't say so.
      return chat.background?.agents ? 'working' : undefined
  }
}

/** Inside a turn, also while it waits on you; not prompts that only wait for one. */
const RUNNING = new Set<ChatActivity | undefined>(['starting', 'working', 'approval', 'input'])
/** An agent at work: not one waiting on you, nothing computes until you answer. */
const WORKING = new Set<ChatActivity | undefined>(['starting', 'working'])

/** Chats with a turn under way, or whose helpers or commands go on after it (a restart would end
    them too), side chats and the editor's included. */
export const runningCount = (chats: readonly ChatSummary[]): number => runningChats(chats).running

/** Whether a chat that a restart cuts off waits for you after it, as the server decides then
    (apps/server/src/orchestrator.ts, what holds a chat after a crash): the update must not
    promise that it goes on. */
function waitsAfterRestart(chat: ChatSummary, activity: ChatActivity | undefined): boolean {
  if (activity === 'working') return false
  // It waits for your answer, or your message has not reached its agent yet and is queued then.
  if (RUNNING.has(activity)) return true
  // At rest, with a command it left running: not behind a Stop, a failure, a plan or messages.
  return (
    activity !== undefined ||
    chat.ended?.cut === true ||
    chat.waiting?.some((one) => one.kind === 'plan') === true
  )
}

/** The same count, and how many of them wait for you after a restart. */
function runningChats(chats: readonly ChatSummary[]): { running: number; asking: number } {
  let running = 0
  let asking = 0
  for (const chat of chats) {
    const activity = activityOf(chat)
    if (!RUNNING.has(activity) && !chat.background?.busy) continue
    running += 1
    if (waitsAfterRestart(chat, activity)) asking += 1
  }
  return { running, asking }
}

/** Whether a chat keeps the computer awake: its agent works, or its helpers or commands go on
    after the turn (a command for a while: background.ts). One waiting on you does only while
    more helpers go on than ask: the rest of it moves once you answer. So does one at rest whose
    helpers go on, and ask in conversations of their own. */
function keepsAwake(chat: ChatSummary, now: number): boolean {
  const activity = activityOf(chat)
  if (activity === 'approval' || activity === 'input') {
    const asks = chat.waiting?.filter((one) => one.kind !== 'plan').length ?? 0
    return (chat.background?.agents ?? 0) > Math.max(asks, 1)
  }
  const { background } = chat
  const moving = background && {
    ...background,
    agents: Math.max(0, background.agents - helpersAsking(chat)),
  }
  return WORKING.has(activity) || holds(moving, now, COMMAND_AWAKE_MS)
}

/** Chats the computer stays awake for. */
export function awakeCount(chats: readonly ChatSummary[], now = Date.now()): number {
  let count = 0
  for (const chat of chats) if (keepsAwake(chat, now)) count += 1
  return count
}

/** Chats whose agent is in a turn and works, side chats and the editor's included. */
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
  /** The running count, and how many of them wait for an answer, for the update (updates.ts). */
  onRunning?: (count: number, asking: number) => void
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
  let asking: number | undefined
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
    const now = runningChats(chats)
    if (now.running !== running) bridge.reportRunningAgents?.(now.running)
    if (now.running !== running || now.asking !== asking) deps.onRunning?.(now.running, now.asking)
    running = now.running
    asking = now.asking
    const nowWorking = awakeCount(chats)
    if (nowWorking !== working) {
      working = nowWorking
      const tell = bridge.reportWorkingAgents
      if (tell) {
        tell(nowWorking)
        stopEvery(repeat)
        // Counted again each time: a command that grew old meanwhile keeps nothing awake.
        repeat =
          nowWorking > 0
            ? every(() => {
                if (latest && awakeCount(latest) !== nowWorking) report()
                else tell(nowWorking)
              }, WORKING_REPEAT_MS)
            : undefined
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
