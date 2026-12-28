/**
 * The icons of Settings' pages (Settings.tsx): a tile in its colour, a little lighter at its top than
 * at its foot and with a rim all round it, and on it one solid white shape. Plain flat tiles were
 * "boring"; a gloss along the top and pictures in two tones were turned down before. Nothing moves.
 * The tiles keep their colour in the dark; GitHub's turns with it, as GitHub's own mark does.
 */
import type { ReactNode } from 'react'
import { useMaskId } from '../icons'
import type { SettingsSection } from '../Settings'
import '../styles/features/settings-icons.css'

/** A square with corners that begin early, drawn on 24. */
const TILE =
  'M0 12C0 6.45 0 3.98 1.43 2.33 3.15.15 5.7 0 12 0s8.85.15 10.58 2.33C24 3.98 24 6.45 24 12s0 8.02-1.42 9.67C20.85 23.85 18.3 24 12 24s-8.85-.15-10.57-2.33C0 20.02 0 17.55 0 12'

/** The logo's left brace (features/home/BracesFace.tsx); the right one is its mirror. */
const BRACE =
  'M392.19 253.44H496.64V357.89H434.18L467.97 482.3 430.08 512 467.97 541.7 434.18 666.11H496.64V770.56H392.19L310.27 676.35 344.06 547.33H300.03V476.67H344.06L310.27 347.65Z'

type Picture = {
  tile: string
  shape: ReactNode
  /** What is taken out of the shape. */
  cut?: ReactNode
}

const PICTURES: Record<SettingsSection, Picture> = {
  general: {
    tile: '#6c6c78',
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
    tile: '#a34fd4',
    cut: <path d="M12 6.7a5.3 5.3 0 0 0 0 10.6Z" />,
    shape: <circle cx="12" cy="12" r="7.2" />,
  },
  agents: {
    tile: '#2f74ec',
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
  models: {
    tile: '#0d92a6',
    shape: (
      <g className="f-pi__soft">
        <path d="m12 5.3 5.7 2.9L12 11.1 6.3 8.2Z" />
        <path d="m5.4 10.3 5.6 2.9v5.5l-5.6-2.9Z" />
        <path d="M18.6 10.3 13 13.2v5.5l5.6-2.9Z" />
      </g>
    ),
  },
  usage: {
    tile: '#1f9d57',
    shape: (
      <>
        <rect x="5.2" y="12.6" width="3.6" height="6" rx="1.2" />
        <rect x="10.2" y="9" width="3.6" height="9.6" rx="1.2" />
        <rect x="15.2" y="5.4" width="3.6" height="13.2" rx="1.2" />
      </>
    ),
  },
  connections: {
    tile: '#e8761a',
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
    tile: '#dc3f8d',
    shape: (
      <g className="f-pi__soft">
        <path d="M11 7.9C9.6 6.9 7.7 6.5 5.4 6.5v9.6c2.3 0 4.2.4 5.6 1.4Z" />
        <path d="M13 7.9c1.4-1 3.3-1.4 5.6-1.4v9.6c-2.3 0-4.2.4-5.6 1.4Z" />
      </g>
    ),
  },
  schedules: {
    tile: '#e2453f',
    cut: <path className="f-pi__line" d="M12 8.2V12l2.7 1.7" />,
    shape: <circle cx="12" cy="12" r="7.2" />,
  },
  github: {
    tile: 'light-dark(#25252a, #f2f2f4)',
    shape: (
      <path
        className="f-pi__turned"
        transform="translate(4.4 4.5) scale(.95)"
        d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"
      />
    ),
  },
  browser: {
    tile: '#1d8fe0',
    cut: (
      <g className="f-pi__line f-pi__line--thin">
        <ellipse cx="12" cy="12" rx="3.1" ry="7.6" />
        <path d="M4 12h16" />
      </g>
    ),
    shape: <circle cx="12" cy="12" r="7.2" />,
  },
  phone: {
    tile: '#1f9d57',
    cut: <rect x="10.2" y="16.4" width="3.6" height="1.3" rx=".65" />,
    shape: <rect x="7.4" y="4.2" width="9.2" height="15.6" rx="2.6" />,
  },
  devices: {
    tile: '#5560e0',
    shape: (
      <>
        <rect x="5.8" y="5.8" width="12.4" height="8.8" rx="2" />
        <rect x="3.9" y="16" width="16.2" height="2.4" rx="1.2" />
      </>
    ),
  },
  import: {
    tile: '#0d92a6',
    shape: (
      <g className="f-pi__line">
        <path d="M12 5.2v7.4M8.9 9.8l3.1 3.1 3.1-3.1" />
        <path d="M5.9 14.1v1.8a2.4 2.4 0 0 0 2.4 2.4h7.4a2.4 2.4 0 0 0 2.4-2.4v-1.8" />
      </g>
    ),
  },
  shortcuts: {
    tile: '#6c6c78',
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
    tile: '#7754ea',
    shape: (
      <>
        <path transform="translate(5.5 5.2) scale(.0263) translate(-300 -253)" d={BRACE} />
        <path transform="translate(18.5 5.2) scale(-.0263 .0263) translate(-300 -253)" d={BRACE} />
      </>
    ),
  },
}

export function PageIcon({ of, size = 24 }: { of: SettingsSection; size?: number }) {
  const id = useMaskId('page')
  const ground = `${id}-ground`
  const { tile, shape, cut } = PICTURES[of]
  return (
    <svg className="f-pi" data-page={of} width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <linearGradient id={ground} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" style={{ stopColor: `color-mix(in oklab, ${tile} 80%, #fff)` }} />
        <stop offset="1" style={{ stopColor: `color-mix(in oklab, ${tile} 88%, #000)` }} />
      </linearGradient>
      <path d={TILE} fill={`url(#${ground})`} />
      <path className="f-pi__rim" d={TILE} transform="translate(0.5 0.5) scale(0.9583)" />
      {cut && (
        <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
          <rect width="24" height="24" fill="#fff" />
          <g className="f-pi__cut">{cut}</g>
        </mask>
      )}
      <g className="f-pi__shape" mask={cut ? `url(#${id})` : undefined}>
        {shape}
      </g>
    </svg>
  )
}
