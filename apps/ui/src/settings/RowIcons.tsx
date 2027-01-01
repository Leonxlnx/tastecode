/**
 * Icons for Settings' rows that the app had none for, or only in thin lines: every row's icon is a
 * solid shape on 16, with what belongs into it cut out, so that a page's icons weigh the same.
 */
import type { ReactNode } from 'react'
import { useMaskId } from '../icons'

function Solid({ cut, children }: { cut?: ReactNode; children: ReactNode }) {
  const id = useMaskId('row')
  return (
    <svg className="nd-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      {cut && (
        <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16">
          <rect width="16" height="16" fill="#fff" />
          <g
            fill="none"
            stroke="#000"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {cut}
          </g>
        </mask>
      )}
      <g mask={cut ? `url(#${id})` : undefined}>{children}</g>
    </svg>
  )
}

const Disc = () => <circle cx="8" cy="8" r="6.8" />
const Plate = () => <rect x="1.6" y="1.6" width="12.8" height="12.8" rx="3.6" />

export const BellIcon = () => (
  <Solid>
    <path d="M8 1.2a4.7 4.7 0 0 1 4.7 4.7c0 2.1.4 3.2 1.2 4.1.6.8.1 1.9-.9 1.9H3c-1 0-1.5-1.1-.9-1.9.8-.9 1.2-2 1.2-4.1A4.7 4.7 0 0 1 8 1.2Z" />
    <path d="M5.8 13h4.4a2.3 2.3 0 0 1-4.4 0Z" />
  </Solid>
)

/** It rings for nobody: the bell with a stroke through it. */
export const BellOffIcon = () => (
  <Solid cut={<path d="M1.2 2.9 13.9 15.6" strokeWidth="1.7" />}>
    <path d="M8 1.2a4.7 4.7 0 0 1 4.7 4.7c0 2.1.4 3.2 1.2 4.1.6.8.1 1.9-.9 1.9H3c-1 0-1.5-1.1-.9-1.9.8-.9 1.2-2 1.2-4.1A4.7 4.7 0 0 1 8 1.2Z" />
    <path d="M5.8 13h4.4a2.3 2.3 0 0 1-4.4 0Z" />
    <path
      d="M2.3 1.8 14.2 13.7"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </Solid>
)

export const DoneIcon = () => (
  <Solid cut={<path d="m5.2 8.3 2 2 3.7-4.4" />}>
    <Disc />
  </Solid>
)

export const AsksIcon = () => (
  <Solid cut={<path d="M6.2 6.3a1.85 1.85 0 1 1 2.6 1.7c-.5.25-.8.6-.8 1.1M8 11.3h.01" />}>
    <Disc />
  </Solid>
)

export const ErrorIcon = () => (
  <Solid cut={<path d="M8 4.7v3.9M8 11.2h.01" />}>
    <Disc />
  </Solid>
)

/** A model: the solid the Models page has. */
export const ModelIcon = () => (
  <Solid>
    <g stroke="currentColor" strokeWidth=".9" strokeLinejoin="round">
      <path d="M8 1.7 13.5 4.5 8 7.3 2.5 4.5Z" />
      <path d="M1.9 6.5 7.2 9.2v5.2L1.9 11.7Z" />
      <path d="M14.1 6.5 8.8 9.2v5.2l5.3-2.7Z" />
    </g>
  </Solid>
)

/** How far something is turned up. */
export const EffortIcon = () => (
  <Solid cut={<path d="M4.7 10.3a4 4 0 1 1 6.6 0M8 8.6l1.7-2.2" strokeWidth="1.4" />}>
    <Disc />
  </Solid>
)

/** A sound: a loudspeaker and what comes out of it. */
export const SoundIcon = () => (
  <Solid>
    <path d="M8.6 2.6v10.8c0 .8-.9 1.2-1.5.7L4.3 11.7H2.6a1.4 1.4 0 0 1-1.4-1.4V5.7c0-.8.6-1.4 1.4-1.4h1.7L7.1 1.9c.6-.5 1.5-.1 1.5.7Z" />
    <path
      d="M10.9 5.7a3.4 3.4 0 0 1 0 4.6M12.9 3.8a6.2 6.2 0 0 1 0 8.4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </Solid>
)

