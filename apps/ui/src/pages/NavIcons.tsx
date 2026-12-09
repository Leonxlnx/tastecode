import { IconFolderOpenFilled } from '@tabler/icons-react'
import { useId } from 'react'
import { DEFAULT_PROJECT_ICON, PROJECT_ICONS } from './project-icons'

export function FolderOpenIcon({ size = 16 }: { size?: number }) {
  return <IconFolderOpenFilled className="nd-icon" size={size} aria-hidden />
}

export function CloneIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="4.75" cy="3.5" r="2" />
      <circle cx="4.75" cy="12.5" r="2" />
      <circle cx="11.25" cy="4.75" r="2" />
      <path
        d="M4.75 5.5v5M11.25 6.75c0 2.6-2.1 3.55-4.9 3.95"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function CloseIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="m4.75 4.75 6.5 6.5m0-6.5-6.5 6.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function ProjectIcon({
  id,
  size = 16,
  className = '',
}: {
  id?: string
  size?: number
  className?: string
}) {
  const entry = PROJECT_ICONS.find((icon) => icon.id === id)
  if (!entry || entry.id === DEFAULT_PROJECT_ICON)
    return <FolderIcon size={size} className={className} />
  return <entry.Icon size={size} className={`nd-icon ${className}`} aria-hidden />
}

function useMaskId(name: string) {
  return `nd-${name}-${useId().replace(/:/g, '')}`
}

export function NewProjectIcon({ size = 16 }: { size?: number }) {
  const mask = useMaskId('new-project')
  return (
    <svg
      className="nd-icon nd-icon--new-project"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <defs>
        <mask id={mask} maskUnits="userSpaceOnUse" x="-4" y="-4" width="24" height="24">
          <rect x="-4" y="-4" width="24" height="24" fill="#fff" />
          <g className="nd-icon__cut">
            <rect x="5.4" y="7.9" width="5.2" height="1.6" rx="0.8" fill="#000" />
            <rect x="7.2" y="6.1" width="1.6" height="5.2" rx="0.8" fill="#000" />
          </g>
          <circle className="nd-folder__clearance" cx="13" cy="3" r="3.6" fill="#000" />
        </mask>
      </defs>
      <path
        className="nd-icon__front"
        mask={`url(#${mask})`}
        d="M1.5 4.25a2 2 0 0 1 2-2h2.59a1.5 1.5 0 0 1 1.06.44l.91.9h4.44a2 2 0 0 1 2 2v6.16a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2Z"
      />
      <g className="nd-folder__badge">
        <rect x="10.6" y="2.3" width="4.8" height="1.4" rx="0.7" />
        <rect x="12.3" y="0.6" width="1.4" height="4.8" rx="0.7" />
      </g>
    </svg>
  )
}

export function PullRequestIcon({ size = 16 }: { size?: number }) {
  const clip = useMaskId('pr-clip')
  const lines = useMaskId('pr-lines')
  return (
    <svg className="nd-icon nd-icon--pr" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <clipPath id={clip}>
          <path d="M-4-4H20V7.4H10.1L9.07 8.57 8.62 9.41H7.38L6.93 8.57 5.9 7.4H-4Z" />
        </clipPath>
        <mask id={lines} maskUnits="userSpaceOnUse" x="-4" y="-4" width="24" height="24">
          <rect x="-4" y="-4" width="24" height="24" fill="#fff" />
          <rect x="5.9" y="3.3" width="4.2" height="1.15" rx="0.575" fill="#000" />
        </mask>
      </defs>
      <g className="nd-inbox">
        <g clipPath={`url(#${clip})`}>
          <g className="nd-inbox__card">
            <rect mask={`url(#${lines})`} x="4.3" y="1.5" width="7.4" height="5.6" rx="1.3" />
          </g>
        </g>
        <rect x="1.5" y="4.6" width="1.6" height="5" rx="0.8" />
        <rect x="12.9" y="4.6" width="1.6" height="5" rx="0.8" />
        <path d="M1.5 8.5h3.55a1 1 0 0 1 .9.56l.45.9a1 1 0 0 0 .9.55h1.4a1 1 0 0 0 .9-.55l.45-.9a1 1 0 0 1 .9-.56H14.5v4a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2Z" />
      </g>
    </svg>
  )
}

