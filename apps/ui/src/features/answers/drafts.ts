/**
 * Messages the host didn't take (`chat.draft`), waiting for the box they were written in:
 * a chat's own, or, for a chat that wasn't started after all, New chat's. Nothing typed is
 * lost: the words and attachments go back into that box as they were sent
 * (DraftBack.tsx), as TasteCode's classic client hands a refused prompt back to its
 * composer.
 */
import { CREATIFY_PATH, type ChatDraftMessage, type ChatPart } from '@yolren/contracts'
import { host } from '../../host'
import { setCreatify } from '../composer/creatify'
import { keepDraft, keptDraft } from '../drafts/kept'
import { keepPath } from './paths'

// Holds the window's state: a hot update reloads the page instead (the chat store does).
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** New chat's box: the key for a chat that wasn't started. */
const NEW_CHAT = ''

const waiting = new Map<string, ChatDraftMessage>()
const listeners = new Set<() => void>()

/** Two refused before the box took the first: one after the other, a blank line between. */
function joined(first: ChatDraftMessage, then: ChatDraftMessage): ChatDraftMessage {
  return { ...then, parts: [...first.parts, { text: '\n\n' }, ...then.parts] }
}

/** Creatify's marker is no file: the box gets its switch back on instead of a chip for it. */
function withoutMarker(message: ChatDraftMessage): ChatDraftMessage {
  const parts = message.parts.filter(
    (part) => !('file' in part && part.file.path === CREATIFY_PATH),
  )
  if (parts.length === message.parts.length) return message
  if (!message.kind) setCreatify(message.gone ? null : message.chat, true)
  return { ...message, parts }
}

/** A refused message heard: kept for its box. (Exported for the tests.) */
export function handedBack(sent: ChatDraftMessage) {
  if (!Array.isArray(sent.parts)) return
  const message = withoutMarker(sent)
  if (message.parts.length === 0) return
  // A side chat's or the editor's has a box of its own, which doesn't take one back yet: it
  // stays out of New chat's.
  const key = message.gone
    ? message.kind
      ? `${message.kind}:${message.chat}`
      : NEW_CHAT
    : message.chat
  const was = waiting.get(key)
  waiting.set(key, was ? joined(was, message) : message)
  // A chat's own: its words are kept as the box's draft at once, so a restart before the box
  // takes them (a new chat whose start failed outlives the window) finds them in its box. Not
  // over a draft kept already: the box takes this message after it, and keeps what it holds.
  if (!message.gone && !keptDraft(key)) {
    const words = message.parts.map((part) => ('text' in part ? part.text : '')).join('')
    if (words.trim()) keepDraft(key, words)
  }
  for (const listener of listeners) listener()
}

host.on((message) => {
  if (message.type === 'chat.draft') handedBack(message)
})

/**
 * Parts put into a chat's box from elsewhere in the window (the Browser's notes and Critique):
 * they wait for the box as a message handed back does, and the box sets them in after anything
 * typed there, also while its tab is out of sight (`chat`: the chat's box; none: New chat's,
 * taken by the New chat box in view). Nothing is sent: the user sends as usual.
 */
export function handToBox(chat: string | null, parts: ChatPart[]) {
  if (parts.length === 0) return
  const key = chat ?? NEW_CHAT
  const message: ChatDraftMessage = { type: 'chat.draft', chat: key, parts, why: '' }
  const was = waiting.get(key)
  // After a refused message still waiting there, which keeps what it says about itself.
  waiting.set(key, was ? { ...was, parts: [...was.parts, { text: '\n\n' }, ...parts] } : message)
  for (const listener of listeners) listener()
}

/** The message waiting for a box (`chat`: the chat's; none: New chat's), taken: once. */
export function takeBack(chat: string | null): ChatDraftMessage | undefined {
  const key = chat ?? NEW_CHAT
  const draft = waiting.get(key)
  waiting.delete(key)
  return draft
}

export function onHandedBack(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** A part of a message as the file the box holds: an image from its bytes, a file by its path,
    a pasted one from its text. */
export function fileOf(part: Exclude<ChatPart, { text: string }>): File {
  if ('image' in part) {
    const binary = atob(part.image.data)
    const bytes = new Uint8Array(binary.length)
    for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
    return new File([bytes], part.image.name, { type: part.image.mime })
  }
  const { name, path, text } = part.file
  const file = new File(text === undefined ? [] : [text], name, {
    type: text === undefined ? '' : 'text/plain',
  })
  // Sent again by its path, as it went the first time.
  if (path) keepPath(file, path)
  return file
}
