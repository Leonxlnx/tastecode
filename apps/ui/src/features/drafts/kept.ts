/**
 * What you typed in a chat box and didn't send, kept per chat: it is there again when you
 * come back to that chat (in the same tab or another) and after a restart, as TasteCode's
 * classic client kept its composer drafts (apps/web composer-drafts.ts, key
 * `harness.composerDrafts.v1`). Only the words are kept; attachments are not.
 *
 * Kept in the window's storage under `yolren.drafts`: `{ [chat]: { text, at } }`, New chat's
 * box under the key ''. The classic client's drafts are taken over once (read only: its key
 * is never changed, so going back to 0.5.1 still finds them), never over a draft made here.
 */
import { useEffect, useLayoutEffect, type RefObject } from 'react'
import { partsOf, type Part } from '../../message'

const KEY = 'yolren.drafts'
const CLASSIC_KEY = 'harness.composerDrafts.v1'
const CLASSIC_TAKEN = 'yolren.drafts.classic'
/** The classic client's key for New chat's box. */
const CLASSIC_NEW_CHAT = 'new-chat'
/** At most this many chats keep a draft (the oldest go first). */
const MOST = 100
/** A draft longer than this is kept up to it. */
const LONGEST = 100_000

type Kept = Record<string, { text: string; at: number }>

function read(): Kept {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const kept: Kept = {}
    for (const [chat, draft] of Object.entries(raw as Record<string, unknown>)) {
      const { text, at } = (draft ?? {}) as { text?: unknown; at?: unknown }
      if (typeof text === 'string' && text && typeof at === 'number') kept[chat] = { text, at }
    }
    return kept
  } catch {
    return {}
  }
}

function write(kept: Kept) {
  const newest = Object.entries(kept)
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, MOST)
  try {
    if (newest.length === 0) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(newest)))
  } catch {
    // Storage full or off: the draft lives as long as the box does.
  }
}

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

/** The draft kept for a chat's box (`null`: New chat's). */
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

/** The words in a box's parts (attachments left out). */
export const wordsIn = (parts: Part[]) =>
  parts.map((part) => ('text' in part ? part.text : '')).join('')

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
      if (box) keepDraft(chat, wordsIn(partsOf(box)))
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
    if (box) keepDraft(chat, wordsIn(partsOf(box)))
  }, [field, chat, parts])
}
