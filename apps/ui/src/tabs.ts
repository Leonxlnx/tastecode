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

const TAB_GAP = 12
const TAB_MS = 320
const TAB_EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'
const TAB_NARROW = 56
const TAB_MIN = 34
const TAB_FOOT = 8
const ROW_GAP = 4
const UP_BASE = 43
/** The most a tab shows of its name (`.yl-ptab__label` in panel.css). */
export const LABEL_MAX = 200
const MORE_W = 40

const snap = (px: number) => Math.round(px * devicePixelRatio) / devicePixelRatio

const stills = new WeakMap<HTMLElement, number>()

function still(el: HTMLElement) {
  const pending = stills.get(el)
  if (pending !== undefined) cancelAnimationFrame(pending)
  stills.set(
    el,
    requestAnimationFrame(() =>
      stills.set(
        el,
        requestAnimationFrame(() => {
          stills.delete(el)
          delete el.dataset.instant
        }),
      ),
    ),
  )
}

function put(el: HTMLElement, set: () => void, instant: boolean) {
  if (instant) {
    el.dataset.instant = ''
    set()
    still(el)
    return
  }
  const pending = stills.get(el)
  if (pending !== undefined) {
    cancelAnimationFrame(pending)
    stills.delete(el)
    delete el.dataset.instant
    void getComputedStyle(el).getPropertyValue('--yl-on-x')
  }
  set()
}

const frame = (width: number): Keyframe => ({
  flex: '0 0 auto',
  width: `${width}px`,
  minWidth: '0px',
  maxWidth: 'none',
  marginRight: `${width < 0.5 ? -TAB_GAP : 0}px`,
})

const same = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i])

