/**
 * A message the host didn't take, back in the box it was written in (Composer.tsx mounts
 * this once): its words and attachments as they were sent, after anything typed since with a
 * blank line between, as TasteCode's classic client hands a refused prompt back. One sent before
 * the app closed goes above what is there: that was written after it. A chat's own
 * box takes its chat's, also while its tab is out of sight; New chat's box takes a chat that
 * wasn't started, the one in view (the tab you sent from turns back to New chat).
 *
 * Why it wasn't sent: for a chat that's there, the chat's own notice says it, just above the
 * box. A chat that wasn't started has no chat to say it in, so New chat's box says it over
 * itself, as it says why it can't send (.yl-chat__note), until the next send. So does a box
 * that was handed words with a note about them (/clear, with a file that can't be read).
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ChatDraftMessage } from '@yolren/contracts'
import { caretAt, endOf, inView } from '../../message'
import { filesComing, keepBox } from '../drafts/kept'
import { fileOf, onHandedBack, takeAll, whenTaken, withoutKept } from './drafts'

/** The box's own way to set files into its text at a place (Composer's `attach`). */
type Attach = (files: Iterable<File>, at?: Range | null) => void

/** Takes what a message put in its box (`nodes`, holding `words`) out again, unless you changed
    it there: then it's yours. */
function takeOut(chat: string, nodes: ChildNode[], words: (string | null)[]) {
  // The box as it is now: drawn anew, it took up what the one before held.
  const box = nodes[0]?.parentElement
  if (!box) return
  if (nodes.some((node, at) => node.parentNode !== box || node.textContent !== words[at])) return
  // With the blank line that parted it from what's before it, or above it all, from what's after.
  for (const line of [nodes[0]!.previousSibling, nodes.at(-1)!.nextSibling]) {
    if (!(line instanceof Text) || line.data !== '\n\n') continue
    line.remove()
    break
  }
  for (const node of nodes) node.remove()
  if (box.isConnected) box.dispatchEvent(new Event('input', { bubbles: true }))
  // Its tab shows another chat: the box takes up what it still holds when it's drawn again.
  else keepBox(chat, box)
}

/** The end of what was put above a box's own text: the next one goes under it. */
const lastAbove = new WeakMap<HTMLElement, ChildNode>()

/** Puts a message's parts back at the end of the field, or above what's in it, and tells the box
    it changed. */
function putBack(field: HTMLElement, draft: ChatDraftMessage, attach: Attach) {
  const filled =
    field.textContent !== '' ||
    field.querySelector('.yl-inline') !== null ||
    filesComing(field) !== undefined
  const last = lastAbove.get(field)
  const under = last?.parentNode === field ? last : null
  const first = draft.earlier && !under
  // Everything goes in before this.
  const mark = document.createTextNode('')
  field.insertBefore(mark, draft.earlier ? (under ? under.nextSibling : field.firstChild) : null)
  if (filled && !first) mark.before('\n\n')
  const before = mark.previousSibling
  for (const part of draft.parts) {
    if ('text' in part) {
      mark.before(part.text)
      continue
    }
    const at = document.createRange()
    at.setStartBefore(mark)
    at.collapse(true)
    attach([fileOf(part)], at)
    // The box puts a space after a chip to type on from; the message's own text carries the
    // spaces it had, so that one goes again (or every chip would push its words a space on).
    const gap = mark.previousSibling
    if (gap instanceof Text && gap.data === ' ') gap.remove()
  }
  const all = [...field.childNodes]
  const nodes = all.slice(before ? all.indexOf(before) + 1 : 0, all.indexOf(mark))
  if (filled && first) mark.before('\n\n')
  mark.remove()
  const end = nodes.at(-1)
  if (draft.earlier && end) lastAbove.set(field, end)
  if (draft.item) {
    const words = nodes.map((node) => node.textContent)
    whenTaken(draft.item, () => takeOut(draft.chat, nodes, words))
  }
  field.dispatchEvent(new Event('input', { bubbles: true }))
  // In view: you're in it, at its end, to send it again or change it.
  if (inView(field)) {
    field.focus({ preventScroll: true })
    caretAt(endOf(field))
    field.scrollTop = field.scrollHeight
  }
}

export function DraftBack({
  chat,
  field,
  attach,
}: {
  /** The chat whose box this is; none on New chat. */
  chat: string | null
  field: RefObject<HTMLDivElement | null>
  attach: Attach
}) {
  const [why, setWhy] = useState<string | null>(null)
  // The box's latest `attach` (it's made anew each time the box draws).
  const attaching = useRef(attach)
  useLayoutEffect(() => {
    attaching.current = attach
  })
  useLayoutEffect(() => {
    const take = () => {
      const box = field.current
      if (!box) return
      // New chat's: only the box in view (another New chat tab, out of sight, isn't it).
      if (chat === null && !inView(box)) return
      const drafts = takeAll(chat)
      withoutKept(box, drafts)
      for (const draft of drafts) {
        if (draft.parts.length > 0) putBack(box, draft, attaching.current)
        if (draft.gone) setWhy(draft.why)
        if (draft.note) setWhy(draft.note)
      }
    }
    take()
    // The field comes after this in the box, so on the box's first draw it isn't there yet: a
    // message handed back before the box was drawn (the tab you sent from turning back to New
    // chat) is taken as soon as the field is in.
    if (!field.current) queueMicrotask(take)
    return onHandedBack(take)
  }, [chat, field])
  // Sent again: what it said goes.
  useEffect(() => {
    const form = field.current?.closest('form')
    if (!form) return
    const sent = () => setWhy(null)
    form.addEventListener('submit', sent)
    return () => form.removeEventListener('submit', sent)
  }, [field])
  return why ? (
    <p className="yl-chat__note" role="status">
      {why}
    </p>
  ) : null
}
