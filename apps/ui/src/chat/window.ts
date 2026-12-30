/**
 * Which turns of a chat's column are in the page. A long chat drawn whole made the browser lay
 * out, paint and hit-test every turn on every frame (a 1,500-turn chat: about 209,000 nodes,
 * a stream blocked the window all the time), so only the turns near what you see are drawn;
 * the turns above and below them are an empty space as tall as they were when last drawn.
 *
 * - The newest turns are always drawn (TAIL): an answer streams into the page, and following
 *   the end, Latest and End reach the real end as before.
 * - A turn leaves the page only in `update`, right after it was measured, so the space that
 *   stands for it is exactly as tall as it was. When turns come back, the turn you were
 *   looking at is kept where it was on the screen (the anchor).
 * - Turns this view never drew (a long chat that was all loaded before it was opened here)
 *   take no space: they're drawn STEP at a time as you near the top, the way a long chat's
 *   earlier turns come in from the server (ChatView's OLDER_NEAR).
 * - With words to find every turn is drawn: FindBar searches the page.
 * - Chats of FIRST_TURNS or fewer are drawn whole, as before, unless their column is very
 *   tall (TALL_PX: a few long replies).
 *
 * Nothing here runs per streamed piece: `update` runs on scroll, when the number of turns
 * changes and when find closes.
 */
import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
import { shiftView } from './follow'
import { REWRAPPED } from './place'

/** Turns drawn when a long chat opens: more than the newest turns it comes with from the
    server (NEWEST_TURNS, 30), so it opens as before. */
export const FIRST_TURNS = 40
/** A long chat (more turns than FIRST_TURNS, or earlier ones still on the server) opens with
    only its newest OPEN_TURNS drawn, and STEP more at a time before the first paint until the
    screen and a margin are full: its newest 30 turns laid out at once made one frame of 320 to
    440 ms (a chat of 400 or 2,000 messages, CPU x1). */
const OPEN_TURNS = 8
/** The newest turns, always drawn. */
const TAIL = 2
/** Turns never drawn here, drawn at a time as you near the top. */
const STEP = 10
/** Prepended turns of which STEP are drawn at once when the column starts at the chat's first
    turn (a page of earlier turns from the server, as you scroll up). */
const PAGE = 50
/** After turns came back, how long the turn at the top of the screen is kept in place while
    what came back settles (a picture in it loads, a code block is painted). */
const SETTLE_MS = 2000
/** Turns that were just drawn leave the page only after this, and not while fonts load: what
    they measure then is what they'll take as a space (a font, a picture, a painted code block
    can still change their height in the first moments). */
const QUIET_MS = 1000
/** Nearer the end than this, the column follows the end (follow.ts) and nothing is kept. */
const FOLLOWING = 48
/** A chat of FIRST_TURNS or fewer whose column is taller than this (and than TALL_VIEWS
    screens) is drawn near the screen as a long chat is: a few long replies (code, logs) made
    every frame of the next answer slower, as each was laid out again while it streamed
    (four 18,000-character code replies: frames 76 to 183 ms at CPU x4, flat with them out of
    the page). */
const TALL_PX = 12000
const TALL_VIEWS = 8

const tall = (box: HTMLElement) =>
  box.scrollHeight > Math.max(TALL_PX, TALL_VIEWS * box.clientHeight)

export type Span = {
  /** The first drawn turn. */
  from: number
  /** Where the first run of drawn turns ends (exclusive); from `tail` on they're drawn again. */
  to: number
  tail: number
  /** Heights of the spaces before `from` and between `to` and `tail`; null: no space. */
  above: number | null
  between: number | null
  /** Before the rows rest: only the turns on the screen stay drawn (ChatView). */
  narrow?: () => void
  /** Draws a turn at once if it isn't drawn, lets `place` scroll to it, and keeps it there
      while what's around it settles (a step to one of your messages, navigator.ts). */
  show?: (turn: number, place: () => void) => void
}

type Win = {
  /** Keys of the turns at `from`, `to` (null: to the end) and `tail`, with where they were. */
  from: string | null
  fromAt: number
  to: string | null
  toAt: number
  tail: string | null
  tailAt: number
  above: number | null
  between: number | null
  /** Every turn drawn (find is open, or was until `update` drew less). */
  all: boolean
  /** The column's gap, as last measured. */
  gap: number
  /** A chat of FIRST_TURNS or fewer drawn in part: narrowed before it rested, until all of it is drawn again. */
  part: boolean
  /** A chat just opened with its newest OPEN_TURNS: more are drawn before the first paint
      until the screen is full. */
  fill?: boolean
}