export function useTabStrip<T extends string>(
  tabs: T[],
  on: T | null,
  corner?: RefObject<HTMLElement | null>,
  owner = '',
) {
  const list = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLSpanElement>(null)
  const own = useRef<HTMLDivElement>(null)
  const card = corner ?? own
  const scrolled = useRef(0)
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
  const drawn: { id: T; gone: boolean }[] = tabs.map((id) => ({ id, gone: false }))
  for (const one of [...leaving].sort((a, b) => a.at - b.at))
    drawn.splice(Math.min(one.at, drawn.length), 0, { id: one.id, gone: true })
  const [born, setBorn] = useState(tabs)
  const ids = drawn.map((one) => one.id)
  const stay = born.filter((id) => ids.includes(id))
  const nextBorn = [...stay, ...ids.filter((id) => !stay.includes(id))]
  if (nextBorn.join() !== born.join()) setBorn(nextBorn)
  const placed = drawn
    .map((one, place) => ({ ...one, place }))
    .sort((a, b) => nextBorn.indexOf(a.id) - nextBorn.indexOf(b.id))
  const [folded, setFolded] = useState<string[]>([])

  const widths = useRef(new Map<string, number>())
  const sizes = useRef<{ box: HTMLElement; watch: ResizeObserver; seen: Set<Element> } | null>(null)
  const folds = useRef(new Set<string>())
  const resized = useRef(() => {})
  const settling = useRef(0)
  const placedFor = useRef(owner)
  const open = tabs.join()

  useLayoutEffect(() => {
    const cornerEl = card.current
    const box = list.current
    const white = mark.current
    const outer = box?.parentElement
    if (!cornerEl) return
    if (!box || !white || !outer) {
      put(cornerEl, () => cornerEl.style.removeProperty('--yl-on-x'), true)
      return
    }
    if (sizes.current?.box !== box) {
      sizes.current?.watch.disconnect()
      widths.current.clear()
      folds.current = new Set()
      const watch = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const tab = entry.target as HTMLElement
          const id = tab.dataset['tab']
          if (!id) continue
          const width = entry.borderBoxSize[0]?.inlineSize ?? tab.getBoundingClientRect().width
          widths.current.set(id, width)
          tab.toggleAttribute('data-narrow', width < TAB_NARROW)
        }
        resized.current()
      })
      sizes.current = { box, watch, seen: new Set() }
    }
    const { watch, seen } = sizes.current
    const switched = placedFor.current !== owner
    placedFor.current = owner
    if (switched) widths.current.clear()
    const fresh = widths.current.size === 0

    const fit = () => {
      if (!outer.getClientRects().length || !outer.clientWidth) return folds.current
      const add = outer.querySelector<HTMLElement>(':scope > .yl-ptabs__add')
      const room = outer.clientWidth - (add ? add.offsetWidth + ROW_GAP : 0) - TAB_FOOT
      const label = box.querySelector<HTMLElement>('.yl-ptab[data-on] .yl-ptab__label')
      const up = on && label ? UP_BASE + Math.min(label.scrollWidth, LABEL_MAX) : 0
      const rest: string[] = tabs.filter((id) => id !== on)
      const per = TAB_MIN + TAB_GAP
      const across = (k: number, more: boolean) =>
        (on ? up + k * per : Math.max(0, k * per - TAB_GAP)) + (more ? MORE_W + ROW_GAP : 0)
      let k = rest.length
      if (across(k, false) > room) {
        k = 0
        while (k < rest.length && across(k + 1, true) <= room) k++
      }
      const more = k < rest.length ? MORE_W + ROW_GAP : 0
      box.style.setProperty('--yl-label-cap', `${Math.max(0, Math.floor(room - more - UP_BASE))}px`)
      const want = rest.length - k
      const kept = rest.filter((id) => folds.current.has(id))
      const extra = rest.filter((id) => !folds.current.has(id))
      return new Set(
        want <= kept.length
          ? kept.slice(kept.length - want)
          : [...kept, ...extra.slice(extra.length - (want - kept.length))],
      )
    }

    const items = [...box.querySelectorAll<HTMLElement>('.yl-ptab')]
    const hide = fit()
    for (const tab of items) {
      for (const running of tab.getAnimations()) if (running.id === 'yl-tab') running.cancel()
      const end = tab.dataset['leaving'] !== undefined
      if (!end) {
        const fold = hide.has(tab.dataset['tab']!)
        tab.toggleAttribute('data-folded', fold)
        tab.inert = fold
      }
      Object.assign(tab.style, {
        flex: end ? 'none' : '',
        width: end ? '0px' : '',
        minWidth: end ? '0px' : '',
        marginRight: end ? `-${TAB_GAP}px` : '',
      })
    }
    folds.current = hide
    box.toggleAttribute('data-folding', hide.size > 0)
    const nowFolded = [...hide]
    setFolded((was) => (same(was, nowFolded) ? was : nowFolded))
    const shown = box.getClientRects().length > 0
    const ends = items.map((tab) => tab.getBoundingClientRect().width)

    const place = (instant: boolean) => {
      const tab = box.querySelector<HTMLElement>('.yl-ptab[data-on]')
      // The last one closed, and the strip is on its way out: the card's corner is its own again.
      if (!tab) {
        put(cornerEl, () => cornerEl.style.removeProperty('--yl-on-x'), true)
        return
      }
      const from = box.getBoundingClientRect()
      const r = tab.getBoundingClientRect()
      const gliding = tab.getAnimations().some((one) => one.id === 'yl-tab-move')
      const shift = gliding ? parseFloat(getComputedStyle(tab).translate) || 0 : 0
      const left = snap(r.left - shift - from.left)
      const width = snap(r.right - shift - from.left) - left
      scrolled.current = box.scrollLeft
      const x = String(left + box.scrollLeft)
      const w = String(width)
      const was = white.style.getPropertyValue('--yl-on-x')
      const changed = was !== x || white.style.getPropertyValue('--yl-on-w') !== w
      const glide = !instant && !!was && changed
      if (glide) settling.current = Math.max(settling.current, performance.now() + TAB_MS)
      put(
        white,
        () => {
          white.style.setProperty('--yl-on-x', x)
          white.style.setProperty('--yl-on-w', w)
        },
        !glide,
      )
      put(
        cornerEl,
        () => cornerEl.style.setProperty('--yl-on-x', String(left)),
        !glide || !cornerEl.style.getPropertyValue('--yl-on-x'),
      )
    }
    place(switched)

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
      for (const { tab, from, to } of moves)
        tab.animate([frame(from), frame(to)], { duration: TAB_MS, easing: TAB_EASE, id: 'yl-tab' })
      settling.current = Math.max(settling.current, performance.now() + TAB_MS)
    }

    let settled = 0
    const later = () => {
      if (settled) return
      settled = window.setTimeout(
        () => {
          settled = 0
          place(false)
        },
        Math.max(0, settling.current - performance.now()),
      )
    }

    resized.current = () => {
      const next = fit()
      const was = folds.current
      if (next.size !== was.size || [...next].some((id) => !was.has(id))) {
        for (const tab of box.querySelectorAll<HTMLElement>('.yl-ptab:not([data-leaving])')) {
          const fold = next.has(tab.dataset['tab']!)
          if (fold === was.has(tab.dataset['tab']!)) continue
          const from = tab.getBoundingClientRect().width
          for (const running of tab.getAnimations()) if (running.id === 'yl-tab') running.cancel()
          tab.toggleAttribute('data-folded', fold)
          tab.inert = fold
          if (reducedMotion()) continue
          if (fold) {
            tab.animate([frame(from), frame(0)], {
              duration: TAB_MS,
              easing: TAB_EASE,
              id: 'yl-tab',
            })
            continue
          }
          const to = tab.getBoundingClientRect().width + (next.size ? 0 : 24)
          tab.animate(
            [
              {
                minWidth: '0px',
                maxWidth: `${from}px`,
                marginRight: `${from < 0.5 ? -TAB_GAP : 0}px`,
              },
              { minWidth: '0px', maxWidth: `${to}px`, marginRight: '0px' },
            ],
            { duration: TAB_MS, easing: TAB_EASE, id: 'yl-tab' },
          )
        }
        folds.current = next
        box.toggleAttribute('data-folding', next.size > 0)
        const names = [...next]
        setFolded((now) => (same(now, names) ? now : names))
      }
      if (performance.now() >= settling.current) place(true)
      else later()
    }

    for (const el of seen)
      if (!el.isConnected) {
        watch.unobserve(el)
        seen.delete(el)
      }
    for (const el of [outer, box, ...items])
      if (!seen.has(el)) {
        watch.observe(el)
        seen.add(el)
      }

    if (settling.current > performance.now()) later()
    const onScroll = () => {
      if (box.scrollLeft !== scrolled.current) place(true)
    }
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      clearTimeout(settled)
      box.removeEventListener('scroll', onScroll)
    }
  }, [open, on, leaving, card, owner])

  useEffect(
    () => () => {
      sizes.current?.watch.disconnect()
      sizes.current = null
    },
    [],
  )

  return {
    list,
    mark,
    card: own,
    drawn: placed,
    folded: folded.filter((id): id is T => tabs.includes(id as T)),
  }
}

