import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { atRest } from './glide'
import { SearchIcon } from './icons'
import { useShortcutCloses } from './menuKeys'
import { ProjectIcon } from './pages/NavIcons'
import { PROJECT_ICONS } from './pages/project-icons'
import { colorValue, PROJECT_COLORS } from './projectLook'

const EXIT_MS = 100

const COLUMNS = 10

const COLOR = 'c:'

/** The icon of whatever has none of its own. */
const PLAIN = 'folder'

export function IconMenu({
  open,
  anchor,
  icon,
  color,
  plain,
  onIcon,
  onColor,
  onClose,
}: {
  open: boolean
  anchor: RefObject<HTMLElement | null>
  icon: string
  color: string
  /** What it looks like without an icon of its own, where that is no project's folder: it stands in
      that one's place, as the way back to it. */
  plain?: ReactNode
  onIcon: (id: string) => void
  onColor: (id: string) => void
  onClose: (returnFocus: boolean) => void
}) {
  const [shown, setShown] = useState(open)
  const [closing, setClosing] = useState(false)
  const [query, setQuery] = useState('')
  const [lit, setLit] = useState<string | null>(null)
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setShown(true)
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

  useLayoutEffect(() => {
    if (!shown || place || !sheet.current) return
    const at = anchor.current?.getBoundingClientRect()
    if (!at) return
    const { width, height } = atRest(sheet.current)
    const left = Math.round(Math.min(Math.max(at.left - 4, 8), innerWidth - width - 8))
    const below = at.bottom + 6
    setPlace(
      below + height <= innerHeight - 8
        ? { left, top: Math.round(below) }
        : { left, bottom: Math.round(innerHeight - at.top + 6) },
    )
  })

  useEffect(() => {
    if (shown && !closing && place) input.current?.focus({ preventScroll: true })
  }, [shown, closing, place])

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
  useShortcutCloses(open, sheet, anchor, () => onClose(false))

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
    if (e.nativeEvent.isComposing) return
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -COLUMNS,
      ArrowDown: COLUMNS,
    }
    if (e.key in steps) {
      e.preventDefault()
      e.stopPropagation()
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
    }
  }

  return createPortal(
    <div
      ref={sheet}
      className="yl-dd yl-np__icons nd-menu"
      role="dialog"
      aria-label="Icon and color"
      data-side={place?.bottom !== undefined ? 'above' : undefined}
      data-closing={closing || undefined}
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
          <span className="yl-dd__icon">
            <SearchIcon />
          </span>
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
        <div className="yl-np__colors" role="radiogroup" aria-label="Color">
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
                {plain && one.id === PLAIN ? plain : <ProjectIcon id={one.id} />}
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