const BLANK: Win = {
  from: null,
  fromAt: 0,
  to: null,
  toAt: 0,
  tail: null,
  tailAt: 0,
  above: null,
  between: null,
  all: false,
  gap: 0,
  part: false,
}

const px = (value: string) => parseFloat(value) || 0

/** The first element of a turn's rows that has a box (the wrapper is `display: contents`). */
function firstBox(wrap: Element) {
  for (const el of wrap.children) if (el.getClientRects().length) return el
  return null
}

/** Where an element's margin box starts, from the top of the scroller's content. */
/** Where an element's margin box starts, from the top of the scroller's content, as laid out:
    a row still coming in (its translate and scale animated, chat.css) is measured where it
    lands. */
function topOf(el: Element, base: number) {
  const rect = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  let top = rect.top - px(style.marginTop) - base
  if (style.translate && style.translate !== 'none') top -= px(style.translate.split(' ')[1] ?? '')
  if (style.scale && style.scale !== 'none') {
    const parts = style.scale.split(' ')
    const scale = parseFloat(parts[1] ?? parts[0] ?? '1')
    if (scale > 0 && scale !== 1) top -= px(style.transformOrigin.split(' ')[1] ?? '') * (1 - scale)
  }
  return top
}

/**
 * A turn drawn again is already there: what comes in with an animation when it's new (a
 * message rising, a reply fading in, chat.css) is put at its end before it's painted.
 * All of them are found before any is finished: reading a CSS animation's timing brings the
 * page's style and layout up to date, so reading it after another one finished laid the page
 * out once per animation (55 times for five turns drawn back).
 * Several turns are asked for at once, at their column: each question goes through every animation
 * of the page, and 1,000 turns drawn for Find were 1,000 questions (13 s).
 */
export function settled(wraps: Iterable<Element>) {
  if (typeof CSSAnimation === 'undefined') return
  const own = new Set(wraps)
  const [first] = own
  const column = own.size > 1 ? first?.parentElement : null
  const within = (animation: Animation) => {
    let el = (animation.effect as KeyframeEffect | null)?.target ?? null
    while (el && el.parentElement !== column) el = el.parentElement
    return el !== null && own.has(el)
  }
  const running = column?.getAnimations
    ? column.getAnimations({ subtree: true }).filter(within)
    : [...own].flatMap((wrap) => wrap.getAnimations?.({ subtree: true }) ?? [])
  const ending: Animation[] = []
  for (const animation of running) {
    if (!(animation instanceof CSSAnimation)) continue
    if (animation.effect?.getTiming().iterations === Infinity) continue
    ending.push(animation)
  }
  for (const animation of ending) animation.finish()
}

/**
 * Measures the drawn turns: how far each one's first box is from the next box in the column
 * (its rows and the gaps after them, margins included). A turn that draws nothing measures 0.
 */
function measure(col: HTMLElement, box: HTMLElement, sizes: Map<string, number>) {
  const style = getComputedStyle(col)
  const gap = px(style.rowGap)
  const base = box.getBoundingClientRect().top - box.scrollTop
  const rect = col.getBoundingClientRect()
  const tops = new Map<string, number>()
  let open: string | null = null
  let openTop = 0
  const close = (top: number) => {
    if (open !== null) sizes.set(open, top - openTop)
    open = null
  }
  for (const child of col.children) {
    const key = (child as HTMLElement).dataset.turn
    const first =
      key === undefined ? (child.getClientRects().length ? child : null) : firstBox(child)
    if (!first) {
      if (key !== undefined) sizes.set(key, 0)
      continue
    }
    const top = topOf(first, base)
    close(top)
    if (key !== undefined) {
      open = key
      openTop = top
      tops.set(key, top)
    }
  }
  close(rect.bottom - px(style.paddingBottom) - px(style.borderBottomWidth) - base + gap)
  return {
    gap,
    base,
    tops,
    contentTop: rect.top + px(style.paddingTop) + px(style.borderTopWidth) - base,
  }
}

