/**
 * The chat box's tray menus (the project, its branch, where the chat runs, the permissions)
 * and the chat list's (organize, a chat's ⋯). Built like Yolren's other menus (the profile
 * menu's sheet: a white card on a grey tray, 28px rows, the highlight placed on the row
 * you're on at once with corners fitted at the card's ends), hung from its chip (or row,
 * or heading) with its icons in a column under the chip's: below it when there's room,
 * else above, the list cut down to fit if need be.
 *
 * A menu can have a search at the top (the project's and the branch's, where there can be
 * many), a soft field like the model picker's, where focus starts: typing narrows the list
 * (names that start with it first), the first row lit so Enter picks it; Escape clears it,
 * then closes. It can offer to make what you typed when nothing has that name ("Create
 * branch “name”", lit first). Its rows can carry a quieter second line (a project's path,
 * what a workspace does). The one in use carries a check. Its tray holds actions (Open
 * folder, Clone a repository). The list scrolls past a cap; its height glides as a search
 * narrows or widens it.
 *
 * Keys: ↑ ↓ move, Enter picks, Escape clears or closes, Tab closes; without a search they
 * work from the sheet. A click elsewhere, or the window losing focus or resizing, closes
 * it too. Styles: desktop.css (.yl-dd; .yl-mp for the search and the list; .yl-cm).
 */
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { PlusIcon, RunningIcon, SearchIcon } from './icons'
import { light } from './menu'
import { CheckIcon, ChevronIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { glideHeight } from './glide'

export type Choice = {
  id: string
  label: string
  detail?: string
  icon: ReactNode
  /** Quiet news after the name (the panel's tools: "+12 −3", "1 running"). */
  note?: ReactNode
  /** Quiet text at the row's end: a shortcut. */
  end?: ReactNode
  /** A setting, on or off: a switch at the row's end, and choosing it flips it with the
      menu left open (the user's ask: closing on each flip was poor). */
  on?: boolean
}
/** A tray row: one that does something (`end`: quiet text at its end; `confirm`: it asks
    first, in place), or a small dropdown (`options`): its value in a white pill at its
    end, which opens its options below it in place, the one in use checked; or, for a
    long ordered list (`step`), stepped through with − and + in the pill instead, so the
    menu never grows. */
export type Action =
  | {
      id: string
      label: string
      icon: ReactNode
      end?: string
      /** A setting, on or off: a switch at the row's end, flipped (`onSelect`) with the
          menu left open. */
      on?: boolean
      /** Asks before it does it: the row opens to a line saying what will happen, and
          Cancel and `verb`. `busy` (its doing, "Erasing…") keeps it open meanwhile. */
      confirm?: { detail: string; verb: string; busy?: string | undefined }
      onSelect: () => void
    }
  | {
      id: string
      label: string
      icon: ReactNode
      options: { id: string; label: string }[]
      value: string
      step?: boolean
      onChange: (id: string) => void
    }
type Select = Extract<Action, { options: unknown }>

/** How long the fade-out takes before it's removed (desktop.css matches). */
const EXIT_MS = 100
/** From the sheet's left edge to the middle of its icons (its padding, the row's, half an
    icon), and from a chip's edge to the middle of its icon: so the icons line up. */
const ICON_MID = 4 + 10 + 8
const CHIP_ICON_MID = 8 + 8
const GAP = 6
const EDGE = 8
/** The least height its list is cut down to, to fit beside the chip: about five rows. */
const LIST_MIN = 140
const RESIZE = { duration: 220, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }

type Place = { left: number; top?: number; bottom?: number; side: 'below' | 'above'; cap?: number }
type Row =
  | { key: string; kind: 'choice'; choice: Choice }
  | { key: string; kind: 'create' }
  | { key: string; kind: 'action'; action: Action }
  | { key: string; kind: 'option'; action: Select; option: { id: string; label: string } }

/** The choices a search keeps: names that start with it first, then names (or second
    lines) that hold it. */
function narrow(choices: Choice[], query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return choices
  const rank = (choice: Choice) => {
    const label = choice.label.toLowerCase()
    if (label.split(/[\s/._-]+/).some((word) => word.startsWith(q)) || label.startsWith(q)) return 0
    if (label.includes(q) || choice.detail?.toLowerCase().includes(q)) return 1
    return -1
  }
  return choices
    .map((choice) => ({ choice, rank: rank(choice) }))
    .filter((kept) => kept.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((kept) => kept.choice)
}

export function ChoiceMenu({
  open,
  fromKeys,
  anchor,
  label,
  width,
  choices,
  value,
  search,
  create,
  actions = [],
  twoLine = false,
  iconMid = CHIP_ICON_MID,
  centred = false,
  point = null,
  heading,
  numbered: numberedIn,
  onPick,
  onCreate,
  onClose,
}: {
  open: boolean
  /** Opened from the keyboard: the one in use starts lit. */
  fromKeys: boolean
  /** The chip it hangs from (and whose clicks it ignores). */
  anchor: RefObject<HTMLElement | null>
  label: string
  width: number
  choices: Choice[]
  /** The one in use. */
  value: string
  /** A search at the top, with this placeholder. */
  search?: string
  /** Offers to make what was typed when nothing has that name: "Create branch". The name
      is turned into one by `name`; Enter on it calls onCreate. */
  create?: { verb: string; name: (text: string) => string }
  /** The tray's rows. */
  actions?: Action[]
  /** Rows show their detail as a second line (else it's not shown). */
  twoLine?: boolean
  /** From the anchor's left edge to the middle of its icon, or of the column its icons
      stand in, for the menu's icons to line up under it. */
  iconMid?: number
  /** Hangs centred under the anchor instead (a chip standing alone in the middle of
      something, where a menu off to its right looks lopsided). */
  centred?: boolean
  /** Opens at this point instead (a right-click), still below it if there's room. */
  point?: { x: number; y: number } | null
  heading?: string
  numbered?: boolean
  onPick: (id: string) => void
  onCreate?: (name: string) => void
  /** `returnFocus`: put focus back on the chip (closing from the keyboard). */
  onClose: (returnFocus: boolean) => void
}) {
  const numbered = numberedIn ?? false
  const id = useId()
  const [shown, setShown] = useState(open)
  const [closing, setClosing] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState<string | null>(null)
  /** The tray dropdown that's open (or the action asking first), if one is. */
  const [unfolded, setUnfolded] = useState<string | null>(null)
  /** The way a stepper last went, for its value to roll that way. */
  const [stepped, setStepped] = useState<1 | -1>(1)
  const sheet = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const listLight = useRef<HTMLSpanElement>(null)
  const trayLight = useRef<HTMLSpanElement>(null)
  const viewHeight = useRef(0)
  const byKeys = useRef(false)

  const kept = narrow(choices, query)
  /** A check column only where one of them is the one in use (not in a menu of actions). */
  const checks = choices.some((choice) => choice.id === value)
  const typed = create ? create.name(query) : ''
  const canCreate = !!create && typed !== '' && !choices.some((choice) => choice.label === typed)
  const rows: Row[] = [
    ...(canCreate ? [{ key: 'create', kind: 'create' } as Row] : []),
    ...kept.map((choice): Row => ({ key: `choice:${choice.id}`, kind: 'choice', choice })),
    ...actions.flatMap((action): Row[] => {
      const head: Row = { key: `action:${action.id}`, kind: 'action', action }
      if (!('options' in action) || action.step || unfolded !== action.id) return [head]
      return [
        head,
        ...action.options.map((option): Row => ({
          key: `option:${action.id}:${option.id}`,
          kind: 'option',
          action,
          option,
        })),
      ]
    }),
  ]
  /** The first row worth lighting as you type: making it, else the best match. */
  const firstFor = (text: string) => {
    if (!text.trim()) return null
    const name = create ? create.name(text) : ''
    if (create && name && !choices.some((choice) => choice.label === name)) return 'create'
    const best = narrow(choices, text)[0]
    return best ? `choice:${best.id}` : null
  }

  // Mounted while open; on close it fades out, then goes. Each opening starts afresh.
  useEffect(() => {
    if (open) {
      setShown(true)
      setClosing(false)
      setPlace(null)
      setQuery('')
      setUnfolded(null)
      setActive(fromKeys ? `choice:${value}` : null)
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

  // Once it's drawn (unseen), measure it and hang it from the chip, before paint: below if
  // it fits; else below with its list cut to the room there, if that leaves a fair list;
  // the same above (held by its bottom edge, so it grows upwards); else below, slid up to
  // stay in the window.
  useLayoutEffect(() => {
    if (!shown || !host || place) return
    const at = point ? new DOMRect(point.x, point.y, 0, 0) : anchor.current?.getBoundingClientRect()
    const box = sheet.current
    const list = view.current
    if (!at || !box || !list) return
    const from = point
      ? at.left
      : centred
        ? at.left + (at.width - width) / 2
        : at.left + iconMid - ICON_MID
    const left = Math.round(Math.min(Math.max(from, EDGE), innerWidth - width - EDGE))
    const height = box.offsetHeight
    const frame = height - list.offsetHeight
    const below = Math.round(at.bottom + GAP)
    const roomBelow = innerHeight - EDGE - below
    const roomAbove = at.top - GAP - EDGE
    const bottom = Math.round(innerHeight - at.top + GAP)
    if (height <= roomBelow) setPlace({ left, top: below, side: 'below' })
    else if (roomBelow - frame >= LIST_MIN) {
      setPlace({ left, top: below, side: 'below', cap: Math.floor(roomBelow - frame) })
    } else if (height <= roomAbove) setPlace({ left, bottom, side: 'above' })
    else if (roomAbove - frame >= LIST_MIN) {
      setPlace({ left, bottom, side: 'above', cap: Math.floor(roomAbove - frame) })
    } else {
      const top = Math.max(EDGE, Math.min(below, innerHeight - EDGE - height))
      setPlace({ left, top: Math.round(top), side: 'below' })
    }
  })

  // Placed: focus goes to the search (or the sheet, without one), and the one in use is
  // brought into view.
  useEffect(() => {
    if (!open || !place) return
    ;(input.current ?? sheet.current)?.focus({ preventScroll: true })
    view.current
      ?.querySelector(`[data-row="choice:${value}"]`)
      ?.scrollIntoView({ block: 'nearest' })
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

  // The list's height as it's drawn, exactly (not rounded, so its glide ends clean).
  useEffect(() => {
    const box = view.current
    if (!box) return
    const watch = new ResizeObserver(() => {
      viewHeight.current = box.getBoundingClientRect().height
    })
    watch.observe(box)
    return () => watch.disconnect()
  }, [shown, host])

  // A search changed the list: its height glides from where it's drawn to where it rests
  // now (glide.ts).
  useLayoutEffect(() => {
    const box = view.current
    if (!box) return
    viewHeight.current = glideHeight(box, viewHeight.current, RESIZE)
  }, [query])

  // The highlight on the row you're on: the list's or the tray's. Moved by the keys, its
  // row is brought into view.
  useLayoutEffect(() => {
    const row = active && sheet.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)
    light(listLight.current, row && row.closest('.yl-mp__list') ? row : null)
    light(trayLight.current, row && row.closest('.yl-dd__tray') ? row : null)
    if (row && byKeys.current) row.scrollIntoView({ block: 'nearest' })
    byKeys.current = false
  })

  /** A stepper's next value, a step down (−1) or up. */
  const step = (action: Select, by: 1 | -1) => {
    const at = action.options.findIndex((option) => option.id === action.value)
    const next = action.options[at + by]
    if (!next) return
    setStepped(by)
    action.onChange(next.id)
  }

  const pick = (row: Row, returnFocus: boolean) => {
    if (row.kind === 'action' && 'options' in row.action && row.action.step) {
      setActive(row.key)
    } else if (row.kind === 'action' && 'confirm' in row.action && row.action.confirm) {
      // Asking: a press opens the question in place (pressed again, it folds); from the
      // keys, Enter then answers it.
      if (row.action.confirm.busy) return
      if (unfolded !== row.action.id) setUnfolded(row.action.id)
      else if (returnFocus) row.action.onSelect()
      else setUnfolded(null)
      setActive(row.key)
    } else if (row.kind === 'action' && !('options' in row.action) && row.action.on !== undefined) {
      row.action.onSelect()
      setActive(row.key)
    } else if (row.kind === 'choice' && row.choice.on !== undefined) {
      onPick(row.choice.id)
      setActive(row.key)
    } else if (row.kind === 'choice') {
      onPick(row.choice.id)
      onClose(returnFocus)
    } else if (row.kind === 'create') {
      onCreate?.(typed)
      onClose(returnFocus)
    } else if (row.kind === 'option') {
      row.action.onChange(row.option.id)
      onClose(returnFocus)
    } else if ('options' in row.action) {
      // A dropdown opens (or shuts) in place; its row stays lit.
      const opening = unfolded !== row.action.id
      setUnfolded(opening ? row.action.id : null)
      setActive(row.key)
    } else {
      onClose(returnFocus)
      row.action.onSelect()
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const keys = rows.map((row) => row.key)
    const at = active === null ? -1 : keys.indexOf(active)
    const go = (index: number) => {
      byKeys.current = true
      setActive(keys[(index + keys.length) % keys.length] ?? null)
    }
    let handled = true
    const digit = numbered && !e.metaKey && !e.ctrlKey && !e.altKey ? Number(e.key) : NaN
    const numberedChoice = digit >= 1 ? kept[digit - 1] : undefined
    if (numberedChoice && !query)
      pick({ key: `choice:${numberedChoice.id}`, kind: 'choice', choice: numberedChoice }, true)
    else if (e.key === 'ArrowDown') go(at < 0 ? 0 : at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? keys.length - 1 : at - 1)
    else if ((e.key === 'Enter' || (!search && e.key === ' ')) && at >= 0) pick(rows[at]!, true)
    else if (
      (e.key === 'ArrowRight' || e.key === 'ArrowLeft') &&
      rows[at]?.kind === 'action' &&
      'options' in rows[at].action &&
      rows[at].action.step
    ) {
      step(rows[at].action, e.key === 'ArrowRight' ? 1 : -1)
    } else if (
      e.key === 'ArrowRight' &&
      rows[at]?.kind === 'action' &&
      'options' in rows[at].action
    ) {
      if (unfolded !== rows[at].action.id) pick(rows[at]!, true)
    } else if (e.key === 'ArrowLeft' && unfolded && active?.includes(`:${unfolded}`)) {
      byKeys.current = true
      setActive(`action:${unfolded}`)
      setUnfolded(null)
    } else if (e.key === 'Escape' && unfolded && !query) {
      // An open dropdown or question folds first.
      setActive(`action:${unfolded}`)
      setUnfolded(null)
    } else if (e.key === 'Escape') {
      if (query) {
        setQuery('')
        setActive(null)
      } else onClose(true)
    } else if (e.key === 'Tab') onClose(true)
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  if (!shown || !host) return null

  const rowProps = (key: string) => ({
    id: `${id}-${key}`,
    'data-row': key,
    onPointerEnter: () => setActive(key),
  })

  return createPortal(
    <div
      ref={sheet}
      className="yl-dd yl-cm nd-menu"
      role="dialog"
      aria-label={label}
      tabIndex={search ? undefined : -1}
      aria-activedescendant={!search && active ? `${id}-${active}` : undefined}
      data-closing={closing ? '' : undefined}
      data-side={place?.side}
      style={
        place
          ? { left: place.left, top: place.top, bottom: place.bottom, width }
          : { left: 0, top: 0, width, visibility: 'hidden' }
      }
      // Pressing a row doesn't take focus from the search, so the keys keep working.
      onMouseDown={(e) => {
        if (e.target !== input.current) e.preventDefault()
      }}
      onKeyDown={search ? undefined : onKeyDown}
      onPointerLeave={() => setActive(null)}
    >
      <div className="yl-dd__card">
        {search && (
          <label className="yl-mp__search">
            <span className="yl-dd__icon">
              <SearchIcon />
            </span>
            <input
              ref={input}
              className="yl-mp__input"
              role="combobox"
              aria-expanded
              aria-controls={`${id}-list`}
              aria-autocomplete="list"
              aria-activedescendant={active ? `${id}-${active}` : undefined}
              placeholder={search}
              spellCheck={false}
              autoComplete="off"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setActive(firstFor(e.target.value))
              }}
              onKeyDown={onKeyDown}
            />
          </label>
        )}
        {heading && (
          <div className="yl-dd__heading yl-cm__heading" role="presentation">
            {heading}
          </div>
        )}
        <div ref={view} className="yl-mp__view" style={{ maxHeight: place?.cap }}>
          <div id={`${id}-list`} className="yl-mp__list" role="listbox" aria-label={label}>
            <span ref={listLight} className="yl-dd__hl" aria-hidden />
            {canCreate && (
              <div
                {...rowProps('create')}
                className="yl-dd__item yl-cm__create"
                role="option"
                aria-selected={false}
                onClick={() => pick({ key: 'create', kind: 'create' }, false)}
              >
                <span className="yl-dd__icon">
                  <PlusIcon />
                </span>
                <span className="yl-dd__label">
                  {create!.verb} <span className="yl-cm__typed">{typed}</span>
                </span>
              </div>
            )}
            {kept.map((choice, index) => {
              const key = `choice:${choice.id}`
              return (
                <div
                  key={choice.id}
                  {...rowProps(key)}
                  className={
                    twoLine && choice.detail ? 'yl-dd__item yl-dd__item--two' : 'yl-dd__item'
                  }
                  role="option"
                  aria-selected={choice.id === value}
                  aria-checked={choice.on}
                  onClick={() => pick({ key, kind: 'choice', choice }, false)}
                >
                  <span className="yl-dd__icon">{choice.icon}</span>
                  {twoLine && choice.detail ? (
                    <span className="yl-dd__text">
                      <span className="yl-dd__label">{choice.label}</span>
                      <span className="yl-dd__detail">{choice.detail}</span>
                    </span>
                  ) : (
                    <span className="yl-dd__label">
                      {choice.label}
                      {choice.note}
                    </span>
                  )}
                  {choice.end != null && <span className="yl-dd__end">{choice.end}</span>}
                  {numbered && choice.end == null && index < 9 && (
                    <kbd className="yl-dd__key yl-cm__num">{index + 1}</kbd>
                  )}
                  {choice.on !== undefined && (
                    <span className="yl-switch" data-on={choice.on || undefined} aria-hidden />
                  )}
                  {checks && (
                    <span className="yl-mp__check">{choice.id === value && <CheckIcon />}</span>
                  )}
                </div>
              )
            })}
            {rows.length === actions.length && (
              <div className="yl-mp__empty">Nothing matches “{query.trim()}”</div>
            )}
          </div>
        </div>
      </div>

      {actions.length > 0 && (
        <div className="yl-dd__tray">
          <span ref={trayLight} className="yl-dd__hl" aria-hidden />
          {actions.map((action) => {
            const key = `action:${action.id}`
            if (!('options' in action)) {
              const confirm = action.confirm
              const asking = !!confirm && unfolded === action.id
              const row = (
                <div
                  key={action.id}
                  {...rowProps(key)}
                  className="yl-dd__item"
                  role={action.on !== undefined ? 'switch' : 'button'}
                  aria-checked={action.on}
                  aria-expanded={confirm ? asking : undefined}
                  onClick={() => pick({ key, kind: 'action', action }, false)}
                >
                  <span className="yl-dd__icon">{action.icon}</span>
                  <span className="yl-dd__label">{action.label}</span>
                  {action.end && <span className="yl-dd__end">{action.end}</span>}
                  {action.on !== undefined && (
                    <span className="yl-switch" data-on={action.on || undefined} aria-hidden />
                  )}
                </div>
              )
              if (!confirm) return row
              return (
                <Fragment key={action.id}>
                  {row}
                  <div className="yl-acc" data-open={asking || undefined} inert={!asking}>
                    <div className="yl-acc__inner">
                      <div className="yl-cm__confirm" role="group" aria-label={action.label}>
                        <p className="yl-cm__confirm-text">{confirm.detail}</p>
                        <div className="yl-cm__confirm-actions">
                          <button
                            className="yl-cm__btn"
                            disabled={!!confirm.busy}
                            onClick={() => {
                              setUnfolded(null)
                              setActive(key)
                            }}
                          >
                            Cancel
                          </button>
                          <button
                            className="yl-cm__btn yl-cm__btn--ink"
                            disabled={!!confirm.busy}
                            aria-label={confirm.busy}
                            data-busy={confirm.busy ? '' : undefined}
                            onClick={() => action.onSelect()}
                          >
                            {/* Busy, its running mark takes the verb's place, the button
                                keeping its width. */}
                            <span className="yl-cm__btn-text">{confirm.verb}</span>
                            {confirm.busy && <RunningIcon kind="chase" />}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </Fragment>
              )
            }
            const current = action.options.find((option) => option.id === action.value)
            if (action.step) {
              const at = action.options.findIndex((option) => option.id === action.value)
              return (
                <div
                  key={action.id}
                  {...rowProps(key)}
                  className="yl-dd__item yl-cm__select"
                  role="group"
                  aria-label={action.label}
                  onClick={() => pick({ key, kind: 'action', action }, false)}
                >
                  <span className="yl-dd__icon">{action.icon}</span>
                  <span className="yl-dd__label">{action.label}</span>
                  <span className="yl-cm__pill yl-cm__step">
                    <button
                      className="yl-cm__step-btn"
                      aria-label="Smaller"
                      disabled={at <= 0}
                      onClick={(e) => {
                        e.stopPropagation()
                        step(action, -1)
                      }}
                    >
                      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                        <path d="M2 5h6" />
                      </svg>
                    </button>
                    <SwapText text={current?.label ?? ''} dir={stepped} />
                    <button
                      className="yl-cm__step-btn"
                      aria-label="Larger"
                      disabled={at >= action.options.length - 1}
                      onClick={(e) => {
                        e.stopPropagation()
                        step(action, 1)
                      }}
                    >
                      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                        <path d="M2 5h6M5 2v6" />
                      </svg>
                    </button>
                  </span>
                </div>
              )
            }
            const isOpen = unfolded === action.id
            return (
              <Fragment key={action.id}>
                <div
                  {...rowProps(key)}
                  className="yl-dd__item yl-cm__select"
                  role="button"
                  aria-expanded={isOpen}
                  onClick={() => pick({ key, kind: 'action', action }, false)}
                >
                  <span className="yl-dd__icon">{action.icon}</span>
                  <span className="yl-dd__label">{action.label}</span>
                  <span className="yl-cm__pill">
                    <SwapText text={current?.label ?? ''} />
                    <ChevronIcon size={12} className="yl-cm__pill-chevron" />
                  </span>
                </div>
                <div className="yl-acc" data-open={isOpen || undefined} inert={!isOpen}>
                  <div className="yl-acc__inner" role="group" aria-label={action.label}>
                    {action.options.map((option) => {
                      const optionKey = `option:${action.id}:${option.id}`
                      const chosen = option.id === action.value
                      return (
                        <div
                          key={option.id}
                          {...rowProps(optionKey)}
                          className="yl-dd__item yl-cm__option"
                          role="menuitemradio"
                          aria-checked={chosen}
                          onClick={() =>
                            pick({ key: optionKey, kind: 'option', action, option }, false)
                          }
                        >
                          <span className="yl-dd__label">{option.label}</span>
                          <span className="yl-mp__check">{chosen && <CheckIcon />}</span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </Fragment>
            )
          })}
        </div>
      )}
    </div>,
    host,
  )
}
