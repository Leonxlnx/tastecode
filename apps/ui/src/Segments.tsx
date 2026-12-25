import { useLayoutEffect, useRef } from 'react'

/** A segmented choice: a grey well, the one picked on a white pill that glides there. */
export function Segments<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  /** `disabled`: shown but not choosable (a window with nothing in it). `count`: how many it
      holds, behind its label. */
  options: { id: T; label: string; disabled?: boolean; count?: number }[]
  onChange: (value: T) => void
  label: string
}) {
  const row = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLSpanElement>(null)
  const placed = useRef(false)
  useLayoutEffect(() => {
    const on = row.current?.querySelector<HTMLElement>(`[data-id='${value}']`)
    if (!on || !pill.current) return
    pill.current.style.translate = `${on.offsetLeft}px 0`
    pill.current.style.width = `${on.getBoundingClientRect().width}px`
    if (!placed.current) {
      placed.current = true
      pill.current.dataset['instant'] = ''
      void pill.current.offsetWidth
      delete pill.current.dataset['instant']
    }
  })
  return (
    <div
      className="yl-seg yl-seg--small"
      // More than fit beside a label in a narrow row: they may wrap there (desktop.css).
      data-many={options.length > 4 || undefined}
      data-four={options.length === 4 || undefined}
      ref={row}
      role="radiogroup"
      aria-label={label}
    >
      <span className="yl-seg__pill" ref={pill} aria-hidden />
      {options.map((one) => (
        <button
          key={one.id}
          type="button"
          className="yl-seg__tab"
          data-id={one.id}
          role="radio"
          aria-checked={value === one.id}
          disabled={one.disabled}
          onClick={() => onChange(one.id)}
        >
          {one.label}
          {one.count !== undefined && (
            <span className="yl-seg__count">{one.count.toLocaleString('en-US')}</span>
          )}
        </button>
      ))}
    </div>
  )
}
