/**
 * What you typed in a chat box and didn't send, kept per chat: it is there again when you
 * come back to that chat (in the same tab or another) and after a restart, as TasteCode's
 * classic client kept its composer drafts (apps/web composer-drafts.ts, key
 * `harness.composerDrafts.v1`). Only the words are kept; attachments are not, but a file
 * mentioned with @ is kept as the words it would go as (@ and its path in the chat's folder).
 *
 * Kept in the window's storage under `yolren.drafts`: `{ [chat]: { text, at } }`. New chat's
 * boxes have no chat yet: each is kept under the key its tab has for it (PageTabs.tsx), so two
 * New chat tabs don't write over each other. '' is the one they all shared before, where the
 * classic client's is taken over to; the first New chat tab without a key takes it. The classic
 * client's drafts are taken over once (read only: its key is never changed, so going back to
 * 0.5.1 still finds them), never over a draft made here.
 */
import { useEffect, useLayoutEffect, type RefObject } from 'react'
import { partsOf, type Attachment, type Part } from '../../message'
import { perChat } from './per-chat'

const KEY = 'yolren.drafts'
const CLASSIC_KEY = 'harness.composerDrafts.v1'
const CLASSIC_TAKEN = 'yolren.drafts.classic'
/** The classic client's key for New chat's box. */
const CLASSIC_NEW_CHAT = 'new-chat'
/** At most this many chats keep a draft (the oldest go first). */
const MOST = 100
/** A draft longer than this is kept up to it. */
const LONGEST = 100_000

type Draft = { text: string; at: number }

const { read, write } = perChat<Draft>(
  KEY,
  (draft) => {
    const { text, at } = (draft ?? {}) as { text?: unknown; at?: unknown }
    return typeof text === 'string' && text && typeof at === 'number' ? { text, at } : null
  },
  MOST,
)

/** The classic client's drafts, taken over once. (Exported for the tests.) */
export function takeClassicDrafts() {
  try {
    if (localStorage.getItem(CLASSIC_TAKEN)) return
    localStorage.setItem(CLASSIC_TAKEN, '1')
    const raw: unknown = JSON.parse(localStorage.getItem(CLASSIC_KEY) ?? '{}')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const kept = read()
    let changed = false
    for (const [key, draft] of Object.entries(raw as Record<string, unknown>)) {
      // A chat that was being started when the classic client closed has no id to come back to.
      if (key.startsWith('pending:')) continue
      const text = (draft as { text?: unknown } | null)?.text
      if (typeof text !== 'string' || !text.trim()) continue
      const chat = key === CLASSIC_NEW_CHAT ? '' : key
      if (kept[chat]) continue
      kept[chat] = { text: text.slice(0, LONGEST), at: 0 }
      changed = true
    }
    if (changed) write(kept)
  } catch {
    // Unreadable: nothing to take over.
  }
}

/** The boxes that went with something in them, files and all, by the same keys as the drafts:
    they last as long as the window does, and the box takes them back as it is drawn again
    (Composer.tsx). The box itself, not what it held: a message in it may still be taken out
    (features/answers/DraftBack.tsx). */
export const boxes = new Map<string, { box: HTMLElement; files: Map<number, Attachment> }>()

/** Whether words or files are kept for a box that isn't drawn. */
export const holdsDraft = (key: string) => boxes.has(key) || keptDraft(key) !== ''

/** The draft kept for a chat's box (`null`: the one New chat tabs shared). */
export function keptDraft(chat: string | null): string {
  takeClassicDrafts()
  return read()[chat ?? '']?.text ?? ''
}

/** Keeps a chat's draft; an empty one is forgotten. */
export function keepDraft(chat: string | null, text: string) {
  const kept = read()
  const key = chat ?? ''
  if ((kept[key]?.text ?? '') === text) return
  if (text) kept[key] = { text: text.slice(0, LONGEST), at: Date.now() }
  else delete kept[key]
  write(kept)
}

/** The words a box holds, a file mentioned with @ as the words it goes as (message.ts). */
export function wordsOfBox(box: HTMLElement) {
  return partsOf(box)
    .map((part) =>
      'text' in part
        ? part.text
        : (box.querySelector<HTMLElement>(`.yl-inline[data-id="${part.attachment}"]`)?.dataset[
            'words'
          ] ?? ''),
    )
    .join('')
}

/**
 * A chat box's draft: put back when the box is drawn empty, kept as it changes. Call it after
 * whatever else may fill the box as it opens (a fork's message), so that wins.
 */
export function useKeptDraft(
  field: RefObject<HTMLElement | null>,
  chat: string | null,
  parts: Part[],
  setParts: (parts: Part[]) => void,
) {
  useLayoutEffect(() => {
    const box = field.current
    // A box that goes, or turns to another chat, keeps what it holds then. A command that
    // runs (`/clear`) empties the box and turns the tab to a new chat in one go, so the
    // keeping below never saw the box empty and the command came back with the chat.
    const leave = () => {
      if (box) keepDraft(chat, wordsOfBox(box))
    }
    if (!box || box.textContent !== '' || box.querySelector('.yl-inline')) return leave
    const draft = keptDraft(chat)
    if (!draft) return leave
    box.textContent = draft
    setParts(partsOf(box))
    return leave
    // Only when the box is drawn (or turns to another chat): not again while it's up.
  }, [field, chat, setParts])

  useEffect(() => {
    const box = field.current
    if (box) keepDraft(chat, wordsOfBox(box))
  }, [field, chat, parts])
}
