/** How it looks, and when agents call: each the app's own setting. */
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { QuestionIcon } from '../../icons'
import { PRODUCT_NAME } from '../../product'
import { setThemeChoice, useThemeChoice, type ThemeChoice } from '../../theme'
import { setTint, TINTS, useTint, wornBy } from '../agentset/tint'
import { notifyLevel, setNotifyLevel, type NotifyLevel } from '../notify/choices'
import { testNotification, type SentNote } from '../notify/system'
import { BellIcon } from '../sidebar/icons'
import { Rows, type Row } from './Rows'
import { onward, type StepMoves, type StepView } from './view'
import '../../styles/features/models.css'

/* ---------- Look ---------- */

const Sign = ({ children }: { children: ReactNode }) => (
  <svg className="nd-icon" width={16} height={16} viewBox="0 0 16 16" aria-hidden>
    {children}
  </svg>
)
const RAYS = [0, 45, 90, 135, 180, 225, 270, 315]
const THEMES: readonly (Row & { id: ThemeChoice })[] = [
  {
    id: 'light',
    label: 'Light',
    icon: (
      <Sign>
        <circle cx="8" cy="8" r="3.4" />
        {RAYS.map((turn) => (
          <rect
            key={turn}
            x="7.2"
            y="0.9"
            width="1.6"
            height="2.4"
            rx="0.8"
            transform={`rotate(${turn} 8 8)`}
          />
        ))}
      </Sign>
    ),
  },
  {
    id: 'dark',
    label: 'Dark',
    icon: (
      <Sign>
        <path d="M6.6 1.7a.7.7 0 0 1 .83.96 5.2 5.2 0 0 0 6.9 6.9.7.7 0 0 1 .95.84A7 7 0 1 1 6.6 1.7Z" />
      </Sign>
    ),
  },
  {
    id: 'system',
    label: 'Same as my computer',
    icon: (
      <Sign>
        <path
          fillRule="evenodd"
          d="M8 1.2a6.8 6.8 0 1 1 0 13.6A6.8 6.8 0 0 1 8 1.2Zm0 1.7v10.2A5.1 5.1 0 0 0 8 2.9Z"
        />
      </Sign>
    ),
  },
]

function Theme() {
  const choice = useThemeChoice()
  return (
    <Rows
      label="Light or dark"
      rows={THEMES}
      value={choice}
      onPick={(id) => setThemeChoice(id as ThemeChoice)}
    />
  )
}

/** The colors of the app: Send and the braces wear the one that is picked at once. */
function Tints() {
  const tint = useTint()
  const at = TINTS.findIndex((one) => one.id === tint)
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    if (!by) return
    e.preventDefault()
    const to = (at + by + TINTS.length) % TINTS.length
    setTint(TINTS[to]!.id)
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus()
  }
  return (
    <div
      className="f-tints"
      role="radiogroup"
      aria-labelledby="f-onboard-color"
      onKeyDown={onKeyDown}
    >
      {TINTS.map((one) => (
        <button
          key={one.id}
          type="button"
          role="radio"
          className="f-tints__one"
          data-tint={one.id === 'each' ? undefined : wornBy(undefined, one.id)}
          data-each={one.id === 'each' || undefined}
          aria-checked={one.id === tint}
          aria-label={one.label}
          title={one.label}
          tabIndex={one.id === tint ? 0 : -1}
          onClick={() => setTint(one.id)}
        />
      ))}
    </div>
  )
}

export function useLookStep(moves: StepMoves): StepView {
  return {
    word: 'Look',
    asks: `How should ${PRODUCT_NAME} look?`,
    body: (
      <>
        <Theme />
        <div className="yl-dd__sep f-onboard__sep" />
        <div className="yl-dd__item f-onboard__row f-onboard__color">
          <span className="yl-dd__icon">
            <Sign>
              <path d="M8 1.3a.8.8 0 0 1 .6.27c1.9 2.16 4.3 5 4.3 7.9a4.9 4.9 0 0 1-9.8 0c0-2.9 2.4-5.74 4.3-7.9A.8.8 0 0 1 8 1.3Z" />
            </Sign>
          </span>
          <span className="yl-dd__label" id="f-onboard-color">
            Color
          </span>
          <Tints />
        </div>
      </>
    ),
    go: onward(moves),
  }
}

/* ---------- Notifications ---------- */

const LEVELS: readonly (Row & { id: NotifyLevel })[] = [
  {
    id: 'all',
    label: 'Every time',
    detail: 'When it finishes, needs you or stops',
    icon: <BellIcon />,
  },
  {
    id: 'needs-you',
    label: 'Only when it needs you',
    detail: 'A question, or a step to allow',
    icon: <QuestionIcon />,
  },
  { id: 'off', label: 'Never', icon: <BellIcon off /> },
]

/** Why nothing was seen of the one it just sent. */
const missing = ({ sent, state }: SentNote) =>
  state === 'quiet'
    ? 'Do not disturb is on, so they stay quiet'
    : !sent || state === 'app-off' || state === 'all-off'
      ? 'Turned off in your system settings'
      : null

export function useNotifyStep(moves: StepMoves): StepView {
  const [level, setLevel] = useState(notifyLevel)
  const [tried, setTried] = useState<SentNote | null>(null)
  const why = tried && missing(tried)
  return {
    word: 'Notifications',
    asks: `When should ${PRODUCT_NAME} notify you?`,
    body: (
      <Rows
        label="Notifications"
        rows={
          why
            ? LEVELS.map((one) =>
                one.id === level && level !== 'off' ? { ...one, detail: why } : one,
              )
            : LEVELS
        }
        value={level}
        onPick={(id) => {
          const picked = id as NotifyLevel
          setLevel(picked)
          setNotifyLevel(picked)
          // Asked for now, while it is clear why.
          if (picked !== 'off' && !tried) void testNotification().then(setTried)
        }}
      />
    ),
    go: onward(moves),
  }
}
