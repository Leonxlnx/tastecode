/**
 * The chat box's + menu, built like the profile menu's card: a white sheet, 28px rows,
 * and a highlight placed on the row you're on at once (no slide). It hangs from the +
 * with its icons in a column under the +'s, below it when there's room and above it when
 * there isn't.
 *
 * Two rows: Add files or photos, which opens the system's file picker, and Slash
 * commands (its keycap: /), which puts a slash in the message field, where commands start.
 * Where the box lists them (ResourceMenu.tsx), two more start the same way: Skills ($) and
 * MCP servers (@).
 *
 * Focus stays on the sheet; ↑ ↓ Home End move, Enter or Space picks, / picks Slash
 * commands, Escape or Tab closes. A click elsewhere, or the window losing focus or
 * resizing, closes it too. Styles: desktop.css (.yl-dd).
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { PaperclipIcon, PlugIcon, SlashIcon, ToolIcon } from './icons'
import { light } from './menu'

type Action = 'files' | 'slash' | 'skills' | 'servers'

const ACTIONS: { id: Action; label: string; key?: string; icon: ComponentType }[] = [
  { id: 'files', label: 'Add files or photos', icon: PaperclipIcon },
  { id: 'slash', label: 'Slash commands', key: '/', icon: SlashIcon },
  { id: 'skills', label: 'Skills', key: '$', icon: ToolIcon },
  { id: 'servers', label: 'MCP servers', key: '@', icon: PlugIcon },
]

/** How long the fade-out takes before it's removed (desktop.css matches). */
const EXIT_MS = 100
/** The sheet's width: the profile menu's. */
const WIDTH = 216
/** From the sheet's left edge to the middle of its icons: its padding, 10px, half an icon. */
const ICON_MID = 4 + 10 + 8
/** The gap between the + and the sheet, and the least room kept to the window's edges. */
const GAP = 6
const EDGE = 8

type Place = { left: number; top?: number; bottom?: number; side: 'below' | 'above' }

