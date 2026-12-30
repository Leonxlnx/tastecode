/**
 * Find in chat: marks every match in the chat's column and steps through them. It reads the
 * page, not the data, so ChatView has all of a chat drawn while it is up, also what closed
 * folds say (items.tsx `Folds.searching`); a match it stands on inside closed folds has them
 * opened. What was found is kept per box of the column (a turn is one): text that streams in,
 * or a code block that gets its colours, has only its own box read again, before the browser
 * paints, and the match stood on stays the same one. Of a turn with thousands of steps, whose
 * rows come in some at a time (LongRows.tsx), only those rows are read.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { SearchIcon } from '../icons'
import { ChevronIcon, CloseIcon } from '../pages/NavIcons'
import { reducedMotion } from '../pages/motion'
import { SwapText } from '../pages/SwapText'
import { freeEscape, looseEscape } from './escape'
import { PUT } from './follow'

const ALL = 'yl-find'
const NOW = 'yl-find-now'
const BUTTON = 28
const OPEN_MS = 380
const CLOSE_MS = 260
const GLIDE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const SHUT = 'cubic-bezier(0.5, 0, 0.2, 1)'
const clip = (hidden: number) => `inset(0 0 0 ${hidden}px round 8px 0 0 8px)`

const NONE: Range[] = []
/** The most matches marked at once. */
const MOST = 2000
/** After the last letter typed, a first match inside closed folds has them opened. */
const TYPED_MS = 300
/** Folds take this long to open (desktop.css `.yl-acc`): then it looks where the match is. */
const FOLD_MS = 260
/** A message that was asked for and has none of the words: how long what's drawn may change
    before it is shown itself. */
const SETTLE_MS = 200
/** A glide has ended by then, also on a busy machine. */
const GLIDED_MS = 3000

/** Closed folds that Find can open, by their `data-fold` (items.tsx). */
const CLOSED = '.yl-acc[data-fold]:not([data-open]), .yl-msg__bubble[data-fold]:not([data-open])'
/** Not on the screen, and nothing to open: a hidden element (a drawn diagram's source,
    Mermaid.tsx), a row that is shut for now, the time that is seen under the pointer alone
    (SaidAt.tsx). */
const AWAY = '[hidden], .yl-acc:not([data-open]):not([data-fold]), .yl-said-at'
/** Some rows of a long list, which come and go together (LongRows.tsx). */
const PART = 'data-chunk'
/** Boxes in a row that scroll by themselves. */
const SCROLLS = '.yl-tl__full, .yl-tl__out'

/** What was found in each part of the long lists: it is read again only when it changed. */
type Parts = WeakMap<Element, Range[]>

/** Inline elements whose text joins with surrounding text in the same block for Find. */
const INLINE = new Set([
  'A',
  'ABBR',
  'B',
  'BDI',
  'BDO',
  'CITE',
  'CODE',
  'DATA',
  'DEL',
  'DFN',
  'EM',
  'I',
  'INS',
  'KBD',
  'MARK',
  'Q',
  'S',
  'SAMP',
  'SMALL',
  'SPAN',
  'STRONG',
  'SUB',
  'SUP',
  'TIME',
  'U',
  'VAR',
])

function isInline(el: Element): boolean {
  return (
    INLINE.has(el.tagName) &&
    !el.hasAttribute(PART) &&
    !el.hasAttribute('data-fold') &&
    !el.hasAttribute('aria-hidden') &&
    !el.classList.contains('f-code-bar')
  )
}

function blockOf(node: Node, root: Element): Element {
  for (let el = node.parentElement; el && el !== root; el = el.parentElement) {
    if (!isInline(el)) return el
  }
  return root
}

type FoldMap = { start: number[]; end: number[] }

/** Maps each UTF-16 index in `raw.toLowerCase()` back to `[start, end]` offsets in `raw`,
    for strings whose lower-cased form changes length (such as Turkish `İ` -> `i\u0307`). */
function mapFolded(raw: string): FoldMap {
  const start: number[] = []
  const end: number[] = []
  for (let i = 0; i < raw.length;) {
    const cp = raw.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    const low = raw.slice(i, i + step).toLowerCase()
    for (let k = 0; k < low.length; k++) {
      start.push(i)
      end.push(i + step)
    }
    i += step
  }
  return { start, end }
}

