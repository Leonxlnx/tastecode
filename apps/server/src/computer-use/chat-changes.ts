import type { MethodName } from '@harness/contracts'
import { COMPUTER_APPROVAL_PREFIX } from './broker.js'

/**
 * Requests that name a chat (`threadId`) and only read it. Every other request that names a
 * chat does something to it: from anywhere but the app's proven window, that takes back the
 * chat's computer-use permission first (turn and "Always"), so its next action asks again at
 * the computer. Unlisted is a change: a new method that names a chat withdraws until it is
 * listed here.
 */
export const CHAT_READS: ReadonlySet<MethodName> = new Set<MethodName>([
  'attachments.read',
  'backgroundModel.generateCommitMessage',
  'backgroundModel.generateTitle',
  'commands.list',
  'pullRequests.forCheckout',
  'thread.changedSince',
  'thread.changesSince',
  'thread.checkpoints',
  'thread.diff',
  'thread.history',
  'thread.item',
  'thread.queue',
  'thread.seenChanges',
  'thread.settings',
  'thread.subagentTranscript',
  'thread.subagents',
  'thread.turnDiff',
  'thread.unsavedWork',
  'thread.until',
  'usage.summary',
  'workspace.diff',
])

/**
 * The chat a request does something to, or undefined when it names none or only reads it.
 * One answer is not a change: a no or a stop to a computer-use ask, which the broker takes from
 * any client (and refuses as a yes from anywhere but the computer).
 */
export function chatChangedBy(method: MethodName, params: unknown): string | undefined {
  if (CHAT_READS.has(method) || typeof params !== 'object' || params === null) return undefined
  const { threadId, approvalId } = params as { threadId?: unknown; approvalId?: unknown }
  if (typeof threadId !== 'string' || threadId === '') return undefined
  if (
    method === 'thread.respondToApproval' &&
    typeof approvalId === 'string' &&
    approvalId.startsWith(COMPUTER_APPROVAL_PREFIX)
  ) {
    return undefined
  }
  return threadId
}
