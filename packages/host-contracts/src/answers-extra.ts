/**
 * What TasteCode's server says about a question and a refused message beyond the desktop
 * host's words: whether a question takes words of your own, and a message handed back to the
 * box it was written in. Every field is optional, so the desktop host (which says none of
 * it) still fits.
 */
import type { ChatKind, ChatPart } from './index'

/** What a question takes beyond its options (`ChatQuestion`). */
export type ChatQuestionExtras = {
  /** Words of your own may be the answer: one more choice after the options, or (a question
      with none) the only way to answer. */
  other?: boolean
  /** What's typed is hidden, as it's typed and once given (a password, a key). */
  secret?: boolean
}

/** A message the host didn't take, handed back to the box it was written in so nothing is
    lost: `chat` is the chat it went to, `why` says why in words to show beside it. `gone`:
    it was to start that chat, which isn't there after all (its box is New chat's, or for a
    chat of a `kind`, that kind's own). */
export type ChatDraftMessage = {
  type: 'chat.draft'
  chat: string
  parts: ChatPart[]
  why: string
  gone?: boolean
  kind?: ChatKind
  /** Sent before what its box holds now was written (the app closed since): it goes above that. */
  earlier?: true
  /** The message's own id, where it may still turn up in the chat: `chat.draftSent` says so. */
  item?: string
}

/** A message handed back (`item`) was taken after all: the connection went while the host was
    still starting its agent. What was put in the box goes again, or it would be sent twice. */
export type ChatDraftSentMessage = { type: 'chat.draftSent'; chat: string; item: string }
