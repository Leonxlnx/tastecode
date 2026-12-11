/**
 * TasteCode's: a text row of the chat (ChatView), what an agent writes; while it is still
 * arriving, shown at an even pace by the reveal clock (reveal-clock.ts, from the classic
 * interface).
 *
 * Agents' text comes in bursts: a CLI hands over a few words at a time, tens to hundreds of
 * milliseconds apart, and drawn as it came an answer jumped a line ahead and then stood still.
 * The row still holds everything that has arrived, laid out as it lands, so its line breaks are
 * final the moment text appears and nothing below it moves later; the part not shown yet is
 * painted in transparent ink (`::highlight(yl-veil)`, styles/features/stream.css), and the clock
 * moves the veil's start a few characters every frame, about 100-180 ms behind the agent. Per
 * frame that's no React render, no DOM change and no layout; per batch of text (FLUSH_MS), one
 * walk over the row's text nodes to count them.
 *
 * Code chips and list bullets the veil hasn't reached wait for their first character
 * (`holdBox`), so no empty box shows ahead of its text. A row drawn finished (history, a chat
 * opened), text that doesn't carry on from what's there, a hidden window, reduced motion and a
 * browser without the Highlight API show text as it lands.
 */
import { useLayoutEffect, useRef } from 'react'
import type { ChatItem } from '@yolren/contracts'
import { Markdown } from './Markdown'
import { revealClock, textLength, type RevealCursor } from './reveal-clock'
import '../styles/features/stream.css'

type Said = Extract<ChatItem, { kind: 'text' }>

/** Boxes that wait for their text: code chips, list items (their bullet or task box). */
const BOXES = ':not(pre) > code, li'

type Reveal = {
  cursor: RevealCursor
  /** The row's text when last counted (textLength), and its source. */
  length: number
  source: string
  held: WeakSet<Element>
}

export function SayRow({ item, chat }: { item: Said; chat: string }) {
  const root = useRef<HTMLDivElement>(null)
  const reveal = useRef<Reveal | null>(null)
  const live = Boolean(item.live)
  const text = item.text

  // After every render: what more the row holds is revealed over the next frames.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    let r = reveal.current
    if (!r) {
      // Only text that arrives while the row is drawn: what's there now shows.
      if (!live) return
      r = reveal.current = {
        cursor: revealClock().attach(el),
        length: textLength(el),
        source: text,
        held: new WeakSet(),
      }
      r.cursor.reset()
      return
    }
    const length = textLength(el)
    if (!text.startsWith(r.source)) r.cursor.reset()
    else {
      for (const box of el.querySelectorAll(BOXES)) {
        if (r.held.has(box)) continue
        r.held.add(box)
        r.cursor.holdBox(box)
      }
      // Markdown that closes (a bold's stars) can count a few characters less than before.
      r.cursor.appended(Math.max(0, length - r.length))
    }
    r.length = length
    r.source = text
    if (!live) r.cursor.finish()
  })

  useLayoutEffect(
    () => () => {
      reveal.current?.cursor.dispose()
      reveal.current = null
    },
    [],
  )

  return (
    <div className="yl-say" ref={root} data-item={item.id} data-live={live || undefined}>
      <Markdown text={text} chat={chat} />
    </div>
  )
}
