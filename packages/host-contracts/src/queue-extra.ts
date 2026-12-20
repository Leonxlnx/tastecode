/**
 * Your messages that wait while a turn runs, on TasteCode's server: the window can take one
 * back (to remove it, or to change it in the chat box), put them in another order, or hand
 * one to the agent now, in the middle of its turn ("steer"). The desktop host's own chats
 * have none of it: their messages go together when the turn ends.
 */

export type QueueClientMessage =
  /** Takes a waiting message of yours (`item`) back: answered with `chat.unqueued`. One that
      has gone to the agent meanwhile can't be, and stays. */
  | { type: 'chat.unqueue'; id: string; chat: string; item: string }
  /** Moves a waiting message one place earlier or later; `chat.queue` then says the order. */
  | { type: 'chat.moveQueued'; chat: string; item: string; direction: 'up' | 'down' }
  /** Hands a waiting message to the agent now, into the turn under way (or, after a Stop
      that held the queue, as a turn of its own). Only where `chat.queue` says `steer`. */
  | { type: 'chat.steer'; chat: string; item: string }

export type QueueHostMessage =
  /** The chat's waiting messages, by their items' ids, in the order they'll go; `steer`:
      one can be handed to the agent now (`chat.steer`). Told when a chat is opened and on
      every change. `held`: a Stop holds them until you send again; false while they go one
      per turn; absent where the server does not say. */
  | { type: 'chat.queue'; chat: string; items: string[]; steer: boolean; held?: boolean }
  /** Whether a waiting message was taken back (`chat.unqueue`), or why not. */
  | { type: 'chat.unqueued'; id: string; ok: boolean; error?: string }
