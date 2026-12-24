import { randomUUID } from 'node:crypto'
import type { ApprovalDecision, DomainEvent } from '@harness/contracts'
import type { ApprovalClient } from './computer-use/broker.js'

/** Every approval id the app asks with for itself starts with this. */
export const APP_ASK_PREFIX = 'app-ask-'

/** What a client elsewhere is told when it tries to allow one. */
export const APP_ASK_ON_DESKTOP_ONLY = 'This can only be allowed in the app on the computer.'

/** An "allow" for one of the app's own questions from a client that is not this computer's window. */
export class AppAskRefusedError extends Error {
  constructor() {
    super(APP_ASK_ON_DESKTOP_ONLY)
    this.name = 'AppAskRefusedError'
  }
}

export type AppAsk = {
  id: string
  /** True once the user allowed it; false when they said no, or it was taken back. */
  answered: Promise<boolean>
  /** Takes the question off the chat; nothing happens when it was answered. */
  withdraw(): void
}

/**
 * Questions the app asks for itself in a chat, about something that outlives the turn: a
 * schedule an agent wants, the next step of a run. Unlike an agent's own approvals they stay
 * when the turn ends, until the user answers, stops or closes the chat, or the app closes.
 *
 * What they allow starts agents later with nobody there, so only the app's own window on this
 * computer may say yes, as for schedules themselves; a phone may say no.
 */
export class AppAsks {
  #record: (threadId: string, event: DomainEvent) => void
  #open = new Map<string, { threadId: string; settle: (allowed: boolean) => void }>()

  constructor(record: (threadId: string, event: DomainEvent) => void) {
    this.#record = record
  }

  ask(threadId: string, reason: string): AppAsk {
    const id = `${APP_ASK_PREFIX}${randomUUID()}`
    let resolve: (allowed: boolean) => void = () => {}
    const answered = new Promise<boolean>((done) => {
      resolve = done
    })
    const settle = (allowed: boolean) => {
      if (!this.#open.delete(id)) return
      this.#record(threadId, { type: 'approval.resolved', id })
      resolve(allowed)
    }
    this.#open.set(id, { threadId, settle })
    this.#record(threadId, {
      type: 'approval.requested',
      request: { id, kind: 'permissions', reason, createdAt: Date.now() },
    })
    return { id, answered, withdraw: () => settle(false) }
  }

  /**
   * The user's answer. Returns false for an approval that is not one of these, so the
   * orchestrator hands it to the chat's agent instead.
   */
  answer(
    threadId: string,
    approvalId: string,
    decision: ApprovalDecision,
    client: ApprovalClient,
  ): boolean {
    if (!approvalId.startsWith(APP_ASK_PREFIX)) return false
    const open = this.#open.get(approvalId)
    // A late answer to one that already ended stays here; no agent knows its id.
    if (!open || open.threadId !== threadId) return true
    const allowed = decision === 'approve' || decision === 'approve-session'
    if (allowed && client !== 'desktop') throw new AppAskRefusedError()
    open.settle(allowed)
    return true
  }

  /** The chat was stopped, closed or deleted: what it still asks is taken back. */
  withdrawAll(threadId: string): void {
    for (const open of [...this.#open.values()]) if (open.threadId === threadId) open.settle(false)
  }
}