/** Sends one now. */
export const TryIcon = () => (
  <Solid cut={<path d="M6.7 5.6v4.8L10.6 8Z" fill="#000" strokeWidth="1" />}>
    <Disc />
  </Solid>
)

export const BulletsIcon = () => (
  <Solid cut={<path d="M4.9 5.9h.01M4.9 10.1h.01M7.6 5.9h3.7M7.6 10.1h3.7" />}>
    <Plate />
  </Solid>
)

export const ArchiveBoxIcon = () => (
  <Solid cut={<path d="M6.6 9.4h2.8" />}>
    <rect x="1.4" y="1.9" width="13.2" height="3.7" rx="1.3" />
    <path d="M2.3 6.7h11.4v4.7a2.6 2.6 0 0 1-2.6 2.6H4.9a2.6 2.6 0 0 1-2.6-2.6Z" />
  </Solid>
)

/** A tab, its close button on one of its sides. */
export const TabSideIcon = ({ side }: { side: 'left' | 'right' }) => (
  <Solid
    cut={
      <path
        d="m3.9 6.8 2.4 2.4m0-2.4L3.9 9.2"
        transform={side === 'left' ? undefined : 'translate(16 0) scale(-1 1)'}
        strokeWidth="1.4"
      />
    }
  >
    <rect x="1" y="3" width="14" height="10" rx="3" />
  </Solid>
)

/** Once more. */
export const AgainIcon = () => (
  <Solid cut={<path d="M10.9 8.2a2.95 2.95 0 1 1-.9-2.2M10.8 4.5v1.8H9" strokeWidth="1.4" />}>
    <Disc />
  </Solid>
)

/** Something newer than what is here. */
export const NewerIcon = () => (
  <Solid cut={<path d="M8 11V5.4M5.6 7.6 8 5.2l2.4 2.4" />}>
    <Disc />
  </Solid>
)

export const ClockIcon = () => (
  <Solid cut={<path d="M8 4.8V8l2.2 1.4" />}>
    <Disc />
  </Solid>
)

/** What a release brought. */
export const NewsIcon = () => (
  <Solid cut={<path d="M5 5.5h6M5 8.1h6M5 10.7h3.2" strokeWidth="1.4" />}>
    <Plate />
  </Solid>
)

export const DropIcon = () => (
  <Solid>
    <path d="M8 1.2c2.8 2.8 4.8 5.2 4.8 8a4.8 4.8 0 0 1-9.6 0c0-2.8 2-5.2 4.8-8Z" />
  </Solid>
)

/** Something on its way. */
export const MotionIcon = () => (
  <Solid cut={<path d="M5 5.6 7.4 8 5 10.4M8.8 5.6 11.2 8l-2.4 2.4" />}>
    <Disc />
  </Solid>
)

/** Work passed on. */
export const HandOnIcon = () => (
  <Solid cut={<path d="M4.8 8h6M8.4 5.5 10.9 8l-2.5 2.5" />}>
    <Disc />
  </Solid>
)

/** The size of the words. */
export const LettersIcon = () => (
  <Solid cut={<path d="M5 11.2 8 4.6l3 6.6M6.1 9.1h3.8" strokeWidth="1.4" />}>
    <Plate />
  </Solid>
)

export const HandsetIcon = () => (
  <Solid cut={<path d="M7 11.9h2" />}>
    <rect x="3.6" y="1.2" width="8.8" height="13.6" rx="2.4" />
  </Solid>
)

/** A computer: its screen on its foot. */
export const DeviceIcon = () => (
  <Solid cut={<path d="M1.2 12.1h13.6" strokeWidth="1.2" />}>
    <path d="M3.4 2h9.2c1.2 0 2.2 1 2.2 2.2v6.2c0 1.2-1 2.2-2.2 2.2H9.5l.3 1.2h.9a.6.6 0 0 1 0 1.2H5.3a.6.6 0 0 1 0-1.2h.9l.3-1.2H3.4a2.2 2.2 0 0 1-2.2-2.2V4.2C1.2 3 2.2 2 3.4 2Z" />
  </Solid>
)

