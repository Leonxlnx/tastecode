import { useRef, useState } from 'react'
import { ChoiceMenu } from '../../ChoiceMenu'
import { ChevronIcon } from '../../pages/NavIcons'
import { Heading } from '../../Settings'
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
  const button = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const [error, setError] = useState('')
  const look = useShownLook()
  const current = useCurrentTheme(look)
  const { themes } = useThemes()
  const broken = useBrokenTheme()
  const choices = themes
    .filter((theme) => theme.sides[look])
    .map(({ id, name }) => ({ id, label: name }))

  return (
    <>
      <Heading title="Theme" />
      {broken && <p className="yl-set__hint">{broken}</p>}
      <div className="yl-set__sheet">
        <div className="yl-set__card yl-bg__card">
          <div className="yl-bg__row">
            <span className="yl-set__words">
              <span className="yl-set__label">
                {look === 'dark' ? 'Dark theme' : 'Light theme'}
              </span>
            </span>
            <button
              ref={button}
              className="yl-set__btn yl-bg__theme"
              title={current.name}
              aria-haspopup="dialog"
              aria-expanded={!!menu}
              onClick={(event) => setMenu(menu ? null : { fromKeys: event.detail === 0 })}
            >
              <span>{current.name}</span>
              <ChevronIcon size={12} />
            </button>
            <ChoiceMenu
              open={!!menu}
              fromKeys={menu?.fromKeys ?? false}
              anchor={button}
              label="Theme"
              width={240}
              choices={choices}
              value={current.id}
              onPick={(id) => {
                setError('')
                void chooseTheme(id, { look }).catch(() => setError('Could not apply this theme.'))
              }}
              onClose={(returnFocus) => {
                setMenu(null)
                if (returnFocus) button.current?.focus({ preventScroll: true })
              }}
            />
          </div>
          {error && (
            <p role="alert" className="yl-set__hint">
              {error}
            </p>
          )}
        </div>
      </div>
    </>
  )
}
