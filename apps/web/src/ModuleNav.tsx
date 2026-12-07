/**
 * The sidebar's modules: select one with a click, reorder them by dragging (or ⌥↑ / ⌥↓ on a
 * focused row). The order is remembered on this device.
 *
 * Selecting: one card (.yl-nav__card) moves to the row you're on at once, no glide.
 * Dragging: text only. Past a few pixels the selection card fades out and the row's icon
 * and label follow the pointer while the rows they pass glide aside; let go and the row
 * settles into its slot, then the new order is committed (by then every row already
 * stands where the new order puts it, so nothing jumps) and the card fades back in on the
 * selected row, wherever it now is. Styles: desktop.css.
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { NewProjectIcon, PullRequestIcon } from './pages/NavIcons'
import { NewChatIcon } from './pages/NewChatIcon'

type Module = { id: string; label: string; Icon: ComponentType<{ size?: number }> }

/** The modules, in their default order, with the lab's animated icons. */
const MODULES: Module[] = [
  { id: 'new-chat', label: 'New chat', Icon: NewChatIcon },
  { id: 'new-project', label: 'New project', Icon: NewProjectIcon },
  { id: 'pull-requests', label: 'Pull requests', Icon: PullRequestIcon },
]

const ORDER_KEY = 'yolren.modules.order'
/** One row's step: its 28px height and the 2px gap after it. */
const SLOT = 30
/** How far the pointer moves before a press becomes a drag. */
const DRAG_FROM = 4
/** How long a dropped row takes to settle into its slot (desktop.css matches). */
const SETTLE_MS = 180

function loadOrder(): string[] {
  const ids = MODULES.map((m) => m.id)
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(ORDER_KEY) ?? 'null')
    if (
      Array.isArray(saved) &&
      saved.length === ids.length &&
      ids.every((id) => saved.includes(id))
    ) {
      return saved.filter((id): id is string => typeof id === 'string')
    }
  } catch {
    // Unreadable or unavailable: the default order.
  }
  return ids
}

function saveOrder(order: string[]) {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order))
  } catch {
    // Storage unavailable: the order lasts until the app closes.
  }
}

function moved(order: string[], from: number, to: number): string[] {
  const next = [...order]
  const [id] = next.splice(from, 1)
  if (id !== undefined) next.splice(to, 0, id)
  return next
}

/** A drag in progress: which row, where it started and would land, and how far it's moved. */
type Drag = { id: string; from: number; to: number; dy: number; settling: boolean }

export function ModuleNav({
  active,
  onSelect,
}: {
  active: string
  onSelect: (id: string) => void
}) {
  const [order, setOrder] = useState(loadOrder)
  const [drag, setDrag] = useState<Drag | null>(null)
  const card = useRef<HTMLSpanElement>(null)
  const placedOrder = useRef(order)
  const suppressClick = useRef(false)

  // The card is placed on the row you're on (the stylesheet doesn't animate the move).
  // After a reorder (it was faded out for the drag, and the rows already stand in their
  // new places) it's placed on the selected row and fades back in there.
  useLayoutEffect(() => {
    const el = card.current
    const row = el?.parentElement?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!el) return
    // On a chat instead (ChatList.tsx): no card here.
    el.style.visibility = row ? '' : 'hidden'
    if (!row) return
    const first = el.dataset['ready'] === undefined
    const jump = first || placedOrder.current !== order
    placedOrder.current = order
    if (jump) el.style.transition = first ? 'none' : 'opacity 160ms ease'
    el.style.translate = `0 ${row.offsetTop}px`
    el.style.height = `${row.offsetHeight}px`
    if (jump) {
      void el.offsetHeight
      // Back to the stylesheet's transition once the fade has had its time.
      window.setTimeout(() => (el.style.transition = ''), 200)
    }
    el.dataset['ready'] = ''
  }, [active, order])

  const commit = (next: string[]) => {
    setOrder(next)
    saveOrder(next)
  }

  /** Where a row stands while a drag is on: the dragged one with the pointer, the rest aside. */
  const shift = (index: number): number => {
    if (!drag) return 0
    if (index === drag.from) return drag.dy
    if (drag.from < drag.to && index > drag.from && index <= drag.to) return -SLOT
    if (drag.from > drag.to && index < drag.from && index >= drag.to) return SLOT
    return 0
  }

  const startPress = (e: ReactPointerEvent<HTMLButtonElement>, id: string, from: number) => {
    if (e.button !== 0 || drag) return
    const startY = e.clientY
    const last = order.length - 1
    let dragging = false
    let current: Drag | null = null

    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startY
      if (!dragging && Math.abs(dy) < DRAG_FROM) return
      dragging = true
      // Kept within the list, with a few pixels of give at either end.
      const held = Math.max(-from * SLOT - 6, Math.min((last - from) * SLOT + 6, dy))
      const to = Math.max(0, Math.min(last, Math.round(from + held / SLOT)))
      current = { id, from, to, dy: held, settling: false }
      setDrag(current)
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (!dragging || !current) return
      // The click that ends a drag doesn't select. (If the pointer ended up off the row,
      // no click comes at all, so the flag clears itself.)
      suppressClick.current = true
      window.setTimeout(() => (suppressClick.current = false), 0)
      const { from: start, to } = current
      setDrag({ ...current, dy: (to - start) * SLOT, settling: true })
      window.setTimeout(() => {
        setDrag(null)
        if (to !== start) commit(moved(order, start, to))
      }, SETTLE_MS)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    const to = e.key === 'ArrowUp' ? index - 1 : index + 1
    if (to < 0 || to >= order.length || drag) return
    commit(moved(order, index, to))
  }

  return (
    <nav
      className="nd-nav"
      aria-label="Modules"
      data-dragging={drag ? '' : undefined}
      data-settling={drag?.settling ? '' : undefined}
    >
      <span className="yl-nav__card" ref={card} aria-hidden />
      {order.map((id, index) => {
        const module = MODULES.find((m) => m.id === id)
        if (!module) return null
        const { label, Icon } = module
        return (
          <button
            key={id}
            className="nd-nav__item"
            aria-current={active === id ? 'page' : undefined}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            data-dragged={drag?.id === id ? '' : undefined}
            style={drag ? { translate: `0 ${shift(index)}px` } : undefined}
            onPointerDown={(e) => startPress(e, id, index)}
            onKeyDown={(e) => onKeyDown(e, index)}
            onClick={() => {
              if (suppressClick.current) return
              onSelect(id)
            }}
          >
            <span className="nd-nav__content">
              <Icon />
              <span className="nd-nav__label">{label}</span>
            </span>
          </button>
        )
      })}
    </nav>
  )
}