function tailTop(
  col: HTMLElement,
  from: number,
  count: number,
  keyOf: (turn: number) => string,
  base: number,
) {
  for (let i = from; i < count; i++) {
    const at = turnTop(col, keyOf(i), base)
    if (at !== null) return at
  }
  return null
}

/**
 * Whether the screen is well inside what's drawn, and not much more is drawn than it needs:
 * then there's nothing to measure (a few reads, so scrolling and following a stream cost no
 * more than that).
 */
function calm(
  col: HTMLElement,
  box: HTMLElement,
  now: Span,
  count: number,
  keyOf: (turn: number) => string,
) {
  const top = box.scrollTop
  const height = box.clientHeight
  const over = Math.max(600, height * 1.5)
  const base = box.getBoundingClientRect().top - top
  const rect = col.getBoundingClientRect()
  const above = col.querySelector(':scope > [data-space="above"]')
  const between = col.querySelector(':scope > [data-space="between"]')
  const hasGap = now.to < now.tail
  const start = (above ? above.getBoundingClientRect().bottom : rect.top) - base
  const end = between
    ? between.getBoundingClientRect().top - base
    : hasGap
      ? (tailTop(col, now.tail, count, keyOf, base) ?? rect.bottom - base)
      : rect.bottom - base
  if (now.from > 0 && start > top - over / 2) return false
  if (hasGap && end < top + height + over / 2) return false
  if (start < top - 3 * over) return false
  if (hasGap) return end <= top + height + 3 * over
  const tail = tailTop(col, Math.max(0, count - TAIL), count, keyOf, base)
  return Math.min(end, tail ?? end) <= top + height + 3 * over
}

function turnTop(col: HTMLElement, key: string, base: number) {
  const wrap = col.querySelector(`:scope > [data-turn="${CSS.escape(key)}"]`)
  const first = wrap && firstBox(wrap)
  return first ? topOf(first, base) : null
}

