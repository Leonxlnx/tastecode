import { useState } from 'react'
import { Heading } from '../../Settings'
import { Pick, SettingRow } from '../../settings/parts'
import { chooseTheme, useCurrentTheme, useShownLook, useThemes } from './index'
import { problemSentence } from './problems'

/** What is wrong with a theme's own file: the chosen one's, else one the menu cannot offer. */
function useBrokenTheme(): string | undefined {
  const current = useCurrentTheme(useShownLook())
  const { themes } = useThemes()
  const unread = themes.filter((theme) => !theme.sides.dark && !theme.sides.light)
  for (const theme of [current, ...unread]) {
    // Of a wallpaper's file the background's own part says it (Appearance.tsx).
    const files = ['theme.json', `${theme.id}.json`]
    const own = theme.problems.filter((one) => files.includes(one.file))
    const said = problemSentence(theme, own)
    if (said) return said.text
  }
  return undefined
}

/** Change only the active light or dark theme. The other choice stays in place. */
export function ThemePicker() {
  const [error, setError] = useState('')
  const look = useShownLook()
  const current = useCurrentTheme(look)
  const { themes } = useThemes()
  const broken = useBrokenTheme()

  return (
    <>
      <Heading title="Theme" />
      {broken && <p className="yl-set__hint">{broken}</p>}
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <SettingRow
            label={look === 'dark' ? 'Dark theme' : 'Light theme'}
            detail={error && <span role="alert">{error}</span>}
          >
            <Pick
              label="Theme"
              value={current.id}
              options={themes
                .filter((theme) => theme.sides[look])
                .map(({ id, name }) => ({ id, label: name }))}
              onChange={(id) => {
                setError('')
                void chooseTheme(id, { look }).catch(() =>
                  setError('This theme could not be used. Try another one.'),
                )
              }}
            />
          </SettingRow>
        </div>
      </div>
    </>
  )
}
