/**
 * Getting around a long chat: the messages you sent are its landmarks. A key steps to the one
 * before or after where the view is (ChatView), and the message index (MessageIndex.tsx)
 * lists them all to jump to one.
 *
 * Nothing here runs while an answer streams: the list is worked out when a key is pressed or
 * while the index is open, from the items the chat store already holds.
 */
import { useSyncExternalStore } from 'react'
import type { ChatItem } from '@yolren/contracts'
import { withCompactions } from './compaction'
import { asOneTurn } from './one-turn'

const MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

/** Step to the message you sent before / after the one at the top of the view. */
export const STEP_KEYS = MAC ? { up: '⌥↑', down: '⌥↓' } : { up: 'Alt ↑', down: 'Alt ↓' }
/** The message index. ⌘G is Find Next on a Mac, so the Mac key is ⌃G (as Files' Go to line). */
export const INDEX_KEYS = MAC ? '⌃G' : 'Ctrl G'

/** What followed a message: its answer as it stands. */
export type Answer = 'working' | 'done' | 'stopped' | 'failed'

export type Mark = {
  id: string
  /** Its first line of words. */
  words: string
  at: number
  /** Null: nothing has answered it (yet). */
  answer: Answer | null
}

const LINE = 160

/** The first line with words in it, cut to LINE characters. */
export function firstLine(text: string) {
  const line = text
    .split('\n')
    .map((one) => one.trim())
    .find(Boolean)
  if (!line) return ''
  return line.length > LINE ? `${line.slice(0, LINE - 1)}…` : line
}

/** Your messages in the chat, in order (not the ones still queued, nor a `/compact`), each with its
    answer. */
export function marksOf(items: readonly ChatItem[], working: boolean): Mark[] {
  const marks: Mark[] = []
  let open: Mark | null = null
  for (const item of withCompactions(asOneTurn(items, working).items, working)) {
    if (item.kind === 'user') {
      if (item.queued) continue
      const text = item.parts.map((part) => ('text' in part ? part.text : '')).join('')
      open = { id: item.id, words: firstLine(text), at: item.at, answer: null }
      marks.push(open)
    } else if (item.kind === 'turn' && open) {
      open.answer = item.state
      open = null
    }
  }
  const last = marks[marks.length - 1]
  if (working && last && last === open) last.answer = 'working'
  return marks
}

/** Whether a key press is a step (-1 up, 1 down) or opens the index ('index'). */
export function navKey(e: KeyboardEvent): -1 | 1 | 'index' | null {
  if (e.defaultPrevented || e.isComposing) return null
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (e.key === 'ArrowUp') return -1
    if (e.key === 'ArrowDown') return 1
    return null
  }
  // Control on both: ⌃G on a Mac, Ctrl+G elsewhere.
  if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyG') return 'index'
  return null
}

/**
 * Where the focus may be for the keys to act on the chat: in the chat's page but not in a box
 * you type in, or in the chat box. On a Mac ⌥↑/⌥↓ move the caret in a box with words in it,
 * so there they're left to the box. The index also opens from outside the chat (the sidebar's
 * row just clicked keeps the focus), where nothing else takes the key; the steps don't, as the
 * sidebar's rows move with ⌥↑/⌥↓ (Alt ↑/↓).
 */
export function keysWelcome(focus: Element | null, step: boolean, mac = MAC) {
  if (!focus || focus === document.body) return true
  const typing = focus.closest('textarea, input, [contenteditable=""], [contenteditable="true"]')
  if (!focus.closest('.nd-main')) return !step && !typing
  if (!typing) return true
  if (!typing.classList.contains('yl-chat__field')) return false
  if (!step || !mac) return true
  const value =
    typing instanceof HTMLTextAreaElement || typing instanceof HTMLInputElement
      ? typing.value
      : typing.textContent
  return !value
}

/**
 * Which message a step lands on. `order`: your messages' ids in order; `turnOf`: each one's
 * turn; `seen`: the turn at the top of the view and where its drawn messages are against
 * that top (negative: above it, 0: at it). Messages of earlier turns are above, of later
 * ones below. -1 past the first; `order.length` past the last.
 */
export function stepFrom(
  order: readonly string[],
  turnOf: (id: string) => number,
  top: { turn: number; offset: (id: string) => number | null },
  by: -1 | 1,
) {
  const NEAR = 2
  const place = (id: string) => {
    const turn = turnOf(id)
    if (turn < top.turn) return -1
    if (turn > top.turn) return 1
    const offset = top.offset(id)
    if (offset === null) return 1
    return offset < -NEAR ? -1 : offset > NEAR ? 1 : 0
  }
  if (by < 0) {
    for (let i = order.length - 1; i >= 0; i--) if (place(order[i]!) < 0) return i
    return -1
  }
  for (let i = 0; i < order.length; i++) if (place(order[i]!) > 0) return i
  return order.length
}

/* The index, open for a chat (NewDesign draws it, ChatView and the palette open it), and a
   jump asked of a chat's view (the index's pick). */
type Open = { chat: string; run: number; closing: boolean } | null
type Jump = { chat: string; item: string; run: number } | null
let open: Open = null
let jump: Jump = null
let runs = 0
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
let closer = 0

export function openIndex(chat: string) {
  clearTimeout(closer)
  if (open && open.chat === chat && !open.closing) return closeIndex()
  open = { chat, run: ++runs, closing: false }
  tell()
}
export function closeIndex() {
  if (!open || open.closing) return
  open = { ...open, closing: true }
  tell()
  // The palette's closing animation (desktop.css .yl-pal[data-closing]).
  closer = window.setTimeout(() => {
    open = null
    tell()
  }, 140)
}
export const useIndexOpen = () => useSyncExternalStore(subscribe, () => open)

export function askJump(chat: string, item: string) {
  jump = { chat, item, run: ++runs }
  tell()
}
export function doneJump(run: number) {
  if (jump?.run !== run) return
  jump = null
  tell()
}
export const useJumpAsk = (chat: string) =>
  useSyncExternalStore(subscribe, () => (jump?.chat === chat ? jump : null))