export function useTurnWindow({
  count,
  keyOf,
  more = false,
  finding,
  scroller,
  column,
  resting,
}: {
  /** The chat's turns. */
  count: number
  /** A turn's key (its first row's). */
  keyOf: (turn: number) => string
  /** The chat has earlier turns still on the server (a long chat). */
  more?: boolean
  finding: boolean
  scroller: RefObject<HTMLElement | null>
  column: RefObject<HTMLElement | null>
  /** The chat's tab is out of sight and its rows rest (ChatView): nothing is measured. */
  resting?: boolean
}): Span {
  // Each turn's height as last drawn, by key (kept for this view of the chat only).
  const [sizes] = useState(() => new Map<string, number>())
  const [win, setWin] = useState(BLANK)

  const at = (key: string | null, hint: number) => {
    if (key === null) return -1
    if (hint < count && keyOf(hint) === key) return hint
    for (let i = 0; i < count; i++) if (keyOf(i) === key) return i
    return -1
  }

  let span: Span = { from: 0, to: count, tail: count, above: null, between: null }
  let expandForFind = false
  if (finding && !win.all && (win.from === null || count === 0)) {
    setWin({ ...win, all: true, fill: false })
  } else if (count > 0 && !win.all) {
    let from = at(win.from, win.fromAt)
    const to = win.to === null ? count : at(win.to, win.toAt)
    const tail = win.to === null ? count : at(win.tail, win.tailAt)
    if (win.from === null || from < 0 || to < 0 || tail < 0) {
      if (finding) {
        setWin({ ...win, all: true, fill: false })
      } else {
        // A chat opening (or what was drawn is gone: a turn was restored or sent again in
        // other words): its newest turns, with space above for any drawn before.
        const start = count > FIRST_TURNS ? count - FIRST_TURNS : 0
        from =
          (more || count > FIRST_TURNS) && count - OPEN_TURNS > start ? count - OPEN_TURNS : start
        let above = 0
        for (let i = 0; i < from; i++) above += sizes.get(keyOf(i)) ?? 0
        setWin({
          ...BLANK,
          from: keyOf(from),
          fromAt: from,
          above: above > 0 ? above - win.gap : null,
          gap: win.gap,
          part: count <= FIRST_TURNS && from > 0,
          fill: from > start,
        })
      }
    } else if (finding && from === 0 && to === count) {
      setWin({ ...win, all: true, fill: false })
    } else if (finding) {
      // Keep the currently drawn turns for this commit so the layout effect can snapshot the
      // visible turn's viewport position before expanding to all turns (still before paint).
      span = { from, to, tail, above: win.above, between: win.between }
      expandForFind = true
    } else if (from > 0 && win.fromAt === 0 && win.from !== null && from <= PAGE) {
      // Earlier turns came in above the chat's first turn: the newest STEP of them are drawn
      // at once, the rest STEP at a time as you near the top (a page of 30 drawn at once made
      // one frame of 250 to 550 ms each time one came in while scrolling up).
      const first = Math.max(0, from - STEP)
      setWin({
        ...win,
        from: keyOf(first),
        fromAt: first,
        part: win.part || (count <= FIRST_TURNS && first > 0),
      })
      span = { from: first, to, tail, above: win.above, between: win.between }
    } else {
      span = { from, to, tail, above: win.above, between: win.between }
      // Earlier turns came in: where the drawn ones are now, so they're found at once again.
      if (from !== win.fromAt || (win.to !== null && (to !== win.toAt || tail !== win.tailAt)))
        setWin({ ...win, fromAt: from, toAt: to, tailAt: tail })
    }
  }

  // A chat just opened with its newest OPEN_TURNS: STEP more, before the first paint, until
  // the screen and a margin above it are full (or its newest FIRST_TURNS are drawn). An update
  // in a layout effect is drawn again before the browser paints.
  useLayoutEffect(() => {
    if (!win.fill || finding || win.all) return
    const box = scroller.current
    const col = column.current
    const now = at(win.from, win.fromAt)
    const start = count > FIRST_TURNS ? count - FIRST_TURNS : 0
    const space = col?.querySelector(':scope > [data-space="above"]')
    const drawnHeight =
      (col?.getBoundingClientRect().height ?? 0) - (space?.getBoundingClientRect().height ?? 0)
    const need = box ? box.clientHeight + Math.max(600, box.clientHeight * 1.5) : 0
    if (!box || !col || now <= start || drawnHeight >= need) {
      setWin((was) => (was.fill ? { ...was, fill: false } : was))
      return
    }
    const from = Math.max(start, now - STEP)
    let above = 0
    for (let i = 0; i < from; i++) above += sizes.get(keyOf(i)) ?? 0
    setWin({
      ...win,
      from: keyOf(from),
      fromAt: from,
      above: above > 0 ? above - win.gap : null,
      part: count <= FIRST_TURNS && from > 0,
      fill: from > start,
    })
  })

  const live = useRef({ count, keyOf, finding, win, span, resting })
  useLayoutEffect(() => {
    live.current = { count, keyOf, finding, win, span, resting }
  })

  // tight: before the rows rest (ChatView), only the turns on the screen stay drawn, so they
  // are all that is drawn again when the tab comes back.
  const update = useRef((tight = false) => void tight)
  // The turn kept in place after turns came back, where it is on the screen, and until when.
  // (`top`: the scroll place it was seen at; scrolled since, it's not put back.)
  const settle = useRef<{ key: string; offset: number; top: number; until: number } | null>(null)
  const watch = useRef<{ observer: ResizeObserver; col: Element | null } | null>(null)
  // Until when turns just drawn stay, and the timer that looks again then.
  const quiet = useRef({ until: 0, timer: 0, fonts: false })
  useLayoutEffect(() => {
    update.current = (tight = false) => {
      const {
        count: n,
        keyOf: key,
        finding: busy,
        win: was,
        span: now,
        resting: out,
      } = live.current
      const box = scroller.current
      const col = column.current
      if (!box || !col || n === 0 || busy || out) return
      if (n <= FIRST_TURNS && !tight && !was.part && !tall(box)) {
        if (was.all) flushSync(() => setWin({ ...was, all: false }))
        return
      }
      const kept = settle.current
      if (kept && performance.now() < kept.until) {
        // Scrolled meanwhile: the place to keep is where it is now.
        const at = turnTop(col, kept.key, box.getBoundingClientRect().top - box.scrollTop)
        if (at !== null) {
          kept.offset = at - box.scrollTop
          kept.top = box.scrollTop
        }
      }
      if (watch.current && watch.current.col !== col) {
        watch.current.observer.observe(col)
        watch.current.col = col
      }
      if (!was.all && !tight && calm(col, box, now, n, key)) return
      const m = measure(col, box, sizes)
      const top = box.scrollTop
      const height = box.clientHeight
      // Where every turn is, from the drawn ones and the measured sizes of the rest.
      const pos = new Float64Array(n)
      const ext = new Float64Array(n)
      let y = m.contentTop
      let first = -1
      for (let i = 0; i < n; i++) {
        const k = key(i)
        const drawnTop = m.tops.get(k)
        if (drawnTop !== undefined) y = drawnTop
        pos[i] = y
        const size = sizes.get(k)
        if (size === undefined) continue
        if (first < 0) first = i
        ext[i] = size
        y += size
      }
      if (first < 0) return
      const after = (edge: number) => {
        for (let i = first; i < n; i++) if (pos[i]! + ext[i]! > edge) return i
        return n - 1
      }
      const before = (edge: number) => {
        for (let i = n - 1; i > first; i--) if (pos[i]! < edge) return i
        return first
      }
      const over = tight ? Math.max(200, height * 0.5) : Math.max(600, height * 1.5)
      const needFrom = after(top - over / 2)
      const needTo = Math.max(needFrom, before(top + height + over / 2))
      const grow = !tight && needFrom === first && first > 0
      const drawn = (i: number) => was.all || (i >= now.from && i < now.to) || i >= now.tail
      let covered = !grow && !was.all
      for (let i = needFrom; covered && i <= needTo; i++) covered = drawn(i)
      // Turns drawn far from the screen (earlier turns came in above, or you went far):
      // drawn less, once they've settled.
      const farFrom = after(top - 3 * over)
      const farTo = before(top + height + 3 * over)
      const away = (i: number) => i < farFrom || (i > farTo && i < n - TAIL)
      let fine = covered
      for (let i = now.from; fine && i < Math.min(now.to, n); i++) fine = !away(i)
      for (let i = Math.max(now.to, now.tail); fine && i < n; i++) fine = !away(i)
      if (fine && !tight) return
      const wait = quiet.current.until - performance.now()
      const fonts = typeof document.fonts !== 'undefined' && document.fonts.status === 'loading'
      if (!tight && covered && (wait > 0 || fonts)) {
        if (!quiet.current.timer)
          quiet.current.timer = window.setTimeout(
            () => {
              quiet.current.timer = 0
              update.current()
            },
            Math.max(100, wait),
          )
        if (fonts && !quiet.current.fonts) {
          quiet.current.fonts = true
          void document.fonts.ready.then(() => {
            quiet.current.fonts = false
            update.current()
          })
        }
        return
      }

      const lo = after(top - over)
      let hi = Math.max(lo, before(top + height + over))
      // Prefer a currently drawn turn overlapping the viewport as the pivot so a fast scroll
      // across an unmeasured gap expands from the edge the reader came from, falling back to
      // the first measured turn at the viewport top when jumping straight into a spacer.
      let anchorIdx = -1
      for (let i = first; i < n; i++) {
        if (drawn(i) && ext[i]! > 0 && pos[i]! + ext[i]! > top && pos[i]! < top + height) {
          anchorIdx = i
          break
        }
      }
      if (anchorIdx < 0) {
        for (let i = first; i < n; i++) {
          if (ext[i]! > 0 && pos[i]! + ext[i]! > top) {
            anchorIdx = i
            break
          }
        }
      }
      const pivot = anchorIdx >= 0 ? anchorIdx : Math.min(hi, n - 1)
      let gapAbove = -1
      for (let i = Math.min(pivot, hi); i >= lo; i--) {
        if (!sizes.has(key(i))) {
          gapAbove = i
          break
        }
      }
      let from =
        gapAbove >= 0
          ? tight
            ? Math.min(pivot, gapAbove + 1)
            : Math.max(lo, gapAbove - STEP + 1)
          : grow
            ? Math.max(0, first - STEP)
            : lo
      let gapBelow = -1
      for (let i = Math.max(pivot, from); i <= hi; i++) {
        if (!sizes.has(key(i))) {
          gapBelow = i
          break
        }
      }
      if (gapBelow >= 0) {
        hi = tight ? Math.max(from, gapBelow - 1) : Math.min(hi, gapBelow + STEP - 1)
      }
      // A box you're typing in (a message being edited) stays in the page with its words.
      const typing = document.activeElement?.closest(
        'textarea, input, [contenteditable=""], [contenteditable="true"]',
      )
      const held =
        typing && col.contains(typing) ? typing.closest<HTMLElement>('[data-turn]') : null
      for (let i = 0; held && i < n; i++)
        if (key(i) === held.dataset.turn) {
          from = Math.min(from, i)
          hi = Math.max(hi, i)
          break
        }
      const tail = Math.max(0, n - TAIL)
      const to = hi + 1 >= tail ? null : hi + 1
      // Nothing to change (a box you're typing in keeps turns far from the screen drawn).
      if (
        !was.all &&
        from === now.from &&
        (to ?? n) === now.to &&
        (to === null || tail === now.tail)
      )
        return
      // The turn at the top of the screen, and where it is now: kept there once drawn.
      let anchor: { key: string; top: number } | null = null
      for (let i = from; i <= hi && !anchor; i++)
        if (ext[i]! > 0 && pos[i]! + ext[i]! > top) anchor = { key: key(i), top: pos[i]! }
      if (!anchor && to !== null) {
        for (let i = tail; i < n && !anchor; i++)
          if (ext[i]! > 0 && pos[i]! + ext[i]! > top) anchor = { key: key(i), top: pos[i]! }
      }
      let above = 0
      for (let i = first; i < from; i++) above += ext[i]!
      let between = 0
      if (to !== null) for (let i = to; i < tail; i++) between += ext[i]!
      quiet.current.until = performance.now() + QUIET_MS
      const wasDrawn = new Set<string>()
      for (let i = 0; i < n; i++) if (drawn(i)) wasDrawn.add(key(i))
      flushSync(() =>
        setWin({
          from: key(from),
          fromAt: from,
          to: to === null ? null : key(to),
          toAt: to ?? n,
          tail: key(tail),
          tailAt: tail,
          above: above > 0 ? above - m.gap : null,
          between: between > 0 ? between - m.gap : null,
          all: false,
          gap: m.gap,
          part: n <= FIRST_TURNS && (from > 0 || to !== null),
        }),
      )
      settled(
        [...col.querySelectorAll<HTMLElement>(':scope > [data-turn]')].filter(
          (wrap) => !wasDrawn.has(wrap.dataset.turn!),
        ),
      )
      if (!anchor) return
      const moved = turnTop(col, anchor.key, box.getBoundingClientRect().top - box.scrollTop)
      if (moved === null) return
      if (Math.abs(moved - anchor.top) >= 0.5) shiftView(box, moved - anchor.top)
      settle.current = {
        key: anchor.key,
        offset: moved - box.scrollTop,
        top: box.scrollTop,
        until: performance.now() + SETTLE_MS,
      }
    }
  })

  // What came back into the page may still change its height (a picture loads when seen):
  // for a while, the turn at the top of the screen is kept where it was.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const kept = settle.current
      const box = scroller.current
      const col = column.current
      if (!kept || !box || !col || performance.now() > kept.until) return
      if (box.scrollHeight - box.clientHeight - box.scrollTop < FOLLOWING) return
      const at = turnTop(col, kept.key, box.getBoundingClientRect().top - box.scrollTop)
      if (at === null) return
      if (box.scrollTop !== kept.top) {
        // Scrolled since (you, or the follower gliding to the end): that place is kept.
        kept.offset = at - box.scrollTop
        kept.top = box.scrollTop
        return
      }
      const shift = at - box.scrollTop - kept.offset
      if (Math.abs(shift) < 0.5) return
      shiftView(box, shift)
      kept.top = box.scrollTop
    })
    watch.current = { observer, col: null }
    return () => {
      observer.disconnect()
      watch.current = null
    }
  }, [scroller, column])

  useEffect(() => {
    // Caught on the way down: the scroller may come later than this view (no chat yet).
    const onScroll = (e: Event) => {
      if (e.target === scroller.current) update.current()
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    // Laid out for another width, turns that filled the screen may not any more, and no scroll
    // tells of it: the screen showed only the space around them until the reader scrolled.
    document.addEventListener(REWRAPPED, onScroll, { capture: true })
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true })
      document.removeEventListener(REWRAPPED, onScroll, { capture: true })
    }
  }, [scroller])
  // New turns, find closed, a chat opened: what's drawn is worked out again (before the
  // next frame, out of React's commit, so it can draw at once).
  useEffect(() => {
    quiet.current.until = performance.now() + QUIET_MS
    const frame = requestAnimationFrame(() => update.current())
    return () => cancelAnimationFrame(frame)
  }, [count, finding, win.all, resting])
  useEffect(() => () => clearTimeout(quiet.current.timer), [])

  // The rows back from resting, before they're painted: what comes in with an animation is
  // at its end (they were there all along), and the turn at the top of the screen is kept
  // where it was while what came back settles (a picture decodes again).
  const rested = useRef(resting)
  // How wide the column was when it was narrowed to the screen, and whether turns drawn again
  // are still to be put at their end.
  const narrowedAt = useRef<number | null>(null)
  const finishing = useRef(false)
  useLayoutEffect(() => {
    const woke = rested.current && !resting
    rested.current = resting
    const box = scroller.current
    const col = column.current
    if (!woke || !box || !col) return
    const width = narrowedAt.current
    narrowedAt.current = null
    if (width !== null && col.clientWidth !== width && live.current.win.part) {
      // The column isn't as wide as when its turns were measured (the panel opened or
      // closed meanwhile): their sizes are no longer theirs, so all of it is drawn again.
      finishing.current = true
      setWin((was) => ({ ...BLANK, gap: was.gap, from: live.current.keyOf(0) }))
      return
    }
    const base = box.getBoundingClientRect().top - box.scrollTop
    let anchor: { key: string; top: number } | null = null
    const wraps = col.querySelectorAll<HTMLElement>(':scope > [data-turn]')
    settled(wraps)
    for (const wrap of wraps) {
      const first: Element | null = anchor ? null : firstBox(wrap)
      if (first && first.getBoundingClientRect().bottom - base > box.scrollTop)
        anchor = { key: wrap.dataset.turn!, top: topOf(first, base) }
    }
    if (!anchor) return
    if (watch.current && watch.current.col !== col) {
      watch.current.observer.observe(col)
      watch.current.col = col
    }
    settle.current = {
      key: anchor.key,
      offset: anchor.top - box.scrollTop,
      top: box.scrollTop,
      until: performance.now() + SETTLE_MS,
    }
  }, [resting, scroller, column])
  // Drawn whole again after waking: what came in is at its end before it's painted.
  useLayoutEffect(() => {
    if (!finishing.current) return
    finishing.current = false
    const col = column.current
    if (col) settled(col.querySelectorAll(':scope > [data-turn]'))
  })

  const narrow = () => {
    update.current(true)
    narrowedAt.current = column.current?.clientWidth ?? null
  }
  // A turn far from what's drawn: it and the few after it are drawn instead, with spaces as
  // tall as the measured turns around them, so the column can be put at it straight away;
  // `update` works out the rest from there once it's scrolled, as after any scroll.
  // `place` then puts the column where it should be, and that turn is kept there while what's
  // around it settles (a picture above it loads), as after turns came back.
  const show = (turn: number, place: () => void) => {
    const { count: n, keyOf: key, win: was, span: now } = live.current
    if (turn < 0 || turn >= n) return
    settle.current = null
    if (!was.all && !((turn >= now.from && turn < now.to) || turn >= now.tail)) draw(turn)
    place()
    const box = scroller.current
    const col = column.current
    if (!box || !col || was.all) return
    const at = turnTop(col, key(turn), box.getBoundingClientRect().top - box.scrollTop)
    if (at === null) return
    if (watch.current && watch.current.col !== col) {
      watch.current.observer.observe(col)
      watch.current.col = col
    }
    settle.current = {
      key: key(turn),
      offset: at - box.scrollTop,
      top: box.scrollTop,
      until: performance.now() + SETTLE_MS,
    }
  }
  const draw = (turn: number) => {
    const { count: n, keyOf: key, win: was, span: now } = live.current
    const tail = Math.max(0, n - TAIL)
    const hi = Math.min(n - 1, turn + STEP - 1)
    const to = hi + 1 >= tail ? null : hi + 1
    let above = 0
    for (let i = 0; i < turn; i++) above += sizes.get(key(i)) ?? 0
    let between = 0
    if (to !== null) for (let i = to; i < tail; i++) between += sizes.get(key(i)) ?? 0
    const wasDrawn = new Set<string>()
    for (let i = 0; i < n; i++)
      if ((i >= now.from && i < now.to) || i >= now.tail) wasDrawn.add(key(i))
    quiet.current.until = performance.now() + QUIET_MS
    flushSync(() =>
      setWin({
        from: key(turn),
        fromAt: turn,
        to: to === null ? null : key(to),
        toAt: to ?? n,
        tail: key(tail),
        tailAt: tail,
        above: above > 0 ? above - was.gap : null,
        between: between > 0 ? between - was.gap : null,
        all: false,
        gap: was.gap,
        part: n <= FIRST_TURNS,
      }),
    )
    const col = column.current
    if (col)
      settled(
        [...col.querySelectorAll<HTMLElement>(':scope > [data-turn]')].filter(
          (wrap) => !wasDrawn.has(wrap.dataset.turn!),
        ),
      )
  }
  // When Find opens on a windowed chat, snapshot the visible turn's viewport position before
  // expanding to all turns, then restore scrollTop synchronously before the browser paints.
  const expandAnchor = useRef<{
    key: string
    offset: number
    /** The scroll place it was seen at. */
    top: number
    wasDrawn: Set<string>
  } | null>(null)
  useLayoutEffect(() => {
    const box = scroller.current
    const col = column.current
    if (expandForFind) {
      if (box && col) {
        const base = box.getBoundingClientRect().top - box.scrollTop
        const wraps = col.querySelectorAll<HTMLElement>(':scope > [data-turn]')
        const wasDrawn = new Set<string>()
        let anchor: { key: string; offset: number } | null = null
        for (const wrap of wraps) {
          const k = wrap.dataset.turn!
          wasDrawn.add(k)
          if (anchor) continue
          const first = firstBox(wrap)
          if (!first) continue
          const visible = [...wrap.children].some(
            (child) =>
              child.getClientRects().length > 0 &&
              child.getBoundingClientRect().bottom - base > box.scrollTop,
          )
          if (visible) anchor = { key: k, offset: topOf(first, base) - box.scrollTop }
        }
        expandAnchor.current = anchor ? { ...anchor, top: box.scrollTop, wasDrawn } : null
      }
      // In between other work: 2,000 messages drawn in one go froze the page for seconds, the
      // words being typed with it.
      startTransition(() => setWin((was) => (was.all ? was : { ...was, all: true, fill: false })))
      return
    }
    const kept = expandAnchor.current
    if (!kept || !win.all || !box || !col) return
    expandAnchor.current = null
    settled(
      [...col.querySelectorAll<HTMLElement>(':scope > [data-turn]')].filter(
        (wrap) => !kept.wasDrawn.has(wrap.dataset.turn!),
      ),
    )
    const at = turnTop(col, kept.key, box.getBoundingClientRect().top - box.scrollTop)
    if (at === null) return
    // Scrolled meanwhile, the place to keep is where it is now.
    const offset = kept.offset - (box.scrollTop - kept.top)
    const shift = at - box.scrollTop - offset
    if (Math.abs(shift) >= 0.5) shiftView(box, shift)
    if (watch.current && watch.current.col !== col) {
      watch.current.observer.observe(col)
      watch.current.col = col
    }
    settle.current = {
      key: kept.key,
      offset,
      top: box.scrollTop,
      until: performance.now() + SETTLE_MS,
    }
  }, [expandForFind, win.all, scroller, column])

  return win.all || (finding && !expandForFind)
    ? { from: 0, to: count, tail: count, above: null, between: null, narrow, show }
    : { ...span, narrow, show }
}

/**
 * The rows after a row of the column, past the box its turn sits in: the column's rows are
 * no longer all siblings (for the edit morph, items.tsx, which moves what's below a message).
 */
export function rowsAfter(row: Element): HTMLElement[] {
  const all: HTMLElement[] = []
  const add = (at: Element) => {
    if (!(at instanceof HTMLElement)) return
    if (at.dataset.turn !== undefined) for (const one of at.children) add(one)
    else all.push(at)
  }
  for (let at = row.nextElementSibling; at; at = at.nextElementSibling) add(at)
  const turn = row.parentElement
  if (turn?.dataset.turn !== undefined)
    for (let at = turn.nextElementSibling; at; at = at.nextElementSibling) add(at)
  return all
}
