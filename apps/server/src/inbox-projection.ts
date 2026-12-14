import type { DomainEvent } from '@harness/contracts'
import { inEveryProductName } from './earlier-product-names.js'

/**
 * What the store adds, as the server starts again, after it ended a turn its last run left
 * open (as interrupted): its `RESTART_INTERRUPTION_MESSAGE`, in the wording of every product
 * name a stored chat may hold. The turn was cut, not failed: the chat reads as stopped, as
 * the chat itself shows it.
 */
const RESTART_NOTICES = new Set(
  inEveryProductName(
    (name) => `Turn interrupted: ${name} restarted. Send a new message to continue.`,
  ),
)

export type InboxProjection = {
  approvals?: Set<string> | undefined
  inputs?: Set<string> | undefined
  last: 'idle' | 'failed'
  /** Its last turn was cut when the app closed (the restart notice), until another ends. */
  stopped?: true | undefined
}

export function emptyInboxProjection(): InboxProjection {
  return { last: 'idle' }
}

export function isEmptyInboxProjection(projection: InboxProjection): boolean {
  return (
    projection.last === 'idle' && !projection.approvals && !projection.inputs && !projection.stopped
  )
}

export function affectsInboxProjection(event: DomainEvent): boolean {
  return (
    event.type === 'approval.requested' ||
    event.type === 'approval.resolved' ||
    event.type === 'user_input.requested' ||
    event.type === 'user_input.resolved' ||
    event.type === 'thread.error' ||
    event.type === 'turn.completed'
  )
}

export function applyInboxProjectionEvent(projection: InboxProjection, event: DomainEvent): void {
  if (event.type === 'approval.requested') {
    ;(projection.approvals ??= new Set()).add(event.request.id)
  }
  if (event.type === 'approval.resolved' && projection.approvals?.delete(event.id)) {
    if (projection.approvals.size === 0) delete projection.approvals
  }
  if (event.type === 'user_input.requested') {
    ;(projection.inputs ??= new Set()).add(event.request.id)
  }
  if (event.type === 'user_input.resolved' && projection.inputs?.delete(event.id)) {
    if (projection.inputs.size === 0) delete projection.inputs
  }
  if (event.type === 'thread.error') {
    if (RESTART_NOTICES.has(event.message)) {
      projection.stopped = true
    } else {
      projection.last = 'failed'
      delete projection.stopped
    }
  }
  if (event.type === 'turn.completed') {
    projection.last = event.status === 'failed' ? 'failed' : 'idle'
    delete projection.stopped
  }
}
