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
  FeedbackStatus,
} from '@yolren/contracts'
import { host } from '../../host'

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

type Sent = Extract<FeedbackHostMessage, { type: 'feedback.sent' }>
type Previewed = Extract<FeedbackHostMessage, { type: 'feedback.previewed' }>

let status: FeedbackStatus = { known: !host.engine, enabled: false }
let request: FeedbackRequest | undefined
let opened = 0
let snapshot = { status, request }
const listeners = new Set<() => void>()
const previews = new Map<string, (answer: Previewed) => void>()
const sends = new Map<string, (answer: Sent) => void>()
let nextPreview = 0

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

/** The exact text a draft would send, paths and secrets taken out, or why there's none. */
export function previewFeedback(draft: FeedbackDraft): Promise<Previewed> {
  const id = `preview-${++nextPreview}`
  return new Promise((resolve) => {
    previews.set(id, resolve)
    host.send({ type: 'feedback.preview', id, draft })
  })
}

/** Sends a draft under its id (a new UUID per draft; the same one again after a lost answer). */
export function sendFeedback(id: string, draft: FeedbackDraft): Promise<Sent> {
  return new Promise((resolve) => {
    sends.set(id, resolve)
    host.send({ type: 'feedback.send', id, draft })
  })
}
