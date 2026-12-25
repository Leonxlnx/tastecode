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
 * frame that's no React render, no DOM change and no layout; per change of the row's DOM (a
 * batch of text, a code block painted), the blocks that changed are counted again, before the
 * browser paints (a MutationObserver: a code block repaints itself without the row). Blocks that
 * didn't change keep their count, so a long answer costs no more per batch than a short one.
 * The first words show at once: what the row holds when it's drawn, or, when it began with markup
 * alone (a heading's `## `), the first text that shows anything.
 *
 * Code chips and list bullets the veil hasn't reached wait for their first character
 * (`holdBox`), so no empty chip or lone bullet shows ahead of its text; a code block's card and
 * a table's lines show first, as in the classic interface. A row drawn finished (history, a chat
 * opened), text that doesn't carry on from what's there, a hidden window, reduced motion and a
 * browser without the Highlight API show text as it lands, with nothing watched or counted.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import type { ChatItem } from '@yolren/contracts'
import { Markdown } from './Markdown'
import { revealClock, textLength, type RevealCursor } from './reveal-clock'
import '../styles/features/stream.css'

type Said = Extract<ChatItem, { kind: 'text' }>

/** Boxes that wait for their text: code chips, list items (their bullet or task box), formulas. */
const BOXES = ':not(pre) > code, li, .yl-math'

type Reveal = {
  cursor: RevealCursor
  /** The row's text when last counted, and its source. */
  length: number
  source: string
  held: WeakSet<Element>
  watch: MutationObserver
  /** Each block's text when last counted (the Markdown's children). */
  blocks: Map<Element, number>
  /** The row has shown text; until then it held markup alone (a heading's `## `). */
  started: boolean
  drained: boolean
}

/** The block of the Markdown (`.yl-md`'s child) a node is in, or null for the row itself. */
function blockOf(el: HTMLElement, node: Node): Element | null {
  for (let at: Node | null = node; at && at !== el; at = at.parentNode)
    if (at.parentElement?.classList.contains('yl-md')) return at as Element
  return null
}

/** The row's text, counting again only the blocks that changed (all of them when `all`). */
function count(el: HTMLElement, r: Reveal, changed: Set<Element> | null) {
  const md = el.querySelector('.yl-md')
  if (!md) return { length: textLength(el), fresh: [el] as Element[] }
  let length = 0
  const fresh: Element[] = []
  const seen = new Map<Element, number>()
  for (const block of md.children) {
    let n = r.blocks.get(block)
    if (n === undefined || !changed || changed.has(block)) {
      n = textLength(block as HTMLElement)
      fresh.push(block)
    }
    seen.set(block, n)
    length += n
  }
  r.blocks = seen
  return { length, fresh }
}

/** After a change of the row's DOM: more text is revealed, boxes past the veil wait. */
function sync(el: HTMLElement, r: Reveal, records: MutationRecord[]) {
  let changed: Set<Element> | null = new Set()
  const md = el.querySelector('.yl-md')
  for (const record of records) {
    // Blocks that came are counted anyway (they have no count yet); those that went drop out.
    if (record.target === md) continue
    const block = blockOf(el, record.target)
    if (block) changed.add(block)
    else {
      // Something around the Markdown changed: count everything again.
      changed = null
      break
    }
  }
  const { length, fresh } = count(el, r, changed)
  if (!r.started) {
    // Nothing showed yet: the first words show at once, as they do when they come with the row.
    r.length = length
    if (length > 0) {
      r.started = true
      r.cursor.reset()
    }
    return
  }
  // First the clock (it finds its place again if React replaced its text), then the boxes, which
  // it holds only past that place; all before the browser paints.
  // A count that went down (a bold's stars gone) goes to the clock too; no change, no arrival.
  if (length !== r.length) r.cursor.appended(length - r.length)
  else r.cursor.changed()
  r.length = length
  for (const block of fresh)
    for (const box of [block, ...block.querySelectorAll(BOXES)]) {
      if (!box.matches(BOXES) || r.held.has(box)) continue
      r.held.add(box)
      r.cursor.holdBox(box)
    }
}

export function SayRow({ item, chat }: { item: Said; chat: string }) {
  const root = useRef<HTMLDivElement>(null)
  const reveal = useRef<Reveal | null>(null)
  const live = Boolean(item.live)
  const text = item.text
  // Once an answer came in while it was read, its lines stay broken where they were
  // (features/stream.css), also as it ends.
  const [came, setCame] = useState(live)
  if (live && !came) setCame(true)

  // After every render: a live row gets a cursor; what's new reaches it through the observer.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    let r = reveal.current
    // A row that drained and goes live again (a turn carried on) starts over.
    if (r?.drained && live) {
      r.cursor.dispose()
      r = reveal.current = null
    }
    if (!r) {
      // Only text that arrives while the row is drawn: what's there now shows. Nothing to watch
      // where nothing is ever veiled (no Highlight API, reduced motion, a hidden window).
      if (!live || !revealClock().enabled()) return
      const watch = new MutationObserver((records) => {
        const now = reveal.current
        if (now && !now.drained) sync(el, now, records)
      })
      const made: Reveal = {
        cursor: revealClock().attach(el, {
          onDrained: () => {
            made.drained = true
            watch.disconnect()
            // Off the clock's frame: it is iterating its cursors.
            queueMicrotask(() => made.cursor.dispose())
          },
        }),
        length: 0,
        source: text,
        held: new WeakSet(),
        watch,
        blocks: new Map(),
        started: false,
        drained: false,
      }
      r = reveal.current = made
      r.length = count(el, r, null).length
      r.started = r.length > 0
      r.cursor.reset()
      watch.observe(el, { childList: true, characterData: true, subtree: true })
      return
    }
    if (r.drained) return
    if (!text.startsWith(r.source)) {
      r.watch.takeRecords()
      r.cursor.reset()
      r.length = count(el, r, null).length
      r.started = r.length > 0
    } else if (!live) {
      // The last text and the end can come in one render: count it before finishing.
      const records = r.watch.takeRecords()
      if (records.length) sync(el, r, records)
    }
    r.source = text
    if (!live) r.cursor.finish()
  })

  useLayoutEffect(
    () => () => {
      reveal.current?.watch.disconnect()
      reveal.current?.cursor.dispose()
      reveal.current = null
    },
    [],
  )

  return (
    <div
      className="yl-say"
      ref={root}
      data-item={item.id}
      data-live={live || undefined}
      data-came={came || undefined}
    >
      <Markdown text={text} chat={chat} live={live} />
    </div>
  )
}
