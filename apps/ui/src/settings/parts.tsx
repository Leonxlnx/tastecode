/**
 * The parts most settings are made of: a heading, a row with its words at the start and one control at
 * the end, and the button that shows the current choice and opens the others in a menu. Every
 * page of Settings uses these, so the same kind of setting looks and works the same everywhere.
 *
 * Nothing here may import Settings: its page list is built while it loads, and a page that
 * Settings asks about its own presence (Usage) uses these parts.
 */
import { useRef, useState, type ReactNode } from 'react'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { ChevronIcon } from '../pages/NavIcons'

export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="yl-set__heading">
      <h2>{title}</h2>
      {children}
    </div>
  )
}

export function SettingRow({
  label,
  detail,
  children,
}: {
  label: string
  detail?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="yl-set__option">
      <span className="yl-set__words">
        <span className="yl-set__label">{label}</span>
        {detail && <span className="yl-set__about">{detail}</span>}
      </span>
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
  width = 240,
  disabled = false,
}: {
  label: string
  value: T
  options: (Choice & { id: T })[]
  onChange: (value: T) => void
  width?: number
  disabled?: boolean
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const chosen = options.find((one) => one.id === value)?.label ?? ''
  return (
    <>
      <button
        ref={button}
        type="button"
        className="yl-set__btn yl-set__pick"
        title={chosen}
        aria-label={`${label}: ${chosen}`}
        aria-haspopup="dialog"
        aria-expanded={!!menu}
        disabled={disabled}
        onClick={(event) => setMenu(menu ? null : { fromKeys: event.detail === 0 })}
      >
        <span>{chosen}</span>
        <ChevronIcon size={12} />
      </button>
      <ChoiceMenu
        open={!!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={button}
        label={label}
        width={width}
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
