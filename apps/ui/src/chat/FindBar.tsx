/**
 * Find in the chat (⌘F on a chat, or the header's search): a field that opens out of the
 * header's search button leftwards, pushing the chips aside. It is the button growing: the
 * grey starts as the button's own hover card, at its size and place, and its left end
 * glides out; the search icon is the button's, and rides that end to the field's start, so
 * it never goes and comes back; the field, the count and the buttons come in a beat behind.
 * Closing runs it back onto the button before it's taken away. Only the room it takes is a
 * box changing size; what's seen is a clip opening over a field that's already whole, so
 * its edge moves between pixels and nothing in it wraps or shifts on the way.
 *
 * What's typed is marked wherever it shows in the chat (CSS highlights, so nothing in the
 * page changes), the one you're on in ink and scrolled to, its number rolling up or down as
 * you step. Enter goes to the next, Shift+Enter the one before, Escape closes. Steps folded
 * away aren't searched, as they aren't shown.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { SearchIcon } from '../icons'
import { ChevronIcon, CloseIcon } from '../pages/NavIcons'
import { reducedMotion } from '../pages/motion'
import { SwapText } from '../pages/SwapText'

const ALL = 'yl-find'
const NOW = 'yl-find-now'
/** The field's width open, and how long it takes to open and to close. */
const WIDTH = 288
/** The search button it opens out of and closes back into. */
const BUTTON = 28
const OPEN_MS = 380
const CLOSE_MS = 260
const GLIDE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const SHUT = 'cubic-bezier(0.5, 0, 0.2, 1)'
/** The clip that uncovers the field: `hidden` pixels of its left end still covered. Its
    left corners are the field's own (a squircle's 12px is about a circle's 8px). */
const clip = (hidden: number) => `inset(0 0 0 ${hidden}px round 8px 0 0 8px)`

/** Every place the words show under `root`, in order (within one run of text). */
function findIn(root: HTMLElement, query: string): Range[] {
  const found: Range[] = []
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const text = node.nodeValue?.toLowerCase() ?? ''
    for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) {
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + query.length)
      found.push(range)
      if (found.length >= 2000) return found
    }
  }
  return found
}