export function moved<T>(items: T[], at: number, to: number): T[] {
  if (at < 0 || at === to) return items
  const rest = items.filter((_, i) => i !== at)
  return [...rest.slice(0, to), items[at]!, ...rest.slice(to)]
}

const DRAG_FROM = 4

/**
 * Where a dragged tab goes among all of them. `shown` are the tabs drawn in the strip, and `to`
 * how many of them stand before it now; tabs folded into the menu aren't drawn, so that isn't
 * its place in `order`. Answers its index with itself left out (as `moved` takes it), or null
 * when it stays.
 */
export function dropIndex(
  order: readonly string[],
  shown: readonly string[],
  id: string,
  to: number,
): number | null {
  const at = shown.indexOf(id)
  if (at < 0 || to === at || !order.includes(id)) return null
  const all = order.filter((one) => one !== id)
  const drawn = shown.filter((one) => one !== id)
  // To the right it goes just after the tab it passed, to the left just before the one it passed.
  const next = to > at ? all.indexOf(drawn[to - 1] ?? '') + 1 : all.indexOf(drawn[to] ?? '')
  return next < 0 ? null : next
}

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
    /** Its place when it was picked up: Escape puts it back there. */
    from: number
    startX: number
    x: number
    on: boolean
    grab: number
    shift: number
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
    [...(list.current?.querySelectorAll<HTMLElement>('.yl-ptab') ?? [])]
      .filter((tab) => tab.dataset['leaving'] === undefined && tab.dataset['folded'] === undefined)
      .sort((a, b) => Number(a.style.order) - Number(b.style.order))

  const follow = (tab: HTMLElement, instant: boolean) => {
    const box = list.current
    const white = mark.current
    if (!box || !white || tab.dataset['on'] === undefined) return
    const left = snap(tab.getBoundingClientRect().left - box.getBoundingClientRect().left)
    put(white, () => white.style.setProperty('--yl-on-x', String(left + box.scrollLeft)), instant)
    const card = corner.current
    if (card) put(card, () => card.style.setProperty('--yl-on-x', String(left)), instant)
  }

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
    const left = want - from
    const right = left + tab.offsetWidth
    const at = order.current.indexOf(now.id)
    const mid = (one: HTMLElement) => one.offsetLeft + one.offsetWidth / 2
    const passed = all
      .filter((one) => one !== tab)
      .filter((one) => {
        const before = order.current.indexOf(one.dataset['tab']!) < at
        return mid(one) < (before ? left : right)
      }).length
    const shown = all.map((one) => one.dataset['tab']!)
    const to = dropIndex(order.current, shown, now.id, passed)
    if (to === null) return
    now.before = new Map(all.map((one) => [one.dataset['tab']!, one.getBoundingClientRect().left]))
    moveTo.current(now.id, to)
  }

  const ordered = tabs.join()
  useLayoutEffect(() => {
    const now = drag.current
    const before = now?.before
    if (!now || !before) return
    now.before = null
    for (const tab of open()) {
      if (tab === now.tab) continue
      for (const running of tab.getAnimations()) if (running.id === 'yl-tab-move') running.cancel()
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

  useEffect(() => () => drag.current?.stop(), [])

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || drag.current) return
    if ((e.target as HTMLElement).closest('.yl-ptab__close')) return
    const tab = e.currentTarget
    const move = (ev: PointerEvent) => {
      const now = drag.current
      if (!now || ev.pointerId !== now.pointer) return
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
        } catch {}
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
      swallow.current = true
      window.setTimeout(() => (swallow.current = false), 0)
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
    // Escape while a tab is held: it goes back to where it was picked up.
    const key = (ev: KeyboardEvent) => {
      const now = drag.current
      if (ev.key !== 'Escape' || !now?.on) return
      ev.preventDefault()
      ev.stopPropagation()
      end()
      if (order.current.indexOf(now.id) !== now.from) moveTo.current(now.id, now.from)
    }
    const stop = () => {
      window.removeEventListener('keydown', key, true)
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
      from: order.current.indexOf(id),
      startX: e.clientX,
      x: e.clientX,
      on: false,
      grab: 0,
      shift: 0,
      before: null,
      stop,
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', end)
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
