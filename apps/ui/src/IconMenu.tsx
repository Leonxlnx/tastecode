/**
 * The icon and colour a project wears, as a menu hung from what opened it: New project's
 * icon tile, and a project's row in the chat list (right-click). The menus' sheet: a search
 * over the icons' names at the top (where focus starts), the colours as a row of dots, the
 * icons ten across in their themed rows, and on the tray the name of the one you're on and
 * the key that picks it. The icon in use sits on a soft tint of its colour, drawn in it (it
 * was white on a solid ink tile, which the user found heavy beside the grey icons), the
 * colour in use wears a ring. Arrows move over the colours and the grid, Enter picks (a
 * colour keeps the menu open: an icon is picked next), Escape clears the search then
 * closes, Tab or a press elsewhere closes. Styles: desktop.css (`.yl-np__icons`).
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { SearchIcon } from './icons'
import { ChevronIcon, ProjectIcon } from './pages/NavIcons'
import { PROJECT_ICONS } from './pages/project-icons'
import { reducedMotion } from './pages/motion'
import { colorValue, PROJECT_COLORS } from './projectLook'

/** As every menu: it fades out in 100ms, then it's taken away. */
const EXIT_MS = 100

/** Ten across: the icons come in themed rows of ten (project-icons.ts), the colours one. */
const COLUMNS = 10

/** What the keys or the pointer are on: an icon by its id, or a colour (`c:` and its id). */
const COLOR = 'c:'

const SLIDE = 24

const LEAVE_MS = 160

export function handOff(sheet: Element | null, way: 1 | -1 = 1) {
  if (!(sheet instanceof HTMLElement)) return null
  const rect = sheet.getBoundingClientRect()
  if (reducedMotion()) return rect
  const ghost = sheet.cloneNode(true) as HTMLElement
  ghost.removeAttribute('data-closing')
  ghost.removeAttribute('data-enter')
  ghost.removeAttribute('data-morph')
  ghost.inert = true
  Object.assign(ghost.style, {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    bottom: 'auto',
    animation: 'none',
    zIndex: '61',
    pointerEvents: 'none',
  })
  sheet.style.visibility = 'hidden'
  sheet.parentElement?.append(ghost)
  ghost
    .animate(
      [
        { opacity: 1, translate: '0 0' },
        { opacity: 0, translate: `${-SLIDE * way}px 0` },
      ],
      { duration: LEAVE_MS, easing: 'cubic-bezier(0.4, 0, 0.6, 1)', fill: 'forwards' },
    )
    .finished.then(
      () => ghost.remove(),
      () => ghost.remove(),
    )
  return rect
}

