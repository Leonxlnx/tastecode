/**
 * Feedback as the window knows it: whether this build can send it, and the sheet when it's
 * open (Feedback.tsx). A small store outside React, read with useFeedback(), fed by the
 * engine's `feedback.*` answers (engine/feedback/service.ts), which come from TasteCode's
 * server. The sheet opens from Help › Send feedback in the profile menu, search's
 * "Send feedback…" and the chat box's `/feedback`, each only when this build can send it.
 *
 * Without a server to ask (a plain browser with no engine) there's no feedback, and nothing
 * offers it.
 */
import { useSyncExternalStore } from 'react'
import type {
  FeedbackDraft,
  FeedbackFrom,
  FeedbackHostMessage,
  FeedbackKind,
  FeedbackStatus,
} from '@yolren/contracts'
import { host } from '../../host'
import { showNotice } from '../sidebar/store'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** What opened the sheet, and what it starts with. A new `id` per opening: a fresh draft. */
export type FeedbackRequest = {
  id: number
  from: FeedbackFrom
  message?: string
  chat?: string
  error?: FeedbackDraft['error']
}

/** A message written and not sent: the sheet opens with it again. `submission`: the id of a
    send whose answer isn't known; sent again under it, the server takes it once. */
export type KeptFeedback = {
  kind: FeedbackKind
  message: string
  email: string
  submission?: string
}

/** The server's longest message (`FEEDBACK_MESSAGE_MAX`). */
export const FEEDBACK_MAX = 4000

export type Sent = Extract<FeedbackHostMessage, { type: 'feedback.sent' }>
type Previewed = Extract<FeedbackHostMessage, { type: 'feedback.previewed' }>

let status: FeedbackStatus = { known: !host.engine, enabled: false }
let request: FeedbackRequest | undefined
let opened = 0
let snapshot = { status, request }
const listeners = new Set<() => void>()
const previews = new Map<string, (answer: Previewed) => void>()
const sends = new Map<string, (answer: Sent) => void>()
let nextPreview = 0
/** Oldest first. A text whose send wasn't answered stays one of its own: only the same text is
    sent again under its id. */
let kept: readonly KeptFeedback[] = []
/** The send under way, and the opening of the sheet that says how it ends. */
let sending: { answer: Promise<Sent>; shownBy: number | undefined } | undefined

export const NOT_SENT = 'Your feedback wasn’t sent. Your text is still in Send feedback.'

const changed = () => {
  snapshot = { status, request }
  for (const listener of listeners) listener()
}

if (host.engine) {
  host.on((message) => {
    if (message.type === 'feedback.status') {
      status = message.status
      changed()
    } else if (message.type === 'feedback.previewed') {
      previews.get(message.id)?.(message)
      previews.delete(message.id)
    } else if (message.type === 'feedback.sent') {
      sends.get(message.id)?.(message)
      sends.delete(message.id)
    }
  })
  // Asked once at the start, so search and the menus know at once whether to offer it.
  host.send({ type: 'feedback.watch' })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useFeedback = () => useSyncExternalStore(subscribe, () => snapshot)

/** This build can send feedback: the ways in show. */
export const canSendFeedback = () => status.enabled

/**
 * Opens the sheet, when this build can send feedback. Says whether it did. `/feedback` is
 * the one way in that's always listed (the chat box's commands are fixed), so typed in a build
 * that can't send feedback it opens the sheet anyway, to say so.
 */
export function openFeedback(
  from: FeedbackFrom,
  start: Omit<FeedbackRequest, 'id' | 'from'> = {},
): boolean {
  if (!host.engine || (!status.enabled && from !== 'slash_command')) return false
  request = { id: ++opened, from, ...start }
  changed()
  // A wait that started earlier is counted from the server's newest word.
  host.send({ type: 'feedback.check' })
  return true
}

export function closeFeedback() {
  if (!request) return
  request = undefined
  changed()
}

/** The text the sheet opens with. One whose send wasn't answered comes first: it says how that
    ends. */
export const keptFeedback = () => kept.findLast((one) => one.submission) ?? kept.at(-1)

/** Keeps what the sheet closed with, in place of the kept text it had opened with (`held`);
    nothing written, or sent, keeps nothing of it. Another text that is kept stays: the new one
    goes under it, or is kept beside it where the two are too long for one message. Answers what
    the text is kept as. */
export function keepFeedback(
  draft: KeptFeedback | undefined,
  held?: KeptFeedback,
): KeptFeedback | undefined {
  const others = kept.filter((one) => one !== held)
  kept = others
  if (!draft?.message.trim()) return undefined
  const above = draft.submission ? undefined : others.findLast((one) => !one.submission)
  const message = above ? `${above.message}\n\n${draft.message}` : draft.message
  if (!above || message.length > FEEDBACK_MAX) {
    kept = [...others, draft]
    return draft
  }
  const both = { ...above, message, email: draft.email || above.email }
  kept = others.map((one) => (one === above ? both : one))
  return both
}

/** The send still under way when the sheet opens again: this opening says how it ends. */
export function resumeSend(opening: number): Promise<Sent> | undefined {
  if (sending) sending.shownBy = opening
  return sending?.answer
}

/** The exact text a draft would send, paths and secrets taken out, or why there's none. */
export function previewFeedback(draft: FeedbackDraft): Promise<Previewed> {
  const id = `preview-${++nextPreview}`
  return new Promise((resolve) => {
    previews.set(id, resolve)
    host.send({ type: 'feedback.preview', id, draft })
  })
}

/** Sends a draft under its id (a new UUID per draft; the same one again after a lost answer).
    Closed before the answer, the sheet can't say it: a text that arrived isn't kept, and one
    that didn't is said in the sidebar's foot. */
export function sendFeedback(id: string, draft: FeedbackDraft): Promise<Sent> {
  const answer = new Promise<Sent>((resolve) => {
    sends.set(id, resolve)
    host.send({ type: 'feedback.send', id, draft })
  })
  const mine = { answer, shownBy: request?.id }
  sending = mine
  return answer.then((said) => {
    if (sending === mine) sending = undefined
    const shown = request !== undefined && request.id === mine.shownBy
    const held = kept.find((one) => one.submission === id)
    if (!shown && held) {
      if (said.ok) keepFeedback(undefined, held)
      else if (!said.lost)
        keepFeedback({ kind: held.kind, message: held.message, email: held.email }, held)
    }
    if (!shown && !said.ok) showNotice(NOT_SENT)
    return said
  })
}