function pushRange(
  found: Range[],
  startNode: Text,
  startOff: number,
  startLen: number,
  endNode: Text,
  endOff: number,
  endLen: number,
) {
  const s = Math.max(0, Math.min(startOff, startLen))
  const e = Math.max(0, Math.min(endOff, endLen))
  if (startNode === endNode && e <= s) return
  try {
    const range = document.createRange()
    range.setStart(startNode, s)
    range.setEnd(endNode, e)
    if (!range.collapsed) found.push(range)
  } catch {
    // Never let a malformed range endpoint throw out of Find's layout effect.
  }
}

function searchRun(nodes: Text[], raws: string[], query: string, most: number, found: Range[]) {
  if (nodes.length === 0 || found.length >= most) return
  if (nodes.length === 1) {
    const node = nodes[0]!
    const raw = raws[0]!
    const low = raw.toLowerCase()
    let at = low.indexOf(query)
    if (at < 0) return
    const map = low.length === raw.length ? null : mapFolded(raw)
    for (; at >= 0; at = low.indexOf(query, at + query.length)) {
      const last = at + query.length - 1
      const s = map ? (map.start[at] ?? raw.length) : at
      const e = map ? (map.end[last] ?? raw.length) : last + 1
      pushRange(found, node, s, raw.length, node, e, raw.length)
      if (found.length >= most) return
    }
    return
  }
  const lows: string[] = []
  const starts: number[] = [0]
  let folded = ''
  for (let i = 0; i < nodes.length; i++) {
    const low = raws[i]!.toLowerCase()
    lows.push(low)
    folded += low
    starts.push(folded.length)
  }
  let at = folded.indexOf(query)
  if (at < 0) return
  const maps: (FoldMap | null | undefined)[] = []
  const mapOf = (i: number): FoldMap | null => {
    let m = maps[i]
    if (m === undefined) {
      m = lows[i]!.length === raws[i]!.length ? null : mapFolded(raws[i]!)
      maps[i] = m
    }
    return m
  }
  const indexAt = (pos: number, loHint: number): number => {
    let i = loHint
    while (i + 1 < nodes.length && starts[i + 1]! <= pos) i++
    return i
  }
  let nodeIdx = 0
  for (; at >= 0; at = folded.indexOf(query, at + query.length)) {
    const last = at + query.length - 1
    const sIdx = indexAt(at, nodeIdx)
    nodeIdx = sIdx
    const eIdx = indexAt(last, sIdx)
    const sLocal = at - starts[sIdx]!
    const eLocal = last - starts[eIdx]!
    const sMap = mapOf(sIdx)
    const eMap = mapOf(eIdx)
    const sRaw = raws[sIdx]!
    const eRaw = raws[eIdx]!
    const sOff = sMap ? (sMap.start[sLocal] ?? sRaw.length) : sLocal
    const eOff = eMap ? (eMap.end[eLocal] ?? eRaw.length) : eLocal + 1
    pushRange(found, nodes[sIdx]!, sOff, sRaw.length, nodes[eIdx]!, eOff, eRaw.length)
    if (found.length >= most) return
  }
}

function findIn(root: Element, query: string, most: number, parts: Parts): Range[] {
  const found: Range[] = []
  if (!query || most <= 0) return found
  let part: Element | null = null
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => {
      // A part was read by itself, below.
      if (part && node.parentNode === part) return NodeFilter.FILTER_REJECT
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
      const el = node as Element
      if (el.matches(AWAY)) return NodeFilter.FILTER_REJECT
      return el.hasAttribute(PART) || !isInline(el)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP
    },
  })
  let runBlock: Element | null = null
  let runNodes: Text[] = []
  let runRaws: string[] = []
  const flush = () => {
    if (runNodes.length === 0) return
    searchRun(runNodes, runRaws, query, most, found)
    runNodes = []
    runRaws = []
    runBlock = null
  }
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (node.nodeType !== Node.TEXT_NODE) {
      flush()
      if (found.length >= most) return found
      const el = node as Element
      if (!el.hasAttribute(PART)) continue
      part = el
      const left = most - found.length
      let own = parts.get(part)
      if (!own) {
        own = findIn(part, query, left, parts)
        // One that was not read to its end is read again.
        if (own.length < left) parts.set(part, own)
      }
      found.push(...own.slice(0, left))
      if (found.length >= most) return found
      continue
    }
    const raw = node.nodeValue ?? ''
    if (!raw) continue
    const block = blockOf(node, root)
    if (runBlock !== null && block !== runBlock) {
      flush()
      if (found.length >= most) return found
    }
    runBlock = block
    runNodes.push(node as Text)
    runRaws.push(raw)
  }
  flush()
  return found
}