export function IconMenu({
  open,
  anchor,
  icon,
  color,
  onIcon,
  onColor,
  onClose,
  onBack,
  from: fromIn,
}: {
  from?: DOMRect | null
  onBack?: () => void
  open: boolean
  anchor: RefObject<HTMLElement | null>
  /** The icon in use (`folder` for none). */
  icon: string
  /** The colour in use (empty for none). */
  color: string
  onIcon: (id: string) => void
  onColor: (id: string) => void
  onClose: (returnFocus: boolean) => void
}) {
  const from = fromIn ?? null
  const [shown, setShown] = useState(open)
  const [closing, setClosing] = useState(false)
  const [query, setQuery] = useState('')
  const [lit, setLit] = useState<string | null>(null)
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [morph, setMorph] = useState<DOMRect | null>(null)

  // Mounted while open; on close it fades out, then goes. Each opening starts afresh.
  useEffect(() => {
    if (open) {
      setShown(true)
      setMorph(from)
      setClosing(false)
      setQuery('')
      setLit(null)
      setPlace(null)
      return
    }
    setClosing(true)
    const fade = setTimeout(() => {
      setShown(false)
      setClosing(false)
    }, EXIT_MS)
    return () => clearTimeout(fade)
  }, [open])

  // Hung under what opened it, its first icon under that one's, else over it.
  useLayoutEffect(() => {
    if (!shown || place || !sheet.current) return
    const box = sheet.current.getBoundingClientRect()
    const was = morph
    if (was) {
      setPlace({
        left: Math.round(Math.min(Math.max(was.left, 8), innerWidth - box.width - 8)),
        top: Math.round(Math.min(Math.max(was.top, 8), innerHeight - box.height - 8)),
      })
      return
    }
    const at = anchor.current?.getBoundingClientRect()
    if (!at) return
    const left = Math.round(Math.min(Math.max(at.left - 4, 8), innerWidth - box.width - 8))
    const below = at.bottom + 6
    setPlace(
      below + box.height <= innerHeight - 8
        ? { left, top: Math.round(below) }
        : { left, bottom: Math.round(innerHeight - at.top + 6) },
    )
  })

  useEffect(() => {
    if (shown && !closing && place) input.current?.focus({ preventScroll: true })
  }, [shown, closing, place])

  // A press elsewhere, or the window moving on, closes it.
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      const target = e.target as Node
      if (sheet.current?.contains(target) || anchor.current?.contains(target)) return
      onClose(false)
    }
    const gone = () => onClose(false)
    document.addEventListener('pointerdown', away, true)
    addEventListener('blur', gone)
    addEventListener('resize', gone)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      removeEventListener('blur', gone)
      removeEventListener('resize', gone)
    }
  })

  if (!shown) return null

  const q = query.trim().toLowerCase()
  const icons = q
    ? PROJECT_ICONS.filter((one) =>
        one.label
          .toLowerCase()
          .split(/\s+/)
          .some((word) => word.startsWith(q)),
      )
    : PROJECT_ICONS
  // Colours first, then the icons: one list for the keys, ten to a row.
  const all = [...PROJECT_COLORS.map((one) => COLOR + one.id), ...icons.map((one) => one.id)]
  const at = lit === null ? -1 : all.indexOf(lit)
  const litColor = lit?.startsWith(COLOR)
    ? PROJECT_COLORS.find((one) => COLOR + one.id === lit)
    : null
  const showing = litColor
    ? litColor.label
    : (icons.find((one) => one.id === lit) ?? icons.find((one) => one.id === icon) ?? icons[0])
        ?.label
  const tint = colorValue(color)

  const pickIcon = (id: string) => {
    onIcon(id)
    onClose(true)
  }

  const pick = (key: string) => {
    if (key.startsWith(COLOR)) onColor(key.slice(COLOR.length))
    else pickIcon(key)
  }

  const move = (step: number) => {
    const from = at >= 0 ? at : Math.max(PROJECT_COLORS.length, all.indexOf(icon))
    const to = from + step
    if (to < 0 || to >= all.length) return
    setLit(all[to]!)
  }

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -COLUMNS,
      ArrowDown: COLUMNS,
    }
    if (e.key in steps) {
      e.preventDefault()
      move(steps[e.key]!)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      const chosen = all[at] ?? (q ? icons[0]?.id : undefined)
      if (chosen) pick(chosen)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (query) {
        setQuery('')
        setLit(null)
      } else onClose(true)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      onClose(true)
    } else if (e.key === 'Backspace' && !query && onBack) {
      e.preventDefault()
      onBack()
    }
  }

  return createPortal(
    <div
      ref={sheet}
      className="yl-dd yl-np__icons nd-menu"
      role="dialog"
      aria-label="Icon and colour"
      data-side={place?.bottom !== undefined ? 'above' : undefined}
      data-closing={closing || undefined}
      data-morph={morph ? '' : undefined}
      style={
        {
          ...(place
            ? { left: place.left, top: place.top, bottom: place.bottom }
            : { left: 0, top: 0, visibility: 'hidden' }),
          ...(tint ? { '--yl-pc': tint } : {}),
        } as CSSProperties
      }
      onKeyDown={onKeyDown}
    >
      <div className="yl-dd__card">
        <label className="yl-mp__search">
          {onBack ? (
            <button
              type="button"
              className="yl-dd__icon yl-icm__back yl-hov"
              aria-label="Back"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault()
                onBack()
              }}
            >
              <ChevronIcon size={14} className="yl-icm__chevron" />
            </button>
          ) : (
            <span className="yl-dd__icon">
              <SearchIcon />
            </span>
          )}
          <input
            ref={input}
            className="yl-mp__input"
            value={query}
            placeholder="Find an icon"
            aria-label="Find an icon"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setQuery(e.target.value)
              setLit(null)
            }}
          />
        </label>
        <div className="yl-np__colors" role="radiogroup" aria-label="Colour">
          {PROJECT_COLORS.map((one) => (
            <button
              key={one.id || 'none'}
              type="button"
              tabIndex={-1}
              className="yl-np__cell yl-np__swatch"
              role="radio"
              aria-checked={one.id === color}
              aria-label={one.label}
              data-lit={COLOR + one.id === lit || undefined}
              style={one.value ? ({ '--yl-dot': one.value } as CSSProperties) : undefined}
              onPointerMove={() => COLOR + one.id !== lit && setLit(COLOR + one.id)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onColor(one.id)}
            >
              <span className="yl-np__dot" data-none={!one.value || undefined} />
            </button>
          ))}
        </div>
        {icons.length ? (
          <div className="yl-np__grid" role="listbox" aria-label="Icons">
            {icons.map((one) => (
              <button
                key={one.id}
                type="button"
                tabIndex={-1}
                className="yl-np__cell"
                role="option"
                aria-selected={one.id === icon}
                aria-label={one.label}
                data-lit={one.id === lit || undefined}
                onPointerMove={() => one.id !== lit && setLit(one.id)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickIcon(one.id)}
              >
                <ProjectIcon id={one.id} />
              </button>
            ))}
          </div>
        ) : (
          <p className="yl-np__none">No icon by that name</p>
        )}
      </div>
      <div className="yl-np__icons-foot">
        <span className="yl-np__icons-name">{showing ?? ''}</span>
        <kbd className="yl-dd__key">↵</kbd>
        <span>Use</span>
      </div>
    </div>,
    document.querySelector('.nd') ?? document.body,
  )
}
