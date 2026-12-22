import type { ReactNode } from 'react'

type SegmentsProps = {
  label: string
  value: string
  options: { id: string; label: string }[]
  onChange: (id: string) => void
}

/** The pieces of Settings.tsx these pages use, without the page they come from. */
export const settings = {
  Heading: ({ title, children }: { title: string; children?: ReactNode }) => (
    <div data-heading={title}>{children}</div>
  ),
  Segments: ({ label, value, options, onChange }: SegmentsProps) => (
    <div role="radiogroup" aria-label={label}>
      {options.map((one) => (
        <button
          key={one.id}
          role="radio"
          aria-checked={value === one.id}
          onClick={() => onChange(one.id)}
        >
          {one.label}
        </button>
      ))}
    </div>
  ),
}
