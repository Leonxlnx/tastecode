import { useState } from 'react'
import { Pick, SettingRow } from '../../settings/parts'
import { ThemeIcon } from '../../settings/RowIcons'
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
    <SettingRow
      icon={<ThemeIcon />}
      label={look === 'dark' ? 'Dark theme' : 'Light theme'}
      info={look === 'dark' ? 'Used in dark mode' : 'Used in light mode'}
      detail={error ? <span role="alert">{error}</span> : broken}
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
  )
}
