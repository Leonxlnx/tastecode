/**
 * A strip of tabs over a card, as the right panel has for its tools and the dashboard card
 * for its pages: what both share. The markup and the look are each strip's own (panel.css:
 * .yl-ptabs, .yl-ptab, the white tab .yl-on); this is how the strip moves.
 *
 * Tabs make room for each other: when one opens, closes or comes up, every tab glides from
 * the width it had to its new one (a new one from nothing, a closed one folding to nothing
 * where it was before it goes), so none jumps along the strip. Short of room they shrink,
 * names fading at their ends, down to their icons. The white tab glides to where its tab
 * ends up on the same curve, so it stays under it, and the card's top-left corner follows
 * it (--yl-on-x on the card). Placed at once the first time; with no tabs the corner is
 * the card's own.
 *
 * The hook is called by the component that draws both the strip and the card, so its
 * layout effect runs once both are there.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import { reducedMotion } from './pages/motion'

/** The room between tabs (panel.css). */
const TAB_GAP = 12
/** Tabs grow, shrink and fold on the white tab's glide, so it stays under its tab. */
const TAB_MS = 320
const TAB_EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'
/** Narrower than this, a tab's name has no room: it fades, the icon centres, and it has
    no cross (panel.css). */
const TAB_NARROW = 56

/** A length on the device's pixel grid, so edges at rest are crisp. */
const snap = (px: number) => Math.round(px * devicePixelRatio) / devicePixelRatio

/** Runs `set` on an element's properties; when `instant`, with its transitions off for it. */
function put(el: HTMLElement, set: () => void, instant: boolean) {
  if (!instant) return set()
  el.dataset.instant = ''
  set()
  // Settle the style while transitions are off, so turning them back on starts none.
  void getComputedStyle(el).getPropertyValue('--yl-on-x')
  delete el.dataset.instant
}

/**
 * `tabs`: the open ones, in order; `on`: the one that's up; `prefix`: what a tab's button
 * id starts with (its id is the prefix and the tab's). `corner`: the card, when it isn't
 * drawn by the strip's own component (else put the `card` that comes back on it). `owner`:
 * whose tabs these are; when it changes (the right panel of another of the card's tabs),
 * the strip is laid out at once, nothing gliding.
 *
 * Gives back the refs for the strip's list, the white tab and the card, and the tabs as
 * drawn: the open ones, and those just closed, still there while they fold away (`gone`).
 */