export function ScanSearchIcon({ size = 16 }: { size?: number }) {
  const corner = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.35,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }
  return (
    <svg
      className="nd-hicon nd-hicon--search"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <g className="nd-frame">
        <path
          className="nd-frame__c nd-frame__c--tl"
          d="M1.4 4.8V3.8a2.4 2.4 0 0 1 2.4-2.4h1"
          {...corner}
        />
        <path
          className="nd-frame__c nd-frame__c--tr"
          d="M11.2 1.4h1a2.4 2.4 0 0 1 2.4 2.4v1"
          {...corner}
        />
        <path
          className="nd-frame__c nd-frame__c--br"
          d="M14.6 11.2v1a2.4 2.4 0 0 1-2.4 2.4h-1"
          {...corner}
        />
        <path
          className="nd-frame__c nd-frame__c--bl"
          d="M4.8 14.6h-1a2.4 2.4 0 0 1-2.4-2.4v-1"
          {...corner}
        />
      </g>
      <g className="nd-hicon__glass">
        <g className="nd-lens">
          <path
            fillRule="evenodd"
            d="M7.6 4.1a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Zm0 1.6a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8Z"
          />
          <path
            className="nd-lens__handle"
            d="M10.25 10.25 12.2 12.2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </g>
      </g>
    </svg>
  )
}

/* ---------- Chat list ---------- */

/** The sidebar's folder (MoveIcon, in MenuIcons, cuts an arrow out of it). */
export const FOLDER =
  'M1.5 4.25a2 2 0 0 1 2-2h2.59a1.5 1.5 0 0 1 1.06.44l.91.9h4.44a2 2 0 0 1 2 2v6.16a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2Z'

export function FolderIcon({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      className={`nd-icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <path d={FOLDER} />
    </svg>
  )
}

export function ChevronIcon({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      className={`nd-chevron ${className}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <path
        d="M4.75 6.4 8 9.6l3.25-3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function SortIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon nd-sort" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect
        className="nd-sort__bar nd-sort__bar--1"
        x="2"
        y="3.15"
        width="12"
        height="1.7"
        rx="0.85"
      />
      <rect
        className="nd-sort__bar nd-sort__bar--2"
        x="2"
        y="7.15"
        width="8.5"
        height="1.7"
        rx="0.85"
      />
      <rect
        className="nd-sort__bar nd-sort__bar--3"
        x="2"
        y="11.15"
        width="5"
        height="1.7"
        rx="0.85"
      />
    </svg>
  )
}

export function DotsIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon nd-dots" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle className="nd-dots__dot" cx="3.5" cy="8" r="1.45" />
      <circle className="nd-dots__dot" cx="8" cy="8" r="1.45" />
      <circle className="nd-dots__dot" cx="12.5" cy="8" r="1.45" />
    </svg>
  )
}

export function CheckIcon({ size = 14 }: { size?: number }) {
  return (
    <svg className="nd-check" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="m3.6 8.4 2.9 2.9 5.9-6.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Working: a faint ring with a short arc running round it. */
export function SpinnerIcon({ size = 12 }: { size?: number }) {
  return (
    <svg className="nd-spinner" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle
        className="nd-spinner__track"
        cx="8"
        cy="8"
        r="5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <circle
        cx="8"
        cy="8"
        r="5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray="9 40"
      />
    </svg>
  )
}

/**
 * Close sidebar: a solid rounded square with its bar cut out.
 * Hover: the bar slides to the left edge and a cut-out chevron slides into
 * the space it leaves, pointing left. Reverses on leave.
 */
export function CloseSidebarIcon({ size = 16 }: { size?: number }) {
  const mask = useMaskId('close-sidebar')
  return (
    <svg
      className="nd-hicon nd-hicon--panel"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <defs>
        <mask id={mask} maskUnits="userSpaceOnUse" x="-4" y="-4" width="24" height="24">
          <rect x="-4" y="-4" width="24" height="24" fill="#fff" />
          <rect
            className="nd-hicon__strip"
            x="9.6"
            y="4.5"
            width="1.7"
            height="7"
            rx="0.85"
            fill="#000"
          />
          <path
            className="nd-hicon__chevron"
            d="M11.4 5.6 9.4 8l2 2.4"
            fill="none"
            stroke="#000"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </mask>
      </defs>
      <rect mask={`url(#${mask})`} x="1.5" y="1.5" width="13" height="13" rx="3.6" />
    </svg>
  )
}
