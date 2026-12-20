/**
 * What a chat is doing, for the desktop shell's signals (`ChatSummary.activity`): the classic
 * client's sidebar status, which those signals were built on. What has happened since the
 * server's list was read comes first, in the order `stateOf` uses (what waits for you, then
 * running, then a failure); otherwise the server's own status for the chat.
 */
import type { ChatActivity } from '@yolren/contracts'
import type { ServerSession } from '../core/types'
import type { Live } from '../chat/summary'

export function activityOf(
  session: Pick<ServerSession, 'status' | 'running' | 'runningElsewhere'>,
  live: Live | undefined,
): ChatActivity | undefined {
  if (live) {
    if (live.approvals.size > 0) return 'approval'
    if (live.inputs.size > 0) return 'input'
    if (live.running && !live.stopping) return 'working'
    if (live.starting && !live.stopping) return 'starting'
    if (live.failed) return 'failed'
    return undefined
  }
  switch (session.status) {
    case 'starting':
    case 'working':
    case 'queued':
    case 'approval':
    case 'input':
    case 'failed':
      return session.status
    case 'ready':
    case 'idle':
      return undefined
    default:
      return session.running || session.runningElsewhere ? 'working' : undefined
  }
}

/** The field for a summary: none at rest, so a chat at rest reads as it did before. */
export function activityField(
  session: Pick<ServerSession, 'status' | 'running' | 'runningElsewhere'>,
  live: Live | undefined,
): { activity?: ChatActivity } {
  const activity = activityOf(session, live)
  return activity ? { activity } : {}
}