/** One address: a pin on a map. */
export const PinIcon = () => (
  <Solid cut={<path d="M8 6.6h.01" strokeWidth="3.6" />}>
    <path d="M8 1.2a5.4 5.4 0 0 1 5.4 5.4c0 3.6-3.5 6.9-4.8 8a.9.9 0 0 1-1.2 0c-1.3-1.1-4.8-4.4-4.8-8A5.4 5.4 0 0 1 8 1.2Z" />
  </Solid>
)

/** At home: the house, its door cut out. */
export const HouseIcon = () => (
  <Solid cut={<path d="M8 14v-3.4" strokeWidth="2.4" strokeLinecap="butt" />}>
    <path d="M7 1.9a1.6 1.6 0 0 1 2 0l4.6 3.7c.4.3.6.8.6 1.3v5.3a2 2 0 0 1-2 2H3.8a2 2 0 0 1-2-2V6.9c0-.5.2-1 .6-1.3L7 1.9Z" />
  </Solid>
)

/** What stands over New chat: its large words. */
export const HeadlineIcon = () => (
  <Solid cut={<path d="M4.8 5.6V5h6.4v.6M8 5v6M6.7 11h2.6" strokeWidth="1.4" />}>
    <Plate />
  </Solid>
)

/** Chats that come over from elsewhere. */
export const BringIcon = () => (
  <Solid cut={<path d="M8 4.7v5M5.8 7.7 8 9.9l2.2-2.2M5.2 11.6h5.6" strokeWidth="1.4" />}>
    <Plate />
  </Solid>
)

/** A theme: its colours side by side. */
export const ThemeIcon = () => (
  <Solid cut={<path d="M8 2v12M2 8h12" strokeWidth="1.3" />}>
    <Plate />
  </Solid>
)

/** Code: its two brackets. */
export const CodeIcon = () => (
  <Solid cut={<path d="M6.2 5.4 3.9 8l2.3 2.6M9.8 5.4 12.1 8l-2.3 2.6" strokeWidth="1.4" />}>
    <Plate />
  </Solid>
)

/** A picture: a hill and the sun over it. */
export const PictureRowIcon = () => (
  <Solid
    cut={
      <>
        <path d="M3.4 11.6 6.6 7.8l2.3 2.6 1.4-1.5 2.3 2.7" strokeWidth="1.4" />
        <circle cx="10.6" cy="5.3" r="1.2" fill="#000" stroke="none" />
      </>
    }
  >
    <Plate />
  </Solid>
)

/** Where a picture lies: the window, its sidebar and its page. */
export const WhereIcon = () => (
  <Solid cut={<path d="M6.2 4.4v7.2" strokeWidth="1.4" />}>
    <rect x="1.2" y="2.4" width="13.6" height="11.2" rx="3" />
  </Solid>
)

/** Something laid over something, half of it. */
export const DimIcon = () => (
  <Solid cut={<path d="M4.6 11.4 11.4 4.6M7.8 12 12 7.8M4 8.2 8.2 4" strokeWidth="1.2" />}>
    <Disc />
  </Solid>
)

/** Edges that run out. */
export const BlurIcon = () => (
  <Solid>
    <circle cx="8" cy="8" r="2.6" />
    {[0, 60, 120, 180, 240, 300].map((angle) => (
      <circle key={angle} cx="8" cy="3" r="1.15" transform={`rotate(${angle} 8 8)`} />
    ))}
    {[30, 90, 150, 210, 270, 330].map((angle) => (
      <circle key={angle} cx="8" cy="1.4" r=".7" transform={`rotate(${angle} 8 8)`} />
    ))}
  </Solid>
)

/** The part of a picture that is in view. */
export const FrameIcon = () => (
  <Solid
    cut={
      <path
        d="M4.6 6.7V5.6a1 1 0 0 1 1-1h1.1M9.3 4.6h1.1a1 1 0 0 1 1 1v1.1M11.4 9.3v1.1a1 1 0 0 1-1 1H9.3M6.7 11.4H5.6a1 1 0 0 1-1-1V9.3"
        strokeWidth="1.3"
      />
    }
  >
    <Plate />
  </Solid>
)

/** A pane of glass: a window the light falls on. */
export const GlassIcon = () => (
  <Solid cut={<path d="M4.5 8.1 8.1 4.5M4.5 11.5l7-7" strokeWidth="1.3" />}>
    <Plate />
  </Solid>
)