export function AttachMenu({
  open,
  fromKeys,
  anchor,
  onFiles,
  onSlash,
  onResource,
  onClose,
}: {
  open: boolean
  /** Opened from the keyboard: the first row starts lit. */
  fromKeys: boolean
  /** The + button: the menu hangs from it and ignores clicks on it. */
  anchor: RefObject<HTMLElement | null>
  /** Open the system's file picker. */
  onFiles: () => void
  /** Start a slash command in the message field. */
  onSlash: () => void
  /** Start picking a skill (`$`) or an MCP server (`@`) in the message field; without it,
      those two rows aren't there. */
  onResource?: (marker: '$' | '@') => void
  /** `returnFocus`: put focus back on the + (closing from the keyboard). */
  onClose: (returnFocus: boolean) => void
}) {
  const id = useId()
  const [shown, setShown] = useState(open)
  const [closing, setClosing] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [active, setActive] = useState<Action | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const highlight = useRef<HTMLSpanElement>(null)
  const actions = onResource ? ACTIONS : ACTIONS.slice(0, 2)

  // Mounted while open; on close it fades out, then goes. Each opening starts afresh.
  useEffect(() => {
    if (open) {
      setShown(true)
      setClosing(false)
      setPlace(null)
      setActive(fromKeys ? ACTIONS[0]!.id : null)
      return
    }
    setClosing(true)
    const fade = window.setTimeout(() => {
      setShown(false)
      setClosing(false)
    }, EXIT_MS)
    return () => window.clearTimeout(fade)
  }, [open, fromKeys])

  // Inside the app's shell, so its tokens apply.
  useLayoutEffect(() => {
    if (shown) setHost(anchor.current?.closest<HTMLElement>('.nd') ?? null)
  }, [shown, anchor])

  // Once it's drawn (unseen), measure it and hang it from the +, before paint: below if
  // it fits, else above (held by its bottom edge). In a window too short for either, it
  // hangs below and slides up just enough to stay in it.
  useLayoutEffect(() => {
    if (!shown || !host || place) return
    const plus = anchor.current?.getBoundingClientRect()
    const box = sheet.current
    if (!plus || !box) return
    const left = Math.round(
      Math.min(Math.max(plus.left + plus.width / 2 - ICON_MID, EDGE), innerWidth - WIDTH - EDGE),
    )
    const height = box.offsetHeight
    const below = Math.round(plus.bottom + GAP)
    if (below + height <= innerHeight - EDGE) setPlace({ left, top: below, side: 'below' })
    else if (plus.top - GAP - height >= EDGE) {
      setPlace({ left, bottom: Math.round(innerHeight - plus.top + GAP), side: 'above' })
    } else {
      const top = Math.max(EDGE, Math.min(below, innerHeight - EDGE - height))
      setPlace({ left, top: Math.round(top), side: 'below' })
    }
  })

  // Focus goes to the sheet once it's placed, so the keys work straight away.
  useEffect(() => {
    if (open && place) sheet.current?.focus({ preventScroll: true })
  }, [open, place])

  // A click elsewhere, or the window losing focus or resizing, closes it.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (sheet.current?.contains(target) || anchor.current?.contains(target)) return
      onClose(false)
    }
    const dismiss = () => onClose(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [open, anchor, onClose])

  // The highlight sits on the row you're on, placed there at once (no slide).
  useLayoutEffect(() => {
    light(
      highlight.current,
      active && sheet.current?.querySelector<HTMLElement>(`[data-row="${active}"]`),
    )
  })

  const pick = (action: Action) => {
    // Closed first: the file picker opens in the same press, so the browser lets it.
    onClose(false)
    if (action === 'files') onFiles()
    else if (action === 'slash') onSlash()
    else onResource?.(action === 'skills' ? '$' : '@')
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = active === null ? -1 : actions.findIndex((action) => action.id === active)
    const go = (index: number) => setActive(actions[(index + actions.length) % actions.length]!.id)
    const keyed = actions.find((action) => action.key === e.key)
    let handled = true
    if (e.key === 'ArrowDown') go(at < 0 ? 0 : at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? actions.length - 1 : at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(actions.length - 1)
    else if ((e.key === 'Enter' || e.key === ' ') && active !== null) pick(active)
    else if (keyed && !e.metaKey && !e.ctrlKey && !e.altKey) pick(keyed.id)
    else if (e.key === 'Escape' || e.key === 'Tab') onClose(true)
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  if (!shown || !host) return null

  return createPortal(
    <div
      ref={sheet}
      className="yl-dd yl-attach nd-menu"
      role="menu"
      aria-label="Add to message"
      tabIndex={-1}
      aria-activedescendant={active === null ? undefined : `${id}-${active}`}
      data-closing={closing ? '' : undefined}
      data-side={place?.side}
      style={
        place
          ? { left: place.left, top: place.top, bottom: place.bottom, width: WIDTH }
          : { left: 0, top: 0, width: WIDTH, visibility: 'hidden' }
      }
      onKeyDown={onKeyDown}
      onPointerLeave={() => setActive(null)}
    >
      <div className="yl-dd__card">
        <span ref={highlight} className="yl-dd__hl" aria-hidden />
        {actions.map((action) => (
          <div
            key={action.id}
            id={`${id}-${action.id}`}
            data-row={action.id}
            className="yl-dd__item"
            role="menuitem"
            aria-keyshortcuts={action.key}
            onPointerEnter={() => setActive(action.id)}
            onClick={() => pick(action.id)}
          >
            <span className="yl-dd__icon">
              <action.icon />
            </span>
            <span className="yl-dd__label">{action.label}</span>
            {action.key && <kbd className="yl-dd__key">{action.key}</kbd>}
          </div>
        ))}
      </div>
    </div>,
    host,
  )
}
