/**
 * Settings › Appearance: the colors, the size of what is read, and what stands on New chat. Each row
 * changes the app behind it at once, so there is no picture of the app here. New chat has no background
 * of its own any more: neither the app's nor a theme's (the user, 27 December 2026).
 */
import { FACES, setFace, useFace, type FaceId } from '../features/home/face'
import { askHomeEdit } from '../features/home/askEdit'
import { ReadingSetting } from '../features/reading/ReadingSetting'
import { ThemePicker } from '../features/themes/ThemePicker'
import { TintChoice } from '../features/agentset/TintChoice'
import { PencilIcon } from '../icons'
import { WINDOWS } from '../system'
import { setThemeChoice, useThemeChoice, type ThemeChoice } from '../theme'
import { Tip } from '../Tip'
import { GoRow, Heading, PageTop, Pick, SettingRow } from './parts'
import { HeadlineIcon, LookIcon, MoonIcon, SunIcon } from './RowIcons'

const MAC = navigator.userAgent.includes('Mac')
const SYSTEM_NAME = MAC ? 'your Mac' : WINDOWS ? 'Windows' : 'your system'

const LOOKS: { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: `Same as ${SYSTEM_NAME}` },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
]

const LOOK_ICONS = { system: <LookIcon />, light: <SunIcon />, dark: <MoonIcon /> }

/** Light, dark, or whichever the system has. */
function LookRow() {
  const choice = useThemeChoice()
  const at = LOOKS.findIndex((one) => one.id === choice)
  return (
    <SettingRow
      icon={LOOK_ICONS[choice]}
      label="Light or dark"
      info={LOOKS.find((one) => one.id === choice)!.label}
    >
      <div
        className="f-set__looks"
        role="radiogroup"
        aria-label="Light or dark"
        onKeyDown={(e) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
          if (!step) return
          e.preventDefault()
          const next = (at + step + LOOKS.length) % LOOKS.length
          setThemeChoice(LOOKS[next]!.id)
          e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
        }}
      >
        {LOOKS.map((one) => (
          <button
            key={one.id}
            type="button"
            className="f-set__look"
            role="radio"
            aria-checked={choice === one.id}
            aria-label={one.label}
            tabIndex={choice === one.id ? 0 : -1}
            onClick={() => setThemeChoice(one.id)}
          >
            {LOOK_ICONS[one.id]}
            <Tip label={one.label} />
          </button>
        ))}
      </div>
    </SettingRow>
  )
}

/** What a headline can be changed in, by its kind. */
const EDITS: Partial<Record<FaceId, string>> = {
  clock: 'Size, color and what the clock shows',
  dots: 'Size, color and words',
  braces: 'Size, color and words',
  drawn: 'Another drawing, its size and color',
}

export function Appearance() {
  const { face } = useFace()
  const edits = EDITS[face]
  return (
    <>
      <PageTop title="Appearance" />
      <Heading title="Colors" />
      <div className="yl-set__sheet">
        <LookRow />
        <ThemePicker />
        <TintChoice />
      </div>
      <Heading title="Text" />
      <div className="yl-set__sheet">
        <ReadingSetting />
      </div>
      <Heading title="New chat" />
      <div className="yl-set__sheet">
        <SettingRow
          icon={<HeadlineIcon />}
          label="Headline"
          info={face === 'none' ? 'Just the chat box' : 'Stands over the chat box'}
        >
          <Pick<FaceId>
            label="Headline"
            value={face}
            width={180}
            options={[
              ...FACES,
              ...(face === 'drawn' ? [{ id: 'drawn' as const, label: 'Your drawing' }] : []),
            ]}
            onChange={(next) => setFace({ face: next })}
          />
        </SettingRow>
        {edits && (
          <GoRow
            icon={<PencilIcon />}
            label="Edit the headline"
            about={edits}
            onClick={askHomeEdit}
          />
        )}
      </div>
    </>
  )
}
