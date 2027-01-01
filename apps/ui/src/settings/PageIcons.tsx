/**
 * The icons of Settings' pages (Settings.tsx): one solid shape each, in the tone of the words beside it,
 * as the app's own icons are: no colour, no tile, no gloss. They are drawn on 18 at the size they are
 * shown, all about as heavy, with what belongs into them cut out in one width. Nothing moves.
 */
import type { ReactNode } from 'react'
import { MemoryShape } from '../features/memories/MemoryIcon'
import { useMaskId } from '../icons'
import type { SettingsSection } from '../Settings'
import '../styles/features/settings-icons.css'

/** The logo's left brace (features/home/BracesFace.tsx); the right one is its mirror. */
const BRACE =
  'M392.19 253.44H496.64V357.89H434.18L467.97 482.3 430.08 512 467.97 541.7 434.18 666.11H496.64V770.56H392.19L310.27 676.35 344.06 547.33H300.03V476.67H344.06L310.27 347.65Z'

type Picture = {
  shape: ReactNode
  /** What is taken out of the shape. */
  cut?: ReactNode
}

const PICTURES: Record<SettingsSection, Picture> = {
  general: {
    cut: <circle cx="12" cy="12" r="2.5" />,
    shape: (
      <>
        <circle cx="12" cy="12" r="5.6" />
        {[0, 60, 120, 180, 240, 300].map((angle) => (
          <rect
            key={angle}
            x="10.3"
            y="4.4"
            width="3.4"
            height="4"
            rx="1.1"
            transform={`rotate(${angle} 12 12)`}
          />
        ))}
      </>
    ),
  },
  appearance: {
    cut: <path d="M12 6.7a5.3 5.3 0 0 0 0 10.6Z" />,
    shape: <circle cx="12" cy="12" r="7.2" />,
  },
  accounts: {
    shape: (
      <>
        <circle cx="12" cy="8.5" r="3.6" />
        <path d="M5.2 17.6c.5-3 3.2-4.4 6.8-4.4s6.3 1.4 6.8 4.4c.1.9-.5 1.4-1.3 1.4h-11c-.8 0-1.4-.5-1.3-1.4Z" />
      </>
    ),
  },
  agents: {
    cut: (
      <>
        <rect x="8.5" y="11" width="2.2" height="4" rx="1.1" />
        <rect x="13.3" y="11" width="2.2" height="4" rx="1.1" />
      </>
    ),
    shape: (
      <>
        <circle cx="12" cy="5.4" r="1.6" />
        <rect x="11.2" y="5.4" width="1.6" height="3" />
        <rect x="4.9" y="7.8" width="14.2" height="10.6" rx="4" />
      </>
    ),
  },
  memory: { shape: <MemoryShape /> },
  models: {
    shape: (
      <g className="f-pi__soft">
        <path d="m12 5.3 5.7 2.9L12 11.1 6.3 8.2Z" />
        <path d="m5.4 10.3 5.6 2.9v5.5l-5.6-2.9Z" />
        <path d="M18.6 10.3 13 13.2v5.5l5.6-2.9Z" />
      </g>
    ),
  },
  usage: {
    shape: (
      <>
        <rect x="5.2" y="12.6" width="3.6" height="6" rx="1.2" />
        <rect x="10.2" y="9" width="3.6" height="9.6" rx="1.2" />
        <rect x="15.2" y="5.4" width="3.6" height="13.2" rx="1.2" />
      </>
    ),
  },
  connections: {
    shape: (
      <>
        <rect x="8" y="4.6" width="2.2" height="5" rx="1.1" />
        <rect x="13.8" y="4.6" width="2.2" height="5" rx="1.1" />
        <path
          className="f-pi__soft"
          d="M6.8 9.2h10.4v2.1a5.2 5.2 0 0 1-4.1 5.1v2.3h-2.2v-2.3a5.2 5.2 0 0 1-4.1-5.1Z"
        />
      </>
    ),
  },
  skills: {
    shape: (
      <g className="f-pi__soft">
        <path d="M11 7.9C9.6 6.9 7.7 6.5 5.4 6.5v9.6c2.3 0 4.2.4 5.6 1.4Z" />
        <path d="M13 7.9c1.4-1 3.3-1.4 5.6-1.4v9.6c-2.3 0-4.2.4-5.6 1.4Z" />
      </g>
    ),
  },
  schedules: {
    cut: <path className="f-pi__line" d="M12 8.2V12l2.7 1.7" />,
    shape: <circle cx="12" cy="12" r="7.2" />,
  },
  github: {
    shape: (
      <path
        transform="translate(4.4 4.5) scale(.95)"
        d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"
      />
    ),
  },
  browser: {
    cut: (
      <g className="f-pi__line">
        <ellipse cx="12" cy="12" rx="3.1" ry="7.6" />
        <path d="M4 12h16" />
      </g>
    ),
    shape: <circle cx="12" cy="12" r="7.2" />,
  },
  phone: {
    cut: <rect x="10.2" y="16.4" width="3.6" height="1.3" rx=".65" />,
    shape: <rect x="7.4" y="4.2" width="9.2" height="15.6" rx="2.6" />,
  },
  devices: {
    shape: (
      <>
        <rect x="5.8" y="5.8" width="12.4" height="8.8" rx="2" />
        <rect x="3.9" y="16" width="16.2" height="2.4" rx="1.2" />
      </>
    ),
  },
  import: {
    cut: (
      <g className="f-pi__line">
        <path d="M12 8v5M9.4 10.9l2.6 2.6 2.6-2.6M8.7 16.2h6.6" />
      </g>
    ),
    shape: <rect x="4.8" y="4.8" width="14.4" height="14.4" rx="4" />,
  },
  shortcuts: {
    cut: (
      <>
        {[8, 10.67, 13.33, 16].map((x) => (
          <circle key={x} cx={x} cy="10.2" r="1" />
        ))}
        <rect x="8.4" y="13" width="7.2" height="1.8" rx=".9" />
      </>
    ),
    shape: <rect x="4.2" y="6.8" width="15.6" height="10.4" rx="2.8" />,
  },
  about: {
    shape: (
      <>
        <path transform="translate(5.5 5.2) scale(.0263) translate(-300 -253)" d={BRACE} />
        <path transform="translate(18.5 5.2) scale(-.0263 .0263) translate(-300 -253)" d={BRACE} />
      </>
    ),
  },
}

export function PageIcon({ of, size = 18 }: { of: SettingsSection; size?: number }) {
  const id = useMaskId('page')
  const { shape, cut } = PICTURES[of]
  return (
    <svg className="f-pi" data-page={of} width={size} height={size} viewBox="3 3 18 18" aria-hidden>
      {cut && (
        <mask id={id} maskUnits="userSpaceOnUse" x="3" y="3" width="18" height="18">
          <rect x="3" y="3" width="18" height="18" fill="#fff" />
          <g className="f-pi__cut">{cut}</g>
        </mask>
      )}
      <g className="f-pi__shape" mask={cut ? `url(#${id})` : undefined}>
        {shape}
      </g>
    </svg>
  )
}
