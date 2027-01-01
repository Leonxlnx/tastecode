/**
 * Programmatic text insertion into the chat box (`.yl-chat__field`): Arrow Up recall
 * (Composer.tsx), Edit as a new message (chat/refill.ts), Edit on a waiting message
 * (chat/Queued.tsx) and a saved prompt picked from the slash menu (Composer.tsx).
 *
 * Chromium splits `document.execCommand('insertText')` on every line break into separate
 * inserts and fires an `input` event for each line and break. For a 1,000+ line paste that
 * freezes the window (S071). Here:
 * - Intermediate `input` and `selectionchange` events are suppressed while inserting, with one
 *   final `input` event at the end so the box syncs once.
 * - Multiline text uses a single `insertHTML` step (escaped plain text, preserving native undo
 *   and avoiding line-by-line editor commands when the field preserves whitespace), verified
 *   against the expected text; long text falls back to a single Text node if `insertHTML` is
 *   unavailable, while short text falls back to `insertText`.
 */
import { caretAt, endOf } from '../../message'

const inserting = new WeakSet<HTMLElement>()

/** Whether programmatic text insertion is currently mutating `field`. */
export const isInserting = (field: HTMLElement) => inserting.has(field)

/** Changes `field` in `change` without the box taking note of every step of it. */
export function quietly(field: HTMLElement, change: () => void) {
  inserting.add(field)
  try {
    change()
  } finally {
    inserting.delete(field)
  }
}

/** Line count above which line-by-line `insertText` fallback would stall Chromium's editor. */
const LONG_LINES = 20

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const lineCount = (text: string) => {
  let count = 1
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count += 1
  return count
}

const preservesNewlines = (field: HTMLElement) => {
  try {
    const ws = getComputedStyle(field).whiteSpace
    return ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces'
  } catch {
    return false
  }
}

export type InsertMode = 'replace' | 'append' | 'prepend'

/**
 * Inserts `text` into `field` in one batched step and notifies the box once.
 * - `'replace'`: replaces all contents; caret ends at the end.
 * - `'append'`: inserts at the end; caret ends at the end.
 * - `'prepend'`: inserts at the start; caret ends right after the inserted text.
 */
export function insertInField(field: HTMLElement, text: string, mode: InsertMode) {
  const normalized = text.replace(/\r\n?/g, '\n')
  const before = field.textContent ?? ''
  const expected =
    mode === 'replace'
      ? normalized
      : mode === 'append'
        ? `${before}${normalized}`
        : `${normalized}${before}`

  const selectTarget = () => {
    const range = document.createRange()
    if (mode === 'prepend') {
      range.setStart(field, 0)
      range.collapse(true)
    } else {
      range.selectNodeContents(field)
      if (mode === 'append') range.collapse(false)
    }
    caretAt(range)
    return range
  }

  field.focus({ preventScroll: true })
  const range = selectTarget()

  const multiline = normalized.includes('\n')
  const long = multiline && lineCount(normalized) >= LONG_LINES

  let insertedByDom = false
  inserting.add(field)
  try {
    let ok = false
    // Multiline text in a pre-wrap field: one `insertHTML` of escaped plain text keeps native
    // undo and avoids Chromium's per-line `insertText` split.
    if (multiline && preservesNewlines(field)) {
      if (document.execCommand('insertHTML', false, escapeHtml(normalized))) {
        if ((field.textContent ?? '') === expected) ok = true
        else {
          document.execCommand('undo')
          selectTarget()
        }
      }
    }
    if (!ok && !long) {
      ok = document.execCommand('insertText', false, normalized)
    }
    if (!ok) {
      // Single Text node insertion: O(1) DOM work when execCommand is unavailable or would
      // split a long multiline paste line by line.
      const target = selectTarget()
      if (mode === 'replace') field.replaceChildren()
      else target.deleteContents()
      const node = document.createTextNode(normalized)
      if (mode === 'replace') field.append(node)
      else if (mode === 'append') field.append(node)
      else field.prepend(node)
      const after = document.createRange()
      after.setStartAfter(node)
      after.collapse(true)
      caretAt(after)
      insertedByDom = true
    }
  } finally {
    inserting.delete(field)
  }

  if (!insertedByDom && mode !== 'prepend') caretAt(endOf(field))
  else if (!insertedByDom && !range.collapsed) {
    // Keep browser's caret placement for prepend; ensure focus remains in field.
    field.focus({ preventScroll: true })
  }
  if (mode !== 'prepend') field.scrollTop = field.scrollHeight
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
}

/** Scrolls the field's own text to the caret: only typing makes the browser do that. */
function toCaret(field: HTMLElement) {
  const selection = getSelection()
  if (!selection?.rangeCount) return
  const caret = selection.getRangeAt(0)
  const after = endOf(field)
  after.setStart(caret.endContainer, caret.endOffset)
  if (!after.toString().trim()) field.scrollTop = field.scrollHeight
  else {
    const below = caret.getBoundingClientRect().bottom - field.getBoundingClientRect().bottom
    if (below > 0) field.scrollTop += below + 4
  }
}

/**
 * Inserts `text` where the caret is, over what is selected there, in one step that Undo takes
 * back as one, and notifies the box once.
 */
export function insertHere(field: HTMLElement, text: string) {
  const normalized = text.replace(/\r\n?/g, '\n')
  const over = getSelection()?.toString().length ?? 0
  const length = (field.textContent ?? '').length - over + normalized.length
  inserting.add(field)
  try {
    let ok = false
    if (normalized.includes('\n') && preservesNewlines(field)) {
      ok = document.execCommand('insertHTML', false, escapeHtml(normalized))
      if (ok && (field.textContent ?? '').length !== length) {
        document.execCommand('undo')
        ok = false
      }
    }
    if (!ok) document.execCommand('insertText', false, normalized)
  } finally {
    inserting.delete(field)
  }
  toCaret(field)
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
}
