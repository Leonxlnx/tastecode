/**
 * The parts most settings are made of: a heading, a row with its words at the start and one control at
 * the end, and the button that shows the current choice and opens the others in a menu. Every
 * page of Settings uses these, so the same kind of setting looks and works the same everywhere.
 *
 * Nothing here may import Settings: its page list is built while it loads, and a page that
 * Settings asks about its own presence (Usage) uses these parts.
 */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import type { SettingsSection } from '../Settings'
import { ChevronIcon } from '../pages/NavIcons'
import { whenCut } from './cut'
import { PageIcon } from './PageIcons'

export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="yl-set__heading">
      <h2>{title}</h2>
      {children}
    </div>
  )
}

/**
 * Where the open section's own tools go: beside the sections' names at the top of the pop-up.
 * `undefined` is a section drawn on its own, `null` a pop-up without such a place yet.
 */
export const ToolsPlace = createContext<HTMLElement | null | undefined>(undefined)

/**
 * What a section is called, and what can be done with all of it. The pop-up already shows the name,
 * so it stays for screen readers alone and the tools go up beside it.
 */
export function PageTop({ title, children }: { title: string; children?: ReactNode }) {
  const place = useContext(ToolsPlace)
  if (place === undefined) return <Heading title={title}>{children}</Heading>
  return (
    <>
      <h2 className="yl-sr">{title}</h2>
      {children && place && createPortal(children, place)}
    </>
  )
}

/** A row's own icon, or an agent's logo, in the column all of them share. */
export function Sign({ children }: { children: ReactNode }) {
  return (
    <span className="f-set__sign" aria-hidden>
      {children}
    </span>
  )
}

/** After a choice: it opens the others. */
export const Arrows = () => <ChevronIcon className="f-set__chevron" />

/** At the end of a row that goes somewhere. Its stroke fills its box to the end, so that it ends where
    the switches and the buttons do. */
export const GoSign = ({ out = false }: { out?: boolean }) => (
  <svg
    className="f-set__go-sign"
    width={out ? 12 : 8}
    height="12"
    viewBox={out ? '0 0 12 12' : '4 0 8 12'}
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d={out ? 'M3.2 10 10.9 2.3M5.2 2h6v6' : 'M6.8 1.6 11.2 6l-4.4 4.4'} />
  </svg>
)

/** A row that goes somewhere: on in the app, or `out` of it, to a page or a folder. */
export function GoRow({
  label,
  about,
  end,
  out = false,
  name,
  icon,
  disabled = false,
  onClick,
}: {
  label: string
  icon?: ReactNode
  /** What is there, in a few words under its name. */
  about?: ReactNode
  /** What it says for now, before its sign. */
  end?: ReactNode
  out?: boolean
  /** What it does, for screen readers, where its words alone don't say it. */
  name?: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="f-set__go"
      data-big={icon ? '' : undefined}
      aria-label={name}
      disabled={disabled}
      onClick={onClick}
    >
      {icon && <Sign>{icon}</Sign>}
      <span className="yl-set__words">
        <span className="yl-set__label">{label}</span>
        {about && <span className="yl-set__about">{about}</span>}
      </span>
      {end && <span className="f-set__go-end">{end}</span>}
      <GoSign out={out} />
    </button>
  )
}

export function SettingRow({
  label,
  icon,
  info,
  detail,
  children,
}: {
  label: string
  icon?: ReactNode
  /** What it means, in a few words under its name. */
  info?: string | undefined
  /** What it has to say right now, in their place. */
  detail?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="yl-set__option" data-big={icon ? '' : undefined}>
      {icon && <Sign>{icon}</Sign>}
      <span className="yl-set__words">
        <span className="yl-set__label">{label}</span>
        {(detail || info) && <span className="yl-set__about">{detail || info}</span>}
      </span>
      {children}
    </div>
  )
}

/** A page with nothing on it yet: its icon, what it is for, and the one way to begin. */
export function Nothing({
  of,
  title,
  about,
  children,
}: {
  of: SettingsSection
  title: string
  about?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="f-set__empty">
      <PageIcon of={of} size={32} />
      <b>{title}</b>
      {about && <span>{about}</span>}
      {children}
    </div>
  )
}

/** One of a few choices that would not fit side by side: the button says what is chosen now. */
export function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
  none,
  width = 200,
  disabled = false,
}: {
  label: string
  value: T
  options: (Choice & { id: T })[]
  onChange: (value: T) => void
  /** What it says while nothing is chosen yet (a form waits for it then). */
  none?: string
  width?: number
  disabled?: boolean
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const one = options.find((option) => option.id === value)
  const chosen = one?.label ?? none ?? ''
  return (
    <>
      <button
        ref={button}
        type="button"
        className="yl-set__btn yl-set__pick"
        {...whenCut(chosen)}
        aria-label={`${label}: ${chosen}`}
        aria-haspopup="dialog"
        aria-expanded={!!menu}
        data-missing={!one || undefined}
        disabled={disabled}
        onClick={(event) => setMenu(menu ? null : { fromKeys: event.detail === 0 })}
      >
        <span>{chosen}</span>
        <Arrows />
      </button>
      <ChoiceMenu
        open={!!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={button}
        label={label}
        width={width}
        toEnd
        choices={options}
        value={value}
        twoLine={options.some((one) => one.detail)}
        onPick={(id) => onChange(id as T)}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) button.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}

/** A few short choices beside each other: all of them seen, one press to change it. */
export function Choose<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly { id: T; label: string; name?: string }[]
  onChange: (value: T) => void
}) {
  const at = options.findIndex((one) => one.id === value)
  return (
    <div
      className="f-set__choose"
      role="radiogroup"
      aria-label={label}
      onKeyDown={(e) => {
        const step = /^Arrow(Right|Down)$/.test(e.key) ? 1 : /^Arrow(Left|Up)$/.test(e.key) ? -1 : 0
        if (!step) return
        e.preventDefault()
        const next = (at + step + options.length) % options.length
        onChange(options[next]!.id)
        e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
      }}
    >
      {options.map((one) => (
        <button
          key={one.id}
          type="button"
          className="f-set__tab"
          role="radio"
          aria-checked={one.id === value}
          aria-label={one.name}
          tabIndex={one.id === value ? 0 : -1}
          onClick={() => onChange(one.id)}
        >
          {one.label}
        </button>
      ))}
    </div>
  )
}

/** A form that unfolds near the page's end is brought into sight, its button clear of the blur.
    `open`: for one that is there all the time, whether it is unfolded. */
export function useInSight(form: RefObject<HTMLElement | null>, open = true) {
  useEffect(() => {
    if (!open) return
    const timer = setTimeout(
      () => form.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
      240,
    )
    return () => clearTimeout(timer)
  }, [form, open])
}

/** Words that run on (a prompt), in a form: a field like the others, longer with every line. */
export function Words({
  label,
  name = label,
  value,
  placeholder,
  max,
  focus,
  onChange,
}: {
  label: string
  /** What it is called for screen readers, where its label alone doesn't say it. */
  name?: string
  value: string
  placeholder: string
  max?: number
  focus?: boolean
  onChange: (value: string) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!focus) return
    const timer = setTimeout(() => field.current?.focus({ preventScroll: true }), 60)
    return () => clearTimeout(timer)
  }, [])
  return (
    <label className="yl-np__field">
      <span className="yl-np__label">{label}</span>
      <textarea
        ref={field}
        className="yl-np__input"
        aria-label={name}
        rows={1}
        maxLength={max}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