export function FindBar({
  column,
  scroller,
  version,
  onClose,
  ask,
}: {
  /** What's searched. */
  column: RefObject<HTMLElement | null>
  /** What scrolls it. */
  scroller: RefObject<HTMLElement | null>
  /** Changes when the chat does, to look again. */
  version: unknown
  /** Once it has closed. */
  onClose: () => void
  /** Opened from search: these words, starting at the first match in this message. */
  ask?: { query: string; item: string; run: number } | null
}) {
  const [query, setQuery] = useState(ask?.query ?? '')
  const [at, setAt] = useState(0)
  // Asked again while open (search, another message): its words, from that message.
  const [taken, setTaken] = useState(ask?.run ?? 0)
  const [startAt, setStartAt] = useState(ask?.item ?? null)
  // Bumped once that message's match is found, to bring it into sight.
  const [jump, setJump] = useState(0)
  if (ask && ask.run !== taken) {
    setTaken(ask.run)
    setQuery(ask.query)
    setStartAt(ask.item)
  }
  const [dir, setDir] = useState<1 | -1>(1)
  const [ranges, setRanges] = useState<Range[]>([])
  const [closing, setClosing] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const q = query.trim().toLowerCase()
  const current = ranges.length ? Math.min(at, ranges.length - 1) : -1

  // Opens out of the search button: the room it takes, the clip over the field and the
  // icon's ride all on one clock; the rest of the field a beat behind.
  useLayoutEffect(() => {
    const el = box.current
    const inner = el?.querySelector<HTMLElement>('.yl-find__in')
    const icon = el?.querySelector<HTMLElement>('.yl-find__icon')
    const rest = el?.querySelector<HTMLElement>('.yl-find__rest')
    if (!el || !inner || !icon || !rest) return
    field.current?.focus({ preventScroll: true })
    if (reducedMotion()) return
    const timing = { duration: OPEN_MS, easing: GLIDE }
    const covered = WIDTH - BUTTON
    el.animate([{ width: `${BUTTON}px` }, { width: `${WIDTH}px` }], timing)
    inner.animate([{ clipPath: clip(covered) }, { clipPath: clip(0) }], timing)
    icon.animate([{ translate: `${covered}px 0` }, { translate: '0 0' }], timing)
    rest.animate(
      [
        { opacity: 0, translate: '12px 0' },
        { opacity: 1, translate: '0 0' },
      ],
      { duration: 280, delay: 100, easing: GLIDE, fill: 'backwards' },
    )
  }, [])

  const close = () => {
    const el = box.current
    const inner = el?.querySelector<HTMLElement>('.yl-find__in')
    const icon = el?.querySelector<HTMLElement>('.yl-find__icon')
    const rest = el?.querySelector<HTMLElement>('.yl-find__rest')
    if (closing || !el) return
    setClosing(true)
    if (!inner || !icon || !rest || reducedMotion()) return onClose()
    // What's inside goes first; the field then draws back onto the button, the icon riding
    // its end home; last its grey fades, leaving the button as it was.
    rest.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 100,
      easing: 'ease-out',
      fill: 'forwards',
    })
    const timing: KeyframeAnimationOptions = {
      duration: CLOSE_MS,
      delay: 40,
      easing: SHUT,
      fill: 'forwards',
    }
    const covered = WIDTH - BUTTON
    el.animate(
      [{ width: `${el.getBoundingClientRect().width}px` }, { width: `${BUTTON}px` }],
      timing,
    )
    inner.animate([{ clipPath: clip(0) }, { clipPath: clip(covered) }], timing)
    icon.animate([{ translate: '0 0' }, { translate: `${covered}px 0` }], timing)
    const fade = inner.animate([{ backgroundColor: 'transparent' }], {
      duration: 120,
      delay: 40 + CLOSE_MS,
      easing: 'ease-out',
      fill: 'forwards',
    })
    fade.onfinish = onClose
  }

  // Found again as the words or the chat change. Opened from search, it starts at the
  // first match inside the message that was picked.
  useLayoutEffect(() => {
    const root = column.current
    const found = root && q ? findIn(root, q) : []
    setRanges(found)
    if (!startAt || !root || !found.length) return
    const message = root.querySelector(`[data-item="${CSS.escape(startAt)}"]`)
    const first = message ? found.findIndex((range) => message.contains(range.startContainer)) : -1
    if (first >= 0) setAt(first)
    setStartAt(null)
    setJump((n) => n + 1)
  }, [q, version, column, startAt])

  // Marked; the one you're on in ink. Taken away as it starts to close.
  useLayoutEffect(() => {
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) return
    if (closing) {
      CSS.highlights.delete(ALL)
      CSS.highlights.delete(NOW)
      return
    }
    CSS.highlights.set(ALL, new Highlight(...ranges))
    const now = ranges[current]
    if (now) CSS.highlights.set(NOW, new Highlight(now))
    else CSS.highlights.delete(NOW)
  }, [ranges, current, closing])
  useEffect(
    () => () => {
      if (typeof CSS === 'undefined' || !('highlights' in CSS)) return
      CSS.highlights.delete(ALL)
      CSS.highlights.delete(NOW)
    },
    [],
  )

  // The one you're on brought into sight (not as the chat grows: that would pull you there).
  const now = ranges[current]
  useLayoutEffect(() => {
    const scroll = scroller.current
    if (!scroll || !now) return
    const r = now.getBoundingClientRect()
    const view = scroll.getBoundingClientRect()
    if (r.top >= view.top + 24 && r.bottom <= view.bottom - 24) return
    scroll.scrollTo({
      top: scroll.scrollTop + r.top - view.top - view.height / 3,
      behavior: 'smooth',
    })
    // Only when you move, the words change, or a picked message's match is found.
  }, [current, q, jump])

  const step = (by: 1 | -1) => {
    if (!ranges.length) return
    setDir(by)
    setAt((current + by + ranges.length) % ranges.length)
  }

  return (
    <div
      ref={box}
      className="yl-find"
      role="search"
      data-closing={closing || undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <div className="yl-find__in">
        <span className="yl-find__icon">
          <SearchIcon />
        </span>
        <div className="yl-find__rest">
          <input
            ref={field}
            className="yl-find__field"
            value={query}
            placeholder="Find in chat"
            aria-label="Find in chat"
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value)
              setDir(1)
              setAt(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.key !== 'Enter') return
              e.preventDefault()
              step(e.shiftKey ? -1 : 1)
            }}
          />
          <span
            className="yl-find__count"
            aria-live="polite"
            data-none={(q && !ranges.length) || undefined}
          >
            {q &&
              (ranges.length ? (
                <>
                  <SwapText text={String(current + 1)} dir={dir} />
                  <span className="yl-find__of">/{ranges.length}</span>
                </>
              ) : (
                'None'
              ))}
          </span>
          <button
            className="yl-find__btn yl-hov"
            aria-label="Previous match"
            disabled={!ranges.length}
            onClick={() => step(-1)}
          >
            <ChevronIcon size={14} className="yl-find__up" />
          </button>
          <button
            className="yl-find__btn yl-hov"
            aria-label="Next match"
            disabled={!ranges.length}
            onClick={() => step(1)}
          >
            <ChevronIcon size={14} />
          </button>
          <span className="yl-find__sep" aria-hidden />
          <button className="yl-find__btn yl-hov" aria-label="Close" onClick={close}>
            <CloseIcon size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
