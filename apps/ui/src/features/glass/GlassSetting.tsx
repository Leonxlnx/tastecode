/** Settings › Appearance › Glass: there only where the system can draw such a window. */
import { Toggle } from '../../Settings'
import { SettingRow } from '../../settings/parts'
import { GlassIcon } from '../../settings/RowIcons'
import { setGlass, useGlass } from './store'

export function GlassSetting({
  covered,
  onChange,
}: {
  /** The picture behind the app lies over all of it. */
  covered: boolean
  onChange: () => void
}) {
  const { on, can } = useGlass()
  if (can === 'no') return null
  return (
    <div className="yl-set__sheet">
      {can === 'off' ? (
        <SettingRow
          icon={<GlassIcon />}
          label="Glass"
          info="Needs transparency on and high contrast off in your system’s settings"
        >
          {null}
        </SettingRow>
      ) : (
        <Toggle
          icon={<GlassIcon />}
          label="Glass"
          info={
            on && covered
              ? 'Covered while the picture shows everywhere'
              : 'What is behind the window shines through the sidebar'
          }
          on={on}
          onChange={(next) => {
            void setGlass(next)
            onChange()
          }}
        />
      )}
    </div>
  )
}
