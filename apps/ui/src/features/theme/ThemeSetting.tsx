/**
 * Settings > General: the theme. PROPOSAL FOR LUNERI: the words and the place are not
 * decided (the pull request lists the alternatives). His own control for a three-way choice
 * in General (the notifications card: rows with a radio at their end), in his classes.
 */
import { Heading } from '../../Settings'
import { setThemePreference, useTheme, type ThemePreference } from './theme'

const CHOICES: { id: ThemePreference; label: string; detail: string }[] = [
  { id: 'light', label: 'Light', detail: 'Dark text on light surfaces' },
  { id: 'dark', label: 'Dark', detail: 'Light text on dark surfaces' },
  { id: 'system', label: 'System', detail: 'Light or dark, as your computer is set' },
]

export function ThemeSetting() {
  const { preference } = useTheme()
  return (
    <>
      <Heading title="Theme" />
      <div className="yl-set__sheet">
        <div className="yl-set__card" role="radiogroup" aria-label="Theme">
          {CHOICES.map((one) => (
            <button
              key={one.id}
              className="yl-set__toggle"
              role="radio"
              aria-checked={preference === one.id}
              onClick={() => setThemePreference(one.id)}
            >
              <span className="yl-set__words">
                <span className="yl-set__label">{one.label}</span>
                <span className="yl-set__about">{one.detail}</span>
              </span>
              <span className="yl-radio" data-on={preference === one.id || undefined} aria-hidden />
            </button>
          ))}
        </div>
      </div>
    </>
  )
}
