import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { SearchIcon } from '../icons'
import { ChevronIcon, CloseIcon } from '../pages/NavIcons'
import { reducedMotion } from '../pages/motion'
import { SwapText } from '../pages/SwapText'

const ALL = 'yl-find'
const NOW = 'yl-find-now'
const WIDTH = 288
const BUTTON = 28
const OPEN_MS = 380
const CLOSE_MS = 260
const GLIDE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const SHUT = 'cubic-bezier(0.5, 0, 0.2, 1)'
const clip = (hidden: number) => `inset(0 0 0 ${hidden}px round 8px 0 0 8px)`

function findIn(root: HTMLElement, query: string): Range[] {
  const found: Range[] = []
  // Text in a hidden element (a drawn diagram's source, Mermaid.tsx) is not on the screen.
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) =>
      node.nodeType === Node.TEXT_NODE
        ? NodeFilter.FILTER_ACCEPT
        : (node as Element).hasAttribute('hidden')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_SKIP,
  })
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
  column: RefObject<HTMLElement | null>
  scroller: RefObject<HTMLElement | null>
  version: unknown
  onClose: () => void
  ask?: { query: string; item: string; run: number } | null
}) {
  const [query, setQuery] = useState(ask?.query ?? '')
  const [at, setAt] = useState(0)
  const [taken, setTaken] = useState(ask?.run ?? 0)
  const [startAt, setStartAt] = useState(ask?.item ?? null)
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
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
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
