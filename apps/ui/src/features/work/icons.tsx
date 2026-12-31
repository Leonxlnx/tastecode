import { Cut, useMaskId } from '../../icons'

/** A workflow, drawn as the other icons are: solid, one box that leads to two, and the lines
    between them cut out of nothing. */
export function WorkflowIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="M6 8h1.4M9.8 3.9H9.4a2 2 0 0 0-2 2v4.2a2 2 0 0 0 2 2h.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <rect x="1.2" y="5.6" width="5" height="4.8" rx="1.7" />
      <rect x="9.6" y="1.5" width="5.2" height="4.8" rx="1.7" />
      <rect x="9.6" y="9.7" width="5.2" height="4.8" rx="1.7" />
    </svg>
  )
}

/** Something that is watched: an eye, its pupil cut out. */
export function WatchIcon({ size = 16 }: { size?: number }) {
  const cut = useMaskId('watch')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="8" cy="8" r="2.5" fill="#000" />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M8 2.9c3.2 0 5.6 2 6.7 4.3.25.5.25 1.1 0 1.6-1.1 2.300-3.500 4.300-6.700 4.300S2.400 11.100 1.300 8.800a1.800 1.800 0 0 1 0-1.600C2.400 4.900 4.800 2.900 8 2.900Z"
      />
    </svg>
  )
}
