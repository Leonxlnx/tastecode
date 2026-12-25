import { useState } from 'react'
import { Heading } from '../../Settings'
import { Pick, SettingRow } from '../../settings/parts'
import { chooseTheme, useCurrentTheme, useShownLook, useThemes } from './index'

/** Change only the active light or dark theme. The other choice stays in place. */
export function ThemePicker() {
  const [error, setError] = useState('')
  const look = useShownLook()
  const current = useCurrentTheme(look)
  const { themes } = useThemes()

  return (
    <>
      <Heading title="Theme" />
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