/** What was found, by the column's boxes in their order. */
type Found = { box: Element; ranges: Range[] }[]

/** Reads the column again: of the boxes known (`was`) only those that `changed`, and in them
    only the `parts` that did. */
function look(
  column: Element,
  query: string,
  was: Found,
  changed: ReadonlySet<Element>,
  parts: Parts,
): Found {
  for (const box of changed) parts.delete(box)
  const known = new Map(was.map((one) => [one.box, one.ranges]))
  let left = MOST
  return [...column.children].map((box) => {
    const kept = changed.has(box) ? undefined : known.get(box)
    const ranges = kept ? kept.slice(0, left) : left > 0 ? findIn(box, query, left, parts) : []
    left -= ranges.length
    return { box, ranges }
  })
}

/** Where the match at `at` is now: the same one of its box, by its number or, where it was
    `chosen`, by its place in the text (rows of its turn can come in above it). */
function placeOf(at: number, was: Found, now: Found, chosen: boolean): number {
  let nth = at
  const from = was.find(({ ranges }) => {
    if (nth < ranges.length) return true
    nth -= ranges.length
    return false
  })
  const stood = chosen ? from?.ranges[nth] : undefined
  let before = 0
  for (const { box, ranges } of now) {
    if (box === from?.box) {
      const same =
        stood && !stood.collapsed
          ? ranges.findIndex(
              (range) =>
                range.startContainer === stood.startContainer &&
                range.startOffset === stood.startOffset,
            )
          : -1
      return before + (same >= 0 ? same : Math.max(0, Math.min(nth, ranges.length - 1)))
    }
    before += ranges.length
  }
  return at
}

/** The closed folds around a place, outermost last. */
function closedAround(place: Node): string[] {
  const folds: string[] = []
  let el = place.parentElement?.closest<HTMLElement>(CLOSED)
  for (; el; el = el.parentElement?.closest<HTMLElement>(CLOSED)) folds.push(el.dataset['fold']!)
  return folds
}

/** The top of a box on the screen: a turn's own box lays out as if it weren't there. */
function topOf(box: Element): number | null {
  const el = box.getClientRects().length
    ? box
    : [...box.children].find((one) => one.getClientRects().length)
  return el ? el.getBoundingClientRect().top : null
}

export type Asked = { query: string; item: string; turn?: string; run: number }

