import { useId } from 'react'

/** Context: a page of notes, its lines cut out. */
export function ContextIcon({ size = 16 }: { size?: number }) {
  const cut = `f-context-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <mask id={cut} maskUnits="userSpaceOnUse" x="-4" y="-4" width="24" height="24">
          <rect x="-4" y="-4" width="24" height="24" fill="#fff" />
          <path
            d="M5.2 5.4h5.6M5.2 8.2h5.6M5.2 11h3"
            fill="none"
            stroke="#000"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </mask>
      </defs>
      <rect x="2" y="1.5" width="12" height="13" rx="2.75" mask={`url(#${cut})`} />
    </svg>
  )
}
