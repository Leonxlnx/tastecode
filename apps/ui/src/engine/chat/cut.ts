/**
 * A turn that Stop ended in the window, from the press until the server says that it has ended.
 * The server hears of a Stop only as soon as it gets to it, and its agent goes on until then:
 * words and steps went on coming in under a chat the person had stopped.
 */
import type { ChatItem } from '@yolren/contracts'
import type { DomainEvent } from '../core/dev'
import { isAppAsk } from './summary'

type Asked = Extract<DomainEvent, { type: 'approval.requested' | 'user_input.requested' }>

export class CutTurn {
  /** More of it was written or done than is shown here. */
  missed = false
  /** What was asked since. What is still open once the server has ended the turn is another's to
      ask (a helper that goes on), and is shown then. */
  readonly asked = new Map<string, Asked>()

  /** `running`: its items that had not ended at the press. */
  constructor(
    readonly id: string,
    private readonly running: ReadonlySet<string>,
  ) {}

  /** Whether an event is of this turn and came too late to be shown. */
  late(
    event: DomainEvent,
    known: { has(id: string): boolean },
    rowOf: (id: string) => ChatItem | undefined,
  ): boolean {
    switch (event.type) {
      case 'item.started':
      case 'item.completed': {
        const { item } = event
        // What you said is shown wherever it went.
        if (item.turnId !== this.id || (item.type === 'message' && item.role === 'user'))
          return false
        // One that had ended by then is only told again; a helper in the background goes on.
        if (known.has(item.id) && !this.running.has(item.id)) return false
        const cutOff = event.type === 'item.completed' && item.status !== 'completed'
        const row = rowOf(item.id)
        if (!cutOff && !(row?.kind === 'text' && row.text === item.text)) this.missed = true
        return true
      }
      case 'approval.requested':
      case 'user_input.requested':
        if (isAppAsk(event.request.id)) return false
        this.asked.set(event.request.id, event)
        return true
      case 'approval.resolved':
      case 'user_input.resolved':
        return this.asked.delete(event.id)
      case 'approval.review.started':
      case 'plan.updated':
        return true
      default:
        return false
    }
  }

  /** Whether an event says that it is over on the server too. */
  endedBy(event: DomainEvent): boolean {
    if (event.type === 'turn.completed') return event.turnId === this.id
    return event.type === 'thread.error' || event.type === 'turn.started'
  }
}