export function FindBar({
  column,
  scroller,
  whole,
  live,
  boxOf,
  comes,
  onSearch,
  onReveal,
  onClose,
  ask,
}: {
  column: RefObject<HTMLElement | null>
  scroller: RefObject<HTMLElement | null>
  /** All of the chat is in the column: what isn't found now isn't there. */
  whole: boolean
  /** The agent is at work: the column grows at its end. */
  live: boolean
  /** The message a search hit is in, or its turn; null while it isn't drawn. */
  boxOf: (ask: Asked) => Element | null
  /** That message isn't drawn yet and rows of its turn are still coming in. */
  comes: (ask: Asked) => boolean
  /** There are words to look for (closed folds are to be drawn), or none any more. */
  onSearch: (on: boolean) => void
  /** The current match is about to be shown: the view leaves the end, these folds open. */
  onReveal: (folds: string[]) => void
  onClose: () => void
  /** A hit of the palette to start at. */
  ask?: Asked | null
}) {
  const [query, setQuery] = useState(ask?.query ?? '')
  const [at, setAt] = useState(0)
  const [taken, setTaken] = useState(ask?.run ?? 0)
  const [aim, setAim] = useState<Asked | null>(ask ?? null)
  const [jump, setJump] = useState(0)
  /** Counts the frames it waits for the message of a hit. */
  const [waits, setWaits] = useState(0)
  if (ask && ask.run !== taken) {
    setTaken(ask.run)
    setQuery(ask.query)
    setAim(ask)
  }
  const [dir, setDir] = useState<1 | -1>(1)
  const [steps, setSteps] = useState(0)
  // What was found, and for which words: the last ones' matches are none of the next ones'.
  const [held, setHeld] = useState<{ q: string; ranges: Range[] }>({ q: '', ranges: NONE })
  const [closing, setClosing] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  // A hit of the palette brings the chat and this bar up together: the column, further down the
  // page, is there only once the bar's own layout effects have run.
  const [root, setRoot] = useState(column.current)
  useEffect(() => setRoot(column.current), [column])
  /** The match it stands on is a hit's or one stepped to, not just the first of the words. */
  const chosen = useRef(false)
  /** What the effects and timers below call, as of the last render. */
  const latest = useRef({
    onSearch,
    bring: (_: ScrollBehavior): void => {},
    show: (): boolean => false,
    close: (): void => {},
  })
  /** The glide to a match that is under way. */
  const glide = useRef<AbortController | null>(null)
  useEffect(() => () => glide.current?.abort(), [])
  const q = query.trim().toLowerCase()
  const ranges = q && held.q === q ? held.ranges : NONE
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
    // As wide as the head has room for (chat.css), and laid out at that width all the way.
    const wide = el.getBoundingClientRect().width
    const width = `${wide}px`
    const covered = wide - BUTTON
    el.animate(
      [
        { width: `${BUTTON}px`, minWidth: 0 },
        { width, minWidth: 0 },
      ],
      timing,
    )
    inner.animate(
      [
        { width, clipPath: clip(covered) },
        { width, clipPath: clip(0) },
      ],
      timing,
    )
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
    glide.current?.abort()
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
    const wide = el.getBoundingClientRect().width
    const width = `${wide}px`
    const covered = wide - BUTTON
    el.animate(
      [
        { width, minWidth: 0 },
        { width: `${BUTTON}px`, minWidth: 0 },
      ],
      timing,
    )
    inner.animate(
      [
        { width, clipPath: clip(0) },
        { width, clipPath: clip(covered) },
      ],
      { ...timing, fill: 'both' },
    )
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
    // On its way out it reads no more: the rows that were there for it are leaving.
    if (!root || !q || closing) return
    let found: Found = []
    const parts: Parts = new WeakMap()
    const take = (changed: ReadonlySet<Element>) => {
      const was = found
      found = look(root, q, was, changed, parts)
      const next = found.flatMap((one) => one.ranges)
      const moved = found
      setHeld((was) =>
        was.q === q &&
        was.ranges.length === next.length &&
        was.ranges.every((range, i) => range === next[i])
          ? was
          : { q, ranges: next },
      )
      const own = chosen.current
      if (was.length) setAt((n) => placeOf(n, was, moved, own))
    }
    take(new Set())
    const watch = new MutationObserver((records) => {
      const changed = new Set<Element>()
      for (const { target } of records) {
        let node: Node | null = target
        while (node && node.parentNode !== root) {
          if (node.nodeType === Node.ELEMENT_NODE && (node as Element).hasAttribute(PART))
            changed.add(node as Element)
          node = node.parentNode
        }
        if (node) changed.add(node as Element)
      }
      take(changed)
    })
    watch.observe(root, { childList: true, subtree: true, characterData: true })
    return () => watch.disconnect()
  }, [q, root, closing])

  const searching = q !== '' && !closing
  useEffect(() => {
    if (!searching) return
    latest.current.onSearch(true)
    return () => latest.current.onSearch(false)
  }, [searching])

  // A hit of the palette: its message's first match (earlier turns may still be on their way,
  // closed folds may be about to be drawn), or the message itself where the words aren't in it
  // as typed.
  useLayoutEffect(() => {
    if (!aim) return
    const box = boxOf(aim)
    if (!box && !whole) return
    // A long turn's rows come in some with each frame: until its message is there, or all of
    // them are, a match in the turn can be another one's.
    if (q && comes(aim)) {
      const frame = requestAnimationFrame(() => setWaits((n) => n + 1))
      return () => cancelAnimationFrame(frame)
    }
    const first = box ? ranges.findIndex((range) => box.contains(range.startContainer)) : -1
    const start = (n: number) => {
      chosen.current = true
      setAim(null)
      setAt(n)
      setJump((was) => was + 1)
    }
    if (first >= 0) return start(first)
    const timer = setTimeout(() => {
      if (!box) return start(0)
      setAim(null)
      const view = scroller.current
      const top = topOf(box)
      if (!view || top === null) return
      onReveal([])
      view.scrollTo({ top: view.scrollTop + top - view.getBoundingClientRect().top - 48 })
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [aim, ranges, whole, waits, root])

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

  /** A match can move while the view glides to it (earlier turns come in above it), and what keeps
      a turn in its place then ends the glide: as it ends, the view goes there if it isn't yet. A
      reader who takes the view meanwhile, or goes elsewhere with Latest, has it. */
  const arrive = (scroll: HTMLElement) => {
    const { signal } = (glide.current = new AbortController())
    const until = performance.now() + GLIDED_MS
    const over = () => glide.current?.abort()
    scroll.addEventListener(
      'scrollend',
      () => {
        over()
        if (performance.now() < until) latest.current.bring('auto')
      },
      { signal },
    )
    for (const taken of ['wheel', 'pointerdown', 'touchstart', 'keydown', PUT])
      scroll.addEventListener(taken, over, { signal, passive: true })
  }
  // Brings the current match into view: after a step, a hit asked for, or the first one of new
  // words; not when the page changed under it.
  const bring = (behavior: ScrollBehavior) => {
    glide.current?.abort()
    const now = ranges[current]
    const scroll = scroller.current
    if (!scroll || !now || now.collapsed) return
    const own = now.startContainer.parentElement?.closest(SCROLLS)
    if (own && own.scrollHeight > own.clientHeight)
      own.scrollTop +=
        now.getBoundingClientRect().top - own.getBoundingClientRect().top - own.clientHeight / 2
    const r = now.getBoundingClientRect()
    const view = scroll.getBoundingClientRect()
    // Not under the fades at the chat's edges (chat.css).
    if (r.top >= view.top + 56 && r.bottom <= view.bottom - 28) return
    onReveal([])
    // An answer that streams in is followed at the end: a slow start from there is taken back.
    const smooth = behavior === 'smooth' && !live
    if (smooth) arrive(scroll)
    scroll.scrollTo({
      top: scroll.scrollTop + r.top - view.top - view.height / 3,
      behavior: smooth ? 'smooth' : 'auto',
    })
  }
  /** Whether folds open for it: once they have, it may have to be looked for again. */
  const show = (): boolean => {
    const now = ranges[current]
    if (!now || now.collapsed) return false
    const folds = closedAround(now.startContainer)
    if (folds.length) onReveal(folds)
    // Folds that open while the view glides would move what it glides to: it goes there at once.
    bring(folds.length ? 'auto' : 'smooth')
    return folds.length > 0
  }
  useLayoutEffect(() => {
    latest.current = { onSearch, bring, show, close }
  })
  // A click into the text takes the focus out of the bar: Escape still closes it from there,
  // before the next one stops the agent (ChatView).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const text = scroller.current
      const inText = text?.contains(e.target as Node) && !text.closest('[inert]')
      if (inText ? !freeEscape(e) : !looseEscape(e, text)) return
      e.preventDefault()
      latest.current.close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [scroller])
  const has = current >= 0
  useLayoutEffect(() => {
    if (!has || !latest.current.show()) return
    const timer = setTimeout(() => latest.current.bring('smooth'), FOLD_MS)
    return () => clearTimeout(timer)
  }, [steps, jump])
  useLayoutEffect(() => {
    if (!has || aim) return
    latest.current.bring('smooth')
    let timer = setTimeout(() => {
      if (latest.current.show()) timer = setTimeout(() => latest.current.bring('smooth'), FOLD_MS)
    }, TYPED_MS)
    return () => clearTimeout(timer)
  }, [q, has])

  const step = (by: 1 | -1) => {
    if (!ranges.length) return
    chosen.current = true
    setDir(by)
    setAim(null)
    setAt((current + by + ranges.length) % ranges.length)
    setSteps((n) => n + 1)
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
              chosen.current = false
              setQuery(e.target.value)
              setAim(null)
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
            data-none={(q && whole && !ranges.length) || undefined}
          >
            {q &&
              (ranges.length ? (
                <>
                  <SwapText text={String(current + 1)} dir={dir} />
                  <span className="yl-find__of">/{ranges.length}</span>
                </>
              ) : (
                // Not while the rest of a long chat is still being drawn.
                whole && 'None'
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
