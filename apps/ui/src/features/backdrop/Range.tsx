/**
 * A continuous value as a slider, for the background card and the theme editor. A small mark shows
 * where it stood at first; a double click takes it back there.
 */
import type { CSSProperties } from 'react'

export type RangeValue = { value: number; min: number; max: number; step: number }

/** What a value reads as: a count as itself, any other as its share of the way. */
export const inWords = ({ value, min, max, step }: RangeValue) =>
  Number.isInteger(step) && max !== 100
    ? `${Math.round(value)}`
    : `${Math.round(((value - min) / (max - min)) * 100)} %`

export function Range({
  label,
  value,
  min,
  max,
  step,
  first,
  said,
  onChange,
}: RangeValue & {
  label: string
  /** Where it stands until someone moves it. */
  first?: number | undefined
  /** What the value reads as, where it is no share of the way. */
  said?: string | undefined
  onChange: (value: number) => void
}) {
  const share = (one: number) => (one - min) / (max - min)
  return (
    <span
      className="yl-range"
      style={
        {
          '--yl-slide': share(value),
          ...(first === undefined ? {} : { '--yl-first': share(first) }),
        } as CSSProperties
      }
    >
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={said ?? inWords({ value, min, max, step })}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
        onDoubleClick={() => first !== undefined && first !== value && onChange(first)}
      />
      {first !== undefined && first !== value && <i aria-hidden />}
    </span>
  )
}