export function useTabStrip<T extends string>(
  tabs: T[],
  on: T | null,
  prefix: string,
  corner?: RefObject<HTMLElement | null>,
  owner = '',
) {
  const list = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLSpanElement>(null)
  const own = useRef<HTMLDivElement>(null)
  const card = corner ?? own
  // How far the tabs were scrolled when the white tab was last placed.
  const scrolled = useRef(0)
  // Tabs just closed, folding away where they were (`at`: their place among the tabs).
  const [leaving, setLeaving] = useState<{ id: T; at: number }[]>([])
  const [lastTabs, setLastTabs] = useState(tabs)
  const [lastOwner, setLastOwner] = useState(owner)
  if (lastOwner !== owner) {
    setLastOwner(owner)
    setLastTabs(tabs)
    setLeaving([])
  } else if (lastTabs.join() !== tabs.join()) {
    setLastTabs(tabs)
    const gone = lastTabs
      .filter((id) => !tabs.includes(id))
      .map((id) => ({ id, at: lastTabs.indexOf(id) }))
    const kept = leaving.filter((one) => !tabs.includes(one.id))
    setLeaving(reducedMotion() ? [] : [...kept, ...gone])
  }
  useEffect(() => {
    if (!leaving.length) return
    const timer = window.setTimeout(() => setLeaving([]), TAB_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  // The tabs as drawn: the open ones, and the closing ones where they were.
  const drawn: { id: T; gone: boolean }[] = tabs.map((id) => ({ id, gone: false }))
  for (const one of [...leaving].sort((a, b) => a.at - b.at))
    drawn.splice(Math.min(one.at, drawn.length), 0, { id: one.id, gone: true })

  // Each tab's width as last drawn (mid-glide too), by its id, so a change can glide from
  // there; narrow ones marked.
  const widths = useRef(new Map<string, number>())
  const sizes = useRef<{ box: HTMLElement; watch: ResizeObserver } | null>(null)
  const settling = useRef(0)
  const placedFor = useRef(owner)
  // Which tabs there are, as one value: the strip is laid out again when that changes, not
  // each time the caller makes the same list anew (that would start the glides over).
  const open = tabs.join()

  useLayoutEffect(() => {
    const cornerEl = card.current
    const box = list.current
    const white = mark.current
    if (!cornerEl) return
    if (!box || !white) {
      put(cornerEl, () => cornerEl.style.removeProperty('--yl-on-x'), true)
      return
    }
    // A new strip: forget the last one's tabs (none of these grow in).
    if (sizes.current?.box !== box) {
      sizes.current?.watch.disconnect()
      widths.current.clear()
      const watch = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const tab = entry.target as HTMLElement
          const width = entry.borderBoxSize[0]?.inlineSize ?? tab.getBoundingClientRect().width
          widths.current.set(tab.dataset['tab']!, width)
          tab.toggleAttribute('data-narrow', width < TAB_NARROW)
        }
      })
      sizes.current = { box, watch }
    }
    // Another owner's tabs: placed at once, as a new strip's are.
    const switched = placedFor.current !== owner
    placedFor.current = owner
    if (switched) widths.current.clear()
    const fresh = widths.current.size === 0
    const items = [...box.querySelectorAll<HTMLElement>('.yl-ptab')]
    // Where every tab ends up: running glides stopped, closed ones folded away.
    for (const tab of items) {
      for (const running of tab.getAnimations()) if (running.id === 'yl-tab') running.cancel()
      const end = tab.dataset['leaving'] !== undefined
      // (A tab opened again as it was closing is the same element: unfolded.)
      Object.assign(tab.style, {
        flex: end ? 'none' : '',
        width: end ? '0px' : '',
        minWidth: end ? '0px' : '',
        marginRight: end ? `-${TAB_GAP}px` : '',
      })
    }
    const shown = box.getClientRects().length > 0
    const ends = items.map((tab) => tab.getBoundingClientRect().width)

    const place = (instant: boolean) => {
      const tab = box.querySelector<HTMLElement>('.yl-ptab[data-on]')
      if (!tab) return
      const from = box.getBoundingClientRect()
      const r = tab.getBoundingClientRect()
      const left = snap(r.left - from.left)
      const width = snap(r.right - from.left) - left
      scrolled.current = box.scrollLeft
      const first = !white.style.getPropertyValue('--yl-on-x')
      put(
        white,
        () => {
          white.style.setProperty('--yl-on-x', String(left + box.scrollLeft))
          white.style.setProperty('--yl-on-w', String(width))
        },
        instant || first,
      )
      put(
        cornerEl,
        () => cornerEl.style.setProperty('--yl-on-x', String(left)),
        instant || first || !cornerEl.style.getPropertyValue('--yl-on-x'),
      )
    }
    // The tab that's up in sight when they run past the strip, then the white tab to it.
    if (on)
      document
        .getElementById(`${prefix}${on}`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    place(switched)

    // Then each tab glides there from where it was. Every tab is held to its glide while
    // they move, even one that ends as it was: left to flex, it would take the room the
    // others haven't yet given back.
    const moves = items.map((tab, i) => {
      const was = widths.current.get(tab.dataset['tab']!)
      return {
        tab,
        from: was ?? (tab.dataset['leaving'] !== undefined ? ends[i]! : 0),
        to: ends[i]!,
      }
    })
    if (
      shown &&
      !fresh &&
      !reducedMotion() &&
      moves.some(({ from, to }) => Math.abs(from - to) >= 0.5)
    ) {
      // Folded to nothing, its gap goes too.
      const at = (width: number): Keyframe => ({
        flex: '0 0 auto',
        width: `${width}px`,
        minWidth: '0px',
        maxWidth: 'none',
        marginRight: `${width < 0.5 ? -TAB_GAP : 0}px`,
      })
      for (const { tab, from, to } of moves)
        tab.animate([at(from), at(to)], { duration: TAB_MS, easing: TAB_EASE, id: 'yl-tab' })
      settling.current = performance.now() + TAB_MS
    }
    for (const tab of items) sizes.current.watch.observe(tab)

    // As the strip's room changes (or fonts), placed again; not while tabs glide (it's
    // placed where they end up).
    const watch = new ResizeObserver(() => {
      if (performance.now() >= settling.current) place(false)
    })
    watch.observe(box)
    // Scrolled by hand, the corner keeps up at once (the white tab scrolls with the tabs).
    const onScroll = () => {
      if (box.scrollLeft !== scrolled.current) place(true)
    }
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      watch.disconnect()
      box.removeEventListener('scroll', onScroll)
    }
    // `card` is a ref: the same one each time.
  }, [open, on, leaving, prefix, card, owner])

  // The strip's own watcher goes with it.
  useEffect(() => () => sizes.current?.watch.disconnect(), [])

  return { list, mark, card: own, drawn }
}

