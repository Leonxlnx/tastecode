/**
 * The rail at the right edge of a chat's column: one mark per message you sent, in their order and
 * close together, so it reads as one thing (a long chat's turns aren't all drawn, so their heights
 * aren't known), the one at the view's top marked; a click goes to that message (navigator.ts, ChatView).
 *
 * Nothing here runs while an answer streams: the marks change with the number of items, and
 * which one is marked is told by an IntersectionObserver (no layout read of ours), watched
 * again only when the drawn turns change.
 */
import { memo, useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import type { Mark } from './navigator'

/** Below the fade at the column's top, as a step lands (ChatView's lineOf). */
const TOP = 56
/** From one mark to the next, in px; closer where there are more than fit. */
const STEP = 12

export const ChatRail = memo(function ChatRail({
  marks,
  drawn,
  scroller,
  column,
  onPick,
}: {
  marks: Mark[]
  /** Which turns are drawn (window.ts), as a key: the messages to watch change with it. */
  drawn: string
  scroller: RefObject<HTMLElement | null>
  column: RefObject<HTMLElement | null>
  onPick: RefObject<(item: string) => void>
}) {
  const [current, setCurrent] = useState<string | null>(null)
  const [place, setPlace] = useState<{ top: number; height: number } | null>(null)

  // Over the scroller, as tall as it is.
  useLayoutEffect(() => {
    const box = scroller.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const measure = () => setPlace({ top: box.offsetTop, height: box.clientHeight })
    const sizes = new ResizeObserver(measure)
    sizes.observe(box)
    measure()
    return () => sizes.disconnect()
  }, [scroller])

  useEffect(() => {
    const root = scroller.current
    const col = column.current
    if (!root || !col || typeof IntersectionObserver === 'undefined') return
    const order = new Map(marks.map((mark, at) => [mark.id, at]))
    const shown = new Set<number>()
    // The newest message above the view, for when none is in it (a long answer fills it).
    let above = -1
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const at = order.get((entry.target as HTMLElement).dataset.item ?? '')
          if (at === undefined) continue
          if (entry.isIntersecting) {
            shown.add(at)
            continue
          }
          shown.delete(at)
          if (!entry.target.isConnected || !entry.rootBounds) continue
          if (entry.boundingClientRect.top < entry.rootBounds.top) above = Math.max(above, at)
          else above = Math.min(above, at - 1)
        }
        const at = shown.size ? Math.min(...shown) : above
        setCurrent(at >= 0 ? (marks[at]?.id ?? null) : null)
      },
      { root, rootMargin: `-${TOP}px 0px 0px 0px` },
    )
    for (const el of col.querySelectorAll<HTMLElement>('.yl-msg[data-item]')) seen.observe(el)
    return () => seen.disconnect()
  }, [marks, drawn, scroller, column])

  if (marks.length < 3 || !place) return null
  return (
    <div
      className="yl-navrail"
      style={{ top: place.top + TOP, height: Math.max(0, place.height - TOP - 24) }}
    >
      {marks.map((mark, at) => (
        <button
          key={mark.id}
          className="yl-navrail__mark"
          data-on={mark.id === current || undefined}
          style={{
            top: `calc(50% + ${at - (marks.length - 1) / 2} * min(${STEP}px, ${100 / marks.length}%))`,
          }}
          aria-label={mark.words || 'Your message'}
          data-words={mark.words || undefined}
          tabIndex={-1}
          onClick={() => onPick.current(mark.id)}
        />
      ))}
    </div>
  )
})
