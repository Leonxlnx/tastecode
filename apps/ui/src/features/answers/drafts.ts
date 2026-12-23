/**
 * Messages the host didn't take (`chat.draft`), waiting for the box they were written in:
 * a chat's own, or, for a chat that wasn't started after all, New chat's. Nothing typed is
 * lost: the words and attachments go back into that box as they were sent
 * (DraftBack.tsx), as TasteCode's classic client hands a refused prompt back to its
 * composer. The side chat (panel/SideChat.tsx) and the editor's ask (panel/CodeEditor.tsx)
 * take their own back.
 */
import type { ChatDraftMessage, ChatPart } from '@yolren/contracts'
import { host } from '../../host'
import { setCreatify, withoutCreatify } from '../composer/creatify'
import { keepDraft, keptDraft } from '../drafts/kept'
import { keepPath } from './paths'

// Holds the window's state: a hot update reloads the page instead (the chat store does).
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** New chat's box: the key for a chat that wasn't started. */
const NEW_CHAT = ''
/** The side chat's box, for one that wasn't started. */
export const NEW_SIDE_CHAT = 'side:'

/** A message waiting for its box. `note`: what the box says over itself once it has it. */
type Waiting = ChatDraftMessage & { note?: string }

const waiting = new Map<string, Waiting[]>()
const listeners = new Set<() => void>()

/** The words of a message, as its box's draft is kept (what's attached isn't). */
export const wordsIn = (parts: ChatPart[]) =>
  parts.map((part) => ('text' in part ? part.text : '')).join('')

/** The words of several, one after the other with a blank line between. */
const wordsOfAll = (messages: ChatDraftMessage[]) =>
  messages
    .map((message) => wordsIn(message.parts))
    .filter((words) => words.trim())
    .join('\n\n')

/** `words` after what's there already, a blank line between. */
export const after = (there: string, words: string) => (there ? `${there}\n\n${words}` : words)

/** `text` without `words` at its end, where they were put after it; as it is if they aren't. */
export function withoutLast(text: string, words: string) {
  if (!words) return text
  if (text === words) return ''
  return text.endsWith(`\n\n${words}`) ? text.slice(0, -words.length - 2) : text
}

function wait(key: string, message: Waiting) {
  waiting.set(key, [...(waiting.get(key) ?? []), message])
  // A chat's own: its words are kept in the box's draft at once, after what's kept there, so a
  // restart before the box takes them (a new chat whose start failed outlives the window)
  // finds them in its box.
  if (!message.gone && key !== NEW_CHAT) {
    const words = wordsIn(message.parts)
    if (words.trim()) keepDraft(key, after(keptDraft(key), words))
  }
  for (const listener of listeners) listener()
}

/** A refused message heard: kept for its box. (Exported for the tests.) */
export function handedBack(message: ChatDraftMessage) {
  if (!Array.isArray(message.parts)) return
  // Creatify's marker is no file: its box has the switch on again (New chat's went to the chat
  // that didn't start), and puts the marker on as it's sent again.
  const parts = withoutCreatify(message.parts)
  if (parts.length < message.parts.length && !message.kind)
    setCreatify(message.gone ? null : message.chat, true)
  if (parts.length === 0) return
  // A side chat's and the editor's have boxes of their own: theirs stay out of New chat's.
  const key = !message.gone
    ? message.chat
    : message.kind === 'side'
      ? NEW_SIDE_CHAT
      : message.kind
        ? `${message.kind}:${message.chat}`
        : NEW_CHAT
  wait(key, { ...message, parts })
}

/**
 * Parts put into a chat's box from elsewhere in the window (the Browser's notes and Critique):
 * they wait for the box as a message handed back does, and the box sets them in after anything
 * typed there, also while its tab is out of sight (`chat`: the chat's box; none: New chat's,
 * taken by the New chat box in view). Nothing is sent: the user sends as usual. `note`: what
 * the box says over itself with them, until the next send.
 */
export function handToBox(chat: string | null, parts: ChatPart[], note = '') {
  // Blanks alone, left of a message that was only its files, are nothing to put in a box.
  const blank = parts.every((part) => 'text' in part && !part.text.trim())
  if (blank && !note) return
  const key = chat ?? NEW_CHAT
  const handed = { type: 'chat.draft', chat: key, parts: blank ? [] : parts, why: '' } as const
  wait(key, note ? { ...handed, note } : handed)
}

/** The messages waiting for a box (`chat`: the chat's; none: New chat's), taken: once. */
export function takeAll(chat: string | null): Waiting[] {
  const key = chat ?? NEW_CHAT
  const all = waiting.get(key) ?? []
  waiting.delete(key)
  return all
}

/** The same as one message: one after the other, a blank line between. */
export function takeBack(chat: string | null): ChatDraftMessage | undefined {
  const all = takeAll(chat)
  if (all.length < 2) return all[0]
  return {
    ...all.at(-1)!,
    parts: all.flatMap((one, at) => (at ? [{ text: '\n\n' }, ...one.parts] : one.parts)),
  }
}

/** The words of messages about to be put in a box were kept as its draft (`wait`), and may be in
    it already as it was drawn: out again, so they aren't there twice. */
export function withoutKept(box: HTMLElement, messages: ChatDraftMessage[]) {
  if (box.querySelector('.yl-inline')) return
  const text = box.textContent ?? ''
  const typed = withoutLast(text, wordsOfAll(messages))
  if (typed !== text) box.replaceChildren(...(typed ? [typed] : []))
}

/** How a box lets go of a message handed back to it, by the message's id. */
const lettingGo = new Map<string, () => void>()

/** A message handed back is in a box now; `letGo` takes it out, should it be taken after all. */
export function whenTaken(item: string, letGo: () => void) {
  lettingGo.set(item, letGo)
}

/** A message handed back was taken after all (`chat.draftSent`): it goes from where it waits, or
    out of the box it was put in. (Exported for the tests.) */
export function takenAfterAll(chat: string, item: string) {
  const all = waiting.get(chat) ?? []
  const back = all.find((message) => message.item === item)
  if (back) {
    // Kept in the box's draft too, with those that came after it.
    const left = all.filter((message) => message !== back)
    const typed = withoutLast(keptDraft(chat), wordsOfAll(all))
    if (typed !== keptDraft(chat))
      keepDraft(chat, left.length > 0 ? after(typed, wordsOfAll(left)) : typed)
    if (left.length > 0) waiting.set(chat, left)
    else waiting.delete(chat)
    return
  }
  const letGo = lettingGo.get(item)
  lettingGo.delete(item)
  letGo?.()
}

host.on((message) => {
  if (message.type === 'chat.draft') handedBack(message)
  if (message.type === 'chat.draftSent') takenAfterAll(message.chat, message.item)
})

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
    const image = new File([bytes], part.image.name, { type: part.image.mime })
    if (part.image.path) keepPath(image, part.image.path)
    return image
  }
  const { name, path, text } = part.file
  const file = new File(text === undefined ? [] : [text], name, {
    type: text === undefined ? '' : 'text/plain',
  })
  // Sent again by its path, as it went the first time.
  if (path) keepPath(file, path)
  return file
}