/** A list with one of its items moved to `to` (its place once it's out of the list). */
export function moved<T>(items: T[], at: number, to: number): T[] {
  if (at < 0 || at === to) return items
  const rest = items.filter((_, i) => i !== at)
  return [...rest.slice(0, to), items[at]!, ...rest.slice(to)]
}

/** How far the pointer moves before a press on a tab becomes a drag. */
const DRAG_FROM = 4

/**
 * Dragging a tab to another place in its strip (the user's ask). Pressed and moved a few
 * pixels, the tab follows the pointer while the others glide aside as it passes their
 * middles; let go, it settles into its place. The order changes as it goes (`onMove`: the
 * tab and its new place among the open ones), so the strip lays itself out as for any
 * change, and the white tab rides with the dragged one when that's the tab that's up. A
 * drag isn't a press: the click after it is dropped.
 *
 * Call it after `useTabStrip`, with its refs (its layout effect must run first). Put
 * `onPointerDown` on each open tab and `onClickCapture` on the list.
 */
export function useTabDrag(
  list: RefObject<HTMLDivElement | null>,
  mark: RefObject<HTMLSpanElement | null>,
  corner: RefObject<HTMLElement | null>,
  tabs: string[],
  onMove: (id: string, to: number) => void,
) {
  const drag = useRef<{
    id: string
    tab: HTMLElement
    pointer: number
    startX: number
    x: number
    /** Moving yet (past DRAG_FROM). */
    on: boolean
    /** From the pointer to the tab's left edge. */
    grab: number
    /** The tab's translate now. */
    shift: number
    /** Every tab's left before the last move, for the others' glides. */
    before: Map<string, number> | null
    stop: () => void
  } | null>(null)
  const swallow = useRef(false)
  const order = useRef(tabs)
  const moveTo = useRef(onMove)
  useLayoutEffect(() => {
    order.current = tabs
    moveTo.current = onMove
  })

  const open = () =>
    [...(list.current?.querySelectorAll<HTMLElement>('.yl-ptab') ?? [])].filter(
      (tab) => tab.dataset['leaving'] === undefined,
    )

  /** The white tab and the card's corner, at once, over the dragged tab that's up. */
  const follow = (tab: HTMLElement, instant: boolean) => {
    const box = list.current
    const white = mark.current
    if (!box || !white || tab.dataset['on'] === undefined) return
    const left = snap(tab.getBoundingClientRect().left - box.getBoundingClientRect().left)
    put(white, () => white.style.setProperty('--yl-on-x', String(left + box.scrollLeft)), instant)
    const card = corner.current
    if (card) put(card, () => card.style.setProperty('--yl-on-x', String(left)), instant)
  }

  /** Puts the dragged tab under the pointer, and moves it in the order once it's past a
      neighbour's middle. */
  const track = () => {
    const now = drag.current
    const box = list.current
    if (!now || !box) return
    const { tab } = now
    const all = open()
    const first = all[0]
    const last = all[all.length - 1]
    if (!first || !last) return
    const from = box.getBoundingClientRect().left - box.scrollLeft
    const slot = from + tab.offsetLeft
    const want = Math.min(
      Math.max(now.x - now.grab, from + first.offsetLeft),
      from + last.offsetLeft + last.offsetWidth - tab.offsetWidth,
    )
    now.shift = want - slot
    tab.style.translate = `${now.shift}px 0`
    follow(tab, true)
    // A tab before it stays before until its left edge passes that tab's middle; one after
    // comes before once its right edge does (by edges, not middles, so a wide tab can pass
    // a narrow one at the strip's end).
    const left = want - from
    const right = left + tab.offsetWidth
    const at = order.current.indexOf(now.id)
    const mid = (one: HTMLElement) => one.offsetLeft + one.offsetWidth / 2
    const to = all
      .filter((one) => one !== tab)
      .filter((one) => {
        const before = order.current.indexOf(one.dataset['tab']!) < at
        return mid(one) < (before ? left : right)
      }).length
    if (at < 0 || to === at) return
    now.before = new Map(all.map((one) => [one.dataset['tab']!, one.getBoundingClientRect().left]))
    moveTo.current(now.id, to)
  }

  // After a move: the others glide from where they were, and the dragged one stays under
  // the pointer in its new place.
  const ordered = tabs.join()
  useLayoutEffect(() => {
    const now = drag.current
    const before = now?.before
    if (!now || !before) return
    now.before = null
    for (const tab of open()) {
      if (tab === now.tab) continue
      for (const running of tab.getAnimations()) if (running.id === 'yl-tab-move') running.cancel()
      // The white tab to the one up's new place (the strip put it where that was drawn,
      // mid-glide if it was still gliding from the last move).
      follow(tab, false)
      const was = before.get(tab.dataset['tab']!)
      if (was === undefined || reducedMotion()) continue
      const by = was - tab.getBoundingClientRect().left
      if (Math.abs(by) < 0.5) continue
      tab.animate([{ translate: `${by}px 0` }, { translate: '0 0' }], {
        duration: TAB_MS,
        easing: TAB_EASE,
        id: 'yl-tab-move',
      })
    }
    track()
  }, [ordered])

  // A drag still going as the strip goes is let go.
  useEffect(() => () => drag.current?.stop(), [])

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || drag.current) return
    if ((e.target as HTMLElement).closest('.yl-ptab__close')) return
    const tab = e.currentTarget
    const move = (ev: PointerEvent) => {
      const now = drag.current
      if (!now || ev.pointerId !== now.pointer) return
      // The button's up though no release came (let go where the window took it): ended.
      if ((ev.buttons & 1) === 0) return end()
      now.x = ev.clientX
      if (!now.on) {
        if (Math.abs(ev.clientX - now.startX) < DRAG_FROM) return
        now.on = true
        const box = list.current
        const from = box ? box.getBoundingClientRect().left - box.scrollLeft : 0
        now.grab = now.startX - (from + tab.offsetLeft)
        tab.dataset['dragging'] = ''
        list.current?.setAttribute('data-dragging', tab.dataset['on'] !== undefined ? 'on' : '')
        try {
          tab.setPointerCapture(now.pointer)
        } catch {
          // Gone already: the drag just follows the window's events.
        }
      }
      track()
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === drag.current?.pointer) end()
    }
    const end = () => {
      const now = drag.current
      if (!now) return
      const dragged = now.on
      now.stop()
      if (!dragged) return
      // The click that ends a drag isn't a press.
      swallow.current = true
      window.setTimeout(() => (swallow.current = false), 0)
      // It settles into its place, the white tab with it when it's the one up.
      const shift = now.shift
      tab.style.translate = ''
      follow(tab, false)
      if (Math.abs(shift) >= 0.5 && !reducedMotion()) {
        const settle = tab.animate([{ translate: `${shift}px 0` }, { translate: '0 0' }], {
          duration: TAB_MS,
          easing: TAB_EASE,
          id: 'yl-tab-move',
        })
        settle.onfinish = settle.oncancel = () => delete tab.dataset['dragging']
      } else delete tab.dataset['dragging']
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', end)
      list.current?.removeAttribute('data-dragging')
      document.documentElement.removeAttribute('data-tab-press')
      drag.current = null
    }
    drag.current = {
      id,
      tab,
      pointer: e.pointerId,
      startX: e.clientX,
      x: e.clientX,
      on: false,
      grab: 0,
      shift: 0,
      before: null,
      stop,
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    // The window going to the back ends it too.
    window.addEventListener('blur', end)
    // While a tab is held nothing drags the window (desktop.css): on Windows, let go over
    // the top row's empty room (a window-drag region), the release went to the window
    // and the tab went on following the pointer (the user's report).
    document.documentElement.setAttribute('data-tab-press', '')
  }

  const onClickCapture = (e: ReactMouseEvent) => {
    if (!swallow.current) return
    swallow.current = false
    e.stopPropagation()
    e.preventDefault()
  }

  return { onPointerDown, onClickCapture }
}
