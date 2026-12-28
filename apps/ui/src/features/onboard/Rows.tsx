/** Rows as in the app's own menus, with their light (menu.ts): a mark, a name, a few words on it,
    and a check on the one that is picked. */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { light } from '../../menu'
import { CheckIcon } from '../../pages/NavIcons'

export type Row = {
  id: string
  label: string
  icon: ReactNode
  /** What it means, in a few words. */
  detail?: string
  /** In place of the check: how it is, or a button of its own. */
  end?: ReactNode
}

export function Rows({
  label,
  rows,
  value,
  onPick,
}: {
  label: string
  rows: readonly Row[]
  /** The one that is picked, where one is. */
  value?: string | undefined
  /** Without it the rows only say something, and what can be pressed is at their end. */
  onPick?: (id: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const glow = useRef<HTMLSpanElement>(null)
  const [over, setOver] = useState<string>()
  useLayoutEffect(() => {
    light(
      glow.current,
      over === undefined
        ? null
        : box.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(over)}"]`),
    )
  }, [over, rows.length])

  const pick = useRef(onPick)
  useEffect(() => {
    pick.current = onPick
  })

  useEffect(() => {
    if (!pick.current) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      if ((e.target as HTMLElement).closest?.('input, textarea, [contenteditable]')) return
      if (box.current?.closest('[inert]')) return
      const row = rows[Number(e.key) - 1]
      if (!row || !/^[1-9]$/.test(e.key)) return
      e.preventDefault()
      pick.current?.(row.id)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [rows])

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[e.key]
    if (!by || !onPick) return
    e.preventDefault()
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.f-onboard__row')]
    const from = all.indexOf(document.activeElement as HTMLElement)
    const at = rows.findIndex((row) => row.id === value)
    const to = ((from < 0 ? at : from) + by + rows.length) % rows.length
    all[to]?.focus()
    if (value !== undefined) onPick(rows[to]!.id)
  }
  const radio = value !== undefined
  return (
    <div
      ref={box}
      className="f-onboard__rows"
      role={radio ? 'radiogroup' : 'group'}
      aria-label={label}
      onKeyDown={onKeyDown}
      onPointerLeave={() => setOver(undefined)}
    >
      <span ref={glow} className="yl-dd__hl" aria-hidden />
      {rows.map((row) => {
        const inside = (
          <>
            <span className="yl-dd__icon">{row.icon}</span>
            <span className="yl-dd__label">{row.label}</span>
            {row.detail && <span className="yl-dd__end">{row.detail}</span>}
          </>
        )
        const own = {
          key: row.id,
          'data-row': row.id,
          onPointerEnter: () => setOver(row.id),
          onFocus: (e: { target: Element }) => {
            if (e.target.matches(':focus-visible')) setOver(row.id)
          },
          // The row a click takes the focus from: the light is on the clicked one by now.
          onBlur: () => setOver((at) => (at === row.id ? undefined : at)),
        }
        if (!onPick) {
          const { key, ...rest } = own
          return (
            <div key={key} {...rest} className="yl-dd__item f-onboard__row">
              {inside}
              {row.end}
            </div>
          )
        }
        const { key, ...rest } = own
        return (
          <button
            key={key}
            {...rest}
            type="button"
            className="yl-dd__item f-onboard__row"
            {...(radio ? { role: 'radio', 'aria-checked': row.id === value } : {})}
            tabIndex={!radio || row.id === value ? 0 : -1}
            onClick={() => onPick(row.id)}
          >
            {inside}
            {row.end ?? (
              <span className="f-onboard__check" data-on={row.id === value || undefined}>
                <CheckIcon />
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
