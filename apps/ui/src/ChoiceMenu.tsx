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
import { useShortcutCloses } from './menuKeys'
import { CheckIcon, ChevronIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { glideHeight, heightOf } from './glide'
import {
  CHECK_END,
  EDGE,
  EDGE_RIGHT,
  keepInside,
  placeSheet,
  unfoldedHeight,
  type Place,
} from './menuPlace'

export type Choice = {
  id: string
  label: string
  detail?: string
  /** The detail is where a folder is: it stays on one line, and what is cut is cut from its
      middle, since its end says which folder it is. */
  path?: boolean
  icon?: ReactNode
  /** The label is set in this font, a size larger: a list of fonts. */
  font?: string
  note?: ReactNode
  end?: ReactNode
  on?: boolean
  /** Over the first row of a group, as long as nothing is searched: rows of one stand together. */
  group?: string
  /** Asked in the whole menu before the choice is made. */
  ask?: Confirmation & { title: string }
}
type Confirmation = {
  detail: string
  /** The very line a yes runs, under the detail: all of it, however long. */
  code?: string | undefined
  verb: string
  busy?: string | undefined
  /** A title gives the question the whole menu instead of unfolding it under a row. */
  title?: string
}

/** One of an action's options; `end`: a few words at the row's end. */
type Option = { id: string; label: string; end?: string }

export type Action =
  | {
      id: string
      label: string
      icon: ReactNode
      end?: string
      on?: boolean
      confirm?: Confirmation
      onSelect: () => void
      /** A switch's one setting, while it is on: a pill before the switch says it, and unfolds
          what sets it (`panel`) under the row. */
      tune?: {
        label: string
        value: string
        mark: ReactNode
        /** `onLeave`: a key it has no use for, back to the rows. */
        panel: (onLeave: (e: KeyboardEvent<HTMLElement>) => void) => ReactNode
      }
    }
  | {
      id: string
      label: string
      icon: ReactNode
      options: Option[]
      /** The option that holds now. None: the options are things to do, none of them chosen. */
      value?: string
      step?: boolean
      onChange: (id: string) => void
    }
type Select = Extract<Action, { options: unknown }>

/** The question of a choice that has one, as the menu's actions ask theirs. */
const askOf = (choice: Choice | undefined, onSelect: () => void): Action | null =>
  choice?.ask
    ? {
        id: `ask:${choice.id}`,
        label: choice.label,
        icon: choice.icon,
        confirm: choice.ask,
        onSelect,
      }
    : null

const EXIT_MS = 100
/** The least from a menu's side to what it opens out of. */
const NEAR_IN = 24
const ICON_MID = 4 + 10 + 8
const CHIP_ICON_MID = 8 + 8
const RESIZE = { duration: 220, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }

type Row =
  | { key: string; kind: 'choice'; choice: Choice }
  | { key: string; kind: 'create' }
  | { key: string; kind: 'action'; action: Action }
  | { key: string; kind: 'option'; action: Select; option: Option }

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

/** Everything before the last folder gives way first, ending in dots; the last one stays. */
function PathDetail({ path }: { path: string }) {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return (
    <span className="yl-dd__detail yl-dd__path">
      {at > 0 && <span>{path.slice(0, at)}</span>}
      <span>{at > 0 ? path.slice(at) : path}</span>
    </span>
  )
}

export function ChoiceMenu({
  open,
  fromKeys,
  anchor,
  listMin,
  label,
  width,
  choices: choicesIn,
  value: valueIn,
  search: searchIn,
  create,
  actions: actionsIn,
  twoLine: twoLineIn,
  iconMid: iconMidIn,
  centred: centredIn,
  toEnd = false,
  near = null,
  point: pointIn,
  heading,
  numbered: numberedIn,
  asking: askingIn,
  onPoint,
  onPick,
  onCreate,
  onClose,
}: {
  open: boolean
  fromKeys: boolean
  anchor: RefObject<HTMLElement | null>
  /** The shortest list worth opening below the button for, before the menu goes above it. */
  listMin?: number
  label: string
  width: number
  choices: Choice[]
  value: string
  search?: string
  create?: { verb: string; name: (text: string) => string }
  actions?: Action[]
  twoLine?: boolean
  iconMid?: number
  centred?: boolean
  /** Its checks stand under its button's arrow, for one at the end of a row. */
  toEnd?: boolean
  /** Where along a wide button it was pressed: the menu opens there, not at the button's start. */
  near?: number | null
  point?: { x: number; y: number } | null
  heading?: string
  /** The keys 1 to 9 pick a row; each says its own where the chosen one has its check. */
  numbered?: boolean
  /** It opens with the question of this choice, and closes with it. */
  asking?: string
  /** The choice pointed at or reached with the keys, or none; `null` again once it closes. */
  onPoint?: (id: string | null) => void
  onPick: (id: string) => void
  onCreate?: (name: string) => void
  /** `returnFocus`: it was closed with the keys, so the focus goes back to its button. `picked`:
      a choice closed it; one made with the mouse takes the focus along with the menu. */
  onClose: (returnFocus: boolean, picked?: boolean) => void
}) {
  // On its way out it stays as it was: its owner often has nothing left to list by then, and the
  // menu said "Nothing matches" and lost its field for the moment it took to go.
  const held = useRef({ choices: choicesIn, value: valueIn, search: searchIn, actions: actionsIn })
  if (open)
    held.current = { choices: choicesIn, value: valueIn, search: searchIn, actions: actionsIn }
  const { choices, value, search } = held.current
  const actions = held.current.actions ?? []
  const twoLine = twoLineIn ?? false
  const iconMid = iconMidIn ?? CHIP_ICON_MID
  const centred = centredIn ?? false
  const point = pointIn ?? null
  const numbered = numberedIn ?? false
  const id = useId()
  const [shown, setShown] = useState(open)
  const [closing, setClosing] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [fit, setFit] = useState<Place | null>(null)
  /** It moved to stay in the window: from then on it glides there and back with what unfolds. */
  const [moves, setMoves] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState<string | null>(null)
  const [opened, setOpened] = useState<Action | null>(null)
  const [stepped, setStepped] = useState<1 | -1>(1)
  /** A switch's setting was opened with the keys: they go on in it. */
  const [tuning, setTuning] = useState(false)
  const sheet = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const listLight = useRef<HTMLSpanElement>(null)
  const trayLight = useRef<HTMLSpanElement>(null)
  const viewHeight = useRef(0)
  const byKeys = useRef(false)

  const unfolded = opened?.id
  // Follow live changes, but keep the question on screen if its action disappears on close.
  const expanded =
    open && opened
      ? (actions.find((action) => action.id === unfolded) ??
        askOf(
          choices.find((choice) => `ask:${choice.id}` === unfolded),
          'onSelect' in opened ? opened.onSelect : () => {},
        ))
      : opened
  const prompt = expanded && 'confirm' in expanded && expanded.confirm?.title ? expanded : undefined
  const showingPrompt = !!prompt
  /** The row whose question is unfolded under it. */
  const asking =
    !prompt && expanded && 'confirm' in expanded && expanded.confirm ? expanded : undefined

  const kept = narrow(choices, query)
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
  const firstFor = (text: string) => {
    if (!text.trim()) return null
    // One there is comes before a new one: Enter after a few letters of it must not make another.
    const best = narrow(choices, text)[0]
    return best ? `choice:${best.id}` : create?.name(text) ? 'create' : null
  }

  /** A yes makes the choice. */
  const question = (choice: Choice | undefined) =>
    askOf(choice, () => {
      onPick(choice!.id)
      onClose(true, true)
    })

  useEffect(() => {
    if (open) {
      setShown(true)
      setClosing(false)
      setPlace(null)
      setFit(null)
      setMoves(false)
      setQuery('')
      setOpened(question(choices.find((choice) => choice.id === askingIn)))
      setActive(fromKeys ? `choice:${value}` : null)
      return
    }
    setClosing(true)
    const fade = window.setTimeout(() => {
      setShown(false)
      setOpened(null)
      setClosing(false)
    }, EXIT_MS)
    return () => window.clearTimeout(fade)
  }, [open, fromKeys])

  useLayoutEffect(() => {
    // In a modal dialog (the welcome) it hangs in that: everything outside one is behind it and
    // takes no click.
    if (shown) setHost(anchor.current?.closest<HTMLElement>('dialog[open], .nd') ?? null)
  }, [shown, anchor])

  useLayoutEffect(() => {
    if (!shown || !host || place) return
    const at = point ? new DOMRect(point.x, point.y, 0, 0) : anchor.current?.getBoundingClientRect()
    const box = sheet.current
    const list = view.current
    // Opened with its question it has no list yet.
    if (!at || !box || !(list || showingPrompt)) return
    const from = point
      ? at.left
      : centred
        ? at.left + (at.width - width) / 2
        : toEnd
          ? at.right - width + CHECK_END
          : near !== null
            ? Math.max(at.left, Math.min(near - NEAR_IN, at.right - width))
            : at.left + iconMid - ICON_MID
    const left = Math.round(Math.max(Math.min(from, innerWidth - width - EDGE_RIGHT), EDGE))
    // It grows out of what was pressed, wherever that is along its edge.
    const pressed = point ? point.x : (near ?? (at.width < width ? at.left + at.width / 2 : left))
    box.style.setProperty(
      '--yl-from',
      `${Math.round(Math.max(NEAR_IN, Math.min(pressed - left, width - NEAR_IN)))}px`,
    )
    const height = box.offsetHeight
    const frame = height - (list?.offsetHeight ?? 0)
    setPlace(placeSheet(at, left, height, frame, innerHeight, !search, listMin))
  })

  // A tray row that unfolds after the sheet was placed (a confirm, a list of options) makes it
  // taller: keep it inside the window, back where it opened once the row folds again.
  useLayoutEffect(() => {
    const box = sheet.current
    if (!place || !box) return
    const next = keepInside(place, unfoldedHeight(box), innerHeight)
    setFit(next === place ? null : next)
    if (next !== place) setMoves(true)
  }, [unfolded, place])

  useEffect(() => {
    if (!tuning) return
    setTuning(false)
    sheet.current
      ?.querySelector<HTMLElement>('.yl-acc[data-open] [role="slider"]')
      ?.focus({ preventScroll: true })
  }, [tuning])

  const pointed = useRef(onPoint)
  useEffect(() => {
    pointed.current = onPoint
  })
  useEffect(() => {
    pointed.current?.(open && active?.startsWith('choice:') ? active.slice('choice:'.length) : null)
  }, [open, active])

  useEffect(() => {
    if (!open || !place) return
    ;(input.current ?? sheet.current)?.focus({ preventScroll: true })
    view.current
      ?.querySelector(`[data-row="${CSS.escape(`choice:${value}`)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, place, showingPrompt])

  const atPointer = point !== null
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (sheet.current?.contains(target)) return
      // The button it hangs from closes it by itself. Opened at the pointer it belongs to a
      // whole row, whose buttons do something else.
      if (!atPointer && anchor.current?.contains(target)) return
      onClose(false)
    }
    // Its own keys reach the sheet only while the focus is in it.
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || sheet.current?.contains(e.target as Node)) return
      e.preventDefault()
      e.stopPropagation()
      onClose(true)
    }
    const dismiss = () => onClose(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onEscape, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onEscape, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [open, anchor, atPointer, onClose])
  useShortcutCloses(open, sheet, anchor, () => onClose(false))

  useEffect(() => {
    const box = view.current
    if (!box) return
    const watch = new ResizeObserver(() => {
      viewHeight.current = heightOf(box)
    })
    watch.observe(box)
    return () => watch.disconnect()
  }, [shown, host, showingPrompt])

  useLayoutEffect(() => {
    const box = view.current
    if (!box) return
    viewHeight.current = glideHeight(box, viewHeight.current, RESIZE)
  }, [query])

  useLayoutEffect(() => {
    // A row's key can hold a Windows path, whose backslashes mean something in a selector.
    const row =
      active && sheet.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(active)}"]`)
    light(listLight.current, row && row.closest('.yl-mp__list') ? row : null)
    light(trayLight.current, row && row.closest('.yl-dd__tray') ? row : null)
    if (row && byKeys.current) row.scrollIntoView({ block: 'nearest' })
    byKeys.current = false
  })

  /** A switch that is on and has a setting to open. */
  const tuned = (row: Row | undefined): row is Extract<Row, { kind: 'action' }> =>
    row?.kind === 'action' && 'tune' in row.action && !!row.action.tune && row.action.on === true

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
      if (row.action.confirm.busy) return
      if (unfolded !== row.action.id) setOpened(row.action)
      else if (returnFocus) row.action.onSelect()
      else setOpened(null)
      setActive(row.key)
    } else if (row.kind === 'action' && !('options' in row.action) && row.action.on !== undefined) {
      row.action.onSelect()
      setActive(row.key)
    } else if (row.kind === 'choice' && row.choice.ask) {
      setOpened(question(row.choice))
      setActive(row.key)
    } else if (row.kind === 'choice' && row.choice.on !== undefined) {
      onPick(row.choice.id)
      setActive(row.key)
    } else if (row.kind === 'choice') {
      onPick(row.choice.id)
      onClose(returnFocus, true)
    } else if (row.kind === 'create') {
      onCreate?.(typed)
      onClose(returnFocus, true)
    } else if (row.kind === 'option') {
      row.action.onChange(row.option.id)
      onClose(returnFocus, true)
    } else if ('options' in row.action) {
      const opening = unfolded !== row.action.id
      setOpened(opening ? row.action : null)
      setActive(row.key)
    } else {
      onClose(returnFocus)
      row.action.onSelect()
    }
  }

  /** The keys back on the rows, from a question's buttons. */
  const focusRows = () => (input.current ?? sheet.current)?.focus({ preventScroll: true })

  const cancel = (action: Action) => {
    if (askingIn !== undefined) return onClose(true)
    focusRows()
    setOpened(null)
    setActive(action.id.startsWith('ask:') ? `choice:${action.id.slice(4)}` : `action:${action.id}`)
  }

  const acceptPrompt = () => {
    if (!prompt || prompt.confirm?.busy || !open) return
    setOpened(prompt)
    prompt.onSelect()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing) return
    if (!open) return
    if (prompt) {
      // Only the two buttons are available until the question is answered.
      if (e.key === 'Escape') cancel(prompt)
      else if (e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const [back, accept] = e.currentTarget.querySelectorAll('button')
        const next =
          e.key === 'ArrowRight' ||
          (e.key === 'Tab' && (e.target === back || (e.target === e.currentTarget && e.shiftKey)))
        if (next) accept?.focus()
        else back?.focus()
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (!e.repeat && e.target !== e.currentTarget) return
        if (!e.repeat) acceptPrompt()
      } else return
      e.preventDefault()
      e.stopPropagation()
      return
    }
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
    else if ((e.key === 'Enter' || (!search && e.key === ' ')) && at >= 0) {
      // Held, the press that opened a question must not answer it as well.
      if (!e.repeat || !asking || active !== `action:${asking.id}`) pick(rows[at]!, true)
    } else if (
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
    } else if (e.key === 'ArrowRight' && tuned(rows[at])) {
      byKeys.current = true
      setOpened(rows[at]!.action)
      setTuning(true)
    } else if (e.key === 'ArrowLeft' && unfolded && active?.includes(`:${unfolded}`)) {
      byKeys.current = true
      setActive(`action:${unfolded}`)
      setOpened(null)
    } else if (e.key === 'Escape' && unfolded && !query) {
      setActive(`action:${unfolded}`)
      setOpened(null)
    } else if (e.key === 'Escape') {
      if (query) {
        setQuery('')
        setActive(null)
      } else onClose(true)
    } else if (e.key === 'Tab' && asking) {
      const buttons = sheet.current?.querySelectorAll<HTMLElement>(
        '.yl-acc[data-open] .yl-cm__btn:not(:disabled)',
      )
      buttons?.[e.shiftKey ? buttons.length - 1 : 0]?.focus({ preventScroll: true })
    } else if (e.key === 'Tab' && !e.ctrlKey) onClose(true)
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  /** Keys in a switch's setting that it has no use for: Escape folds it, and up, down and Tab go
      on from its row. */
  const onTuneKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      focusRows()
      setOpened(null)
      return
    }
    focusRows()
    onKeyDown(e)
  }

  /** Keys on Cancel or the confirming button of a question unfolded under its row. */
  const onAnswerKey = (e: KeyboardEvent<HTMLElement>, action: Action) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' || e.key === ' ') {
      // The button takes the press by itself, and only a new one.
      e.stopPropagation()
      if (e.repeat) e.preventDefault()
      return
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      focusRows()
      return onKeyDown(e)
    }
    if (e.key === 'Escape') cancel(action)
    else if (e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const [back, accept] = e.currentTarget.querySelectorAll('button')
      ;(e.target === back ? accept : back)?.focus({ preventScroll: true })
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  if (!shown || !host) return null

  const rowProps = (key: string) => ({
    id: `${id}-${key}`,
    'data-row': key,
    onPointerEnter: () => setActive(key),
  })

  const confirmButtons = (action: Exclude<Action, Select>, confirm: Confirmation) => (
    <div className="yl-cm__confirm-actions">
      <button className="yl-cm__btn" disabled={!!confirm.busy} onClick={() => cancel(action)}>
        Cancel
      </button>
      <button
        className="yl-cm__btn yl-cm__btn--ink"
        disabled={!!confirm.busy}
        aria-label={confirm.busy}
        data-busy={confirm.busy ? '' : undefined}
        onClick={(event) => {
          // Above the pointer, the question can put this button under the original click.
          if (!prompt) action.onSelect()
          else if (event.detail < 2) acceptPrompt()
        }}
      >
        <span className="yl-cm__btn-text">{confirm.verb}</span>
        {confirm.busy && <RunningIcon />}
      </button>
    </div>
  )

  const content = prompt?.confirm ? (
    <>
      <div className="yl-cm__question">
        <span className="yl-dd__icon">{prompt.icon}</span>
        {prompt.confirm.title}
      </div>
      <p id={`${id}-detail`} className="yl-cm__confirm-text">
        {prompt.confirm.detail}
        {prompt.confirm.code && <code className="yl-cm__code">{prompt.confirm.code}</code>}
      </p>
      {confirmButtons(prompt, prompt.confirm)}
    </>
  ) : (
    <>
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
              const row = (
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
                  {choice.icon != null && <span className="yl-dd__icon">{choice.icon}</span>}
                  {twoLine && choice.detail ? (
                    <span className="yl-dd__text">
                      <span className="yl-dd__label">{choice.label}</span>
                      {choice.path ? (
                        <PathDetail path={choice.detail} />
                      ) : (
                        <span className="yl-dd__detail">{choice.detail}</span>
                      )}
                    </span>
                  ) : (
                    <span
                      className="yl-dd__label"
                      style={
                        choice.font
                          ? {
                              fontFamily: `"${choice.font}"`,
                              fontSize: 15,
                              // Tall enough for a font with long tails: the box cuts what is over.
                              lineHeight: '24px',
                              paddingLeft: 4,
                            }
                          : undefined
                      }
                    >
                      {choice.label}
                      {choice.note}
                    </span>
                  )}
                  {choice.end != null && <span className="yl-dd__end">{choice.end}</span>}
                  {choice.on !== undefined && (
                    <span className="yl-switch" data-on={choice.on || undefined} aria-hidden />
                  )}
                  {(checks || numbered) && (
                    <span className="yl-mp__check">
                      {choice.id === value ? (
                        <CheckIcon />
                      ) : (
                        numbered && index < 9 && <kbd className="yl-cm__num">{index + 1}</kbd>
                      )}
                    </span>
                  )}
                </div>
              )
              if (query || !choice.group || choice.group === kept[index - 1]?.group) return row
              return (
                <Fragment key={choice.id}>
                  <div className="yl-dd__heading yl-cm__heading" role="presentation">
                    {choice.group}
                  </div>
                  {row}
                </Fragment>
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
              const { confirm, tune } = action
              const asking = !!confirm && unfolded === action.id
              const tuning = !!tune && action.on === true && unfolded === action.id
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
                  {tune && (
                    <button
                      type="button"
                      className="yl-cm__pill f-wait-pill"
                      tabIndex={-1}
                      data-off={!action.on || undefined}
                      disabled={!action.on}
                      aria-label={`${tune.label}: ${tune.value}`}
                      aria-expanded={tuning}
                      onClick={(e) => {
                        e.stopPropagation()
                        setActive(key)
                        setOpened(tuning ? null : action)
                        // The keys go to what opened, and back.
                        if (tuning) focusRows()
                        else setTuning(true)
                      }}
                    >
                      {tune.mark}
                      {/* Folds away while the setting is open, which says it itself. */}
                      <span className="f-wait-pill__text">
                        <SwapText text={tune.value} still={tuning} />
                      </span>
                    </button>
                  )}
                  {action.on !== undefined && (
                    <span className="yl-switch" data-on={action.on || undefined} aria-hidden />
                  )}
                </div>
              )
              if (tune)
                return (
                  <Fragment key={action.id}>
                    {row}
                    <div className="yl-acc" data-open={tuning || undefined} inert={!tuning}>
                      <div className="yl-acc__inner">{tune.panel(onTuneKey)}</div>
                    </div>
                  </Fragment>
                )
              if (!confirm || confirm.title) return row
              return (
                <Fragment key={action.id}>
                  {row}
                  <div className="yl-acc" data-open={asking || undefined} inert={!asking}>
                    <div className="yl-acc__inner">
                      <div
                        className="yl-cm__confirm"
                        role="group"
                        aria-label={action.label}
                        onKeyDown={(e) => onAnswerKey(e, action)}
                      >
                        <p className="yl-cm__confirm-text">{confirm.detail}</p>
                        {confirmButtons(action, confirm)}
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
                      className="yl-cm__step-btn yl-hov"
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
                      className="yl-cm__step-btn yl-hov"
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
                  {action.value === undefined ? (
                    <ChevronIcon size={12} className="yl-cm__pill-chevron" />
                  ) : (
                    <span className="yl-cm__pill">
                      <SwapText text={current?.label ?? ''} />
                      <ChevronIcon size={12} className="yl-cm__pill-chevron" />
                    </span>
                  )}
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
                          role={action.value === undefined ? 'menuitem' : 'menuitemradio'}
                          aria-checked={action.value === undefined ? undefined : chosen}
                          onClick={() =>
                            pick({ key: optionKey, kind: 'option', action, option }, false)
                          }
                        >
                          <span className="yl-dd__label">{option.label}</span>
                          {option.end && <span className="yl-dd__end">{option.end}</span>}
                          {action.value !== undefined && (
                            <span className="yl-mp__check">{chosen && <CheckIcon />}</span>
                          )}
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
    </>
  )

  return createPortal(
    <div
      ref={sheet}
      className="yl-dd yl-cm nd-menu"
      role="dialog"
      aria-label={prompt?.confirm?.title ?? label}
      aria-describedby={prompt ? `${id}-detail` : undefined}
      data-prompt={prompt ? '' : undefined}
      tabIndex={search && !prompt ? undefined : -1}
      aria-activedescendant={!prompt && !search && active ? `${id}-${active}` : undefined}
      data-closing={closing ? '' : undefined}
      data-side={place?.side}
      data-moves={moves || undefined}
      style={
        place
          ? { left: place.left, top: (fit ?? place).top, bottom: (fit ?? place).bottom, width }
          : { left: 0, top: 0, width, visibility: 'hidden' }
      }
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
      }}
      onKeyDown={search && !prompt ? undefined : onKeyDown}
      onPointerLeave={() => setActive(null)}
    >
      {content}
    </div>,
    host,
  )
}
