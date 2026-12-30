import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { useLinger } from './linger'
import { NewProjectIcon, PullRequestIcon } from './pages/NavIcons'
import { NewChatIcon } from './pages/NewChatIcon'
import { SwapText } from './pages/SwapText'
import { useChats } from './chat/store'
import { WaitingIcon } from './icons'
import { usePullRequestNeeds } from './features/commit/needs'
import { useFleet } from './features/fleet/store'
import { WAITING_WORDS, waitingCount } from './features/waiting/items'

type Module = { id: string; label: string; Icon: ComponentType<{ size?: number }> }

/** The sidebar's mark for a chat that waits for you, at the size of the rows' icons. */
const WaitingNavIcon = ({ size }: { size?: number }) => (
  // In the box the rows' own icons come in (new-design.css spaces them from the label).
  <span className="nd-icon nd-icon--waiting">
    <WaitingIcon size={size ?? 16} />
  </span>
)

// In the order of use: a chat is started and what waits for you is answered many times an
// hour; pull requests are looked at a few times a day; a project is added once per folder.
// An order the person dragged into place (ORDER_KEY) still wins.
const MODULES: Module[] = [
  { id: 'new-chat', label: 'New chat', Icon: NewChatIcon },
  // Everything that waits for you, with how much (features/waiting). Only while something does.
  { id: 'waiting', label: WAITING_WORDS.title, Icon: WaitingNavIcon },
  { id: 'pull-requests', label: 'Pull requests', Icon: PullRequestIcon },
  { id: 'new-project', label: 'New project', Icon: NewProjectIcon },
]

const ORDER_KEY = 'yolren.modules.order'
const SLOT = 30
const DRAG_FROM = 4
const SETTLE_MS = 180
/** --dur-page-out. */
const COUNT_GONE_MS = 120
/** The row that is there only while it has something closes in this time (sidebar.css). */
const ROW_GONE_MS = 220

function loadOrder(): string[] {
  const ids = MODULES.map((m) => m.id)
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(ORDER_KEY) ?? 'null')
    if (Array.isArray(saved)) {
      const kept = saved.filter((id): id is string => typeof id === 'string' && ids.includes(id))
      // An order saved before a row was added keeps its order; the new row goes last.
      if (new Set(kept).size === kept.length && kept.length >= ids.length - 1)
        return [...kept, ...ids.filter((id) => !kept.includes(id))]
    }
  } catch {}
  return ids
}

function saveOrder(order: string[]) {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order))
  } catch {}
}

function moved(order: string[], from: number, to: number): string[] {
  const next = [...order]
  const [id] = next.splice(from, 1)
  if (id !== undefined) next.splice(to, 0, id)
  return next
}

/** The rows on show in a new order, with those not on show kept where they were. */
function withAway(shown: string[], order: string[]): string[] {
  const next = [...shown]
  order.forEach((id, at) => {
    if (!shown.includes(id)) next.splice(at, 0, id)
  })
  return next
}

type Drag = { id: string; from: number; to: number; dy: number; settling: boolean }

export function ModuleNav({
  active,
  onSelect,
}: {
  active: string
  onSelect: (id: string) => void
}) {
  const [order, setOrder] = useState(loadOrder)
  // How much of a row's page needs you, said on the row.
  const needs: Record<string, number> = {
    waiting: waitingCount(useChats(), useFleet()),
    'pull-requests': usePullRequestNeeds(),
  }
  // The user: "i dont like that waiting is there". With nothing to answer it isn't,
  // unless its page is up: a row never goes while you are on it.
  const rows = order.filter((id) => id !== 'waiting' || needs[id] || active === id)
  const drawn = useLinger(rows, (id) => id, ROW_GONE_MS)
  const [drag, setDrag] = useState<Drag | null>(null)
  const card = useRef<HTMLSpanElement>(null)
  const placedOrder = useRef(order)
  const placedRows = useRef(rows.join())
  const suppressClick = useRef(false)

  useLayoutEffect(() => {
    const el = card.current
    const row = el?.parentElement?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!el) return
    // With no row's page up (a chat is) it fades where it last was.
    el.toggleAttribute('data-away', !row)
    if (!row) return
    const first = el.dataset['ready'] === undefined
    const jump = first || placedOrder.current !== order
    // A row that comes or goes above it takes it along, in the row's own time.
    const along = !jump && placedRows.current !== rows.join()
    placedOrder.current = order
    placedRows.current = rows.join()
    if (jump) el.style.transition = first ? 'none' : 'opacity 160ms ease'
    else if (along) el.style.transition = `translate ${ROW_GONE_MS}ms var(--nd-glide)`
    // By its place in the list: a row above it may still be opening.
    const top = el.parentElement?.querySelector<HTMLElement>('.nd-nav__item')?.offsetTop ?? 0
    el.style.translate = `0 ${top + rows.indexOf(active) * SLOT}px`
    // As tall as the tallest row: the one whose page came up may only just begin to open.
    const items = el.parentElement!.querySelectorAll<HTMLElement>('.nd-nav__item')
    el.style.height = `${Math.max(...[...items].map((one) => one.offsetHeight))}px`
    if (jump || along) {
      void el.offsetHeight
      window.setTimeout(() => (el.style.transition = ''), ROW_GONE_MS)
    }
    el.dataset['ready'] = ''
  }, [active, order, rows.join()])

  const commit = (shown: string[]) => {
    const next = withAway(shown, order)
    setOrder(next)
    saveOrder(next)
  }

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
    const last = rows.length - 1
    let dragging = false
    let current: Drag | null = null

    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startY
      if (!dragging && Math.abs(dy) < DRAG_FROM) return
      dragging = true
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
      suppressClick.current = true
      window.setTimeout(() => (suppressClick.current = false), 0)
      const { from: start, to } = current
      setDrag({ ...current, dy: (to - start) * SLOT, settling: true })
      window.setTimeout(() => {
        setDrag(null)
        if (to !== start) commit(moved(rows, start, to))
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
    if (to < 0 || to >= rows.length || drag) return
    commit(moved(rows, index, to))
  }

  // A count that goes fades with the last number it had.
  const counts = useLinger(
    order.filter((id) => needs[id]).map((id) => `${id} ${needs[id]}`),
    (one) => one.split(' ')[0]!,
    COUNT_GONE_MS,
  )

  return (
    <nav
      className="nd-nav"
      aria-label="Modules"
      data-dragging={drag ? '' : undefined}
      data-settling={drag?.settling ? '' : undefined}
    >
      <span className="yl-nav__card" ref={card} aria-hidden />
      {drawn.map(({ item: id, gone }) => {
        const index = rows.indexOf(id)
        const module = MODULES.find((m) => m.id === id)
        if (!module) return null
        const { label, Icon } = module
        return (
          <button
            key={id}
            className="nd-nav__item"
            aria-current={active === id ? 'page' : undefined}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            data-comes={id === 'waiting' ? '' : undefined}
            data-gone={gone || undefined}
            inert={gone}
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
            {counts.map(
              ({ key, item, gone }) =>
                key === id && (
                  <span key={key} className="nd-nav__count" data-gone={gone || undefined}>
                    <SwapText text={item.split(' ')[1]!} />
                  </span>
                ),
            )}
          </button>
        )
      })}
    </nav>
  )
}
